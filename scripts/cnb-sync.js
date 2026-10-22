// cnb-sync.js · 本地↔云端 28 仓库全量同步守护（v2 全仓库版）
// 用法: node scripts/cnb-sync.js --once | node scripts/cnb-sync.js --interval 180
// 能力: ① git fetch/prune 所有 mirror 仓库 ② 拉每个仓库 open issue/PR 状态
//       ③ 变更写入 .cloud-sync/inbox.md ④ 回填 registry/cnb-repos.json 状态机
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const NODE = process.execPath;
// 仓库根：优先环境变量 CNB_ROOT，否则按脚本自身位置推导（scripts/ 的上一级）。
// 2026-10-21：去掉硬编码绝对路径（本仓可整体搬到别处，改用 CNB_ROOT 覆盖）。
const ROOT = process.env.CNB_ROOT
  ? path.resolve(process.env.CNB_ROOT)
  : path.resolve(__dirname, '..');
const REG = path.join(ROOT, 'registry', 'cnb-repos.json');
const MIRROR = path.join(ROOT, 'mirror');
const STATE_DIR = path.join(ROOT, '.cloud-sync');
const INBOX = path.join(STATE_DIR, 'inbox.md');
const ISSUE_STATE = path.join(STATE_DIR, 'issue-state.json');

// 仓路径正本：registry.path → 本地 git remote URL（事实源）→ 都没有就**判不出来**。
// 2026-10-21：旧写法在 path 缺失时猜 'dongdongxiaozu/<目录名>'，但组织下还有
// yutoujing 等**子命名空间**仓库 —— 猜出来的路径必然 404，404 又被回传器改道成
// 开 issue，于是每轮重试再开一个（且 issue 挂到错仓上）。
// 现在：判不出来就跳过并留痕，不猜、不开 issue。
function resolveRepoPath(r) {
  if (r && r.path) return r.path;
  try {
    const url = execFileSync('git', ['-C', path.join(MIRROR, r.name), 'remote', 'get-url', 'origin'],
      { encoding: 'utf8', timeout: 15000, windowsHide: true }).trim();
    // 路径可多段：组织/命名空间/仓库（如 dongdongxiaozu/yutoujing/xxx）
    const m = url.match(/cnb\.cool[\/:]([^/]+(?:\/[^/]+)+?)(?:\.git)?\s*$/i);
    if (m) return m[1];
  } catch (e) { /* 无 remote / 不可达 → 判不出来 */ }
  return null;
}
// 本轮 cnb-sync 自己算出来的字段：**只有**这些字段允许覆盖磁盘最新值。
// 其余字段（align-audit 回写的 ahead/behind/align_state 等）一律保留磁盘最新值。
const ROUND_VALUES = new Map();

