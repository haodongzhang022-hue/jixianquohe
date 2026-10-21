/**
 * arena-dispatch.js — ARCH_0921 出向派单器（写侧，v1）
 *
 * 用途：本地 DSH → 外部端的**出向**派单，补齐 0907 只有「拉」没有「派」的缺口。
 * 两条 CNB 通路 + 一条 Arena 通路 + 一条本地 FastChat 通路（D3=两者都要）：
 *   lane=cnb-issue : cnb issues comment —— 任务书写进 Issue 评论，触发 CNB NPC/流水线
 *   lane=cnb-branch: 推 dsh-task/<taskId> 分支 + .cnb.yml 触发构建，回 PR/制品
 *   lane=arena      : 写派题清单到 arena-faces/pending/，供人机协同浏览器投票（禁自动化绕 CAPTCHA）
 *   lane=fastchat   : 本地 FastChat 对打回归（B 侧）。arena-budget 会路由到 fastchat，
 *                     派单器必须有对应通路，否则是「路由说能走、派单不认」的链路断裂
 *                     （2026-09-28 实测发现并补齐）。结果由本地产出，不走云端回拉。
 *
 * 契约：每张派单都带 taskId；回拉按 taskId 锚定，无锚点=未交付（防串档）。
 * 状态机：dispatched(已下发) -> pulled(已回拉) -> verified(已验收)。
 * 纪律：派单是确定性动作，模型只提供 taskId/repo/prompt；额度与去向由规则判，不由模型判。
 *
 * 用法：
 *   node arena-dispatch.js --lane cnb-issue --repo <name> --title <t> --body-file <path>
 *   node arena-dispatch.js --lane cnb-branch --repo <name> --task <taskId> --branch <b> --base <b>
 *   node arena-dispatch.js --lane arena --task <taskId> --prompt-file <path>
 *   node arena-dispatch.js --lane fastchat --task <taskId> --prompt-file <path> [--url http://127.0.0.1:8000]
 *   node arena-dispatch.js --list      # 列出待回拉/已回拉
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = 'E:/CNBcool';
const REG = path.join(ROOT, 'registry', 'cnb-repos.json');
const STATE_DIR = path.join(ROOT, '.cloud-sync');
const PULLS = path.join(STATE_DIR, 'pulls');
const PENDING_PULL = path.join(STATE_DIR, 'pending-pull.json');
const ARENA_FACES = path.join(STATE_DIR, 'arena-faces');
const ARENA_PENDING = path.join(ARENA_FACES, 'pending');
const MIRROR = path.join(ROOT, 'mirror');

function loadReg() {
  try { return JSON.parse(fs.readFileSync(REG, 'utf8').replace(/^\uFEFF/, '')); } catch { return { repos: [] }; }
}
function loadPending() {
  try {
    const o = JSON.parse(fs.readFileSync(PENDING_PULL, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(o) ? o : (o.ids || []);
  } catch { return []; }
}
function savePending(list) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(PENDING_PULL, JSON.stringify({ ids: list }, null, 2));
}
function repoPathOf(reg, name) {
  const r = (reg.repos || []).find(x => x.name === name);
  return r ? (r.path || ('dongdongxiaozu/' + name)) : ('dongdongxiaozu/' + name);
}
function cnb(args) { return execFileSync('cnb', args, { encoding: 'utf8', timeout: 90000, shell: true }); }
function run(cmd, args, cwd) { return execFileSync(cmd, args, { encoding: 'utf8', cwd, timeout: 120000 }); }

function newTaskId(prefix) {
  const ts = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const rnd = Math.random().toString(36).slice(2, 7);
  return (prefix || 'task') + '-' + ts + '-' + rnd;
}

// ── 通路一：CNB Issue 派单 ────────────────────────────────────────────────
function dispatchCnbIssue({ repo, title, body, taskId, issueNo }) {
  const reg = loadReg();
  const repoPath = repoPathOf(reg, repo);
  const tid = taskId || newTaskId('cnb');
  const md = [body, '', '<!-- arena-0921 dispatch', '- taskId: `' + tid + '`', '- lane: cnb-issue', '- dispatched_at: `' + new Date().toISOString() + '`', '-->'].join('\n');
  let out;
  if (issueNo) {
    out = cnb(['issues', 'comment', '--repo', repoPath, '--number', String(issueNo), '--body', md]);
  } else {
    out = cnb(['issues', 'create-issue', '--repo', repoPath, '--title', title, '--body', md]);
  }
  const issueRef = (String(out).match(/#(\d+)/) || [])[0] || '';
  recordPull({ taskId: tid, lane: 'cnb-issue', repo, anchor: issueRef || repoPath, dispatched_at: new Date().toISOString(), status: 'dispatched' });
  return { ok: true, lane: 'cnb-issue', taskId: tid, repo: repoPath, issue: issueRef, raw: String(out).slice(0, 200) };
}

// ── 通路二：CNB 分支 + 流水线 ────────────────────────────────────────────
function dispatchCnbBranch({ repo, taskId, branch, base, dir }) {
  const reg = loadReg();
  const repoPath = repoPathOf(reg, repo);
  const work = dir || path.join(MIRROR, repo);
  if (!fs.existsSync(path.join(work, '.git'))) throw new Error('mirror 不存在: ' + work);
  const tid = taskId || newTaskId('cnb');
  const br = branch || ('dsh-task/' + tid);
  run('git', ['fetch', 'origin', '--prune'], work);
  const baseRef = base || 'origin/main';
  run('git', ['checkout', '-B', br, baseRef], work);
  const marker = path.join(work, '.arena-dispatch.json');
  fs.writeFileSync(marker, JSON.stringify({ taskId: tid, lane: 'cnb-branch', repo: repoPath, base: baseRef, branch: br, dispatched_at: new Date().toISOString() }, null, 2));
  run('git', ['add', '.arena-dispatch.json'], work);
  run('git', ['commit', '-m', '[arena-0921] dispatch ' + tid], work);
  run('git', ['push', '-u', 'origin', br], work);
  recordPull({ taskId: tid, lane: 'cnb-branch', repo, anchor: br, base: baseRef, dispatched_at: new Date().toISOString(), status: 'dispatched' });
  return { ok: true, lane: 'cnb-branch', taskId: tid, repo: repoPath, branch: br, base: baseRef };
}

// ── 通路三：Arena 派题（人机协同；禁自动化绕 CAPTCHA）────────────────────
function dispatchArena({ taskId, prompt, note }) {
  const tid = taskId || newTaskId('arena');
  fs.mkdirSync(ARENA_PENDING, { recursive: true });
  const rec = { taskId: tid, lane: 'arena', prompt, note: note || '', mode: 'battle', session_url: null, created_at: new Date().toISOString(), status: 'pending_human_vote', compliance: 'no-captcha-bypass; human votes' };
  fs.writeFileSync(path.join(ARENA_PENDING, tid + '.json'), JSON.stringify(rec, null, 2));
  recordPull({ taskId: tid, lane: 'arena', repo: 'arena.ai', anchor: ARENA_PENDING + '/' + tid + '.json', dispatched_at: rec.created_at, status: 'dispatched' });
  return { ok: true, lane: 'arena', taskId: tid, pending: path.join(ARENA_PENDING, tid + '.json') };
}

// ── 通路四：本地 FastChat 对打（B 侧，可重复回归）─────────────────────────
/**
 * FastChat 是**本地**通道，票面 lane 归一为 'local'（与 cloud 对立），
 * channel='fastchat' 区分具体来源。约定见 arena-aggregate.js：lane 只有 cloud/local 两值，
 * 槽位 A/B 不是 lane（2026-09-28 修复过该命名撞车 bug）。
 * 后端不可用时 fail-closed：直接 blocked，绝不假装派单成功。
 */
