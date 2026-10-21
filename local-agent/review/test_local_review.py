# -*- coding: utf-8 -*-
"""
test_local_review.py · 本地评审执行器的**门禁**断言（哨兵 / 覆盖判定 / 计数解析）
========================================================================
锁住 2026-10-21 吸收的三条口径，防止被静默改回：

  1. **哨兵**：跑测试面时注入 NESTED_ENV；测试内再调起评审 → 识别为嵌套 →
     跳过会递归的 python 面，并**单列** skipped_nested（全部被跳过时不得借道 approved）。
  2. **覆盖判定**：有变更但没命中任何测试面 → blocked(uncovered)，**不是** no-op。
     只有「真的无变更」才是 no-op。
  3. **计数解析**：三种输出都要认 —— node TAP `# pass N`、node spec `ℹ pass N`、
     unittest `Ran N tests`；bug-bench 取**分母**（通过率 100% 不是 100 例）。

跑法：
  python -m pytest local-agent/review/test_local_review.py -v
  python -m unittest discover -s local-agent -t local-agent
"""

import os
import sys
import unittest

_HERE = os.path.dirname(os.path.abspath(__file__))
_LOCAL_AGENT = os.path.dirname(_HERE)
_ROOT = os.path.dirname(_LOCAL_AGENT)
for _p in (_LOCAL_AGENT, _ROOT):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from review.local_review import (  # noqa: E402
    LOCAL_TEST_TARGETS, LocalReviewer, NESTED_ENV,
    _nested_context, _parse_executed, select_targets,
)


class TestSentinel(unittest.TestCase):
    """L1：递归哨兵（三判据并存，缺一个就无限递归）。"""

    def test_nested_env_constant(self):
        self.assertEqual(NESTED_ENV, "LOCAL_REVIEW_INNER")

    def test_sentinel_env_marks_nested(self):
        old = os.environ.get(NESTED_ENV)
        os.environ[NESTED_ENV] = "1"
        try:
            nested, why = _nested_context()
        finally:
            if old is None:
                os.environ.pop(NESTED_ENV, None)
            else:
                os.environ[NESTED_ENV] = old
        self.assertTrue(nested, "哨兵环境变量没被识别（子进程里会无限递归）")
        self.assertIn(NESTED_ENV, why)

    def test_unittest_context_marks_nested(self):
        # 本仓 python 面已改用标准库 unittest：只认 pytest 的判据对它完全失效。
        nested, why = _nested_context()
        self.assertTrue(nested, "unittest 上下文没被识别为嵌套")
        self.assertTrue(why)

    def test_nested_skips_python_face_and_records_it(self):
        """嵌套上下文：python 面被跳过，且必须**单列**（不静默消失）。"""
        old = os.environ.get(NESTED_ENV)
        os.environ[NESTED_ENV] = "1"
        try:
            targets, tri = select_targets(["local-agent/review/local_review.py"])
        finally:
            if old is None:
                os.environ.pop(NESTED_ENV, None)
            else:
                os.environ[NESTED_ENV] = old
        self.assertNotIn("repo-local-agent", targets,
                         "嵌套上下文没跳过自递归面 → 会无限递归")
        self.assertIn("repo-local-agent", tri.get("nested_skipped", []),
                      "被哨兵跳过的面必须单列（全部跳过时不得借道 approved）")

    def test_non_python_face_not_skipped(self):
        """node 面不会回调评审器 → 嵌套时也照常跑。"""
        old = os.environ.get(NESTED_ENV)
        os.environ[NESTED_ENV] = "1"
        try:
            targets, _ = select_targets(["scripts/cnb-sync.js"])
        finally:
            if old is None:
                os.environ.pop(NESTED_ENV, None)
            else:
                os.environ[NESTED_ENV] = old
        self.assertIn("repo-scripts", targets)


