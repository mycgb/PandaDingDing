/**
 * 指标选股的 5 分钟 K 线金叉死叉检测服务（主进程单例）。
 *
 * 每轮轮询调用 check()：
 * 1) 只对「指标选股」列表里开启了提醒的股票做检测，与自选列表完全隔离；
 * 2) 用状态记忆保证同一根已收盘 K 线只处理一次（K线有 1 分钟缓存，轮询 3 秒一次）；
 * 3) 首次运行只建立基线，不把很久以前发生过的交叉当成新信号轰用户；
 * 4) 信号落库，返回的事件由 index.ts 复用现有气泡/音效/桌宠动作链路推送。
 */
import type { ScreenSignal, ScreenState } from '../../../../packages/shared/src/index.ts'
import { isOtcFund } from '../../../../packages/shared/src/index.ts'
import type { DataStore } from '../store/DataStore.ts'
import type { KlineService } from '../kline/KlineService.ts'
import { detectCrosses } from './crossSignal.ts'

export interface ScreenSignalDeps {
  store: DataStore
  kline: KlineService
  log?: (...a: unknown[]) => void
}

export class ScreenSignalService {
  /** secId -> 最近一次判定结果（含已收盘 K 线时间，用于去重） */
  private states = new Map<string, ScreenState>()
  private deps: ScreenSignalDeps

  // 不用 TS 参数属性：项目单测走 node --experimental-strip-types，不支持该语法
  constructor(deps: ScreenSignalDeps) { this.deps = deps }

  /** 面板读取当前各股票的多空状态 */
  getStates(): ScreenState[] {
    return [...this.states.values()]
  }

  /** 列表变更后清理已移除股票的残留状态 */
  prune(activeSecIds: string[]): void {
    const active = new Set(activeSecIds)
    for (const id of this.states.keys()) if (!active.has(id)) this.states.delete(id)
  }

  /**
   * 检测一轮。调用方负责先判断交易时段（仅连续竞价）。
   * @returns 本轮新发生的信号（已落库）
   */
  async check(now: Date): Promise<ScreenSignal[]> {
    const items = this.deps.store.listScreenWatchlist()
    this.prune(items.map((i) => i.secId))
    const out: ScreenSignal[] = []

    for (const item of items) {
      if (!item.alertsEnabled) continue
      // 场外基金是净值型，push2 无 K 线；跳过而不是反复打日志
      if (isOtcFund(item.market)) continue
      try {
        const klines = await this.deps.kline.fetch(item.secId, 5, 100)
        const det = detectCrosses(klines)
        if (!det) continue

        const prev = this.states.get(item.secId)
        // 同一根已收盘 K 线只处理一次
        if (prev?.barTime === det.barTime) continue

        const state: ScreenState = {
          secId: item.secId, macd: det.macd, kdj: det.kdj,
          barTime: det.barTime, computedAt: now.getTime(),
        }
        this.states.set(item.secId, state)

        // 首次运行：建立基线，历史交叉不算新信号
        if (!prev) continue

        for (const signal of det.crosses) {
          const fired = this.deps.store.insertScreenSignal({
            secId: item.secId, secName: item.name, signal,
            barTime: det.barTime, price: det.price,
            triggeredAt: new Date().toISOString(),
          })
          out.push(fired)
          this.deps.log?.('[screen] 金叉死叉', item.name, signal, det.barTime)
        }
      } catch (e) {
        this.deps.log?.('[screen] 检测失败', item.secId, e)
      }
    }
    return out
  }

  /** 手动重置状态（调试/测试用：下次 check 会重建基线而不发信号） */
  clear(): void { this.states.clear() }
}
