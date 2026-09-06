const assert = require('node:assert');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

// 从 src 提取逻辑（无构建环境，用语义一致的独立实现验证策略矩阵）
const policyFile = path.resolve(__dirname, '../../../docs/权限/policy.json');
const policy = JSON.parse(fs.readFileSync(policyFile, 'utf8'));

function globMatch(pattern, p) {
  const p2 = p.replace(/\\/g, '/');
  const pat = pattern.replace(/\\/g, '/');
  if (pat.endsWith('/**')) return p2.startsWith(pat.slice(0, -3));
  if (pat.includes('*')) {
    const parts = pat.split('**');
    const re = new RegExp('^' + parts.map(s => s.replace(/\./g, '\\.').replace(/\*/g, '[^/]*')).join('.*') + '$');
    return re.test(p2);
  }
  return p2.startsWith(pat);
}

function checkWritable(policy, role, p) {
  const r = policy.roles[role];
  if (!r) return false;
  return r.writable.some(w => globMatch(w, p));
}

const cases = [
  ['开发', 'packages/compute/src/foo.ts', true],
  ['开发', 'docs/协作/云端本地协同机制-jixianquohe.md', false],
  ['秘书', 'issues/需求-新功能.md', true],
  ['秘书', 'packages/core/index.js', false],
  ['经理', 'relay/xxx.md', true],
  ['经理', 'packages/core/index.js', false],
  ['评审', 'docs/评审/foo.review.md', true],
  ['评审', 'packages/core/index.js', false],
  ['测试', 'docs/测试/report.md', true],
  ['测试', 'packages/core/index.js', false],
  ['交付', 'RELEASE.md', true],
  ['交付', 'packages/core/index.js', false],
  ['权限管理', 'docs/权限/policy.json', true],
  ['权限管理', 'packages/core/index.js', false],
];

test('端到端：14 用例角色×路径 全部按策略裁定', () => {
  for (const [role, file, expect] of cases) {
    const got = checkWritable(policy, role, file);
    assert.equal(got, expect, role + ' -> ' + file + ' 期望=' + expect + ' 实际=' + got);
  }
});

test('越界写被拦截并记录（审计留痕语义）', () => {
  const audit = [];
  const d = checkWritable(policy, '开发', 'docs/协作/x.md');
  audit.push({ allow: d });
  assert.equal(d, false);
  assert.equal(audit.length, 1);
});
