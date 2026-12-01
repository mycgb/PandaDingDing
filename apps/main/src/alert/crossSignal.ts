/**
 * 金叉/死叉边沿检测（纯函数，可单测）。
 *
 * 关键口径：
 * - 只用「已收盘」的 K 线判定。东财返回的最后一根是当前正在走的 5 分钟 K，
 *   它随价格实时变化，拿它判交叉会反复出现/消失。因此固定丢弃最后一根，
 *   在倒数第一、第二根「已收盘」K 线上比较。
 * - 金叉/死叉是「边沿」而非「状态」：必须上一根 DIF<=DEA 且本根 DIF>DEA 才算金叉。
 *   仅凭当前处于金叉状态就提醒，会导致每轮轮询重复响。
 * - 信号时间戳用触发那根 K 线的 time；调用方再用它做「同一根 K 线不重复触发」去重。
 */
import { calcMACD, calcKDJ, type CrossSignal, type CrossState, type KlinePoint } from '../../../../packages/shared/src/index.ts'

export interface CrossDetection {
  /** 触发信号的已收盘 K 线时间（东财格式，如 2026-12-01 10:25） */
  barTime: string
  /** 当前多空状态（供面板展示，不等于触发事件） */
  macd: CrossState
  kdj: CrossState
  /** 本根 K 线上新发生的交叉（0~2 个） */
  crosses: CrossSignal[]
  /** 触发那根 K 线的收盘价 */
  price: number | null
}

/** MACD 预热需要 26+9 根，KDJ 需要 9 根；多留余量保证 EMA 收敛 */
const MIN_BARS = 40

/** 于已收盘 K 线上检测金叉死叉；数据不足返回 null */
export function detectCrosses(klines: KlinePoint[]): CrossDetection | null {
  const valid = klines.filter((k) => k && Number.isFinite(k.close) && k.close > 0)
  // 最后一根未收盘，丢弃
  const closed = valid.slice(0, -1)
  if (closed.length < MIN_BARS) return null

  const closes = closed.map((k) => k.close)
  const highs = closed.map((k) => Math.max(k.high, k.close))
  const lows = closed.map((k) => Math.min(k.low, k.close))
  const macd = calcMACD(closes)
  const kdj = calcKDJ(highs, lows, closes)

  const i = closed.length - 1
  const prev = i - 1
  const curMacd = macd[i], prevMacd = macd[prev]
  const curKdj = kdj[i], prevKdj = kdj[prev]
  if (
    curMacd.dif === null || curMacd.dea === null || prevMacd.dif === null || prevMacd.dea === null
    || curKdj.k === null || curKdj.d === null || prevKdj.k === null || prevKdj.d === null
  ) return null

  const crosses: CrossSignal[] = []

  // MACD：DIF 上穿 DEA = 金叉，下穿 = 死叉
  if (prevMacd.dif <= prevMacd.dea && curMacd.dif > curMacd.dea) crosses.push('macdGolden')
  else if (prevMacd.dif >= prevMacd.dea && curMacd.dif < curMacd.dea) crosses.push('macdDeath')

  // KDJ：K 线上穿 D 线 = 金叉，下穿 = 死叉
  if (prevKdj.k <= prevKdj.d && curKdj.k > curKdj.d) crosses.push('kdjGolden')
  else if (prevKdj.k >= prevKdj.d && curKdj.k < curKdj.d) crosses.push('kdjDeath')

  return {
    barTime: closed[i].time,
    macd: curMacd.dif > curMacd.dea ? 'golden' : curMacd.dif < curMacd.dea ? 'death' : 'flat',
    kdj: curKdj.k > curKdj.d ? 'golden' : curKdj.k < curKdj.d ? 'death' : 'flat',
    crosses,
    price: closed[i].close,
  }
}
