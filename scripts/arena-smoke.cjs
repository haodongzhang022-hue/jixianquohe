// arena-smoke.cjs — ARCH_0921 端到端烟测（v1）
// 覆盖：预算路由 → 派单 → 票面落盘 → 回拉 → 聚合(BT+交叉) → 反馈 → 门禁
// 用法：node arena-smoke.cjs   （退出码 0=全绿 1=有失败）
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPTS = 'E:/CNBcool/scripts';
const OUT = 'E:/1shuju/dsh-home/ops/arena-external-0921';
let pass = 0, fail = 0;
function ok(name, cond, detail){
  if(cond){ pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (detail? ('  ['+String(detail).slice(0,140)+']') : '')); }
}
function node(script, args){
  try {
    return { code:0, out: execFileSync('node', [path.join(SCRIPTS,script)].concat(args||[]), {encoding:'utf8', timeout:120000}) };
  } catch(e){
    return { code:(e && typeof e.status==='number') ? e.status : 1, out: String(e.stdout||'')+String(e.stderr||e.message||'') };
  }
}

console.log('== ARCH_0921 端到端烟测 ==');

// 1) 预算路由判定
console.log('[1] 预算路由');
let r = node('arena-budget.js', ['--json', JSON.stringify({needFrontierProbe:true})]);
ok('前沿探知→arena', r.code===0 && /"lane": "arena"/.test(r.out), r.out);
r = node('arena-budget.js', ['--json', JSON.stringify({sensitive:true,needFrontierProbe:true})]);
ok('敏感数据→local', /"lane": "local"/.test(r.out), r.out);
r = node('arena-budget.js', ['--json', JSON.stringify({needBuild:true, localCpu:{load:0.99, freeCores:1}, quota:{cnbLeftMin:5}})]);
ok('CNB额度不足+本地弱→blocked(退出码2)', r.code===2, r.out);

// 2) 派单（arena 通路，无外部调用）
console.log('[2] 派单');
r = node('arena-dispatch.js', ['--lane','arena','--task','smoke-task-001','--prompt','smoke prompt']);
ok('arena 派单写入 pending', r.code===0 && /smoke-task-001/.test(r.out), r.out);
ok('pending-pull 登记', fs.readFileSync('E:/CNBcool/.cloud-sync/pending-pull.json','utf8').includes('smoke-task-001'));

// 3) 票面落盘（合法 + 非法）
console.log('[3] 票面落盘');
const facesDir='E:/CNBcool/.cloud-sync/arena-faces';
fs.mkdirSync(facesDir,{recursive:true});
const good={taskId:'smoke-face-001',lane:'cloud',mode:'battle',prompt:'smoke',models:[{slot:'A',model:'m1'},{slot:'B',model:'m2'}],winner:'A',revealed:true,voter:'smoke'};
fs.writeFileSync(path.join(facesDir,'..','_smoke_good.json'), JSON.stringify(good));
r = node('arena-face.js', ['--input', path.join(facesDir,'..','_smoke_good.json')]);
ok('合法票面落盘', r.code===0, r.out);
const badf={taskId:'smoke-bad',lane:'A',models:[],winner:'C'};
fs.writeFileSync(path.join(facesDir,'..','_smoke_bad.json'), JSON.stringify(badf));
r = node('arena-face.js', ['--input', path.join(facesDir,'..','_smoke_bad.json')]);
ok('非法票面被拒(退出码2)', r.code===2, r.out);

// 4) 回拉
console.log('[4] 回拉');
r = node('arena-pull.js', ['--lane','arena','--task','smoke-task-001']);
ok('回拉 smoke-task-001（awaiting 或 pulled）', r.code===0, r.out);

// 5) 聚合
console.log('[5] 聚合');
r = node('arena-aggregate.js', ['rank']);
ok('rank 生成', r.code===0, r.out);
ok('rank.json 落盘', fs.existsSync(path.join(OUT,'rank.json')));
r = node('arena-aggregate.js', ['cross']);
ok('cross 生成', r.code===0, r.out);
const crossJ = JSON.parse(fs.readFileSync(path.join(OUT,'cross-verdict.json'),'utf8'));
ok('cross 有判定结论', Array.isArray(crossJ.verdicts) && crossJ.verdicts.length>0);
r = node('arena-aggregate.js', ['budget']);
ok('budget 生成', r.code===0, r.out);

// 6) 反馈
console.log('[6] 反馈');
r = node('arena-feedback.js', []);
ok('feedback.md 生成', r.code===0 && fs.existsSync(path.join(OUT,'feedback.md')), r.out);

// 7) 门禁
console.log('[7] 门禁');
r = node('arena-gate.js', ['--json', JSON.stringify({prompt:'q',face:good,taskId:'t1',anchor_hit:true,cross_verdict:'进主线'})]);
ok('全部门禁通过(退出码0)', r.code===0, r.out);
r = node('arena-gate.js', ['--json', JSON.stringify({prompt:'key=sk-abcdefghijklmnopqrstuvwxyz123456',taskId:'t1',anchor_hit:true})]);
ok('敏感数据硬阻断(退出码2)', r.code===2, r.out);
r = node('arena-gate.js', ['--json', JSON.stringify({prompt:'q',script:'2captcha solve recaptcha',taskId:'t1',anchor_hit:true,cross_verdict:'进主线'})]);
ok('CAPTCHA绕过硬阻断(退出码2)', r.code===2, r.out);

// cleanup temp
try{ fs.unlinkSync(path.join(facesDir,'..','_smoke_good.json')); fs.unlinkSync(path.join(facesDir,'..','_smoke_bad.json')); }catch{}

console.log('== 结果: PASS=' + pass + ' FAIL=' + fail + ' ==');
process.exitCode = fail>0 ? 1 : 0;
