<template>
  <section class="news-view">
    <div class="card">
      <div class="head">
        <div>
          <h2>今日新闻 · 财经快讯</h2>
          <p class="sub">东方财富全球快讯 · {{ items.length }} 条<span v-if="fetchedAt"> · 更新于 {{ updateTime }}</span></p>
        </div>
        <div class="head-actions">
          <button class="ai-open" :title="llmOn ? '查看 AI 新闻情绪研判' : '未启用 AI，点此查看说明'" @click="openAiDialog">
            <span>✨ AI 情绪研判</span>
            <span v-if="aiSignals.length" class="ai-badge">{{ aiSignals.length }}</span>
          </button>
          <label class="auto-toggle" title="每 5 分钟自动拉取最新快讯">
            <input type="checkbox" :checked="autoRefresh" :disabled="savingAuto" @change="toggleAuto" />
            <span>自动刷新</span>
          </label>
          <button class="refresh" :disabled="loading" @click="refresh(true)">
            {{ loading ? '加载中…' : '↻ 刷新' }}
          </button>
        </div>
      </div>
      <div v-if="stale" class="notice">网络异常，显示的是上次缓存的内容</div>

      <div v-if="loading && !items.length" class="empty">正在加载新闻…</div>
      <div v-else-if="!items.length" class="empty">暂时没有新闻，点「刷新」重试</div>

      <ul v-else class="news-list">
        <li v-for="n in pagedItems" :key="n.id" class="news-item">
          <div class="row1">
            <span class="time">{{ shortTime(n.time) }}</span>
            <div class="title-wrap">
              <a class="title" :href="n.url" @click.prevent="open(n.url)">{{ n.title }}</a>
              <!-- AI 研判内联在标题后：直接看出这条快讯影响哪只票、偏利好还是偏利空 -->
              <span v-if="signalsOf(n.id).length" class="title-sigs">
                <span
                  v-for="sig in signalsOf(n.id).slice(0, 3)"
                  :key="sig.id"
                  class="s-dir"
                  :class="sig.direction"
                  :title="`${dirLabel(sig.direction)} ${sig.confidence}% · ${sig.reason || '无理由'}（新闻情绪倾向，非涨跌预测，仅供参考）`"
                >
                  <span class="s-dir-tag">{{ dirLabel(sig.direction) }}</span>
                  <span class="s-dir-name">{{ sig.secName }}</span>
                  <span class="s-conf">置信 {{ sig.confidence }}%</span>
                </span>
                <span v-if="signalsOf(n.id).length > 3" class="s-more" :title="moreTitle(n.id)">+{{ signalsOf(n.id).length - 3 }}</span>
              </span>
            </div>
          </div>
          <p v-if="n.summary" class="summary">{{ n.summary }}</p>
          <div v-if="n.stocks.length" class="stocks">
            <span class="stocks-label">相关</span>
            <a v-for="s in n.stocks" :key="s.id" class="stock" :title="s.id" :href="quoteUrl(s.id)" @click.prevent="open(quoteUrl(s.id))">
              {{ s.name }}
            </a>
          </div>
        </li>
      </ul>

      <div v-if="totalPages > 1" class="pager">
        <button class="pg" :disabled="page <= 1" @click="turnPage(-1)">‹ 上一页</button>
        <span class="pg-info">第 {{ page }} / {{ totalPages }} 页</span>
        <button class="pg" :disabled="page >= totalPages" @click="turnPage(1)">下一页 ›</button>
      </div>

      <p class="hint">开启「自动刷新」后每 5 分钟自动更新；也可点「刷新」立即拉取。点击标题在浏览器中打开原文，点击「相关」名称查看该股行情。数据来自东方财富，仅供参考，不构成投资建议。</p>
    </div>

    <!-- AI 情绪研判：从新闻底部卡片改为独立弹层，避免长列表把研判内容越推越靠下 -->
    <div v-if="aiDialog" ref="dialogMask" class="ai-mask" tabindex="-1" @click.self="closeAiDialog" @keydown.esc="closeAiDialog">
      <div class="ai-dialog" role="dialog" aria-modal="true" aria-label="AI 情绪研判">
        <div class="ai-dialog-head">
          <div>
            <h2>AI 情绪研判 <span class="tag-beta">云 LLM</span></h2>
            <p class="sub" v-if="llmOn">每 5 分钟分析新增快讯 · 最近 {{ aiSignals.length }} 条记录</p>
            <p class="sub" v-else>未启用：在「设置 → 新闻 AI 情绪分析」填写 Key 并开启</p>
          </div>
          <div class="ai-dialog-actions">
            <button class="refresh" :disabled="loadingAi" @click="loadAiSignals">{{ loadingAi ? '加载中…' : '↻ 刷新' }}</button>
            <button class="ai-close" title="关闭" @click="closeAiDialog">×</button>
          </div>
        </div>
        <div class="ai-dialog-body">
          <div v-if="!aiSignals.length" class="empty">暂无 AI 研判记录</div>
          <ul v-else class="ai-list">
            <li v-for="sig in aiSignals" :key="sig.id" class="ai-item">
              <div class="ai-row1">
                <span class="ai-dir" :class="sig.direction">{{ dirLabel(sig.direction) }}</span>
                <a class="ai-name" :href="quoteUrl(sig.secId)" @click.prevent="open(quoteUrl(sig.secId))">{{ sig.secName }}</a>
                <span class="ai-conf">置信 {{ sig.confidence }}%</span>
                <span class="ai-time">{{ shortTime(sig.triggeredAt) }}</span>
              </div>
              <div class="ai-reason">{{ sig.reason || '（无理由）' }}</div>
              <div class="ai-from">来源：{{ sig.newsTitle }}</div>
            </li>
          </ul>
        </div>
        <p class="hint">AI 研判是新闻情绪倾向，不是涨跌预测，也不是买卖建议，仅供参考，请自行核实决策。</p>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { api } from '../../api'
