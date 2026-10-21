# -*- coding: utf-8 -*-
"""
评审网关 · 命令行
==================
从任意 cwd 调用：`python local-agent/review_gateway/cli.py <cmd>`。

子命令
------
  list        看登记表（有哪些机制、壳对不对得上）
  route       只看路由判定（跑哪些机制、为什么），不执行
  run         执行一次完整评审（路由 → 壳 → 聚合 → 留痕）
  comment     执行评审并输出可回传的 Markdown
  relay       执行评审并回传云端（复用 local-agent/review 的三通道降级）
  taskcard    按登记表生成「云端→本地」评审任务卡（替代 .cnb.yml 里硬编码的卡）

退出码：0 = 结论放行（approved/no-op）；1 = 未放行；2 = 用法错误。
"""

import argparse
import json
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_AGENT_DIR = os.path.dirname(_HERE)
# 仓根按本文件位置推导（review_gateway/ → local-agent/ → 仓根）——不写死绝对路径。
_REPO_ROOT = os.path.dirname(_AGENT_DIR)
if _AGENT_DIR not in sys.path:
    sys.path.insert(0, _AGENT_DIR)

from review_gateway import middleware, registry, router          # noqa: E402
from review_gateway.contract import ReviewRequest                # noqa: E402

_PASS_VERDICTS = ("approved", "no-op", "dry-run")


def _cmd_list(ns):
    rep = registry.discover()
    out = registry.summary()
    out["discover"] = rep
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


def _cmd_route(ns):
    try:
        req = _build(ns)
    except middleware.BaselineError as e:
        print(json.dumps({"error": "baseline_unresolvable", "detail": str(e),
                          "note": "基线不可解析 → fail-closed，不选任何机制"},
                         ensure_ascii=False, indent=2))
        return 1
    d = router.route(req)
    print(json.dumps(d.to_dict(), ensure_ascii=False, indent=2))
    return 0


def _load_context(ns):
    """{pr, issue} + 可选的 --context-json（JSON 字符串或 @文件）。"""
    ctx = {"pr": ns.pr, "issue": ns.issue}
    raw = getattr(ns, "context_json", None)
    if raw:
        if raw.startswith("@"):
            with open(raw[1:], encoding="utf-8") as f:
                raw = f.read()
        extra = json.loads(raw)
        if not isinstance(extra, dict):
            raise ValueError("--context-json 必须是 JSON 对象")
        ctx.update(extra)
    return ctx


def _build(ns):
    return middleware.build_request(
        event=ns.event, base=ns.base, head=ns.head,
        root=ns.root, repo=ns.repo, context=_load_context(ns))


def _run(ns):
    try:
        req = _build(ns)
    except middleware.BaselineError as e:
        rep = {
            "gateway_version": middleware.__version__,
            "event": ns.event, "base": ns.base, "head": ns.head, "root": ns.root,
            "disposition": "human", "verdict": "blocked",
            "aggregate_reason": "基线不可解析 → fail-closed：%s" % e,
            "results": [], "mechanisms_ok": [], "mechanisms_skipped": [],
            "mechanisms_error": [], "executed_total": 0, "duration_total": 0.0,
            "cloud_cpu_saved_est": 0.0, "changed_files": [], "changed_count": 0,
            "route": {"ids": []},
        }
        if ns.json:
            with open(ns.json, "w", encoding="utf-8") as f:
                json.dump(rep, f, ensure_ascii=False, indent=2)
        print(json.dumps(rep, ensure_ascii=False, indent=2))
        return 1
    return middleware.run(req, only=ns.only, dry_run=ns.dry_run,
                          persist=not ns.no_persist, merge_gate=ns.merge_gate)


def _emit(rep, ns):
    if ns.json:
        with open(ns.json, "w", encoding="utf-8") as f:
            json.dump(rep, f, ensure_ascii=False, indent=2)
        print("结论已落盘：%s" % ns.json)
    return 0 if rep["verdict"] in _PASS_VERDICTS else 1


def _cmd_run(ns):
    rep = _run(ns)
    if isinstance(rep, int):        # baseline 不可解析的早退
        return rep
    print(json.dumps({k: v for k, v in rep.items() if k != "results"},
                     ensure_ascii=False, indent=2))
    return _emit(rep, ns)


def _cmd_comment(ns):
    rep = _run(ns)
    if isinstance(rep, int):
        return rep
    print(middleware.render_comment(rep))
    return _emit(rep, ns)


def _cmd_relay(ns):
    rep = _run(ns)
    if isinstance(rep, int):
        return rep
    md = middleware.render_comment(rep)
    sys.path.insert(0, os.path.join(_AGENT_DIR, "review"))
    import review_relay                                   # noqa: E402
    rl = review_relay.ReviewRelay(root_dir=ns.root).relay(
        rep, md, repo=ns.repo, pr=ns.pr, issue=ns.issue)
    print(json.dumps({
        "disposition": rep["disposition"], "verdict": rep["verdict"],
        "executed_total": rep["executed_total"],
        "duration_total": rep["duration_total"], "relay": rl,
    }, ensure_ascii=False, indent=2))
    return _emit(rep, ns)


