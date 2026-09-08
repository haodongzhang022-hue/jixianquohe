// cnb-sync.js · 本地↔云端 28 仓库全量同步守护（v2 全仓库版）
// 用法: node scripts/cnb-sync.js --once | node scripts/cnb-sync.js --interval 180
// 能力: ① git fetch/prune 所有 mirror 仓库 ② 拉每个仓库 open issue/PR 状态
//       ③ 变更写入 .cloud-sync/inbox.md ④ 回填 registry/cnb-repos.json 状态机
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const NODE = process.execPath;
const REG = 'E:/CNBcool/registry/cnb-repos.json';
const MIRROR = 'E:/CNBcool/mirror';
const STATE_DIR = 'E:/CNBcool/.cloud-sync';
const INBOX = path.join(STATE_DIR, 'inbox.md');
const ISSUE_STATE = path.join(STATE_DIR, 'issue-state.json');

function cnb(args) {
  return execFileSync('cnb', args, { encoding: 'utf8', timeout: 90000, shell: true });
}
function run(cmd, args, cwd) {
  return execFileSync(cmd, args, { encoding: 'utf8', cwd, timeout: 120000 });
}
function loadReg() {
  let raw = fs.readFileSync(REG, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}
function b64safe(s) { return Buffer.from(String(s)).toString('base64').slice(0, 3); }

async function gitFetchAll(reg) {
  const dirs = fs.readdirSync(MIRROR, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
  const results = [];
  for (const d of dirs) {
    const gitDir = path.join(MIRROR, d, '.git');
    if (!fs.existsSync(gitDir)) continue;
    try {
      const out = run('git', ['fetch', '--all', '--prune'], path.join(MIRROR, d));
      results.push({ name: d, ok: true, out: (out || '').split('\n').filter(l => l).slice(-2).join(' | ') });
    } catch (e) {
      results.push({ name: d, ok: false, err: String(e.message || e).slice(0, 200) });
    }
  }
  return results;
}

async function pullIssues(reg) {
  const changes = [];
  let old = {};
  if (fs.existsSync(ISSUE_STATE)) { try { old = JSON.parse(fs.readFileSync(ISSUE_STATE, 'utf8')); } catch {} }
  const snap = {};
  for (const r of reg.repos) {
    const repoPath = r.path || ('dongdongxiaozu/' + r.name);
    try {
      const raw = cnb(['issues', 'list-issues', '--repo', repoPath, '--state', 'open', '--page-size', '50', '-v']);
      const obj = JSON.parse(raw);
      const data = (obj && obj.data) || [];
      const key = r.name;
      snap[key] = {};
      for (const i of data) {
        const sk = '#' + i.number + (i.title ? ':' + i.title : '');
        snap[key][sk] = (i.updated_at || '') + '|' + (i.state || '') + '|' + (i.priority || '') + '|' + (i.comment_count ?? 0);
      }
      r.state.open_issues = data.length;
      const oldKeys = old[key] ? Object.keys(old[key]) : [];
      const newKeys = Object.keys(snap[key]);
      const changedIn = newKeys.filter(k => !(k in (old[key] || {})) || old[key][k] !== snap[key][k]);
      const closedOut = oldKeys.filter(k => !(k in snap[key]));
      if (changedIn.length || closedOut.length) {
        changes.push({ repo: r.name, opened_changed: changedIn, closed: closedOut });
      }
    } catch (e) { /* 某些仓库可能无 issues 权限，跳过 */ }
  }
  // PR 状态拉取（v2.1）: 逐仓 open PR → 登记到 r.state.open_prs + PR 行入 snap[key].__pr__
  for (const r of reg.repos) {
    const repoPath = r.path || ('dongdongxiaozu/' + r.name);
    try {
      const raw = cnb(['pulls', 'list-pulls', '--repo', repoPath, '--state', 'open', '--page-size', '50', '-v']);
      const obj = JSON.parse(raw);
      const data = (obj && obj.data) || [];
      r.state.open_prs = data.length;
      if (!snap[r.name]) snap[r.name] = {};
      const prRows = {};
      for (const p of data) {
        const sk = 'PR#' + p.number + (p.title ? ':' + p.title : '');
        prRows[sk] = (p.updated_at || '') + '|' + (p.state || '') + '|' + (p.target_branch || '') + '|' + (p.merge_status || '');
      }
      const prKey = r.name + ':pr';
      const oldPr = old[prKey] || {};
      const diffs = Object.keys(prRows).filter(k => !(k in oldPr) || oldPr[k] !== prRows[k]);
      if (diffs.length) changes.push({ repo: r.name + ' PR', opened_changed: diffs, closed: [] });
      snap[r.name + ':pr'] = prRows;
    } catch (e) { /* PR 权限或空仓跳过 */ }
  }
  const changedCount = changes.length;
  if (changes.length) {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    fs.appendFileSync(INBOX, '\n## ' + stamp + ' 云端 Issue/PR 变更（' + changedCount + ' 仓库）\n');
    for (const c of changes) {
      fs.appendFileSync(INBOX, '  - [' + c.repo + '] 新增/变化: ' + (c.opened_changed.join(', ') || '-') + '；关闭: ' + (c.closed.join(', ') || '-') + '\n');
    }
  } else {
    fs.appendFileSync(INBOX, '\n## ' + new Date().toLocaleString('zh-CN', { hour12: false }) + ' 巡检：无 Issue/PR 变化\n');
  }
  fs.writeFileSync(ISSUE_STATE, JSON.stringify(snap, null, 2));
  return changes;
}

async function main() {
  const reg = loadReg();
  const fetchRes = await gitFetchAll(reg);
  const fetchOk = fetchRes.filter(r => r.ok).length;
  console.log('[cnb-sync] git fetch:', fetchOk + '/' + fetchRes.length, 'OK');
  const fails = fetchRes.filter(r => !r.ok);
  if (fails.length) console.log('[cnb-sync] fetch 失败:', fails.map(f => f.name + ':' + f.err.slice(0, 60)).join('; '));
  const ch = await pullIssues(reg);
  console.log('[cnb-sync] issue 变更仓库数:', ch.length);
  // 回写 registry 同步时间
  const now = new Date().toISOString();
  for (const r of reg.repos) { r.state.last_sync = now; }
  fs.writeFileSync(REG, JSON.stringify(reg, null, 2));
  console.log('[cnb-sync] registry 已回填 last_sync=' + now);
  const pr = await Promise.resolve().then(() => 0); // PR 状态留待 web 端更准（CLI pulls 需逐仓）
  return { fetchOk, fetchTotal: fetchRes.length, issueChanges: ch.length, ts: now };
}

const once = process.argv.includes('--once');
const ia = process.argv.indexOf('--interval');
const iv = ia > 0 ? (parseInt(process.argv[ia + 1], 10) || 180) : 180;
if (once) { main().then(r => console.log('[cnb-sync] done:', JSON.stringify(r))).catch(e => console.error('[cnb-sync] ERR:', e.message)); }
else { main().catch(e => console.error('[cnb-sync] ERR:', e.message)); setInterval(() => main().catch(e => console.error('[cnb-sync] ERR:', e.message)), iv * 1000); }
