/**
 * arena-orchestrate.js — ARCH_0921 编排器（v1）
 *
 * 定位：把 arena-* 脚本串成**一条可恢复的流水线**，并持有编排级状态。
 * 编排器**不做任何判定**：路由看 arena-budget、计分看 arena-aggregate、
 * 门禁看 arena-gate、反馈看 arena-feedback。它只负责：顺序、超时、产物落盘、
 * fail-closed 收敛、幂等跳过。判定权始终在规则脚本手里，模型不参与。
 *
 * 红线（编排器自身也不许越）：
 *   1) 不指定模型 —— 编排器不生成 A/B 身份，只搬运人工投票后回灌的票面。
 *   2) 不绕 CAPTCHA —— 编排器不发投票请求，只在 blocked 时停下。
 *   3) 敏感数据不外送 —— 编排器不发任何网络请求。
 *   4) 外部给分只作输入 —— 云端票面进来后一律本地重算 BT 与交叉判定。
 *
 * 用法：
 *   node arena-orchestrate.js doctor            环境体检（只读）
 *   node arena-orchestrate.js status            全景快照（只读）
 *   node arena-orchestrate.js plan              下一步建议（只读，不执行）
 *   node arena-orchestrate.js process [--force] 回拉→重算→交叉→反馈→门禁
 *   node arena-orchestrate.js gate [--face f]   只跑门禁（不触碰上游）
 *
 * 退出码：0=通过 1=有非阻断问题 2=fail-closed（硬阻断/票面不足）3=用法错
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const spawnSync = require('node:child_process').spawnSync;

const SELF_DIR = __dirname;
const STATE_DIR = 'E:/CNBcool/.cloud-sync';
const FACES = path.join(STATE_DIR, 'arena-faces');
const BATCH_DIR = path.join(STATE_DIR, 'arena-batches');
const PENDING_PULL = path.join(STATE_DIR, 'pending-pull.json');
const OUT_DIR = 'E:/1shuju/dsh-home/ops/arena-external-0921';
const ORCH_STATE = path.join(OUT_DIR, 'orchestrate-state.json');
const SMOKE = path.join(SELF_DIR, 'arena-smoke.cjs');

const REQUIRED_SCRIPTS = ['arena-batch.js', 'arena-pull.js', 'arena-aggregate.js', 'arena-gate.js', 'arena-feedback.js', 'arena-budget.js', 'arena-dispatch.js', 'arena-face.js', 'arena-fastchat.js', 'arena-smoke.cjs'];

const EXIT = { OK: 0, FINDINGS: 1, BLOCKED: 2, USAGE: 3 };

function readJson(f, dflt) {
  try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return dflt; }
}
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n', 'utf8');
}
function nowIso() { return new Date().toISOString(); }

/* ── 子进程：统一出口，超时按 124 记 ───────────────────────────── */
function runNode(script, args, timeoutMs) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join(SELF_DIR, script)].concat(args || []), {
    encoding: 'utf8', timeout: timeoutMs || 120000, windowsHide: true, maxBuffer: 32 * 1024 * 1024
  });
  const timedOut = !!(res.error && res.error.code === 'ETIMEDOUT');
  const exit = res.status === null ? (timedOut ? 124 : 1) : res.status;
  return { script, args: args || [], exit: exit, ms: Date.now() - started, stdout: res.stdout || '', stderr: res.stderr || '', timed_out: timedOut };
}
function runNodeJson(script, args, timeoutMs) {
  const r = runNode(script, args, timeoutMs);
  r.json = null; r.parse_error = null;
  try { r.json = JSON.parse(r.stdout); } catch (e) { r.parse_error = String(e && e.message || e); }
  return r;
}

