# -*- coding: utf-8 -*-
"""
评审网关 · 壳契约（Shell Contract）
====================================
分层评审架构的**最内层契约**：约定「评审机制 ↔ 薄壳 ↔ 网关」之间怎么说话。

分层（自外向内，逐层解耦）::

    middleware  中间件   统一入口 / 生命周期 / 留痕 / 失败隔离
    registry    管理     机制登记表（改一个 JSON 即可动态增减）
    router      路由     事件 × 变更面 → 本次该跑哪些机制
    shells      薄壳     每种评审一个壳，**只做连接**，不含评审逻辑
    mechanisms  机制     评审逻辑本身（可住在别的仓库，如 dongjiagoushi）

为什么这样分
------------
评审机制散落在两个仓库：连接仓（本仓）负责「什么时候触发、怎么在连接时协作」，
机制仓（dongjiagoushi）负责「评审本身怎么判」。把触发/协作留在连接仓、
把判断留在机制仓，中间用**薄壳**对接 —— 换机制只动壳与登记表，不动网关。

设计铁律（四条，改动本模块前先读）
----------------------------------
1. **壳不含逻辑**：壳只做「契约翻译 + 调用 + 结果归一」。评审判断留在机制里，
   壳里出现业务判断即为越界。
2. **权责一致**：`executed` 必须是**真实执行数**；解析不出就写 `None`（标记
   不可信），绝不用计划数冒充。这条是从实测事故里长出来的。
3. **fail-closed**：没有任何机制成功跑过 → 绝不产出「通过」，一律升级 `human`。
   宁可要人来看，也不许假绿。
4. **机制缺席 ≠ 失败**：机制不可用 → `skipped` + 原因，其余机制照跑，
   整体链路不断。
"""

__version__ = "v1.0"

# ============================================================
# 1. 词汇表（两套，别混用）
# ============================================================

#: 门禁裁定（gate verdict）—— 本仓 local-agent/review 沿用的一套，管「过没过」
GATE_VERDICTS = ("approved", "rejected", "blocked", "no-op", "dry-run")

#: 处置标签（disposition）—— 架构体系 @架构·评审 的对外契约，管「接下来干什么」
DISPOSITIONS = ("merge", "proceed", "fix_bug", "research", "human", "consult", "vote")

#: 壳的执行状态
STATUS_OK = "ok"
STATUS_SKIPPED = "skipped"
STATUS_ERROR = "error"
STATUSES = (STATUS_OK, STATUS_SKIPPED, STATUS_ERROR)

#: 门禁裁定 → 处置标签的**默认**映射（壳可覆盖：合并门禁上 approved 应给 `merge`）
GATE_TO_DISPOSITION = {
    "approved": "proceed",
    "rejected": "fix_bug",
    "blocked": "human",
    "no-op": "proceed",
    "dry-run": "proceed",
}

#: 处置标签的严重度：聚合时**取最高**（fail-closed 的落点）
#: 数值只用于比较大小，不对外暴露。
DISPOSITION_SEVERITY = {
    "merge": 10,      # 可合，最低
    "proceed": 20,    # 可推进
    "research": 50,   # 需先调研
    "consult": 60,    # 需协商
    "vote": 60,       # 需表决
    "fix_bug": 80,    # 有缺陷，必须修
    "human": 100,     # 必须人来看，最高
}


def gate_to_disposition(gate_verdict, merge_gate=False):
    """门禁裁定 → 处置标签。

    `merge_gate=True` 时 `approved` 升级为 `merge`（合并门禁语境）。
    未知裁定 → `human`（不认识的结论一律不放过）。
    """
    if merge_gate and gate_verdict == "approved":
        return "merge"
    return GATE_TO_DISPOSITION.get(gate_verdict, "human")


def severity(disposition):
    """处置标签的严重度（未知标签按最高处理，fail-closed）。"""
    return DISPOSITION_SEVERITY.get(disposition, 100)


#: 处置标签 → 门禁裁定的**回译**（保持既有消费方不断链）
#: 现有 `.cnb.yml` 合并门禁读的是 `approved`，网关产出处置标签后回译一次，
#: 老消费方不用改；`research/consult/vote` 都是「还不能放行」，回译 `blocked`。
DISPOSITION_TO_GATE = {
    "merge": "approved",
    "proceed": "approved",
    "fix_bug": "rejected",
    "human": "blocked",
    "research": "blocked",
    "consult": "blocked",
    "vote": "blocked",
}


def disposition_to_gate(disposition):
    """处置标签 → 门禁裁定。未知标签 → `blocked`（不认识的结论不放行）。"""
    return DISPOSITION_TO_GATE.get(disposition, "blocked")


# ============================================================
# 2. 请求 / 结果
# ============================================================

