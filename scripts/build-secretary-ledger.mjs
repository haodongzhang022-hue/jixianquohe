// build-secretary-ledger.mjs · 秘书台账：repo ↔ 负责会话/秘书 ↔ relay 卡 ↔ 对齐状态 ↔ 绑定覆盖
import fs from 'node:fs';
const ROOT = 'E:/CNBcool';
const REG = ROOT + '/registry/cnb-repos.json';
const REP = ROOT + '/registry/.fetch-report.json';
const SES = ROOT + '/registry/sessions.json';
const RELAY = ROOT + '/relay';
const FOLD_DIR = 'E:/1shuju/dsh-home/data/secretary/folded';
const OUT = ROOT + '/registry/secretary-ledger.json';
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const reg = read(REG);
let rep = { repos: {} }; try { rep = read(REP); } catch {}
const AUD = ROOT + '/registry/.align-audit.json';
let aud = { repos: [], meta: {} }; try { aud = read(AUD); } catch {}
const audBy = Object.fromEntries((aud.repos || []).map(r => [r.name, r]));
const audMeta = aud.meta || {};
let ses = { sessions: [] }; try { ses = read(SES); } catch {}
const ctrl = (ses.sessions || [])[0] || null;
// relay 卡归属：URL → 文件名前缀 → 跨仓(控制面)
const relayFiles = fs.existsSync(RELAY) ? fs.readdirSync(RELAY).filter(f => f.endsWith('.md') && f !== 'TEMPLATE-接力卡.md') : [];
const relayByRepo = {}; const crossRepo = [];
for (const f of relayFiles) {
  let t = ''; try { t = fs.readFileSync(RELAY + '/' + f, 'utf8'); } catch {}
  const u = t.match(/dongdongxiaozu\/([a-zA-Z0-9_.-]+)/);
  const known = u && reg.repos.some(r => r.name === u[1]);
  const byName = reg.repos.find(r => f.startsWith(r.name + '-') || f.includes('-' + r.name + '-') || f.includes(r.name + '-'));
  if (known) (relayByRepo[u[1]] = relayByRepo[u[1]] || []).push(f);
  else if (byName) (relayByRepo[byName.name] = relayByRepo[byName.name] || []).push(f);
  else crossRepo.push(f);
}
// 秘书绑定覆盖：live 折叠层
let live = 0, bound = 0; const unbound = [];
try {
  for (const f of fs.readdirSync(FOLD_DIR).filter(x => x.endsWith('.json'))) {
    try { const j = JSON.parse(fs.readFileSync(FOLD_DIR + '/' + f, 'utf8')); live++; if (j.secretary_session_id) bound++; else unbound.push(j.conv_id || f); } catch {}
  }
} catch {}
const rows = reg.repos.map(r => {
  const ar = audBy[r.name];
  const fr = (rep.repos || {})[r.name] || {};
  // 唯一事实纪律：align_state 以 registry/.align-audit.json 为正本；审计缺失才回落 fetch-report
  const align_state = ar ? ar.align_state
    : (fr.state === 'ok' ? (String(fr.ahead) === '0' && String(fr.behind) === '0' ? 'aligned' : 'drift') : (fr.state || 'unknown'));
  return {
    repo: r.name, category: r.category || 'undecided', local_path: r.state.local_path,
    cloud_default_branch: r.state.cloud_default_branch,
    align_state,
    ahead: ar ? (ar.ahead ?? null) : (fr.ahead ?? null),
    behind: ar ? (ar.behind ?? null) : (fr.behind ?? null),
    align_state_source: ar ? 'registry/.align-audit.json' : 'registry/.fetch-report.json (fallback)',
    secretary_conv: ctrl ? ctrl.secretary_conv_id : null, session_id: ctrl ? ctrl.session_id : null,
    relay_cards: relayByRepo[r.name] || []
  };
});
const ledger = {
  generated_at: new Date().toISOString(),
  source: 'scripts/build-secretary-ledger.mjs',
  align_truth: {
    primary: 'registry/.align-audit.json',
    audit_generated_at: audMeta.generated_at || null,
    fallback: 'registry/.fetch-report.json',
    note: 'align_state 只认审计正本；fetch-report 仅在审计缺该仓时回落，不再另算一套。'
  },
  policy: {
    pre_allocation: true,
    pre_allocation_note: '人类裁定 IB-0092：分配=预分配，老 session 不强启；对话开启时由其秘书会话自绑。',
    default_secretary_model: 'minimax-m3.1-flash-free',
    binding_scope: '全部 live 折叠层对话'
  },
  control_plane: ctrl ? { conv_id: ctrl.secretary_conv_id, session_id: ctrl.session_id, purpose: ctrl.purpose } : null,
  binding_coverage: { live_conversations: live, with_secretary_session: bound, awaiting_session: unbound.length, awaiting_sample: unbound.slice(0, 10) },
  repo_total: rows.length,
  aligned: rows.filter(x => x.align_state === 'aligned').length,
  drift: rows.filter(x => x.align_state === 'drift').length,
  empty_cloud: rows.filter(x => x.align_state === 'empty_cloud').length,
  unknown: rows.filter(x => x.align_state === 'unknown').length,
  relay_total: relayFiles.length, relay_cross_repo: crossRepo,
  rows
};
fs.writeFileSync(OUT, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
console.log('repos=' + ledger.repo_total + ' aligned=' + ledger.aligned + ' drift=' + ledger.drift + ' unknown=' + ledger.unknown +
  ' | empty=' + ledger.empty_cloud + ' | live=' + live + ' bound=' + bound + ' await=' + unbound.length +
  ' | relay=' + ledger.relay_total + ' cross=' + crossRepo.length + ' mapped=' + Object.keys(relayByRepo).join(','));
