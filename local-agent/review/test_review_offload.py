# -*- coding: utf-8 -*-
"""
test_review_offload.py · 评审本地化回归护栏
==============================================
锁住「评审/跑测下沉本地、云端只留 token 类」这一分工，防止它被静默改回。

背景：云端 NPC 评审构建平均 208s/次、累计 4580s（占全部云构建约 87%），
其中墙钟主体是模型往返，但云端按核计费 → 「等模型」被按 CPU 核时收钱。
根因不是某次写错，而是**纯 CPU 的评审被放在了按核计费的云端**。
这类回归不会报错、只会慢慢烧钱，所以必须用断言锁住。

运行（在仓根下）：
  python -m pytest local-agent/review/test_review_offload.py -v
  或直跑：python local-agent/review/test_review_offload.py
  或纯标准库（评审机可能没装 pytest）：
  python -m unittest discover -s local-agent -t local-agent
"""
import os
import re
import subprocess
import sys
import unittest

_HERE = os.path.dirname(os.path.abspath(__file__))
_LOCAL_AGENT = os.path.dirname(_HERE)      # local-agent/（review 包的父目录）
_ROOT = os.path.dirname(_LOCAL_AGENT)      # 仓根
# 两个都要：local-agent/ 让 `from review import ...` 可解析（评审机跑 unittest 时
# 不一定把包父目录放进 sys.path → ModuleNotFoundError）；仓根保留给仓内其它引用。
for _p in (_LOCAL_AGENT, _ROOT):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from review import local_review  # noqa: E402  （包级 import 也要能解析）
from review.local_review import (  # noqa: E402
    LOCAL_TEST_TARGETS, LocalReviewer, BaselineError, select_targets,
    changed_files, classify_changes, _parse_executed,
)

CNB_YML = os.path.join(_ROOT, ".cnb.yml")


def _read_cnb():
    with open(CNB_YML, "r", encoding="utf-8") as f:
        return f.read()


class TestCloudNoCpuHeavyTests(unittest.TestCase):
    """L1：云端流水线不得再跑 CPU 密集测试（评审面已下沉）。"""

    def test_no_npm_test_in_cloud_pipeline(self):
        """云端 .cnb.yml 不得出现 `npm test` —— 那是纯 CPU 跑测，已下沉本地。"""
        txt = _read_cnb()
        self.assertNotIn("npm test", txt,
                         "云端流水线又跑起了 npm test（纯 CPU 跑测应下沉本地）")

    def test_no_bug_bench_in_cloud_pipeline(self):
        """云端不得直跑 node bug-bench —— bug-bench 由本地执行器接住。"""
        txt = _read_cnb()
        self.assertNotIn("node bug-bench", txt,
                         "云端流水线又直跑 bug-bench（应下沉本地）")

    def test_no_packages_cd_test_in_cloud(self):
        """云端不得出现 `cd packages/... && npm test` 形态的跑测。"""
        txt = _read_cnb()
        self.assertIsNone(
            re.search(r"cd\s+packages/\S+\s*&&\s*npm\s+test", txt),
            "云端流水线出现 packages 跑测（应下沉本地）",
        )

    def test_local_handoff_stage_present(self):
        """必须存在下发本地评审任务卡的 stage（链路不断的锚点）。"""
        txt = _read_cnb()
        self.assertIn("下发本地评审任务卡", txt,
                      "缺少本地评审任务卡下发 stage，链路会断")
        self.assertIn("local-agent/review/local_review.py", txt,
                      "任务卡未指向本地评审执行器")

    def test_llm_review_still_in_cloud(self):
        """token 类（LLM 代码审查）应保留云端 —— 不是把所有评审都搬走。"""
        txt = _read_cnb()
        self.assertIn("type: npc:go", txt, "LLM 代码审查被误删（token 类应留云端）")
        self.assertIn("代码审查", txt, "缺少 LLM 代码审查 stage")


class TestIncrementalSelection(unittest.TestCase):
    """L2：只跑增量（三态口径），无增量不兜底补跑。"""

    def test_no_changes_yields_empty_plan(self):
        """无变更 → 计划 0（不得兜底补跑，纯属冗余）。"""
        targets, _ = select_targets([])
        self.assertEqual(targets, [], "无增量却给出计划 = 冗余兜底")

    def test_core_change_selects_core(self):
        """packages/core 变更 → 命中 core 面。"""
        targets, _ = select_targets(["packages/core/src/session/index.js"])
        self.assertIn("core", targets)

    def test_bug_bench_change_selects_bug_bench(self):
        targets, _ = select_targets(["bug-bench/cases/case-01/buggy.js"])
        self.assertIn("bug-bench", targets)

    def test_unrelated_doc_change_selects_nothing(self):
        """纯文档变更不触发源码测试面。"""
        targets, _ = select_targets(["docs/architecture/06-进度对齐.md"])
        self.assertEqual(targets, [], "纯文档变更不应触发测试面")

    def test_legacy_not_included(self):
        """未受本次变更影响的目标属 legacy，默认不重复。"""
        targets, _ = select_targets(["packages/core/src/session/index.js"])
        self.assertNotIn("compute", targets, "无关目标被夹带进来（冗余）")


