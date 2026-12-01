/** 统一域模型与 IPC 契约 —— 主进程与渲染进程共用 */

export * from './market-calendar.ts'
export * from './breath.ts'
export * from './ds-state.ts'
export * from './position.ts'
export * from './indicators.ts'

/** 市场号，与东方财富 MktNum / secid 前缀一致 */
export type MarketType =
  | 0 | 1          // 0=深市 1=沪市（A股/场内ETF）
  | 116            // 港股
  | 105 | 106 | 107 // 美股（105=纳斯达克 106=纽交所 107=美交所）
  | 150            // 场外基金（净值型）

/** 资产类别：由 market 号推导，用于 UI 展示与数据源路由 */
export type AssetCategory = 'stock' | 'etf' | 'hk' | 'us' | 'fund'

/** 由市场号推导资产类别（唯一事实来源，避免各端各写一套） */
export function categoryOf(market: MarketType): AssetCategory {
  if (market === 116) return 'hk'
  if (market === 105 || market === 106 || market === 107) return 'us'
  if (market === 150) return 'fund'
  // 场内 ETF/LOF 与股票共用 push2 通道，统一归 stock（搜索结果用 type 字段单独标注基金）
  return 'stock'
}

/** 该市场号是否需要走特殊行情通道（场外基金 push2 不支持） */
export function isOtcFund(market: MarketType): boolean { return market === 150 }

export interface SecId { market: MarketType; code: string }

/**
 * 指数温度条盯的 4 个大盘指数。
 * 主进程用于订阅行情，渲染层用于取中文简称——放 shared 里保证两边一致。
 */
export const MARKET_INDICES: { secId: string; market: MarketType; code: string; short: string }[] = [
  { secId: '1.000001', market: 1, code: '000001', short: '上证' },
  { secId: '0.399001', market: 0, code: '399001', short: '深成' },
  { secId: '0.399006', market: 0, code: '399006', short: '创业板' },
  { secId: '1.000688', market: 1, code: '000688', short: '科创50' },
]

export interface QuoteSnapshot {
  secId: string          // '1.600519'
  code: string
  name: string
  market: MarketType
  price: number | null
  changePct: number | null
  change: number | null
  volume: number | null      // 手（当日累计）
  amount: number | null     // 元
  high: number | null
  low: number | null
  open: number | null
  prevClose: number | null
  fetchedAt: number         // epoch ms
  source: string            // 'eastmoney' | 'tencent'
  /** 派生指标：近 N 日同期均量（手），由主进程根据日K注入，用于 volumeMultiple 规则判定 */
  volumeBaseline?: number | null
  /** 派生指标：连涨（正）/连跌（负）天数，由主进程根据日K注入，用于 streakUp/streakDown 判定 */
  streakDays?: number | null
  /** 派生指标：近 3 分钟涨跌 %，由主进程价格环形缓冲算出（异动雷达） */
  speedPct?: number | null
  /** 派生指标：当前是否封在涨停/跌停（atLimit 规则用） */
  atLimit?: 'up' | 'down' | null
}

export interface WatchItem {
  secId: string
  code: string
  name: string
  market: MarketType
  weight: number
  sortOrder: number
  createdAt: string
  /** 持仓股数（0 = 只观察，不参与盈亏统计） */
  shares: number
  /** 持仓成本价（0 = 未填成本，累计盈亏不计算） */
  costPrice: number
}

/* ---------- 指标选股（与自选完全独立的第二列表） ---------- */

/** 指标选股列表里的一只股票：用户自己添加，与自选互不干扰 */
export interface ScreenItem {
  secId: string
  code: string
  name: string
  market: MarketType
  sortOrder: number
  createdAt: string
  /** 该股票是否参与金叉死叉提醒（false = 只看行情，不提醒） */
  alertsEnabled: boolean
}

/** 金叉死叉信号类型（基于 5 分钟 K 线，MACD(12,26,9) / KDJ(9,3,3)） */
export type CrossSignal = 'macdGolden' | 'macdDeath' | 'kdjGolden' | 'kdjDeath'

/** 指标当前多空状态：金叉态 / 死叉态 / 持平（与"本根是否发生交叉"是两回事） */
export type CrossState = 'golden' | 'death' | 'flat'

