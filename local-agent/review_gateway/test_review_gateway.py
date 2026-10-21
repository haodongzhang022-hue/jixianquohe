# -*- coding: utf-8 -*-
"""
评审网关 · 回归护栏
====================
每条测试都对应一个**会静默出错**的失败模式。护栏的全部意义是：改坏了会红，
而不是像 `local-agent/hybrid/registry.json` 那样「数据文件没进库 → 长期静默不可用」。

三条真实事故驱动：
1. `hybrid/registry.py` 的 `registry.json` 从未进版本库 → 长期 FileNotFoundError。
   这里既测「文件必须在库里」，也测「缺失时必须大声报错」。
2. `git diff --name-only` 默认 `core.quotepath=true`，把中文路径转义成带引号的八进制串，
   glob 一律匹配不上 → 该跑的测试面被静默跳过 = **假绿**。实测本仓 155 个变更文件里
   有 38 个中招。用真实临时仓库把这条钉死。
3. fail-closed 是这套架构的底线（宁可升级人工，不许假绿）—— 逐个分支验证。
"""

import fnmatch
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
LOCAL_AGENT = os.path.dirname(HERE)
REPO_ROOT = os.path.dirname(LOCAL_AGENT)
REVIEW_DIR = os.path.join(LOCAL_AGENT, "review")

for _p in (LOCAL_AGENT, REVIEW_DIR):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from review_gateway import contract, middleware, registry, router   # noqa: E402
from review_gateway.contract import (                               # noqa: E402
    ReviewRequest, ReviewResult, STATUS_OK, STATUS_SKIPPED, STATUS_ERROR,
    aggregate, severity, gate_to_disposition, disposition_to_gate,
)


def _git(args, cwd):
    # 隔离用户全局配置：commit.gpgsign=true 会让夹具提交失败或要交互。
    # 统一在这里注入 -c（不在各处另写一套）。
    args = ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false"] + list(args)
    return subprocess.run(["git"] + args, cwd=cwd, capture_output=True,
                          text=True, encoding="utf-8", errors="replace")


def _ref_exists(ref):
    p = subprocess.run(["git", "rev-parse", "--verify", "-q", ref + "^{commit}"],
                       cwd=REPO_ROOT, capture_output=True, text=True)
    return p.returncode == 0


def _req(event="pull_request", files=None):
    return ReviewRequest(event=event, base="b", head="h", root=REPO_ROOT,
                         changed_files=files or [])


# ============================================================
# 1. 路径编码（中文名文件不许隐形）
# ============================================================

class TestPathEncoding(unittest.TestCase):
    """`-z` 是唯一稳妥的读法：不加引号、不做八进制转义。"""

    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="gw-path-")
        _git(["init", "-q"], cls.dir)
        # 强制开启转义，确保真的在考这条路径（不被全局配置掩盖）
        _git(["config", "core.quotepath", "true"], cls.dir)
        _git(["config", "user.email", "t@example.invalid"], cls.dir)
        _git(["config", "user.name", "t"], cls.dir)
        # 先落一个初始提交，这样后面才有 HEAD~1 可比
        with open(os.path.join(cls.dir, "README.md"), "w", encoding="utf-8") as f:
            f.write("init")
        _git(["add", "-A"], cls.dir)
        _git(["commit", "-qm", "init"], cls.dir)
        os.makedirs(os.path.join(cls.dir, "docs"), exist_ok=True)
        cls.zh = "docs/测试-中文名.md"
        with open(os.path.join(cls.dir, cls.zh), "w", encoding="utf-8") as f:
            f.write("x")
        _git(["add", "-A"], cls.dir)
        _git(["commit", "-qm", "add zh"], cls.dir)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def test_raw_git_would_escape(self):
        """先证明「不处理确实会坏」—— 否则下面的护栏是恒真的。"""
        out = _git(["diff", "--name-only", "HEAD~1", "HEAD"], self.dir).stdout
        self.assertIn("\\3", out, "前置条件不成立：git 未按预期转义中文路径")
        self.assertTrue(out.strip().startswith('"'), out)

    def test_changed_files_returns_raw_utf8(self):
        got = middleware.changed_files("HEAD~1", "HEAD", self.dir)
        self.assertEqual(got, [self.zh])
        for p in got:
            self.assertFalse(p.startswith('"'), "路径带引号 = 未用 -z：%r" % p)
            self.assertNotIn("\\3", p, "路径被八进制转义 = 未用 -z：%r" % p)

    def test_glob_matches_after_fix(self):
        got = middleware.changed_files("HEAD~1", "HEAD", self.dir)
        self.assertTrue(any(fnmatch.fnmatch(p, "docs/**") for p in got),
                        "中文路径匹配不上 glob → 增量选择会静默漏掉它")

    def test_gateway_and_review_share_one_reading(self):
        """两个模块各有一份 changed_files，口径必须一致（否则一处修一处漏）。"""
        import local_review
        self.assertEqual(
            middleware.changed_files("HEAD~1", "HEAD", self.dir),
            local_review.changed_files("HEAD~1", "HEAD", self.dir))

    def test_bad_base_still_raises(self):
        """「查不到」≠「没有」：坏基线必须抛错，绝不返回空表。"""
        with self.assertRaises(middleware.BaselineError):
            middleware.changed_files("no-such-ref-xyz", "HEAD", self.dir)


