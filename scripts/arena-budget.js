/**
 * arena-budget.js — ARCH_0921 额度预算 + 路由判定器（v1）
 *
 * 职责：把「额度预算是一等公民」和「CPU 不够就外派」变成确定性规则（G5）。
 * 模型不参与判定：只提供任务描述，本脚本按矩阵输出 lane 与降级链。
 *
 * 判定输入（JSON 或 CLI）：
 *   { sensitive: bool, needBuild: bool, needFrontierProbe: bool, needRegression: bool,
 *     localCpu: {load:0-1, freeCores:int}, quota: {arenaLeft:int, cnbLeftMin:int} }
 *
 * 判定输出：{ lane, reason, degrade_chain, blocked }
 *   lane ∈ local | arena | fastchat | cnb
 *
 * 降级链（规则固定，不询问模型）：
 *   arena → fastchat → cnb → local；全部不可用 → blocked=true（写断点，不得假装完成）
 */
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  quota: { arenaLeft: 20, cnbLeftMin: 60 },
  arenaThreshold: 3,        // arena 剩余票面额度低于此值触发降级
  cnbThresholdMin: 15,      // cnb 剩余构建分钟低于此值触发降级
  localCpuHighLoad: 0.85,   // 本地 CPU 负载高于此值认为「本地算力不足」
  localFreeCoresLow: 2      // 本地空闲核少于此值认为「本地算力不足」
};

function localCpuLoad(){
  try {
    const cpus = require('node:os').cpus();
    const idle = cpus.reduce((a,c)=>a+(c.times.idle||0),0);
    const total = cpus.reduce((a,c)=>a+Object.values(c.times).reduce((x,y)=>x+y,0),0);
    return total ? 1 - idle/total : 0;
  } catch { return null; }
}

function decide(input, opts){
  const o = Object.assign({}, DEFAULTS, opts||{});
  const i = input||{};
  const quota = Object.assign({}, DEFAULTS.quota, i.quota||{});
  const cpu = i.localCpu || {};
  const load = (cpu.load!=null) ? cpu.load : localCpuLoad();
  const freeCores = cpu.freeCores;
  const localWeak = (load!=null && load>o.localCpuHighLoad) || (freeCores!=null && freeCores<o.localFreeCoresLow);

  const chain = ['arena','fastchat','cnb','local'];
  const reasons = [];
  let lane = null;

  // 规则 1：敏感数据 → 强制本地（永不外送）
  if(i.sensitive){ lane='local'; reasons.push('sensitive=1 → 强制本地（禁止出网）'); }
  // 规则 2：额度预算（先于去向）——A 侧额度耗尽时按降级链下探，而非留空
  else if(i.needFrontierProbe && quota.arenaLeft!=null && quota.arenaLeft<o.arenaThreshold){
    reasons.push('arena 额度 '+quota.arenaLeft+' < 阈值 '+o.arenaThreshold+' → A侧不可用，降级');
    if(localWeak){ lane='blocked'; reasons.push('降级目标需本地算力但本地不足 → blocked'); }
    else { lane='fastchat'; reasons.push('降级到 B侧本地对打（保留回归价值，放弃前沿模型额度）'); }
  }
  // 规则 3：探知前沿模型能力 → A 侧（需额度）
  else if(i.needFrontierProbe){ lane='arena'; reasons.push('needFrontierProbe → A侧盲测前沿模型'); }
  // 规则 4：重 CPU 构建 → CNB
  else if(i.needBuild){
    if(quota.cnbLeftMin!=null && quota.cnbLeftMin<o.cnbThresholdMin){
      reasons.push('cnb 剩余 '+quota.cnbLeftMin+'min < '+o.cnbThresholdMin+' → CNB额度不足');
      lane = localWeak ? 'blocked' : 'local';
      if(localWeak) reasons.push('本地算力不足且CNB额度不足 → blocked');
    } else {
      lane='cnb'; reasons.push('needBuild → CNB云构建');
      if(localWeak) reasons.push('本地算力不足（load='+load+'），正是外派理由');
    }
  }
  // 规则 5：可重复回归 → B 侧本地
  else if(i.needRegression){ lane='fastchat'; reasons.push('needRegression → B侧本地对打（可进CI门禁）'); }
  // 规则 6：兜底本地
  else { lane='local'; reasons.push('兜底 → 本地 DSH 直做'); }

  return {
    lane, reasons, degrade_chain: chain,
    blocked: lane==='blocked',
    local_weak: !!localWeak, local_load: load, local_free_cores: freeCores,
    quota
  };
}

function parseArgs(){
  const a=process.argv.slice(2);const o={};
  for(let i=0;i<a.length;i++){ const t=a[i]; if(t.startsWith('--')){ const k=t.slice(2); const v=(a[i+1]&&!a[i+1].startsWith('--'))?a[++i]:true; o[k]=v; } }
  if(o.input){ o.decoded = JSON.parse(fs.readFileSync(o.input,'utf8')); }
  return o;
}

function main(){
  const o=parseArgs();
  let input=o.decoded||{};
  if(!o.decoded && (o.json||'{}')!=='{}'){ try{ input=JSON.parse(o.json); }catch{} }
  // CLI 布尔开关
  for(const k of ['sensitive','needBuild','needFrontierProbe','needRegression']) if(o[k]) input[k]=true;
  const r = decide(input, {});
  console.log(JSON.stringify(r,null,2));
  if(r.blocked) process.exitCode = 2;   // blocked 用退出码 2 表达，供编排器识别
}
if(require.main===module){ try{ main(); }catch(e){ console.error('arena-budget FAIL:', e.message); process.exit(1);} }