function dispatchFastchat({ taskId, prompt, note, baseUrl }) {
  const url = baseUrl || process.env.FASTCHAT_URL || 'http://127.0.0.1:8000';
  const tid = taskId || newTaskId('fastchat');
  let health = { reachable: false, models: [], detail: '' };
  // curl 必须带 -f：裸 -s 遇 HTTP 404 也退出 0 且 body 非空，会把 DSH 自身服务(:8000)误判成模型后端
  // （2026-09-28 实测踩坑）。且必须有非空模型清单，否则「没模型的端点」也能对打=假装就绪。
  try {
    const out = execFileSync('curl', ['-s', '-f', '-m', '5', url.replace(/\/$/, '') + '/v1/models'],
      { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const parsed = JSON.parse(String(out));
    const models = Array.isArray(parsed.data) ? parsed.data.map(m => m.id).filter(Boolean) : [];
    health = models.length
      ? { reachable: true, models, detail: 'models=' + models.length }
      : { reachable: false, models: [], detail: '端点可达但无模型清单，不能对打' };
  } catch (e) {
    health = { reachable: false, models: [], detail: String(e?.stderr || e?.message || e).slice(0, 200) };
  }
  if (!health.reachable) {
    return {
      ok: false, blocked: true, lane: 'fastchat', taskId: tid,
      error: 'FastChat 后端不可达（' + url + '/v1/models），本地对打通道不可用。',
      remediation: '先起后端：node E:/CNBcool/scripts/arena-fastchat.js --probe 看缺什么；--setup 拉源码；--serve 起服务。或设 FASTCHAT_URL 指向已有 OpenAI 兼容端点。',
      health,
    };
  }
  fs.mkdirSync(ARENA_PENDING, { recursive: true });
  const rec = {
    taskId: tid, lane: 'local', channel: 'fastchat', prompt, note: note || '',
    base_url: url, created_at: new Date().toISOString(), status: 'pending_local_battle',
    compliance: 'local-only; repeatable; no-captcha',
  };
  fs.writeFileSync(path.join(ARENA_PENDING, tid + '.json'), JSON.stringify(rec, null, 2));
  recordPull({ taskId: tid, lane: 'local', channel: 'fastchat', repo: 'fastchat-local', anchor: ARENA_PENDING + '/' + tid + '.json', dispatched_at: rec.created_at, status: 'dispatched' });
  return { ok: true, lane: 'fastchat', taskId: tid, pending: path.join(ARENA_PENDING, tid + '.json'), base_url: url };
}

// ── 回拉登记（pending-pull）─────────────────────────────────────────────
function recordPull(entry) {
  const list = loadPending();
  if (!list.find(x => x.taskId === entry.taskId)) list.push(entry);
  else Object.assign(list.find(x => x.taskId === entry.taskId), entry);
  savePending(list);
}

function markPulled(taskId, extra) {
  const list = loadPending();
  const e = list.find(x => x.taskId === taskId);
  if (!e) return { ok: false, error: '未找到 taskId ' + taskId };
  Object.assign(e, { status: 'pulled', pulled_at: new Date().toISOString() }, extra || {});
  savePending(list);
  return { ok: true, taskId, entry: e };
}

// ── CLI ──────────────────────────────────────────────────────────────────
function parseArgs() {
  const a = process.argv.slice(2); const o = {};
  for (let i = 0; i < a.length; i++) {
    const t = a[i];
    if (t === '--list') { o.list = true; continue; }
    if (t.startsWith('--')) { const k = t.slice(2); const v = (a[i+1] && !a[i+1].startsWith('--')) ? a[++i] : true; o[k] = v; }
  }
  return o;
}

function main() {
  const o = parseArgs();
  if (o.list) { console.log(JSON.stringify(loadPending(), null, 2)); return; }
  if (o.lane === 'cnb-issue') {
    let body = o.body || '';
    if (o['body-file']) body = fs.readFileSync(o['body-file'], 'utf8');
    console.log(JSON.stringify(dispatchCnbIssue({ repo: o.repo, title: o.title || ('arena-0921 派单'), body, taskId: o.task, issueNo: o.issue }), null, 2));
  } else if (o.lane === 'cnb-branch') {
    console.log(JSON.stringify(dispatchCnbBranch({ repo: o.repo, taskId: o.task, branch: o.branch, base: o.base, dir: o.dir }), null, 2));
  } else if (o.lane === 'fastchat') {
    let prompt = o.prompt || '';
    if (o['prompt-file']) prompt = fs.readFileSync(o['prompt-file'], 'utf8');
    const r = dispatchFastchat({ taskId: o.task, prompt, note: o.note, baseUrl: o.url });
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) process.exitCode = 2;
  } else if (o.lane === 'arena') {
    let prompt = o.prompt || '';
    if (o['prompt-file']) prompt = fs.readFileSync(o['prompt-file'], 'utf8');
    console.log(JSON.stringify(dispatchArena({ taskId: o.task, prompt, note: o.note }), null, 2));
  } else {
    console.log('用法见文件头注释；--list 列出全部派单');
  }
}

if (require.main === module) {
  try { main(); } catch (e) { console.error('arena-dispatch FAIL:', e.message); process.exit(1); }
}
