<template>
  <section class="report-view">
    <div class="card stat-card">
      <div class="head">
        <div>
          <h2>盈亏统计</h2>
          <p class="sub">基于每日收盘报告汇总 · 点击周期立即统计</p>
        </div>
      </div>
      <div class="stat-buttons">
        <button v-for="p in statPeriods" :key="p.key" class="stat-btn"
                :class="{ active: statPeriod === p.key }" @click="pickStat(p.key)">
          {{ p.label }}
        </button>
      </div>
      <div v-if="!stats" class="stat-empty">点击「近一周 / 近一月 / 近一年」查看盈亏统计</div>
      <div v-else class="stat-grid">
        <div class="stat-item">
          <span>累计盈亏（估算）</span>
          <strong :class="stats.totalPnl >= 0 ? 'up' : 'down'">{{ money(stats.totalPnl) }}</strong>
        </div>
        <div class="stat-item">
          <span>日涨跌复合（估算）</span>
          <strong :class="(stats.compoundPct ?? 0) >= 0 ? 'up' : 'down'">
            {{ stats.compoundPct === null ? '--' : ((stats.compoundPct >= 0 ? '+' : '') + stats.compoundPct.toFixed(2) + '%') }}
          </strong>
        </div>
        <div class="stat-item">
          <span>盈利 / 亏损天数</span>
          <strong><span class="up">{{ stats.winDays }}</span> / <span class="down">{{ stats.loseDays }}</span></strong>
        </div>
        <div class="stat-item">
          <span>有盈亏记录</span>
          <strong>{{ stats.pnlDays }} 天</strong>
        </div>
        <div class="stat-item">
          <span>最佳单日</span>
          <strong v-if="stats.best" class="up">{{ stats.best.date }} {{ money(stats.best.pnl) }}</strong>
          <strong v-else>--</strong>
        </div>
        <div class="stat-item">
          <span>最差单日</span>
          <strong v-if="stats.worst" class="down">{{ stats.worst.date }} {{ money(stats.worst.pnl) }}</strong>
          <strong v-else>--</strong>
        </div>
      </div>
      <p v-if="stats" class="hint">
        统计区间 {{ stats.start }} ~ {{ stats.end }}，共 {{ stats.days }} 份收盘报告（{{ stats.pnlDays }} 份有盈亏记录）。累计持仓盈亏为每日持仓浮动盈亏之和，<b>不含手续费、分红和调仓成本</b>；日涨跌复合是按每日组合涨跌连乘的估算，<b>不是账户真实收益率</b>。调仓、漏生成报告的交易日、旧报告缺少盈亏字段都会造成偏差。
      </p>
    </div>

    <div class="card">
      <div class="head">
        <div>
          <h2>收盘总结报告</h2>
          <p class="sub">每个交易日收盘后自动生成 · 共 {{ reports.length }} 份 · {{ rangeText }} · 按交易日倒序</p>
        </div>
        <div class="head-actions">
          <label class="auto-toggle" title="关闭后不再生成新的收盘报告，历史报告仍可查看">
            <input type="checkbox" :checked="enabled" :disabled="saving" @change="toggleEnabled" />
            <span>自动生成</span>
          </label>
          <button class="mini" :disabled="loading" @click="loadReports">{{ loading ? '加载中…' : '↻ 刷新' }}</button>
        </div>
      </div>

      <div class="filter-bar">
        <div class="quick">
          <button v-for="m in modes" :key="m.key" class="filter-btn"
                  :class="{ active: rangeMode === m.key }" @click="applyMode(m.key)">
            {{ m.label }}
          </button>
        </div>
        <div class="date-range">
          <input type="date" v-model="startDate" title="开始交易日" @change="onDateChange" />
          <span>至</span>
          <input type="date" v-model="endDate" title="结束交易日" @change="onDateChange" />
        </div>
      </div>

      <div v-if="loading && !reports.length" class="empty">正在加载报告…</div>
      <div v-else-if="!reports.length" class="empty">该范围内暂无收盘报告（可切到「全部」或调整日期）</div>
      <div v-else class="report-list">
        <div v-for="r in reports" :key="r.date" class="report">
          <div class="report-head">
            <strong>{{ r.date }}</strong>
            <span :class="(r.portfolioPct ?? 0) >= 0 ? 'up' : 'down'">
              组合 {{ r.portfolioPct === null ? '--' : ((r.portfolioPct >= 0 ? '+' : '') + r.portfolioPct.toFixed(2) + '%') }}
            </span>
          </div>
          <div class="report-body">{{ r.headline }}</div>
          <div v-if="r.topGainers.length" class="report-line">
            领涨：<span v-for="g in r.topGainers" :key="g.code" class="up">{{ g.name }} {{ g.changePct >= 0 ? '+' : '' }}{{ g.changePct }}% </span>
          </div>
          <div v-if="r.topLosers.length" class="report-line">
            领跌：<span v-for="l in r.topLosers" :key="l.code" class="down">{{ l.name }} {{ l.changePct }}% </span>
          </div>
          <div v-if="r.alertCount" class="report-line">当日触发提醒 {{ r.alertCount }} 次</div>
        </div>
      </div>
      <p class="hint">默认显示全部历史报告；可用快捷范围或起止日期回看 30 天以前的记录。报告仅为行情回顾，不构成投资建议。</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { api } from '../../api'
