// fetch-all.mjs · 34 仓全量 fetch + 领先/落后核对（增量落盘，可续跑）
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const REG = 'E:/CNBcool/registry/cnb-repos.json';
const REP = 'E:/CNBcool/registry/.fetch-report.json';
const DEADLINE = Date.now() + (Number(process.argv[2] || 220) * 1000);
const reg = JSON.parse(fs.readFileSync(REG, 'utf8').replace(/^\uFEFF/, ''));
let rep = { started_at: new Date().toISOString(), deadline: new Date(DEADLINE).toISOString(), repos: {} };
try { rep = JSON.parse(fs.readFileSync(REP, 'utf8')); } catch {}
rep.repos = rep.repos || {};
const save = () => fs.writeFileSync(REP, JSON.stringify(rep, null, 2) + '\n', 'utf8');
const g = (dir, args, t) => { try { return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: t, stdio: ['ignore','pipe','pipe'] }).trim(); } catch (e) { return null; } };
for (const r of reg.repos) {
  if (Date.now() > DEADLINE) { rep.stopped = 'deadline'; save(); break; }
  const dir = r.state.local_path || ('E:/CNBcool/mirror/' + r.name);
  const prev = rep.repos[r.name];
  if (prev && prev.fetched_at && Date.now() - Date.parse(prev.fetched_at) < 30 * 60 * 1000) continue;
  const head = g(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], 15000);
  if (!head) { const empty = g(dir, ['rev-parse', '--verify', 'HEAD'], 12000) === null; rep.repos[r.name] = { state: empty ? 'empty-upstream' : 'no-repo', fetched_at: new Date().toISOString() }; save(); continue; }
  const f = g(dir, ['fetch', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'], 35000);
  const lr = g(dir, ['rev-list', '--count', '--left-right', 'HEAD...@{u}'], 15000);
  const parts = lr ? lr.split(/\s+/) : [];
  rep.repos[r.name] = { state: f === null ? 'fetch-failed' : 'ok', branch: head, ahead: parts[0] ?? null, behind: parts[1] ?? null, fetched_at: new Date().toISOString() };
  save();
}
rep.finished_at = new Date().toISOString();
save();
const done = Object.values(rep.repos).filter(x => x.fetched_at);
console.log('touched=' + done.length + ' ok=' + done.filter(x => x.state === 'ok').length + ' fail=' + done.filter(x => x.state !== 'ok').length);
