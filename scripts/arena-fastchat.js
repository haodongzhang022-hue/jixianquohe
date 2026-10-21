/**
 * arena-fastchat.js — ARCH_0921 B 侧：本地 FastChat 对打通道的部署/探测/起停（v1）
 *
 * 定位：A 侧（arena.ai）解决「前沿模型盲测」，但 reCAPTCHA 强制人机协同、不可自动化，
 *       所以必须有 B 侧本地通道兜底，且 B 侧是**可重复回归**的那一半（同一批题反复对打）。
 * 降级链（arena-budget.js 产出）：arena -> fastchat -> cnb -> local。
 * 本脚本负责让 fastchat 这一环真的能用，而不是只在路由表里占个名字。
 *
 * 硬纪律：
 *   - 后端不可达 = blocked（退出码 2），绝不假装就绪。路由会把 blocked 当 fail-closed。
 *   - 探测只读，不擅自装东西：--setup 才克隆，--serve 才起服务。
 *   - 不指定模型：FastChat 由本地后端决定可用模型，题面只给题目。
 *
 * 用法：
 *   node arena-fastchat.js --probe                 # 只探测：缺什么报什么（退出码 0/2）
 *   node arena-fastchat.js --setup [--dir <path>]  # 浅克隆 lm-sys/FastChat
 *   node arena-fastchat.js --serve [--port 8000]   # 起 fastchat serve（后台，日志落文件）
 *   node arena-fastchat.js --stop
 *   node arena-fastchat.js --status                # 服务是否在跑 + 模型清单
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawn } = require('node:child_process');

const EVIDENCE = 'E:/1shuju/dsh-home/ops/arena-external-0921';
const LOG = path.join(EVIDENCE, 'fastchat.log');
const PIDFILE = path.join(EVIDENCE, 'fastchat.pid');
const DEFAULT_DIR = 'E:/1shuju/fastchat';
const REPO = 'https://github.com/lm-sys/FastChat.git';
const CANDIDATE_PORTS = [8000, 8001, 8080, 11434, 1234];

const say = (...a) => console.log(a.join(' '));
const j = (o) => console.log(JSON.stringify(o, null, 2));
const which = (cmd) => {
  try { return execFileSync('where', [cmd], { encoding: 'utf8', timeout: 8000, windowsHide: true }).split(/\r?\n/)[0].trim(); }
  catch { return null; }
};
const run = (cmd, args, cwd, timeout = 600000) =>
  execFileSync(cmd, args, { encoding: 'utf8', cwd, timeout, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });

/**
 * curl 的坑（2026-09-28 实测，两处误判都栽在这）：
 *   1) 裸 `curl -s` 遇到 HTTP 404 也退出 0 且 body 非空 → 把 DSH 自身服务
 *      （:8000 的 /v1/models 返 404）误判成模型后端。必须 `-f`（>=400 即失败）并校验响应体。
 *   2) `OPENAI_BASE_URL=https://api.deepseek.com/v1` 会 200，但那是**云端**且是 DSH 自己用的。
 *      拿它当 B 侧 = 把本地通道退化成又一个云端通道，违背 B 侧定位 → 必须要求回环地址。
 */
function isLoopback(u) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(String(u).trim());
}
function httpGet(url, ms) {
  const limit = ms || 5000;
  try {
    const out = execFileSync('curl', ['-s', '-f', '-m', String(Math.ceil(limit / 1000)), url],
      { encoding: 'utf8', timeout: limit + 3000, windowsHide: true });
    return { ok: true, body: String(out) };
  } catch (e) {
    return { ok: false, body: String(e?.stderr || e?.message || e).slice(0, 200) };
  }
}
/** 取 /v1/models 的模型 id 数组；非 JSON / 无 data / 空数组 一律判不可用（对打至少要 1 个模型） */
function modelsOf(body) {
  try {
    const d = JSON.parse(body);
    if (!Array.isArray(d.data) || d.data.length === 0) return null;
    return d.data.map(m => m.id).filter(Boolean);
  } catch (e) { return null; }
}

/** 扫候选端口，找任何暴露 /v1/models 的**本地** OpenAI 兼容端点 */
function findBackend() {
  const envUrl = process.env.FASTCHAT_URL || '';
  const urls = envUrl ? [envUrl] : CANDIDATE_PORTS.map(p => 'http://127.0.0.1:' + p);
  const rejected = [];
  for (const u of urls) {
    if (!isLoopback(u)) { rejected.push({ url: u, why: '非回环地址（B 侧只接受本地后端）' }); continue; }
    const r = httpGet(u.replace(/\/$/, '') + '/v1/models', 4000);
    if (!r.ok) { rejected.push({ url: u, why: '不可达或非 200' }); continue; }
    const models = modelsOf(r.body);
    if (!models) { rejected.push({ url: u, why: '无模型清单（/v1/models 无 data 或为空）' }); continue; }
    return { found: true, url: u.replace(/\/$/, ''), models, from_env: !!envUrl };
  }
  return { found: false, tried: urls, rejected, detail: '没有本地端口暴露可用 /v1/models' };
}

