/**
 * 新闻 AI 情绪分析服务（云 LLM，OpenAI 兼容 /chat/completions）。
 *
 * 职责：每 5 分钟被主进程调用一次，对「增量」新快讯批量分析其关联标的的
 * 利好/利空倾向，结果落库并返回给主进程推送气泡。
 *
 * 成本与稳定性约束（用户按量付费，必须克制）：
 * 1) 增量去重：已分析过的 newsId 从 DB 读，绝不重复送；
 * 2) 单次上限：一次最多 BATCH_NEWS 条新闻、每条最多 STOCKS_PER_NEWS 只标的，
 *    文本截断到 MAX_TEXT_CHARS，防止一条超长快讯吃掉大量 token；
 * 3) 失败降级：网络/鉴权/解析失败只记日志，返回空数组，绝不影响主流程；
 * 4) 并发保护：上一轮没跑完就跳过本轮，避免定时器堆积。
 *
 * 输出定位是「新闻情绪倾向 + 仅供参考」，不是买卖建议——气泡与面板都标了免责。
 */
import { normalizeLlmSettings, type AiNewsSignal, type LlmSettings, type NewsItem, type NewsResult } from '../../../../packages/shared/src/index.ts'
import type { DataStore } from '../store/DataStore.ts'

export interface LlmNewsDeps {
  store: DataStore
  getNews(): Promise<NewsResult>
  getLlm(): LlmSettings
  /** 可注入的 fetch（测试用），默认全局 fetch */
  fetch?: typeof fetch
  log?: (...a: unknown[]) => void
}

/** 一次最多分析几条新快讯（控制单次 token） */
const BATCH_NEWS = 10
/** 每条新闻最多送几只关联标的 */
const STOCKS_PER_NEWS = 5
/** 标题+摘要截断长度 */
const MAX_TEXT_CHARS = 240
/** 单次 HTTP 超时 */
const TIMEOUT_MS = 30_000
/** 只推送置信度 ≥ 该值的研判（低于此值仅落库不响） */
export const ALERT_MIN_CONFIDENCE = 60

/** 模型返回的单条研判（解析后校验过的形状） */
export interface ParsedVerdict {
  secId: string
  direction: 'up' | 'down' | 'flat'
  confidence: number
  reason: string
}

/**
 * 把 LLM 的 JSON 文本解析成研判数组。导出纯函数便于单测。
 * 容错：剥 ```json 代码围栏、截取第一个 [..] 数组、丢弃非法方向/越界置信度/非字符串理由。
 */
export function parseVerdicts(text: string, knownIds: Set<string>): ParsedVerdict[] {
  if (!text || typeof text !== 'string') return []
  let s = text.trim()
  // 去掉模型常见的 ```json ... ``` 包裹
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = fence[1].trim()
  // 截取第一个 [ 到最后一个 ]（模型有时前后带解释文字）
  const start = s.indexOf('[')
  const end = s.lastIndexOf(']')
  if (start < 0 || end <= start) return []
  let arr: unknown
  try { arr = JSON.parse(s.slice(start, end + 1)) } catch { return [] }
  if (!Array.isArray(arr)) return []

  const out: ParsedVerdict[] = []
  const seen = new Set<string>()
  for (const row of arr) {
    if (!row || typeof row !== 'object') continue
    const r = row as Record<string, unknown>
    const secId = typeof r.secId === 'string' ? r.secId.trim() : ''
    if (!knownIds.has(secId) || seen.has(secId)) continue
    const direction = r.direction === 'up' || r.direction === 'down' || r.direction === 'flat'
      ? r.direction : null
    if (!direction) continue
    const rawConf = typeof r.confidence === 'number' ? r.confidence : Number(r.confidence)
    const confidence = Number.isFinite(rawConf) ? Math.max(0, Math.min(100, Math.round(rawConf))) : 0
    const reason = typeof r.reason === 'string' ? r.reason.trim().slice(0, 120) : ''
    seen.add(secId)
    out.push({ secId, direction, confidence, reason })
  }
  return out
}

