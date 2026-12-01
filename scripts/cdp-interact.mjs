// 真机验证桌宠部位彩蛋：用 CDP Input 模拟真实鼠标单击头/肚/脚，读取 __petDebug 与气泡 DOM。
// 用法：node scripts/cdp-interact.mjs [head|belly|feet|all]
import { setTimeout as sleep } from 'node:timers/promises'

const which = process.argv[2] || 'all'
const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const target = list.find((t) => t.type === 'page' && t.url.includes('window=pet'))
if (!target) {
  console.error('pet target not found. pages:', list.map((t) => `${t.type} ${t.url}`))
  process.exit(1)
}

const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
}
await new Promise((r) => { ws.onopen = r })

function send(method, params = {}) {
  return new Promise((resolve) => {
    const myId = ++id
    pending.set(myId, resolve)
    ws.send(JSON.stringify({ id: myId, method, params }))
  })
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return r.result?.result?.value
}

const metrics = await send('Page.getLayoutMetrics')
const vw = metrics.result?.layoutViewport?.clientWidth ?? 160
const vh = metrics.result?.layoutViewport?.clientHeight ?? 254
// 命中区：left 12% width 76% / top 18% height 78%；按各区中点取点击 Y
const hitTop = vh * 0.18
const hitH = vh * 0.78
const cx = Math.round(vw / 2)
const zones = {
  head: Math.round(hitTop + hitH * 0.17),
  belly: Math.round(hitTop + hitH * 0.50),
  feet: Math.round(hitTop + hitH * 0.84),
}
console.log(`viewport ${vw}x${vh}; click X=${cx}; zones Y=${JSON.stringify(zones)}`)

const mouse = (type, x, y, button = 'left', buttons = 1) =>
  send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount: 1 })

const todo = which === 'all' ? ['head', 'belly', 'feet'] : [which]
for (const zone of todo) {
  const y = zones[zone]
  await mouse('mousePressed', cx, y)
  await sleep(40)
  await mouse('mouseReleased', cx, y, 'left', 0)
  await sleep(420)   // 等待 280ms 单击延迟 + 动作切换
  const snap = await evaluate(`JSON.stringify({
    action: window.__petDebug?.action,
    interact: window.__petDebug?.interact,
    interactAction: window.__petDebug?.interactAction,
    bubbles: [...document.querySelectorAll('.bubble-text')].map(e => e.textContent),
  })`)
  console.log(`${zone}:`, snap)
  // 等彩蛋恢复，避免影响下一次判定
  await sleep(1500)
}

ws.close()
process.exit(0)