class TestCoverageGate(unittest.TestCase):
    """L2：覆盖判定 —— 有变更没命中面 → blocked(uncovered)，不是 no-op。"""

    def _plan(self, **kw):
        base = {"degraded": False, "mode": "none", "targets": [], "changed": [],
                "counts": {"added": 0, "dissolved": 0, "legacy": 0, "excluded": 0},
                "nested_skipped": [], "uncovered": False, "reason": ""}
        base.update(kw)
        return base

    def test_changed_but_uncovered_is_blocked(self):
        rv = LocalReviewer(root_dir=_ROOT)
        rep = rv._verdict(self._plan(changed=["docs/x.md", "registry/cnb-repos.json"]),
                          [], 0, False)
        self.assertEqual(rep["verdict"], "blocked",
                         "有变更未覆盖却判 %s = 假绿" % rep["verdict"])
        self.assertIn("uncovered", rep["blocked_reason"] or "")

    def test_no_change_is_noop(self):
        rv = LocalReviewer(root_dir=_ROOT)
        rep = rv._verdict(self._plan(), [], 0, False)
        self.assertEqual(rep["verdict"], "no-op")
        self.assertIsNone(rep["blocked_reason"])

    def test_all_faces_skipped_is_blocked_not_approved(self):
        """全部命中面被哨兵跳过 → blocked(skipped-nested)，不许借道 approved。"""
        rv = LocalReviewer(root_dir=_ROOT)
        rep = rv._verdict(self._plan(changed=["local-agent/review/local_review.py"],
                                     nested_skipped=["repo-local-agent"]),
                          [], 0, False)
        self.assertEqual(rep["verdict"], "blocked")
        self.assertIn("skipped-nested", rep["blocked_reason"] or "")
        self.assertNotEqual(rep["verdict"], "approved")

    def test_real_failure_still_rejected(self):
        rv = LocalReviewer(root_dir=_ROOT)
        rep = rv._verdict(self._plan(mode="incremental", targets=["x"]),
                          [{"key": "x", "exit_code": 1, "duration": 0.0,
                            "output": "", "executed": 3}], 3, False)
        self.assertEqual(rep["verdict"], "rejected")


class TestExecutedParsing(unittest.TestCase):
    """L3：计数解析（三种输出都认；bug-bench 取分母）。"""

    def test_node_tap_pass(self):
        self.assertEqual(_parse_executed("# tests 5\n# pass 5\n# fail 0\n", "node"), 5)

    def test_node_spec_reporter_pass(self):
        # Node 24+ 的 spec reporter 打的是 ℹ pass N（不是 # pass N）
        out = "\u2139 tests 5\n\u2139 suites 0\n\u2139 pass 5\n\u2139 fail 0\n"
        self.assertEqual(_parse_executed(out, "node"), 5)

    def test_unittest_ran_n_tests(self):
        out = "Ran 103 tests in 26.986s\n\nOK\n"
        self.assertEqual(_parse_executed(out, "python"), 103)

    def test_pytest_passed_still_supported(self):
        self.assertEqual(_parse_executed("103 passed, 16 warnings in 4.42s\n", "python"), 103)

    def test_bug_bench_takes_denominator(self):
        # 通过率 100% **不是** 100 例 —— 取分母
        self.assertEqual(_parse_executed("通过率: 57/57 (100%)\n", "node"), 57)
        self.assertEqual(_parse_executed("通过率: 12/40 (30%)\n", "node"), 40)

    def test_unparsable_returns_none(self):
        self.assertIsNone(_parse_executed("随便什么输出", "node"))
        self.assertIsNone(_parse_executed("随便什么输出", "python"))


class TestFaceRegistry(unittest.TestCase):
    """L4：python 面不得依赖仓外 pytest（评审机不一定装了）。"""

    def test_python_face_has_no_pytest_dependency(self):
        cmd = LOCAL_TEST_TARGETS["repo-local-agent"]["cmd"]
        self.assertNotIn("pytest", " ".join(cmd),
                         "python 面又依赖仓外 pytest（评审机没装 → 整面崩）")
        self.assertIn("unittest", " ".join(cmd))
        self.assertIn("discover", " ".join(cmd))

    def test_python_face_top_level_is_local_agent(self):
        cmd = LOCAL_TEST_TARGETS["repo-local-agent"]["cmd"]
        self.assertIn("local-agent", cmd,
                      "discover 的 top-level 必须是 local-agent/（包 review 的父目录）")

    def test_both_tool_faces_registered(self):
        self.assertIn("repo-scripts", LOCAL_TEST_TARGETS)
        self.assertIn("repo-local-agent", LOCAL_TEST_TARGETS)


if __name__ == "__main__":
    unittest.main(verbosity=2)