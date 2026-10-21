#!/usr/bin/env node
/**
 * arena-batch.js — A 侧派题批次管理（human-in-the-loop 的本地控制面）
 *
 * 场景：arena.ai 盲测必须真人投票，一次只处理一两道题很���凑。需要把「想考什么」
 * 批量变成待投票题面，人在浏览器里逐题投票，票面回灌后本地聚合。
 *
 * 本脚本职责（只管本地编排，不碰云端）：
 *   - 建批次：从题面文件（每行一题 或 JSON 数组）建批次，逐题写 pending 面并登记回拉锚点
 *   - 看进度：已派题/已投票/待投票 计数与清单
 *   - 出指引：生成给「投票人」看的中文操作指引（打开哪个 URL、怎么点、怎么把票面回灌）
 *
 * 纪律：
 *   - 本脚本**不模拟投票、不碰 CAPTCHA、不指定模型**。它只产出题面与指引。
 *   - 票面只能由真人投票后经 arena-face.js 校验入库；本脚本不接受 winner 入参。
 *   - 题面会进公开数据集，敏感数据禁入（只做提示，不做自动拦截——自动拦截在 arena-gate.js G-S1）。
 *
 * 用法：
 *   node arena-batch.js --create --batch b1 --file questions.json
 *   node arena-batch.js --list
 *   node arena-batch.js --status
 *   node arena-batch.js --guide --batch b1
 */
const fs = require('fs');
const path = require('path');

const STATE_DIR = 'E:/CNBcool/.cloud-sync';
const BATCH_DIR = path.join(STATE_DIR, 'arena-batches');
const PENDING_PULL = path.join(STATE_DIR, 'pending-pull.json');
const PENDING_FACE = path.join(STATE_DIR, 'arena-faces', 'pending');
const FACES = path.join(STATE_DIR, 'arena-faces');
const ARENA_URL = 'https://arena.ai/';

/* ── IO ─────────────────────────────────────────────────────────── */
function readJson(p, dflt) { try { return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, '')); } catch { return dflt; } }
function writeJson(p, v) { fs.mkdirSync(path.dirname(p), { recursive: true }); const t = p + '.tmp-' + Date.now(); fs.writeFileSync(t, JSON.stringify(v, null, 2), 'utf8'); fs.renameSync(t, p); }
function loadPending() { const r = readJson(PENDING_PULL, { ids: [] }); return Array.isArray(r) ? r : (r.ids || []); }
function savePending(list) { writeJson(PENDING_PULL, { ids: list }); }
function batchFile(id) { return path.join(BATCH_DIR, id + '.json'); }
function listBatches() { try { return fs.readdirSync(BATCH_DIR).filter(f => f.endsWith('.json')).map(f => f.replace(/.json$/, '')); } catch { return []; } }

/* ── 题面解析 ───────────────────────────────────────────────────── */
/** 支持两种输入：JSON 数组（元素为字符串或 {id,prompt}），或纯文本每行一题。 */
function parseQuestions(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const t = raw.trim();
  if (t.startsWith('[')) {
    const arr = JSON.parse(t);
    return arr.map((x, i) => typeof x === 'string' ? { id: 'q' + (i + 1), prompt: x } : { id: x.id || 'q' + (i + 1), prompt: x.prompt || '' })
      .filter(q => q.prompt.trim());
  }
  return raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map((s, i) => ({ id: 'q' + (i + 1), prompt: s }));
}

/* ── 建批次 ─────────────────────────────────────────────────────── */
function createBatch(batchId, file, note) {
  const qs = parseQuestions(file);
  if (!qs.length) { console.error('题面为空，拒绝建批次（拒绝空派单）'); process.exit(1); }
  const id = batchId || ('b' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 6));
  const batch = {
    batch_id: id, created_at: new Date().toISOString(), note: note || '',
    arena_url: ARENA_URL, compliance: 'no-captcha-bypass; human votes; no model specification',
    questions: qs.map(q => ({ ...q, task_id: id + '-' + q.id })),
  };
  writeJson(batchFile(id), batch);

  const pending = loadPending();
  const written = [];
  for (const q of batch.questions) {
    if (pending.some(e => e.taskId === q.task_id)) continue;   // 幂等：同题不重复登记
    fs.mkdirSync(PENDING_FACE, { recursive: true });
    const facePath = path.join(PENDING_FACE, q.task_id + '.json');
    writeJson(facePath, {
      taskId: q.task_id, batch: id, prompt: q.prompt, mode: 'battle',
      compliance: 'no-captcha-bypass; human votes', dispatched_at: new Date().toISOString(),
    });
    pending.push({ taskId: q.task_id, lane: 'arena', repo: 'arena.ai', batch: id, anchor: facePath, status: 'dispatched' });
    written.push(q.task_id);
  }
  savePending(pending);
  return { ok: true, batch_id: id, questions: batch.questions.length, dispatched: written.length, skipped_duplicate: batch.questions.length - written.length, pending_dir: PENDING_FACE };
}