def _cmd_taskcard(ns):
    """按登记表生成任务卡 —— 加机制不用改 .cnb.yml。"""
    s = registry.summary()
    ms = registry.mechanisms()
    local_ids = [k for k, v in ms.items()
                 if v.get("enabled", True)
                 and str(v.get("cost_class", "")).startswith("local")]
    cloud_ids = [k for k, v in ms.items()
                 if v.get("enabled", True) and str(v.get("cost_class", "")).startswith("cloud")]
    needs_ctx = ["`%s`（%s）" % (k, " / ".join(v.get("requires") or []))
                 for k, v in ms.items()
                 if v.get("enabled", True) and v.get("requires")]
    lines = [
        "# 本地评审任务卡（由云端事件下发 · 内容由连接仓登记表生成）",
        "",
        "> 评审面已下沉本地：纯 CPU 的评审/跑测不再占用云端核时；",
        "> token 类（LLM）评审按分工保留云端。",
        "",
        "- 事件: %s" % ns.event,
        "- 仓库: %s" % (ns.repo or "(未指定)"),
        "- 基线: %s" % ns.base,
        "- 已登记机制: %d 个（本地 %d / 云端 %d）" % (s["total"], len(local_ids), len(cloud_ids)),
        "- 本地机制: %s" % (", ".join("`%s`" % m for m in local_ids) or "（无）"),
        "- 云端机制: %s" % (", ".join("`%s`" % m for m in cloud_ids) or "（无）"),
    ]
    if needs_ctx:
        lines.append("- 需外部输入（未给则跳过，网关不代造判断）: %s" % "；".join(needs_ctx))
    lines += [
        "",
        "## 本地执行（本地侧，零云端 CPU）",
        "",
        "```bash",
        "cd %s" % _REPO_ROOT,
        "# 一条命令：路由 → 跑机制 → 聚合 → 留痕（跑哪些机制由本仓登记表决定）",
        "python local-agent/review_gateway/cli.py run \\",
        "  --event %s --base %s --head HEAD \\" % (ns.event, ns.base),
        "  --json .review-outbox/result.json",
        "# 只看路由判定（不执行）：",
        "python local-agent/review_gateway/cli.py route --event %s --base %s" % (
            ns.event, ns.base),
        "# 回传本 PR 评论：",
        "python local-agent/review_gateway/cli.py relay --event %s --base %s" % (
            ns.event, ns.base),
        "```",
        "",
        "## 判定口径（fail-closed）",
        "",
        "- 只跑增量：`legacy`（已跑过）默认不重复；无增量 → 计划 0，不兜底补跑；",
        "- 权责一致：报告「本轮实跑 N」= 各机制真实解析出的执行数，禁止用计划数冒充；",
        "- **无机制成功执行 → 一律 `human`，绝不假绿**；",
        "- 基线不可解析 → 保守降级全量重跑并标 `blocked`。",
        "",
        "## 回传",
        "",
        "结论经 cnb-sync 回传本 PR 评论留痕，评审链路不断。",
        "",
        "_本卡由 `review_gateway` 按登记表生成；增减评审机制只需改 "
        "`local-agent/review_gateway/registry.json`。_",
    ]
    print("\n".join(lines))
    return 0


def _main(argv):
    ap = argparse.ArgumentParser(
        prog="review_gateway", description="分层评审网关（中间件 + 管理 + 路由 + 薄壳）")
    sub = ap.add_subparsers(dest="cmd")

    def _common(p):
        p.add_argument("--event", default="manual",
                       choices=["manual", "pull_request", "push", "issue_comment"])
        p.add_argument("--base", default="origin/main")
        p.add_argument("--head", default="HEAD")
        p.add_argument("--root", default=None)
        p.add_argument("--repo", default=None, help="如 dongdongxiaozu/jixianquohe")
        p.add_argument("--json", default=None, help="报告落盘路径")
        p.add_argument("--only", nargs="*", default=None,
                       help="绕过路由，只跑指定机制 id")
        p.add_argument("--dry-run", action="store_true")
        p.add_argument("--no-persist", action="store_true", help="不落留痕")
        p.add_argument("--merge-gate", action="store_true",
                       help="合并门禁语境（approved → merge）")
        p.add_argument("--pr", default=None, help="PR 号（回传用）")
        p.add_argument("--issue", default=None, help="Issue 号（回传用）")
        p.add_argument("--context-json", default=None,
                       help="额外上下文：JSON 字符串或 @文件路径。"
                            "双轴评审用 '{\"axes\":{\"standards_axis\":{...},"
                            "\"spec_axis\":{...}}}'")

    sub.add_parser("list", help="看登记表与壳的对应关系")
    _common(sub.add_parser("route", help="只看路由判定，不执行"))
    _common(sub.add_parser("run", help="执行一次完整评审"))
    _common(sub.add_parser("comment", help="执行并输出可回传 Markdown"))
    _common(sub.add_parser("relay", help="执行并回传云端"))
    p = sub.add_parser("taskcard", help="按登记表生成云端→本地任务卡")
    p.add_argument("--event", default="pull_request")
    p.add_argument("--base", default="origin/main")
    p.add_argument("--repo", default=None)
    p.add_argument("--root", default=None)

    ns = ap.parse_args(argv)
    if not ns.cmd:
        ap.print_help()
        return 2

    ns.root = getattr(ns, "root", None) or os.getcwd()
    if not hasattr(ns, "pr"):
        ns.pr = None
    if not hasattr(ns, "issue"):
        ns.issue = None

    return {
        "list": _cmd_list, "route": _cmd_route, "run": _cmd_run,
        "comment": _cmd_comment, "relay": _cmd_relay, "taskcard": _cmd_taskcard,
    }[ns.cmd](ns)


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
