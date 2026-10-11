# -*- coding: utf-8 -*-
"""
评审网关 · 路由（Router）
==========================
**路由**层：回答「这次事件该跑哪些评审机制」。

规则写在 registry.json 的 `routes` 数组里（声明式，不改代码即可调整）::

    {
      "id": "pr-incremental-gate",
      "events": ["pull_request"],
      "match": {"changed_any": ["packages/**", "bug-bench/**"]},
      "mechanisms": ["local-test"],
      "reason": "PR 有代码变更 → 本地跑增量测试"
    }

`match` 支持的谓词（全部满足才算命中，即 AND）：
  - ``always: true``            恒真（用于「无论如何都要跑」的机制）
  - ``changed_any: [glob]``     任一变更文件命中任一 glob
  - ``changed_all: [glob]``     每个 glob 都至少有一个变更文件命中
  - ``changed_none: [glob]``    没有任何变更文件命中
  - ``min_changed: N``          变更文件数 ≥ N

路由只做**选择**，不执行、不判断结论。选完交给中间件。
"""

import fnmatch

from review_gateway import registry

__version__ = "v1.0"


def _match_any(paths, globs):
    for p in paths:
        for g in globs:
            if fnmatch.fnmatch(p, g):
                return True, p, g
    return False, None, None


def _match_all(paths, globs):
    """每个 glob 都要有文件命中；返回 (bool, 未命中的 glob 列表)。"""
    missing = []
    for g in globs:
        hit = any(fnmatch.fnmatch(p, g) for p in paths)
        if not hit:
            missing.append(g)
    return (not missing), missing


def match_rule(rule, request):
    """判断单条规则是否命中。返回 (bool, reason)。"""
    events = rule.get("events")
    if events and request.event not in events:
        return False, "事件 %s 不在 %s" % (request.event, events)

    m = rule.get("match") or {}
    paths = request.changed_files

    if m.get("always"):
        return True, "always"

    if "min_changed" in m and len(paths) < int(m["min_changed"]):
        return False, "变更文件数 %d < %d" % (len(paths), int(m["min_changed"]))

    if m.get("changed_none"):
        hit, p, g = _match_any(paths, m["changed_none"])
        if hit:
            return False, "变更命中排除项 %s（%s）" % (g, p)

    if m.get("changed_any"):
        hit, p, g = _match_any(paths, m["changed_any"])
        if not hit:
            return False, "变更未命中 %s" % (m["changed_any"],)

    if m.get("changed_all"):
        ok, missing = _match_all(paths, m["changed_all"])
        if not ok:
            return False, "变更未覆盖 %s" % (missing,)

    # 没有任何谓词且非 always → 视为恒真（规则只按事件筛）
    return True, rule.get("reason") or "命中规则 %s" % rule.get("id")


class RouteDecision(object):
    """一次路由判定的结果（可序列化，供留痕）。"""

    def __init__(self, request, hits=None, skipped=None):
        self.request = request
        self.hits = list(hits or [])          # [{"id","rule","reason"}]
        self.skipped = list(skipped or [])    # [{"id","reason"}]

    def ids(self):
        return [h["id"] for h in self.hits]

    def to_dict(self):
        return {
            "event": self.request.event,
            "mechanisms": list(self.hits),
            "skipped_by_router": list(self.skipped),
            "ids": self.ids(),
        }

    def __repr__(self):
        return "<RouteDecision %s → %s>" % (self.request.event, self.ids())


def route(request):
    """按 registry.json 的 routes 选出本次要跑的机制（保序去重）。"""
    hits, seen = [], set()
    skipped = []

    for rule in registry.routes():
        ok, why = match_rule(rule, request)
        if not ok:
            continue
        for mid in rule.get("mechanisms", []):
            if mid in seen:
                continue
            entry = registry.get(mid)
            if entry is None:
                # 路由指到未登记的机制 → 记下来，不静默丢
                skipped.append({"id": mid, "reason": "路由命中但机制未登记（规则 %s）"
                                % rule.get("id")})
                continue
            if not entry.get("enabled", True):
                skipped.append({"id": mid, "reason": "机制已下线（enabled=false）"})
                continue
            seen.add(mid)
            hits.append({"id": mid, "rule": rule.get("id"), "reason": why})

    return RouteDecision(request, hits, skipped)