class ReviewRequest(object):
    """一次评审请求（中间件构造 → 交给壳）。纯数据，可序列化。"""

    def __init__(self, event, base, head, root,
                 changed_files=None, repo=None, context=None):
        self.event = event                    # pull_request / push / issue_comment / manual
        self.base = base                      # 基线 ref
        self.head = head                      # 目标 ref
        self.root = root                      # 仓库根（本地绝对路径）
        self.changed_files = list(changed_files or [])
        self.repo = repo                      # 如 dongdongxiaozu/jixianquohe
        self.context = dict(context or {})    # pr 号 / issue 号 / 触发人等自由字段

    def to_dict(self):
        return {
            "event": self.event, "base": self.base, "head": self.head,
            "root": self.root, "repo": self.repo,
            "changed_files": list(self.changed_files),
            "context": dict(self.context),
        }

    def __repr__(self):
        return "<ReviewRequest %s %s..%s files=%d>" % (
            self.event, self.base, self.head, len(self.changed_files))


class ReviewResult(object):
    """一个壳跑完的归一化结果（壳 → 中间件）。

    约定：
      - `executed` 是**真实执行数**；`None` = 解析不出（不可信，会被判 blocked）。
      - `verdict` 是门禁裁定，`disposition` 是处置标签；两者可只填一个，
        中间件会用 `GATE_TO_DISPOSITION` 补齐。
    """

    def __init__(self, mechanism, status=STATUS_OK, verdict=None,
                 disposition=None, executed=None, duration=0.0,
                 findings=None, artifacts=None, cost=None, reason="",
                 blocked_reason=None):
        self.mechanism = mechanism
        self.status = status
        self.verdict = verdict
        self.disposition = disposition
        self.executed = executed
        self.duration = round(float(duration or 0.0), 3)
        self.findings = list(findings or [])
        self.artifacts = dict(artifacts or {})
        self.cost = dict(cost or {})
        self.reason = reason
        self.blocked_reason = blocked_reason

    def resolved_disposition(self, merge_gate=False):
        """取处置标签；没给就用门禁裁定映射；都没有 → `human`（不放过）。"""
        if self.disposition:
            return self.disposition
        if self.verdict:
            return gate_to_disposition(self.verdict, merge_gate=merge_gate)
        return "human"

    def to_dict(self, merge_gate=False):
        return {
            "mechanism": self.mechanism,
            "status": self.status,
            "verdict": self.verdict,
            "disposition": self.resolved_disposition(merge_gate=merge_gate),
            "executed": self.executed,
            "duration": self.duration,
            "findings": list(self.findings),
            "artifacts": dict(self.artifacts),
            "cost": dict(self.cost),
            "reason": self.reason,
            "blocked_reason": self.blocked_reason,
        }

    def __repr__(self):
        return "<ReviewResult %s %s/%s>" % (
            self.mechanism, self.status, self.verdict)


def skipped(mechanism, reason):
    """机制不可用 → 跳过（不算失败，链路不断）。"""
    return ReviewResult(mechanism, status=STATUS_SKIPPED,
                        disposition="proceed", reason=reason)


def errored(mechanism, reason):
    """机制跑了但炸了 → 升级人工（fail-closed）。"""
    return ReviewResult(mechanism, status=STATUS_ERROR,
                        disposition="human", reason=reason,
                        blocked_reason=reason)


# ============================================================
# 3. 聚合（fail-closed 的落点）
# ============================================================

def aggregate(results, merge_gate=False):
    """把多个壳的结果聚合成一次评审的总结论。

    规则（按优先级）：
      1. 没有任何 `ok` 结果 → `human`（**绝不假绿**，这是本函数的全部意义）；
      2. 有 `error` → `human`；
      3. 否则取所有处置标签里**最严重**的那个（`fix_bug` 压过 `proceed`）。

    返回 `(disposition, reason)`。
    """
    results = list(results)
    if not results:
        return "human", "无机制被路由命中（未做任何评审，不可视为通过）"

    ok = [r for r in results if r.status == STATUS_OK]
    errored_ = [r for r in results if r.status == STATUS_ERROR]

    if not ok:
        names = ", ".join(r.mechanism for r in results)
        return "human", "全部机制未能执行（%s）→ 无人评过，不可视为通过" % names

    if errored_:
        names = ", ".join(r.mechanism for r in errored_)
        return "human", "机制执行异常（%s）→ fail-closed 升级人工" % names

    worst, worst_r = None, None
    for r in ok:
        d = r.resolved_disposition(merge_gate=merge_gate)
        if worst is None or severity(d) > severity(worst):
            worst, worst_r = d, r

    if worst is None:
        return "human", "无有效处置标签 → fail-closed"

    ran = [r for r in ok if r.status == STATUS_OK and r.disposition != "proceed"]
    return worst, "取最严重结论：%s（来自 %s）" % (worst, worst_r.mechanism)


class ReviewShell(object):
    """薄壳基类（鸭子类型即可，继承只为少写样板）。

    子类必须提供：
      - `id`     与 registry.json 里的机制 id 一致
      - `available(request)` → `(bool, reason)`
      - `run(request)`       → `ReviewResult`

    记住：壳里**不许**出现评审判断，只做连接与翻译。
    """

    id = None
    description = ""

    def available(self, request):
        return True, ""

    def run(self, request):
        raise NotImplementedError("壳 %r 必须实现 run()" % self.id)
