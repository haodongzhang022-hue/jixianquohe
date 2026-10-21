/**
 * arena-aggregate.js — ARCH_0921 本地聚合器（v1）
 *
 * 职责：把回拉回来的票面/产物**在本地聚合成结论**（G3）。核心纪律：
 *   外部给分只是参考，本地**重算** Bradley-Terry 积分，绝不直接采信外部评分。
 *
 * 三个功能：
 *   rank    : 从多张 Arena 票面算本地榜（成对比较 → BT 评分迭代求解）
 *   cross   : A票面(云端)×B票面(本地) 交叉判定谁能进主线（确定性规则）
 *   budget  : 额度/任务面统计（外部剩余、降级建议）
 *
 * 票面格式 arena-faces/<taskId>.json：
 *   { taskId, prompt, models:[{slot:'A',model:'xxx'},{slot:'B',model:'yyy'}], winner:'A'|'B'|'tie',
 *     votes:{a:b, b:a, tie:n}, voted_at, lane:'A'|'B' }
 *   lane='A' = 云端 arena.ai 票面；lane='B' = 本地 FastChat 票面。
 *
 * 用法：node arena-aggregate.js rank | cross | budget
 */
const fs = require('node:fs');
const path = require('node:path');

const STATE_DIR = 'E:/CNBcool/.cloud-sync';
const FACES = path.join(STATE_DIR, 'arena-faces');
const PENDING_PULL = path.join(STATE_DIR, 'pending-pull.json');
const OUT_DIR = 'E:/1shuju/dsh-home/ops/arena-external-0921';

function loadFaces(){
  if(!fs.existsSync(FACES)) return [];
  const out=[];
  for(const f of fs.readdirSync(FACES)){
    if(!f.endsWith('.json')) continue;
    const p=path.join(FACES,f);
    try{ const o=JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,'')); if(o && o.models) out.push(o); }catch{}
  }
  return out;
}

// ── Bradley-Terry 评分（本地重算，迭代拟合）────────────────────────────
function btScores(matchups, iters=200){
  // matchups: [{win:'modelA', lose:'modelB', n:次数}]
  const models = new Set();
  for(const m of matchups){ models.add(m.win); models.add(m.lose); }
  const names=[...models];
  const winCount={}, loseCount={};
  for(const m of matchups){ winCount[m.win]=(winCount[m.win]||0)+m.n; loseCount[m.lose]=(loseCount[m.lose]||0)+m.n; }
  // 非对称初值：按实际胜/负播种。若从全 0 起步，同步 Jacobi 迭代会停在
  // 对称不动点（p 恒为 0.5，log(1)=0），所有模型积分全 0。
  const s = {};
  for(const n of names){ s[n] = Math.log(((winCount[n]||0)+0.5)/((loseCount[n]||0)+0.5)); }
  // 阻尼 MM 迭代：全步长同步 Jacobi 会在 BT 上振荡塌缩到 0（实测每轮 ~1/9 衰减，
  // 永不收敛到最优解）。改为渐进阻尼 + 早停，保证单调收敛。
  const RATE = 0.35;
  let prevErr = Infinity;
  for(let it=0;it<iters;it++){
    const next = {};
    for(const n of names){
      let expWins=0, games=0;
      for(const m of matchups){
        if(m.win!==n && m.lose!==n) continue;
        const pWin = 1/(1+Math.exp(-(s[m.win]-s[m.lose])));
        expWins += m.n * pWin;
        games += m.n;
      }
      if(games===0){ next[n]=s[n]; continue; }
      const v = Math.log((expWins+0.5)/(games-expWins+0.5));
      next[n] = isFinite(v) ? v : s[n];
    }
    // 质心归零（评分只关心相对差）后按 RATE 阻尼
    const m2 = names.reduce((a,n)=>a+next[n],0)/names.length;
    let err = 0;
    for(const n of names){
      const target = next[n] - m2;
      err += Math.abs(target - s[n]);
      s[n] = s[n] + RATE * (target - s[n]);
    }
    if(err < 1e-8 || err > prevErr * 0.999) break; // 收敛或不再改善即停
    prevErr = err;
  }
  // BT 参数只有相对差有意义（整体平移/缩放不可辨识），故按均值归零、按标准差归一，
  // 固定到 sd=1 的规范形式后再换算分制——否则阻尼会把 s 压到 1e-9 尺度，
  // 原始值全显示为 0 而标准化分制仍有差异。
  const vals = names.map(n=>s[n]);
  const mean = vals.reduce((a,b)=>a+b,0)/(vals.length||1);
  let sd = Math.sqrt(vals.reduce((a,b)=>a+(b-mean)**2,0)/(vals.length||1)) || 0;
  if(!(sd>1e-9)) sd = 1;
  const norm = Object.fromEntries(names.map(n=>[n,(s[n]-mean)/sd]));
  const out = names.map(n=>({model:n, bt_raw:+norm[n].toFixed(4), score: Math.round(1000 + norm[n]*100)})).sort((a,b)=>b.bt_raw-a.bt_raw);
  return out;
}