import type { NewsItem, AiNewsSignal } from '@shared/index'

const PAGE_SIZE = 10
/** 自动刷新间隔：与主进程 5 分钟缓存节奏一致，不额外制造请求 */
const AUTO_REFRESH_MS = 5 * 60_000
const items = ref<NewsItem[]>([])
const loading = ref(false)
const stale = ref(false)
const fetchedAt = ref(0)
const page = ref(1)
const autoRefresh = ref(true)
const savingAuto = ref(false)
const aiSignals = ref<AiNewsSignal[]>([])
/** 新闻 id → 该条快讯的研判（按置信度降序），用于标题后内联标注 */
const sigMap = ref<Record<string, AiNewsSignal[]>>({})
const EMPTY_SIGS: AiNewsSignal[] = []
const llmOn = ref(false)
const loadingAi = ref(false)
const aiDialog = ref(false)
const dialogMask = ref<HTMLElement | null>(null)
let autoTimer: ReturnType<typeof setInterval> | null = null

function openAiDialog(): void {
  aiDialog.value = true
  void loadAiSignals() // 每次打开都补齐最新记录，避免长时间停留在旧数据
  void nextTick(() => dialogMask.value?.focus())
}
function closeAiDialog(): void {
  aiDialog.value = false
  void loadInlineSignals() // 看过弹层期间可能新增研判，关闭时同步到标题标签
}
function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && aiDialog.value) closeAiDialog()
}

function dirLabel(d: AiNewsSignal['direction']): string {
  return d === 'up' ? '利好' : d === 'down' ? '利空' : '中性'
}

async function loadAiSignals(): Promise<void> {
  if (loadingAi.value) return
  loadingAi.value = true
  try { aiSignals.value = await api.aiNewsSignals(100) } catch { aiSignals.value = [] }
  finally { loadingAi.value = false }
}

/** 网页标题后的研判标签：只取当前分页里的新闻 id，条数有限，不会一次拉大量数据 */
function signalsOf(newsId: string): AiNewsSignal[] {
  return sigMap.value[newsId] ?? EMPTY_SIGS
}
function moreTitle(newsId: string): string {
  return signalsOf(newsId).slice(3).map((s) => `${dirLabel(s.direction)} ${s.secName}（${s.confidence}%）`).join('、')
}

