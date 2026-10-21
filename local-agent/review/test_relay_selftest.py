# -*- coding: utf-8 -*-
"""review_relay 纯断言护栏（不触网 · 不建真 issue · 无绝对路径硬编码）

2026-10-21 重写（评审意见 test_relay_selftest.py:9）：
  旧版对不存在的仓真跑 create-issue（触网、真副作用）、硬编码绝对盘符路径、0 条 assert。
  现在只做三件事：
    1. 喂**固定响应样本**给 review_relay._classify（纯函数），断言判定结果；
    2. 断言临时文件唯一性/清理、模块接口面等**纯本地**行为；
    3. 断言本文件与 review_relay.py 都不含绝对路径硬编码。

纪律：
  - 不 import 任何网络库、不起子进程、不调 cnb CLI；
  - 所有文件系统操作都落在临时目录（tempfile.TemporaryDirectory）；
  - 路径一律按本文件位置推导，不写死任何盘符。

跑法：python local-agent/review/test_relay_selftest.py
"""
import inspect
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import review_relay  # noqa: E402


# ── 固定响应样本（贴真实 CNB 响应形态，不是现编的） ─────────────────────────
SAMPLE_OK_200 = json.dumps({"status": 200, "data": {"errcode": 0}})
SAMPLE_OK_201 = json.dumps({"status": 201, "data": {"errcode": 0}})
SAMPLE_NOT_FOUND = json.dumps(
    {"status": 200, "data": {"errcode": 5, "errmsg": "Resource not found."}})
SAMPLE_DUPLICATE = json.dumps(
    {"status": 200, "data": {"errcode": 4001, "errmsg": "Issue already exists"}})
SAMPLE_HTTP_500 = json.dumps({"status": 500, "data": {"errcode": 500}})
SAMPLE_PLAIN = "not-json-at-all"


class TestClassify(unittest.TestCase):
    """_classify 的判定口径（纯函数，离线可验）"""

    def test_success_200(self):
        ok, detail = review_relay._classify(SAMPLE_OK_200, 0)
        self.assertTrue(ok)
        self.assertIn("http 200", detail)

    def test_success_201(self):
        # post-pull-comment 成功返回 201，必须判成功
        ok, detail = review_relay._classify(SAMPLE_OK_201, 0)
        self.assertTrue(ok)
        self.assertIn("201", detail)

    def test_errcode_not_found_transparent(self):
        # 核心修正：errcode 原样透出 + errmsg 保留 + HTTP status 原样保留
        ok, detail = review_relay._classify(SAMPLE_NOT_FOUND, 0)
        self.assertFalse(ok)
        self.assertIn("http 200", detail)
        self.assertIn("errcode=5", detail)
        self.assertIn("errmsg=Resource not found.", detail)

    def test_errcode_not_found_not_rewritten_to_400(self):
        # 旧写法把 errcode 一律改写成 400 —— 这里锁死不许回退
        ok, detail = review_relay._classify(SAMPLE_NOT_FOUND, 0)
        self.assertFalse(ok)
        self.assertNotIn("400", detail)

    def test_duplicate_is_distinct_from_not_found(self):
        # 「已存在/重复」与「资源不存在」必须能被区分开（不同错因）
        ok_nf, detail_nf = review_relay._classify(SAMPLE_NOT_FOUND, 0)
        ok_dup, detail_dup = review_relay._classify(SAMPLE_DUPLICATE, 0)
        self.assertFalse(ok_nf)
        self.assertFalse(ok_dup)
        self.assertNotEqual(detail_nf, detail_dup)
        self.assertIn("errcode=4001", detail_dup)
        self.assertIn("errmsg=Issue already exists", detail_dup)

    def test_http_500_preserved(self):
        ok, detail = review_relay._classify(SAMPLE_HTTP_500, 0)
        self.assertFalse(ok)
        self.assertIn("http 500", detail)

    def test_non_json_rc0_is_ok(self):
        ok, detail = review_relay._classify(SAMPLE_PLAIN, 0)
        self.assertTrue(ok)

    def test_non_json_rc1_is_failure(self):
        ok, detail = review_relay._classify(SAMPLE_PLAIN, 1, "boom")
        self.assertFalse(ok)
        self.assertIn("boom", detail)

    def test_empty_body_rc0_is_ok(self):
        ok, detail = review_relay._classify("", 0)
        self.assertTrue(ok)

    def test_classify_does_not_mutate_input(self):
        body = SAMPLE_NOT_FOUND
        before = body
        review_relay._classify(body, 0)
        self.assertEqual(body, before)

    def test_classify_is_pure(self):
        # 同一输入两次判定必须一致（无隐藏状态）
        a = review_relay._classify(SAMPLE_NOT_FOUND, 0)
        b = review_relay._classify(SAMPLE_NOT_FOUND, 0)
        self.assertEqual(a, b)