// lane 语义：'cloud' = 云端 arena.ai 票面；'local' = 本地 FastChat 票面。
// 注意：票面里的 models[].slot 用 'A'/'B' 表示左右两路，与 lane 无关，二者不可混用。
function laneOf(f){
  const l = String(f.lane||'').toLowerCase();
  if(l==='b'||l==='local'||l==='fastchat') return 'local';
  if(l==='a'||l==='cloud'||l==='arena') return 'cloud';
  return l||'unknown';
}
function facesToMatchups(faces, laneFilter){
  const ms = laneFilter ? faces.filter(f=>laneOf(f)===laneFilter) : faces;
  const tally = {};
  for(const f of ms){
    if(f.winner==='tie') continue;
    const A=(f.models||[]).find(m=>m.slot==='A'), B=(f.models||[]).find(m=>m.slot==='B');
    if(!A||!B) continue;
    const win  = f.winner==='A' ? A.model : B.model;
    const lose = f.winner==='A' ? B.model : A.model;
    const key = win+'>>>'+lose;
    tally[key] = (tally[key]||0) + (f.vote_weight || 1);
  }
  return Object.entries(tally).map(([k,n])=>{ const [win,lose]=k.split('>>>'); return {win,lose,n}; });
}

// ── 功能1: 本地榜 ──────────────────────────────────────────────────────
function rank(){
  const faces = loadFaces();
  const all = facesToMatchups(faces, null);
  const laneA = facesToMatchups(faces, 'cloud');
  const laneB = facesToMatchups(faces, 'local');
  const result = {
    generated_at: new Date().toISOString(),
    total_faces: faces.length,
    all: all.length ? btScores(all) : [],
    laneA_cloud: laneA.length ? btScores(laneA) : [],
    laneB_local: laneB.length ? btScores(laneB) : [],
    note: 'BT 积分为本地重算（Bradley-Terry 迭代拟合），不采信外部评分。'
  };
  fs.mkdirSync(OUT_DIR,{recursive:true});
  fs.writeFileSync(path.join(OUT_DIR,'rank.json'), JSON.stringify(result,null,2));
  return result;
}