import type { AppSettings, ClosingReport } from '@shared/index'

type RangeMode = 'all' | '30d' | 'year' | 'custom'
type StatPeriod = 'week' | 'month' | 'year'
const modes: { key: RangeMode; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: '30d', label: '近 30 天' },
  { key: 'year', label: '今年' },
  { key: 'custom', label: '自定义' },
]
const statPeriods: { key: StatPeriod; label: string }[] = [
  { key: 'week', label: '📅 近一周' },
  { key: 'month', label: '📆 近一月' },
  { key: 'year', label: '🗓️ 近一年' },
]

/** 全量历史用于统计；列表只按当前筛选做本地过滤，避免切筛选时反复请求 */
const allReports = ref<ClosingReport[]>([])
const reports = computed(() => allReports.value.filter((r) =>
  (!startDate.value || r.date >= startDate.value) &&
  (!endDate.value || r.date <= endDate.value)))
const enabled = ref(true)
const loading = ref(false)
const saving = ref(false)
const rangeMode = ref<RangeMode>('all')
const startDate = ref('')
const endDate = ref('')
const statPeriod = ref<StatPeriod | null>(null)

const rangeText = computed(() => {
  if (startDate.value && endDate.value) return `${startDate.value} ~ ${endDate.value}`
  if (startDate.value) return `${startDate.value} 起`
  if (endDate.value) return `截至 ${endDate.value}`
  return '全部交易日'
})

function dateStr(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

function money(v: number): string {
  return `${v >= 0 ? '+' : '-'}¥${Math.abs(v).toFixed(0)}`
}

function pickStat(p: StatPeriod): void {
  statPeriod.value = statPeriod.value === p ? null : p // 再点一次取消统计
}

/** 按自然日回看；每天只有一条收盘报告，所以交易日数就是区间内有报告的天数 */
const stats = computed(() => {
  const key = statPeriod.value
  if (!key) return null
  const dayCount = key === 'week' ? 7 : key === 'month' ? 30 : 365
  const today = new Date()
  const from = new Date(today)
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() - (dayCount - 1))
  const start = dateStr(from)
  const end = dateStr(today)
  const list = allReports.value.filter((r) => r.date >= start && r.date <= end)
  const withPnl = list.filter((r) => typeof r.dayPnl === 'number') as (ClosingReport & { dayPnl: number })[]
  const totalPnl = withPnl.reduce((sum, r) => sum + r.dayPnl, 0)
  const winDays = withPnl.filter((r) => r.dayPnl > 0).length
  const loseDays = withPnl.filter((r) => r.dayPnl < 0).length
  let compound = 1
  let pctDays = 0
  for (const r of list) {
    if (typeof r.portfolioPct === 'number') { compound *= 1 + r.portfolioPct / 100; pctDays++ }
  }
  const best = withPnl.length ? withPnl.reduce((a, b) => (b.dayPnl > a.dayPnl ? b : a)) : null
  const worst = withPnl.length ? withPnl.reduce((a, b) => (b.dayPnl < a.dayPnl ? b : a)) : null
  return {
    start, end, days: list.length, totalPnl, pnlDays: withPnl.length, winDays, loseDays,
    compoundPct: pctDays ? (compound - 1) * 100 : null,
    best: best ? { date: best.date, pnl: best.dayPnl } : null,
    worst: worst ? { date: worst.date, pnl: worst.dayPnl } : null,
  }
})

function applyMode(mode: RangeMode): void {
  rangeMode.value = mode
  const today = new Date()
  if (mode === 'all') {
    startDate.value = ''
    endDate.value = ''
  } else if (mode === '30d') {
    const d = new Date(today)
    d.setDate(d.getDate() - 30)
    startDate.value = dateStr(d)
    endDate.value = dateStr(today)
  } else if (mode === 'year') {
    startDate.value = `${today.getFullYear()}-01-01`
    endDate.value = dateStr(today)
  }
  // reports 是 computed，改日期后列表与统计自动刷新，无需重新请求
}

function onDateChange(): void {
  rangeMode.value = 'custom'
}