# ============================================================
# 2. 管理层的两条硬要求（文件在库里 / 缺失时大声报错）
# ============================================================

class TestRegistryGuard(unittest.TestCase):

    def test_registry_json_is_in_the_repo(self):
        """hybrid/registry.json 的教训：登记表必须随代码进库。"""
        self.assertTrue(os.path.isfile(registry.registry_path()),
                        "registry.json 不在包里 —— 同仓 hybrid 就是这样废掉的")
        self.assertTrue(registry.mechanisms())

    def test_missing_registry_json_raises_loudly(self):
        """缺失时**不许**静默降级为空机制表。"""
        saved_path, saved_cache = registry._REGISTRY_PATH, registry._cache
        try:
            registry._REGISTRY_PATH = os.path.join(HERE, "no-such-registry.json")
            registry._cache = None
            with self.assertRaises(IOError) as cm:
                registry.load()
            self.assertIn("登记表缺失", str(cm.exception))
        finally:
            registry._REGISTRY_PATH, registry._cache = saved_path, saved_cache

    def test_discover_is_clean(self):
        d = registry.discover()
        self.assertEqual(d["registered_no_shell"], [], "登记了机制却没有壳")
        self.assertEqual(d["shell_no_registry"], [], "有壳却没登记（死代码/漏登记）")

    def test_every_mechanism_shell_reports_matching_id(self):
        for mid in registry.all_ids():
            if not (registry.get(mid) or {}).get("shell"):
                continue
            self.assertEqual(registry.shell_for(mid).id, mid)

    def test_shell_id_mismatch_is_loud(self):
        saved_cache, saved_shells = registry._cache, registry._shells
        try:
            registry._cache = {"version": "t", "routes": [], "mechanisms": {
                "bogus": {"shell": "local_test", "enabled": True}}}
            registry._shells = {}
            with self.assertRaises(AttributeError) as cm:
                registry.shell_for("bogus")
            self.assertIn("不一致", str(cm.exception))
        finally:
            registry._cache, registry._shells = saved_cache, saved_shells

    def test_unknown_mechanism_raises(self):
        with self.assertRaises(KeyError):
            registry.shell_for("no-such-mechanism")


# ============================================================
# 3. 路由（声明式选择）
# ============================================================

