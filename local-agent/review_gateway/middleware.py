# -*- coding: utf-8 -*-
"""
评审网关 · 中间件（Middleware）
================================
**统一入口**：把「一次评审」编排成一条固定流水线，其它层各管一段。

::

    build request ──► router.route ──► 逐个壳 run ──► aggregate ──► 留痕
       （拉增量）      （选机制）      （薄壳连接）   （fail-closed）  （可审计）

中间件只做四件事，且**只做**这四件事：

1. **编排**：把请求交给路由，把路由结果交给壳，把壳结果聚合；
2. **失败隔离**：任一壳抛异常 → 记 `error`，其余机制照跑，整体不中断；
3. **留痕**：每次评审落一条 JSON（跑了什么、谁跑的、多久、什么结论）；
4. **不判断**：中间件不产生任何评审意见 —— 结论只来自机制。

为什么「拉增量」放在中间件而不是壳里
------------------------------------
增量范围是**路由的输入**（决定选哪些机制），不是某个机制的私事。
基线不可解析时中间件直接 fail-closed 升级人工，不会让任何一个壳去猜。
"""

import json
import os
import subprocess
import time

from review_gateway import registry, router
from review_gateway.contract import (
    ReviewRequest, ReviewResult, STATUS_OK, STATUS_SKIPPED, STATUS_ERROR,
    aggregate, severity, disposition_to_gate,
)

__version__ = "v1.0"


class BaselineError(Exception):
    """基线不可解析（git diff 非零 rc）——与「无变更」必须严格区分。

    与 local-agent/review/local_review.py 的同名异常语义一致：
    「查不到」≠「没有」，非零 rc 一律抛错，绝不静默返回空表。
    """


def _split_z(out):
    """切分 `git -z` 的 NUL 分隔输出。

    git 默认 core.quotepath=true，会把非 ASCII 路径转义成
    `"docs/01-\\350\\260\\203.md"`（带引号 + 八进制），glob 一律匹配不上
    → 中文名文件对路由**完全隐形**（该进的机制不会被选中 = 假绿）。
    `-z` 输出原始路径、不转义不加引号，是唯一稳妥的读法。
    """
    return [p for p in out.split("\0") if p]


def changed_files(base, head, root):
    """base→head 的变更文件清单。base 不可解析 → BaselineError。

    刻意与 local-agent/review 的同名函数保持同样的 git 口径
    （`git diff --name-only -z <base> <head>` + rc 校验）；本模块不依赖 review 包，
    因为网关必须在机制被替换/搬走之后仍然可用。
    """
    cmd = ["git", "diff", "--name-only", "-z", base, head]
    try:
        proc = subprocess.run(
            cmd, capture_output=True, text=True,
            encoding="utf-8", errors="replace", cwd=root, timeout=60,
        )
    except Exception as e:                       # noqa: BLE001 - 一律转 BaselineError
        raise BaselineError("`%s` 执行失败：%s" % (" ".join(cmd), e))
    if proc.returncode != 0:
        raise BaselineError(
            "`%s` 非零退出 (%s)：%s" % (
                " ".join(cmd), proc.returncode, (proc.stderr or "")[-300:]))
    return _split_z(proc.stdout)


def build_request(event, base, head, root, repo=None, context=None):
    """构造评审请求（含增量文件清单）。基线不可解析 → BaselineError。"""
    return ReviewRequest(
        event=event, base=base, head=head, root=root,
        changed_files=changed_files(base, head, root),
        repo=repo, context=context)


# ============================================================
# 执行
# ============================================================

def _run_one(mid, request, dry_run=False):
    """跑单个机制的壳，异常一律转成 `error` 结果（失败隔离）。"""
    t0 = time.time()
    try:
        shell = registry.shell_for(mid)
    except Exception as e:                       # noqa: BLE001
        return ReviewResult(mid, status=STATUS_ERROR, disposition="human",
                            reason="壳装载失败：%s" % e,
                            blocked_reason="壳装载失败：%s" % e), 0.0

    try:
        ok, why = shell.available(request)
    except Exception as e:                       # noqa: BLE001
        return ReviewResult(mid, status=STATUS_ERROR, disposition="human",
                            reason="可用性检查异常：%s" % e,
                            blocked_reason="可用性检查异常：%s" % e), 0.0

    if not ok:
        return ReviewResult(mid, status=STATUS_SKIPPED, disposition="proceed",
                            reason=why or "机制不可用（已跳过，链路不断）"), 0.0

    if dry_run:
        return ReviewResult(mid, status=STATUS_SKIPPED, disposition="proceed",
                            reason="dry-run：已路由但未执行"), 0.0

    try:
        res = shell.run(request)
    except Exception as e:                       # noqa: BLE001
        return ReviewResult(mid, status=STATUS_ERROR, disposition="human",
                            reason="执行异常：%s" % e,
                            blocked_reason="执行异常：%s" % e), time.time() - t0

    if not isinstance(res, ReviewResult):
        return ReviewResult(mid, status=STATUS_ERROR, disposition="human",
                            reason="壳返回类型非法：%r" % type(res),
                            blocked_reason="壳违反契约（未返回 ReviewResult）"), \
            time.time() - t0

    return res, time.time() - t0


