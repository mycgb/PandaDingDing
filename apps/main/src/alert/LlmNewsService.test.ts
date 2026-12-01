import test from 'node:test'
import assert from 'node:assert/strict'
import { parseVerdicts, buildPrompt, extractContent, LlmNewsService, ALERT_MIN_CONFIDENCE, friendlyHttpError } from './LlmNewsService.ts'
import { normalizeLlmSettings } from '../../../../packages/shared/src/index.ts'
import type { NewsItem, LlmSettings, NewsResult } from '../../../../packages/shared/src/index.ts'

const known = new Set(['0.000001', '1.600519', '0.300750'])

test('parseVerdicts: 标准 JSON 数组', () => {
  const text = '[{"secId":"0.000001","direction":"up","confidence":85,"reason":"订单增长"}]'
  const v = parseVerdicts(text, known)
  assert.equal(v.length, 1)
  assert.equal(v[0].secId, '0.000001')
  assert.equal(v[0].direction, 'up')
  assert.equal(v[0].confidence, 85)
})

test('parseVerdicts: 剥代码围栏与前后解释文字', () => {
  const text = '分析结果如下：\n```json\n[{"secId":"1.600519","direction":"down","confidence":70,"reason":"业绩不及预期"}]\n```\n以上仅供参考'
  const v = parseVerdicts(text, known)
  assert.equal(v.length, 1)
  assert.equal(v[0].direction, 'down')
})

test('parseVerdicts: 丢弃未知 secId / 非法方向 / 越界置信度', () => {
  const text = JSON.stringify([
    { secId: '9.999999', direction: 'up', confidence: 80, reason: '未知' },
    { secId: '0.000001', direction: 'sideways', confidence: 80, reason: '非法方向' },
    { secId: '1.600519', direction: 'flat', confidence: 999, reason: '越界' },
    { secId: '0.300750', direction: 'up', confidence: -5, reason: '负数' },
  ])
  const v = parseVerdicts(text, known)
  assert.equal(v.length, 2)
  assert.equal(v[0].secId, '1.600519')
  assert.equal(v[0].confidence, 100)
  assert.equal(v[1].confidence, 0)
})

test('parseVerdicts: 重复 secId 只取第一条', () => {
  const text = JSON.stringify([
    { secId: '0.000001', direction: 'up', confidence: 80, reason: '一' },
    { secId: '0.000001', direction: 'down', confidence: 90, reason: '二' },
  ])
  const v = parseVerdicts(text, known)
  assert.equal(v.length, 1)
  assert.equal(v[0].reason, '一')
})

test('parseVerdicts: 非 JSON / 空串返回空', () => {
  assert.equal(parseVerdicts('', known).length, 0)
  assert.equal(parseVerdicts('抱歉我无法分析', known).length, 0)
  assert.equal(parseVerdicts('{"secId":"0.000001"}', known).length, 0)
})

test('extractContent: 取 choices[0].message.content', () => {
  assert.equal(extractContent({ choices: [{ message: { content: 'hello' } }] }), 'hello')
  assert.equal(extractContent({ choices: [] }), '')
  assert.equal(extractContent(null), '')
})

test('buildPrompt: 截断超长文本并带 secId', () => {
  const n: NewsItem = {
    id: 'x1', title: '标题'.repeat(200), summary: '摘要'.repeat(200), time: '',
    stocks: [{ id: '0.000001', name: '平安银行' }], url: '',
  }
  const p = buildPrompt([n])
  assert.ok(p.includes('0.000001'))
  assert.ok(p.includes('JSON'))
  assert.ok(p.length < 2000, 'prompt 应被截断，不能无限长')
})

test('ALERT_MIN_CONFIDENCE: 阈值在合理区间', () => {
  assert.ok(ALERT_MIN_CONFIDENCE >= 50 && ALERT_MIN_CONFIDENCE <= 90)
})