class TestRouter(unittest.TestCase):

    def test_event_filter(self):
        ok, why = router.match_rule({"events": ["push"], "match": {"always": True}},
                                    _req(event="pull_request"))
        self.assertFalse(ok)
        self.assertIn("事件", why)

    def test_always(self):
        ok, _ = router.match_rule({"match": {"always": True}}, _req(files=[]))
        self.assertTrue(ok)

    def test_changed_any(self):
        r = {"match": {"changed_any": ["packages/**"]}}
        self.assertTrue(router.match_rule(r, _req(files=["packages/core/a.js"]))[0])
        self.assertFalse(router.match_rule(r, _req(files=["docs/a.md"]))[0])

    def test_changed_all(self):
        r = {"match": {"changed_all": ["packages/**", "bug-bench/**"]}}
        self.assertFalse(router.match_rule(r, _req(files=["packages/core/a.js"]))[0])
        self.assertTrue(router.match_rule(
            r, _req(files=["packages/core/a.js", "bug-bench/run.js"]))[0])

    def test_changed_none(self):
        r = {"match": {"changed_none": ["docs/**"]}}
        self.assertTrue(router.match_rule(r, _req(files=["packages/core/a.js"]))[0])
        self.assertFalse(router.match_rule(r, _req(files=["docs/a.md"]))[0])

    def test_min_changed(self):
        r = {"match": {"min_changed": 2}}
        self.assertFalse(router.match_rule(r, _req(files=["a"]))[0])
        self.assertTrue(router.match_rule(r, _req(files=["a", "b"]))[0])

    def test_routes_only_reference_registered_mechanisms(self):
        """路由指到未登记的机制 = 静默不跑，必须为 0。"""
        bad = []
        for rule in registry.routes():
            for mid in rule.get("mechanisms", []):
                if registry.get(mid) is None:
                    bad.append((rule.get("id"), mid))
        self.assertEqual(bad, [], "路由引用了未登记的机制：%s" % bad)

    def test_unregistered_route_target_is_reported_not_dropped(self):
        saved = registry._cache
        try:
            registry._cache = {"version": "t", "mechanisms": {}, "routes": [
                {"id": "r", "events": ["manual"], "match": {"always": True},
                 "mechanisms": ["ghost"]}]}
            dec = router.route(_req(event="manual"))
            self.assertEqual(dec.ids(), [])
            self.assertEqual([s["id"] for s in dec.skipped], ["ghost"])
        finally:
            registry._cache = saved

    def test_disabled_mechanism_is_skipped_not_run(self):
        saved = registry._cache
        try:
            registry._cache = {"version": "t", "routes": [
                {"id": "r", "events": ["manual"], "match": {"always": True},
                 "mechanisms": ["m"]}],
                "mechanisms": {"m": {"shell": "local_test", "enabled": False}}}
            dec = router.route(_req(event="manual"))
            self.assertEqual(dec.ids(), [])
            self.assertIn("下线", dec.skipped[0]["reason"])
        finally:
            registry._cache = saved

    def test_route_is_order_preserving_and_deduped(self):
        dec = router.route(_req(event="pull_request",
                                files=["packages/core/a.js"]))
        self.assertEqual(len(dec.ids()), len(set(dec.ids())))


# ============================================================
# 4. fail-closed 聚合（底线）
# ============================================================

class TestContractFailClosed(unittest.TestCase):

    @staticmethod
    def _ok(disp):
        return ReviewResult("m-" + disp, status=STATUS_OK, disposition=disp)

    def test_no_results_is_human(self):
        d, why = aggregate([])
        self.assertEqual(d, "human")
        self.assertIn("未做任何评审", why)

    def test_all_skipped_is_human(self):
        """机制全不可用 ≠ 通过。"""
        d, _ = aggregate([contract.skipped("a", "x"), contract.skipped("b", "y")])
        self.assertEqual(d, "human")

    def test_error_forces_human_even_with_a_pass(self):
        d, why = aggregate([self._ok("proceed"), contract.errored("boom", "炸了")])
        self.assertEqual(d, "human")
        self.assertIn("boom", why)

    def test_highest_severity_wins(self):
        d, _ = aggregate([self._ok("proceed"), self._ok("fix_bug")])
        self.assertEqual(d, "fix_bug")

    def test_human_beats_fix_bug(self):
        d, _ = aggregate([self._ok("fix_bug"), self._ok("human")])
        self.assertEqual(d, "human")

    def test_merge_gate_upgrades_approved(self):
        self.assertEqual(gate_to_disposition("approved", merge_gate=True), "merge")
        self.assertEqual(gate_to_disposition("approved"), "proceed")

    def test_unknown_verdict_is_human(self):
        self.assertEqual(gate_to_disposition("nonsense"), "human")

    def test_unknown_disposition_is_blocked_and_max_severity(self):
        self.assertEqual(disposition_to_gate("nonsense"), "blocked")
        self.assertEqual(severity("nonsense"), 100)

    def test_result_without_verdict_or_disposition_is_human(self):
        self.assertEqual(ReviewResult("m").resolved_disposition(), "human")

    def test_vocabularies_are_consistent(self):
        for g in contract.GATE_VERDICTS:
            d = gate_to_disposition(g)
            self.assertIn(d, contract.DISPOSITIONS)
            self.assertIn(disposition_to_gate(d), contract.GATE_VERDICTS)
        for d in contract.DISPOSITIONS:
            self.assertIn(disposition_to_gate(d), contract.GATE_VERDICTS)


# ============================================================
# 5. 中间件的失败隔离与端到端
# ============================================================