def run(request, only=None, dry_run=False, persist=True, out_dir=None,
        merge_gate=False):
    """跑一次完整评审。返回可序列化的报告 dict。

    `only` 指定机制 id 列表时**绕过路由**（人工指定，用于调试/重跑）。
    """
    t0 = time.time()

    if only:
        hits = [{"id": m, "rule": None, "reason": "人工指定（--only）"} for m in only]
        decision = router.RouteDecision(request, hits, [])
    else:
        decision = router.route(request)

    results = []
    for hit in decision.hits:
        res, _el = _run_one(hit["id"], request, dry_run=dry_run)
        results.append(res)

    disposition, agg_reason = aggregate(results, merge_gate=merge_gate)

    executed_total = sum(r.executed or 0 for r in results)
    duration_total = round(sum(r.duration for r in results), 3)
    saved = 0.0
    for r in results:
        try:
            saved += float(r.cost.get("cloud_cpu_saved_est") or 0.0)
        except (TypeError, ValueError):
            pass

    report = {
        "gateway_version": __version__,
        "event": request.event,
        "repo": request.repo,
        "base": request.base,
        "head": request.head,
        "root": request.root,
        "changed_files": list(request.changed_files),
        "changed_count": len(request.changed_files),
        "route": decision.to_dict(),
        "results": [r.to_dict(merge_gate=merge_gate) for r in results],
        "disposition": disposition,
        "verdict": disposition_to_gate(disposition),
        "aggregate_reason": agg_reason,
        "executed_total": executed_total,
        "duration_total": duration_total,
        "cloud_cpu_saved_est": round(saved, 1),
        "mechanisms_ok": [r.mechanism for r in results if r.status == STATUS_OK],
        "mechanisms_skipped": [r.mechanism for r in results if r.status == STATUS_SKIPPED],
        "mechanisms_error": [r.mechanism for r in results if r.status == STATUS_ERROR],
        "wall_seconds": round(time.time() - t0, 3),
    }

    if persist:
        report["record_path"] = _persist(report, request, out_dir)
    return report


def _persist(report, request, out_dir=None):
    """落一条评审留痕（可审计：跑了什么、谁跑的、多久、什么结论）。"""
    d = out_dir or os.path.join(request.root, ".review-outbox", "gateway")
    try:
        os.makedirs(d, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime())
        path = os.path.join(d, "%s-%s.json" % (stamp, request.event))
        with open(path, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)
        return path
    except Exception as e:                       # noqa: BLE001 - 留痕失败不阻断评审
        return "留痕失败：%s" % e


# ============================================================
# 渲染
# ============================================================

_ICON = {"merge": "✅", "proceed": "✅", "fix_bug": "❌",
         "human": "⛔", "research": "🔍", "consult": "💬", "vote": "🗳️"}


def render_comment(report):
    """把网关报告渲染成可回传云端的 Markdown（含分工与留痕）。"""
    icon = _ICON.get(report["disposition"], "❓")
    lines = [
        "## %s 评审网关结论（本地执行 · 云端零 CPU）" % icon,
        "",
        "> 分层评审：连接仓负责**何时触发 + 怎么协作**，机制仓负责**怎么判**。",
        "> 纯 CPU 的评审/跑测在本地跑；token 类（LLM）留在云端。",
        "",
        "| 项 | 值 |",
        "|---|---|",
        "| 处置 | `%s` |" % report["disposition"],
        "| 门禁裁定 | `%s` |" % report["verdict"],
        "| 事件 | `%s` |" % report["event"],
        "| 增量变更文件 | %d |" % report["changed_count"],
        "| 命中机制 | %d |" % len(report["mechanisms_ok"]),
        "| **本轮实跑** | **%d 例** |" % report["executed_total"],
        "| 本地耗时 | %.2fs |" % report["duration_total"],
        "| 估算省下云端 | ≈%.1f 核·秒 |" % report["cloud_cpu_saved_est"],
        "",
        "**聚合口径**：%s" % report["aggregate_reason"],
        "",
        "### 机制明细",
        "",
        "| 机制 | 状态 | 处置 | 实跑 | 耗时 | 说明 |",
        "|---|---|---|---|---|---|",
    ]
    for r in report["results"]:
        lines.append("| `%s` | %s | `%s` | %s | %.2fs | %s |" % (
            r["mechanism"], r["status"], r["disposition"],
            r["executed"] if r["executed"] is not None else "—",
            r["duration"], (r["reason"] or "").replace("|", "/")[:60]))
    if report.get("mechanisms_skipped"):
        lines += ["", "_跳过（不算失败）_：%s"
                  % ", ".join("`%s`" % m for m in report["mechanisms_skipped"])]
    if report.get("mechanisms_error"):
        lines += ["", "**执行异常（fail-closed）**：%s"
                  % ", ".join("`%s`" % m for m in report["mechanisms_error"])]
    if report.get("record_path"):
        lines += ["", "_留痕_：`%s`" % report["record_path"]]
    lines += ["", "---",
              "_计数口径：本轮实跑为各机制真实解析值；无机制成功执行时一律 `human`，绝不假绿。_"]
    return "\n".join(lines)
