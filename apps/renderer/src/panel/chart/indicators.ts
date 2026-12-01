/**
 * 兼容层：指标实现已上移到 packages/shared/src/indicators.ts，
 * 让主进程的金叉死叉提醒与这里的 K 线浮层共用同一份口径。
 * 旧 import 路径保持不变，避免改动所有调用点。
 */
export * from '@shared/indicators'
