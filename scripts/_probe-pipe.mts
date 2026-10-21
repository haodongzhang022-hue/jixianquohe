import { apply } from 'file:///E:/1shuju/dsh-prod-src/dsh-external/dsh-arena-external/src/index.ts'
const reg: Record<string, any> = {}
;(apply as any)({ tools: { register: function (t: any) { reg[t.name] = t } } }, { cnbAvailable: false })
console.log('TOOLS=' + Object.keys(reg).length + ' ' + Object.keys(reg).join(','))
async function call(n: string, a: any) { try { return await reg[n].execute(a, {} as any) } catch (e: any) { return { ERROR: String(e && e.message || e) } } }
const bad = await call('arena_pipeline', { action: 'prepare' })
console.log('prepare 缺 file -> ok=' + bad.ok + ' err=' + bad.error)
const st = await call('arena_pipeline', { action: 'status' })
console.log('status ok=' + st.ok + ' rank_all=' + (st.rank && st.rank.all ? st.rank.all.length : 'n/a') + ' verdicts=' + (st.cross && st.cross.verdicts ? st.cross.verdicts.length : 'n/a'))
const pr = await call('arena_pipeline', { action: 'process' })
console.log('process 缺 batch -> ok=' + pr.ok + ' err=' + pr.error)