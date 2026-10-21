# -*- coding: utf-8 -*-
"""
薄壳 · dongjiagoushi 双轴评审（外部机制）
==========================================
把**机制仓**（dongjiagoushi）的评审判断接进**连接仓**的网关。
这正是分层架构要证明的事：评审逻辑住在别的仓库，连接仓只放一个薄壳。

机制侧正门（唯一）：`roles.reviewer.ReviewerRole.do_review(...)`
—— dongjiagoushi `local-agent/roles/reviewer.py`，角色名「架构·评审」。

壳里只做四件事，**不含任何评审判断**：
1. 定位机制（本机可能没 clone → `available()` 返回 False；机制缺席 ≠ 失败）；
2. 把网关的 `ReviewRequest` 翻译成 `do_review` 的入参；
3. 把返回 dict 归一成 `ReviewResult`；
4. 原样保留机制给出的处置标签 —— 网关词汇表与 dongjiagoushi 的
   `collab.disposition.DISPOSITION_ORDER` **逐字一致**，所以不需要翻译表。

两条硬约束
----------
- **`auto_route=False`**：绝不在网关运行期间触发 `awake()` 去唤醒别的角色。
  路由副作用（转交测试 / 打回开发）是调用方的决定，不是「跑一次评审」的副作用。
- **不代造双轴结论**：`do_review` 的 Standards / Spec 两轴是**输入**，由上游
  （LLM 评审意见 / 人工）给出。网关不编造 —— 没给就 `skipped`（缺席），
  而不是伪造「达标」蒙混过关（那是假绿）。

⚠ sys.path 冲突（真实地雷）
----------------------------
dongjiagoushi 的 `local-agent/` 与本仓的 `local-agent/` **都有 `hybrid/` 包**。
所以本壳把它 **append** 到 `sys.path` 末尾（不是 insert 到最前），
让本仓的 `hybrid` 优先解析；`roles` / `collab` / `review_metrics` 是本仓没有的，
仍然能从机制仓解析到。改成 insert(0) 会静默把本仓的 hybrid 换掉。
"""

import os
import sys
import time

from review_gateway.contract import (
    ReviewResult, ReviewShell, STATUS_OK, STATUS_SKIPPED,
    disposition_to_gate,
)

__version__ = "v1.0"

#: 机制仓 local-agent 目录的候选位置（按序探测）
# 仓内镜像路径按本文件位置推导（shells/ → review_gateway/ → local-agent/ → 仓根），
# 不写死绝对路径 —— 本仓整体搬走后仍能定位到 mirror 下的机制仓。
_REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__))))
_CANDIDATES = (
    os.environ.get("DONGJIAGOUSHI_LOCAL_AGENT") or "",
    os.path.join(_REPO_ROOT, "mirror", "dongjiagoushi", "local-agent"),
    "E:/dongjiagoushi/local-agent",
)

_PATH_ADDED = []


def _find_mechanism(root=None):
    """定位机制仓的 local-agent 目录；找不到返回 None。"""
    cands = list(_CANDIDATES)
    if root:
        cands.insert(0, os.path.join(root, "mirror", "dongjiagoushi", "local-agent"))
    for c in cands:
        if c and os.path.isfile(os.path.join(c, "roles", "reviewer.py")):
            return os.path.abspath(c)
    return None


def _ensure_path(local_agent):
    """append（**不是** insert）—— 见模块顶部「sys.path 冲突」。"""
    if local_agent not in sys.path:
        sys.path.append(local_agent)
        _PATH_ADDED.append(local_agent)


class DongjiagoushiReviewShell(ReviewShell):
    """双轴评审壳：机制在 dongjiagoushi，本壳只连接。"""

    id = "dongjiagoushi-review"
    description = "dongjiagoushi 双轴评审（Standards × Spec）→ 规范处置标签"

    # ------------------------------------------------------------
    # 可用性
    # ------------------------------------------------------------

    def available(self, request):
        local_agent = _find_mechanism(request.root)
        if not local_agent:
            return False, ("dongjiagoushi 机制不在本机（clone 到 "
                           "mirror/dongjiagoushi 或设 DONGJIAGOUSHI_LOCAL_AGENT）")
        _ensure_path(local_agent)
        try:
            from roles.reviewer import ReviewerRole          # noqa: F401
        except Exception as e:                               # noqa: BLE001
            return False, "机制导入失败：%s" % e

        axes = (request.context or {}).get("axes") or {}
        if not (axes.get("standards_axis") or axes.get("spec_axis")):
            # 不代造双轴结论 —— 缺输入是「本次不适用」，不是「评审失败」。
            return False, ("未提供双轴结论（context.axes.standards_axis / "
                           "spec_axis）——评审判断不由网关代造")
        return True, ""

    # ------------------------------------------------------------
    # 执行
    # ------------------------------------------------------------

    def run(self, request):
        t0 = time.time()
        local_agent = _find_mechanism(request.root)
        if not local_agent:
            return ReviewResult(self.id, status=STATUS_SKIPPED,
                                disposition="proceed",
                                reason="机制不在本机（缺席，非失败）")
        _ensure_path(local_agent)
        from roles.reviewer import ReviewerRole

        ctx = dict(request.context or {})
        axes = dict(ctx.get("axes") or {})
        task_key = ctx.get("task_key") or "%s:%s..%s" % (
            request.event, request.base, request.head)

        rep = ReviewerRole().do_review(
            task_key=task_key,
            source=ctx.get("source") or "%s %s..%s" % (
                request.event, request.base, request.head),
            diff_scope=ctx.get("diff_scope", ""),
            spec_ref=ctx.get("spec_ref", ""),
            standards_axis=axes.get("standards_axis"),
            spec_axis=axes.get("spec_axis"),
            severity_hint=ctx.get("severity_hint", ""),
            issue_ref=str(ctx.get("issue_ref") or ""),
            auto_route=False,      # 绝不唤醒别的角色（见模块顶部硬约束）
        )

        disposition = rep.get("disposition") or "human"
        complete = bool(rep.get("review_complete"))
        note = rep.get("note") or ""

        findings = []
        if note:
            findings.append(note)
        ax = rep.get("axis_report")
        if isinstance(ax, dict):
            for k in ("🔴", "blocking", "findings", "issues"):
                v = ax.get(k)
                if isinstance(v, list):
                    findings.extend(str(x) for x in v)

        return ReviewResult(
            self.id,
            status=STATUS_OK,
            verdict=disposition_to_gate(disposition),
            disposition=disposition,
            # 判断类机制的「真实执行数」= 1 次评审（不是测试例数，不冒充）
            executed=1,
            duration=round(time.time() - t0, 3),
            findings=findings,
            artifacts={
                "axis_report": ax,
                "route_type": rep.get("route_type"),
                "axes_complete": rep.get("axes_complete"),
                "review_complete": complete,
                "effectiveness": rep.get("effectiveness"),
                "task_key": task_key,
                "mechanism": "dongjiagoushi:local-agent/roles/reviewer.py",
            },
            cost={"class": "local-judge", "note": "确定性判断，无 LLM 往返"},
            reason="双轴%s → 处置 %s" % ("完整" if complete else "不完整", disposition),
            blocked_reason=None if complete else (note or "评审未走完双轴，禁止放行"),
        )


SHELL = DongjiagoushiReviewShell()