/** 金叉死叉的方向：金叉=up，死叉=down（复用现有涨/跌音效与桌宠动作） */
export function crossDirection(s: CrossSignal): 'up' | 'down' {
  return s === 'macdGolden' || s === 'kdjGolden' ? 'up' : 'down'
}

/** 信号的中文展示名 */
export function crossLabel(s: CrossSignal): string {
  return {
    macdGolden: 'MACD 金叉', macdDeath: 'MACD 死叉',
    kdjGolden: 'KDJ 金叉', kdjDeath: 'KDJ 死叉',
  }[s]
}

/** 一次已落库的金叉死叉信号 */
export interface ScreenSignal {
  id: number
  secId: string
  secName: string
  signal: CrossSignal
  /** 触发信号的那根已收盘 5 分钟 K 线时间 */
  barTime: string
  price: number | null
  triggeredAt: string
}

/** 某只股票当前的多空状态（供面板展示，非触发事件） */
export interface ScreenState {
  secId: string
  macd: 'golden' | 'death' | 'flat' | null
  kdj: 'golden' | 'death' | 'flat' | null
  /** 最近一根已参与判定的 K 线时间（用于避免同一根 K 线重复触发） */
  barTime: string | null
  computedAt: number | null
}

/**
 * 提醒指标。
 * volumeMultiple=成交量倍数；streakUp/streakDown=连涨/连跌天数（阈值为天数）；
 * speedPct=近 3 分钟涨跌 %（异动雷达）；atLimit=触及涨停/跌停（阈值忽略）
 */
export type AlertMetric =
  | 'changePct' | 'price' | 'volumeMultiple' | 'streakUp' | 'streakDown'
  | 'speedPct' | 'atLimit'
export type AlertOp = 'above' | 'below' | 'absAbove'
export type AlertCooldown = 'oncePerDay' | string  // 'minutes:30'

export interface AlertRule {
  id: string
  scope: 'global' | 'security'
  secId?: string
  metric: AlertMetric
  op: AlertOp
  threshold: number
  cooldown: AlertCooldown
  enabled: boolean
}

export type AlertDirection = 'up' | 'down'

/** 定时时点提醒：到点喊你一声（如 9:25 看集合竞价、14:45 决定是否过夜） */
export interface TimeAlert {
  id: string
  /** 'HH:mm'（24 小时制） */
  time: string
  label: string
  enabled: boolean
  /** 仅在交易日触发（关闭后每天都响，含周末） */
  workdayOnly: boolean
}

export interface AlertEvent {
  id: number
  secId: string
  secName: string
  ruleId: string
  direction: AlertDirection
  value: number
  message: string
  triggeredAt: string
}

export interface PetState {
  action: 'idle' | 'idle-smile' | 'idle-frown' | 'happy' | 'sad' | 'cheer' | 'cry' | 'panic-happy' | 'panic-sad' | 'alert-time' | 'sleepy' | 'sleep' | 'walk' | 'offline'
  reason?: string
  /** 漫游朝向：渲染层据此水平翻转 walk 帧；'left' 时朝左 */
  facing?: 'left' | 'right'
  /**
   * 提醒类型：'up' 涨（欢呼抖动）/ 'down' 跌（摇头抖动）/ 'time' 定时时点（慢摇催办）。
   * 缺省时按 alertDirection 推断，渲染层据此选动作。
   */
  alertKind?: 'up' | 'down' | 'time'
  /**
   * 收盘后给桌宠显示「今日收益」小胶囊（元）；null/undefined 表示不显示。
   * 只在 15:00 之后推送，且必须已填持仓股数（否则没有意义）。
   */
  dayPnl?: number | null
  /**
   * 盘中实时收益（元）：交易时段随行情刷新，收盘后为 null（由 dayPnl 定格接管）。
   * null/undefined 表示不显示。
   */
  liveDayPnl?: number | null
}

export interface SystemNotice {
  type: 'dataSource' | 'network' | 'phase' | 'info' | 'reminder' | 'update'
  message: string
  /**
   * 'alert' = 按提醒处理：桌宠气泡在免打扰/睡觉期间也显示，并伴随动作（定时时点提醒用）。
   * 缺省为普通提示，睡觉时被拦掉。
   */
  level?: 'info' | 'alert'
}

