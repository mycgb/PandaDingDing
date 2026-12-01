<template>
  <section>
    <!-- 说明与总开关：与自选列表明确区分 -->
    <div class="intro">
      <div class="intro-text">
        <b>指标选股</b>
        <span>独立列表，与自选互不干扰 · 基于 <b>5 分钟 K 线</b> 的 MACD(12,26,9) / KDJ(9,3,3) 金叉死叉 · 仅连续竞价时段实时提醒</span>
      </div>
      <label class="global-switch">
        <input type="checkbox" :checked="globalEnabled" @change="toggleGlobal" />
        <span>{{ globalEnabled ? '提醒已开启' : '提醒已关闭' }}</span>
      </label>
    </div>

    <div class="toolbar">
      <input v-model="kw" placeholder="搜索代码/名称，如 600519 / 茅台 / 创业板ETF" @input="doSuggest" />
      <div v-if="suggests.length" class="suggest-box">
        <button v-for="s in suggests" :key="s.secId" @click="add(s)">
          {{ s.code }} · {{ s.name }} <span class="tag">{{ categoryLabel(s.type) }}</span>
        </button>
      </div>
      <span class="hint">场外基金无 K 线，不参与提醒</span>
      <div class="toolbar-actions">
        <button class="mini" @click="exportList">⬇ 导出</button>
      </div>
    </div>

    <table class="quote-table">
      <thead>
        <tr>
          <th>#</th><th>名称</th><th>代码</th>
          <th>现价</th><th>涨跌幅</th>
          <th title="DIF 与 DEA 的位置关系">MACD</th>
          <th title="K 线与 D 线的位置关系">KDJ</th>
          <th>最近信号</th>
          <th>提醒</th><th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(w, i) in items" :key="w.secId">
          <td>{{ i + 1 }}</td>
          <td><span class="name-hover" @mouseenter="onNameEnter($event, w)" @mouseleave="onNameLeave">{{ w.name }}</span></td>
          <td class="mono">{{ w.code }}</td>
          <td class="mono">{{ fmt(q(w.secId)?.price) }}</td>
          <td class="mono" :class="cls(q(w.secId)?.changePct ?? null)">{{ fmtPct(q(w.secId)?.changePct ?? null) }}</td>
          <td><span class="state" :class="stateCls(stateOf(w.secId)?.macd)">{{ stateText(stateOf(w.secId)?.macd) }}</span></td>
          <td><span class="state" :class="stateCls(stateOf(w.secId)?.kdj)">{{ stateText(stateOf(w.secId)?.kdj) }}</span></td>
          <td class="sig-cell">
            <template v-if="lastSignal(w.secId)">
              <span :class="crossDirection(lastSignal(w.secId)!.signal) === 'up' ? 'up' : 'down'">
                {{ crossLabel(lastSignal(w.secId)!.signal) }}
              </span>
              <span class="dim">{{ hhmm(lastSignal(w.secId)!.triggeredAt) }}</span>
            </template>
            <span v-else class="dim">--</span>
          </td>
          <td>
            <button class="toggle" :class="{ on: w.alertsEnabled }" :title="w.alertsEnabled ? '点击关闭提醒' : '点击开启提醒'"
                    @click="toggleAlerts(w)">{{ w.alertsEnabled ? '开' : '关' }}</button>
          </td>
          <td><button class="mini" @click="remove(w.secId)">移除</button></td>
        </tr>
        <tr v-if="items.length === 0"><td colspan="10" class="empty">暂无标的，搜索添加后即可开始监控金叉死叉</td></tr>
      </tbody>
    </table>

    <p class="footnote">
      信号取最近一根<strong>已收盘</strong>的 5 分钟 K 线，同一根 K 线只提醒一次；首次添加只建立基线，不补发历史信号。
      休市、午休与全局关闭期间不检测。
    </p>

    <KlinePopover v-if="hoverKline"
                  :sec-id="hoverKline.secId" :name="hoverKline.name" :code="hoverKline.code"
                  :x="hoverKline.x" :y="hoverKline.y"
                  @stay="clearLeaveTimer" @leave="onNameLeave" />
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { api, onQuote, onScreenQuote, onScreenSignal } from '../../api'
import KlinePopover from '../chart/KlinePopover.vue'
import {
  crossDirection, crossLabel, isOtcFund,
  type AssetCategory, type CrossState, type QuoteSnapshot,
  type ScreenItem, type ScreenSignal, type ScreenState, type SuggestItem,
} from '@shared/index'

