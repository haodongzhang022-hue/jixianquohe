#!/usr/bin/env node
/**
 * align-audit.mjs —— 本地 × 云端「对齐巡检」（唯一正本 · 2026-10-15 立）
 *
 * ── 为什么要另立正本 ──────────────────────────────────────────────
 * 2026-10-15 复核发现「本地×云端对齐」这一个事实此前没有实现者：
 *   1) docs/协作/云端本地协同-28仓库总纲.md:44 声称
 *      「cnb-sync.js 守护 git fetch + issue 状态 → registry（ahead/behind/open_issues）」；
 *      实际 scripts/cnb-sync.js 全文只把 ahead/behind 写进 .cloud-sync/inbox.md 的人读行，
 *      从未写回 registry。registry/cnb-repos.json 的 state.ahead/state.behind 是**常量 0**。
 *   2) scripts/git-audit.ps1 与 cnb-sync.js:250-251 的 ahead/behind **方向相反**：
 *      ahead 算的是 `local..remote`（= 云端独有 = 本地落后），却命名为/印成「领先」。
 *   3) git-audit.ps1 在无 upstream 时 ahead/behind 保持 0 → **判不出来显示成 0 = 假绿**。
 *   4) 产物 registry/.git-audit.json 停更在 2026-09-08（28 条，全 0），无任何巡检在跑。
 * 面板 services/cnb-board-api/app.py:123-124 读的正是 state.ahead/behind 且默认 0，
 * 于是「面板显示 0/0」与「实际落后若干提交」都是真算出来的、都很确定 —— 冲突不可能被发现。
 *
 * ── 口径（本文件即定义，改这里就是改正本）─────────────────────────
 *   ahead   = 本地领先云端的提交数 = rev-list --count <remoteRef>..HEAD
 *   behind  = 本地落后云端的提交数 = rev-list --count HEAD..<remoteRef>
 *   align_state:
 *     aligned     本地与云端同点、工作区干净
 *     local_ahead 本地有云端没有的提交（我有别人没有）
 *     cloud_ahead 云端有本地没有的提交（别人有我没有 = 本地落后）
 *     diverged    两边各有独有提交（真分叉，合并会出现冲突）
 *     dirty_only  同点但有未提交改动
 *     unknown     取不到远端引用 / 判不出来 —— **记 null，绝不写 0**
 *   branch_intent = 本地**应该**停在哪个分支（默认 = 云端默认分支）。
 *     实测本地分支 ≠ branch_intent → off_branch_intent=true（需处置）。
 *     例：piliangzijiedan-dong 云端默认分支是 auto/agent-collab-research-3843，
 *     registry 里显式把 branch_intent 钉成 main（有意为之），不算异常；
 *     而 cangkutongyongzhichiku 实测停在 feat/cloud-to-local-delivery-v1
 *     却没人声明过 → 算异常。
 *
 * 产出：
 *   registry/.align-audit.json   正本快照（含口径声明、覆盖缺口、逐仓结论）
 *   registry/cnb-repos.json      回写 state.{branch,cloud_default_branch,branch_intent,
 *                                off_branch_intent,ahead,behind,align_state,
 *                                align_checked_at,dirty,last_commit}
 *   registry/.align-audit.log    历史（每次一行，可回答「这条分歧从什么时候开始」）
 *
 * 用法（纯 CPU + 轻 HTTP，零 token）：
 *   node scripts/align-audit.mjs --dry-run     只算不写
 *   node scripts/align-audit.mjs               算 + 写
 *   node scripts/align-audit.mjs --no-net      跳过 CNB API 与 ls-remote（离线/无凭据）
 *   node scripts/align-audit.mjs --fetch       先 git fetch --all --prune 再算（最准，最慢）
 *   node scripts/align-audit.mjs --json        只输出 JSON（喂管道）
 *   node scripts/align-audit.mjs --interval 3600 --fetch  常驻周期巡检（喂 guardian；父进程永不退出）
 * 退出码：0 全对齐 · 1 有需处置项 · 2 存在 unknown（判不出来，不许当绿）
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIRROR = path.join(ROOT, 'mirror');
const REG = path.join(ROOT, 'registry', 'cnb-repos.json');
const OUT = path.join(ROOT, 'registry', '.align-audit.json');
const LOG = path.join(ROOT, 'registry', '.align-audit.log');

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const DRY = has('--dry-run');
const NO_NET = has('--no-net');
const FETCH = has('--fetch');

// ── 周期模式（喂 guardian / 常驻巡检）────────────────────────────────────────
// 每轮把自己**当子进程重跑一次**（去掉 --interval 再传其余参数）。子进程退出码 1/2
// 是正常结论（有需处置 / 有 unknown），不是崩溃；父进程因此永不退出、永不非零退出，
// 否则 guardian 会把它当崩溃并反复重启，日志被重启噪声淹没。
const intervalIdx = argv.indexOf('--interval');
const INTERVAL_S = intervalIdx >= 0 ? Number(argv[intervalIdx + 1]) : 0;
if (INTERVAL_S > 0) {
  const childArgs = argv.filter((a, i) => a !== '--interval' && i !== intervalIdx + 1);
  const self = fileURLToPath(import.meta.url);
  let cycle = 0;
  for (;;) {
    cycle += 1;
    console.log(`[loop] === 第 ${cycle} 轮 ${new Date().toISOString()} ===`);
    try {
      execFileSync(process.execPath, [self, ...childArgs], { stdio: 'inherit', cwd: ROOT });
    } catch (err) {
      console.log(`[loop] 子进程退出码 ${err.status ?? '?'}（1/2 = 需处置/unknown，属正常结论，非崩溃）`);
    }
    console.log(`[loop] 下一轮 ${INTERVAL_S}s 后（改周期=改 guardian 挂载参数，勿在此写第二处）`);
    await new Promise((r) => setTimeout(r, INTERVAL_S * 1000));
  }
}
const JSON_ONLY = has('--json');

const TOKEN = process.env.CNB_TOKEN || process.env.cnbcooldong || '';
const STALE_HOURS = 24;

/* ---------- git helpers（全部 windowsHide，无窗口） ---------- */
function git(dir, args, timeout = 60000) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, windowsHide: true,
  }).trim();
}
function gitTry(dir, args, timeout = 60000) {
  try { return { ok: true, out: git(dir, args, timeout) }; }
  catch (e) { return { ok: false, err: String(e.stderr || e.message || '').trim().split(/\r?\n/)[0].slice(0, 160) }; }
}
function readJsonBomSafe(p) { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '')); }
function writeJson(p, obj) { fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf8'); }

/* ---------- 1. 云端侧：CNB org 仓库清单（三方覆盖比对用） ---------- */
async function fetchCloudRepoList() {
  if (NO_NET) return { source: 'skipped(--no-net)', repos: null };
  if (!TOKEN) return { source: 'skipped(no-token)', repos: null };
  try {
    const res = await fetch('https://api.cnb.cool/user/repos?page=1&page_size=200', {
      headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' },
    });
    if (!res.ok) return { source: `error(http-${res.status})`, repos: null };
    const data = await res.json();
    const arr = Array.isArray(data) ? data : (data.repos || data.data || []);
    return {
      source: 'api.cnb.cool/user/repos',
      repos: arr.map((r) => ({
        name: String(r.name || r.path || '').split('/').pop(),
        path: r.path || null,
        visibility: r.visibility || null,
        default_branch: r.default_branch || r.defaultBranch || null,
        created_at: r.created_at || r.createdAt || null,
      })).filter((r) => r.name),
    };
  } catch (e) {
    return { source: `error(${String(e.message || e).slice(0, 60)})`, repos: null };
  }
}

/* ---------- 2. 本地侧：逐仓 git 事实 ---------- */
function auditRepo(dir, entry) {
  const name = path.basename(dir);
  const r = {
    name, dir,
    local_branch: null, head: null, dirty: null, last_commit: null,
    cloud_default_branch: null, default_branch_source: null,
    on_cloud_default: null, branch_intent: null, off_branch_intent: null,
    registry_branch_claimed: null, registry_branch_mismatch: null,
    remote_ref: null, ahead: null, behind: null, local_only: null, cloud_only: null,
    branch_drift: null, remote_ref_age_hours: null, align_state: 'unknown', notes: [],
  };

  if (!fs.existsSync(path.join(dir, '.git'))) { r.notes.push('no-.git'); return r; }
  if (FETCH) gitTry(dir, ['fetch', '--all', '--prune'], 180000);

  const b = gitTry(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (b.ok) r.local_branch = b.out;
  const h = gitTry(dir, ['rev-parse', 'HEAD']);
  if (h.ok) r.head = h.out;
  const st = gitTry(dir, ['status', '--porcelain']);
  if (st.ok) r.dirty = st.out ? st.out.split(/\r?\n/).filter(Boolean).length : 0;
  const lc = gitTry(dir, ['log', '-1', '--format=%cd', '--date=iso']);
  if (lc.ok) r.last_commit = lc.out;

  try {
    const fh = path.join(dir, '.git', 'FETCH_HEAD');
    if (fs.existsSync(fh)) r.remote_ref_age_hours = +((Date.now() - fs.statSync(fh).mtimeMs) / 3600000).toFixed(1);
  } catch { /* ignore */ }

  // 云端默认分支：优先 ls-remote --symref（权威），否则本地 origin/HEAD（可能陈旧）
  if (!NO_NET) {
    const lr = gitTry(dir, ['ls-remote', '--symref', 'origin', 'HEAD'], 30000);
    if (lr.ok) {
      const m = lr.out.match(/^ref:\s+refs\/heads\/(\S+)\s+HEAD/m);
      if (m) { r.cloud_default_branch = m[1]; r.default_branch_source = 'ls-remote'; }
    }
  }
  if (!r.cloud_default_branch) {
    const sr = gitTry(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    if (sr.ok && sr.out.startsWith('origin/')) {
      r.cloud_default_branch = sr.out.slice('origin/'.length);
      r.default_branch_source = 'local-symbolic-ref(可能陈旧)';
    }
  }

  const onBranch = !!r.local_branch && r.local_branch !== 'HEAD';
  if (onBranch && r.cloud_default_branch) r.on_cloud_default = r.local_branch === r.cloud_default_branch;

  const st0 = (entry && entry.state) || {};
  r.registry_branch_claimed = st0.branch || null;
  if (onBranch && r.registry_branch_claimed) {
    r.registry_branch_mismatch = r.registry_branch_claimed !== r.local_branch;
  }
  // branch_intent：registry 里显式钉过的优先（有意为之），否则默认=云端默认分支
  r.branch_intent = st0.branch_intent || r.cloud_default_branch || null;
  if (onBranch && r.branch_intent) r.off_branch_intent = r.local_branch !== r.branch_intent;

  if (onBranch && !r.cloud_default_branch) r.notes.push('云端默认分支取不到（对齐方向可能不是主线）');
  if (r.off_branch_intent) r.notes.push(`不在预期分支：本地 ${r.local_branch}，预期 ${r.branch_intent}`);
  if (r.registry_branch_mismatch) r.notes.push(`registry 声明分支 ${r.registry_branch_claimed} ≠ 实测 ${r.local_branch}`);
  // 本地无提交：云端也空（ls-remote 无任何 ref）时是**判得出来**的事实（两边都没内容），
  // 不该混进 unknown；本地无提交但云端有内容 → 判不出来。
  if (!r.head) {
    const ls0 = gitTry(dir, ['ls-remote', '--heads', 'origin'], 30000);
    if (ls0.ok && !String(ls0.out || '').trim()) {
      r.align_state = 'empty_cloud';
      r.notes.push('both-empty -> 本地无提交且云端无任何 ref，无可对齐内容');
      return r;
    }
    r.notes.push('local-no-commit -> unknown');
    return r;
  }
  if (!onBranch) { r.notes.push('detached-or-unknown-head'); return r; }

  // 远端对照点：本仓当前分支若在云端存在就用它，否则落到云端默认分支并记漂移
  const sameBranch = gitTry(dir, ['rev-parse', '--verify', '--quiet', `origin/${r.local_branch}`]);
  if (sameBranch.ok) {
    r.remote_ref = `origin/${r.local_branch}`;
  } else if (r.cloud_default_branch && r.cloud_default_branch !== r.local_branch) {
    const def = gitTry(dir, ['rev-parse', '--verify', '--quiet', `origin/${r.cloud_default_branch}`]);
    if (def.ok) {
      r.remote_ref = `origin/${r.cloud_default_branch}`;
      r.branch_drift = { local: r.local_branch, cloud_default: r.cloud_default_branch };
    }
  }
  if (r.branch_drift === null && r.cloud_default_branch && r.local_branch !== r.cloud_default_branch && !sameBranch.ok) {
    r.branch_drift = { local: r.local_branch, cloud_default: r.cloud_default_branch };
  }
  if (!r.remote_ref) {
    // 云端整仓为空（ls-remote 无任何 ref）：这是**判得出来**的事实。
    // 本地有提交 → 本地全部领先待上云；本地也无提交 → 两边都空（empty_cloud）。
    const ls = gitTry(dir, ['ls-remote', '--heads', 'origin'], 30000);
    if (ls.ok && !String(ls.out || '').trim()) {
      if (r.head) {
        const cnt = gitTry(dir, ['rev-list', '--count', 'HEAD']);
        r.local_only = Number(cnt.out || 0);
        r.cloud_only = 0;
        r.ahead = r.local_only;
        r.behind = 0;
        r.align_state = 'local_ahead';
        r.notes.push('remote-empty -> 云端空仓（无任何 ref），本地全部提交待上云');
        return r;
      }
      r.align_state = 'empty_cloud';
      r.notes.push('remote-empty -> 云端空仓（无任何 ref），无可对齐内容');
      return r;
    }
    r.notes.push('no-remote-ref -> unknown');
    return r;
  }

  const remoteSha = gitTry(dir, ['rev-parse', r.remote_ref]);
  if (!remoteSha.ok) { r.notes.push('remote-ref-unresolvable -> unknown'); return r; }

  if (remoteSha.out === r.head) {
    r.ahead = 0; r.behind = 0; r.local_only = 0; r.cloud_only = 0;
    r.align_state = r.dirty > 0 ? 'dirty_only' : 'aligned';
  } else {
    const only = gitTry(dir, ['rev-list', '--count', `${r.remote_ref}..HEAD`]);   // 本地独有
    const cloud = gitTry(dir, ['rev-list', '--count', `HEAD..${r.remote_ref}`]);  // 云端独有
    if (!only.ok || !cloud.ok) { r.notes.push('rev-list-failed -> unknown'); return r; }
    r.local_only = Number(only.out || 0);   // = ahead（本地领先）
    r.cloud_only = Number(cloud.out || 0);  // = behind（本地落后）
    r.ahead = r.local_only;
    r.behind = r.cloud_only;
    r.align_state = (r.local_only > 0 && r.cloud_only > 0) ? 'diverged'
      : (r.local_only > 0 ? 'local_ahead' : 'cloud_ahead');
  }
  if (r.remote_ref_age_hours !== null && r.remote_ref_age_hours > STALE_HOURS) {
    r.notes.push(`远端引用 ${r.remote_ref_age_hours}h 未更新（未 fetch，落后数可能偏小）`);
  }
  if (r.branch_drift) r.notes.push(`分支漂移：本地在 ${r.local_branch}，云端默认 ${r.cloud_default_branch}`);
  if (r.dirty > 0) r.notes.push(`工作区有 ${r.dirty} 个未提交改动`);
  return r;
}

/* ---------- 3. 主流程 ---------- */
const cloud = await fetchCloudRepoList();
const reg = readJsonBomSafe(REG);
const byName = new Map(reg.repos.map((r) => [r.name, r]));

// wt-* 是开发席的临时 worktree（git worktree add 出来的），不是镜像仓：
// 计入 mirror 会同时污染 mirror_count 与 unregistered_mirror（假缺口）。
const isTempWorktree = (n) => /^wt-/.test(n);
const dirs = fs.existsSync(MIRROR)
  ? fs.readdirSync(MIRROR, { withFileTypes: true }).filter((d) => d.isDirectory() && !isTempWorktree(d.name)).map((d) => d.name).sort()
  : [];
const audits = dirs.map((d) => auditRepo(path.join(MIRROR, d), byName.get(d)));
const auditByName = new Map(audits.map((a) => [a.name, a]));

/* 覆盖缺口：org（云端） vs registry（登记） vs mirror（镜像） */
const cloudNames = cloud.repos ? cloud.repos.map((r) => r.name) : null;
const regNames = reg.repos.map((r) => r.name);
const mirrorNames = dirs;
const gaps = {
  not_registered: cloudNames ? cloudNames.filter((n) => !regNames.includes(n)) : null,
  not_mirrored: cloudNames ? cloudNames.filter((n) => !mirrorNames.includes(n)) : null,
  unregistered_mirror: mirrorNames.filter((n) => !regNames.includes(n)),
  missing_mirror: regNames.filter((n) => !mirrorNames.includes(n)),
};

const counts = audits.reduce((acc, a) => { acc[a.align_state] = (acc[a.align_state] || 0) + 1; return acc; }, {});
const offIntent = audits.filter((a) => a.off_branch_intent);
const regBranchMismatch = audits.filter((a) => a.registry_branch_mismatch);
const now = new Date();
const snapshot = {
  meta: {
    source: 'scripts/align-audit.mjs',
    generated_at: now.toISOString(),
    generated_at_local: now.toLocaleString('zh-CN', { hour12: false }),
    rules: {
      ahead: '本地领先云端 = rev-list --count <remoteRef>..HEAD',
      behind: '本地落后云端 = rev-list --count HEAD..<remoteRef>',
      branch_intent: '本地应停的分支（registry branch_intent 优先，否则=云端默认分支）',
      unknown_policy: '判不出来一律 null，绝不写 0（唯一事实纪律 §2）',
      empty_cloud: '云端整仓为空（ls-remote 无任何 ref）= 判得出来的事实，单独记态，不计 unknown',
      remote_ref: '优先 origin/<本地分支>；缺失则 origin/<云端默认分支> 并记 branch_drift',
    },
    cloud_listing: { source: cloud.source, count: cloudNames ? cloudNames.length : null },
    mirror_count: mirrorNames.length,
    registry_count: regNames.length,
    counts,
    off_branch_intent: offIntent.map((a) => `${a.name}:${a.local_branch}≠${a.branch_intent}`),
    registry_branch_mismatch: regBranchMismatch.map((a) => `${a.name}:声明${a.registry_branch_claimed}≠实测${a.local_branch}`),
    non_trunk_default: audits.filter((a) => a.cloud_default_branch && !['main', 'master'].includes(a.cloud_default_branch)).map((a) => `${a.name}:${a.cloud_default_branch}`),
    stale_threshold_hours: STALE_HOURS,
  },
  gaps,
  repos: audits,
};

/* 回写 registry state（面板 app.py:123-124 读的就是这里）

   字段所有权（2026-10-21 修正）：
     align-audit 只写自己算得出的这些字段 ——
       branch / cloud_default_branch / branch_intent / off_branch_intent /
       ahead / behind / local_only / cloud_only / align_state / align_checked_at /
       branch_drift / dirty / last_commit / local_path / phase
     其余字段（open_issues / open_prs / last_sync 等）属于 cnb-sync，
     **一律保留磁盘最新值**，禁止用本轮开头的旧快照盖掉。
   旧写法是 f.state = {...f.state, ...r.state}，r.state 是本轮开头的整份旧快照，
   等于把 align-audit 刚回写的字段又用旧值盖回去（实测 34 条全量旧值写盘）。 */
const ALIGN_OWNED_FIELDS = [
  'branch', 'cloud_default_branch', 'branch_intent', 'off_branch_intent',
  'ahead', 'behind', 'local_only', 'cloud_only', 'align_state', 'align_checked_at',
  'branch_drift', 'dirty', 'last_commit', 'local_path', 'phase',
];
const patched = [];
for (const r of reg.repos) {
  const a = auditByName.get(r.name);
  if (!a) continue;
  const s = (r.state = r.state || {});
  const before = { branch: s.branch, ahead: s.ahead, behind: s.behind, phase: s.phase };
  s.branch = a.local_branch || s.branch || null;
  s.cloud_default_branch = a.cloud_default_branch || null;
  s.branch_intent = a.branch_intent || null;
  s.off_branch_intent = a.off_branch_intent;
  s.ahead = a.ahead;                       // null = unknown，面板不会再把它显示成 0
  s.behind = a.behind;
  s.local_only = a.local_only;
  s.cloud_only = a.cloud_only;
  s.align_state = a.align_state;
  s.align_checked_at = snapshot.meta.generated_at;
  s.branch_drift = a.branch_drift;
  s.dirty = a.dirty;
  s.last_commit = a.last_commit || s.last_commit;
  s.local_path = a.dir.replace(/\\/g, '/');
  // phase 只在有确证时覆盖：此前 "synced" 是静态值（从未被算过）
  s.phase = a.align_state === 'aligned' ? 'synced' : (a.align_state === 'unknown' ? 'unknown' : a.align_state);
  const after = { branch: s.branch, ahead: s.ahead, behind: s.behind, phase: s.phase };
  if (JSON.stringify(before) !== JSON.stringify(after)) patched.push({ name: r.name, before, after });
}
for (const n of gaps.unregistered_mirror) patched.push({ name: n, before: null, after: 'mirror 存在但 registry 无条目（未登记）' });

const needsAction = audits.filter((a) => ['diverged', 'local_ahead', 'cloud_ahead', 'dirty_only'].includes(a.align_state));
const unknowns = audits.filter((a) => a.align_state === 'unknown');
const gapTotal = [gaps.not_registered, gaps.not_mirrored, gaps.unregistered_mirror, gaps.missing_mirror]
  .reduce((n, x) => n + (x === null ? 0 : x.length), 0);
const gapPartial = [gaps.not_registered, gaps.not_mirrored].some((x) => x === null);

if (!DRY) {
  writeJson(OUT, snapshot);
  // 读-改-写合并：守护进程跑几分钟，期间外部新增的仓库条目不能被旧副本覆盖
  {
    const fresh = readJsonBomSafe(REG);
    const byName = new Map((fresh.repos || []).map(r => [r.name, r]));
    for (const r of reg.repos || []) {
      const f = byName.get(r.name);
      if (!f) { byName.set(r.name, r); continue; }
      const a = auditByName.get(r.name);
      if (!a) continue;                    // 本轮没巡检到：磁盘最新值原样保留
      const fs2 = f.state || {};
      // 只覆盖 align-audit 拥有的字段；cnb-sync 的字段（open_issues/open_prs/last_sync）不动
      const owned = {
        branch: a.local_branch || fs2.branch || null,
        cloud_default_branch: a.cloud_default_branch || null,
        branch_intent: a.branch_intent || null,
        off_branch_intent: a.off_branch_intent,
        ahead: a.ahead,
        behind: a.behind,
        local_only: a.local_only,
        cloud_only: a.cloud_only,
        align_state: a.align_state,
        align_checked_at: snapshot.meta.generated_at,
        branch_drift: a.branch_drift,
        dirty: a.dirty,
        last_commit: a.last_commit || fs2.last_commit,
        local_path: a.dir.replace(/\\/g, '/'),
        phase: a.align_state === 'aligned' ? 'synced' : (a.align_state === 'unknown' ? 'unknown' : a.align_state),
      };
      f.state = { ...fs2, ...owned };
      byName.set(r.name, f);
    }
    fresh.repos = [...byName.values()];
    if (fresh.meta) fresh.meta.total = fresh.repos.length;
    writeJson(REG, fresh);
  }
  fs.appendFileSync(LOG, JSON.stringify({
    at: snapshot.meta.generated_at, counts, gapTotal,
    needs_action: needsAction.map((a) => `${a.name}:${a.align_state}(${a.ahead ?? '?'}/${a.behind ?? '?'})`),
    off_branch_intent: offIntent.map((a) => `${a.name}:${a.local_branch}≠${a.branch_intent}`),
    unknown: unknowns.map((a) => a.name),
  }) + '\n', 'utf8');
}

if (JSON_ONLY) { process.stdout.write(JSON.stringify(snapshot, null, 2) + '\n'); }
else {
  const L = [];
  L.push(`对齐巡检 ${snapshot.meta.generated_at_local}  [${DRY ? 'DRY-RUN 未写盘' : '已写盘'}]`);
  L.push(`覆盖：云端 ${cloudNames ? cloudNames.length : 'unknown'} · registry ${regNames.length} · mirror ${mirrorNames.length}  (云端清单来源: ${cloud.source})`);
  L.push(`结论：${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  const gapsTxt = [
    ['云端有/本地未登记', gaps.not_registered],
    ['云端有/本地未镜像', gaps.not_mirrored],
    ['mirror 有/registry 未登记', gaps.unregistered_mirror],
    ['registry 有/mirror 缺', gaps.missing_mirror],
  ];
  L.push('缺口：');
  for (const [label, arr] of gapsTxt) L.push(`  · ${label}: ${arr === null ? 'unknown（云端清单取不到，不许当 0）' : (arr.length ? `${arr.length} → ${arr.join(', ')}` : '0')}`);
  if (needsAction.length) {
    L.push('需处置（提交级不一致）：');
    for (const a of needsAction.slice(0, 40)) {
      L.push(`  · ${a.name}  ${a.align_state}  ahead(本地领先)=${a.ahead} behind(本地落后)=${a.behind}  远端=${a.remote_ref}  脏=${a.dirty}${a.branch_drift ? `  漂移:本地${a.branch_drift.local}≠云端默认${a.branch_drift.cloud_default}` : ''}`);
    }
  }
  if (offIntent.length) {
    L.push('需处置（不在预期分支）：');
    for (const a of offIntent) L.push(`  · ${a.name}  本地 ${a.local_branch} ≠ 预期 ${a.branch_intent}${a.registry_branch_claimed && a.registry_branch_claimed !== a.local_branch ? `（registry 还声明着 ${a.registry_branch_claimed}）` : ''}`);
  }
  if (unknowns.length) {
    L.push(`判不出来（unknown，须人看，不许当绿）：${unknowns.map((a) => `${a.name}[${a.notes.join(';')}]`).join(' · ')}`);
  }
  const nonTrunk = snapshot.meta.non_trunk_default;
  if (nonTrunk.length) {
    L.push('提示（云端默认分支不是 main/master —— 任何「HEAD 就是主线」的假设都会错）：');
    for (const t of nonTrunk) L.push(`  · ${t}`);
  }
  if (patched.length && !DRY) {
    L.push(`registry 回写 ${patched.length} 处，例：${patched.slice(0, 6).map((p) => `${p.name} ${p.before ? JSON.stringify(p.before) + ' -> ' : ''}${typeof p.after === 'string' ? p.after : JSON.stringify(p.after)}`).join(' | ')}`);
  }
  process.stdout.write(L.join('\n') + '\n');
}

process.exitCode = (unknowns.length || gapPartial) ? 2 : ((needsAction.length || offIntent.length || gapTotal > 0) ? 1 : 0);