/** 提示音种类：涨/跌/定时时点/发现新版本。与 resources/sounds/*.wav 一一对应。 */
export type SoundKind = 'up' | 'down' | 'time' | 'update'

/** 新闻关联的标的：secId + 展示名称（名称查不到时会回退成 secId 本身） */
export interface NewsStock {
  /** 市场号.代码，如 0.000672 / 105.AAPL / 90.BK0809 */
  id: string
  /** 展示名称，如 上峰材料 / 苹果 / AI智能体 */
  name: string
}

/** 今日新闻一条（东方财富全球快讯，免费实时） */
export interface NewsItem {
  /** 快讯 code，同时用于拼详情页 URL */
  id: string
  title: string
  summary: string
  /** 展示时间，形如 2026-11-20 07:31:41 */
  time: string
  /** 关联标的（已按行情系统校验、带名称），可点开行情 */
  stocks: NewsStock[]
  /** 原文详情页 URL */
  url: string
}

/** 新闻拉取结果。stale=true 表示抓取失败、返回的是上次缓存 */
export interface NewsResult {
  items: NewsItem[]
  /** 成功抓取时间戳(ms)；从未成功时为 0 */
  fetchedAt: number
  stale: boolean
}

export interface SuggestItem {
  secId: string
  code: string
  name: string
  market: MarketType
  type: AssetCategory  // 资产类别（含港美股/场外基金）
}

/** 数据源状态（监控页用，带延迟指标） */
export interface DataSourceStatus {
  source: string
  state: string
  lastOkAt: number | null
  latencyMs: number | null
  primaryName: string
  standbyName: string
  failoverCount: number
}

/** 收盘总结报告（收盘时生成，可持久化/回看） */
export interface ClosingReport {
  date: string              // YYYY-MM-DD
  generatedAt: string       // ISO
  total: number
  upCount: number
  downCount: number
  flatCount: number
  portfolioPct: number | null
  topGainers: { name: string; code: string; changePct: number }[]
  topLosers: { name: string; code: string; changePct: number }[]
  headline: string
  /** 持仓当日盈亏（元）；未记录持仓时为 null */
  dayPnl?: number | null
  /** 当日触发提醒次数 */
  alertCount?: number
  /** 沪深300 当日涨跌 %，用于对比是否跑赢大盘 */
  indexPct?: number | null
}

/* ---------- 新闻 AI 情绪分析（云 LLM，OpenAI 兼容接口） ---------- */

/**
 * 云 LLM 配置。用户在设置页填写，存本地 SQLite（不入库、不硬编码）。
 * 支持任意 OpenAI 兼容服务（DeepSeek / 通义 / 智谱 / 自建），只填 Base URL + Key + 模型名。
 */
export interface LlmSettings {
  /** 是否启用新闻 AI 分析（总开关） */
  enabled: boolean
  /** OpenAI 兼容 Base URL，如 https://api.deepseek.com/v1 */
  baseUrl: string
  /** API Key（明文存本机，设置页可见可改） */
  apiKey: string
  /** 模型名，如 deepseek-chat / qwen-plus / glm-4-flash */
  model: string
  /** 分析结果是否推送盘中提醒（关掉则只记录不提醒） */
  alertEnabled: boolean
}

/** 默认 LLM 配置：关闭、无 key，用户填完才生效 */
export const DEFAULT_LLM: LlmSettings = {
  enabled: false,
  baseUrl: 'https://api.deepseek.com',
  apiKey: '',
  model: 'deepseek-flash',
  alertEnabled: true,
}

/**
 * DeepSeek 已于 2026-07 停用 deepseek-chat / deepseek-reasoner，现仅支持
 * deepseek-flash（推荐、便宜）与 deepseek-v4-pro。老配置读取时自动迁移，
 * 避免用户升级后继续对着 HTTP 400 排查。非 DeepSeek 服务原样保留。
 */
const LEGACY_DEEPSEEK_MODELS: Record<string, string> = {
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
}

