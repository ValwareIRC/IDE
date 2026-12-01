// Whether ComfyUI is answering, what its work names, and when it last answered.
//
// The question "is it up yet?" kept going unanswered. The poll that would have said so
// was always started inside an agent session and killed when that session ended, so the
// answer arrived nowhere and the next turn started by asking again. This watches from
// its own process instead and remembers across restarts, so the panel and the agent read
// one record rather than each running their own commands.
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = 'http://127.0.0.1:8188'
const EVERY = 2000

/** Everything known, kept here so a tool call answers at once instead of waiting on a fetch. */
let now = {
  up: false,
  at: 0, // last time it answered
  since: 0, // when the current answering-or-not stretch began
  device: '',
  vramFree: 0,
  vramTotal: 0,
  running: [], // model files named by the job running right now
  last: [], // model files named by the job that finished most recently
  lastAt: 0,
  waiting: 0, // jobs queued behind it
  busy: false,
  changes: [] // [{ at, up, noticed }], newest last
}

// the first look cannot tell a real change from one that happened while nothing watched
let first = true
let inFlight = false
let timer = 0
let ticks = 0
let save = async () => {}
let emit = () => {}
let log = () => {}

async function ask(path, ms = 2500) {
  const r = await fetch(BASE + path, { signal: AbortSignal.timeout(ms) })
  if (!r.ok) throw new Error(path + ' said ' + r.status)
  return r.json()
}

/** The card's own name, out of "cuda:0 NVIDIA GeForce RTX 5060 Ti : cudaMallocAsync". */
function deviceName(raw) {
  const s = String(raw ?? '')
  const trimmed = s.replace(/^\s*\w+:\d+\s*/, '').split(' : ')[0].trim()
  return trimmed || s.trim()
}

/**
 * Model files a job mentions. ComfyUI never says what is actually resident in memory, so
 * the honest answer is which files the work asked for.
 */
function modelsIn(prompt) {
  const found = []
  for (const node of Object.values(prompt ?? {})) {
    for (const [key, value] of Object.entries(node?.inputs ?? {})) {
      if (typeof value === 'string' && /(ckpt|unet|model)_name$/.test(key)) found.push(value)
    }
  }
  return [...new Set(found)]
}

/** When a finished job finished, according to ComfyUI rather than to whenever we noticed. */
function finishedAt(entry) {
  for (const m of entry?.status?.messages ?? []) {
    if (!Array.isArray(m)) continue
    if (m[0] !== 'execution_success' && m[0] !== 'execution_error') continue
    const t = Number(m[1]?.timestamp ?? 0)
    if (t > 1e12) return t
  }
  return 0
}

async function look() {
  let up = false
  try {
    const stats = await ask('/system_stats')
    const dev = (stats.devices ?? [])[0] ?? {}
    now.device = deviceName(dev.name)
    now.vramFree = Number(dev.vram_free ?? 0)
    now.vramTotal = Number(dev.vram_total ?? 0)
    now.at = Date.now()
    up = true
  } catch {
    up = false
  }

  if (up !== now.up || !now.since) {
    const changed = up !== now.up
    now.up = up
    now.since = Date.now()
    if (changed) {
      now.changes.push({ at: now.since, up, noticed: first })
      if (now.changes.length > 20) now.changes.shift()
      log(up ? (first ? 'found answering' : 'answering') : 'stopped answering')
    }
    await save()
  }
  first = false

  if (!now.up) {
    now.running = []
    now.waiting = 0
    now.busy = false
    return
  }

  try {
    const q = await ask('/queue')
    const run = (q.queue_running ?? [])[0]
    now.busy = !!run
    now.running = run ? modelsIn(run[2]) : []
    now.waiting = (q.queue_pending ?? []).length
  } catch {
    // it answered a moment ago; keep what we had rather than claiming it went quiet
  }

  // the finished-job look changes rarely and costs more, so it is not every time
  if (ticks % 5 === 0 || !now.lastAt) {
    try {
      const h = await ask('/history?max_items=10')
      let best = null
      // picked by its own finishing time, because the order it comes back in is not promised
      for (const entry of Object.values(h ?? {})) {
        const at = finishedAt(entry)
        if (!best || at > best.at) best = { at, entry }
      }
      const models = modelsIn(best?.entry?.prompt?.[2])
      if (models.length) {
        now.last = models
        now.lastAt = best.at || now.lastAt || Date.now()
      }
    } catch {
      // nothing has run yet
    }
  }
}

