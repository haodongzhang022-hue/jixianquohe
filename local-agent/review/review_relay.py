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
import time


OUTBOX = ".review-outbox"


class ReviewRelay(object):
    """把本地评审结论回传云端（多通道降级）。"""

    def __init__(self, root_dir=None, outbox=OUTBOX):
        self.root_dir = root_dir or os.getcwd()
        self.outbox = os.path.join(self.root_dir, outbox)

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

    def _cnb(self, args, timeout=60):
        """调 cnb CLI。返回 (ok, detail)；不抛异常。"""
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
            body = (proc.stdout or "").strip()
            tail = (body or proc.stderr or "").strip().splitlines()
            detail = tail[-1][:200] if tail else "rc=%d" % proc.returncode
            status = None
            try:
                obj = json.loads(body)
                if isinstance(obj, dict):
                    if isinstance(obj.get("status"), int):
                        status = obj["status"]
                    elif isinstance(obj.get("data"), dict) and \
                            isinstance(obj["data"].get("errcode"), int):
                        status = 400
            except Exception:
                pass
            if status is not None:
                if 200 <= status < 300:
                    return True, "cnb %s ok (http %s)" % (args[0], status)
                return False, "cnb %s 失败 (http %s) %s" % (args[0], status, detail)
            if proc.returncode == 0:
                return True, "cnb %s ok" % args[0]
            return False, detail
        except Exception as e:  # noqa
            return False, "cnb 调用异常: %s" % e

    def _write_tmp(self, text):
        """把评论体写成临时文件（CLI --body-file 用）。"""
        os.makedirs(self.outbox, exist_ok=True)
        p = os.path.join(self.outbox, "_relay_tmp.md")
        with open(p, "w", encoding="utf-8") as f:
            f.write(text)
        return p

    def post_comment(self, comment_md, repo=None, pr=None, issue=None):
        """把评论体发到云端。cnb CLI 优先，裸 API 兜底。"""
        if not repo or not (pr or issue):
            return False, "缺 repo/PR/Issue 定位（降级）"
        tmp = self._write_tmp(comment_md)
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
            return False, detail, "none"
        body = (comment_md + "\n\n---\n\n### 回传落点说明（自动改道）\n\n"
                "- 原定落点不可用：%s\n"
                "- 按人类裁定路线改以 issue 留痕：提 issue 与 PR，云端审查后才合并；\n"
                "  本地不合并、不 push 代码。\n" % detail)
        tmp = self._write_tmp(body)
        ok2, d2 = self._cnb([
            "issues", "create-issue", "--repo", repo,
            "--title", "本地评审结论回传：%s" % verdict,
            "--body-file", tmp, "--priority", "P3"])
        if ok2:
            return True, "改开 issue 留痕（%s）" % d2, "issue"
        return False, "%s | 改开 issue 失败: %s" % (detail, d2), "none"

    def drain_pending(self, repo=None, post=True):
        """清空待发队列（cnb-sync 调用）。返回每条的回传结局。"""
        pend = os.path.join(self.outbox, "pending")
        if not os.path.isdir(pend):
            return []
        out = []
        for name in sorted(os.listdir(pend)):
            if not name.endswith(".json"):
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