export function normalizeLlmSettings(llm: LlmSettings | undefined | null): LlmSettings {
  if (!llm || typeof llm !== 'object') return { ...DEFAULT_LLM }
  const out: LlmSettings = { ...DEFAULT_LLM, ...llm }
  if (!out.baseUrl) return out
  const host = out.baseUrl.toLowerCase().replace(/\/+$/, '')
  if (!host.includes('api.deepseek.com')) return out
  const legacy = LEGACY_DEEPSEEK_MODELS[out.model.trim().toLowerCase()]
  if (legacy) out.model = legacy
  // 官方 OpenAI 兼容地址为 https://api.deepseek.com；用户常误填成带 /v1
  // 或完整的 /chat/completions，统一收敛，避免二次拼接出 404。
  const canonical = host.replace(/\/chat\/completions$/, '').replace(/\/v1$/, '')
  if (canonical !== host) out.baseUrl = canonical
  return out
}

/** 单只股票的新闻 AI 研判结果（供提醒与面板展示） */
export interface AiNewsSignal {
  id: number
  /** 关联标的 secId */
  secId: string
  secName: string
  /** 触发这条研判的新闻 id（快讯 code） */
  newsId: string
  newsTitle: string
  /** 情绪方向：利好=up / 利空=down / 中性=flat */
  direction: 'up' | 'down' | 'flat'
  /** 模型给的置信度 0–100 */
  confidence: number
  /** 模型给出的简短理由（一句中文） */
  reason: string
  /** 使用的模型名 */
  model: string
  triggeredAt: string
}

/** 测试 LLM 连通性与 key 有效性的结果 */
export interface LlmTestResult {
  ok: boolean
  /** ok=true 时是模型回的一句话；失败时是错误原因 */
  message: string
}

/* ---------- 软件更新（GitHub Releases） ---------- */

/** 从 Release 里挑出来的安装包 */
export interface UpdateAsset {
  name: string
  size: number
  url: string
}

/** 一次检查的结果（无论成功失败都会返回，失败时 error 有值） */
export interface UpdateInfo {
  /** 当前运行版本，如 0.2.2 */
  current: string
  /** 远端最新版本（去掉 v 前缀）；检查失败为 null */
  latest: string | null
  /** 是否有更新 */
  hasUpdate: boolean
  publishedAt: string | null
  /** Release 页面地址（浏览器打开用） */
  htmlUrl: string | null
  /** Release 说明正文（markdown，取前若干行展示） */
  notes: string | null
  /** 当前平台/架构匹配到的安装包；无匹配为 null */
  asset: UpdateAsset | null
  /** 是否支持「下载后静默安装」（目前仅 Windows NSIS） */
  installable: boolean
  /** 检查失败原因（网络/限流等），成功为 null */
  error: string | null
  /** 检查时间戳（ms） */
  checkedAt: number
}

export type UpdatePhase = 'idle' | 'downloading' | 'ready' | 'installing' | 'error'

/** 下载进度（push 到渲染层） */
export interface UpdateProgress {
  phase: UpdatePhase
  /** 0–100，长度未知时为 0 */
  percent: number
  receivedBytes: number
  totalBytes: number
  /** 出错或提示文案 */
  message?: string
}

/** 更新状态快照：设置页打开时回读，避免错过 push */
export interface UpdateStatus {
  info: UpdateInfo | null
  progress: UpdateProgress | null
}

