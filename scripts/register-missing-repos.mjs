// register-missing-repos.mjs · 把 mirror 里存在但 registry 未登记的仓库自动补登（幂等）
// 用途：替代手工改 registry（守护进程会覆盖手工改动）。事实来源=本地 git（ls-remote 实测），不用猜。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// 仓库根：优先环境变量 CNB_ROOT，否则按脚本自身位置推导（scripts/ 的上一级）
const ROOT = process.env.CNB_ROOT
  ? path.resolve(process.env.CNB_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REG = path.join(ROOT, 'registry', 'cnb-repos.json');
const MIRROR = path.join(ROOT, 'mirror');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
// mirror/ 不存在时不要抛（无从补登，属正常情形）→ 记一句并正常退出。
// 守卫必须在读注册表之前：mirror 与 registry 可能一起缺，先判 mirror 免得先被注册表炸掉。
if (!fs.existsSync(MIRROR)) {
  console.error('[register-missing-repos] mirror/ 不存在：' + MIRROR + ' → 无可补登仓库，正常退出');
  process.exit(0);
}
const reg = readJson(REG);
const known = new Set(reg.repos.map(r => r.name));
const dirs = fs.readdirSync(MIRROR, { withFileTypes: true })
  .filter(e => e.isDirectory())
  .map(e => e.name)
  // wt-* 是开发席的临时 worktree，不是镜像仓（与 align-audit / cnb-sync 同口径）
  .filter(n => !/^wt-/.test(n));
const missing = dirs.filter(n => !known.has(n) && !n.startsWith('.'));
const added = [];
const now = new Date().toISOString();
for (const n of missing) {
  const dir = path.join(MIRROR, n);
  let branch = null, head = null, empty = false;
  try {
    const lr = execFileSync('git', ['-C', dir, 'ls-remote', '--symref', 'origin', 'HEAD'], { encoding: 'utf8', timeout: 30000 });
    const m = lr.match(/ref: refs\/heads\/(\S+)\s+HEAD/);
    branch = m ? m[1] : null;
    const h = lr.match(/\b([0-9a-f]{7,40})\s+HEAD/);
    head = h ? h[1] : null;
    if (!head) empty = true;
  } catch (e) { empty = true; }
  // 仓路径取**本地 git remote**（事实源）：组织下还有 yutoujing 等子命名空间，
  // 写死 'dongdongxiaozu/<目录名>' 会给子命名空间仓登记错路径 → 云端 404 →
  // 回传器改道开 issue → 每轮重试再开一个。取不到就留 null（判不出来，不猜）。
  let remoteUrl = '';
  try { remoteUrl = execFileSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 15000 }).trim(); } catch (e) { remoteUrl = ''; }
  const pm = remoteUrl.match(/cnb\.cool[\/:]([^/]+(?:\/[^/]+)+?)(?:\.git)?\s*$/i);
  const repoPath = pm ? pm[1] : null;
  added.push({
    name: n, path: repoPath, web_url: repoPath ? 'https://cnb.cool/' + repoPath : null,
    visibility: 'Public', flags: 'Unknown', lang: null, desc: '', category: 'undecided',
    state: {
      phase: empty ? 'empty-upstream' : 'cloned', local_path: dir.replace(/\\/g, '/'),
      last_sync: null, last_fetch: null, open_issues: null, branch,
      ahead: null, behind: null, secretary: null, relay_gids: [], dirty: null,
      last_commit: null, open_prs: null, cloud_default_branch: branch,
      branch_intent: branch, off_branch_intent: null, local_only: null, cloud_only: null,
      align_state: null, align_checked_at: null, branch_drift: null,
      registered_at: now, registered_by: 'register-missing-repos.mjs (ls-remote 实测)'
    }
  });
}
if (added.length) {
  reg.repos.push(...added);
  reg.meta.total = reg.repos.length;
  reg.meta.notes = (reg.meta.notes || '') + ' ｜ 2026-10-20 register-missing-repos.mjs 自动补登：' + added.map(a => a.name + '(' + a.state.phase + ')').join(',');
  fs.writeFileSync(REG, JSON.stringify(reg, null, 2) + '\n', 'utf8');
}
console.log('missing=' + missing.length, 'added=' + added.map(a => a.name + ':' + a.state.phase).join(','), 'total=' + reg.repos.length);