const kw = ref('')
const suggests = ref<SuggestItem[]>([])
const items = ref<ScreenItem[]>([])
const quotes = ref(new Map<string, QuoteSnapshot>())
const states = ref(new Map<string, ScreenState>())
const lastSignals = ref(new Map<string, ScreenSignal>())
const globalEnabled = ref(true)

let suggestTimer: ReturnType<typeof setTimeout> | null = null
let offQuote: (() => void) | null = null
let offScreenQuote: (() => void) | null = null
let offSignal: (() => void) | null = null

/** K线浮层 hover（与自选页一致，名称悬停 350ms 弹出） */
const hoverKline = ref<{ secId: string; name: string; code: string; x: number; y: number } | null>(null)
let hoverTimer: ReturnType<typeof setTimeout> | null = null
let leaveTimer: ReturnType<typeof setTimeout> | null = null

function onNameEnter(e: MouseEvent, w: ScreenItem): void {
  clearHoverTimers()
  if (isOtcFund(w.market)) return
  const x = e.clientX, y = e.clientY
  hoverTimer = setTimeout(() => {
    hoverKline.value = { secId: w.secId, name: w.name, code: w.code, x, y }
  }, 350)
}
function onNameLeave(): void {
  clearHoverTimers()
  leaveTimer = setTimeout(() => { hoverKline.value = null }, 500)
}
function clearLeaveTimer(): void { if (leaveTimer) { clearTimeout(leaveTimer); leaveTimer = null } }
function clearHoverTimers(): void { if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null }; clearLeaveTimer() }

onMounted(async () => {
  items.value = await api.screenList()
  globalEnabled.value = (await api.settingsGet()).screenAlertEnabled !== false
  // 项目 tsconfig 未开 allowImportingTsExtensions，IPC 泛型在 vue-tsc 下会退化成 any，
  // 这里显式标注一次，保证后续推导不出隐式 any。
  const [qs, ss, sigs] = await Promise.all([
    api.quoteLatest(), api.screenStates(), api.screenSignals(200),
  ]) as [QuoteSnapshot[], ScreenState[], ScreenSignal[]]
  for (const s of qs) quotes.value.set(s.secId, s)
  states.value = new Map(ss.map((s) => [s.secId, s]))
  // screenSignals 按 id 倒序返回，后写入的覆盖先写入的 → 每只票留下最新一条
  const map = new Map<string, ScreenSignal>()
  for (const s of sigs) map.set(s.secId, s)
  lastSignals.value = map

  offQuote = onQuote((snaps) => mergeQuotes(snaps))
  offScreenQuote = onScreenQuote((snaps) => mergeQuotes(snaps))
  offSignal = onScreenSignal((e) => {
    lastSignals.value = new Map(lastSignals.value).set(e.secId, e)
    const prev = states.value.get(e.secId)
    const cross = e.signal.startsWith('macd')
      ? { macd: (e.signal === 'macdGolden' ? 'golden' : 'death') as CrossState, kdj: prev?.kdj ?? null }
      : { macd: prev?.macd ?? null, kdj: (e.signal === 'kdjGolden' ? 'golden' : 'death') as CrossState }
    states.value = new Map(states.value).set(e.secId, {
      secId: e.secId, ...cross, barTime: e.barTime, computedAt: Date.now(),
    })
  })
})
onBeforeUnmount(() => {
  offQuote?.(); offScreenQuote?.(); offSignal?.()
  clearHoverTimers()
})

