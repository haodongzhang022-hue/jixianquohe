/**
 * arena-pull.js — ARCH_0921 回拉器（v1）
 *
 * 职责：按 taskId 锚点把外部产出**取回本地**（补 G2 增量回拉）。
 * 三条 lane 的回拉：
 *   cnb-issue : 拉该 Issue 的后续评论/状态变化（看 NPC/流水线是否已回话）
 *   cnb-branch: fetch 派单分支，比对与 base 的差异，检出派单产物
 *   arena     : 读取 arena-faces/<taskId>.json 票面（人工投票后由人/浏览器写入）
 *
 * 不变量：只有 pending-pull.json 里有 taskId 的才算交付；无 taskId 的外部变更只观察不交付。
 * 纪律：回拉只取数据、标状态，不判产物对错（那是本地测试/门禁的职责）。
 *
 * 用法：
 *   node arena-pull.js --lane cnb-branch --task <taskId>     # 检出并落 pulls/<taskId>/
 *   node arena-pull.js --lane cnb-issue --task <taskId>
 *   node arena-pull.js --lane arena --task <taskId>         # 聚合已投票票面
 *   node arena-pull.js --sweep                                # 扫所有 dispatched 任务
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = 'E:/CNBcool';
const REG = path.join(ROOT, 'registry', 'cnb-repos.json');
const STATE_DIR = path.join(ROOT, '.cloud-sync');
const PULLS = path.join(STATE_DIR, 'pulls');
const PENDING_PULL = path.join(STATE_DIR, 'pending-pull.json');
const ARENA_FACES = path.join(STATE_DIR, 'arena-faces');
const INBOX = path.join(STATE_DIR, 'inbox.md');
const MIRROR = path.join(ROOT, 'mirror');

function loadReg(){ try{return JSON.parse(fs.readFileSync(REG,'utf8').replace(/^\uFEFF/,''));}catch{return {repos:[]};} }
function loadPending(){ try{const o=JSON.parse(fs.readFileSync(PENDING_PULL,'utf8').replace(/^\uFEFF/,''));return Array.isArray(o)?o:(o.ids||[]);}catch{return [];} }
function savePending(l){ fs.mkdirSync(STATE_DIR,{recursive:true}); fs.writeFileSync(PENDING_PULL, JSON.stringify({ids:l},null,2)); }
function cnb(args){ return execFileSync('cnb', args, {encoding:'utf8', timeout:90000, shell:true}); }
function run(cmd,args,cwd){ return execFileSync(cmd,args,{encoding:'utf8',cwd,timeout:120000}); }
function repoPathOf(reg,name){ const r=(reg.repos||[]).find(x=>x.name===name); return r?(r.path||('dongdongxiaozu/'+name)):('dongdongxiaozu/'+name); }

function findEntry(taskId){ return loadPending().find(x=>x.taskId===taskId); }
function markPulled(taskId, extra){
  const l = loadPending(); const e = l.find(x=>x.taskId===taskId);
  if(!e) return {ok:false, error:'未找到 taskId '+taskId};
  Object.assign(e, {status:'pulled', pulled_at:new Date().toISOString()}, extra||{});
  savePending(l); return {ok:true, taskId, entry:e};
}
function noteInbox(line){
  const stamp = new Date().toLocaleString('zh-CN',{hour12:false});
  fs.appendFileSync(INBOX, '\n## '+stamp+' 回拉\n  - '+line+'\n');
}

// ── cnb-branch 回拉：检出派单分支产物 ──────────────────────────────────
function pullCnbBranch(taskId){
  const e = findEntry(taskId);
  if(!e) return {ok:false, error:'未找到 taskId '+taskId};
  const reg = loadReg();
  const work = path.join(MIRROR, e.repo);
  if(!fs.existsSync(path.join(work,'.git'))) return {ok:false, error:'mirror 不存在: '+work};
  const out = path.join(PULLS, taskId);
  fs.mkdirSync(out, {recursive:true});
  const br = e.anchor; const base = e.base || 'origin/main';
  run('git',['fetch','origin','--prune'],work);
  const remoteRef = 'origin/'+String(br).replace(/^origin\//,'');
  let files=[], commits='0', diff='';
  try{
    commits = run('git',['rev-list','--count', base+'..'+remoteRef],work).trim();
    files = run('git',['diff','--name-only', base+'..'+remoteRef],work).split(/\r?\n/).filter(Boolean);
    diff = run('git',['diff', base+'..'+remoteRef],work);
  }catch(err){ return {ok:false, error:'diff 失败 '+err.message.slice(0,120)}; }
  fs.writeFileSync(path.join(out,'pull.diff'), diff);
  fs.writeFileSync(path.join(out,'meta.json'), JSON.stringify({taskId, lane:'cnb-branch', repo:e.repo, branch:br, base, commits:Number(commits||0), files, pulled_at:new Date().toISOString()},null,2));
  markPulled(taskId, {pulled_files: files.length, pulled_commits: Number(commits||0)});
  noteInbox('['+taskId+'] 分支回拉: '+files.length+' 文件 / '+commits+' 提交');
  return {ok:true, taskId, files: files.length, commits: Number(commits||0), out};
}

// ── cnb-issue 回拉：看是否已回话 ────────────────────────────────────────
function pullCnbIssue(taskId){
  const e = findEntry(taskId);
  if(!e) return {ok:false, error:'未找到 taskId '+taskId};
  const reg = loadReg();
  const repoPath = repoPathOf(reg, e.repo);
  const issueNo = String(e.anchor||'').replace('#','');
  const out = path.join(PULLS, taskId);
  fs.mkdirSync(out, {recursive:true});
  let data=[];
  try{
    const raw = cnb(['issues','list-comments','--repo',repoPath,'--number',issueNo,'-v']);
    const obj = JSON.parse(raw); data = (obj && obj.data) || [];
  }catch(err){ return {ok:false, error:'拉评论失败 '+err.message.slice(0,120)}; }
  fs.writeFileSync(path.join(out,'comments.json'), JSON.stringify(data,null,2));
  markPulled(taskId, {pulled_comments: data.length});
  noteInbox('['+taskId+'] Issue 回拉: '+data.length+' 条评论');
  return {ok:true, taskId, comments: data.length, out};
}

// ── arena 回拉：读票面 ──────────────────────────────────────────────────
function pullArena(taskId){
  const e = findEntry(taskId);
  if(!e) return {ok:false, error:'未找到 taskId '+taskId};
  const facePath = path.join(ARENA_FACES, taskId + '.json');
  if(!fs.existsSync(facePath)){
    // 票面未写 = 人还没投票；不报错，标 awaiting
    return {ok:true, taskId, status:'awaiting_human_vote', pending: e.anchor};
  }
  const face = JSON.parse(fs.readFileSync(facePath,'utf8').replace(/^\uFEFF/,''));
  const out = path.join(PULLS, taskId);
  fs.mkdirSync(out,{recursive:true});
  fs.copyFileSync(facePath, path.join(out,'face.json'));
  markPulled(taskId, {winner: face.winner, voted_at: face.voted_at});
  noteInbox('['+taskId+'] Arena 票面回拉: winner='+face.winner);
  return {ok:true, taskId, winner: face.winner, out};
}

function parseArgs(){ const a=process.argv.slice(2);const o={};for(let i=0;i<a.length;i++){const t=a[i];if(t==='--sweep'){o.sweep=true;continue;}if(t.startsWith('--')){const k=t.slice(2);const v=(a[i+1]&&!a[i+1].startsWith('--'))?a[++i]:true;o[k]=v;}}return o; }

function main(){
  const o = parseArgs();
  if(o.sweep){
    const res = loadPending().filter(e=>e.status==='dispatched').map(e=>{
      if(e.lane==='cnb-branch') return pullCnbBranch(e.taskId);
      if(e.lane==='cnb-issue') return pullCnbIssue(e.taskId);
      if(e.lane==='arena') return pullArena(e.taskId);
      return {ok:false, taskId:e.taskId, error:'未知 lane '+e.lane};
    });
    console.log(JSON.stringify(res,null,2)); return;
  }
  if(o.lane==='cnb-branch') console.log(JSON.stringify(pullCnbBranch(o.task),null,2));
  else if(o.lane==='cnb-issue') console.log(JSON.stringify(pullCnbIssue(o.task),null,2));
  else if(o.lane==='arena') console.log(JSON.stringify(pullArena(o.task),null,2));
  else console.log('用法见文件头；--sweep 批量回拉 dispatched 任务');
}

if(require.main===module){ try{ main(); }catch(e){ console.error('arena-pull FAIL:', e.message); process.exit(1);} }
