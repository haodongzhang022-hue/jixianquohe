# -*- coding: utf-8 -*-
"""
review_relay.py · 本地评审结论 → 云端留痕回传
================================================
评审下沉本地后，**链路不能断**：本地跑出的结论必须回到云端 PR/Issue 可见。

本模块负责最后一跳（本地 → 云端），三条通道按可用性降级：

  1. **outbox 落盘**（始终可用）：写 `.review-outbox/result.json` + `comment.md`
     —— 云端 stage 直接 `cat` 即可进构建日志，即使没有任何凭据也能留痕；
  2. **CNB 评论 API**（有 `CNB_TOKEN` 时）：把评论体发到对应 PR/Issue；
  3. **本地待发队列**（无凭据时）：落 `.review-outbox/pending/*.json`，
     由 `cnb-sync` 守护进程在下次同步时回传（对齐 .cloud-sync 现行机制）。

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

    # ---------- 通道 2：CNB 评论 API（有 token 时） ----------
    def post_comment(self, comment_md, repo=None, pr=None, issue=None):
        """尝试把评论发到云端。无凭据/无目标 → 返回 (False, 原因)。"""
        token = os.environ.get("CNB_TOKEN")
        if not token:
            return False, "no CNB_TOKEN（降级到 outbox/pending）"
        target = pr or issue
        if not repo or not target:
            return False, "缺 repo/PR/Issue 定位（降级）"
        try:
            import urllib.request
            url = "https://api.cnb.cool/%s/-/pulls/%s/comments" % (repo, target)
            body = json.dumps({"body": comment_md}).encode("utf-8")
            req = urllib.request.Request(
                url, data=body, method="POST",
                headers={"Content-Type": "application/json",
                         "Authorization": "Bearer %s" % token},
            )
            with urllib.request.urlopen(req, timeout=20) as resp:
                return (200 <= resp.status < 300), "http %s" % resp.status
        except Exception as e:  # noqa
            return False, "回传异常: %s" % e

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
            ok, detail = (False, "post=False")
            if post:
                ok, detail = self.post_comment(
                    item.get("comment", ""), repo or item.get("repo"),
                    item.get("pr"), item.get("issue"))
            if ok:
                os.remove(p)   # 只有真发出去才移除
            out.append({"file": name, "ok": ok, "detail": detail})
        return out