export interface AppSettings {
  pollIntervalMs: number          // 盘中轮询间隔，默认 3000
  moodUpThreshold: number          // 组合情绪 happy 阈值 %，默认 0.5
  moodDownThreshold: number        // sad 阈值 %，默认 -0.5
  dndEnabled: boolean
  dndRanges: { start: string; end: string }[]   // 'HH:mm'
  soundEnabled: boolean
  petPosition: { x: number; y: number } | null
  clickThrough: boolean
  petVisible: boolean
  skin: string
  autoStart: boolean
  theme: 'light' | 'dark'
  bubbleColor: string   // 桌宠头顶 tick 气泡背景色（CSS 颜色值）
  bubbleAlwaysOn: boolean  // 气泡常显：轮流显示每只自选，而不是随机弹出
  bubbleFontSize: number    // 气泡文字大小（px），默认 11
  clipboardWatch: boolean  // 剪贴板侦听：复制股票代码时提示加入自选
  closingReport: boolean   // 收盘自动生成总结报告
  roamEnabled: boolean     // 桌宠漫游：空闲时在桌面底部来回散步（默认开）
  trayBadge: boolean       // 托盘角标：显示组合涨跌红绿点 + hover 快览（默认开）
  bossKeyEnabled: boolean  // 老板键：全局热键一键隐藏桌宠与面板（默认开）
  bossKeyAccelerator: string  // 老板键组合键（Electron Accelerator 格式）
  indexBarEnabled: boolean // 指数温度条：桌面角落常驻一条大盘指数（默认开）
  indexBarPosition: { x: number; y: number } | null  // 温度条窗口位置
  /** 交易纪律：防追高阈值（自选涨幅 ≥ 该值提醒一次），0 = 关闭 */
  chaseHighPct: number
  /** 交易纪律：每日提醒条数上限，0 = 不限（防提醒轰炸） */
  maxAlertsPerDay: number
  /** 行情源切换提示：切到备用源 / 主源恢复时是否弹提示条（默认开） */
  dsNoticeEnabled: boolean
  /** 启动后自动检查新版本（发现新版本时提示，默认开） */
  updateCheckEnabled: boolean
  /** 今日新闻自动刷新：新闻页每 5 分钟自动拉一次（默认开） */
  newsAutoRefresh: boolean
  /** 桌宠底部新闻跑马灯：滚动展示最新快讯（默认开） */
  newsTickerEnabled: boolean
  /** 收盘后桌宠头顶「今日收益」胶囊（默认开） */
  pnlChipEnabled: boolean
  /** 盘中桌宠头顶「实时收益」胶囊（默认开） */
  livePnlEnabled: boolean
  /** 指标选股的金叉死叉提醒总开关（默认开；每只股票还有独立开关） */
  screenAlertEnabled: boolean
  /** 新闻 AI 情绪分析配置（云 LLM，默认关闭） */
  llm: LlmSettings
  /** 默认休息时段是否已并入免打扰列表（一次性迁移标记，避免用户删光后又被塞回来） */
  restRangesSeeded?: boolean
}

/**
 * 默认休息时段：午休 + 收盘后到次日开盘前。
 * 桌宠只在这两段之外、且是交易日的 09:25–11:30 / 13:00–15:00 保持活动；
 * 时段存在免打扰列表里，用户可以自己改时间或整条删掉（删光后桌宠就一直按情绪活动）。
 * 15:00–09:25 跨午夜，isDndNow 已按 t >= start || t < end 处理。
 */
export const DEFAULT_REST_RANGES: { start: string; end: string }[] = [
  { start: '11:30', end: '13:00' },
  { start: '15:00', end: '09:25' },
]

export const DEFAULT_SETTINGS: AppSettings = {
  pollIntervalMs: 3000,
  moodUpThreshold: 0.5,
  moodDownThreshold: -0.5,
  dndEnabled: true,
  // 拷贝一份：UI 里 push/splice 这个数组，不能改动模块级常量
  dndRanges: DEFAULT_REST_RANGES.map((r) => ({ ...r })),
  soundEnabled: true,
  petPosition: null,
  clickThrough: false,
  petVisible: true,
  skin: 'panda-shake-v4',
  autoStart: false,
  theme: 'light',
  bubbleColor: '#14181e',
  bubbleAlwaysOn: false,
  bubbleFontSize: 11,
  clipboardWatch: false,
  closingReport: true,
  roamEnabled: true,
  trayBadge: true,
  bossKeyEnabled: true,
  bossKeyAccelerator: 'CommandOrControl+Shift+H',
  indexBarEnabled: true,
  indexBarPosition: null,
  chaseHighPct: 7,
  maxAlertsPerDay: 0,
  dsNoticeEnabled: true,
  updateCheckEnabled: true,
  newsAutoRefresh: true,
  newsTickerEnabled: true,
  pnlChipEnabled: true,
  livePnlEnabled: true,
  screenAlertEnabled: true,
  llm: { ...DEFAULT_LLM },
}

/* ---------- IPC channel 白名单 ---------- */