class TestCounterIntegrity(unittest.TestCase):
    """L3：权责一致 —— 实跑数必须来自真实解析，禁止拿计划数冒充。"""

    def test_parse_node_pass(self):
        self.assertEqual(_parse_executed("# pass 11\n# fail 0\n", "node"), 11)

    def test_parse_bug_bench_rate(self):
        self.assertEqual(_parse_executed("通过率: 22/22 (100%)\n", "node"), 22)

    def test_unparsed_returns_none_not_plan(self):
        """解析不出 → None（绝不返回计划数冒充实跑数）。"""
        self.assertIsNone(_parse_executed("随便什么输出", "node"))

    def test_bad_baseline_degrades_loudly(self):
        """基线不可解析 → 保守降级（全量重跑）且显式留痕，绝不静默空计划。"""
        rv = LocalReviewer(root_dir=_ROOT)
        plan = rv.plan("no-such-ref-xyz", "HEAD")
        self.assertTrue(plan["degraded"], "基线不可解析却未标记降级")
        self.assertTrue(plan["degraded_reason"], "降级原因未留痕")
        self.assertTrue(plan["targets"], "降级后计划为空 = 假绿（最危险）")

    def test_bad_baseline_raises_low_level(self):
        """底层 changed_files 对不可解析基线必须抛错（「查不到」≠「没有」）。"""
        with self.assertRaises(BaselineError):
            changed_files("no-such-ref-xyz", "HEAD", _ROOT)


class TestReviewerEndToEnd(unittest.TestCase):
    """L4：本地评审端到端可跑（真实执行，产出可信结论）。"""

    def test_review_runs_and_counts_real(self):
        """对真实提交区间跑评审：裁定可信、实跑数为真实值。"""
        head = subprocess.run(
            ["git", "rev-parse", "HEAD"], capture_output=True, text=True,
            cwd=_ROOT).stdout.strip()
        if not head:
            self.skipTest("非 git 环境")
        rv = LocalReviewer(root_dir=_ROOT)
        rep = rv.review("%s~1" % head, head)
        self.assertIn(rep["verdict"],
                      ("approved", "rejected", "blocked", "no-op"))
        # 有实跑就必须有真实计数；无实跑则必须是 no-op（而非假装通过）
        if rep["executed_total"]:
            self.assertGreater(rep["executed_total"], 0)
        elif rep["changed_files"]:
            # **假绿门禁**：有变更却零实跑 → 只能是 blocked/rejected，
            # no-op 只在**无变更**时合法（把 no-op 写进允许集合 = 把假绿固化成断言）
            self.assertIn(rep["verdict"], ("blocked", "rejected"),
                          "有变更却零实跑却判 %s = 假绿" % rep["verdict"])
        else:
            self.assertEqual(rep["verdict"], "no-op",
                             "无变更时必须是 no-op")

    def test_comment_renders_with_count(self):
        """回传评论体含「本轮实跑」计数（权责一致可见）。"""
        head = subprocess.run(
            ["git", "rev-parse", "HEAD"], capture_output=True, text=True,
            cwd=_ROOT).stdout.strip()
        if not head:
            self.skipTest("非 git 环境")
        rv = LocalReviewer(root_dir=_ROOT)
        rep = rv.review("%s~1" % head, head)
        md = rv.render_comment(rep)
        self.assertIn("本地评审结论", md)
        self.assertIn("本轮实跑", md)


class TestTargetRegistry(unittest.TestCase):
    """L5：本地测试面注册表与本仓实际测试同源。"""

    def test_all_targets_have_real_dirs(self):
        for key, info in LOCAL_TEST_TARGETS.items():
            d = os.path.join(_ROOT, info["pkg"])
            self.assertTrue(os.path.isdir(d), "目标 %s 目录不存在: %s" % (key, d))

    def test_core_target_matches_package(self):
        self.assertEqual(LOCAL_TEST_TARGETS["core"]["pkg"], "packages/core")


