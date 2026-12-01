// 验证彩蛋不误触：① 拖拽不产生 interact；② 双击打开面板且不弹彩蛋气泡。
import { setTimeout as sleep } from 'node:timers/promises'

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json()
const target = list.find((t) => t.type === 'page' && t.url.includes('window=pet'))
if (!target) { console.error('pet target not found'); process.exit(1) }
const ws = new WebSocket(target.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
}
await new Promise((r) => { ws.onopen = r })
const send = (method, params = {}) => new Promise((resolve) => {
  const myId = ++id
  pending.set(myId, resolve)
  ws.send(JSON.stringify({ id: myId, method, params }))
})
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true })
  return r.result?.result?.value
}
const mouse = (type, x, y, button = 'left', buttons = 1, clickCount = 1) =>
  send('Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount })

const cx = 80, cy = 145
const snap = `JSON.stringify({interact: window.__petDebug?.interact, action: window.__petDebug?.action, bubbles: [...document.querySelectorAll('.bubble-text')].map(e=>e.textContent)})`

// ① 拖拽：按下→移动→松开
await evaluate("window.__petDebug && (window.__petDebug.interact = undefined)")
await mouse('mousePressed', cx, cy)
for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', cx + i * 8, cy); await sleep(25) }
await mouse('mouseReleased', cx + 64, cy, 'left', 0)
await sleep(450)
console.log('after drag:', await evaluate(snap))
// 拖回去，免得影响后续
await mouse('mousePressed', cx + 64, cy)
for (let i = 8; i >= 1; i--) { await mouse('mouseMoved', cx + i * 8, cy); await sleep(25) }
await mouse('mouseReleased', cx, cy, 'left', 0)
await sleep(300)

// ② 双击：两次 clickCount 递增的点击序列
await evaluate("window.__petDebug && (window.__petDebug.interact = undefined)")
await mouse('mousePressed', cx, cy, 'left', 1, 1)
await mouse('mouseReleased', cx, cy, 'left', 0, 1)
await sleep(60)
await mouse('mousePressed', cx, cy, 'left', 1, 2)
await mouse('mouseReleased', cx, cy, 'left', 0, 2)
await sleep(450)
console.log('after dblclick:', await evaluate(snap))
// 面板窗口是否出现
const pages = await (await fetch('http://127.0.0.1:9223/json/list')).json()
console.log('panel page exists:', pages.some((t) => t.url.includes('window=panel')))

ws.close()
process.exit(0)
