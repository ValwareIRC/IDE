// Drives the test window (scripts/test-window.ps1, debug port 9223): evaluates script in its page, or
// saves a picture of it. Never the everyday Prism, which has no debug port.
//   node scripts/room-test/cdp.mjs eval "<expression>"
//   node scripts/room-test/cdp.mjs shot <file.png>
import { writeFileSync } from 'node:fs'

const [, , what, arg] = process.argv
let out = ''
const targets = await (await fetch('http://127.0.0.1:9223/json')).json()
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools'))
if (!page) throw new Error('no test window page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => {
  ws.onopen = r
  ws.onerror = j
})
let n = 0
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++n
    const t = setTimeout(() => reject(new Error(`${method} timed out`)), 60_000)
    const on = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id !== id) return
      clearTimeout(t)
      ws.removeEventListener('message', on)
      m.error ? reject(new Error(m.error.message)) : resolve(m.result)
    }
    ws.addEventListener('message', on)
    ws.send(JSON.stringify({ id, method, params }))
  })
if (what === 'eval') {
  const r = await call('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true })
  out = JSON.stringify(r.result.value ?? r.exceptionDetails?.exception?.description ?? r.result, null, 2)
} else if (what === 'shot') {
  const r = await call('Page.captureScreenshot', { format: 'png' })
  writeFileSync(arg, Buffer.from(r.data, 'base64'))
  out = `saved ${arg}`
}
ws.close()
// a large result written to a pipe is lost if the process ends before it is flushed
process.stdout.write(`${out}\n`, () => process.exit(0))