function mergeQuotes(snaps: QuoteSnapshot[]): void {
  for (const s of snaps) quotes.value.set(s.secId, s)
  quotes.value = new Map(quotes.value)
}

function q(secId: string): QuoteSnapshot | undefined { return quotes.value.get(secId) }
function stateOf(secId: string): ScreenState | undefined { return states.value.get(secId) }
function lastSignal(secId: string): ScreenSignal | undefined { return lastSignals.value.get(secId) }

function doSuggest(): void {
  if (suggestTimer) clearTimeout(suggestTimer)
  suggestTimer = setTimeout(async () => {
    if (!kw.value.trim()) { suggests.value = []; return }
    try { suggests.value = await api.searchSuggest(kw.value.trim()) } catch { suggests.value = [] }
  }, 250)
}

async function add(s: SuggestItem): Promise<void> {
  // 场外基金是净值型，push2 无 K 线，金叉死叉无法计算
  if (isOtcFund(s.market) || ![0, 1, 105, 106, 107, 116].includes(s.market)) {
    alert(`「${s.name}」没有可用的分钟 K 线，不能做金叉死叉提醒`)
    return
  }
  try {
    await api.screenAdd(s.secId, s.name, s.market)
    items.value = await api.screenList()
    suggests.value = []; kw.value = ''
  } catch (e) {
    const msg = (e as Error).message
    alert(msg.includes('DUPLICATE') ? '该股票已在指标选股列表中' : '添加失败：' + msg)
  }
}

async function remove(secId: string): Promise<void> {
  await api.screenRemove(secId)
  items.value = items.value.filter((w) => w.secId !== secId)
  const s = new Map(states.value); s.delete(secId); states.value = s
  const g = new Map(lastSignals.value); g.delete(secId); lastSignals.value = g
}

async function toggleAlerts(w: ScreenItem): Promise<void> {
  try {
    await api.screenSetAlerts(w.secId, !w.alertsEnabled)
    w.alertsEnabled = !w.alertsEnabled
  } catch (e) { alert('设置失败：' + (e as Error).message) }
}

async function toggleGlobal(e: Event): Promise<void> {
  const v = (e.target as HTMLInputElement).checked
  try {
    await api.settingsSet({ screenAlertEnabled: v })
    globalEnabled.value = v
  } catch (err) { alert('设置失败：' + (err as Error).message) }
}

function exportList(): void {
  if (items.value.length === 0) { alert('指标选股列表为空，无可导出内容'); return }
  const data = items.value.map((w) => ({
    secId: w.secId, code: w.code, name: w.name, market: w.market, alertsEnabled: w.alertsEnabled,
  }))
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  a.href = url
  a.download = `pandadingding-screen-${stamp}.json`
  a.click()
  URL.revokeObjectURL(url)
}

