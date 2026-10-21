# -*- coding: utf-8 -*-
"""
review_relay.py · 本地评审结论 → 云端留痕回传
================================================
评审下沉本地后，**链路不能断**：本地跑出的结论必须回到云端 PR/Issue 可见。

本模块负责最后一跳（本地 → 云端），三条通道按可用性降级：

  1. **outbox 落盘**（始终可用）：写 `.review-outbox/result.json` + `comment.md`
     —— 云端 stage 直接 `cat` 即可进构建日志，即使没有任何凭据也能留痕；
  2. **cnb CLI 评论**（已登录即可用，无需 CNB_TOKEN）：`cnb pulls post-pull-comment` /
     `cnb issues post-issue-comment`；裸 API（需 `CNB_TOKEN`）仅作兜底；
  3. **本地待发队列**（评论落点不可用时）：落 `.review-outbox/pending/*.json`，
     由 `cnb-sync` 守护进程在下次同步时回传；回传时若 PR/Issue 落点已失效
     （如 PR 已合并/不存在），按裁定路线**改开 issue 留痕**，不再无限期滞留。

设计原则：
  - 不吞异常、不阻断：回传失败**不**改变评审裁定，只标 `relay=pending`；
  - 不留死点：任何一条通道成功即视为已回传；
  - 不碰写面：只发评论/留痕，不 push、不 merge、不碰端口。
"""
from __future__ import annotations

import json
import os
import tempfile
import time


OUTBOX = ".review-outbox"

# 回传预算口径（2026-10-21 吸收云端回执第 5 轮第 1/2 条）：
#   单次 cnb CLI 调用预算 10s；整轮回传预算 40s；一次回传最多 3 次串行调用。
#   不变式：3 × 10s = 30s < 40s（整轮预算） < 60s（cnb-sync 子进程预算）。
# 预算耗尽 → **不硬开 issue**，条目留待发队列（下一轮再发），
# 绝不把「超时 / 无 CLI」放大成开 issue（404→issue 洪水）。
CNB_TIMEOUT = 10
RELAY_BUDGET = 40
MAX_RELAY_CALLS = 3


class _Budget(object):
    """整轮回传预算（秒 + 调用次数双闸）。"""

    def __init__(self, total=RELAY_BUDGET, max_calls=MAX_RELAY_CALLS):
        self.total = float(total)
        self.max_calls = int(max_calls)
        self.start = time.time()
        self.calls = 0

    @property
    def remaining(self):
        return self.total - (time.time() - self.start)

    def can_call(self):
        """还能不能再发一次 CLI（时间够 + 次数没满）。"""
        return self.calls < self.max_calls and self.remaining >= CNB_TIMEOUT

    def spend(self):
        self.calls += 1


def _issue_allowed(detail):
    """这次失败**允许**改开 issue 吗？

    预算耗尽 / 找不到 cnb CLI / 调用超时 —— 这三类是「环境问题」，
    改开 issue 只会制造 404→issue 洪水（每轮重试再开一个）。一律不许开。
    """
    d = (detail or "")
    for marker in ("回传预算耗尽", "未找到 cnb CLI", "调用超时", "[timeout]"):
        if marker in d:
            return False
    return True


def _classify(body, returncode, raw=None):
    """把 cnb CLI 的一次响应判定成 (ok, detail)。**纯函数**：不触网、不读盘、不写盘。

    口径（2026-10-21 修正评审意见 review_relay.py:118）：
      - **HTTP status 原样保留**，不再一律改写成 400；
      - body.data.errcode 存在时按 errcode 判定（errcode=0 视为成功）；
      - 失败原因里带上 errcode 与 errmsg，形如
        「http 200 errcode=5 errmsg=Resource not found.」；
      - 「资源不存在」(errcode=5) 与「已存在/重复」因此是**不同的错因**，
        不再被混成同一个错误（旧写法只看 status，二者都塌成 400）。

    返回 (ok: bool, detail: str)。
    """
    text = (body or "").strip()
    obj = None
    if text:
        try:
            obj = json.loads(text)
        except Exception:
            obj = None

    http_status = None
    errcode = None
    errmsg = ""
    if isinstance(obj, dict):
        st = obj.get("status")
        if isinstance(st, int) and not isinstance(st, bool):
            http_status = st
        data = obj.get("data")
        if isinstance(data, dict):
            ec = data.get("errcode")
            if isinstance(ec, int) and not isinstance(ec, bool):
                errcode = ec
            em = data.get("errmsg")
            if isinstance(em, str) and em.strip():
                errmsg = em.strip()
        elif isinstance(data, str) and data.strip():
            errmsg = data.strip()
        if errcode is None:
            ec0 = obj.get("errcode")
            if isinstance(ec0, int) and not isinstance(ec0, bool):
                errcode = ec0
            em0 = obj.get("errmsg")
            if not errmsg and isinstance(em0, str) and em0.strip():
                errmsg = em0.strip()

    # ① errcode 优先：CNB 业务错误就是「HTTP 200 + errcode≠0」这一路
    if errcode is not None and errcode != 0:
        parts = []
        if http_status is not None:
            parts.append("http %s" % http_status)
        parts.append("errcode=%s" % errcode)
        if errmsg:
            parts.append("errmsg=%s" % errmsg)
        return False, " ".join(parts)

    # ② HTTP status 非 2xx
    if http_status is not None and not (200 <= http_status < 300):
        parts = []
        parts.append("http %s" % http_status)
        if errmsg:
            parts.append("errmsg=%s" % errmsg)
        detail = " ".join(parts)
        if raw:
            detail = (detail + " " + str(raw))[:300]
        return False, detail

    # ③ 进程返回码非 0
    if returncode != 0:
        return False, str(raw or ("rc=%s" % returncode))[:200]

    # ④ 成功
    if http_status is not None:
        return True, "http %s" % http_status
    return True, "ok"