class TestMiddlewareIsolation(unittest.TestCase):

    def test_broken_shell_becomes_error_and_others_still_run(self):
        """一个壳炸了，不许拖垮整条链路（失败隔离）。"""
        saved = registry._cache
        try:
            registry._cache = {
                "version": "t",
                "mechanisms": {
                    "good": {"shell": "local_test", "enabled": True},
                    "bad": {"shell": "no_such_shell_module", "enabled": True},
                },
                "routes": [{"id": "r", "events": ["manual"],
                           "match": {"always": True},
                           "mechanisms": ["good", "bad"]}],
            }
            registry._shells = {}
            rep = middleware.run(_req(event="manual"), dry_run=True, persist=False)
            by = {r["mechanism"]: r for r in rep["results"]}
            self.assertEqual(by["bad"]["status"], STATUS_ERROR)
            self.assertIn("good", by, "坏壳把好壳挤掉了")
            self.assertEqual(rep["disposition"], "human")   # 有 error → fail-closed
        finally:
            registry._cache = saved
            registry._shells = {}

    def test_report_shape(self):
        req = _req(event="manual", files=["docs/a.md"])
        rep = middleware.run(req, dry_run=True, persist=False)
        for k in ("gateway_version", "event", "base", "head", "root",
                  "changed_files", "changed_count", "route", "results",
                  "disposition", "verdict", "aggregate_reason",
                  "executed_total", "duration_total", "cloud_cpu_saved_est",
                  "mechanisms_ok", "mechanisms_skipped", "mechanisms_error",
                  "wall_seconds"):
            self.assertIn(k, rep, "报告缺字段 %s" % k)
        self.assertIn(rep["disposition"], contract.DISPOSITIONS)

    def test_render_comment_is_markdown(self):
        req = _req(event="manual", files=["docs/a.md"])
        md = middleware.render_comment(
            middleware.run(req, dry_run=True, persist=False))
        self.assertIn("#", md)

    def test_no_mechanism_matched_is_human(self):
        """路由一条都没命中 → 升级人工，不是通过。"""
        req = _req(event="never-heard-of-this-event")
        rep = middleware.run(req, dry_run=True, persist=False)
        self.assertEqual(rep["disposition"], "human")

    def test_bad_base_is_fail_closed(self):
        with self.assertRaises(middleware.BaselineError):
            middleware.build_request("manual", "no-such-ref-xyz", "HEAD", REPO_ROOT)


class TestEndToEndRealRepo(unittest.TestCase):
    """在真实仓库上跑一次 dry-run（不执行测试，只看链路是否通）。"""

    @unittest.skipUnless(_ref_exists("HEAD~1"), "需要至少两个提交")
    def test_real_repo_dry_run(self):
        req = middleware.build_request("pull_request", "HEAD~1", "HEAD", REPO_ROOT)
        self.assertTrue(req.changed_files)
        for p in req.changed_files:
            self.assertFalse(p.startswith('"'), "路径未还原：%r" % p)
        rep = middleware.run(req, dry_run=True, persist=False)
        self.assertEqual(len(rep["mechanisms_error"]), 0,
                         "dry-run 不该有机制报错：%s" % rep["mechanisms_error"])
        self.assertIn(rep["disposition"], contract.DISPOSITIONS)


# ============================================================
# 7. dongjiagoushi 双轴评审壳（机制住在**别的仓库**）
# ============================================================

import importlib.util                                            # noqa: E402
import review_gateway.shells.dongjiagoushi_review as _dj          # noqa: E402

_MECH_PATH = _dj._find_mechanism(REPO_ROOT)
_MECH_SKIP = "需要本机有 dongjiagoushi 机制（mirror/dongjiagoushi/local-agent）"

_AXES_PASS = {"standards_axis": {"🔴": [], "note": "无必修"},
              "spec_axis": {"faithful": True}}
_AXES_FAIL = {"standards_axis": {"🔴": ["风格问题"]},
              "spec_axis": {"faithful": True}}


def _axes_req(axes, event="manual"):
    return ReviewRequest(event=event, base="b", head="h", root=REPO_ROOT,
                         changed_files=["packages/core/a.js"],
                         context=({"axes": axes} if axes is not None else {}))


