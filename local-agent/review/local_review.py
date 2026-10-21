# -*- coding: utf-8 -*-
"""
local_review.py · 本地评审执行器（纯 CPU 评审下沉）
====================================================
职责：把原本在云端 `npc:go` 里跑的「评审 + 跑测」搬到本地执行。

链路（三端协同的「本地执行面」）：
    云端事件（PR/评论）→ 本地拉增量 → 跑增量测试 → 出评审结论 → 回传云端留痕
                          ↑ 本模块负责这一段

四条硬约束（对齐增量跑测门禁 + 分享发布协作）：
  1. **只跑增量**：legacy（已跑过）默认不重复；added 必跑；dissolved（改动）必消解；
  2. **权责一致**：报告里的「本轮实跑 N」必须等于真实执行数，禁止用计划数冒充；
  3. **无增量 → 计划为 0**：不兜底补跑（纯冗余）；但基线不可解析时**保守降级全量**（宁多跑不漏跑）；
  4. **fail-closed**：跑不起来 / 解析失败 → verdict=blocked，绝不假绿。

本模块**不** push、**不** merge、**不**碰云端端口，产出结论交回 sync 回传。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time


# ============================================================
# 1. 增量三态口径（唯一语义源，对齐 state-secretary-incremental-gate）
# ============================================================

STATE_ADDED = "added"          # 文件/用例此前不存在 → 必跑
STATE_DISSOLVED = "dissolved"  # 改动（非新增）→ 旧证据失效，须消解
STATE_LEGACY = "legacy"        # 与增量 diff 无关 → 默认不重复

# 冗余剔除标签：命中则默认不重复跑（可用 include_redundant=True 人工恢复）
REDUNDANT_LABELS = ("doc-append", "count-sync", "cosmetic")

# 递归哨兵（2026-10-21 吸收云端口径）：跑测试面时注入子进程环境，
# 测试内再调起评审 → 识别为嵌套 → 跳过会递归的面，**不绕过**「基线不可解析 → 降级全量」。
# 读侧（select_targets）与写侧（run_target 注入子进程环境）共用这一个常量。
NESTED_ENV = "LOCAL_REVIEW_INNER"

# 必须消解（非冗余）的关键面关键词
CRITICAL_FACES = (
    "fix", "修复", "缺陷", "回归", "断言", "不变量", "守卫",
    "校验", "白名单", "越权", "穿越", "竞态", "并发", "锁",
    "TOCTOU", "fail-fast", "安全", "漏洞", "逃逸",
)


# ============================================================
# 2. 测试目标注册表（本地评审跑什么 —— 与云端白名单同源）
# ============================================================
# 每条 = 一个可本地执行的测试面。key 为稳定标识，供报告与回传引用。
# kind: "node" = node --test；"pytest" = python -m pytest；"script" = 脚本直跑
# 2026-10-11 对齐 origin/main：上游新增 packages/app 与多份测试文件
# （core: mesh/net/signaling；compute: governance；content: m4b）。
# 逐个点名单文件会**静默漏测**新增面，故 cmd 改用 glob `test/*.test.js`，
# 由 node --test 自行展开全部测试文件 —— 上游再加测试文件无需改本表。
# 注意：Node 22 的 --test **不接受裸目录**（`node --test test/` 会当模块解析，
# 报 MODULE_NOT_FOUND），必须给 glob 模式（引号内由 node 自行展开）。
LOCAL_TEST_TARGETS = {
    "core": {
        "pkg": "packages/core", "kind": "node",
        "cmd": ["node", "--test", "test/*.test.js"],
        "covers": ["packages/core/"],
    },
    "net-policy": {
        "pkg": "packages/net-policy", "kind": "node",
        "cmd": ["node", "--test", "test/*.test.js"],
        "covers": ["packages/net-policy/"],
    },
    "relay-mesh": {
        "pkg": "packages/relay-mesh", "kind": "node",
        "cmd": ["node", "--test", "test/*.test.js"],
        "covers": ["packages/relay-mesh/"],
    },
    "compute": {
        "pkg": "packages/compute", "kind": "node",
        "cmd": ["node", "--test", "test/*.test.js"],
        "covers": ["packages/compute/"],
    },
    "content": {
        "pkg": "packages/content", "kind": "node",
        "cmd": ["node", "--test", "test/*.test.js"],
        "covers": ["packages/content/"],
    },
    "app": {
        "pkg": "packages/app", "kind": "node",
        "cmd": ["node", "--test", "test/*.test.js"],
        "covers": ["packages/app/"],
    },
    "bug-bench": {
        "pkg": ".", "kind": "node",
        "cmd": ["node", "bug-bench/run.js"],
        "covers": ["bug-bench/"],
    },
    # 2026-10-21（评审 R1）：本仓的工具层改动此前**没有任何测试面覆盖**，
    # 评审器对 scripts/ 与 local-agent/ 的改动只能判 no-op（计划 0），
    # 「绿了也不足信」。这里把两处登记为正式测试面：
    #   - repo-scripts：node 契约测试（glob 由 node 自行展开，Node 22 的 --test 不吃裸目录）
    #   - repo-local-agent：本地评审/回传链路的 pytest 套件
    "repo-scripts": {
        "pkg": ".", "kind": "node",
        "cmd": ["node", "--test", "scripts/test/*.test.mjs"],
        "covers": ["scripts/"],
    },
    "repo-local-agent": {
        "pkg": ".", "kind": "python",
        "cmd": ["-m", "unittest", "discover", "-s", "local-agent", "-t", "local-agent"],
        "covers": ["local-agent/"],
    },
}


# ============================================================
# 3. 增量收集
# ============================================================

class BaselineError(Exception):
    """基线不可解析（git diff 非零 rc）——与「无变更」必须严格区分。"""


def _run_checked(cmd, cwd, timeout=60):
    """执行 git 等命令并**校验 rc**。

    「查不到」≠「没有」：git diff 在 base 解析失败时返回 128 + 空 stdout，
    与「真的无变更」无从区分 → 空计划会被读成「本轮无需跑测」= 假绿。
    故此处非零 rc 一律抛错，由调用方决定保守降级还是 fail-closed。
    """
    proc = subprocess.run(
        cmd, capture_output=True, text=True,
        encoding="utf-8", errors="replace", cwd=cwd, timeout=timeout,
    )
    if proc.returncode != 0:
        raise BaselineError(
            "`%s` 非零退出 (%s)：%s" % (
                " ".join(cmd), proc.returncode, (proc.stderr or "")[-300:])
        )
    return proc.stdout


def _split_z(out):
    """切分 `git -z` 的 NUL 分隔输出。

    为什么不用 splitlines()：git 默认 core.quotepath=true，会把非 ASCII 路径
    转义成 `"docs/01-\\350\\260\\203.md"`（带引号 + 八进制），glob 一律匹配不上
    → 中文名文件对增量选择**完全隐形** = 假绿。实测本仓 `git diff --name-only
    1497cc7 HEAD` 的 155 个路径里有 38 个中招。
    `-z` 输出原始字节、不转义不加引号，是唯一稳妥的读法。
    """
    return [p for p in out.split("\0") if p]


def changed_files(base, head, cwd):
    """base→head 的变更文件清单（含新增/修改/删除）。

    base 不可解析时抛 BaselineError（绝不静默返回空表）。
    用 `-z` 取原始路径（见 _split_z）。
    """
    out = _run_checked(["git", "diff", "--name-only", "-z", base, head], cwd)
    return _split_z(out)


def classify_changes(files, base, head, cwd):
    """把变更文件分成三态：added / dissolved / legacy。

    - added：此前不存在（--diff-filter=A）
    - dissolved：改动（非新增）
    - legacy：与增量无关（本函数只处理本次 diff，故 legacy = 未触及的既有项，
      由调用方从全量清单里扣除）
    """
    added_out = _run_checked(
        ["git", "diff", "--name-only", "-z", "--diff-filter=A", base, head], cwd)
    added = set(_split_z(added_out))
    added &= set(files)
    dissolved = [f for f in files if f not in added]
    return sorted(added), dissolved


# ============================================================
# 4. 增量选择（只跑受影响的测试面）
# ============================================================

def select_targets(changed, include_redundant=False):
    """给定变更文件 → 返回需执行的测试目标 key 列表 + 三态归因。

    规则：
      - 变更命中某目标的 covers 前缀 → 该目标须消解（dissolved）；
      - 变更路径含测试文件本身（*.test.js / bug-bench/case-*）→ 直接命中该目标；
      - 冗余剔除：仅当变更全部是冗余标签且非关键面时，默认跳过（可恢复）；
      - 无变更 → 返回空（不兜底补跑，对齐「无增量 → 计划为 0」）。
    """
    if not changed:
        return [], {"added": [], "dissolved": [], "legacy": [],
                    "excluded": [], "nested_skipped": []}

    hit, excluded, nested_skipped = [], [], []
    # 自递归护栏：「跑 python 套件的面」会在测试内再次调起评审
    # （test_review_offload 的 test_comment_renders_with_count 会调 rv.review）
    # —— 不跳过就是无限递归。
    # 判据（任一即算嵌套）：子进程哨兵环境变量 / sys.modules 里有 pytest / 有 unittest。
    _nested, _nested_why = _nested_context()
    for tkey, tinfo in LOCAL_TEST_TARGETS.items():
        covers = tinfo["covers"]
        touched = [f for f in changed
                   if any(f.startswith(c) for c in covers)]
        if not touched:
            # 没命中 → 与递归无关，不进 excluded（excluded 只记「本该跑却被排除」）
            continue
        if _nested and _is_recursive_face(tinfo):
            # 命中了但会递归 → 跳过并**单列**（全部被跳过时不得借道 approved）
            nested_skipped.append(tkey)
            excluded.append(tkey + "(self-recursive-guard:%s)" % _nested_why)
            continue
        # 冗余剔除：本目标下的触达文件是否全是冗余（且不涉关键面）
        if not include_redundant:
            redundant = _all_redundant(touched, tkey)
            if redundant:
                excluded.append(tkey)
                continue
        hit.append(tkey)

    # 三态归因：added/dissolved 需真实基线，由 plan() 调用方回填
    return sorted(hit), {
        "added": [], "dissolved": [],
        "legacy": [], "excluded": sorted(excluded),
        "nested_skipped": sorted(nested_skipped),
    }


def _nested_context():
    """当前进程是否处于「嵌套评审」上下文。返回 (bool, 原因)。

    三个判据（任一成立即算嵌套）：
      1. 子进程哨兵环境变量 NESTED_ENV —— run_target 跑测试面时注入；
      2. sys.modules 里有 pytest（pytest 上下文）；
      3. sys.modules 里有 unittest（unittest 上下文）。

    注意：2026-10-21 之前只认 pytest。本仓 python 面已改用标准库 unittest，
    只认 pytest 的判据对 unittest 跑法**完全失效** → 必须三判据并存。
    """
    if os.environ.get(NESTED_ENV) == "1":
        return True, "sentinel:%s" % NESTED_ENV
    if "pytest" in sys.modules:
        return True, "sys.modules:pytest"
    if "unittest" in sys.modules:
        return True, "sys.modules:unittest"
    return False, ""


def _is_recursive_face(tinfo):
    """该测试面是否会「在测试内再调起评审」（= 自递归面）。

    python 类面（跑 unittest/pytest 套件）会：套件里 test_review_offload 的
    端到端用例会调 rv.review → 再次选中本面 → 无限递归。
    node 类面不会（node 契约测试只读源码，不回调评审器）。
    """
    if tinfo.get("kind") == "python":
        return True
    joined = " ".join(tinfo.get("cmd", []))
    return ("pytest" in joined) or ("unittest" in joined)


def _all_redundant(touched, tkey):
    """判定本目标下的触达是否全属冗余面（文档/计数同步/注释）。

    保守：只要有一个文件命中关键面关键词，即**不**剔除。
    """
    if not touched:
        return False
    for f in touched:
        low = f.lower()
        # 关键面命中 → 必须消解
        if any(k.lower() in low for k in CRITICAL_FACES):
            return False
        # 测试文件本身 → 不是冗余
        if low.endswith(".test.js") or "/test/" in low or "\\test\\" in low:
            return False
        # 源码文件（非 .md/.txt 留痕）→ 不是冗余
        if not low.endswith((".md", ".txt", ".yml", ".yaml", ".json")):
            return False
    return True


# ============================================================
# 5. 执行
# ============================================================

def _python_exe():
    """定位 python 解释器：sys.executable → python3 → python。

    评审机可能只有 python3（Linux 上没有 python 可执行名），也可能只有 python；
    sys.executable 最稳（就是当前跑评审器的那个解释器）。
    """
    import shutil
    if sys.executable and os.path.exists(sys.executable):
        return sys.executable
    for name in ("python3", "python"):
        p = shutil.which(name)
        if p:
            return p
    return None


def run_target(tkey, root, timeout=180):
    """执行单个测试目标，返回 {key, exit_code, duration, output, executed}。"""
    info = LOCAL_TEST_TARGETS[tkey]
    cwd = os.path.join(root, info["pkg"])
    start = time.time()
    argv = list(info["cmd"])
    if info.get("kind") == "python":
        # python 面的 cmd 不含解释器（注册表里只记「跑什么」）
        exe = _python_exe()
        if not exe:
            return {"key": tkey, "exit_code": 127,
                    "duration": round(time.time() - start, 3),
                    "output": "[tool-missing] 找不到 python 解释器（面跑不起来）",
                    "executed": None}
        argv = [exe] + argv
    # 递归哨兵：子进程里再调评审会被识别为嵌套 → 跳过自递归面（不再无限递归）
    env = os.environ.copy()
    env[NESTED_ENV] = "1"
    try:
        proc = subprocess.run(
            argv, capture_output=True, text=True,
            encoding="utf-8", errors="replace", cwd=cwd, timeout=timeout,
            env=env,
        )
        out = (proc.stdout or "") + (proc.stderr or "")
        return {
            "key": tkey, "exit_code": proc.returncode,
            "duration": round(time.time() - start, 3),
            "output": out[-4000:],
            "executed": _parse_executed(out, info["kind"]),
        }
    except subprocess.TimeoutExpired:
        return {"key": tkey, "exit_code": 124,
                "duration": round(time.time() - start, 3),
                "output": "[timeout %ss]" % timeout, "executed": None}
    except Exception as e:  # noqa
        return {"key": tkey, "exit_code": -1,
                "duration": round(time.time() - start, 3),
                "output": "[error] %s" % e, "executed": None}


def _parse_executed(out, kind):
    """从输出解析**真实执行数**（权责一致的唯一来源）。

    解析不出返回 None —— 绝不拿计划数冒充（对齐 🔴-2 修复口径）。
    """
    import re
    if kind == "node":
        # node --test 汇总，两种 reporter 都要认：
        #   Node 18~22（TAP）：`# pass 11`
        #   Node 24+（spec）：`ℹ pass 11`
        m = re.search(r"^[#\u2139]\s*pass\s+(\d+)", out, re.M)
        if m:
            return int(m.group(1))
        m = re.search(r"^[#\u2139]\s*tests\s+(\d+)", out, re.M)
        if m:
            return int(m.group(1))
        # bug-bench 汇总：`通过率: 22/22 (100%)` → 实跑数取**分母**（总断言数）。
        # 旧写法读成 100（把「通过率 100%」当成 100 例）—— 那是拿百分比冒充例数。
        m = re.search(r"通过率[:：]\s*(\d+)\s*/\s*(\d+)", out)
        if m:
            return int(m.group(2))
        return None
    # python 面：unittest `Ran 103 tests`（标准库）/ pytest `103 passed`（装了 pytest 时）
    m = re.search(r"^Ran\s+(\d+)\s+tests?\b", out, re.M)
    if m:
        return int(m.group(1))
    m = re.search(r"(\d+)\s+passed", out)
    return int(m.group(1)) if m else None


# ============================================================
# 6. 评审主流程
# ============================================================

class LocalReviewer(object):
    """本地评审执行器。"""

    def __init__(self, root_dir=None, timeout=180):
        self.root_dir = root_dir or os.getcwd()
        self.timeout = timeout

    def plan(self, base, head):
        """产出评审计划（跑什么 + 为什么 + 三态计数）。"""
        try:
            files = changed_files(base, head, self.root_dir)
        except BaselineError as e:
            # 基线不可解析 → 保守降级全量（宁多跑不漏跑），绝不返回空计划
            return {
                "mode": "degraded", "degraded": True,
                "degraded_reason": str(e),
                "changed": [], "targets": sorted(LOCAL_TEST_TARGETS),
                "counts": {"added": 0, "dissolved": 0, "legacy": 0, "excluded": 0},
                "nested_skipped": [], "uncovered": False,
                "reason": "基线不可解析 → 保守降级全树重跑",
            }

        added, dissolved = classify_changes(files, base, head, self.root_dir)
        targets, tri = select_targets(files)
        tri["added"], tri["dissolved"] = added, dissolved
        # legacy = 未受本次变更影响的目标
        tri["legacy"] = sorted(set(LOCAL_TEST_TARGETS) - set(targets))

        mode = "incremental" if targets else "none"
        # uncovered：有变更但一个测试面都没命中 → 不是「无变更」，不许当 no-op 绿灯
        uncovered = bool(files) and not targets
        if targets:
            reason = "增量选择：%d 个变更文件 → %d 个受影响测试面" % (
                len(files), len(targets))
        elif uncovered:
            reason = ("有变更但未命中任何测试面（uncovered）→ 不计绿"
                      "（%d 个变更文件）" % len(files))
        else:
            reason = "无增量：计划 0（不兜底补跑）"
        return {
            "mode": mode, "degraded": False, "degraded_reason": None,
            "changed": files, "targets": targets, "counts": {
                "added": len(added), "dissolved": len(dissolved),
                "legacy": len(tri["legacy"]), "excluded": len(tri["excluded"]),
            }, "tri": tri,
            "nested_skipped": tri.get("nested_skipped", []),
            "uncovered": uncovered,
            "reason": reason,
        }

    def review(self, base, head, dry_run=False):
        """完整评审：计划 → 执行 → 结论。返回可序列化的评审报告。"""
        plan = self.plan(base, head)
        results, executed_total = [], 0

        if plan["degraded"]:
            # 降级：全量重跑（保守）
            for tkey in plan["targets"]:
                r = {"key": tkey, "exit_code": 0, "duration": 0.0,
                     "output": "[dry-run]" if dry_run else "", "executed": None} \
                    if dry_run else run_target(tkey, self.root_dir, self.timeout)
                results.append(r)
                executed_total += r.get("executed") or 0
        else:
            for tkey in plan["targets"]:
                r = {"key": tkey, "exit_code": 0, "duration": 0.0,
                     "output": "[dry-run]", "executed": None} \
                    if dry_run else run_target(tkey, self.root_dir, self.timeout)
                results.append(r)
                executed_total += r.get("executed") or 0

        return self._verdict(plan, results, executed_total, dry_run)

    def _verdict(self, plan, results, executed_total, dry_run):
        """产出裁定（fail-closed）。"""
        failed = [r for r in results if r["exit_code"] != 0]
        # 解析不出实跑数 → 不可信（不冒充）
        unparsed = [r["key"] for r in results if r.get("executed") is None]
        # 被递归哨兵跳过的面（命中了但会无限递归）
        nested_skipped = list(plan.get("nested_skipped") or [])
        changed = list(plan.get("changed") or [])

        if dry_run:
            verdict, blocked_reason = "dry-run", None
        elif plan["degraded"]:
            verdict = "blocked"
            blocked_reason = "基线不可解析，已保守降级全量（需人工确认基线）"
        elif failed:
            verdict, blocked_reason = "rejected", None
        elif unparsed:
            verdict = "blocked"
            blocked_reason = "实跑数不可解析（%s）→ 计数不可信，fail-closed" % ",".join(unparsed)
        elif nested_skipped and not results:
            # 全部命中面都被递归哨兵跳过 → 单列 skipped-nested，**不许借道 approved**
            verdict = "blocked"
            blocked_reason = ("skipped-nested：%s 全部被递归哨兵跳过"
                              "（本轮未实跑，不许借道 approved）"
                              % ",".join(nested_skipped))
        elif plan["mode"] == "none":
            if not changed:
                # 真的无变更 → no-op 合法
                verdict, blocked_reason = "no-op", None
            else:
                # **假绿门禁**：有变更却没跑到任何面 → 判 blocked(uncovered)，
                # 不许再报 no-op（= 等价绿灯）。退出码随之非 0。
                verdict = "blocked"
                blocked_reason = ("有变更但未命中任何测试面（uncovered）→ 不计绿"
                                  "（%d 个变更文件）" % len(changed))
        else:
            verdict, blocked_reason = "approved", None

        total_dur = round(sum(r["duration"] for r in results), 3)
        return {
            "verdict": verdict,
            "blocked_reason": blocked_reason,
            "mode": plan["mode"],
            "degraded": plan["degraded"],
            "base": None, "head": None,
            "changed_files": plan.get("changed", []),
            "planned": plan["targets"],
            "counts": plan["counts"],
            "nested_skipped": nested_skipped,
            "uncovered": bool(plan.get("uncovered")),
            # 权责一致：本轮实跑 = 真实解析出的执行数
            "executed_total": executed_total,
            "results": results,
            "failed": [r["key"] for r in failed],
            "duration_total": total_dur,
            "cloud_cpu_saved_est": _est_saved(total_dur),
            "reason": plan["reason"],
        }

    def render_comment(self, report):
        """渲染可回传云端的评审评论（Markdown，含权责一致计数）。"""
        icon = {"approved": "✅", "rejected": "❌",
                "blocked": "⛔", "no-op": "⏭️", "dry-run": "🧪"}.get(
                    report["verdict"], "❓")
        lines = [
            "## %s 本地评审结论（云端零 CPU）" % icon,
            "",
            "> 评审面已下沉本地执行：云端只保留 token 类（LLM 强相关），"
            "评审/跑测为纯 CPU 逻辑，不再按核计费。",
            "",
            "| 项 | 值 |",
            "|---|---|",
            "| 裁定 | `%s` |" % report["verdict"],
            "| 模式 | `%s`%s |" % (
                report["mode"], "（保守降级）" if report["degraded"] else ""),
            "| 增量变更文件 | %d |" % len(report["changed_files"]),
            "| 受影响测试面 | %d |" % len(report["planned"]),
            "| **本轮实跑** | **%d 例** |" % report["executed_total"],
            "| 本地耗时 | %.2fs |" % report["duration_total"],
            "| 估算省下云端 | ≈%.1f 核·秒 |" % report["cloud_cpu_saved_est"],
            "",
        ]
        if report["blocked_reason"]:
            lines += ["**阻断原因**：%s" % report["blocked_reason"], ""]
        if report.get("nested_skipped"):
            lines += ["**递归哨兵跳过（skipped-nested）**：%s"
                      "（本轮未实跑，不许借道 approved）"
                      % ", ".join(report["nested_skipped"]), ""]
        if report.get("uncovered"):
            lines += ["**未覆盖（uncovered）**：%d 个变更文件未命中任何测试面 → 不计绿"
                      % len(report["changed_files"]), ""]
        if report["failed"]:
            lines += ["**失败面**：%s" % ", ".join(report["failed"]), ""]
        lines += [
            "### 各面明细",
            "",
            "| 测试面 | 退出码 | 实跑 | 耗时 |",
            "|---|---|---|---|",
        ]
        for r in report["results"]:
            lines.append("| `%s` | %s | %s | %.2fs |" % (
                r["key"], r["exit_code"],
                r["executed"] if r["executed"] is not None else "不可解析",
                r["duration"]))
        lines += [
            "",
            "---",
            "_计数口径：本轮实跑数为真实解析值；`legacy`（已跑过）%d 个默认不重复。_"
            % report["counts"]["legacy"],
        ]
        return "\n".join(lines)


def _est_saved(local_seconds):
    """估算省下的云端核·秒：按云端 cpus=2 + 模型往返主导（本地纯 CPU）。"""
    # 云端单次评审实测均 208s @2 核 ≈ 416 核·秒；本地纯 CPU 约 1-2s。
    return round(max(0.0, 416.0 - local_seconds * 2), 1)


# ============================================================
# 7. CLI
# ============================================================

def _main(argv):
    import argparse
    ap = argparse.ArgumentParser(
        prog="local_review", description="本地评审执行器（纯 CPU 评审下沉）")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("plan", help="只看评审计划（跑什么）")
    p.add_argument("--base", default="origin/main")
    p.add_argument("--head", default="HEAD")
    p.add_argument("--root", default=None)

    r = sub.add_parser("review", help="执行评审（跑测 + 出结论）")
    r.add_argument("--base", default="origin/main")
    r.add_argument("--head", default="HEAD")
    r.add_argument("--root", default=None)
    r.add_argument("--dry-run", action="store_true")
    r.add_argument("--json", default=None, help="结论落盘路径")

    a = sub.add_parser("comment", help="输出可回传的评论体")
    a.add_argument("--base", default="origin/main")
    a.add_argument("--head", default="HEAD")
    a.add_argument("--root", default=None)

    y = sub.add_parser("relay", help="评审 + 回传云端（三通道降级）")
    y.add_argument("--base", default="origin/main")
    y.add_argument("--head", default="HEAD")
    y.add_argument("--root", default=None)
    y.add_argument("--repo", default=None, help="如 dongdongxiaozu/fenbushijiaohu")
    y.add_argument("--pr", default=None, help="PR 号")
    y.add_argument("--issue", default=None, help="Issue 号")

    d = sub.add_parser("drain-pending",
                       help="清空待发队列（cnb-sync 守护调用：回传上一跳没发出的结论）")
    d.add_argument("--root", default=None)
    d.add_argument("--repo", default=None)
    d.add_argument("--no-post", action="store_true", help="只清点不回传（演练）")

    ns = ap.parse_args(argv)
    root = ns.root or os.getcwd()
    rv = LocalReviewer(root_dir=root)

    if ns.cmd == "plan":
        print(json.dumps(rv.plan(ns.base, ns.head), ensure_ascii=False, indent=2))
        return 0

    if ns.cmd == "review":
        rep = rv.review(ns.base, ns.head, dry_run=ns.dry_run)
        if ns.json:
            with open(ns.json, "w", encoding="utf-8") as f:
                json.dump(rep, f, ensure_ascii=False, indent=2)
            print("结论已落盘：%s" % ns.json)
        print(json.dumps({k: v for k, v in rep.items() if k != "results"},
                         ensure_ascii=False, indent=2))
        return 0 if rep["verdict"] in ("approved", "no-op", "dry-run") else 1

    if ns.cmd == "comment":
        rep = rv.review(ns.base, ns.head)
        print(rv.render_comment(rep))
        return 0 if rep["verdict"] in ("approved", "no-op") else 1

    if ns.cmd == "relay":
        # 同目录模块：保证从任意 cwd 调用都能 import
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import review_relay
        rep = rv.review(ns.base, ns.head)
        md = rv.render_comment(rep)
        rl = review_relay.ReviewRelay(root_dir=root).relay(
            rep, md, repo=ns.repo, pr=ns.pr, issue=ns.issue)
        print(json.dumps({
            "verdict": rep["verdict"],
            "executed_total": rep["executed_total"],
            "duration_total": rep["duration_total"],
            "relay": rl,
        }, ensure_ascii=False, indent=2))
        return 0 if rep["verdict"] in ("approved", "no-op") else 1

    if ns.cmd == "drain-pending":
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        import review_relay
        res = review_relay.ReviewRelay(root_dir=root).drain_pending(
            repo=ns.repo, post=not ns.no_post)
        print(json.dumps({"drained": len(res), "items": res},
                         ensure_ascii=False, indent=2))
        return 0

    return 2


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))