/* ── 状态读取 ─────────────────────────────────────────────────── */
function pendingTasks() {
  const raw = readJson(PENDING_PULL, null);
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : (raw.ids || []);
  return Array.isArray(arr) ? arr : [];
}
function faceRecords() {
  if (!fs.existsSync(FACES)) return [];
  const out = [];
  const names = fs.readdirSync(FACES).filter(function (n) { return n.endsWith('.json'); }).sort();
  for (const n of names) {
    const p = path.join(FACES, n);
    let st = null;
    try { st = fs.statSync(p); } catch (e) { continue; }
    out.push({ name: n, file: p, task_id: n.replace(/\.json$/, ''), data: readJson(p, {}), mtime_ms: st.mtimeMs, size: st.size });
  }
  return out;
}
function batchRecords() {
  if (!fs.existsSync(BATCH_DIR)) return [];
  const names = fs.readdirSync(BATCH_DIR).filter(function (n) { return n.endsWith('.json'); }).sort();
  return names.map(function (n) { return readJson(path.join(BATCH_DIR, n), { batch_id: n.replace(/\.json$/, ''), questions: [] }); });
}
function artifacts() {
  if (!fs.existsSync(OUT_DIR)) return [];
  return fs.readdirSync(OUT_DIR).filter(function (n) { return /\.(json|md)$/.test(n); }).sort().map(function (n) {
    const st = fs.statSync(path.join(OUT_DIR, n));
    return { name: n, bytes: st.size, mtime: new Date(st.mtimeMs).toISOString() };
  });
}