// ── 功能2: 交叉判定（确定性规则，模型不参与）───────────────────────────
function cross(){
  const faces = loadFaces();
  // 按 (lane, 对局中的某个模型) 归并胜负
  const byModel = {}; // model -> {cloud:{w,l}, local:{w,l}}
  for(const f of faces){
    if(f.winner==='tie') continue;
    const A=(f.models||[]).find(m=>m.slot==='A'), B=(f.models||[]).find(m=>m.slot==='B');
    if(!A||!B) continue;
    const winModel = f.winner==='A'?A.model:B.model;
    const loseModel = f.winner==='A'?B.model:A.model;
    const lane = laneOf(f);
    if(lane!=='cloud' && lane!=='local') continue;
    for(const m of [winModel, loseModel]){ byModel[m] = byModel[m] || {cloud:{w:0,l:0}, local:{w:0,l:0}}; }
    byModel[winModel][lane].w++;
    byModel[loseModel][lane].l++;
  }
  const verdicts = Object.entries(byModel).map(([model,rec])=>{
    const aw=rec.cloud.w, al=rec.cloud.l, bw=rec.local.w, bl=rec.local.l;
    // 「有无票面」与「胜负方向」是两个独立维度，不能混判
    const aTested = (aw+al) > 0;   // 云端是否测过
    const bTested = (bw+bl) > 0;   // 本地是否测过
    // 三态而非二态：胜 / 负 / 平（w==l）。二态判定会把「平」误落到 else 当成「负」。
    const dir = (w,l) => w>l ? 'win' : (l>w ? 'lose' : 'tie');
    const a = dir(aw,al), b = dir(bw,bl);
    let verdict, reason;
    if(aTested && bTested){
      if(a==='win' && b==='win'){ verdict='进主线'; reason='A胜×B胜'; }
      else if(a==='lose' && b==='win'){ verdict='退选'; reason='A负×B胜（云端弱本地强）'; }
      else if(a==='lose' && b==='lose'){ verdict='淘汰'; reason='A负×B负'; }
      else if(a==='win' && b==='lose'){ verdict='观察池'; reason='A胜×B负（缺本地复现）'; }
      else if(a==='win' && b==='tie'){ verdict='观察池'; reason='A胜×B平（本地未定论）'; }
      else if(a==='lose' && b==='tie'){ verdict='观察池'; reason='A负×B平（云端弱但本地未定论）'; }
      else { verdict='观察池'; reason='A平×B平（双侧均未定论）'; }
    } else if(aTested && !bTested){
      if(a==='win'){ verdict='观察池'; reason='A胜×B未测（禁进主线）'; }
      else { verdict='未测'; reason='A非胜×B未测'; }
    } else if(!aTested && bTested){
      if(b==='win'){ verdict='进主线'; reason='A未测×B胜（本地优先/高敏）'; }
      else { verdict='观察池'; reason='A未测×B非胜'; }
    } else {
      verdict='未测'; reason='双侧均无票面';
    }
    return {model, verdict, reason, cloud:{tested:aTested,w:aw,l:al}, local:{tested:bTested,w:bw,l:bl}};
  });
  const result = {generated_at:new Date().toISOString(), total_faces:faces.length, verdicts};
  fs.mkdirSync(OUT_DIR,{recursive:true});
  fs.writeFileSync(path.join(OUT_DIR,'cross-verdict.json'), JSON.stringify(result,null,2));
  return result;
}

// ── 功能3: 额度/任务面统计 ────────────────────────────────────────────
function budget(){
  let pending=[];
  try{ const o=JSON.parse(fs.readFileSync(PENDING_PULL,'utf8')); pending=o.ids||o||[]; }catch{}
  const byStatus={},byLane={};
  for(const e of pending){ byStatus[e.status]=(byStatus[e.status]||0)+1; byLane[e.lane]=(byLane[e.lane]||0)+1; }
  const result={generated_at:new Date().toISOString(), total:pending.length, by_status:byStatus, by_lane:byLane,
    degrade_suggestion: (byLane.arena>=3) ? 'A侧面数偏多，考虑降级 B侧/本地' : '额度正常'};
  fs.mkdirSync(OUT_DIR,{recursive:true});
  fs.writeFileSync(path.join(OUT_DIR,'budget.json'), JSON.stringify(result,null,2));
  return result;
}

function main(){
  const cmd = process.argv[2] || 'rank';
  if(cmd==='rank') console.log(JSON.stringify(rank(),null,2));
  else if(cmd==='cross') console.log(JSON.stringify(cross(),null,2));
  else if(cmd==='budget') console.log(JSON.stringify(budget(),null,2));
  else console.log('用法: rank | cross | budget');
}
if(require.main===module){ try{ main(); }catch(e){ console.error('arena-aggregate FAIL:', e.message); process.exit(1);} }