/* ── 进度 ───────────────────────────────────────────────────────── */
function status() {
  const pending = loadPending();
  const faceIds = new Set(fs.existsSync(FACES) ? fs.readdirSync(FACES).filter(f => f.endsWith('.json')).map(f => f.replace(/.json$/, '')) : []);
  const arenaTasks = pending.filter(e => e.lane === 'arena');
  const voted = arenaTasks.filter(e => faceIds.has(e.taskId));
  const awaiting = arenaTasks.filter(e => !faceIds.has(e.taskId));
  return {
    ok: true, batches: listBatches(), arena_tasks: arenaTasks.length,
    voted: voted.length, awaiting_vote: awaiting.length,
    awaiting_list: awaiting.map(e => e.taskId),
    voted_list: voted.map(e => e.taskId),
  };
}

/* ── 投票指引 ───────────────────────────────────────────────────── */
function guide(batchId) {
  const ids = batchId ? [batchId] : listBatches();
  const lines = [
    '# Arena 派题投票指引（真人执行）',
    '',
    '> 本文件由 arena-batch.js 生成。**票面必须由你本人在浏览器里投，脚本不会也不能代投。**',
    '',
    '## 步骤',
    '',
    '1. 打开 ' + ARENA_URL + '，选 **Battle** 模式（两路匿名对比，不可指定模型）。',
    '2. 粘贴下面的题面，提交后等 A/B 两路都生成完（Generating 结束）。',
    '3. 出现 **reCAPTCHA 安全验证**时，你手动完成——脚本不得也无法绕过，这是硬红线。',
    '4. 读两边回答，选更好的一边投票（Battle 投 A/B；平手选 Tie）。',
    '5. 把票面回灌给 DSH：用工具 `arena_face_submit`，或落盘成 JSON 后跑',
    '   `node E:/CNBcool/scripts/arena-face.js --input face.json`。',
    '',
    '票面格式（严格）：',
    '',
    '```json',
    '{',
    '  "taskId": "<批次-题号>",',
    '  "prompt": "<原题面>",',
    '  "models": [{"slot":"A","model":"<投票后揭晓的模型名>"}, {"slot":"B","model":"<模型名>"}],',
    '  "winner": "A" | "B" | "tie",',
    '  "revealed": true,',
    '  "voter": "<你的名字>",',
    '  "lane": "cloud"',
    '}',
    '```',
    '',
    '## 待投票题面',
    '',
  ];
  for (const id of ids) {
    const b = readJson(batchFile(id), null);
    if (!b) { lines.push('### （批次 ' + id + ' 不存在）', ''); continue; }
    lines.push('### 批次 ' + b.batch_id + (b.note ? ' — ' + b.note : ''), '');
    for (const q of b.questions) {
      lines.push('- **' + q.task_id + '**：' + q.prompt.replace(/\n/g, ' '), '');
    }
  }
  return { ok: true, markdown: lines.join('\n') };
}

/* ── CLI ────────────────────────────────────────────────────────── */
function parseArgs() { const a = process.argv.slice(2); const o = {}; for (let i = 0; i < a.length; i++) { const t = a[i]; if (t === '--create' || t === '--status' || t === '--list' || t === '--guide') { o[t.slice(2)] = true; continue; } if (t.startsWith('--')) { const k = t.slice(2); const v = (a[i + 1] && !a[i + 1].startsWith('--')) ? a[++i] : true; o[k] = v; } } return o; }
function main() {
  const o = parseArgs();
  if (o.create) { const r = createBatch(String(o.batch || ''), o.file, o.note); console.log(JSON.stringify(r, null, 2)); return; }
  if (o.status) { console.log(JSON.stringify(status(), null, 2)); return; }
  if (o.guide) {
    const r = guide(o.batch ? String(o.batch) : null);
    if (o.out) { fs.mkdirSync(path.dirname(String(o.out)), { recursive: true }); fs.writeFileSync(String(o.out), r.markdown, 'utf8'); console.log(JSON.stringify({ ok: true, out: String(o.out), bytes: r.markdown.length }, null, 2)); }
    else console.log(r.markdown);
    return;
  }
  if (o.list) { console.log(JSON.stringify(listBatches(), null, 2)); return; }
  console.log('用法见文件头注释：--create --file questions.json | --status | --list | --guide [--out guide.md]');
}
if (require.main === module) { try { main(); } catch (e) { console.error('arena-batch FAIL:', e.message); process.exit(1); } }
module.exports = { createBatch, status, guide, parseQuestions, listBatches, loadPending, savePending };