export const IPC = {
  invoke: {
    watchlistList: 'watchlist/list',
    watchlistAdd: 'watchlist/add',
    watchlistRemove: 'watchlist/remove',
    watchlistReorder: 'watchlist/reorder',
    watchlistSetPosition: 'watchlist/setPosition',
    screenList: 'screen/list',
    screenAdd: 'screen/add',
    screenRemove: 'screen/remove',
    screenSetAlerts: 'screen/setAlerts',
    screenStates: 'screen/states',
    screenSignals: 'screen/signals',
    searchSuggest: 'search/suggest',
    rulesUpsert: 'rules/upsert',
    rulesDelete: 'rules/delete',
    rulesList: 'rules/list',
    settingsGet: 'settings/get',
    settingsSet: 'settings/set',
    quoteLatest: 'quote/latest',
    alertHistory: 'alert/history',
    alertResetCooldown: 'alert/resetCooldown',
    timeAlertsList: 'time-alerts/list',
    timeAlertsUpsert: 'time-alerts/upsert',
    timeAlertsDelete: 'time-alerts/delete',
    petSetInteraction: 'pet/setInteraction',
    petSetVisible: 'pet/setVisible',
    petMove: 'pet/move',
    petNudge: 'pet/nudge',
    panelOpen: 'panel/open',
    panelClose: 'panel/close',
    panelMinimize: 'panel/minimize',
    panelMaximize: 'panel/maximize',
    panelIsMaximized: 'panel/isMaximized',
    klineFetch: 'kline/fetch',
    trendsFetch: 'trends/fetch',
    skinsList: 'skins/list',
    dataSourceStatus: 'data-source/status',
    closingReports: 'closing/reports',
    closingReportsRange: 'closing/reports-range',
    clipboardCheck: 'clipboard/check',
    openExternal: 'shell/openExternal',
    indexLatest: 'index/latest',
    appVersion: 'app/version',
    updateCheck: 'update/check',
    updateDownload: 'update/download',
    updateInstall: 'update/install',
    updateStatus: 'update/status',
    newsFetch: 'news/fetch',
    llmTest: 'llm/test',
    aiNewsSignals: 'ai-news/signals',
    /** 按新闻 id 批量取研判（新闻列表标题后内联标注用） */
    aiNewsSignalsByNews: 'ai-news/signals-by-news',
  } as const,
  push: {
    quoteSnapshot: 'quote:snapshot',
    /** 指标选股列表的实时行情（与自选分开推送，避免污染组合盈亏和常显气泡） */
    screenQuote: 'screen:quote',
    /** 金叉死叉信号实时推送 */
    screenSignal: 'screen:signal',
    /** 新闻 AI 情绪研判信号实时推送 */
    aiNewsSignal: 'ai-news:signal',
    alertTriggered: 'alert:triggered',
    systemNotice: 'system:notice',
    petState: 'pet:state',
    settingsChanged: 'settings:changed',
    indexQuotes: 'index:quotes',
    updateProgress: 'update:progress',
    soundPlay: 'sound:play',
  } as const,
}

