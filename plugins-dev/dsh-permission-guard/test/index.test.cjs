const assert = require('node:assert');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const policyFile = path.resolve(__dirname, '../../../docs/权限/policy.json');
const policy = JSON.parse(fs.readFileSync(policyFile, 'utf8'));

function fastGlob(pat, p) {
  const p2 = p.replace(/\\/g, '/');
  const pat2 = pat.replace(/\\/g, '/');
  if (pat2.endsWith('/**')) return p2.startsWith(pat2.slice(0, -3));
  if (pat2.includes('*')) {
    const parts = pat2.split('**');
    const re = new RegExp('^' + parts.map(s => s.replace(/\./g, '\.').replace(/\*/g, '[^/]*')).join('.*') + '$');
    return re.test(p2);
  }
  return p2.startsWith(pat2);
}

test('policy.json 可读且含七角色', () => {
  assert.ok(policy.version >= 1);
  const roles = Object.keys(policy.roles);
  ['秘书','经理','开发','评审','测试','交付','权限管理'].forEach(r => assert.ok(roles.includes(r), '缺角色:' + r));
});

test('开发角色白名单判定', () => {
  const dev = policy.roles['开发'].writable;
  assert.ok(dev.some(p => fastGlob(p, 'packages/core/src/foo.ts')));
  assert.ok(!dev.some(p => fastGlob(p, 'docs/协作/云端本地协同机制-jixianquohe.md')));
});

test('评审角色白名单判定', () => {
  const rev = policy.roles['评审'].writable;
  assert.ok(rev.some(p => fastGlob(p, 'docs/评审/xxx.review.md')));
  assert.ok(!rev.some(p => fastGlob(p, 'packages/core/index.js')));
});

test('权限管理角色可写 policy', () => {
  const pm = policy.roles['权限管理'].writable;
  assert.ok(pm.some(p => fastGlob(p, 'docs/权限/policy.json')));
});

test('秘书不越界写代码', () => {
  const sec = policy.roles['秘书'].writable;
  assert.ok(!sec.some(p => fastGlob(p, 'packages/core/index.js')));
  assert.ok(sec.some(p => fastGlob(p, 'issues/需求-x.md')));
});
