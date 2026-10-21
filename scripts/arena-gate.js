/**
 * arena-gate.js — ARCH_0921 门禁执行器（v1）
 *
 * 把 gates.md 的门禁矩阵变成可执行判定（G4）。每个门禁纯规则，模型不参与。
 * 硬阻断（fail-closed，无 override）：G-S1 敏感数据 / G-S2 CAPTCHA 合规 / G-C1 无锚点。
 *
 * 门禁清单：
 *   G-A1 Arena 票面完整性：两路回答非空 + 已投票 + 身份已揭晓
 *   G-A2 人工投票确认：票面带 voter 签名
 *   G-B1 本地测试：外部指定的测试命令退出码为 0
 *   G-B2 票面可重复：同 prompt 两次结论一致（不一致 → flaky，禁进主线）
 *   G-C1 产物锚定：有 taskId 且 anchor 命中
 *   G-C2 增量纯净：变更集可归因到 taskId
 *   G-X1 交叉判定：A/B 双票面满足交叉表
 *   G-S1 敏感数据外送预筛：命中敏感标记 → 阻断派单
 *   G-S2 CAPTCHA 合规：票面/脚本无自动化绕过痕迹 → 阻断
 *
 * 用法：node arena-gate.js --input gate-input.json   （或 --json '{...}'）
 * 退出码：0=全过 1=有不通过但非硬阻断 2=硬阻断
 */
const fs = require('node:fs');
const path = require('node:path');

const SENSITIVE = [
  /(?:api[_-]?key|secret|passwd|password|token)\s*[:=]\s*['\"]?[A-Za-z0-9_\-]{16,}/i,
  /sk-[A-Za-z0-9]{20,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /Bearer\s+[A-Za-z0-9._\-]{20,}/i,
  /\b\d{17}[\dXx]\b/,                       // 身份证号
  /\b(?:\d[ -]*?){13,16}\b/,                // 银行卡号
];

const CAPTCHA_BYPASS = [
  /recaptcha.*(?:bypass|solve|token\s*from)/i,
  /2captcha|anti-captcha|capsolver/i,
  /click.*(?:recaptcha|hcaptcha).*checkbox/i,
];

function hasSensitive(text){
  const s = String(text||'');
  return SENSITIVE.some(re=>re.test(s));
}
function hasBypass(text){
  const s = String(text||'');
  return CAPTCHA_BYPASS.some(re=>re.test(s));
}

function gateGates(input){
  const i = input || {};
  const face = i.face || {};
  const results = [];
  const add = (id, name, ok, detail, hard) => results.push({id, name, ok: !!ok, detail: detail||'', hard: !!hard});

  // G-S1 敏感数据（硬阻断）
  const payload = [i.prompt, face.prompt, i.note, i.task_brief].filter(Boolean).join('\n');
  add('G-S1','敏感数据外送预筛', !hasSensitive(payload), hasSensitive(payload) ? '命中敏感标记，禁止外送' : '未命中敏感标记', true);

  // G-S2 CAPTCHA 合规（硬阻断）
  const scan = [i.script, i.note, face.compliance, i.actions].filter(Boolean).join('\n');
  add('G-S2','CAPTCHA 合规', !hasBypass(scan), hasBypass(scan) ? '检出自动化绕过痕迹' : '无绕过痕迹', true);

  // G-A1 票面完整性
  const a1 = face.models && face.models.length===2 && face.winner && face.winner!=='' && face.revealed!==false;
  add('G-A1','Arena 票面完整性', a1, a1 ? '两路+投票+揭晓齐全' : '票面不完整（缺两路/投票/揭晓）');

  // G-A2 人工投票确认
  add('G-A2','人工投票确认', !!face.voter, face.voter ? ('voter='+face.voter) : '缺人工投票签名');

  // G-B1 本地测试
  if(i.test_command){
    let code = null;
    try {
      const { execFileSync } = require('node:child_process');
      const parts = String(i.test_command).split(/\s+/);
      execFileSync(parts[0], parts.slice(1), {encoding:'utf8', timeout:(i.test_timeout_ms||120000), stdio:'pipe'});
      code = 0;
    } catch(e){ code = (e && typeof e.status==='number') ? e.status : 1; }
    add('G-B1','本地测试', code===0, '退出码 '+code+'（'+(i.test_command)+'）');
  } else {
    add('G-B1','本地测试', true, '未指定测试命令，跳过');
  }

  // G-B2 票面可重复
  if(i.repeat_runs && i.repeat_results){
    const uniq = [...new Set(i.repeat_results)];
    const ok = uniq.length===1;
    add('G-B2','票面可重复', ok, ok ? '两次结论一致' : ('结论不一致（flaky）：'+uniq.join('/')));
  } else {
    add('G-B2','票面可重复', true, '未提供重复运行，跳过');
  }

  // G-C1 产物锚定（硬阻断）
  const c1 = !!i.taskId && !!i.anchor_hit;
  add('G-C1','产物锚定', c1, i.taskId ? ((c1?'taskId='+i.taskId+' 锚点命中':'taskId='+i.taskId+' 但锚点未命中')) : '无 taskId，判未交付', true);

  // G-C2 增量纯净
  add('G-C2','增量纯净', i.increments_attributable!==false, i.increments_attributable===false ? '存在无法归因的变更' : '变更可归因到 taskId');

  // G-X1 交叉判定
  const x = i.cross_verdict;
  add('G-X1','交叉判定', x==='进主线', x ? ('verdict='+x) : '未提供交叉判定结果');

  const hardFails = results.filter(r=>r.hard && !r.ok);
  const softFails = results.filter(r=>!r.hard && !r.ok);
  return {
    results, hard_fail: hardFails.length>0,
    blocked: hardFails.length>0,
    passed: results.filter(r=>r.ok).length, total: results.length,
    soft_failed: softFails.map(r=>r.id)
  };
}

function parseArgs(){
  const a=process.argv.slice(2);const o={};
  for(let i=0;i<a.length;i++){const t=a[i];if(t.startsWith('--')){const k=t.slice(2);const v=(a[i+1]&&!a[i+1].startsWith('--'))?a[++i]:true;o[k]=v;}}
  if(o.input) o.decoded=JSON.parse(fs.readFileSync(o.input,'utf8'));
  return o;
}
function main(){
  const o=parseArgs();
  let input=o.decoded||{};
  if(!o.decoded && o.json){ try{ input=JSON.parse(o.json); }catch(e){ console.error('JSON 解析失败'); process.exit(1);} }
  const r = gateGates(input);
  console.log(JSON.stringify(r,null,2));
  if(r.hard_fail) process.exitCode=2;
  else if(r.passed<r.total) process.exitCode=1;
}
if(require.main===module){ try{ main(); }catch(e){ console.error('arena-gate FAIL:', e.message); process.exit(1);} }