async function loadReports(): Promise<void> {
  if (loading.value) return
  loading.value = true
  try {
    // 一次性拉全量历史（单次上限 1000），列表筛选与周期统计都基于这份数据
    const rangeApi = (api as typeof api & {
      closingReportsRange?: (s: string, e: string) => Promise<ClosingReport[]>
    }).closingReportsRange
    allReports.value = rangeApi
      ? await rangeApi('', '')
      : await api.closingReports(1000)
  } catch { allReports.value = [] }
  finally { loading.value = false }
}

async function loadEnabled(): Promise<void> {
  try {
    const s = await api.settingsGet()
    enabled.value = s.closingReport !== false
  } catch { enabled.value = true }
}

async function toggleEnabled(e: Event): Promise<void> {
  const on = (e.target as HTMLInputElement).checked
  enabled.value = on
  saving.value = true
  try { await api.settingsSet({ closingReport: on } as Partial<AppSettings>) }
  catch { enabled.value = !on } // 持久化失败时回滚 UI，避免显示与实际不符
  finally { saving.value = false }
}

async function loadAll(): Promise<void> {
  await Promise.all([loadReports(), loadEnabled()])
}
function onFocus(): void { void loadAll() }

onMounted(async () => {
  await loadAll()
  window.addEventListener('focus', onFocus)
})
onBeforeUnmount(() => window.removeEventListener('focus', onFocus))
</script>

<style scoped>
.report-view { width: 100%; max-width: 820px; }
.card { background: var(--surface); border: 1px solid var(--border-soft); border-radius: 12px; padding: 18px 22px; box-shadow: 0 1px 3px rgba(0,0,0,0.04); }
.stat-card { margin-bottom: 18px; }
.stat-buttons { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
.stat-btn { padding: 6px 14px; font-size: 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text-secondary); cursor: pointer; }
.stat-btn:hover { border-color: var(--accent); color: var(--accent); }
.stat-btn.active { background: var(--accent); border-color: var(--accent); color: #fff; }
.stat-empty { padding: 22px 0 6px; text-align: center; color: var(--text-tertiary); font-size: 12px; }
.stat-grid { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 14px; }
.stat-item { flex: 1 1 150px; min-width: 150px; padding: 10px 12px; border: 1px solid var(--border-soft); border-radius: 9px; background: var(--bg); }
.stat-item > span { display: block; font-size: 11px; color: var(--text-tertiary); margin-bottom: 5px; }
.stat-item strong { font-size: 14px; color: var(--text); }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.head-actions { display: flex; align-items: center; gap: 12px; flex: none; }
.auto-toggle { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text-secondary); cursor: pointer; user-select: none; }
.auto-toggle input { width: 14px; height: 14px; margin: 0; accent-color: var(--accent); cursor: pointer; }
.auto-toggle input:disabled { cursor: default; opacity: .6; }
h2 { font-size: 12px; color: var(--text-secondary); margin: 0 0 6px; font-weight: 600; text-transform: uppercase; letter-spacing: .4px; }
.sub { font-size: 11px; color: var(--text-tertiary); margin: 0; }
.mini { padding: 5px 12px; font-size: 12px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); color: var(--text); cursor: pointer; }
.mini:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.mini:disabled { opacity: .55; cursor: default; }
.filter-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 14px; padding: 10px 0; border-top: 1px solid var(--border-soft); border-bottom: 1px solid var(--border-soft); }
.quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.filter-btn { padding: 4px 10px; font-size: 11px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg); color: var(--text-secondary); cursor: pointer; }
.filter-btn:hover { border-color: var(--accent); color: var(--accent); }
.filter-btn.active { background: var(--accent); border-color: var(--accent); color: #fff; }
.date-range { display: flex; align-items: center; gap: 6px; font-size: 11px; color: var(--text-tertiary); }
.date-range input { padding: 4px 7px; border-radius: 7px; border: 1px solid var(--border); background: var(--bg); color: var(--text); font-size: 11px; }
.date-range input:focus { outline: none; border-color: var(--accent); }
.empty { color: var(--text-tertiary); text-align: center; padding: 40px 0; font-size: 13px; }
.report-list { margin-top: 14px; }
.report { border-bottom: 1px solid var(--border-soft); padding: 12px 0; font-size: 12px; }
.report:last-child { border-bottom: none; }
.report-head { display: flex; justify-content: space-between; margin-bottom: 6px; color: var(--text); }
.report-body { color: var(--text-secondary); line-height: 1.6; margin-bottom: 5px; }
.report-line { color: var(--text-tertiary); margin-top: 4px; }
.up { color: var(--up); }
.down { color: var(--down); }
.hint { font-size: 12px; color: var(--text-tertiary); line-height: 1.6; margin: 14px 0 0; }
</style>