/**
 * 按当前新闻列表批量取研判。老 preload 没注入该方法时静默跳过，
 * 升级过渡期顶部信息照常显示，不会因为缺接口白屏。
 */
async function loadInlineSignals(): Promise<void> {
  const ids = items.value.map((n) => n.id)
  if (!ids.length) { sigMap.value = {}; return }
  const byNews = (api as typeof api & {
    aiNewsSignalsByNews?: (newsIds: string[]) => Promise<AiNewsSignal[]>
  }).aiNewsSignalsByNews
  if (!byNews) return
  try {
    const list = await byNews(ids)
    const map: Record<string, AiNewsSignal[]> = {}
    // 同一只票在快讯里可能挂多个 secId（A股+基金/同名标的），按「新闻+名称」去重，
    // 否则标题后会并排出现两枚一模一样的标签；list 已按 id 倒序，保留最新那条。
    const seen = new Set<string>()
    for (const s of list) {
      const key = `${s.newsId}|${s.secName}`
      if (seen.has(key)) continue
      seen.add(key)
      const arr = map[s.newsId]
      if (arr) arr.push(s)
      else map[s.newsId] = [s]
    }
    // 置信度高的排前面，标题后只展示前 3 个，其余收进 +N
    for (const k of Object.keys(map)) map[k].sort((a, b) => b.confidence - a.confidence)
    sigMap.value = map
  } catch { sigMap.value = {} }
}
const totalPages = computed(() => Math.max(1, Math.ceil(items.value.length / PAGE_SIZE)))
const pagedItems = computed(() => items.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE))
/** 翻页必须钳制边界：快速连点时 Vue 还没重渲染、按钮 disabled 仍是旧值，裸 page++ 会越过末页变成空页 */
function turnPage(delta: number): void {
  page.value = Math.min(totalPages.value, Math.max(1, page.value + delta))
}
const updateTime = computed(() => {
  if (!fetchedAt.value) return ''
  const d = new Date(fetchedAt.value)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
})

/** 2026-11-20 07:31:41 → 07:31（列表里日期见顶部，每行只留时分更紧凑） */
function shortTime(t: string): string {
  const m = /(\d{2}:\d{2})/.exec(t)
  return m ? m[1] : t
}

/** 把 secId 转成东方财富行情页地址。美股东财用 /us/<代码>.html，拼成 usAAPL.html 会 404 */
function quoteUrl(secId: string): string {
  const [market, code] = secId.split('.')
  if (market === '105' || market === '106' || market === '107') {
    return `https://quote.eastmoney.com/us/${code}.html`
  }
  const prefix = market === '0' ? 'sz' : market === '1' ? 'sh' : market === '116' ? 'hk' : 'us'
  return `https://quote.eastmoney.com/${prefix}${code}.html`
}

function open(url: string): void {
  api.openExternal(url).catch(() => { /* 打开失败静默 */ })
}

async function refresh(force = false): Promise<void> {
  if (loading.value) return // 自动刷新撞上手动刷新时跳过，避免叠加请求
  loading.value = true
  try {
    const r = await api.newsFetch(force)
    items.value = r.items
    stale.value = r.stale
    fetchedAt.value = r.fetchedAt
    page.value = 1 // 拉新数据后回到第一页，避免停在越界页
    void loadInlineSignals() // 新闻换了，研判映射也要跟着换
  } catch {
    stale.value = true
  } finally {
    loading.value = false
  }
}

/** 启停定时器：开启时每 5 分钟 force 拉一次；关闭时清掉 */
function applyAutoTimer(): void {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null }
  if (autoRefresh.value) {
    autoTimer = setInterval(() => { void refresh(true) }, AUTO_REFRESH_MS)
  }
}

/** 切换自动刷新开关，并持久化到设置 */
async function toggleAuto(e: Event): Promise<void> {
  const on = (e.target as HTMLInputElement).checked
  autoRefresh.value = on
  applyAutoTimer()
  savingAuto.value = true
  try {
    await api.settingsSet({ newsAutoRefresh: on })
  } catch { /* 持久化失败不影响本次会话的行为 */ }
  finally { savingAuto.value = false }
}

