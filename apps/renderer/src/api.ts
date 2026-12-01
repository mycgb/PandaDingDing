/** 渲染层访问主进程 API 的类型安全封装 */
import type { IpcInvokeMap, AlertEvent, PetState, QuoteSnapshot, SystemNotice, AppSettings, UpdateProgress, SoundKind, ScreenSignal, AiNewsSignal } from '@shared/index'
import { IPC } from '@shared/index'

declare global {
  interface Window {
    petApi: {
      [K in keyof IpcInvokeMap]: IpcInvokeMap[K] extends (...a: infer A) => infer R
        ? (...args: A) => Promise<R>
        : never
    } & {
      on: (channel: string, cb: (...args: unknown[]) => void) => () => void
    }
  }
}

export const api = window.petApi

export function onQuote(cb: (snaps: QuoteSnapshot[]) => void): () => void {
  return api.on(IPC.push.quoteSnapshot, (s) => cb(s as QuoteSnapshot[]))
}
export function onIndexQuotes(cb: (snaps: QuoteSnapshot[]) => void): () => void {
  return api.on(IPC.push.indexQuotes, (s) => cb(s as QuoteSnapshot[]))
}
/** 指标选股列表的行情（与自选分开推送） */
export function onScreenQuote(cb: (snaps: QuoteSnapshot[]) => void): () => void {
  return api.on(IPC.push.screenQuote, (s) => cb(s as QuoteSnapshot[]))
}
/** 金叉死叉信号（桌宠气泡与面板状态同步） */
export function onScreenSignal(cb: (e: ScreenSignal) => void): () => void {
  return api.on(IPC.push.screenSignal, (e) => cb(e as ScreenSignal))
}
/** 新闻 AI 情绪研判信号（桌宠气泡） */
export function onAiNewsSignal(cb: (e: AiNewsSignal) => void): () => void {
  return api.on(IPC.push.aiNewsSignal, (e) => cb(e as AiNewsSignal))
}
export function onAlert(cb: (e: AlertEvent) => void): () => void {
  return api.on(IPC.push.alertTriggered, (e) => cb(e as AlertEvent))
}
export function onNotice(cb: (n: SystemNotice) => void): () => void {
  return api.on(IPC.push.systemNotice, (n) => cb(n as SystemNotice))
}
export function onPetState(cb: (s: PetState) => void): () => void {
  return api.on(IPC.push.petState, (s) => cb(s as PetState))
}
export function onSettingsChanged(cb: (s: AppSettings) => void): () => void {
  return api.on(IPC.push.settingsChanged, (s) => cb(s as AppSettings))
}
export function onUpdateProgress(cb: (p: UpdateProgress) => void): () => void {
  return api.on(IPC.push.updateProgress, (p) => cb(p as UpdateProgress))
}
export function onSoundPlay(cb: (kind: SoundKind) => void): () => void {
  return api.on(IPC.push.soundPlay, (k) => cb(k as SoundKind))
}