class TestRelayKeepsLink(unittest.TestCase):
    """L6：链路不断 —— 本地结论必须能回到云端可见（三通道降级）。"""

    def setUp(self):
        sys.path.insert(0, _HERE)
        import review_relay
        self.relay_mod = review_relay
        import tempfile
        self.tmp = tempfile.mkdtemp(prefix="review-relay-")

    def test_outbox_always_written(self):
        """通道 1 必成：无任何凭据也要落盘（云端 stage 可 cat 进日志）。"""
        rl = self.relay_mod.ReviewRelay(root_dir=self.tmp)
        rep = {"verdict": "approved", "executed_total": 33, "duration_total": 2.2}
        paths = rl.write_outbox(rep, "## 本地评审结论\n\n本轮实跑 33 例")
        for p in paths.values():
            self.assertTrue(os.path.isfile(p), "outbox 未落盘: %s" % p)
        self.assertTrue(os.path.isfile(
            os.path.join(self.tmp, ".review-outbox", "summary.json")))

    def test_relay_degrades_to_pending_without_token(self):
        """无 CNB_TOKEN → 降级到待发队列（不留死点，也不假装已回传）。"""
        os.environ.pop("CNB_TOKEN", None)
        rl = self.relay_mod.ReviewRelay(root_dir=self.tmp)
        rep = {"verdict": "approved", "executed_total": 5, "duration_total": 1.0}
        out = rl.relay(rep, "评论体", repo="org/repo", pr="1")
        self.assertEqual(out["relayed"]["channel"], "pending")
        self.assertFalse(out["api_ok"], "无 token 却声称 API 回传成功")

    def test_relay_never_changes_verdict(self):
        """回传失败不得改变评审裁定（回传是留痕，不是放行条件）。"""
        os.environ.pop("CNB_TOKEN", None)
        rl = self.relay_mod.ReviewRelay(root_dir=self.tmp)
        rep = {"verdict": "rejected", "executed_total": 3, "duration_total": 0.9}
        out = rl.relay(rep, "评论体")
        self.assertEqual(rep["verdict"], "rejected")
        self.assertIn("relayed", out)

    def test_drain_pending_keeps_unposted(self):
        """待发队列：没真发出去的文件必须保留（不得静默丢弃）。"""
        os.environ.pop("CNB_TOKEN", None)
        rl = self.relay_mod.ReviewRelay(root_dir=self.tmp)
        rep = {"verdict": "approved", "executed_total": 5, "duration_total": 1.0}
        rl.relay(rep, "评论体", repo="org/repo", pr="1")
        res = rl.drain_pending(repo="org/repo", post=False)
        self.assertTrue(res, "待发队列为空，回传内容丢了")
        self.assertFalse(res[0]["ok"])
        pend = os.path.join(self.tmp, ".review-outbox", "pending")
        self.assertTrue(os.listdir(pend), "未发出去的条目被误删")


class TestSyncDaemonIntegration(unittest.TestCase):
    """L7：回传最后一跳已接入 cnb-sync 守护（复用既有 tick，不新增轮询进程）。"""

    def _sync_src(self):
        with open(os.path.join(_ROOT, "scripts", "cnb-sync.js"),
                  "r", encoding="utf-8") as f:
            return f.read()

    def test_sync_has_drain_wiring(self):
        src = self._sync_src()
        self.assertIn("drainReviewPending", src,
                      "cnb-sync 未接入本地评审回传（链路断在最后一跳）")
        self.assertIn("drain-pending", src,
                      "cnb-sync 未调用 drain-pending 子命令")

    def test_sync_drain_called_in_main_cycle(self):
        src = self._sync_src()
        self.assertIn("const rev = drainReviewPending();", src,
                      "drainReviewPending 未进入 main 同步周期")

    def test_drain_skip_requires_explicit_reason(self):
        """跳过 drain 必须显式给出原因；缺原因一律照常 drain（默认必须回传）。"""
        src = self._sync_src()
        self.assertIn("--review-drain-skip-reason", src,
                      "缺少跳过 drain 的显式原因参数（评审：跳过须标注原因）")
        self.assertIn("parseDrainArg", src,
                      "缺少 drain 跳过原因解析")

    def test_sync_reuses_existing_tick_no_new_poller(self):
        """不得为此新增定时器（防轮询常驻 —— 违反本机零轮询纪律）。"""
        src = self._sync_src()
        # setInterval 只允许既有的那一处主循环
        self.assertEqual(src.count("setInterval("), 1,
                         "新增了额外 setInterval 轮询，违反零轮询纪律")

    def test_drain_cli_subcommand_exists(self):
        """drain-pending 子命令必须存在（cnb-sync 依赖它）。"""
        out = subprocess.run(
            [sys.executable, os.path.join(_HERE, "local_review.py"),
             "drain-pending", "--root", self.tmp_root(), "--no-post"],
            capture_output=True, text=True, encoding="utf-8",
            errors="replace", cwd=_ROOT, timeout=60,
        )
        self.assertEqual(out.returncode, 0,
                         "drain-pending 子命令失败: %s" % (out.stderr or "")[-200:])
        self.assertIn("drained", out.stdout)

    def tmp_root(self):
        # 指向一个没有待发件的空目录，验证空队列是安全的 no-op
        import tempfile
        return tempfile.mkdtemp(prefix="review-drain-")


if __name__ == "__main__":
    unittest.main(verbosity=2)