/** 构造给模型的 user prompt：只给必要字段，明确输出 JSON 约束与免责口径 */
export function buildPrompt(items: NewsItem[]): string {
  const lines = items.map((n, i) => {
    const text = `${n.title}${n.summary ? '：' + n.summary : ''}`.slice(0, MAX_TEXT_CHARS)
    const stocks = n.stocks.slice(0, STOCKS_PER_NEWS).map((s) => `"${s.id}"(${s.name})`).join('、')
    return `${i + 1}. [新闻${n.id}] ${text}\n   关联标的：${stocks || '无'}`
  }).join('\n')

  return [
    '你是A股新闻情绪分析助手。下面每条快讯列出了关联股票/ETF及其 secId。',
    '请判断每条新闻对每个关联标的是「利好(up)」「利空(down)」还是「无明显影响(flat)」，并给出 0-100 置信度和一句话理由。',
    '只基于新闻文字本身做情绪判断，不要编造新闻里没有的事实，不要给买卖建议。',
    '严格只输出一个 JSON 数组，不要任何解释文字或代码围栏。格式：',
    '[{"secId":"0.000001","direction":"up","confidence":75,"reason":"新闻提到公司订单增长，偏利好"}]',
    '每条新闻每只标的只输出一次；没有关联标的的新闻跳过。',
    '',
    '新闻列表：',
    lines,
  ].join('\n')
}

/** OpenAI 兼容 /chat/completions 返回中取 content 文本 */
export function extractContent(json: unknown): string {
  if (!json || typeof json !== 'object') return ''
  const choices = (json as { choices?: unknown }).choices
  if (!Array.isArray(choices) || !choices[0]) return ''
  const msg = (choices[0] as { message?: { content?: unknown } }).message
  if (!msg) return ''
  return typeof msg.content === 'string' ? msg.content : ''
}

/**
 * 把服务商的 HTTP 错误转成用户能直接照做的中文提示。
 * 典型场景：DeepSeek 400 ——「The supported API model names are deepseek-flash or deepseek-v4-pro」，
 * 原文里其实已经告诉了可用模型名，直接展示出来比让用户猜强得多。
 */
export function friendlyHttpError(status: number, detail: string): string {
  let msg = (detail || '').trim()
  try {
    const j = JSON.parse(msg) as { error?: { message?: string }; message?: string }
    msg = String(j.error?.message ?? j.message ?? msg).trim()
  } catch { /* 非 JSON 原文照用 */ }
  const models = msg.match(/supported API model names are\s+([^\n}]+)/i)
  if (models) {
    return `模型名无效，服务端支持：${models[1].trim().replace(/\s+or\s+/gi, ' / ')}`
  }
  if (status === 401) return 'API Key 无效或已失效（HTTP 401）'
  // 403 的来源主要有两种：Key 没权限，或地址少了 /v1 被网关/Cloudflare 直接挡掉。
  // 原始响应常是一大段 HTML，抽 <title> 就够定位，不必把整页塞给用户。
  if (status === 403) {
    const title = msg.match(/<title>([^<]{1,60})<\/title>/i)?.[1]?.trim()
    return `无权限或接口路径不对（HTTP 403${title ? '；' + title : ''}），请确认 Key 有效、接口地址是否需要带 /v1`
  }
  if (status === 402) return '账户余额不足，请充值（HTTP 402）'
  if (status === 429) return '请求过于频繁，请稍后再试（HTTP 429）'
  return `HTTP ${status} ${msg.slice(0, 160)}`
}

/** 带 HTTP 状态码的请求错误：路径回退要按状态码判断，不能靠文案匹配 */
export class LlmHttpError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'LlmHttpError'
    this.status = status
  }
}

export class LlmNewsService {
  private running = false
  private deps: LlmNewsDeps
  // 不用 TS 参数属性：项目单测走 node --experimental-strip-types
  constructor(deps: LlmNewsDeps) { this.deps = deps }