// cnb CLI 调用：**不经 shell**。
// 旧写法 shell:true + 拼串 → 参数里的元字符（& | ; 等）会被 shell 当命令执行，
// 属命令注入面（仓路径来自注册表，不该有执行权）。现在定位 CLI 的真实 JS 入口，
// 用 node 直接跑，参数原样进 argv。
let CNB_JS_CACHE = null;
function cnbScriptPath() {
  if (CNB_JS_CACHE !== null) return CNB_JS_CACHE;
  const cands = [];
  if (process.env.CNB_CLI_JS) cands.push(process.env.CNB_CLI_JS);
  const base = path.dirname(process.execPath);   // node 所在目录（…\nodejs）
  cands.push(path.join(base, 'node_modules', '@cnbcool', 'cnb-cli', 'bin', 'cnb.js'));
  for (const c of cands) {
    try { if (c && fs.existsSync(c)) { CNB_JS_CACHE = c; return CNB_JS_CACHE; } } catch (e) { /* 继续找 */ }
  }
  CNB_JS_CACHE = false;
  return CNB_JS_CACHE;
}
function cnb(args) {
  const js = cnbScriptPath();
  if (js) {
    return execFileSync(process.execPath, [js, ...args], {
      encoding: 'utf8', timeout: 90000, windowsHide: true, shell: false,
    });
  }
  // 兜底：机器上若是真二进制（非 .cmd 包装）仍可直接跑，但**不得**开 shell。
  return execFileSync('cnb', args, {
    encoding: 'utf8', timeout: 90000, windowsHide: true, shell: false,
  });
}
function run(cmd, args, cwd) {
  return execFileSync(cmd, args, { encoding: 'utf8', cwd, timeout: 120000 });
}
// 静默版：把子进程 stderr **捕获**而不是继承。
// execFileSync 的 stderr 默认继承到父进程 stderr → git 在无 HEAD 的空仓上 fetch 时的
// "fatal: ambiguous argument 'HEAD'" 会直接刷进守护日志（每轮 30 分钟两条）。
function runQuiet(cmd, args, cwd) {
  return execFileSync(cmd, args, {
    encoding: 'utf8', cwd, timeout: 120000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
function loadReg() {
  let raw = fs.readFileSync(REG, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}
function b64safe(s) { return Buffer.from(String(s)).toString('base64').slice(0, 3); }

async function gitFetchAll(reg) {
  // wt-* 是开发席的临时 worktree，不是镜像仓（与 align-audit.mjs 正本口径一致），
  // 排除以免污染 fetch/增量统计与 mirror 计数。
  const dirs = fs.readdirSync(MIRROR, { withFileTypes: true })
    .filter(d => d.isDirectory() && !/^wt-/.test(d.name)).map(d => d.name);
  const results = [];
  for (const d of dirs) {
    const gitDir = path.join(MIRROR, d, '.git');
    if (!fs.existsSync(gitDir)) continue;
    try {
      const out = runQuiet('git', ['fetch', '--all', '--prune'], path.join(MIRROR, d));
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
    const repoPath = resolveRepoPath(r);
    if (!repoPath) { console.log('[cnb-sync] 跳过 ' + r.name + '：仓路径判不出来（不猜组织名，不开 issue）'); continue; }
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
      ROUND_VALUES.set(r.name, { ...(ROUND_VALUES.get(r.name) || {}), open_issues: data.length });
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
    const repoPath = resolveRepoPath(r);
    if (!repoPath) { console.log('[cnb-sync] 跳过 ' + r.name + '：仓路径判不出来（不猜组织名，不开 issue）'); continue; }
    try {
      const raw = cnb(['pulls', 'list-pulls', '--repo', repoPath, '--state', 'open', '--page-size', '50', '-v']);
      const obj = JSON.parse(raw);
      const data = (obj && obj.data) || [];
      r.state.open_prs = data.length;
      ROUND_VALUES.set(r.name, { ...(ROUND_VALUES.get(r.name) || {}), open_prs: data.length });
      if (!snap[r.name]) snap[r.name] = {};
      const prRows = {};
      for (const p of data) {
        const sk = 'PR#' + p.number + (p.title ? ':' + p.title : '');
        prRows[sk] = (p.updated_at || '') + '|' + (p.state || '') + '|' + (p.mergeable_state || '') + '|' + (p.blocked_on || '') + '|' + ((p.base && p.base.ref || '').replace('refs/heads/','')) + '|' + ((p.head && p.head.ref || '').replace('refs/heads/','')) + '|' + (p.comment_count ?? 0);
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

// ===== v6: 本地评审结论回传（评审本地化 · 2026-10-09）=====
// 评审/跑测已下沉本地（local-agent/review/），云端只留 token 类。
// 本地跑出的结论经此回传云端 PR/Issue 评论留痕 —— 链路不断。
// 说明：复用本守护既有 tick（不新增轮询进程），无待发件时开销为一次目录读。
const REVIEW_DIR = path.join(ROOT, 'local-agent', 'review');
const REVIEW_PENDING = path.join(ROOT, '.review-outbox', 'pending');

// --no-review-drain 必须伴随 --review-drain-skip-reason <原因>。
// 没有显式原因就照常 drain（默认必须回传）；有原因才允许跳过，并把原因打进日志。
function parseDrainArg(argv) {
  if (!argv.includes('--no-review-drain')) return { skip: false, reason: '', missingReason: false };
  // = 形式：--review-drain-skip-reason=原因（与空格形式等价，两种都要支持）
  const eqPrefix = '--review-drain-skip-reason=';
  const eq = argv.find(a => typeof a === 'string' && a.startsWith(eqPrefix));
  if (eq) {
    const eqReason = eq.slice(eqPrefix.length).trim();
    if (!eqReason) return { skip: false, reason: '', missingReason: true };
    return { skip: true, reason: eqReason, missingReason: false };
  }
  const i = argv.indexOf('--review-drain-skip-reason');
  if (i < 0) return { skip: false, reason: '', missingReason: true };
  const reason = String(argv[i + 1] || '').trim();
  if (!reason || reason.startsWith('--')) return { skip: false, reason: '', missingReason: true };
  return { skip: true, reason, missingReason: false };
}

// drain 默认必须执行；只有显式给出跳过原因时才跳过（评审要求：跳过必须显式留痕）。
function drainReviewIfNeeded(argv) {
  const drainArg = parseDrainArg(argv);
  if (drainArg.skip) {
    console.log('[cnb-sync] 跳过本地评审回传，原因: ' + drainArg.reason);
    return { drained: 0, posted: 0, skipped: 'skipped(--no-review-drain)', reason: drainArg.reason };
  }
  if (drainArg.missingReason) {
    console.log('[cnb-sync] --no-review-drain 缺少 --review-drain-skip-reason，按默认照常 drain');
  }
  const rev = drainReviewPending();
  return rev;
}

function drainReviewPending() {
  if (!fs.existsSync(REVIEW_PENDING)) return { drained: 0, skipped: 'no pending dir' };
  let names = [];
  try { names = fs.readdirSync(REVIEW_PENDING).filter(n => n.endsWith('.json')); }
  catch (e) { return { drained: 0, skipped: 'read failed: ' + e.message }; }
  if (!names.length) return { drained: 0, posted: 0 };

  // 调 python 回传器（保持单一实现：回传逻辑只在 review_relay.py 里）
  try {
    const out = execFileSync('python',
      [path.join(REVIEW_DIR, 'local_review.py'), 'drain-pending'],
      { encoding: 'utf8', cwd: ROOT, timeout: 60000 });
    const posted = (out.match(/"ok":\s*true/g) || []).length;
    return { drained: names.length, posted, detail: out.trim().slice(0, 300) };
  } catch (e) {
    // 回传失败不阻断主同步（留痕待下次）
    return { drained: names.length, posted: 0, err: String(e.message || e).slice(0, 200) };
  }
}

async function main() {
  const reg = loadReg();
  const fetchRes = await gitFetchAll(reg);
  const fetchOk = fetchRes.filter(r => r.ok).length;
  console.log('[cnb-sync] git fetch:', fetchOk + '/' + fetchRes.length, 'OK');
  const fails = fetchRes.filter(r => !r.ok);
  if (fails.length) console.log('[cnb-sync] fetch 失败:', fails.map(f => f.name + ':' + f.err.slice(0, 60)).join('; '));
  const ch = await pullIssues(reg);
  console.log('[cnb-sync] issue/PR 变更仓库数:', ch.length);
  const rel = await releaseScan(reg);
  console.log('[cnb-sync] 新 Release:', rel.length);
  const delta = await gitIncrementDiff(reg);
  console.log('[cnb-sync] git 增量仓库数:', delta.length);
  const ci = await ciScan(reg);
  console.log('[cnb-sync] CI 聚合: 绿=' + ci.green + ' 红=' + ci.red + ' 无=' + ci.none);
  // 本地评审结论回传（评审本地化：链路不断的最后一跳）
  // 2026-10-21：跳过 drain 必须给显式原因，否则照常 drain（默认必须回传）。
  const rev = drainReviewIfNeeded(process.argv);
  if (rev.drained) {
    console.log('[cnb-sync] 本地评审回传: 待发=' + rev.drained + ' 成功=' + (rev.posted || 0)
      + (rev.err ? ' 错误=' + rev.err : ''));
  }
  // 回写 registry：**以磁盘最新值为基准**，只覆盖 cnb-sync 本轮自己算的字段
  // （open_issues / open_prs / last_sync）；其余字段一律保留磁盘最新值。
  // 2026-10-21 修正：旧写法是 {...disk, ...本轮开头的旧快照}，等于用旧快照盖住
  // align-audit 刚回写的 ahead/behind/align_state（实测丢 224 个字段）。
  const now = new Date().toISOString();
  const freshReg = loadReg();
  const byName = new Map((freshReg.repos || []).map(r => [r.name, r]));
  let filled = 0, kept = 0;
  for (const r of reg.repos) {
    const f = byName.get(r.name);
    if (!f) continue;
    const round = ROUND_VALUES.get(r.name);
    if (!round) { kept++; continue; }   // 本轮没巡检到的仓：保持原值，不谎报 last_sync
    const own = { ...round, last_sync: now };
    // 契约（repo-hygiene 断言按字面量锁）：基底必须是磁盘最新 state，只叠自己算的字段。
    f.state = { ...(f.state || {}), ...own };
    filled++;
    byName.set(r.name, f);
  }
  freshReg.repos = [...byName.values()];
  if (freshReg.meta) freshReg.meta.total = freshReg.repos.length;
  fs.writeFileSync(REG, JSON.stringify(freshReg, null, 2));
  console.log('[cnb-sync] registry 回填 last_sync=' + now + '：本轮巡检 ' + filled + ' 仓；未巡检 ' + kept
    + ' 仓保持原值（仅覆盖 open_issues/open_prs/last_sync，其余保留磁盘最新值）');
  const pr = await Promise.resolve().then(() => 0); // PR 状态留待 web 端更准（CLI pulls 需逐仓）
  return { fetchOk, fetchTotal: fetchRes.length, issueChanges: ch.length, releases: rel.length, deltas: delta.length, ci, reviewRelay: rev, ts: now };
}


// ===== v3: Release 巡检 + git 增量 + @local-sync 触发词 =====
const REL_STATE = path.join(STATE_DIR, 'release-state.json');
const DELIVERIES = path.join(ROOT, 'deliveries');

async function releaseScan(reg) {
  let known = {};
  if (fs.existsSync(REL_STATE)) { try { known = JSON.parse(fs.readFileSync(REL_STATE, 'utf8').replace(/^\uFEFF/, '')); } catch {} }
  const news = [];
  const outgoing = {};
  for (const r of reg.repos) {
    const repoPath = resolveRepoPath(r);
    if (!repoPath) { console.log('[cnb-sync] 跳过 ' + r.name + '：仓路径判不出来（不猜组织名，不开 issue）'); continue; }
    try {
      const raw = cnb(['releases', 'list-releases', '--repo', repoPath, '--page-size', '20', '-v']);
      const obj = JSON.parse(raw);
      const data = (obj && obj.data) || [];
      const tags = data.map(d => ({ tag: d.tag_name || d.tag || '', name: d.name || '', body: (d.body || '').slice(0, 200), pr: d.prerelease || false })).filter(x => x.tag);
      const prev = known[r.name] || [];
      const prevTags = new Set(prev.map(t => t.tag));
      for (const t of tags) {
        if (!prevTags.has(t.tag)) {
          news.push({ repo: r.name, tag: t.tag, name: t.name });
          // 下载该 release 的附件
          try {
            const rr = cnb(['releases', 'get-release-by-tag', '--repo', repoPath, '--tag', t.tag, '-v']);
            const rj = JSON.parse(rr);
            const assets = (rj.data && (rj.data.assets || rj.data.attachments || [])) || [];
            const downDir = path.join(DELIVERIES, r.name, t.tag);
            fs.mkdirSync(downDir, { recursive: true });
            const got = [];
            for (const a of assets) {
              const fn = a.name || a.filename || a.file_name || '';
              if (!fn) continue;
              try {
                const fw = cnb(['releases', 'get-releases-asset', '--repo', repoPath, '--tag', t.tag, '--filename', fn, '-v']);
                // 输出可能是 JSON 包 URL 或二进制；解析 location
                let saved = path.join(downDir, fn.replace(/[^\w.\-]/g, '_'));
                try {
                  const fj = JSON.parse(fw);
                  const loc = fj.data && (fj.data.url || fj.data.download_url || fj.data.location || fj.data.url_302 || '');
                  if (loc) {
                    const buf = await new Promise((res, rej) => {
                      const http = require('node:http'), https = require('node:https');
                      const mod = loc.startsWith('https') ? https : http;
                      mod.get(loc, (resp) => { const chunks = []; resp.on('data', c => chunks.push(c)); resp.on('end', () => res(Buffer.concat(chunks))); }).on('error', rej);
                    });
                    if (buf.length > 0) { fs.writeFileSync(saved, buf); got.push(fn + '→' + saved); }
                  }
                } catch { if (!fs.existsSync(saved)) fs.writeFileSync(saved, fw); got.push(fn + '→' + saved); }
              } catch { }
            }
            if (got.length) outgoing[r.name + '/' + t.tag] = got;
          } catch { }
        }
      }
      known[r.name] = tags;
    } catch { }
  }
  fs.writeFileSync(REL_STATE, JSON.stringify(known, null, 2));
  if (news.length) {
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    fs.appendFileSync(INBOX, '\n## ' + stamp + ' Release 巡检：发现 ' + news.length + ' 个新 Release\n');
    for (const n of news) fs.appendFileSync(INBOX, '  - [' + n.repo + '] ' + n.tag + ' : ' + n.name + '\n');
    for (const [k, v] of Object.entries(outgoing)) fs.appendFileSync(INBOX, '  - 附件落地: ' + k + ' → ' + v.join('; ') + '\n');
  }
  return news;
}

async function gitIncrementDiff(reg) {
  // v5(arena-0921): 不再用 '@{u}'（无 upstream 仓库会抛 fatal 并被外层 catch 吞掉，
  // 导致增量恒定失真）。改为显式解析 'origin/<当前分支>'，并统计双向领先/落后。
  // wt-* 是开发席的临时 worktree，不是镜像仓（与 align-audit.mjs 正本口径一致），
  // 排除以免污染 fetch/增量统计与 mirror 计数。
  const dirs = fs.readdirSync(MIRROR, { withFileTypes: true })
    .filter(d => d.isDirectory() && !/^wt-/.test(d.name)).map(d => d.name);
  const rows = [];
  for (const d of dirs) {
    const dir = path.join(MIRROR, d);
    if (!fs.existsSync(path.join(dir, '.git'))) continue;
    let branch = '', local = '', remote = '', cloud_only = '0', local_only = '0', files = [];
    try {
      runQuiet('git', ['fetch', '--all', '--prune'], dir);
      // 分支名也要容错：空仓（无任何提交）时 rev-parse --abbrev-ref HEAD 会 fatal，
      // 错误文本会顺着 execFileSync 的异常冒到守护日志里刷噪声。
      branch = '';
      try { branch = runQuiet('git', ['rev-parse', '--abbrev-ref', 'HEAD'], dir).trim(); } catch { branch = ''; }
      // 空仓（云端无任何 ref → 本地也无提交）没有可比内容：显式跳过。
      // 不用 rev-parse HEAD —— 无提交时它会打 fatal 噪声污染守护日志。
      let localHead = '';
      try { localHead = runQuiet('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], dir).trim(); } catch { localHead = ''; }
      if (!localHead) { rows.push({ name: d, branch, skipped: 'empty-repo(no HEAD)' }); continue; }
      local = localHead;
      // 显式远端引用：优先 origin/<branch>，回退 origin/main / origin/master
      let remoteRef = 'origin/' + branch;
      let ok = true;
      try { remote = runQuiet('git', ['rev-parse', remoteRef], dir).trim(); } catch { ok = false; }
      if (!ok) { remoteRef = 'origin/main'; try { remote = runQuiet('git', ['rev-parse', remoteRef], dir).trim(); } catch { remoteRef = 'origin/master'; try { remote = runQuiet('git', ['rev-parse', remoteRef], dir).trim(); } catch { remote = ''; } } }
      if (!remote || local === remote) continue;
      // 口径（2026-10-21 改名，值与 align-audit.mjs / 面板 state.ahead|behind 完全一致）：
      //   local_only = remote..local = 本地独有 = **本地领先** = ahead
      //   cloud_only = local..remote = 云端独有 = **本地落后** = behind
      // 局部名即含义，不再出现「名为 ahead 实为云端独有」这种必误判的写法。
      cloud_only = run('git', ['rev-list', '--count', local + '..' + remote], dir).trim();   // 云端独有 = 本地落后
      local_only = run('git', ['rev-list', '--count', remote + '..' + local], dir).trim();  // 本地独有 = 本地领先
      files = run('git', ['diff', '--name-only', local + '..' + remote], dir).split(/\r?\n/).filter(Boolean);
      rows.push({
        name: d, branch, remote_ref: remoteRef,
        local_only_commits: Number(local_only || 0),   // 本地独有 = 本地领先云端
        cloud_only_commits: Number(cloud_only || 0),    // 云端独有 = 本地落后云端
        ahead_commits: Number(local_only || 0),        // 统一口径：本地领先
        behind_commits: Number(cloud_only || 0),       // 统一口径：本地落后
        direction: Number(local_only || 0) === 0 ? 'cloud_ahead' : (Number(cloud_only || 0) === 0 ? 'local_ahead' : 'diverged'),
        files: files.slice(0, 30), total_files: files.length
      });
    } catch (e) {
      rows.push({ name: d, branch, error: String(e.message || e).slice(0, 120) });
    }
  }
  // 跳过行（空仓，无可比内容）没有 files/remote_ref 等字段，**不能**混进 real ——
  // 之前混进去导致 row.files.slice 抛异常，守护每轮崩、任务被清掉（且已并入 main）。
  const real = rows.filter(r => !r.error && !r.skipped);
  if (real.length) {
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    fs.appendFileSync(INBOX, '\n## ' + stamp + ' git 增量（云端 vs 本地）\n');
    for (const row of real) {
      fs.appendFileSync(INBOX, '  - [' + row.name + '] ' + row.branch + ' vs ' + row.remote_ref + ': 本地领先' + row.ahead_commits + '/本地落后' + row.behind_commits + ' (' + row.direction + ') / ' + row.total_files + ' 文件: ' + row.files.slice(0, 8).join(', ') + (row.files.length > 8 ? ' …' : '') + '\n');
    }
  }
  const skipped = rows.filter(r => r.skipped);
  if (skipped.length) {
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    fs.appendFileSync(INBOX, '\n## ' + stamp + ' git 增量跳过（' + skipped.length + ' 仓库：无可比内容）\n');
    for (const s of skipped) fs.appendFileSync(INBOX, '  - [' + s.name + '] ' + s.skipped + '\n');
  }
  const errs = rows.filter(r => r.error);
  if (errs.length) {
    const stamp = new Date().toLocaleString('zh-CN', { hour12: false });
    fs.appendFileSync(INBOX, '\n## ' + stamp + ' git 增量异常（' + errs.length + ' 仓库）\n');
    for (const e2 of errs) fs.appendFileSync(INBOX, '  - [' + e2.name + '] ' + e2.error + '\n');
  }
  return real;
}

// 解析 @local-sync 触发词（inbox 中最近评论）
function parseTrigger(issueSnap) {
  const hits = [];
  for (const [key, rows] of Object.entries(issueSnap)) {
    for (const [sk, v] of Object.entries(rows || {})) {
      if (sk.includes('@local-sync')) hits.push({ key, v });
    }
  }
  return hits;
}


// ===== v4: CI 状态聚合（构建流水线状态）=====
const CI_STATE = path.join(STATE_DIR, 'ci-state.json');

async function ciScan(reg) {
  const out = {};
  for (const r of reg.repos) {
    const repoPath = resolveRepoPath(r);
    if (!repoPath) { console.log('[cnb-sync] 跳过 ' + r.name + '：仓路径判不出来（不猜组织名，不开 issue）'); continue; }
    try {
      const raw = cnb(['build', 'get-build-logs', '--repo', repoPath, '--page-size', '3', '-v']);
      const obj = JSON.parse(raw);
      const data = obj && obj.data && obj.data.data ? obj.data.data : [];
      const builds = data.map(b => ({
        sn: b.sn || '', status: b.status || '', event: b.event || '',
        sourceRef: b.sourceRef || '', targetRef: b.targetRef || '',
        duration: Number(b.duration || 0), createTime: b.createTime || '',
        url: b.buildLogUrl || '',
        pipeOk: Number(b.pipelineSuccessCount || 0), pipeFail: Number(b.pipelineFailCount || 0),
        title: (b.title || '').slice(0, 80),
      }));
      out[r.name] = { latest: builds[0] || null, builds: builds.slice(0, 2), updated_at: new Date().toISOString() };
    } catch { out[r.name] = { latest: null, builds: [], updated_at: null } }
  }
  fs.writeFileSync(CI_STATE, JSON.stringify(out, null, 2));
  // 汇总：构建红绿快照
  const green = Object.entries(out).filter(([, v]) => v.latest && v.latest.status === 'success').length;
  const red = Object.entries(out).filter(([, v]) => v.latest && v.latest.status !== 'success').length;
  const none = Object.entries(out).filter(([, v]) => !v.latest).length;
  console.log('[cnb-sync] CI: 绿=' + green + ' 红/其他=' + red + ' 无记录=' + none);
  return { green, red, none };
}

const once = process.argv.includes('--once');
const ia = process.argv.indexOf('--interval');
const iv = ia > 0 ? (parseInt(process.argv[ia + 1], 10) || 180) : 180;

// ===== v5: daemon 单实例锁（2026-09-10，防止重复实例堆积空耗 CPU）=====
// 仅锁 --interval 守护模式；--once 手动单次运行不受限
const LOCK = path.join(STATE_DIR, 'cnb-sync.lock');
function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }
function acquireLock() {
  try {
    if (fs.existsSync(LOCK)) {
      const old = parseInt(fs.readFileSync(LOCK, 'utf8').trim(), 10);
      if (old && old !== process.pid && pidAlive(old)) {
        console.error('[cnb-sync] 已有 daemon 实例运行 (PID ' + old + ')，本次退出');
        process.exit(0);
      }
    }
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(LOCK, String(process.pid));
  } catch (e) { console.error('[cnb-sync] 单实例锁失败:', e.message); process.exit(1); }
}
process.on('exit', () => { try { if (fs.readFileSync(LOCK, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK); } catch {} });

if (once) { main().then(r => console.log('[cnb-sync] done:', JSON.stringify(r))).catch(e => console.error('[cnb-sync] ERR:', e.message)); }
else { acquireLock(); main().catch(e => console.error('[cnb-sync] ERR:', e.message)); setInterval(() => main().catch(e => console.error('[cnb-sync] ERR:', e.message)), iv * 1000); }