function probe(dir) {
  const target = dir || DEFAULT_DIR;
  const b = {
    fastchat_dir: target,
    dir_exists: fs.existsSync(target),
    python: which('python') || which('python3') || which('py'),
    git: which('git'),
    backend: findBackend(),
    cpu_only: true,
  };
  b.python_version = b.python ? (() => { try { return run(b.python.includes('py.exe') ? b.python : b.python, ['--version'], undefined, 15000).trim(); } catch (e) { return String(e?.stdout || e?.message || e).trim(); } })() : null;
  const blockers = [];
  if (!b.dir_exists) blockers.push('FastChat 源码未克隆 → 跑 --setup');
  if (!b.python) blockers.push('未找到 Python → 装 Python 3.10+ 并确保在 PATH');
  if (!b.backend.found) blockers.push('没有可达的模型后端（/v1/models） → 起 Ollama(11434)/vLLM/FastChat，或设 FASTCHAT_URL');
  b.blockers = blockers;
  b.ready = blockers.length === 0;
  return b;
}

function setup(dir) {
  const target = dir || DEFAULT_DIR;
  if (fs.existsSync(path.join(target, 'fastchat'))) {
    return { ok: true, already: true, dir: target, note: '已存在，跳过克隆' };
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  run('git', ['clone', '--depth', '1', REPO, target]);
  return { ok: true, already: false, dir: target, repo: REPO, depth: 1 };
}

function isRunning() {
  if (!fs.existsSync(PIDFILE)) return { running: false, reason: 'no pidfile' };
  const pid = Number(fs.readFileSync(PIDFILE, 'utf8').trim());
  if (!pid) return { running: false, reason: 'bad pidfile' };
  try { process.kill(pid, 0); return { running: true, pid }; }
  catch { return { running: false, reason: 'stale pid ' + pid }; }
}

function serve(dir, port) {
  const target = dir || DEFAULT_DIR;
  const p = Number(port || 8000);
  const st = isRunning();
  if (st.running) return { ok: true, already: true, pid: st.pid, note: '已在跑，未重复起' };
  const b = probe(target);
  if (!b.dir_exists) return { ok: false, blocked: true, error: 'FastChat 未克隆，先跑 --setup', blockers: b.blockers };
  if (!b.python) return { ok: false, blocked: true, error: '无 Python，无法起 fastchat serve', blockers: b.blockers };
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const out = fs.openSync(LOG, 'a');
  // windowsHide + 脱离控制台窗口：长驻进程不弹窗（模式纪律）
  const child = spawn(b.python, ['-m', 'fastchat.serve', '--port', String(p)], {
    cwd: target, detached: true, windowsHide: true, stdio: ['ignore', out, out],
  });
  child.unref();
  fs.writeFileSync(PIDFILE, String(child.pid));
  return { ok: true, pid: child.pid, port: p, dir: target, log: LOG, note: '已后台起；用 --status 确认就绪', backend_present: b.backend.found };
}

function stop() {
  const st = isRunning();
  if (!st.running) { try { fs.unlinkSync(PIDFILE); } catch {} return { ok: true, already: false, note: '未在跑' }; }
  try { process.kill(st.pid); } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  try { fs.unlinkSync(PIDFILE); } catch {}
  return { ok: true, stopped: st.pid };
}

function status(dir, port) {
  const b = probe(dir);
  const p = Number(port || 8000);
  const local = httpGet('http://127.0.0.1:' + p + '/v1/models', 4000);
  const models = local.ok ? (modelsOf(local.body) || []) : [];
  return {
    process: isRunning(), port: p, serving: models.length > 0,
    models, log: fs.existsSync(LOG) ? LOG : null,
    env: { fastchat: b.backend }, probe: { ready: b.ready, blockers: b.blockers },
    note: b.ready ? 'B 侧就绪' : 'B 侧未就绪 → 缺：' + b.blockers.join('；'),
  };
}

function main() {
  const a = process.argv.slice(2); const o = {};
  for (let i = 0; i < a.length; i++) {
    const t = a[i];
    if (t.startsWith('--')) { const k = t.slice(2); const v = (a[i+1] && !a[i+1].startsWith('--')) ? a[++i] : true; o[k] = v; }
  }
  if (o.probe || (!Object.keys(o).length)) { const b = probe(o.dir); j(b); process.exitCode = b.ready ? 0 : 2; return; }
  if (o.setup) { j(setup(o.dir)); return; }
  if (o.serve) { const r = serve(o.dir, o.port); j(r); process.exitCode = r.ok ? 0 : 2; return; }
  if (o.stop) { j(stop()); return; }
  if (o.status) { const s = status(o.dir, o.port); j(s); process.exitCode = s.serving ? 0 : 2; return; }
  say('用法: --probe | --setup | --serve [--port] | --stop | --status');
  process.exitCode = 1;
}

if (require.main === module) main();
module.exports = { probe, setup, serve, stop, status, findBackend };