/* ── 票面成熟度（与 arena-gate.js 的 G-A1/G-A2 同一判据） ─────────── */
function faceComplete(f) {
  return !!(f && Array.isArray(f.models) && f.models.length === 2 && f.winner && f.winner !== '' && f.revealed !== false);
}
function faceCommitted(f) { return faceComplete(f) && !!f.voter; }
function winnerModel(f) {
  if (!f || !Array.isArray(f.models) || f.winner === 'tie') return null;
  const slot = String(f.winner || '').toUpperCase();
  for (const m of f.models) { if (String(m.slot || '').toUpperCase() === slot) return m.model || null; }
  return null;
}
function fingerprint(recs) {
  const parts = recs.map(function (r) { return r.name + ':' + Math.round(r.mtime_ms) + ':' + r.size; });
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

/* ── 编排状态 ─────────────────────────────────────────────────── */
function loadOrchState() { return readJson(ORCH_STATE, { version: 1, runs: [] }); }
function appendRun(rec) {
  const s = loadOrchState();
  s.version = 1; s.runs = (s.runs || []).concat([rec]).slice(-20);
  writeJson(ORCH_STATE, s);
  return s;
}

/* ── doctor：环境体检（只读） ───────────────────────────────────── */
function cmdDoctor() {
  const checks = [];
  function add(name, ok, level, detail) { checks.push({ name, ok: !!ok, level: level || 'required', detail: detail || '' }); }
  const major = parseInt(String(process.versions.node).split('.')[0], 10);
  add('node_major', major >= 18, 'required', 'node v' + process.versions.node);
  const missing = REQUIRED_SCRIPTS.filter(function (n) { return !fs.existsSync(path.join(SELF_DIR, n)); });
  add('scripts_present', missing.length === 0, 'required', missing.length ? ('缺 ' + missing.join(',')) : (REQUIRED_SCRIPTS.length + ' 个脚本齐备'));
  for (const p of [STATE_DIR, FACES, BATCH_DIR, OUT_DIR]) {
    add('dir:' + path.basename(p), fs.existsSync(p), 'required', p);
  }
  let writable = false;
  try {
    const probe = path.join(OUT_DIR, '.orchestrate-probe');
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(probe, 'x', 'utf8');
    fs.unlinkSync(probe);
    writable = true;
  } catch (e) { }
  add('out_dir_writable', writable, 'required', OUT_DIR);
  const pend = pendingTasks();
  add('pending_readable', true, 'required', pend.length + ' 条在途任务');
  const recs = faceRecords();
  add('faces_readable', true, 'required', recs.length + ' 张票面在盘');
  const fc = runNode('arena-fastchat.js', ['--probe'], 20000);
  add('fastchat_backend', fc.exit === 0, 'optional', fc.exit === 0 ? 'B 侧本地后端可达' : ('不可达 exit=' + fc.exit + ' → 降级链走 local blocked'));
  const budget = readJson(path.join(OUT_DIR, 'budget.json'), null);
  if (budget && budget.degrade_suggestion) add('quota', true, 'info', budget.degrade_suggestion);
  const broken = checks.filter(function (c) { return c.level === 'required' && !c.ok; });
  const degraded = checks.filter(function (c) { return c.level === 'optional' && !c.ok; });
  const verdict = broken.length ? 'broken' : (degraded.length ? 'degraded' : 'ok');
  console.log(JSON.stringify({ ok: broken.length === 0, action: 'doctor', verdict, checks, degraded_count: degraded.length }, null, 2));
  return broken.length ? EXIT.FINDINGS : EXIT.OK;
}

/* ── status：全景快照（只读） ──────────────────────────────────── */
function cmdStatus() {
  const pend = pendingTasks();
  const byStatus = {}; const byLane = {};
  for (const e of pend) { byStatus[e.status || '?'] = (byStatus[e.status || '?'] || 0) + 1; byLane[e.lane || '?'] = (byLane[e.lane || '?'] || 0) + 1; }
  const recs = faceRecords();
  const committed = recs.filter(function (r) { return faceCommitted(r.data); });
  const batches = batchRecords().map(function (b) {
    const qs = b.questions || [];
    const ids = new Set(committed.map(function (r) { return r.task_id; }));
    const done = qs.filter(function (q) { return ids.has(q.task_id); }).length;
    return { batch_id: b.batch_id, questions: qs.length, voted: done, state: done === 0 ? 'awaiting_human_vote' : (done < qs.length ? 'partial_vote' : 'ready_to_process') };
  });
  console.log(JSON.stringify({
    ok: true, action: 'status',
    tasks: { total: pend.length, by_status: byStatus, by_lane: byLane },
    faces_on_disk: recs.length, faces_committed: committed.length,
    batches: batches, artifacts: artifacts(),
    red_lines: ['不可指定模型', '不可绕 CAPTCHA', '敏感数据禁外送', '外部给分只作输入', '额度耗尽按降级链走，可返回 blocked(exit 2)']
  }, null, 2));
  return EXIT.OK;
}

/* ── plan：下一步建议（只读，不执行） ──────────────────────────── */
function cmdPlan() {
  const recs = faceRecords();
  const committed = recs.filter(function (r) { return faceCommitted(r.data); });
  const ids = new Set(committed.map(function (r) { return r.task_id; }));
  const pend = pendingTasks().filter(function (e) { return e.lane === 'arena' && e.status === 'dispatched'; });
  const batches = batchRecords().map(function (b) {
    const qs = b.questions || [];
    const done = qs.filter(function (q) { return ids.has(q.task_id); }).length;
    return { batch_id: b.batch_id, questions: qs.length, voted: done,
      state: done === 0 ? 'awaiting_human_vote' : (done < qs.length ? 'partial_vote' : 'ready_to_process') };
  });
  const ready = batches.filter(function (b) { return b.state === 'ready_to_process'; });
  const next = committed.length === 0
    ? { action: 'human_vote', detail: '还没有任何人工投票回灌的票面。真人到 arena.ai 投票后，用 arena_face_submit 逐张回灌。编排器不代投。' }
    : (ready.length === 0 && committed.length < pend.length
      ? { action: 'collect_votes', detail: '已回灌 ' + committed.length + '/' + pend.length + ' 张，继续收票。' }
      : { action: 'process', detail: '运行 node arena-orchestrate.js process' });
/* ── 门禁：只采集输入，判定仍归 arena-gate.js ──────────────────── */
function crossVerdictMap() {
  const cv = readJson(path.join(OUT_DIR, 'cross-verdict.json'), null);
  const map = {};
  if (cv && Array.isArray(cv.verdicts)) { for (const v of cv.verdicts) { if (v && v.model) map[v.model] = v.verdict; } }
  return map;
}
function buildGateInput(rec, vmap) {
  const f = rec.data || {};
  const taskId = f.taskId || f.task_id || rec.task_id;
  const anchor = f.artifact_ref || f.anchor || '';
  const anchorHit = (f.anchor_hit !== undefined) ? !!f.anchor_hit : (anchor ? fs.existsSync(anchor) : false);
  const wm = winnerModel(f);
  const input = {
    taskId: taskId,
    anchor_hit: anchorHit,
    increments_attributable: f.increments_attributable,
    cross_verdict: wm ? (vmap[wm] || null) : null,
    prompt: f.prompt,
    face: f
  };
  if (f.repeat_runs) input.repeat_runs = f.repeat_runs;
  if (f.repeat_results) input.repeat_results = f.repeat_results;
  return input;
}
function gateTag(taskId) { return String(taskId || 'unknown').replace(/[^A-Za-z0-9._-]/g, '_'); }
function runGate(input) {
  const tmp = path.join(OUT_DIR, '.tmp', 'gate-input-' + gateTag(input.taskId) + '.json');
  writeJson(tmp, input);
  return runNodeJson('arena-gate.js', ['--input', tmp], 300000);
}
function gateAll(filter) {
  const vmap = crossVerdictMap();
  const recs = faceRecords().filter(function (r) { return faceCommitted(r.data); });
  const targets = filter ? recs.filter(filter) : recs;
  const reports = targets.map(function (r) {
    const input = buildGateInput(r, vmap);
    const res = runGate(input);
    return { task_id: r.task_id, face_file: r.name, gate_input: '.tmp/gate-input-' + gateTag(input.taskId) + '.json', exit: res.exit, gates: res.json, parse_error: res.parse_error };
  });
  const hard = []; const soft = [];
  for (const rep of reports) {
    const g = rep.gates;
    if (!g || !Array.isArray(g.results)) { hard.push({ task_id: rep.task_id, id: 'G-PARSE', name: '门禁输出可解析', detail: rep.parse_error || '门禁无 JSON 输出' }); continue; }
    for (const x of g.results) {
      if (x.ok) continue;
      const row = { task_id: rep.task_id, id: x.id, name: x.name, detail: x.detail };
      if (x.hard) hard.push(row); else soft.push(row);
    }
  }
  return { faces: targets.length, reports: reports, hard_fails: hard, soft_failed: soft };
}
function compactReports(reports) {
  return reports.map(function (rep) {
    const g = rep.gates || {};
    return {
      task_id: rep.task_id, face_file: rep.face_file, gate_input: rep.gate_input, exit: rep.exit,
      passed: g.passed, total: g.total, soft_failed: g.soft_failed,
      results: (g.results || []).map(function (x) { return { id: x.id, ok: x.ok, hard: !!x.hard, detail: x.detail }; })
    };
  });
}

function cmdGate(o) {
  const filter = o.face ? function (r) { return r.name === o.face || r.task_id === o.face; } : null;
  const g = gateAll(filter);
  if (g.faces === 0) {
    console.log(JSON.stringify({ ok: false, action: 'gate', fail_closed: true, blocked_on: 'human_vote', error: '没有可门禁的票面（需 models=2 + winner + revealed + voter）' }, null, 2));
    return EXIT.BLOCKED;
  }
  const exit = g.hard_fails.length ? EXIT.BLOCKED : (g.soft_failed.length ? EXIT.FINDINGS : EXIT.OK);
  console.log(JSON.stringify({
    ok: g.hard_fails.length === 0, action: 'gate', faces: g.faces, exit_code: exit,
    hard_fails: g.hard_fails, soft_failed: g.soft_failed, reports: compactReports(g.reports)
  }, null, 2));
  return exit;
}

  console.log(JSON.stringify({
    ok: true, action: 'plan', faces_committed: committed.length, pending_arena: pend.length,
    batches: batches, next: next, blocked_on: committed.length === 0 ? 'human_vote' : null
  }, null, 2));
  return committed.length === 0 ? EXIT.BLOCKED : EXIT.OK;
}


/* ── process：回拉→重算→交叉→反馈→回归→门禁 ───────────────────── */
function cmdProcess(o) {
  const started = nowIso();
  const fp0 = fingerprint(faceRecords());
  const state = loadOrchState();
  const last = (state.runs || []).slice(-1)[0];
  if (!o.force && last && last.exit_code === EXIT.OK && last.fingerprint === fp0) {
    console.log(JSON.stringify({ ok: true, action: 'process', skipped: 'no_change', reason: '票面指纹未变且上次已通过（--force 强制重跑）', fingerprint: fp0, at: last.at }, null, 2));
    return EXIT.OK;
  }
  const steps = [];
  function step(name, r) { const rec = { name: name, exit: r.exit, ms: r.ms }; if (r.timed_out) rec.timed_out = true; steps.push(rec); return r; }
  if (!o['no-pull']) step('pull', runNodeJson('arena-pull.js', ['--sweep'], 180000));
  step('rank', runNodeJson('arena-aggregate.js', ['rank'], 120000));
  step('cross', runNodeJson('arena-aggregate.js', ['cross'], 120000));
  step('budget', runNodeJson('arena-aggregate.js', ['budget'], 120000));
  step('feedback', runNode('arena-feedback.js', [], 120000));
  const sm = step('regression_smoke', runNode('arena-smoke.cjs', [], 300000));
  const g = gateAll(null);
  let stateName; let exitCode; let blockedOn = null; let failClosed = false;
  if (g.faces === 0) { stateName = 'blocked'; blockedOn = 'human_vote'; failClosed = true; exitCode = EXIT.BLOCKED; }
  else if (g.hard_fails.length) { stateName = 'fail_closed'; failClosed = true; exitCode = EXIT.BLOCKED; }
  else if (sm.exit !== 0 || g.soft_failed.length || steps.some(function (s) { return s.exit !== 0; })) { stateName = 'done_with_findings'; exitCode = EXIT.FINDINGS; }
  else { stateName = 'done'; exitCode = EXIT.OK; }
  const rec = {
    at: started, finished_at: nowIso(), fingerprint: fingerprint(faceRecords()),
    faces: g.faces, steps: steps,
    regression: { command: 'node arena-smoke.cjs', exit: sm.exit },
    hard_fails: g.hard_fails, soft_failed: g.soft_failed,
    state: stateName, exit_code: exitCode
  };
  appendRun(rec);
  console.log(JSON.stringify({
    ok: exitCode === EXIT.OK, action: 'process', state: stateName, exit_code: exitCode,
    fail_closed: failClosed, blocked_on: blockedOn,
    steps: steps, regression: rec.regression,
    hard_fails: g.hard_fails, soft_failed: g.soft_failed, reports: compactReports(g.reports),
    state_file: ORCH_STATE
  }, null, 2));
  return exitCode;
}

/* ── CLI ────────────────────────────────────────────────────────── */
function parseArgs() {
  const a = process.argv.slice(2);
  const o = { _: [] };
  for (let i = 0; i < a.length; i++) {
    const t = a[i];
    if (t.slice(0, 2) === '--') { const k = t.slice(2); const nx = a[i + 1]; o[k] = (nx !== undefined && nx.slice(0, 2) !== '--') ? a[++i] : true; }
    else o._.push(t);
  }
  return o;
}
function usage() { console.log('用法: node arena-orchestrate.js doctor | status | plan | process [--force] [--no-pull] | gate [--face <name>]'); }
function main() {
  const o = parseArgs();
  const cmd = o._[0] || '';
  if (cmd === 'doctor') return cmdDoctor();
  if (cmd === 'status') return cmdStatus();
  if (cmd === 'plan') return cmdPlan();
  if (cmd === 'process') return cmdProcess(o);
  if (cmd === 'gate') return cmdGate(o);
  usage();
  return EXIT.USAGE;
}
if (require.main === module) {
  try { process.exitCode = main(); } catch (e) { console.error('arena-orchestrate FAIL:', (e && e.message) || e); process.exitCode = 1; }
}
module.exports = { cmdDoctor, cmdStatus, cmdPlan, cmdProcess, cmdGate, gateAll, faceRecords, faceCommitted, fingerprint, parseArgs, EXIT };