  /** 测试连通性：用当前配置发一句极短请求 */
  async testConnection(): Promise<{ ok: boolean; message: string }> {
    const llm = normalizeLlmSettings(this.deps.getLlm())
    if (!llm.apiKey.trim()) return { ok: false, message: '尚未填写 API Key' }
    if (!llm.baseUrl.trim()) return { ok: false, message: '尚未填写 Base URL' }
    try {
      const text = await this.chat(llm, '请只回复两个字：正常', 16)
      return { ok: true, message: text.trim().slice(0, 60) || '连接成功' }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  /**
   * 跑一轮增量分析。返回本轮新研判（已落库）。
   * 调用方负责判断开关/时段；这里只关心「有 key、有新新闻、没在跑」。
   */
  async analyze(): Promise<AiNewsSignal[]> {
    if (this.running) return []
    const llm = normalizeLlmSettings(this.deps.getLlm())
    if (!llm.enabled || !llm.apiKey.trim() || !llm.baseUrl.trim()) return []

    let result: NewsResult
    try { result = await this.deps.getNews() } catch (e) {
      this.deps.log?.('[ai-news] 新闻拉取失败:', e)
      return []
    }
    const analyzed = this.deps.store.analyzedNewsIds()
    const fresh = result.items
      .filter((n) => !analyzed.has(n.id) && n.stocks.length > 0)
      .slice(0, BATCH_NEWS)
    if (!fresh.length) return []

    this.running = true
    try {
      const text = await this.chat(llm, buildPrompt(fresh), 900)
      // 只有所有新闻都标记已分析，下一轮才不会重复送；解析失败也标记，避免坏新闻反复烧钱
      const knownIds = new Set(fresh.flatMap((n) => n.stocks.map((s) => s.id)))
      const verdicts = parseVerdicts(text, knownIds)
      const bySec = new Map<string, { name: string; news: NewsItem }>()
      for (const n of fresh) for (const s of n.stocks) {
        if (!bySec.has(s.id)) bySec.set(s.id, { name: s.name, news: n })
      }

      const out: AiNewsSignal[] = []
      for (const v of verdicts) {
        const hit = bySec.get(v.secId)
        if (!hit) continue
        try {
          const sig = this.deps.store.insertAiNewsSignal({
            secId: v.secId, secName: hit.name, newsId: hit.news.id, newsTitle: hit.news.title,
            direction: v.direction, confidence: v.confidence, reason: v.reason,
            model: llm.model, triggeredAt: new Date().toISOString(),
          })
          out.push(sig)
        } catch (e) { this.deps.log?.('[ai-news] 落库失败:', v.secId, e) }
      }
      for (const n of fresh) {
        try { this.deps.store.markNewsAnalyzed(n.id) } catch { /* 标记失败下次会重试，可接受 */ }
      }
      this.deps.log?.(`[ai-news] 分析 ${fresh.length} 条新闻 → ${out.length} 条研判`)
      return out
    } catch (e) {
      // 失败不标记：下一轮重试（但 running 保护避免同一时刻堆积）
      this.deps.log?.('[ai-news] 分析失败:', e instanceof Error ? e.message : e)
      return []
    } finally {
      this.running = false
    }
  }

  /** 调一次 OpenAI 兼容 chat 接口，返回 content 文本 */
  private async chat(llm: LlmSettings, userText: string, maxTokens: number): Promise<string> {
    const base = llm.baseUrl.replace(/\/+$/, '')
    // 用户可能填 Base URL、带 /v1 的地址，也可能直接填完整 endpoint，三种都接受
    const hasEndpoint = /\/chat\/completions$/i.test(base)
    const root = hasEndpoint ? base.replace(/\/chat\/completions$/i, '') : base
    const primary = hasEndpoint ? base : base + '/chat/completions'
    // 不少中转网关只认 /v1/chat/completions，只填域名会撞 Cloudflare 403。
    // 这里在明显是路径问题时自动补一次 /v1 重试，省得用户自己猜。
    const fallback = /\/v1$/i.test(root) ? null : root + '/v1/chat/completions'
    try {
      return await this.post(primary, llm, userText, maxTokens)
    } catch (e) {
      const status = (e as { status?: number }).status
      // 只在"路径不对"这类错误上重试；鉴权/限流/超时重试没有意义
      const pathIssue = status === 403 || status === 404
        || (e instanceof Error && e.message.includes('响应中没有 content'))
      if (!fallback || !pathIssue) throw e
      this.deps.log?.(`[ai-news] HTTP ${status ?? '?'} @ ${primary}，改用 /v1 路径重试`)
      return await this.post(fallback, llm, userText, maxTokens)
    }
  }

  /** 发一次请求；URL 与请求体分离，便于 chat() 做路径回退 */
  private async post(url: string, llm: LlmSettings, userText: string, maxTokens: number): Promise<string> {
    const doFetch = this.deps.fetch ?? fetch
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.apiKey}` },
        body: JSON.stringify({
          model: llm.model,
          messages: [
            { role: 'user', content: userText },
          ],
          max_tokens: maxTokens,
          temperature: 0.2,
          // DeepSeek V4 默认开启 thinking：会拖慢响应、多烧 token，且reasoning
          // 可能挤占 content 导致 JSON 解析失败。这里显式关闭（其它兼容服务不带该字段）。
          ...(llm.baseUrl.toLowerCase().includes('api.deepseek.com') ? { thinking: { type: 'disabled' } } : {}),
        }),
        signal: ctrl.signal,
      })
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        throw new LlmHttpError(friendlyHttpError(res.status, detail), res.status)
      }
      const json = await res.json()
      const content = extractContent(json)
      if (!content) throw new Error('响应中没有 content')
      return content
    } finally {
      clearTimeout(timer)
    }
  }
}