onMounted(async () => {
  // 读持久化开关（老配置没有该字段时按默认 true）
  try {
    const s = await api.settingsGet()
    autoRefresh.value = s.newsAutoRefresh !== false
    llmOn.value = !!(s.llm?.enabled && s.llm?.apiKey?.trim())
  } catch { autoRefresh.value = true }
  applyAutoTimer()
  await refresh(false)
  await loadAiSignals()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  if (autoTimer) { clearInterval(autoTimer); autoTimer = null }
  window.removeEventListener('keydown', onKeydown)
})
</script>

<style scoped>
.news-view { width: 100%; max-width: 760px; }
.card { background: var(--surface); border: 1px solid var(--border-soft); border-radius: 12px; padding: 18px 22px; margin-bottom: 18px; box-shadow: 0 1px 3px rgba(0,0,0,0.04); }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.head-actions { display: flex; align-items: center; gap: 12px; flex: none; }
.auto-toggle { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text-secondary); cursor: pointer; user-select: none; }
.auto-toggle input { width: 14px; height: 14px; margin: 0; accent-color: var(--accent); cursor: pointer; }
.auto-toggle input:disabled { cursor: default; opacity: .6; }
h2 { font-size: 12px; color: var(--text-secondary); margin: 0 0 6px; font-weight: 600; text-transform: uppercase; letter-spacing: .4px; }
.sub { font-size: 11px; color: var(--text-tertiary); margin: 0; }
.refresh { flex: none; padding: 6px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); font-size: 12px; cursor: pointer; }
.refresh:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.refresh:disabled { opacity: .55; cursor: default; }
.ai-open { display: inline-flex; align-items: center; gap: 6px; flex: none; padding: 6px 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); font-size: 12px; cursor: pointer; }
.ai-open:hover { border-color: var(--accent); color: var(--accent); }
.ai-badge { min-width: 17px; height: 17px; padding: 0 4px; border-radius: 9px; background: var(--accent); color: #fff; font-size: 10px; line-height: 17px; text-align: center; }
.notice { margin-top: 12px; padding: 8px 10px; border-radius: 8px; background: rgba(245,166,35,.12); color: #c98614; font-size: 12px; }
.empty { padding: 40px 0; text-align: center; color: var(--text-tertiary); font-size: 13px; }
.news-list { list-style: none; margin: 14px 0 0; padding: 0; }
.news-item { padding: 12px 0; border-bottom: 1px solid var(--border-soft); }
.news-item:last-child { border-bottom: none; }
.row1 { display: flex; align-items: baseline; gap: 10px; }
.title-wrap { flex: 1 1 auto; min-width: 0; }
.time { flex: none; font: 11px 'SF Mono', Consolas, monospace; color: var(--text-tertiary); }
.title { font-size: 13px; color: var(--text); font-weight: 600; line-height: 1.5; cursor: pointer; text-decoration: none; }
.title:hover { color: var(--accent); }
/* 标题后的研判标签：inline 跟随标题文字，标题换行时自然落在行末，不单独占一行。
   三段分色 —— 方向实心色块 / 股票名正文色 / 置信度弱化灰，避免整块同色分不清层次 */
.title-sigs { display: inline; }
.s-dir { display: inline-flex; align-items: center; gap: 4px; margin-left: 6px; padding: 1px 7px 1px 2px; border-radius: 6px; font-size: 11px; font-weight: 600; line-height: 16px; white-space: nowrap; vertical-align: baseline; cursor: default; }
.s-dir.up { color: #c62828; background: rgba(198,40,40,.08); border: 1px solid rgba(198,40,40,.20); }
.s-dir.down { color: #2e7d32; background: rgba(46,125,50,.08); border: 1px solid rgba(46,125,50,.20); }
.s-dir.flat { color: var(--text-tertiary); background: var(--bg); border: 1px solid var(--border-soft); }
/* 方向：实心色块、白字，一眼分辨利好/利空 */
.s-dir-tag { flex: none; padding: 0 5px; border-radius: 4px; font-weight: 700; color: #fff; }
.s-dir.up .s-dir-tag { background: #c62828; }
.s-dir.down .s-dir-tag { background: #2e7d32; }
.s-dir.flat .s-dir-tag { background: var(--text-tertiary); }
/* 股票名：正文深色，不再跟方向同色，读起来更像"这只票" */
.s-dir-name { color: var(--text); font-weight: 600; }
/* 置信度：最弱一级 */
.s-conf { font-size: 10px; font-weight: 600; color: var(--text-tertiary); }
.s-more { display: inline-block; margin-left: 4px; font-size: 10px; color: var(--text-tertiary); cursor: default; }
.summary { margin: 6px 0 0 52px; font-size: 12px; line-height: 1.6; color: var(--text-secondary); }
.stocks { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 8px 0 0 52px; }
.stocks-label { font-size: 11px; color: var(--text-tertiary); }
.stock { font: 11px 'SF Mono', Consolas, monospace; color: var(--accent); text-decoration: none; padding: 2px 7px; border-radius: 6px; background: var(--bg); border: 1px solid var(--border-soft); cursor: pointer; }
.stock:hover { border-color: var(--accent); }
.pager { display: flex; align-items: center; justify-content: center; gap: 14px; margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border-soft); }
.pg { padding: 5px 12px; border: 1px solid var(--border); border-radius: 7px; background: var(--bg); color: var(--text); font-size: 12px; cursor: pointer; }
.pg:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.pg:disabled { opacity: .4; cursor: default; }
.pg-info { font-size: 12px; color: var(--text-secondary); }
.hint { font-size: 12px; color: var(--text-tertiary); line-height: 1.6; margin: 14px 0 0; }
.tag-beta { font-size: 9px; padding: 1px 6px; border-radius: 8px; background: var(--accent); color: #fff; margin-left: 6px; letter-spacing: 0; }
.ai-list { list-style: none; margin: 14px 0 0; padding: 0; }
.ai-item { padding: 11px 0; border-bottom: 1px solid var(--border-soft); }
.ai-item:last-child { border-bottom: none; }
.ai-row1 { display: flex; align-items: center; gap: 10px; }
.ai-dir { flex: none; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 6px; }
.ai-dir.up { color: #c62828; background: rgba(198,40,40,.08); }
.ai-dir.down { color: #2e7d32; background: rgba(46,125,50,.08); }
.ai-dir.flat { color: var(--text-tertiary); background: var(--bg); }
.ai-name { font-size: 13px; font-weight: 600; color: var(--text); text-decoration: none; cursor: pointer; }
.ai-name:hover { color: var(--accent); }
.ai-conf { font-size: 11px; color: var(--text-secondary); }
.ai-time { font: 11px 'SF Mono', Consolas, monospace; color: var(--text-tertiary); margin-left: auto; }
.ai-reason { margin: 7px 0 0; font-size: 12px; line-height: 1.6; color: var(--text-secondary); }
.ai-from { margin: 5px 0 0; font-size: 11px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* AI 研判弹层：盖住整个面板窗口，内容区独立滚动，不把新闻列表越推越长 */
.ai-mask { position: fixed; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center; padding: 22px; background: rgba(0,0,0,.38); outline: none; }
.ai-dialog { width: min(720px, 100%); max-height: calc(100vh - 44px); display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border-soft); border-radius: 14px; box-shadow: 0 18px 50px rgba(0,0,0,.22); overflow: hidden; }
.ai-dialog-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 22px 14px; border-bottom: 1px solid var(--border-soft); }
.ai-dialog-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.ai-close { width: 30px; height: 30px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text-secondary); font-size: 18px; line-height: 1; cursor: pointer; }
.ai-close:hover { border-color: var(--accent); color: var(--accent); }
.ai-dialog-body { flex: 1; min-height: 120px; overflow-y: auto; padding: 0 22px; }
.ai-dialog .hint { flex: none; padding: 12px 22px 14px; margin: 0; border-top: 1px solid var(--border-soft); background: var(--bg); }
.ai-dialog-body::-webkit-scrollbar { width: 10px; }
.ai-dialog-body::-webkit-scrollbar-thumb { background: var(--border); border-radius: 6px; }
</style>