test('LlmNewsService: 未启用/无 key 时 analyze 不发请求', async () => {
  let called = 0
  const svc = new LlmNewsService({
    store: {} as never,
    getNews: async () => ({ items: [], fetchedAt: 0, stale: false }),
    getLlm: () => ({ ...DEFAULT_LLM_TEST, enabled: false }),
    fetch: (async () => { called++; throw new Error('should not call') }) as never,
  })
  const out = await svc.analyze()
  assert.equal(called, 0)
  assert.equal(out.length, 0)
})

test('LlmNewsService: 增量只分析新新闻并落库', async () => {
  const analyzed = new Set<string>()
  const inserted: { secId: string; direction: string }[] = []
  const news: NewsItem[] = [
    { id: 'n1', title: '利好新闻', summary: '', time: '', stocks: [{ id: '0.000001', name: '平安银行' }], url: '' },
    { id: 'n2', title: '利空新闻', summary: '', time: '', stocks: [{ id: '1.600519', name: '贵州茅台' }], url: '' },
  ]
  analyzed.add('n2') // n2 已分析过，应跳过
  const svc = new LlmNewsService({
    store: {
      analyzedNewsIds: () => new Set(analyzed),
      markNewsAnalyzed: (id: string) => { analyzed.add(id) },
      insertAiNewsSignal: (s: never) => { inserted.push(s as never); return { ...(s as object), id: 1 } as never },
    } as never,
    getNews: async (): Promise<NewsResult> => ({ items: news, fetchedAt: Date.now(), stale: false }),
    getLlm: () => DEFAULT_LLM_TEST,
    fetch: (async (_url: string, init: { body?: string }) => {
      const body = JSON.parse((init.body as string) ?? '{}') as { messages: { content: string }[] }
      const prompt = body.messages[0].content
      // prompt 里只应出现 n1 的标的，n2 已被增量过滤
      assert.ok(prompt.includes('0.000001'))
      assert.ok(!prompt.includes('1.600519'))
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: '[{"secId":"0.000001","direction":"up","confidence":88,"reason":"偏利好"}]' } }] }),
      }
    }) as never,
  })
  const out = await svc.analyze()
  assert.equal(out.length, 1)
  assert.equal(inserted.length, 1)
  assert.ok(analyzed.has('n1'))
})

test('LlmNewsService: LLM 解析失败时静默降级不抛错', async () => {
  const svc = new LlmNewsService({
    store: {
      analyzedNewsIds: () => new Set(),
      markNewsAnalyzed: () => {},
      insertAiNewsSignal: () => { throw new Error('should not insert') },
    } as never,
    getNews: async () => ({
      items: [{ id: 'n3', title: 'x', summary: '', time: '', stocks: [{ id: '0.000001', name: 'x' }], url: '' }],
      fetchedAt: 0, stale: false,
    }),
    getLlm: () => DEFAULT_LLM_TEST,
    fetch: (async () => ({
      ok: true, json: async () => ({ choices: [{ message: { content: '无法解析的回复' } }] }),
    })) as never,
  })
  const out = await svc.analyze()
  assert.equal(out.length, 0)
})

const DEFAULT_LLM_TEST: LlmSettings = {
  enabled: true, baseUrl: 'https://api.example.com/v1', apiKey: 'sk-test', model: 'test-model', alertEnabled: true,
}

test('normalizeLlmSettings: 老 DeepSeek 模型名与 /v1 地址自动迁移', () => {
  const old: LlmSettings = {
    enabled: true, baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-x', model: 'deepseek-chat', alertEnabled: true,
  }
  const n = normalizeLlmSettings(old)
  assert.equal(n.model, 'deepseek-flash')
  assert.equal(n.baseUrl, 'https://api.deepseek.com')
  assert.equal(n.apiKey, 'sk-x')
  assert.equal(old.model, 'deepseek-chat', '不修改传入的原对象')
})

test('normalizeLlmSettings: 误填完整 endpoint 也收敛为 Base URL', () => {
  const wrong: LlmSettings = {
    enabled: true, baseUrl: 'https://api.deepseek.com/chat/completions',
    apiKey: 'sk-x', model: 'deepseek-flash', alertEnabled: true,
  }
  assert.equal(normalizeLlmSettings(wrong).baseUrl, 'https://api.deepseek.com')
})

