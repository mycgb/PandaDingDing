/** better-sqlite3 封装：迁移 + 各仓储。主进程专用。 */
import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  DEFAULT_SETTINGS, normalizeLlmSettings, type AlertRule, type AppSettings, type AlertEvent, type WatchItem, type MarketType,
  type ClosingReport, type TimeAlert, type ScreenItem, type CrossSignal, type ScreenSignal, type AiNewsSignal,
} from '../../../../packages/shared/src/index.ts'

type Row = Record<string, unknown>

const MIGRATIONS: { version: number; file: string }[] = [
  { version: 1, file: '001_init.sql' },
  { version: 2, file: '002_closing_reports.sql' },
  { version: 3, file: '003_time_alerts.sql' },
  { version: 4, file: '004_position.sql' },
  { version: 5, file: '005_screen_watchlist.sql' },
  { version: 6, file: '006_ai_news.sql' },
]

export class DataStore {
  private db: Database.Database

  constructor(dbPath: string, migrationsDir: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.migrate(migrationsDir)
  }

  private migrate(dir: string): void {
    const current = (this.db.pragma('user_version') as unknown as { user_version: number }[])[0].user_version
    for (const m of MIGRATIONS.filter((m) => m.version > current)) {
      const sql = fs.readFileSync(path.join(dir, m.file), 'utf8')
      this.db.exec(sql)
      this.db.pragma(`user_version = ${m.version}`)
    }
  }

  close(): void { this.db.close() }

  /* ---------- watchlist ---------- */

  listWatchlist(): WatchItem[] {
    const rows = this.db.prepare('SELECT * FROM watchlist ORDER BY sort_order ASC').all() as Row[]
    return rows.map((r) => ({
      secId: String(r.sec_id), code: String(r.code), name: String(r.name),
      market: Number(r.market_type) as MarketType, weight: Number(r.weight),
      sortOrder: Number(r.sort_order), createdAt: String(r.created_at),
      shares: Number(r.shares ?? 0), costPrice: Number(r.cost_price ?? 0),
    }))
  }

  addWatchlist(secId: string, name: string, market: MarketType): WatchItem {
    const exists = this.db.prepare('SELECT sec_id FROM watchlist WHERE sec_id = ?').get(secId)
    if (exists) throw new Error('DUPLICATE')
    const max = this.db.prepare('SELECT COALESCE(MAX(sort_order),0) AS m FROM watchlist').get() as Row
    const code = secId.split('.')[1]
    this.db.prepare(
      'INSERT INTO watchlist (sec_id, code, name, market_type, sort_order) VALUES (?,?,?,?,?)',
    ).run(secId, code, name, market, Number(max.m) + 1)
    return this.listWatchlist().find((w) => w.secId === secId)!
  }

  removeWatchlist(secId: string): void {
    this.db.prepare('DELETE FROM watchlist WHERE sec_id = ?').run(secId)
  }

  reorderWatchlist(secIds: string[]): void {
    const tx = this.db.transaction(() => {
      const stmt = this.db.prepare('UPDATE watchlist SET sort_order = ? WHERE sec_id = ?')
      secIds.forEach((id, i) => stmt.run(i + 1, id))
    })
    tx()
  }

  /** 更新持仓：股数与成本价（0 表示清空持仓，恢复为只观察） */
  setPosition(secId: string, shares: number, costPrice: number): void {
    this.db.prepare('UPDATE watchlist SET shares = ?, cost_price = ? WHERE sec_id = ?')
      .run(Math.max(0, shares), Math.max(0, costPrice), secId)
  }

  /* ---------- screen watchlist（指标选股，与自选完全独立） ---------- */

  listScreenWatchlist(): ScreenItem[] {
    const rows = this.db.prepare('SELECT * FROM screen_watchlist ORDER BY sort_order ASC').all() as Row[]
    return rows.map((r) => ({
      secId: String(r.sec_id), code: String(r.code), name: String(r.name),
      market: Number(r.market_type) as MarketType,
      sortOrder: Number(r.sort_order), createdAt: String(r.created_at),
      alertsEnabled: !!r.alerts_enabled,
    }))
  }

  addScreenWatchlist(secId: string, name: string, market: MarketType): ScreenItem {
    if (this.db.prepare('SELECT sec_id FROM screen_watchlist WHERE sec_id = ?').get(secId)) {
      throw new Error('DUPLICATE')
    }
    const max = this.db.prepare('SELECT COALESCE(MAX(sort_order),0) AS m FROM screen_watchlist').get() as Row
    this.db.prepare(
      'INSERT INTO screen_watchlist (sec_id, code, name, market_type, sort_order) VALUES (?,?,?,?,?)',
    ).run(secId, secId.split('.')[1], name, market, Number(max.m) + 1)
    return this.listScreenWatchlist().find((w) => w.secId === secId)!
  }

