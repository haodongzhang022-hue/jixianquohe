// fetch-all.mjs · 34 仓全量 fetch + 领先/落后核对（增量落盘，可续跑）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// 仓库根：优先环境变量 CNB_ROOT，否则按脚本自身位置推导（scripts/ 的上一级）
const ROOT = process.env.CNB_ROOT
  ? path.resolve(process.env.CNB_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REG = path.join(ROOT, 'registry', 'cnb-repos.json');
const REP = path.join(ROOT, 'registry', '.fetch-report.json');
const MIRROR = path.join(ROOT, 'mirror');
const DEADLINE = Date.now() + (Number(process.argv[2] || 220) * 1000);
const reg = JSON.parse(fs.readFileSync(REG, 'utf8').replace(/^\uFEFF/, ''));
let rep = { started_at: new Date().toISOString(), deadline: new Date(DEADLINE).toISOString(), repos: {} };
try { rep = JSON.parse(fs.readFileSync(REP, 'utf8')); } catch {}
rep.repos = rep.repos || {};
const save = () => fs.writeFileSync(REP, JSON.stringify(rep, null, 2) + '\n', 'utf8');
const g = (dir, args, t) => { try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: t, stdio: ['ignore','pipe','pipe'] }).trim(); } catch (e) { return null; } };
// 远端引用显式解析：origin/<当前分支> → origin/main → origin/master。
// 2026-10-21 修正：不再用 '@{u}'（无 upstream 的仓库会直接 fatal，且口径与 align-audit 相反）。
function resolveRemoteRef(dir, branch) {
  const cands = [];
  if (branch && branch !== 'HEAD') cands.push('origin/' + branch);
  cands.push('origin/main', 'origin/master');
  for (const c of cands) {
    if (g(dir, ['rev-parse', '--verify', '--quiet', c], 12000)) return c;
  }
  return null;
}
for (const r of reg.repos) {
  if (Date.now() > DEADLINE) { rep.stopped = 'deadline'; save(); break; }
  const dir = r.state.local_path || path.join(MIRROR, r.name);
  const prev = rep.repos[r.name];
  if (prev && prev.fetched_at && Date.now() - Date.parse(prev.fetched_at) < 30 * 60 * 1000) continue;
  const head = g(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], 15000);
  if (!head) { const empty = g(dir, ['rev-parse', '--verify', 'HEAD'], 12000) === null; rep.repos[r.name] = { state: empty ? 'empty-upstream' : 'no-repo', fetched_at: new Date().toISOString() }; save(); continue; }
  const f = g(dir, ['fetch', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'], 35000);
  // 口径与 align-audit.mjs / 面板 state.ahead|behind 完全一致：
  //   ahead  = 本地领先 = rev-list --count <remoteRef>..HEAD
  //   behind = 本地落后 = rev-list --count HEAD..<remoteRef>
  const remoteRef = resolveRemoteRef(dir, head);
  const ahead = remoteRef ? g(dir, ['rev-list', '--count', remoteRef + '..HEAD'], 15000) : null;
  const behind = remoteRef ? g(dir, ['rev-list', '--count', 'HEAD..' + remoteRef], 15000) : null;
  rep.repos[r.name] = {
    state: f === null ? 'fetch-failed' : 'ok', branch: head, remote_ref: remoteRef,
    ahead: ahead === null ? null : Number(ahead),
    behind: behind === null ? null : Number(behind),
    fetched_at: new Date().toISOString(),
  };
  save();
}
rep.finished_at = new Date().toISOString();
save();
const done = Object.values(rep.repos).filter(x => x.fetched_at);
console.log('touched=' + done.length + ' ok=' + done.filter(x => x.state === 'ok').length + ' fail=' + done.filter(x => x.state !== 'ok').length);