async function tick() {
  if (inFlight) return
  inFlight = true
  ticks++
  try {
    await look()
    if (ticks % 15 === 0) await save()
    emit('state', { ...now })
  } finally {
    inFlight = false
  }
}

// graphics memory counted the way the card is sold, so a 16 GB card reads as 16 GB
const gb = (n) => (n / 1073741824).toFixed(1) + ' GB'
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
function spanOf(ms) {
  const s = Math.round((Date.now() - ms) / 1000)
  if (s < 60) return s + 's'
  const m = Math.round(s / 60)
  if (m < 60) return m + 'm'
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
}

/** The same words for the agent as the panel shows, so neither of us has a private story. */
function inWords() {
  const lines = []
  if (now.up) {
    lines.push('ComfyUI is answering' + (now.device ? ' on ' + now.device : '') +
      (now.vramTotal ? ', ' + gb(now.vramFree) + ' of ' + gb(now.vramTotal) + ' graphics memory free' : '') + '.')
    lines.push('Answering since ' + clock(now.since) + ' (' + spanOf(now.since) + ').')
    if (now.running.length) lines.push('Running now: ' + now.running.join(', ') +
      (now.waiting ? ' (' + now.waiting + ' waiting behind it)' : ''))
    else lines.push('Nothing running' + (now.waiting ? ', ' + now.waiting + ' waiting' : '') + '.')
  } else {
    lines.push('ComfyUI is not answering on 127.0.0.1 port 8188.')
    lines.push(now.at
      ? 'It last answered ' + clock(now.at) + ' (' + spanOf(now.at) + ' ago), and stopped at ' + clock(now.since) + '.'
      : 'It has not answered since this started watching.')
  }
  if (now.last.length) {
    lines.push('Last finished job used ' + now.last.join(', ') +
      (now.lastAt ? ', at ' + clock(now.lastAt) : '') + '.')
  }
  return lines.join('\n')
}

export default {
  async start(api) {
    emit = (ev, data) => api.emit(ev, data)
    log = (...a) => api.log(...a)
    save = async () => {
      await api.state.set('seen', {
        up: now.up, at: now.at, since: now.since,
        last: now.last, lastAt: now.lastAt, changes: now.changes
      })
    }
    const was = await api.state.get('seen', null)
    if (was) now = { ...now, ...was }
    first = true
    timer = setInterval(() => { void tick() }, EVERY)
    void tick()
  },

  async stop() {
    clearInterval(timer)
    await save()
  },

  handlers: {
    // the panel rebuilds its whole view from this, and the widget button calls it too
    async state() {
      await tick()
      return { ...now }
    }
  },

  tools: [
    {
      name: 'status',
      description: 'Whether ComfyUI is answering right now, which model files its work names, and when it last answered. Answers at once from a watcher that keeps running between sessions.',
      parameters: { type: 'object', properties: {} },
      async execute() {
        await tick()
        return inWords()
      }
    },
    {
      name: 'wait_until_up',
      description: 'Waits until ComfyUI answers, up to a number of seconds, then says how long it took. Use this instead of a background poll: it is not killed when a session ends.',
      parameters: {
        type: 'object',
        properties: {
          seconds: { type: 'number', description: 'How long to wait at most. 60 if left out, 180 at most.' }
        }
      },
      async execute({ seconds }) {
        const cap = Math.min(Math.max(Number(seconds) || 60, 5), 180)
        const started = Date.now()
        while (Date.now() - started < cap * 1000) {
          await tick()
          if (now.up) {
            return 'ComfyUI answered after ' + Math.round((Date.now() - started) / 1000) + 's.\n' + inWords()
          }
          await sleep(2000)
        }
        return 'ComfyUI still was not answering after ' + cap + 's. Either it was never started, or it is still loading.'
      }
    }
  ]
}
