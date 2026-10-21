/**
 * arena-face.js — ARCH_0921 票面落盘校验器（v1）
 *
 * A 侧（云端 arena.ai）是 human-in-the-loop：人过 reCAPTCHA 并投票后，
 * 把票面写成 arena-faces/<taskId>.json，供 arena-pull.js 回拉 + arena-aggregate.js 聚合。
 * 本脚本负责校验票面格式并原子落盘（避免半写文件污染聚合）。
 *
 * 票面契约：
 * { taskId, lane:'cloud'|'local', mode:'battle', prompt,
 *   models:[{slot:'A',model:'xxx'},{slot:'B',model:'yyy'}],
 *   winner:'A'|'B'|'tie', revealed:true, voter:'<人标识>',
 *   responses:{A:'...',B:'...'},   // 可选，两路回答全文
 *   voted_at, session_url }
 *
 * 纪律：voter 必须非空（人工投票确认门禁 G-A2）；lane 只接受 cloud/local。
 *
 * 用法：node arena-face.js --input face.json
 */
const fs = require('node:fs');
const path = require('node:path');

const FACES = 'E:/CNBcool/.cloud-sync/arena-faces';

function validate(face){
  const errs = [];
  if(!face || typeof face!=='object') return ['票面不是对象'];
  if(!face.taskId) errs.push('缺 taskId');
  if(!face.prompt) errs.push('缺 prompt');
  if(!Array.isArray(face.models) || face.models.length!==2) errs.push('models 必须恰好 2 项');
  else {
    const slots = face.models.map(m=>m.slot).sort().join('');
    if(slots!=='AB') errs.push('models 槽位必须是 A/B，实际='+slots);
    if(face.models.some(m=>!m.model)) errs.push('每个 model 需非空 model 名（投票后揭晓身份）');
  }
  if(!['A','B','tie'].includes(face.winner)) errs.push('winner 必须是 A/B/tie');
  if(face.revealed!==true) errs.push('revealed 必须 true（投票后身份已揭晓才算完整票面）');
  if(!face.voter) errs.push('缺 voter（人工投票确认门禁 G-A2）');
  if(!['cloud','local'].includes(face.lane)) errs.push('lane 必须是 cloud 或 local（A/B 是槽位，不是 lane）');
  return errs;
}

function writeAtomic(file, content){
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

function main(){
  const a = process.argv.slice(2); let input=null;
  for(let i=0;i<a.length;i++){ if(a[i]==='--input') input=JSON.parse(fs.readFileSync(a[i+1],'utf8')); }
  if(!input){ console.error('用法: node arena-face.js --input face.json'); process.exit(1); }
  const errs = validate(input);
  if(errs.length){ console.error('票面校验失败:'); errs.forEach(e=>console.error('  - '+e)); process.exit(2); }
  const out = Object.assign({}, input, {voted_at: input.voted_at || new Date().toISOString()});
  fs.mkdirSync(FACES,{recursive:true});
  const f = path.join(FACES, out.taskId + '.json');
  writeAtomic(f, JSON.stringify(out,null,2));
  console.log(JSON.stringify({ok:true, taskId:out.taskId, file:f, winner:out.winner, lane:out.lane},null,2));
}
if(require.main===module){ try{ main(); }catch(e){ console.error('arena-face FAIL:', e.message); process.exit(1);} }