export type IpcInvokeMap = {
  [IPC.invoke.watchlistList]: () => WatchItem[]
  [IPC.invoke.watchlistAdd]: (secId: string, name: string, market: MarketType) => WatchItem
  [IPC.invoke.watchlistRemove]: (secId: string) => void
  [IPC.invoke.watchlistReorder]: (secIds: string[]) => void
  [IPC.invoke.watchlistSetPosition]: (secId: string, shares: number, costPrice: number) => void
  [IPC.invoke.screenList]: () => ScreenItem[]
  [IPC.invoke.screenAdd]: (secId: string, name: string, market: MarketType) => ScreenItem
  [IPC.invoke.screenRemove]: (secId: string) => void
  [IPC.invoke.screenSetAlerts]: (secId: string, enabled: boolean) => void
  [IPC.invoke.screenStates]: () => ScreenState[]
  [IPC.invoke.screenSignals]: (limit?: number) => ScreenSignal[]
  [IPC.invoke.searchSuggest]: (keyword: string) => SuggestItem[]
  [IPC.invoke.rulesUpsert]: (rule: AlertRule) => void
  [IPC.invoke.rulesDelete]: (ruleId: string) => void
  [IPC.invoke.rulesList]: () => AlertRule[]
  [IPC.invoke.settingsGet]: () => AppSettings
  [IPC.invoke.settingsSet]: (patch: Partial<AppSettings>) => AppSettings
  [IPC.invoke.quoteLatest]: () => QuoteSnapshot[]
  [IPC.invoke.alertHistory]: (date?: string) => AlertEvent[]
  [IPC.invoke.alertResetCooldown]: (secId: string) => void
  [IPC.invoke.timeAlertsList]: () => TimeAlert[]
  [IPC.invoke.timeAlertsUpsert]: (alert: TimeAlert) => void
  [IPC.invoke.timeAlertsDelete]: (id: string) => void
  [IPC.invoke.petSetInteraction]: (mode: 'normal' | 'clickThrough') => void
  [IPC.invoke.petSetVisible]: (visible: boolean) => void
  [IPC.invoke.petMove]: (x: number, y: number) => void
  [IPC.invoke.petNudge]: (dx: number, dy: number) => void
  [IPC.invoke.panelOpen]: () => void
  [IPC.invoke.panelClose]: () => void
  [IPC.invoke.panelMinimize]: () => void
  [IPC.invoke.panelMaximize]: () => void
  [IPC.invoke.panelIsMaximized]: () => boolean
  [IPC.invoke.klineFetch]: (secId: string, klt: number, lmt?: number) => KlinePoint[]
  [IPC.invoke.trendsFetch]: (secId: string) => TrendsResult
  [IPC.invoke.skinsList]: () => SkinInfo[]
  [IPC.invoke.dataSourceStatus]: () => DataSourceStatus
  [IPC.invoke.closingReports]: (limit?: number) => ClosingReport[]
  /** 按交易日范围回看收盘报告；空字符串表示不限制该端 */
  [IPC.invoke.closingReportsRange]: (startDate: string, endDate: string) => ClosingReport[]
  [IPC.invoke.clipboardCheck]: (text: string) => SuggestItem | null
  [IPC.invoke.openExternal]: (url: string) => void
  [IPC.invoke.indexLatest]: () => QuoteSnapshot[]
  /** 应用版本号（取自 package.json，开发态为根工程版本） */
  [IPC.invoke.appVersion]: () => string
  /** 检查 GitHub Releases 最新版本（silent=true 时不弹任何提示，仅供后台轮询） */
  [IPC.invoke.updateCheck]: (silent?: boolean) => UpdateInfo
  /** 下载匹配当前平台的安装包（进度走 update:progress 推送） */
  [IPC.invoke.updateDownload]: () => UpdateProgress
  /** 运行已下载的安装包（Windows 静默安装并退出应用） */
  [IPC.invoke.updateInstall]: () => void
  /** 读取当前更新状态（设置页首次渲染用） */
  [IPC.invoke.updateStatus]: () => UpdateStatus
  /** 拉取今日新闻（force=true 强制刷新，否则 5 分钟内走缓存） */
  [IPC.invoke.newsFetch]: (force?: boolean) => NewsResult
  /** 测试 LLM 连通性（用当前设置里的 baseUrl/key/model 发一句话） */
  [IPC.invoke.llmTest]: () => LlmTestResult
  /** 读取最近的 AI 新闻研判（面板展示用） */
  [IPC.invoke.aiNewsSignals]: (limit?: number) => AiNewsSignal[]
  /** 按新闻 id 批量读取研判（一次最多 200 个 id，返回该批新闻下的全部研判） */
  [IPC.invoke.aiNewsSignalsByNews]: (newsIds: string[]) => AiNewsSignal[]
}

/** 可用皮肤：目录名 + manifest 中显示名 */
export interface SkinInfo {
  id: string
  name: string
}

/** K 线数据点：时间/开/收/高/低/成交量/成交额/振幅 */
export interface KlinePoint {
  time: string
  open: number
  close: number
  high: number
  low: number
  volume: number
  amount: number
  amplitude: number
}

/** 分时数据点：时间/价格/均价/成交量 */
export interface TrendPoint {
  time: string
  price: number
  avg: number
  volume: number
}
export interface TrendsResult {
  preClose: number
  trends: TrendPoint[]
}
