/**
 * @dsh-external/cnb-wake — 云端 CNB 任务唤醒守护（daemon-loop）
 * 链路：cnb-sync（计划任务，3min 轮询云端）→ .cloud-sync/inbox.md 增量
 *       → 本插件扫描增量 → 生成工作区接力卡 relay/cloud-issue-<N>.md（0831 语义）
 *       → LLM 可用时转译任务书 → 唤醒日志 .cloud-sync/wake.log
 * 迭代：改 → build → dev_reload_package；沙箱注入，不写入 profile 装配。
 */
import type { Context } from 'cordis'
import type LlmService from '@deepseek-ai/dsh-llm'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import z from 'schemastery'

type AppContext = Context & {
  llm: LlmService
  setInterval(fn: () => void, ms: number): any
}

export const name = "@dsh-external/cnb-wake"
export const inject = ['timer', 'llm']

export interface Config {
  intervalMs: number
  watchFile: string
  relayDir: string
}

export const Config = z.object({
  intervalMs: z.number().min(5000).default(60000),
  watchFile: z.string().default(''),
  relayDir: z.string().default(''),
})

export function apply(ctx: AppContext, config: Config): void {
  const watchFile = config.watchFile || 'E:/CNBcool/.cloud-sync/inbox.md'
  const relayDir = config.relayDir || 'E:/CNBcool/relay'
  const stateDir = dirname(watchFile)
  const offsetFile = join(stateDir, 'consumed.offset')
  const wakeLog = join(stateDir, 'wake.log')
  let cycles = 0
  let llmCalls = 0
  let lastRoute: { provider: string; model: string } | null = null

  const log = (msg: string): void => {
    try {
      mkdirSync(dirname(wakeLog), { recursive: true })
      appendFileSync(wakeLog, '[' + new Date().toISOString() + '] ' + msg + '\n')
    } catch { /* 静默 */ }
  }

  // 观察面：捕获主模型路由
  ctx.on('llm/stream', (options: any, next: any) => {
    lastRoute = { provider: options.provider, model: options.model }
    return next()
  })

  async function translateWithLlm(issueLines: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {}
    if (!lastRoute || !issueLines.length) return out
    llmCalls += 1
    const prompt = '云端新任务（每行 = Issue）：\n' + issueLines.join('\n')
    const sys = '你是本地协作秘书。对每个 Issue 输出一行简述任务书，格式：#编号:任务书(≤50字)。无论如何必须对每个 #都输出。'
    try {
      const stream = ctx.llm.stream({
        provider: lastRoute.provider,
        model: lastRoute.model,
        system: sys,
        messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: prompt.slice(0, 1200) }] })],
        temperature: 0,
        reasoningEffort: ReasoningEffortId('off'),
        maxTokens: 500,
      })
      let text = ''
      const reader = (async () => {
        for await (const chunk of stream) { if (chunk.type === 'text-delta') text += chunk.text }
        return text
      })()
      const done = await Promise.race([reader, new Promise((res) => setTimeout(() => res('__TIMEOUT__'), 15000))])
      if (done === '__TIMEOUT__') return out
      for (const line of (text || '').split('\n')) {
        const m = line.match(/^#?(\d+)\s*[:\uff1a]\s*(.+)/)
        if (m) out[m[1].trim()] = m[2].trim().slice(0, 120)
      }
    } catch { /* LLM 失败用模板兜底 */ }
    return out
  }

  async function processInbox(): Promise<void> {
    if (!existsSync(watchFile)) return
    let offset = 0
    if (existsSync(offsetFile)) {
      offset = parseInt((readFileSync(offsetFile, 'utf8').trim() || '0'), 10) || 0
    }
    const lines = readFileSync(watchFile, 'utf8').split('\n')
    if (lines.length <= offset) return
    const fresh = lines.slice(offset)
    const issueLines = fresh.filter((l) => /^\s+- #\d+ :/.test(l))
    const headers = fresh.filter((l) => /^## /.test(l))
    // 先消费写河流：即便后续处理失败也不重复发卡
    writeFileSync(offsetFile, String(lines.length))
    if (!issueLines.length && !headers.length) return
    const parsed = []
    for (const l of issueLines) {
      const m = l.match(/#(\d+) : (.+)/)
      if (!m) continue
      const rest = m[2]
      parsed.push({
        num: m[1],
        title: rest.split('|')[0].trim(),
        prio: /P0/.test(rest) ? 'P0' : /P1/.test(rest) ? 'P1' : /P2/.test(rest) ? 'P2' : 'P3',
        closed: /closed/.test(rest),
      })
    }
    if (!parsed.length) return
    // 批量一次 LLM 转译（带 15s 超时，失败用模板）
    const briefs = await translateWithLlm(parsed.map((p) => '#' + p.num + ' | ' + p.title + ' | ' + p.prio + (p.closed ? ' | closed' : '')))
    for (const p of parsed) {
      const card = join(relayDir, 'cloud-issue-' + p.num + '.md')
      const url = 'https://cnb.cool/dongdongxiaozu/fenbushijiaohu/-/issues/' + p.num
      const duty = p.closed ? '架构·交付' : (p.prio === 'P0' ? '架构·经理' : '架构·秘书')
      const content = [
        '# 接力卡 · 云端 Issue #' + p.num,
        '',
        '- 标题：' + p.title,
        '- 优先级：' + p.prio,
        '- 云端状态：' + (p.closed ? 'closed' : 'open'),
        '- 来源：' + url,
        '- 本地登记时间：' + new Date().toISOString(),
        '',
        '## 任务书',
        briefs[p.num] || '云端安排任务（' + p.title + '）。本地接单：读取云端 Issue 详情后拆解执行，完成后在云端评论留痕。',
        '',
        '## 接手角色',
        duty,
      ].join('\n')
      const old = existsSync(card) ? readFileSync(card, 'utf8') : ''
      if (old !== content) {
        mkdirSync(relayDir, { recursive: true })
        writeFileSync(card, content)
        log('wake: 接力卡 relay/cloud-issue-' + p.num + '.md（' + p.prio + ' · ' + p.title + '）')
      }
    }
  }

  ctx.setInterval(() => {
    void (async () => {
      cycles += 1
      try { await processInbox() } catch (e) { log('loop error: ' + String(e)) }
    })().catch(() => { /* 忽略 */ })
  }, config.intervalMs)

  ctx.logger?.info?.('[' + "@dsh-external/cnb-wake" + '] 守护启动（每 ' + config.intervalMs + 'ms；inbox=' + watchFile + ' → relay=' + relayDir + '）')
}