# -*- coding: utf-8 -*-
"""
评审网关（Review Gateway）· 分层评审架构
==========================================
把「什么时候触发评审、怎么在连接时协作」收进**连接仓**，把「评审怎么判」留在
**机制仓**（dongjiagoushi 等），中间用**薄壳**对接 —— 于是评审机制可以动态增减、
灵活调整，而网关本身不用改。

分层
----
::

    middleware  中间件   统一入口 / 生命周期 / 留痕 / 失败隔离
        │
    registry    管理     机制登记表 registry.json（改一个 JSON 即增删机制）
    router      路由     事件 × 变更面 → 本次该跑哪些机制（声明式规则）
        │
    shells      薄壳     每种评审一个壳，**只做连接**，不含评审逻辑
        │
    mechanisms  机制     评审逻辑本身（可住在别的仓库）

快速上手
--------
::

    python local-agent/review_gateway/cli.py list       # 有哪些机制
    python local-agent/review_gateway/cli.py route      # 本次该跑哪些（不执行）
    python local-agent/review_gateway/cli.py run        # 跑一次完整评审
    python local-agent/review_gateway/cli.py relay      # 跑 + 回传云端

加一种评审机制
--------------
1. 放一个壳文件 `shells/<name>.py`，暴露 `SHELL`，其 `id` 与登记项一致；
2. 在 `registry.json` 的 `mechanisms` 里加一条，并把 id 挂到某条 `routes` 规则上。
   完事 —— 中间件、路由、CLI、任务卡都自动认得它。

设计铁律
--------
1. **壳不含逻辑**；2. **权责一致**（实跑数不许冒充）；
3. **fail-closed**（无机制成功执行 → `human`，绝不假绿）；
4. **机制缺席 ≠ 失败**（不可用即 `skipped`，其余机制照跑，链路不断）。
详见 `contract.py` 顶部。
"""

from review_gateway import contract, registry, router, middleware   # noqa: F401
from review_gateway.contract import (                               # noqa: F401
    ReviewRequest, ReviewResult, ReviewShell,
    GATE_VERDICTS, DISPOSITIONS, STATUSES,
    gate_to_disposition, disposition_to_gate, severity, aggregate,
)
from review_gateway.middleware import (                             # noqa: F401
    run, build_request, changed_files, render_comment, BaselineError,
)

__version__ = "v1.0"
__all__ = [
    "contract", "registry", "router", "middleware",
    "ReviewRequest", "ReviewResult", "ReviewShell",
    "GATE_VERDICTS", "DISPOSITIONS", "STATUSES",
    "gate_to_disposition", "disposition_to_gate", "severity", "aggregate",
    "run", "build_request", "changed_files", "render_comment", "BaselineError",
]