function categoryLabel(t: AssetCategory): string {
  return ({ stock: 'A股', etf: 'ETF', hk: '港股', us: '美股', fund: '基金' } as Record<AssetCategory, string>)[t] ?? t
}
function fmt(v: number | null | undefined): string { return v === null || v === undefined ? '--' : v.toFixed(4) }
function fmtPct(v: number | null): string { return v === null ? '--' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%` }
function cls(v: number | null): string { return v === null ? '' : v > 0 ? 'up' : v < 0 ? 'down' : '' }
function hhmm(iso: string): string {
  const d = new Date(iso.replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
function stateText(s: CrossState | null | undefined): string {
  if (s === 'golden') return '金叉'
  if (s === 'death') return '死叉'
  if (s === 'flat') return '—'
  return '待检测'
}
function stateCls(s: CrossState | null | undefined): string {
  return s === 'golden' ? 'up' : s === 'death' ? 'down' : 'neutral'
}
</script>

<script lang="ts">
export default { name: 'ScreenListView' }
</script>

<style scoped>
.intro {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 11px 14px; margin-bottom: 14px;
  background: var(--surface); border: 1px solid var(--border-soft);
  border-left: 3px solid var(--accent); border-radius: 8px;
}
.intro-text { display: flex; flex-direction: column; gap: 3px; font-size: 11px; color: var(--text-secondary); }
.intro-text b:first-child { font-size: 13px; color: var(--text); }
.global-switch { display: flex; align-items: center; gap: 6px; white-space: nowrap; font-size: 12px; font-weight: 600; cursor: pointer; }
.global-switch input { accent-color: var(--accent); cursor: pointer; }
.toolbar { display: flex; gap: 10px; align-items: center; margin-bottom: 14px; position: relative; }
.toolbar-actions { margin-left: auto; display: flex; gap: 8px; }
.toolbar input {
  width: 340px; padding: 8px 12px; border-radius: 8px; border: 1px solid var(--border);
  background: var(--surface); color: var(--text); outline: none;
}
.toolbar input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(11,100,214,0.15); }
.suggest-box {
  position: absolute; top: 38px; left: 0; z-index: 10; width: 360px; background: var(--surface);
  border: 1px solid var(--border); border-radius: 8px; overflow: hidden;
  box-shadow: 0 8px 24px rgba(0,0,0,0.12);
}
.suggest-box button {
  display: flex; justify-content: space-between; width: 100%; padding: 8px 12px;
  background: transparent; border: none; color: var(--text); cursor: pointer; text-align: left; font-size: 13px;
}
.suggest-box button:hover { background: var(--hover); }
.tag { font-size: 10px; color: var(--text-secondary); border: 1px solid var(--border); border-radius: 4px; padding: 1px 5px; }
.hint { font-size: 11px; color: var(--text-tertiary); }
.quote-table { width: 100%; border-collapse: collapse; font-size: 13px; background: var(--surface); border-radius: 8px; overflow: hidden; }
.quote-table th, .quote-table td { padding: 9px 10px; text-align: left; border-bottom: 1px solid var(--border-soft); }
.quote-table th { color: var(--text-secondary); font-weight: 600; font-size: 11px; background: var(--surface); }
.quote-table tr:last-child td { border-bottom: none; }
.quote-table tbody tr:hover { background: var(--hover); }
.mono { font-family: 'SF Mono', 'Cascadia Mono', Consolas, monospace; font-variant-numeric: tabular-nums; }
.up { color: var(--up); }
.down { color: var(--down); }
.dim { color: var(--text-tertiary); font-size: 11px; }
.empty { text-align: center; color: var(--text-tertiary); padding: 40px; }
.name-hover { cursor: help; border-bottom: 1px dashed transparent; }
.name-hover:hover { color: var(--accent); border-bottom-color: var(--accent); }
.state { font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 5px; }
.state.up { background: rgba(215,0,21,0.1); }
.state.down { background: rgba(36,138,61,0.12); }
.state.neutral { color: var(--text-tertiary); font-weight: 400; }
.sig-cell { white-space: nowrap; }
.sig-cell .dim { margin-left: 6px; }
.toggle {
  min-width: 40px; padding: 3px 9px; border-radius: 6px; cursor: pointer;
  border: 1px solid var(--border); background: var(--surface); color: var(--text-tertiary); font-size: 11px;
}
.toggle.on { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }
.mini {
  padding: 3px 10px; font-size: 11px; border-radius: 6px; border: 1px solid var(--border);
  background: var(--surface); color: var(--text); cursor: pointer;
}
.mini:hover { background: var(--hover); }
.footnote { margin-top: 12px; font-size: 11px; line-height: 1.7; color: var(--text-tertiary); }
.footnote strong { color: var(--text-secondary); }
</style>
