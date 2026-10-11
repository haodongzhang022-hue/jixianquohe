# -*- coding: utf-8 -*-
"""
薄壳 · 云端 token 类评审（cloud-npc）—— 外包（handoff）壳
==========================================================
这一类机制**不在本地执行**：它是 LLM 强相关的代码审查（`npc:go`），
按用户定的分工原则「用 token 的用云端没问题」，**应当**留在云端。

那为什么还要给它一个壳？因为「分工」必须**可被机器读出**：

  - 路由命中它 → 留痕里明确记一条「本次评审包含云端 token 类机制，
    由 .cnb.yml 云端 stage 执行」，而不是让它从本地视角里凭空消失；
  - 本地若把它也算进「已评审」就是**假绿**；算成「失败」又冤枉云端。
    所以它的状态是 `skipped` + 明确原因 —— 既不计入通过，也不拉低结论。

这个壳是 handoff 类的样板：**壳可以什么都不执行，但不能什么都不说。**
"""

from review_gateway.contract import ReviewShell, ReviewResult, STATUS_SKIPPED


class CloudNpcShell(ReviewShell):
    id = "cloud-npc"
    description = "云端 LLM 代码审查（token 类，保留云端，本地只做交接留痕）"

    def available(self, request):
        # 云端机制在本地永远「不可执行」，但这不叫失败 —— 叫分工。
        return False, ("token 类（LLM 强相关）机制，按分工保留云端执行；"
                       "本地不重复跑，只登记交接")

    def run(self, request):                              # pragma: no cover
        # available() 恒为 False，正常路径不会走到这里；保留以防契约变化。
        return ReviewResult(
            mechanism=self.id, status=STATUS_SKIPPED, disposition="proceed",
            reason="云端 token 类机制由 .cnb.yml 云端 stage 执行（本地不执行）",
            cost={"class": "cloud-token", "cloud_cpu_saved_est": 0.0},
        )


SHELL = CloudNpcShell()
