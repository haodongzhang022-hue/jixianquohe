# -*- coding: utf-8 -*-
"""
评审网关 · 机制管理（Registry）
================================
**管理**层：登记「本仓认得哪些评审机制」，并把每个机制绑到一个薄壳上。

一个机制的登记项（registry.json → mechanisms.<id>）::

    {
      "shell":       "local_test",        # 薄壳模块名（shells/<name>.py，需暴露 SHELL）
      "kind":        "gate",              # gate 门禁 / judge 判断 / metric 度量 / handoff 外包
      "cost_class":  "local",             # local 纯CPU本地 / cloud-token LLM云端 / cloud-cpu 禁止
      "enabled":     true,                # 关掉即下线该机制（动态增减）
      "origin":      "jixianquohe:local-agent/review",
      "description": "……",
      "emits":       ["approved", "rejected", "blocked", "no-op"]
    }

**动态增减**：加机制 = 放一个壳文件 + 加一条登记项；下线 = `enabled: false`。
网关、路由、中间件都不用改 —— 这是本层存在的全部理由。

`discover()` 会交叉核对「登记了但没壳」与「有壳但没登记」，两种都报出来。
"""

import importlib
import json
import os
import sys
import threading

__version__ = "v1.0"

_HERE = os.path.dirname(os.path.abspath(__file__))
_PKG_PARENT = os.path.dirname(_HERE)          # local-agent/
_SHELLS_DIR = os.path.join(_HERE, "shells")
_REGISTRY_PATH = os.path.join(_HERE, "registry.json")

_lock = threading.Lock()
_cache = None
_shells = {}


def _ensure_importable():
    """让 `import review_gateway.*` 在任意 cwd 下都成立。"""
    if _PKG_PARENT not in sys.path:
        sys.path.insert(0, _PKG_PARENT)


def registry_path():
    return _REGISTRY_PATH


def load():
    """加载 registry.json（带缓存）。文件缺失 → 明确报错，不静默降级。"""
    global _cache
    with _lock:
        if _cache is None:
            if not os.path.isfile(_REGISTRY_PATH):
                # 这条错误是刻意写死的：同仓 local-agent/hybrid/registry.py 就是
                # 因为 registry.json 没进版本库而长期静默不可用，别再犯。
                raise IOError(
                    "评审网关登记表缺失：%s\n"
                    "（registry.json 必须随代码一起进版本库；"
                    "缺失时不允许静默降级为空机制表）" % _REGISTRY_PATH)
            with open(_REGISTRY_PATH, "r", encoding="utf-8") as f:
                _cache = json.load(f)
        return _cache


def reload():
    """强制重载（改完 registry.json 后可调用，便于热增删机制）。"""
    global _cache, _shells
    with _lock:
        _cache = None
        _shells = {}
    return load()


def version():
    return load().get("version", "unknown")


def mechanisms():
    """全部登记项（dict: id → entry）。"""
    return dict(load().get("mechanisms", {}))


def all_ids(only_enabled=False):
    ms = mechanisms()
    if only_enabled:
        return sorted(k for k, v in ms.items() if v.get("enabled", True))
    return sorted(ms)


def get(mid):
    """取单个机制登记项；不存在 → None。"""
    return mechanisms().get(mid)


def enabled(mid):
    e = get(mid)
    return bool(e and e.get("enabled", True))


def routes():
    """路由规则表（见 router.py 解释其语义）。"""
    return list(load().get("routes", []))


# ============================================================
# 壳装载
# ============================================================

def shell_for(mid):
    """取某机制的壳实例（带缓存）。壳模块需暴露 `SHELL` 或 `Shell`。

    失败一律抛出 —— 登记了机制却装不上壳，是配置错误，必须让人看见。
    """
    entry = get(mid)
    if entry is None:
        raise KeyError("未登记的评审机制：%s" % mid)
    shell_name = entry.get("shell")
    if not shell_name:
        raise KeyError("机制 %s 未指定 shell" % mid)

    with _lock:
        if shell_name in _shells:
            return _shells[shell_name]

    _ensure_importable()
    mod = importlib.import_module("review_gateway.shells.%s" % shell_name)

    inst = getattr(mod, "SHELL", None)
    if inst is None:
        cls = getattr(mod, "Shell", None)
        inst = cls() if cls is not None else None
    if inst is None:
        raise AttributeError(
            "壳模块 shells/%s.py 未暴露 SHELL 或 Shell" % shell_name)

    declared = getattr(inst, "id", None)
    if declared != mid:
        raise AttributeError(
            "壳 id 与登记项不一致：registry[%s].shell=%s 但壳自报 id=%r"
            % (mid, shell_name, declared))

    with _lock:
        _shells[shell_name] = inst
    return inst


def discover():
    """交叉核对登记表与壳目录，返回 {registered_no_shell, shell_no_registry}。

    两类问题都要暴露：登记了没壳 = 机制不可用；有壳没登记 = 死代码/漏登记。
    """
    _ensure_importable()
    reg = mechanisms()
    want = set(v.get("shell") for v in reg.values() if v.get("shell"))

    have = set()
    if os.path.isdir(_SHELLS_DIR):
        for fn in os.listdir(_SHELLS_DIR):
            if fn.endswith(".py") and fn != "__init__.py":
                have.add(fn[:-3])

    return {
        "registered_no_shell": sorted(want - have),
        "shell_no_registry": sorted(have - want),
        "registered": len(reg),
        "shell_files": sorted(have),
    }


def summary():
    """登记表概览（数量 / 按 kind / 按 cost_class / 启用情况）。"""
    ms = mechanisms()
    by_kind, by_cost = {}, {}
    for e in ms.values():
        by_kind[e.get("kind", "?")] = by_kind.get(e.get("kind", "?"), 0) + 1
        by_cost[e.get("cost_class", "?")] = by_cost.get(e.get("cost_class", "?"), 0) + 1
    return {
        "version": version(),
        "total": len(ms),
        "enabled": len([1 for e in ms.values() if e.get("enabled", True)]),
        "by_kind": by_kind,
        "by_cost_class": by_cost,
        "routes": len(routes()),
        "ids": all_ids(),
    }
