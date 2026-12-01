import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ScreenSignalService } from './ScreenSignalService.ts'
import type { KlinePoint, ScreenItem, ScreenSignal } from '../../../../packages/shared/src/index.ts'

/**
 * 这里只测检测服务的核心状态机（基线 / 边沿 / 去重 / 开关）。
 * 不直接 new DataStore：better-sqlite3 是给 Electron 的 Node ABI 编译的，
 * 系统 node --experimental-strip-types 加载会报 NODE_MODULE_VERSION 不匹配。
 * 落库与表独立性在真机验证里检查。
 */
function makeStore() {
  const items: ScreenItem[] = [
    { secId: '1.600519', code: '600519', name: '贵州茅台', market: 1, sortOrder: 1, createdAt: '', alertsEnabled: true },
    { secId: '0.000001', code: '000001', name: '平安银行', market: 0, sortOrder: 2, createdAt: '', alertsEnabled: true },
  ]
  const signals: ScreenSignal[] = []
  return {
    items,
    signals,
    listScreenWatchlist: () => items,
    insertScreenSignal: (s: Omit<ScreenSignal, 'id'>) => {
      const e = { ...s, id: signals.length + 1 }
      signals.push(e)
      return e
    },
  }
}

/** 先跌 45 根再涨 45 根：MACD 金叉发生在下标 47（见 crossSignal.test.ts） */
const CLOSES: number[] = []
for (let i = 0; i < 45; i++) CLOSES.push(100 - i)
for (let i = 0; i < 45; i++) CLOSES.push(55 + i * 1.5)

function klines(n: number): KlinePoint[] {
  return CLOSES.slice(0, n).map((c, i) => ({
    time: `2026-12-01 ${String(i).padStart(4, '0')}`,
    open: c - 0.5, close: c, high: c + 1, low: c - 1,
    volume: 1000, amount: c * 1000, amplitude: 2,
  }))
}

/** 可控的假 K 线服务：每轮返回指定根数 */
function fakeKline(initial: number) {
  let count = initial
  return {
    setCount(n: number) { count = n },
    fetch: async (_secId: string, _klt: number, _lmt?: number) => klines(count),
  }
}

test('首次运行只建基线；边沿触发一次；同一根 K 线不重复', async () => {
  const store = makeStore()
  store.items.splice(1)   // 本用例只留一只
  const kline = fakeKline(48)   // 已收盘最后一根 = 46，尚未交叉
  const svc = new ScreenSignalService({ store: store as never, kline: kline as never })

  // 1) 首次：建立基线，不补发历史信号
  assert.deepEqual(await svc.check(new Date()), [])
  assert.equal(svc.getStates().length, 1)
  assert.equal(svc.getStates()[0].barTime, klines(48)[46].time)
  assert.equal(store.signals.length, 0)

  // 2) 同一根 K 线再查：去重
  assert.deepEqual(await svc.check(new Date()), [])

  // 3) 推进到交叉那根已收盘 K 线上：报出金叉
  kline.setCount(49)
  const fired = await svc.check(new Date())
  assert.ok(fired.some((e) => e.signal === 'macdGolden'), `实际: ${fired.map((e) => e.signal)}`)
  assert.equal(fired[0].secId, '1.600519')
  assert.equal(fired[0].barTime, klines(49)[47].time)
  assert.equal(store.signals.length, fired.length)

  // 4) 仍停在这根 K 线上：不再重复
  assert.deepEqual(await svc.check(new Date()), [])
  assert.equal(store.signals.length, fired.length)
})

test('单只股票关闭提醒后不检测；移除后状态清理', async () => {
  const store = makeStore()
  store.items[0].alertsEnabled = false
  const kline = fakeKline(49)
  const svc = new ScreenSignalService({ store: store as never, kline: kline as never })

  await svc.check(new Date())
  // 只有开启提醒的那只进入状态表
  assert.deepEqual(svc.getStates().map((s) => s.secId), ['0.000001'])

  // 移除后状态被清理
  store.items.splice(0, store.items.length)
  await svc.check(new Date())
  assert.deepEqual(svc.getStates(), [])
})

test('场外基金（market=150）跳过检测，不产生状态', async () => {
  const store = makeStore()
  store.items.splice(0, store.items.length, {
    secId: '150.000001', code: '000001', name: '某场外基金', market: 150,
    sortOrder: 1, createdAt: '', alertsEnabled: true,
  })
  const kline = fakeKline(49)
  const svc = new ScreenSignalService({ store: store as never, kline: kline as never })
  assert.deepEqual(await svc.check(new Date()), [])
  assert.deepEqual(svc.getStates(), [])
})