  removeScreenWatchlist(secId: string): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM screen_watchlist WHERE sec_id = ?').run(secId)
      this.db.prepare('DELETE FROM screen_signals WHERE sec_id = ?').run(secId)
    })
    tx()
  }

  /** 单只股票的提醒开关（false 时仍看行情，但不参与金叉死叉判定） */
  setScreenAlerts(secId: string, enabled: boolean): void {
    const r = this.db.prepare('UPDATE screen_watchlist SET alerts_enabled = ? WHERE sec_id = ?')
      .run(enabled ? 1 : 0, secId)
    if (r.changes === 0) throw new Error('NOT_FOUND')
  }

  insertScreenSignal(s: Omit<ScreenSignal, 'id'>): ScreenSignal {
    const r = this.db.prepare(`
      INSERT INTO screen_signals (sec_id, sec_name, signal, bar_time, price)
      VALUES (?,?,?,?,?)
    `).run(s.secId, s.secName, s.signal, s.barTime, s.price)
    return { ...s, id: Number(r.lastInsertRowid) }
  }

  /** 最近的金叉死叉信号（面板展示用，默认 100 条） */
  listScreenSignals(limit = 100): ScreenSignal[] {
    const n = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.trunc(limit))) : 100
    const rows = this.db.prepare(
      'SELECT * FROM screen_signals ORDER BY id DESC LIMIT ?',
    ).all(n) as Row[]
    return rows.map((r) => ({
      id: Number(r.id), secId: String(r.sec_id), secName: String(r.sec_name),
      signal: String(r.signal) as CrossSignal, barTime: String(r.bar_time),
      price: r.price === null || r.price === undefined ? null : Number(r.price),
      triggeredAt: String(r.triggered_at),
    }))
  }

  /** 每只股票最近一次信号（面板列表的「最近信号」列，一次查询避免 N+1） */
  latestScreenSignalBySec(): Map<string, ScreenSignal> {
    const rows = this.db.prepare(`
      SELECT * FROM screen_signals
      WHERE id IN (SELECT MAX(id) FROM screen_signals GROUP BY sec_id)
    `).all() as Row[]
    const map = new Map<string, ScreenSignal>()
    for (const r of rows) {
      map.set(String(r.sec_id), {
        id: Number(r.id), secId: String(r.sec_id), secName: String(r.sec_name),
        signal: String(r.signal) as CrossSignal, barTime: String(r.bar_time),
        price: r.price === null || r.price === undefined ? null : Number(r.price),
        triggeredAt: String(r.triggered_at),
      })
    }
    return map
  }

  /* ---------- ai news signals（新闻 AI 情绪研判） ---------- */

  insertAiNewsSignal(s: Omit<AiNewsSignal, 'id'>): AiNewsSignal {
    const r = this.db.prepare(`
      INSERT INTO ai_news_signals (sec_id, sec_name, news_id, news_title, direction, confidence, reason, model)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(s.secId, s.secName, s.newsId, s.newsTitle, s.direction, s.confidence, s.reason, s.model)
    return { ...s, id: Number(r.lastInsertRowid) }
  }

  /** 最近的 AI 研判（面板展示，默认 100 条） */
  listAiNewsSignals(limit = 100): AiNewsSignal[] {
    const n = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.trunc(limit))) : 100
    const rows = this.db.prepare('SELECT * FROM ai_news_signals ORDER BY id DESC LIMIT ?').all(n) as Row[]
    return rows.map((r) => this.mapAiSignal(r))
  }

  /** 按新闻 id 批量取研判（新闻列表标题后内联标注，避免前端拉全量再过滤） */
  listAiNewsSignalsByNews(newsIds: string[]): AiNewsSignal[] {
    const ids = [...new Set(newsIds.filter((s) => typeof s === 'string' && s.length > 0))].slice(0, 200)
    if (!ids.length) return []
    // IN 子句占位符按实际数量生成，参数走绑定，不拼字符串
    const holes = ids.map(() => '?').join(',')
    const rows = this.db.prepare(
      `SELECT * FROM ai_news_signals WHERE news_id IN (${holes}) ORDER BY id DESC`,
    ).all(...ids) as Row[]
    return rows.map((r) => this.mapAiSignal(r))
  }

  /** 已分析过的新闻 id 集合（增量去重，控制 token 费用） */
  analyzedNewsIds(): Set<string> {
    const rows = this.db.prepare('SELECT news_id FROM ai_news_processed').all() as Row[]
    return new Set(rows.map((r) => String(r.news_id)))
  }

  /** 标记新闻已分析（无论是否有信号，避免下次重复烧 token） */
  markNewsAnalyzed(newsId: string): void {
    this.db.prepare(
      'INSERT OR IGNORE INTO ai_news_processed (news_id) VALUES (?)',
    ).run(newsId)
  }

  private mapAiSignal(r: Row): AiNewsSignal {
    return {
      id: Number(r.id), secId: String(r.sec_id), secName: String(r.sec_name),
      newsId: String(r.news_id), newsTitle: String(r.news_title),
      direction: String(r.direction) as AiNewsSignal['direction'],
      confidence: Number(r.confidence), reason: String(r.reason), model: String(r.model),
      triggeredAt: String(r.triggered_at),
    }
  }

  /* ---------- alert rules ---------- */

  listRules(): AlertRule[] {
    const rows = this.db.prepare('SELECT * FROM alert_rules').all() as Row[]
    return rows.map((r) => ({
      id: String(r.id), scope: String(r.scope) as AlertRule['scope'],
      secId: r.sec_id ? String(r.sec_id) : undefined,
      metric: String(r.metric) as AlertRule['metric'], op: String(r.op) as AlertRule['op'],
      threshold: Number(r.threshold), cooldown: String(r.cooldown), enabled: !!r.enabled,
    }))
  }

  upsertRule(rule: AlertRule): void {
    if (rule.threshold < 0.1 || rule.threshold > 100) throw new Error('THRESHOLD_RANGE')
    if (rule.scope === 'security' && !rule.secId) throw new Error('SEC_REQUIRED')
    this.db.prepare(`
      INSERT INTO alert_rules (id, scope, sec_id, metric, op, threshold, cooldown, enabled)
      VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        scope=excluded.scope, sec_id=excluded.sec_id, metric=excluded.metric,
        op=excluded.op, threshold=excluded.threshold, cooldown=excluded.cooldown, enabled=excluded.enabled
    `).run(
      rule.id ?? randomUUID(), rule.scope, rule.secId ?? null, rule.metric, rule.op,
      rule.threshold, rule.cooldown, rule.enabled ? 1 : 0,
    )
  }

  deleteRule(ruleId: string): void {
    this.db.prepare('DELETE FROM alert_rules WHERE id = ?').run(ruleId)
  }

  /* ---------- alert events ---------- */

  insertAlertEvent(e: Omit<AlertEvent, 'id'>): AlertEvent {
    const r = this.db.prepare(`
      INSERT INTO alert_events (sec_id, sec_name, rule_id, direction, value, message)
      VALUES (?,?,?,?,?,?)
    `).run(e.secId, e.secName, e.ruleId, e.direction, e.value, e.message)
    return { ...e, id: Number(r.lastInsertRowid) }
  }

  /** 当日是否已同向触发（防骚扰去重） */
  hasFiredToday(secId: string, direction: 'up' | 'down'): boolean {
    const r = this.db.prepare(`
      SELECT COUNT(*) AS c FROM alert_events
      WHERE sec_id = ? AND direction = ? AND date(triggered_at) = date('now','localtime')
    `).get(secId, direction) as Row
    return Number(r.c) > 0
  }

  /** 规则+标的+方向最近一次触发时间（epoch ms），用于分钟级冷却。规则 ID 变更历史也兼容。 */
  lastFiredAt(ruleId: string, secId: string, direction: 'up' | 'down'): number | null {
    const r = this.db.prepare(`
      SELECT triggered_at FROM alert_events
      WHERE rule_id = ? AND sec_id = ? AND direction = ?
      ORDER BY triggered_at DESC LIMIT 1
    `).get(ruleId, secId, direction) as Row | undefined
    if (!r) return null
    const t = Date.parse(String(r.triggered_at))
    return Number.isFinite(t) ? t : null
  }

  listAlertEvents(date?: string): AlertEvent[] {
    const d = date ?? 'now'
    const rows = this.db.prepare(
      "SELECT * FROM alert_events WHERE date(triggered_at) = date(?, 'localtime') ORDER BY id DESC LIMIT 200",
    ).all(d) as Row[]
    return rows.map((r) => ({
      id: Number(r.id), secId: String(r.sec_id), secName: String(r.sec_name), ruleId: String(r.rule_id),
      direction: String(r.direction) as 'up' | 'down', value: Number(r.value),
      message: String(r.message), triggeredAt: String(r.triggered_at),
    }))
  }

  resetCooldown(secId: string): void {
    this.db.prepare(
      "DELETE FROM alert_events WHERE sec_id = ? AND date(triggered_at) = date('now','localtime')",
    ).run(secId)
  }

  /** 当日已触发提醒条数（每日上限用，COUNT 比 listAlertEvents 轻得多） */
  countAlertEventsToday(): number {
    const r = this.db.prepare(
      "SELECT COUNT(*) AS c FROM alert_events WHERE date(triggered_at) = date('now','localtime')",
    ).get() as Row
    return Number(r.c)
  }

  /* ---------- time alerts（定时时点提醒） ---------- */

  private mapTimeAlert(r: Row): TimeAlert {
    return {
      id: String(r.id), time: String(r.time), label: String(r.label),
      enabled: !!r.enabled, workdayOnly: !!r.workday_only,
    }
  }

  listTimeAlerts(): TimeAlert[] {
    const rows = this.db.prepare('SELECT * FROM time_alerts ORDER BY time ASC').all() as Row[]
    return rows.map((r) => this.mapTimeAlert(r))
  }

  upsertTimeAlert(a: TimeAlert): void {
    this.db.prepare(`
      INSERT INTO time_alerts (id, time, label, enabled, workday_only)
      VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        time=excluded.time, label=excluded.label,
        enabled=excluded.enabled, workday_only=excluded.workday_only
    `).run(a.id, a.time, a.label, a.enabled ? 1 : 0, a.workdayOnly ? 1 : 0)
  }

  deleteTimeAlert(id: string): void {
    this.db.prepare('DELETE FROM time_alerts WHERE id = ?').run(id)
  }

  /** 当前分钟命中且当日尚未触发的定时提醒（防止轮询在同一分钟内重复响） */
  dueTimeAlerts(hm: string, today: string): TimeAlert[] {
    const rows = this.db.prepare(`
      SELECT * FROM time_alerts
      WHERE enabled = 1 AND time = ? AND (last_fired_date IS NULL OR last_fired_date <> ?)
    `).all(hm, today) as Row[]
    return rows.map((r) => this.mapTimeAlert(r))
  }

  markTimeAlertFired(id: string, today: string): void {
    this.db.prepare('UPDATE time_alerts SET last_fired_date = ? WHERE id = ?').run(today, id)
  }

  /* ---------- closing reports ---------- */

  upsertClosingReport(r: ClosingReport): void {
    this.db.prepare(`
      INSERT INTO closing_reports (trade_date, generated_at, payload) VALUES (?,?,?)
      ON CONFLICT(trade_date) DO UPDATE SET generated_at=excluded.generated_at, payload=excluded.payload
    `).run(r.date, r.generatedAt, JSON.stringify(r))
  }

  listClosingReports(limit = 30): ClosingReport[] {
    const rows = this.db.prepare(
      'SELECT payload FROM closing_reports ORDER BY trade_date DESC LIMIT ?',
    ).all(limit) as Row[]
    return this.parseClosingReports(rows)
  }

  /** 按交易日范围回看；空字符串表示不限制该端，默认最多 1000 份防止一次性拉爆内存 */
  listClosingReportsRange(startDate: string, endDate: string, limit = 1000): ClosingReport[] {
    const where: string[] = []
    const args: string[] = []
    if (startDate) { where.push('trade_date >= ?'); args.push(startDate) }
    if (endDate) { where.push('trade_date <= ?'); args.push(endDate) }
    const sql = 'SELECT payload FROM closing_reports'
      + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
      + ' ORDER BY trade_date DESC LIMIT ?'
    const rows = this.db.prepare(sql).all(...args, limit) as Row[]
    return this.parseClosingReports(rows)
  }

  private parseClosingReports(rows: Row[]): ClosingReport[] {
    const out: ClosingReport[] = []
    for (const r of rows) {
      try { out.push(JSON.parse(String(r.payload)) as ClosingReport) } catch { /* 跳过损坏数据 */ }
    }
    return out
  }

  /* ---------- settings ---------- */

  getSettings(): AppSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Row[]
    const stored: Record<string, unknown> = {}
    for (const r of rows) {
      try { stored[String(r.key)] = JSON.parse(String(r.value)) } catch { stored[String(r.key)] = String(r.value) }
    }
    const settings = { ...DEFAULT_SETTINGS, ...stored } as AppSettings
    // 老版本的 LLM 配置可能还写着已停用的 deepseek-chat；读一次就迁移并落库，
    // 用户升级后无需手动改模型名。无变化时不写库，避免高频 IPC 读触发磁盘 IO。
    const llm = normalizeLlmSettings(settings.llm)
    if (JSON.stringify(llm) !== JSON.stringify(settings.llm)) {
      settings.llm = llm
      this.setSetting('llm', llm)
    }
    return settings
  }

  setSetting(key: string, value: unknown): void {
    this.db.prepare(
      'INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, JSON.stringify(value))
  }
}