class TestDongjiagoushiShell(unittest.TestCase):
    """机制在 dongjiagoushi，壳在本仓 —— 连接层不许把评审判断搬进来。"""

    # ---- 登记表层面（不依赖机制是否在本机）----

    def test_registered_as_judge_not_gate(self):
        m = registry.get("dongjiagoushi-review")
        self.assertIsNotNone(m, "双轴评审没登记进 registry.json")
        self.assertEqual(m["kind"], "judge")
        self.assertEqual(m["cost_class"], "local-judge")
        self.assertEqual(m["shell"], "dongjiagoushi_review")
        self.assertIn("dongjiagoushi", m["origin"], "origin 要指明机制在哪个仓")

    def test_disposition_vocabulary_matches_mechanism_repo(self):
        """契约词汇表必须与 dongjiagoushi 的规范标签逐字一致 —— 否则要翻译表 = 又耦合了。"""
        m = registry.get("dongjiagoushi-review")
        self.assertEqual(sorted(m["emits"]), sorted(contract.DISPOSITIONS))

    def test_shell_id_matches_registry(self):
        self.assertEqual(_dj.SHELL.id, "dongjiagoushi-review")

    def test_pr_and_manual_routes_include_dual_axis(self):
        for ev in ("pull_request", "manual"):
            d = router.route(_req(ev, ["packages/core/a.js"]))
            self.assertIn("dongjiagoushi-review", d.ids(), "%s 没路由到双轴评审" % ev)

    # ---- 可用性（缺席 ≠ 失败）----

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_no_axes_is_unavailable_with_reason(self):
        ok, why = _dj.SHELL.available(_axes_req(None))
        self.assertFalse(ok)
        self.assertIn("双轴", why)
        self.assertIn("代造", why, "缺席原因要说清「网关不代造判断」")

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_with_axes_is_available(self):
        ok, why = _dj.SHELL.available(_axes_req(_AXES_PASS))
        self.assertTrue(ok, why)

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_absent_mechanism_is_skipped_not_error(self):
        """机制不在本机 → 跳过，绝不报错、绝不判通过。"""
        old = _dj._find_mechanism
        _dj._find_mechanism = lambda root=None: None
        try:
            rep = middleware.run(_axes_req(_AXES_PASS),
                                 only=["dongjiagoushi-review"], persist=False)
        finally:
            _dj._find_mechanism = old
        self.assertEqual(rep["mechanisms_error"], [])
        self.assertEqual(rep["mechanisms_skipped"], ["dongjiagoushi-review"])
        self.assertEqual(rep["disposition"], "human", "机制缺席时不许判通过")

    # ---- 执行（真跑机制，验证映射与约束）----

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_run_maps_merge_to_approved(self):
        r = _dj.SHELL.run(_axes_req(_AXES_PASS))
        self.assertEqual(r.status, STATUS_OK)
        self.assertEqual(r.disposition, "merge")
        self.assertEqual(r.verdict, "approved")

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_run_maps_fix_bug_to_rejected(self):
        r = _dj.SHELL.run(_axes_req(_AXES_FAIL))
        self.assertEqual(r.disposition, "fix_bug")
        self.assertEqual(r.verdict, "rejected")

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_run_never_wakes_other_roles(self):
        """auto_route=False 的证据：route_type 必须是 manual，不能是 handoff/revert。"""
        r = _dj.SHELL.run(_axes_req(_AXES_PASS))
        self.assertEqual(r.artifacts.get("route_type"), "manual",
                         "壳唤醒了别的角色 —— auto_route 没关掉")

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_executed_is_one_review_not_a_test_count(self):
        """判断类机制的真实执行数 = 1 次评审，不许冒充测试例数。"""
        r = _dj.SHELL.run(_axes_req(_AXES_PASS))
        self.assertEqual(r.executed, 1)

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_run_without_axes_fails_closed(self):
        """绕过 available() 直接调 run() 也不许放行（纵深防御）。"""
        r = _dj.SHELL.run(_axes_req(None))
        self.assertNotEqual(r.verdict, "approved")
        self.assertEqual(r.disposition, "fix_bug")
        self.assertTrue(r.blocked_reason, "不完整评审必须给出 blocked_reason")

    # ---- sys.path 冲突（真实地雷）----

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_mechanism_path_is_appended_not_prepended(self):
        """机制仓与本仓都有 hybrid/ 包 —— 机制仓必须排在本仓**后面**。"""
        _dj._ensure_path(_MECH_PATH)
        self.assertIn(_MECH_PATH, sys.path)
        self.assertLess(sys.path.index(LOCAL_AGENT), sys.path.index(_MECH_PATH),
                        "机制仓被插到本仓前面 → 本仓的 hybrid 会被静默换掉")

    @unittest.skipUnless(_MECH_PATH, _MECH_SKIP)
    def test_local_hybrid_still_resolves_to_this_repo(self):
        _dj._ensure_path(_MECH_PATH)
        sys.modules.pop("hybrid", None)          # 只看解析结果，不执行该包
        spec = importlib.util.find_spec("hybrid")
        self.assertIsNotNone(spec)
        self.assertTrue(os.path.abspath(spec.origin).startswith(LOCAL_AGENT),
                        "hybrid 解析到了机制仓：%s" % spec.origin)


if __name__ == "__main__":
    unittest.main(verbosity=2)