test('normalizeLlmSettings: 非 DeepSeek 服务原样保留', () => {
  const qwen: LlmSettings = {
    enabled: true, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKey: 'sk-q', model: 'qwen-plus', alertEnabled: false,
  }
  assert.deepEqual(normalizeLlmSettings(qwen), qwen)
})

test('friendlyHttpError: 透出服务端给出的可用模型名', () => {
  const detail = '{"error":{"message":"The supported API model names are deepseek-flash or deepseek-v4-pro"}}'
  assert.equal(friendlyHttpError(400, detail), '模型名无效，服务端支持：deepseek-flash / deepseek-v4-pro')
  assert.equal(friendlyHttpError(401, '{"error":{"message":"Authentication Fails"}}'), 'API Key 无效或已失效（HTTP 401）')
  assert.equal(friendlyHttpError(402, ''), '账户余额不足，请充值（HTTP 402）')
})

test('LlmNewsService: DeepSeek 请求关闭 thinking 且老模型名自动迁移', async () => {
  let capturedBody = ''
  const svc = new LlmNewsService({
    store: {} as never,
    getNews: async () => ({ items: [], fetchedAt: 0, stale: false }),
    getLlm: () => ({
      enabled: true, baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-x', model: 'deepseek-chat', alertEnabled: true,
    }),
    fetch: (async (_url: string, init: { body?: string }) => {
      capturedBody = String(init.body)
      return { ok: true, json: async () => ({ choices: [{ message: { content: '正常' } }] }) }
    }) as never,
  })
  const r = await svc.testConnection()
  assert.equal(r.ok, true)
  const body = JSON.parse(capturedBody) as { model: string; thinking?: { type: string } }
  assert.equal(body.model, 'deepseek-flash')
  assert.deepEqual(body.thinking, { type: 'disabled' })
})

test('LlmNewsService: 已填完整 endpoint 时不再重复拼接路径', async () => {
  let capturedUrl = ''
  const svc = new LlmNewsService({
    store: {} as never,
    getNews: async () => ({ items: [], fetchedAt: 0, stale: false }),
    getLlm: () => ({
      enabled: true, baseUrl: 'https://api.example.com/v1/chat/completions',
      apiKey: 'sk-test', model: 'test-model', alertEnabled: true,
    }),
    fetch: (async (url: string) => {
      capturedUrl = url
      return { ok: true, json: async () => ({ choices: [{ message: { content: '正常' } }] }) }
    }) as never,
  })
  const r = await svc.testConnection()
  assert.equal(r.ok, true)
  assert.equal(capturedUrl, 'https://api.example.com/v1/chat/completions')
})

test('LlmNewsService: 非 DeepSeek 服务不发 thinking 字段', async () => {
  let capturedBody = ''
  const svc = new LlmNewsService({
    store: {} as never,
    getNews: async () => ({ items: [], fetchedAt: 0, stale: false }),
    getLlm: () => DEFAULT_LLM_TEST,
    fetch: (async (_url: string, init: { body?: string }) => {
      capturedBody = String(init.body)
      return { ok: true, json: async () => ({ choices: [{ message: { content: '正常' } }] }) }
    }) as never,
  })
  const r = await svc.testConnection()
  assert.equal(r.ok, true)
  const body = JSON.parse(capturedBody) as Record<string, unknown>
  assert.equal('thinking' in body, false)
})

test('LlmNewsService: HTTP 400 给出模型名友好的错误提示', async () => {
  const svc = new LlmNewsService({
    store: {} as never,
    getNews: async () => ({ items: [], fetchedAt: 0, stale: false }),
    getLlm: () => DEFAULT_LLM_TEST,
    fetch: (async () => ({
      ok: false, status: 400,
      text: async () => '{"error":{"message":"The supported API model names are deepseek-flash or deepseek-v4-pro"}}',
    })) as never,
  })
  const r = await svc.testConnection()
  assert.equal(r.ok, false)
  assert.match(r.message, /模型名无效，服务端支持：deepseek-flash \/ deepseek-v4-pro/)
})
