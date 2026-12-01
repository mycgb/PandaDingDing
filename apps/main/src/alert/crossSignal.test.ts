import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calcMACD, type KlinePoint } from '../../../../packages/shared/src/index.ts'
import { detectCrosses } from './crossSignal.ts'

/** 用收盘价序列造 K 线；high/low 留 1 元波动让 KDJ 有意义 */
function toKlines(closes: number[], count: number): KlinePoint[] {
  return closes.slice(0, count).map((c, i) => ({
    time: `2026-12-01 ${String(Math.floor(i / 12)).padStart(2, '0')}:${String((i % 12) * 5).padStart(2, '0')}`,
    open: c - 0.5, close: c, high: c + 1, low: c - 1,
    volume: 1000, amount: c * 1000, amplitude: 2,
  }))
}

/** 找最后一个 MACD 金叉所在的收盘价下标 */
function lastMacdGolden(closes: number[]): number {
  const macd = calcMACD(closes)
  let found = -1
  for (let i = 40; i < macd.length; i++) {
    const p = macd[i - 1], c = macd[i]
    if (p.dif === null || p.dea === null || c.dif === null || c.dea === null) continue
    if (p.dif <= p.dea && c.dif > c.dea) found = i
  }
  return found
}

/** 找最后一个 MACD 死叉所在的收盘价下标 */
function lastMacdDeath(closes: number[]): number {
  const macd = calcMACD(closes)
  let found = -1
  for (let i = 40; i < macd.length; i++) {
    const p = macd[i - 1], c = macd[i]
    if (p.dif === null || p.dea === null || c.dif === null || c.dea === null) continue
    if (p.dif >= p.dea && c.dif < c.dea) found = i
  }
  return found
}

test('数据不足时不产生信号', () => {
  assert.equal(detectCrosses([]), null)
  assert.equal(detectCrosses(toKlines(new Array(30).fill(10), 30)), null)
})

test('平坦行情只报告状态，不报交叉', () => {
  const det = detectCrosses(toKlines(new Array(80).fill(10), 80))
  assert.ok(det)
  assert.deepEqual(det.crosses, [])
  assert.equal(det.macd, 'flat')
  assert.equal(det.price, 10)
})

test('MACD 金叉：只在穿越那一根 K 线上报边沿', () => {
  const closes: number[] = []
  for (let i = 0; i < 45; i++) closes.push(100 - i)
  for (let i = 0; i < 45; i++) closes.push(55 + i * 1.5)
  const idx = lastMacdGolden(closes)
  assert.ok(idx > 36, '测试数据应产生 MACD 金叉')

  // 让 idx 成为最后一根「已收盘」K 线，后面再挂一根未收盘占位
  const det = detectCrosses(toKlines(closes, idx + 2))
  assert.ok(det)
  assert.ok(det.crosses.includes('macdGolden'), `实际信号: ${det.crosses.join(',')}`)
  assert.equal(det.macd, 'golden')
  assert.equal(det.barTime, toKlines(closes, idx + 2)[idx].time)
  assert.equal(det.price, closes[idx])

  // 金叉之后、未再交叉的 K 线：状态仍是 golden，但不应再报边沿
  const later = detectCrosses(toKlines(closes, idx + 5))
  assert.ok(later)
  assert.equal(later.macd, 'golden')
  assert.ok(!later.crosses.includes('macdGolden'))
})

test('MACD 死叉：下穿时报告死叉信号', () => {
  const closes: number[] = []
  for (let i = 0; i < 45; i++) closes.push(60 + i * 2)
  for (let i = 0; i < 45; i++) closes.push(150 - i)
  const idx = lastMacdDeath(closes)
  assert.ok(idx > 36, '测试数据应产生 MACD 死叉')

  const det = detectCrosses(toKlines(closes, idx + 2))
  assert.ok(det)
  assert.ok(det.crosses.includes('macdDeath'), `实际信号: ${det.crosses.join(',')}`)
  assert.equal(det.macd, 'death')
})

test('KDJ 金叉在急跌后反弹时出现', () => {
  const closes: number[] = []
  for (let i = 0; i < 45; i++) closes.push(100 - i * 1.5)
  for (let i = 0; i < 45; i++) closes.push(32.5 + i * 2)

  // 找到 KDJ 由空转多的那一根，验证能报出 kdjGolden
  let found = false
  for (let n = 40; n <= closes.length && !found; n++) {
    const det = detectCrosses(toKlines(closes, n + 1))
    if (det?.crosses.includes('kdjGolden')) found = true
  }
  assert.ok(found, '急跌反弹序列应至少出现一次 KDJ 金叉')
})