class TestTmpFile(unittest.TestCase):
    """临时文件：唯一名 + 可清理（不触网）"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.rv = review_relay.ReviewRelay(root_dir=self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_tmp_names_are_unique(self):
        p1 = self.rv._write_tmp("a")
        p2 = self.rv._write_tmp("b")
        self.assertNotEqual(p1, p2)
        self.assertTrue(os.path.exists(p1))
        self.assertTrue(os.path.exists(p2))

    def test_tmp_content_written(self):
        p1 = self.rv._write_tmp("hello-relay")
        with open(p1, "r", encoding="utf-8") as f:
            self.assertEqual(f.read(), "hello-relay")

    def test_cleanup_removes_file(self):
        p1 = self.rv._write_tmp("a")
        self.rv._cleanup_tmp(p1)
        self.assertFalse(os.path.exists(p1))

    def test_cleanup_is_idempotent(self):
        p1 = self.rv._write_tmp("a")
        self.rv._cleanup_tmp(p1)
        self.rv._cleanup_tmp(p1)
        self.assertFalse(os.path.exists(p1))

    def test_no_legacy_fixed_tmp_name(self):
        # 旧版固定名 _relay_tmp.md 必须不再出现
        self.rv._write_tmp("a")
        names = os.listdir(self.rv.outbox)
        self.assertNotIn("_relay_tmp.md", names)


class TestModuleSurface(unittest.TestCase):
    """接口面与常量（静态检查，不触网）"""

    def test_public_methods_exist(self):
        self.assertTrue(hasattr(review_relay.ReviewRelay, "post_or_issue"))
        self.assertTrue(hasattr(review_relay.ReviewRelay, "post_comment"))
        self.assertTrue(hasattr(review_relay.ReviewRelay, "drain_pending"))
        self.assertTrue(hasattr(review_relay.ReviewRelay, "write_outbox"))

    def test_classify_is_module_level(self):
        self.assertTrue(callable(getattr(review_relay, "_classify", None)))

    def test_cnb_timeout_is_10s(self):
        # 单次 cnb CLI 调用预算 10s（2026-10-21 吸收云端口径：原 15s → 10s）
        self.assertEqual(review_relay.CNB_TIMEOUT, 10)
        sig = inspect.signature(review_relay.ReviewRelay._cnb)
        self.assertEqual(sig.parameters["timeout"].default, 10)

    def test_relay_budget_consistent(self):
        # 整轮回传预算 40s；一次回传最多 3 次串行调用。
        # 不变式：3×10s = 30s < 40s < 60s（cnb-sync 给回传器的子进程预算）
        self.assertEqual(review_relay.RELAY_BUDGET, 40)
        self.assertEqual(review_relay.MAX_RELAY_CALLS, 3)
        self.assertLess(review_relay.MAX_RELAY_CALLS * review_relay.CNB_TIMEOUT,
                        review_relay.RELAY_BUDGET)
        self.assertLess(review_relay.RELAY_BUDGET, 60)

    def test_budget_exhausted_does_not_open_issue(self):
        """预算耗尽 → 不硬开 issue，条目留待发队列（channel 不得为 issue）。"""
        with tempfile.TemporaryDirectory() as td:
            rv = review_relay.ReviewRelay(root_dir=td)
            rv.budget = review_relay._Budget(total=0, max_calls=0)
            ok, detail, channel = rv.post_or_issue(
                "x", repo="org/repo", pr=1, verdict="approved")
            self.assertFalse(ok)
            self.assertNotEqual(channel, "issue",
                                "预算耗尽却改开 issue（404→issue 洪水）")
            self.assertIn("预算", detail)

    def test_missing_repo_does_not_open_issue(self):
        """仓名判不出来 → 只评论/留痕，不改开 issue（不拿目录名猜仓名）。"""
        with tempfile.TemporaryDirectory() as td:
            rv = review_relay.ReviewRelay(root_dir=td)
            calls = []

            def fake_cnb(args, timeout=None):
                calls.append(list(args))
                return False, "未找到 cnb CLI（测试桩）"

            rv._cnb = fake_cnb
            ok, detail, channel = rv.post_or_issue("x", repo=None, pr=1)
            self.assertFalse(ok)
            self.assertEqual(channel, "none")
            self.assertFalse(any("create-issue" in c for c in calls),
                             "仓名判不出来却开 issue")

    def test_missing_cli_does_not_open_issue(self):
        """没有 cnb CLI（环境问题）→ 不放大成开 issue。"""
        with tempfile.TemporaryDirectory() as td:
            rv = review_relay.ReviewRelay(root_dir=td)
            calls = []

            def fake_cnb(args, timeout=None):
                calls.append(list(args))
                return False, "未找到 cnb CLI（PATH 与常见安装目录都没有）"

            rv._cnb = fake_cnb
            ok, detail, channel = rv.post_or_issue("x", repo="org/repo", pr=1)
            self.assertFalse(ok)
            self.assertEqual(channel, "none")
            self.assertFalse(any("create-issue" in c for c in calls),
                             "无 CLI 却开 issue（404→issue 洪水）")

    def test_missing_target_short_circuits(self):
        # 缺定位时直接降级返回，不触网、不写临时文件
        with tempfile.TemporaryDirectory() as td:
            rv = review_relay.ReviewRelay(root_dir=td)
            ok, detail = rv.post_comment("x", repo=None, pr=1)
            self.assertFalse(ok)
            self.assertIn("缺 repo/PR/Issue", detail)

    def test_drain_pending_post_false_does_not_post(self):
        # post=False：只清点不回传 —— 不触网，文件也不该被删除
        with tempfile.TemporaryDirectory() as td:
            rv = review_relay.ReviewRelay(root_dir=td)
            pend = os.path.join(rv.outbox, "pending")
            os.makedirs(pend, exist_ok=True)
            item = os.path.join(pend, "20260101-00-00-00-approved.json")
            with open(item, "w", encoding="utf-8") as f:
                json.dump({"repo": "x/y", "pr": 1, "comment": "c",
                           "verdict": "approved"}, f)
            out = rv.drain_pending(post=False)
            self.assertEqual(len(out), 1)
            self.assertFalse(out[0]["ok"])
            self.assertEqual(out[0]["channel"], "none")
            self.assertTrue(os.path.exists(item))


class TestNoHardcodedPath(unittest.TestCase):
    """硬编码护栏：脚本与被测模块都不许写死盘符"""

    def _src(self, name):
        p = os.path.join(os.path.dirname(os.path.abspath(__file__)), name)
        with open(p, "r", encoding="utf-8") as f:
            return f.read()

    def _needle(self):
        # 分段拼接：本文件源码里不出现连续的绝对路径字面量（否则自己会撞上自己的断言）
        return "E:" + "/CNB" + "cool"

    def test_relay_module_has_no_hardcoded_root(self):
        self.assertNotIn(self._needle(), self._src("review_relay.py"))

    def test_selftest_has_no_hardcoded_root(self):
        self.assertNotIn(self._needle(), self._src("test_relay_selftest.py"))

    def test_selftest_resolves_path_from_own_location(self):
        self.assertIn("os.path.dirname(os.path.abspath(__file__))",
                      self._src("test_relay_selftest.py"))


if __name__ == "__main__":
    mod = sys.modules[__name__]
    loader = unittest.TestLoader()
    suite = loader.loadTestsFromModule(mod)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    src = inspect.getsource(mod)
    n_assert = len([ln for ln in src.splitlines() if ln.strip().startswith("assert ")])
    n_assert += len([ln for ln in src.splitlines() if ln.strip().startswith("self.assert")])
    print("assertions=%d tests=%d failures=%d errors=%d"
          % (n_assert, result.testsRun, len(result.failures), len(result.errors)))
    sys.exit(0 if result.wasSuccessful() else 1)
