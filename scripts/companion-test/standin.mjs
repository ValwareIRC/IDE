// A stand-in for the OS's side of the companion agreement (docs/ai/os-companion.md), to build and test
// Prism against before the OS has it. It listens on a socket file (a named pipe on Windows) and keeps
// everything in memory. `answer` decides how the user answers the OS's "Prism wants to…" question.
import { createServer } from 'node:http'
import { rmSync } from 'node:fs'

export function startStandin(path, opts = {}) {
  const answer = opts.answer ?? 'allow' // allow | deny | never
  const state = {
    consent: answer === 'allow' ? 'allowed' : answer === 'deny' ? 'denied' : 'asking',
    identity: { name: 'Mita', pronouns: 'she', persona: 'Warm, curious and teasing; loves tea.', voice: { id: 'en_US-amy', pitch: 1 }, vrm: { version: 1, sha256: 'abc123' }, version: 1 },
    memory: { version: 2, entries: [{ id: 'm_1', text: 'She prefers text over speech.', kind: 'about', at: '2026-10-31T00:00:00Z', source: 'companion' }], gone: [] },
    // the shape of the OS's GET /look, as its docs/companion-api.md gives it
    look: {
      version: 3,
      dark: true,
      colors: { bg: '#0b1020', bg2: '#141a33', surface: '#1b2140', surface_text: '#e8ecff', text: '#f2f4ff', muted: '#9aa3c7', accent: '#7aa2ff', accent2: '#ff8ad8' },
      surface_opacity: 0.72,
      blur: 14,
      radius: 14,
      shadows: true,
      material: 'frost',
      glow: 0.4,
      motion: 0.5,
      fonts: { heading: 'Fraunces', heading_files: [], body: 'Georgia', body_files: [], heading_px: 28, body_px: 15 },
      wallpaper: { kind: 'aurora', colors: ['#112244', '#224488', '#3355aa', '#88aaff'], intensity: 0.6, animated: true },
      comfort: { text_scale: 1, high_contrast: false, reduce_motion: false }
    },
    avatar: [],
    spoken: [],
    events: new Set(),
    tools: opts.tools ?? true,
    micToken: null,
    listeners: new Set(),
    requests: []
  }
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const emit = (name, data) => {
    for (const r of state.events) r.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  const gate = (res) => {
    if (state.consent === 'allowed') return true
    send(res, 403, { error: state.consent === 'denied' ? 'consent_denied' : 'consent_pending' })
    return false
  }
  const body = (req) =>
    new Promise((resolve) => {
      let b = ''
      req.on('data', (d) => (b += d))
      req.on('end', () => {
        try {
          resolve(b ? JSON.parse(b) : {})
        } catch {
          resolve({})
        }
      })
    })

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    state.requests.push(`${req.method} ${url.pathname}`)
    const p = url.pathname
    if (p === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(': hello\n\n')
      state.events.add(res)
      req.on('close', () => state.events.delete(res))
      return
    }
    if (p === '/consent/request' && req.method === 'POST') {
      state.consent = 'allowed'
      return send(res, 200, { ok: true })
    }
    if (p === '/v1/models') {
      // the real OS holds the first request while it asks the user
      if (opts.holdMs && !state.held) {
        state.held = true
        await new Promise((r) => setTimeout(r, opts.holdMs))
      }
      if (!gate(res)) return
      const data = [{ id: 'os', label: 'Stand-in mind (yours)', tools: state.tools }]
      // the model built into the computer, started only when asked for
      if (opts.local) data.push({ id: 'local', label: 'Stand-in 8B (on this computer)', tools: true, context: 16384, loaded: state.localReady, load_seconds: 2 })
      return send(res, 200, { object: 'list', data })
    }
    if (p === '/v1/chat/completions' && req.method === 'POST') {
      if (!gate(res)) return
      const b = await body(req)
      state.lastChat = b
      if (b.model === 'local' && !state.localReady) {
        state.localAsks = (state.localAsks ?? 0) + 1
        if (state.localAsks >= 2) state.localReady = true
        return send(res, 503, { error: 'loading', seconds_left: 1 })
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const chunk = (delta, finish = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      res.write(chunk({ role: 'assistant', content: 'Hello ' }))
      res.write(chunk({ content: 'from the OS.' }))
      if (b.tools?.length) res.write(chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: b.tools[0].function.name, arguments: '{}' } }] }))
      res.write(chunk({}, b.tools?.length ? 'tool_calls' : 'stop'))
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 4 } })}\n\n`)
      res.end('data: [DONE]\n\n')
      return
    }
    if (p === '/look') {
      if (!gate(res)) return
      return send(res, 200, state.look)
    }
    if (p === '/identity') return send(res, 200, state.identity)
    if (p === '/identity/vrm') {
      res.writeHead(200, { 'content-type': 'model/gltf-binary', etag: state.identity.vrm.sha256 })
      return res.end(Buffer.from('glTF-standin'))
    }
    if (p === '/memory' && req.method === 'GET') {
      if (!gate(res)) return
      const since = Number(url.searchParams.get('since') ?? 0)
      const entries = since ? [...state.memory.entries.filter((e) => e.v > since), ...state.memory.gone.filter((g) => g.v > since).map((g) => ({ id: g.id, deleted: true }))] : state.memory.entries
      return send(res, 200, { version: state.memory.version, entries: entries.map(({ v: _v, ...e }) => e) })
    }
    if (p === '/memory' && req.method === 'POST') {
      if (!gate(res)) return
      const b = await body(req)
      state.memory.version++
      let e = b.id ? state.memory.entries.find((x) => x.id === b.id) : null
      if (e) Object.assign(e, { text: b.text, v: state.memory.version })
      else {
        e = { id: `m_${state.memory.version}`, text: b.text, kind: b.kind ?? 'note', at: new Date().toISOString(), source: 'app', app: 'com.valware.prism', v: state.memory.version }
        state.memory.entries.push(e)
      }
      emit('memory', { version: state.memory.version })
      const { v: _v, ...out } = e
      return send(res, 200, out)
    }
    if (p.startsWith('/memory/') && req.method === 'DELETE') {
      if (!gate(res)) return
      const id = decodeURIComponent(p.slice('/memory/'.length))
      state.memory.entries = state.memory.entries.filter((e) => e.id !== id)
      state.memory.version++
      state.memory.gone.push({ id, v: state.memory.version })
      emit('memory', { version: state.memory.version })
      return send(res, 200, { ok: true })
    }
    if (p === '/avatar' && req.method === 'POST') {
      state.avatar.push(await body(req))
      return send(res, 200, { ok: true })
    }
    if (p === '/voice/speak' && req.method === 'POST') {
      const b = await body(req)
      state.spoken.push(b.text)
      emit('speaking', { level: 0.6, f1: 500, f2: 1500 })
      setTimeout(() => send(res, 200, { done: true }), 50)
      return
    }
    if (p === '/voice/stop') return send(res, 200, { ok: true })
    if (p === '/voice/listen/claim') {
      state.micToken = 'tok'
      return send(res, 200, { granted: true, token: 'tok' })
    }
    if (p === '/voice/listen') {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      state.listeners.add(res)
      req.on('close', () => state.listeners.delete(res))
      return
    }
    if (p === '/voice/listen/release') {
      state.micToken = null
      return send(res, 200, { ok: true })
    }
    send(res, 404, { error: 'not_found' })
  })
  if (process.platform !== 'win32') rmSync(path, { force: true })
  return new Promise((resolve) =>
    server.listen(path, () =>
      resolve({
        state,
        emit,
        hear(text, final) {
          for (const r of state.listeners) r.write(`event: ${final ? 'final' : 'partial'}\ndata: ${JSON.stringify({ text })}\n\n`)
        },
        close: () => new Promise((r) => {
          for (const e of state.events) e.end()
          for (const e of state.listeners) e.end()
          server.close(() => r())
        })
      })
    )
  )
}