class ReviewRelay(object):
    """把本地评审结论回传云端（多通道降级）。"""

    def __init__(self, root_dir=None, outbox=OUTBOX, budget=None):
        self.root_dir = root_dir or os.getcwd()
        self.outbox = os.path.join(self.root_dir, outbox)
        # 整轮回传预算（单次 10s / 整轮 40s / 最多 3 次串行）
        self.budget = budget if budget is not None else _Budget()

    # ---------- 通道 1：outbox 落盘（始终可用） ----------
    def write_outbox(self, report, comment_md):
        """把结论与评论体落到 outbox（云端 stage 可直接读取进日志）。"""
        os.makedirs(self.outbox, exist_ok=True)
        rp = os.path.join(self.outbox, "result.json")
        cp = os.path.join(self.outbox, "comment.md")
        with open(rp, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        with open(cp, "w", encoding="utf-8") as f:
            f.write(comment_md)
        # 供云端 stage `cat` 的一行摘要
        summary = {
            "verdict": report.get("verdict"),
            "executed": report.get("executed_total"),
            "duration": report.get("duration_total"),
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
        }
        with open(os.path.join(self.outbox, "summary.json"), "w",
                  encoding="utf-8") as f:
            json.dump(summary, f, ensure_ascii=False)
        return {"result": rp, "comment": cp}

    # ---------- 通道 2：cnb CLI（已登录即可用，无需 CNB_TOKEN） ----------
    def _cnb_bin(self):
        """定位 cnb CLI。返回 (argv 前缀, 人类可读路径)；找不到返回 (None, "")。

        守护/子进程的 PATH 常与交互式 shell 不同（cnb 只在
        C:\\Users\\<user>\\AppData\\Local\\nodejs 下），故必须显式解析。
        """
        import glob
        import shutil
        found = shutil.which("cnb")
        if found:
            if found.lower().endswith((".cmd", ".bat")):
                return ["cmd", "/c", found], found
            return [found], found
        cands = []
        env_cli = os.environ.get("CNB_CLI")
        if env_cli:
            cands.append(env_cli)
        for d in os.environ.get("PATH", "").split(os.pathsep):
            if not d:
                continue
            for name in ("cnb.cmd", "cnb.exe", "cnb"):
                cands.append(os.path.join(d, name))
        home = os.environ.get("USERPROFILE") or os.environ.get("HOME") or ""
        if home:
            cands.append(os.path.join(home, "AppData", "Local", "nodejs", "cnb.cmd"))
            cands.append(os.path.join(home, "AppData", "Roaming", "npm", "cnb.cmd"))
        for c in cands:
            if c and os.path.exists(c) and os.path.isfile(c):
                if c.lower().endswith((".cmd", ".bat")):
                    return ["cmd", "/c", c], c
                return [c], c
        return None, ""

    def _cnb(self, args, timeout=CNB_TIMEOUT):
        """调 cnb CLI。返回 (ok, detail)；不抛异常。

        单次超时 = CNB_TIMEOUT（10s）：cnb-sync 的子进程预算是 60s，一次 drain
        最多 3 次调用 → 3×10s=30s < 整轮预算 40s < 60s。返回值里注明本次预算。
        判定逻辑抽成纯函数 _classify（见上），便于离线断言。
        """
        # 预算闸：整轮预算耗尽 / 次数用满 → 不再发 CLI（条目留待发队列）
        if not self.budget.can_call():
            return False, ("回传预算耗尽（剩余 %.0fs < %ds 或已用满 %d 次）"
                           " → 留待发队列，不硬开 issue"
                           % (self.budget.remaining, CNB_TIMEOUT,
                              self.budget.max_calls))
        try:
            import subprocess
            prefix, shown = self._cnb_bin()
            if not prefix:
                return False, "未找到 cnb CLI（PATH 与常见安装目录都没有）"
            argv = prefix + list(args)
            if "-v" not in argv:
                argv.append("-v")
            proc = subprocess.run(argv, capture_output=True,
                                  text=True, timeout=timeout)
            self.budget.spend()
            body = (proc.stdout or "").strip()
            tail = (body or proc.stderr or "").strip().splitlines()
            raw = tail[-1][:200] if tail else "rc=%d" % proc.returncode
            ok, detail = _classify(body, proc.returncode, raw)
            budget = "单次预算%ds/整轮%ds" % (timeout, self.budget.total)
            if ok:
                return True, "cnb %s ok (%s, %s)" % (args[0], detail, budget)
            return False, "cnb %s 失败: %s (%s)" % (args[0], detail, budget)
        except subprocess.TimeoutExpired:
            self.budget.spend()
            return False, ("cnb 调用超时（单次预算 %ds）→ 留待发队列，不硬开 issue"
                           % timeout)
        except Exception as e:  # noqa
            self.budget.spend()
            return False, "cnb 调用异常: %s" % e

    def _write_tmp(self, text):
        """把评论体写成临时文件（CLI --body-file 用）。

        2026-10-21 修正：固定文件名 _relay_tmp.md 会让并发调用互相覆盖，
        且文件从不清理。改为 mkstemp 风格的**唯一临时名**（写在 outbox 同目录），
        调用方必须在 finally 里用 _cleanup_tmp 清理。
        """
        os.makedirs(self.outbox, exist_ok=True)
        fd, p = tempfile.mkstemp(prefix="_relay_", suffix=".md", dir=self.outbox)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(text)
        except Exception:
            try:
                os.unlink(p)
            except OSError:
                pass
            raise
        return p

    @staticmethod
    def _cleanup_tmp(p):
        """删掉临时文件（不抛异常）。"""
        if not p:
            return
        try:
            os.unlink(p)
        except OSError:
            pass

    def post_comment(self, comment_md, repo=None, pr=None, issue=None):
        """把评论体发到云端。cnb CLI 优先，裸 API 兜底。"""
        if not repo or not (pr or issue):
            return False, "缺 repo/PR/Issue 定位（降级）"
        tmp = self._write_tmp(comment_md)
        try:
            pr_detail = ""
            if pr:
                ok, detail = self._cnb(["pulls", "post-pull-comment", "--repo", repo,
                                        "--number", str(pr), "--body-file", tmp])
                if ok:
                    return True, "PR#%s 评论已发（cnb CLI）" % pr
                pr_detail = detail
            issue_detail = ""
            if issue:
                ok, detail = self._cnb(["issues", "post-issue-comment", "--repo", repo,
                                        "--number", str(issue), "--body-file", tmp])
                if ok:
                    return True, "Issue#%s 评论已发（cnb CLI）" % issue
                issue_detail = detail
            token = os.environ.get("CNB_TOKEN")
            if token:
                try:
                    import urllib.request
                    target = pr or issue
                    url = "https://api.cnb.cool/%s/-/pulls/%s/comments" % (repo, target)
                    body = json.dumps({"body": comment_md}).encode("utf-8")
                    req = urllib.request.Request(
                        url, data=body, method="POST",
                        headers={"Content-Type": "application/json",
                                 "Authorization": "Bearer %s" % token},
                    )
                    with urllib.request.urlopen(req, timeout=20) as resp:
                        if 200 <= resp.status < 300:
                            return True, "http %s（裸 API）" % resp.status
                except Exception as e:  # noqa
                    issue_detail = (issue_detail + " | 裸 API 异常: %s" % e)[:200]
            return False, "评论失败：%s" % (pr_detail or issue_detail or "未知原因")
        finally:
            # 2026-10-21：临时文件必须清理（唯一名 + finally），并发调用互不踩
            self._cleanup_tmp(tmp)

    # ---------- 通道 3：本地待发队列（无凭据时） ----------
    def enqueue_pending(self, report, comment_md, repo=None, pr=None, issue=None):
        """落待发队列，由 cnb-sync 守护下次回传。"""
        pend = os.path.join(self.outbox, "pending")
        os.makedirs(pend, exist_ok=True)
        name = "%s-%s.json" % (
            time.strftime("%Y%m%d-%H%M%S"),
            report.get("verdict", "unknown"))
        path = os.path.join(pend, name)
        with open(path, "w", encoding="utf-8") as f:
            json.dump({
                "repo": repo, "pr": pr, "issue": issue,
                "verdict": report.get("verdict"),
                "executed": report.get("executed_total"),
                "comment": comment_md,
                "queued_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                "source": "local-review",
            }, f, ensure_ascii=False, indent=2)
        return path

    # ---------- 一键回传（三通道降级） ----------
    def relay(self, report, comment_md, repo=None, pr=None, issue=None):
        """按 1→2→3 降级回传，返回可审计结论。"""
        paths = self.write_outbox(report, comment_md)   # 通道 1 必成
        ok, detail = self.post_comment(comment_md, repo, pr, issue)
        relayed = {"channel": "outbox", "detail": "已落盘（云端 stage 可读）"}
        if ok:
            relayed = {"channel": "cnb_api", "detail": detail}
        else:
            pend = self.enqueue_pending(report, comment_md, repo, pr, issue)
            relayed = {"channel": "pending",
                       "detail": "%s；已入待发队列 %s" % (
                           detail, os.path.relpath(pend, self.root_dir))}
        return {"relayed": relayed, "paths": paths, "api_ok": ok}

    def post_or_issue(self, comment_md, repo=None, pr=None, issue=None,
                      verdict="approved"):
        """回传最后一跳：先评论；落点不可用 → 按裁定路线改开 issue 留痕。

        返回 (ok, detail, channel)：channel ∈ {comment, issue, none}。
        """
        ok, detail = self.post_comment(comment_md, repo, pr, issue)
        if ok:
            return True, detail, "comment"
        if not repo:
            # 仓名判不出来（不猜目录名/组织名）→ 只留痕，**不改开 issue**。
            # 猜出来的仓路径会 404 → 被改道开 issue → 每轮重试再开一个。
            return False, detail + " | 仓路径判不出来：只留痕，不改开 issue", "none"
        if not self.budget.can_call():
            # 预算耗尽 → 不硬开 issue，条目留待发队列
            return False, (detail + " | 回传预算耗尽 → 不开 issue"
                           "（条目留待发队列）"), "none"
        if not _issue_allowed(detail):
            # 超时 / 无 CLI 等环境问题 → 不放大成开 issue
            return False, (detail + " | 环境性失败 → 不开 issue"
                           "（避免 404→issue 洪水）"), "none"
        body = (comment_md + "\n\n---\n\n### 回传落点说明（自动改道）\n\n"
                "- 原定落点不可用：%s\n"
                "- 按人类裁定路线改以 issue 留痕：提 issue 与 PR，云端审查后才合并；\n"
                "  本地不合并、不 push 代码。\n" % detail)
        tmp = self._write_tmp(body)
        try:
            ok2, d2 = self._cnb([
                "issues", "create-issue", "--repo", repo,
                "--title", "本地评审结论回传：%s" % verdict,
                "--body-file", tmp, "--priority", "P3"])
            if ok2:
                return True, "改开 issue 留痕（%s）" % d2, "issue"
            return False, "%s | 改开 issue 失败: %s" % (detail, d2), "none"
        finally:
            self._cleanup_tmp(tmp)

    def drain_pending(self, repo=None, post=True):
        """清空待发队列（cnb-sync 调用）。返回每条的回传结局。"""
        pend = os.path.join(self.outbox, "pending")
        if not os.path.isdir(pend):
            return []
        out = []
        for name in sorted(os.listdir(pend)):
            if not name.endswith(".json"):
                continue
            if post and not self.budget.can_call():
                # 整轮预算耗尽 → 停手，**剩余条目留在队列**（下一轮再发）
                out.append({"file": name, "ok": False,
                            "detail": "回传预算耗尽 → 条目留待发队列",
                            "channel": "none"})
                continue
            p = os.path.join(pend, name)
            with open(p, "r", encoding="utf-8") as f:
                item = json.load(f)
            ok, detail, channel = (False, "post=False", "none")
            if post:
                ok, detail, channel = self.post_or_issue(
                    item.get("comment", ""), repo or item.get("repo"),
                    item.get("pr"), item.get("issue"),
                    item.get("verdict") or "approved")
            if ok:
                os.remove(p)   # 只有真发出去才移除
            out.append({"file": name, "ok": ok, "detail": detail, "channel": channel})
        return out
