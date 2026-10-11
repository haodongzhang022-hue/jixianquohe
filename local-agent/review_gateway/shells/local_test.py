# -*- coding: utf-8 -*-
"""
薄壳 · 本地增量跑测（local-test）
==================================
连接 `local-agent/review`（本仓既有的本地评审执行器）。

这是**纯 CPU** 机制的样板壳：机制就在本仓，壳只负责把
`LocalReviewer.review()` 的报告翻译成 `ReviewResult`，一行判断都不加。

翻译时死守「权责一致」：
  - `executed` 直接取机制的 `executed_total`（真实解析值）；
  - 机制报 `blocked`（实跑数不可解析 / 基线不可解析）→ 原样透传为 `human`，
    壳**不**做任何「看起来还行」的修饰。
"""

import os
import sys

from review_gateway.contract import (
    ReviewShell, ReviewResult, gate_to_disposition, STATUS_OK,
)

_HERE = os.path.dirname(os.path.abspath(__file__))
_AGENT_DIR = os.path.dirname(os.path.dirname(_HERE))     # local-agent/
if _AGENT_DIR not in sys.path:
    sys.path.insert(0, _AGENT_DIR)


class LocalTestShell(ReviewShell):
    id = "local-test"
    description = "本地增量跑测（纯 CPU，零云端核时）"

    def _review_mod(self):
        from review import local_review
        return local_review

    def available(self, request):
        try:
            self._review_mod()
        except Exception as e:                            # noqa: BLE001
            return False, "本仓 local-agent/review 不可用：%s" % e
        if not os.path.isdir(os.path.join(request.root, "packages")):
            return False, "仓库根未找到 packages/（root=%s）" % request.root
        return True, ""

    def run(self, request):
        lr = self._review_mod()
        reviewer = lr.LocalReviewer(root_dir=request.root)
        rep = reviewer.review(request.base, request.head)

        verdict = rep["verdict"]
        disposition = gate_to_disposition(verdict)

        findings = []
        for key in rep.get("failed", []):
            findings.append({"kind": "test-face-failed", "face": key})
        if rep.get("degraded"):
            findings.append({"kind": "baseline-unresolvable",
                             "detail": rep.get("reason")})

        return ReviewResult(
            mechanism=self.id,
            status=STATUS_OK,
            verdict=verdict,
            disposition=disposition,
            executed=rep.get("executed_total"),
            duration=rep.get("duration_total") or 0.0,
            findings=findings,
            artifacts={
                "faces": [r["key"] for r in rep.get("results", [])],
                "failed": rep.get("failed", []),
                "mode": rep.get("mode"),
                "counts": rep.get("counts"),
            },
            cost={
                "class": "local",
                "cloud_cpu_saved_est": rep.get("cloud_cpu_saved_est", 0.0),
            },
            reason=rep.get("reason") or "",
            blocked_reason=rep.get("blocked_reason"),
        )


SHELL = LocalTestShell()
