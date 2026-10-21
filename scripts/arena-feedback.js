/**
 * arena-feedback.js — ARCH_0921 反馈回路（v1）
 *
 * 把聚合结论（rank/cross/budget）写回可执行的反馈，供下一轮派单使用（G4/G6）。
 * 纪律：反馈是**规则写入**，模型只读不改。
 *
 * 产出 ops/arena-external-0921/feedback.md：
 *   1) 建议路由权重（哪端更可能成功）
 *   2) 额度/降级提示
 *   3) 进主线/观察/退选/淘汰名单（来自 cross）
 *
 * 用法：node arena-feedback.js
 */
const fs = require('node:fs');
const path = require('node:path');

const OUT = 'E:/1shuju/dsh-home/ops/arena-external-0921';
function readJson(f){ try{ return JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')); }catch{ return null; } }

function build(){
  const rank = readJson(path.join(OUT,'rank.json'));
  const cross = readJson(path.join(OUT,'cross-verdict.json'));
  const budget = readJson(path.join(OUT,'budget.json'));
  const L = [];
  L.push('# ARCH_0921 反馈回路 · 自动生成');
  L.push('');
  L.push('> 生成于 ' + new Date().toISOString() + ' · 由 arena-feedback.js 依 rank/cross/budget 规则写出，模型只读不改。');
  L.push('');
  L.push('## 1) 路由权重建议（依据 A/B 票面）');
  L.push('');
  if(cross && cross.verdicts && cross.verdicts.length){
    const main = cross.verdicts.filter(v=>v.verdict==='进主线').map(v=>v.model);
    const obs  = cross.verdicts.filter(v=>v.verdict==='观察池').map(v=>v.model);
    const bad  = cross.verdicts.filter(v=>['退选','淘汰'].includes(v.verdict)).map(v=>v.model);
    L.push('- **进主线**（A/B 双胜或本地优先胜）：' + (main.length? main.join(', ') : '（无）'));
    L.push('- **观察池**（缺一侧复现/平局）：' + (obs.length? obs.join(', ') : '（无）'));
    L.push('- **退选/淘汰**（云端或本地明确负）：' + (bad.length? bad.join(', ') : '（无）'));
    L.push('');
    L.push('下一轮派单建议：进主线名单优先用 A 侧探边界；观察池先补 B 侧回归再决策；退选/淘汰不再外派。');
  } else { L.push('- 尚无交叉判定数据，先跑 arena-aggregate.js cross。'); }
  L.push('');
  L.push('## 2) 本地榜（BT 重算）');
  L.push('');
  if(rank && rank.all && rank.all.length){
    L.push('| lane | 模型 | 规范化 BT | 分制 |');
    L.push('|---|---|---|---|');
    (rank.laneA_cloud||[]).forEach(m=>L.push('| A(云端) | '+m.model+' | '+m.bt_raw+' | '+m.score+' |'));
    (rank.laneB_local||[]).forEach(m=>L.push('| B(本地) | '+m.model+' | '+m.bt_raw+' | '+m.score+' |'));
  } else { L.push('- 尚无票面，跑 arena-aggregate.js rank。'); }
  L.push('');
  L.push('## 3) 额度与降级提示');
  L.push('');
  if(budget){
    L.push('- 在途任务：'+budget.total+'（'+JSON.stringify(budget.by_lane||{})+'）');
    L.push('- 判定建议：'+(budget.degrade_suggestion||'—'));
  } else { L.push('- 尚无 budget 数据。'); }
  L.push('');
  L.push('---');
  L.push('');
  L.push('> 本文件由规则生成，供下一轮派单与路由权重参考；不得由模型手改。');
  const md = L.join('\n');
  fs.mkdirSync(OUT,{recursive:true});
  fs.writeFileSync(path.join(OUT,'feedback.md'), md);
  return md;
}

if(require.main===module){
  try{ console.log(build()); }catch(e){ console.error('arena-feedback FAIL:', e.message); process.exit(1); }
}
