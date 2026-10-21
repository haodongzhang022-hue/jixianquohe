// repo-hygiene.test.mjs · 仓库卫生契约（方向 / 合并 / 去硬编码）
// 离线静态断言：不触网、不起守护进程、不读 mirror/。
//
// 锁住三条：
//   1. 方向：ahead/behind 的语义与 align-audit 正本、面板 state.ahead|behind 同向
//      （ahead = 本地领先，behind = 本地落后）；局部名不得再与含义相反。
//   2. 合并：registry 回写必须以磁盘最新值为基底，只覆盖本轮自算字段
//      （旧写法会用开头的旧快照盖掉 align-audit 刚写回的字段）。
//   3. 去硬编码：仓内脚本/壳不得写死本机绝对路径（整仓可搬走）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const SYNC = read('scripts', 'cnb-sync.js');
const FETCH = read('scripts', 'fetch-all.mjs');

// 去掉引号再比对：源码里的单引号只是书写形式，语义看的是记号顺序。
const flat = (s) => s.split(String.fromCharCode(39)).join('');

// 仓根绝对路径字面量：分段拼接，测试文件自身不含该字面量。
const NEEDLE = 'E:' + '/CNB' + 'cool';
const NEEDLE_BS = 'E:' + String.fromCharCode(92) + '/CNB' + String.fromCharCode(92) + 'cool';

test('方向：cnb-sync 的 ahead/behind 与正本同向（ahead=本地领先）', () => {
  assert.ok(flat(SYNC).includes('rev-list, --count, remote + .. + local'),
    'cnb-sync 不再按 remote..local 计本地领先');
  assert.ok(flat(SYNC).includes('rev-list, --count, local + .. + remote'),
    'cnb-sync 不再按 local..remote 计本地落后');
  assert.ok(SYNC.includes('ahead_commits: Number(local_only || 0)'),
    'ahead 必须取 local_only（本地领先）');
  assert.ok(SYNC.includes('behind_commits: Number(cloud_only || 0)'),
    'behind 必须取 cloud_only（本地落后）');
});

test('方向：fetch-all 的 ahead/behind 与 align-audit 同向', () => {
  assert.ok(flat(FETCH).includes('rev-list, --count, remoteRef + ..HEAD'),
    'fetch-all 的 ahead 口径必须与正本同向');
  assert.ok(flat(FETCH).includes('rev-list, --count, HEAD.. + remoteRef'),
    'fetch-all 的 behind 口径必须与正本同向');
});

test('合并：registry 回写以磁盘最新值为基底（不拿旧快照盖回去）', () => {
  assert.ok(SYNC.includes('f.state = { ...(f.state || {}), ...own };'),
    'registry 回写必须以磁盘最新 state 为基底');
  assert.ok(!SYNC.includes('...reg.repos'),
    'registry 回写仍在用本轮开头的旧快照盖回去');
});

test('drain 接线仍在主周期内（字面量守卫）', () => {
  assert.ok(SYNC.includes('const rev = drainReviewPending();'));
  assert.ok(SYNC.includes('drainReviewIfNeeded(process.argv)'));
});

test('去硬编码：仓内脚本与壳不写死本机绝对路径', () => {
  const files = [
    'scripts/cnb-sync.js',
    'scripts/align-audit.mjs',
    'scripts/fetch-all.mjs',
    'scripts/register-missing-repos.mjs',
    'scripts/start-board-api.ps1',
    'scripts/ensure-cnb-board-mcp.ps1',
    'local-agent/review/local_review.py',
    'local-agent/review/review_relay.py',
    'local-agent/review/test_review_offload.py',
    'local-agent/review/test_relay_selftest.py',
    'local-agent/review/test_local_review.py',
    'local-agent/review_gateway/cli.py',
    'local-agent/review_gateway/shells/dongjiagoushi_review.py',
    'services/cnb-board-api/app.py',
  ];
  for (const f of files) {
    const txt = read(f);
    assert.ok(!txt.includes(NEEDLE), f + ' 仍写死绝对路径');
    assert.ok(!txt.includes(NEEDLE_BS), f + ' 仍写死绝对路径');
  }
});

test('可搬走：路径按脚本自身位置推导', () => {
  assert.ok(SYNC.includes('process.env.CNB_ROOT'));
  assert.ok(FETCH.includes('process.env.CNB_ROOT'));
  assert.ok(read('scripts/start-board-api.ps1').includes('$PSScriptRoot'));
  assert.ok(read('scripts/ensure-cnb-board-mcp.ps1').includes('$PSScriptRoot'));
});
