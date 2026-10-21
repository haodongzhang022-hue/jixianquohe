// cnb-sync drain 开关契约测试（离线：不触网、不起守护进程）
// 2026-10-21：评审要求「默认必须 drain；跳过必须显式给原因」，此处把该契约钉死。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'scripts', 'cnb-sync.js'), 'utf8');

// 从源码取出 parseDrainArg，在隔离作用域里求值（不 require 守护主流程）
function loadParseDrainArg() {
  const m = SRC.match(/function parseDrainArg\(argv\)\s*\{[\s\S]*?\n\}/);
  assert.ok(m, 'cnb-sync.js 里找不到 parseDrainArg');
  return new Function('argv', m[0] + '\nreturn parseDrainArg(argv);');
}

test('无 --no-review-drain → 必须 drain', () => {
  const r = loadParseDrainArg()([]);
  assert.equal(r.skip, false);
  assert.equal(r.missingReason, false);
});

test('只有 --no-review-drain（无原因）→ 不许跳过', () => {
  const r = loadParseDrainArg()(['--no-review-drain']);
  assert.equal(r.skip, false);
  assert.equal(r.missingReason, true);
});

test('--no-review-drain + 原因 → 允许跳过并带原因', () => {
  const r = loadParseDrainArg()(['--no-review-drain', '--review-drain-skip-reason', '运维窗口']);
  assert.equal(r.skip, true);
  assert.equal(r.reason, '运维窗口');
});

test('原因取值其实指向下一个开关 → 视为缺原因', () => {
  const r = loadParseDrainArg()(['--no-review-drain', '--review-drain-skip-reason', '--interval', '1800']);
  assert.equal(r.skip, false);
  assert.equal(r.missingReason, true);
});

test('= 形式：--review-drain-skip-reason=原因 → 允许跳过并带原因', () => {
  const r = loadParseDrainArg()(['--no-review-drain', '--review-drain-skip-reason=运维窗口']);
  assert.equal(r.skip, true);
  assert.equal(r.reason, '运维窗口');
  assert.equal(r.missingReason, false);
});

test('= 形式但值为空 → 视为缺原因（不许跳过）', () => {
  const r = loadParseDrainArg()(['--no-review-drain', '--review-drain-skip-reason=']);
  assert.equal(r.skip, false);
  assert.equal(r.missingReason, true);
});

test('= 形式但没有 --no-review-drain → 不跳过', () => {
  const r = loadParseDrainArg()(['--review-drain-skip-reason=运维窗口']);
  assert.equal(r.skip, false);
  assert.equal(r.missingReason, false);
});

test('drain 必须真的接进主周期（字面量守卫）', () => {
  assert.match(SRC, /const rev = drainReviewPending\(\);/);
  assert.match(SRC, /drainReviewIfNeeded\(process\.argv\)/);
});
