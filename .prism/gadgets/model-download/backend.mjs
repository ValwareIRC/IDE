// Big model files, and the music server that needs them.
//
// A seven gigabyte download is slow enough that both of us end up poking at it with
// ls and curl to find out where it has got to — and it has already been interrupted
// twice, which nothing told us about until something later failed. So it is watched
// here instead: how far along, how fast, how much longer, and whether the thing that
// needs it is running.
//
// The download is a curl, resumed rather than restarted, because starting a 7 GB file
// again from nothing is the whole problem.
import { stat, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'

const COMFY_DIR = 'C:\\AI\\ComfyUI'
const COMFY_URL = 'http://127.0.0.1:8188'

/** What this machine is fetching, and where it goes. */
const WANTED = [
  {
    id: 'ace-step',
    name: 'ACE-Step 1.5',
    what: 'Writes music, and remixes a track you already have',
    url: 'https://huggingface.co/Comfy-Org/ACE-Step_ComfyUI_repackaged/resolve/main/all_in_one/ace_step_v1_3.5b.safetensors',
    to: COMFY_DIR + '\\models\\checkpoints\\ace_step_v1_3.5b.safetensors',
    needs: 'ComfyUI'
  }
]

/** id → { proc, samples: [{at, bytes}], total, error } */
const jobs = new Map()
let comfy = null
let watch = 0
let emit = () => {}
let log = () => {}

const onDisk = async (path) => {
  try { return (await stat(path)).size } catch { return 0 }
}

/** How big the finished file is, asked of the server rather than assumed. */
async function askSize(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(15000) })
    // Hugging Face serves the real length as x-linked-size; content-length on the
    // redirect is zero, which would make every bar look finished at once
    const linked = Number(r.headers.get('x-linked-size') || 0)
    return linked || Number(r.headers.get('content-length') || 0)
  } catch { return 0 }
}

/**
 * Speed from the last few seconds rather than the whole download, so pausing for a
 * minute does not make it look permanently slow.
 */
function rateOf(samples) {
  if (samples.length < 2) return 0
  const last = samples[samples.length - 1]
  const old = samples.find((s) => last.at - s.at <= 12000) ?? samples[0]
  const secs = (last.at - old.at) / 1000
  if (secs < 1) return 0
  return Math.max(0, (last.bytes - old.bytes) / secs)
}

async function look() {
  const out = []
  for (const w of WANTED) {
    const job = jobs.get(w.id)
    const bytes = await onDisk(w.to)
    if (job) {
      job.samples.push({ at: Date.now(), bytes })
      if (job.samples.length > 60) job.samples.shift()
    }
    // asked once and remembered: a download that is stopped still has to be able to
    // say what it is stopped partway through, or the bar has nothing to measure
    if (!sizes.has(w.id)) {
      const got = await askSize(w.url)
      if (got) sizes.set(w.id, got)
    }
    const total = sizes.get(w.id) ?? 0
    if (job) job.total = total
    const rate = job ? rateOf(job.samples) : 0
    const left = rate > 0 && total > bytes ? (total - bytes) / rate : 0
    out.push({
      ...w,
      bytes,
      total,
      rate,
      eta: left,
      running: !!job,
      done: total > 0 && bytes >= total,
      error: job?.error ?? null
    })
  }
  return out
}

/** The size is remembered so a closed panel still knows how big the file should be. */
const sizes = new Map()

async function comfyStats() {
  try {
    const r = await fetch(COMFY_URL + '/system_stats', { signal: AbortSignal.timeout(2500) })
    if (!r.ok) return { up: false }
    const j = await r.json()
    const dev = (j.devices ?? [])[0] ?? {}
    return {
      up: true,
      device: dev.name ? String(dev.name).split(':')[0] : '',
      vramFree: dev.vram_free ?? 0,
      vramTotal: dev.vram_total ?? 0,
      starting: false
    }
  } catch {
    return { up: false, starting: !!comfy }
  }
}

async function freeSpace() {
  try {
    const { stdout } = await shell('powershell -NoProfile -Command "(Get-PSDrive C).Free"')
    return Number(String(stdout).trim()) || 0
  } catch { return 0 }
}

let shell = async () => ({ code: 1, stdout: '', stderr: '' })

async function snapshot() {
  return { models: await look(), comfy: await comfyStats(), free: await freeSpace() }
}

function begin(api, id) {
  const w = WANTED.find((x) => x.id === id)
  if (!w) throw new Error('nothing here called ' + id)
  if (jobs.get(id)) return 'already going'
  const job = { samples: [], total: sizes.get(id) ?? 0, error: null, proc: null }
  jobs.set(id, job)

  void (async () => {
    await mkdir(dirname(w.to), { recursive: true }).catch(() => {})
    if (!job.total) {
      job.total = sizes.get(id) ?? (await askSize(w.url))
      sizes.set(id, job.total)
    }
    // -C - carries on from whatever is already on disk; --retry rides out a wobble
    const proc = api.spawn('curl', [
      '-L', '--fail', '--retry', '5', '--retry-delay', '5', '-C', '-',
      '-o', w.to, w.url
    ], {
      onExit: async (code) => {
        const bytes = await onDisk(w.to)
        const total = job.total
        jobs.delete(id)
        // curl says 33 when the server will not resume and 22 for a refusal; either
        // way the useful thing is whether the file is now the size it should be
        // The panel and a toast tell the user. The agent is told separately, because it
        // is not watching this and would otherwise only find out by being asked to look
        // — which is how this download got left stopped twice without anyone noticing.
        if (code !== 0 && (!total || bytes < total)) {
          const got = gb(bytes) + (total ? ' of ' + gb(total) : '')
          api.ui.toast('Download stopped', w.name + ' stopped at ' + got + '. Press Resume to carry on.')
          log(w.name + ' stopped (curl ' + code + ') at ' + bytes + ' of ' + total)
          api.agent.send('[Model download] ' + w.name + ' stopped early at ' + got +
            '. Nothing is lost; it resumes from there. Carry on with whatever does not need it, and say so.')
        } else {
          api.ui.toast('Download finished', w.name + ' is ready.')
          log(w.name + ' finished')
          api.agent.send('[Model download] ' + w.name + ' has finished downloading (' + gb(bytes) + '). ' +
            (w.needs ? w.needs + ' can be started now.' : ''))
        }
        emit('state', await snapshot())
      }
    })
    job.proc = proc
    log('fetching ' + w.name)
  })()
  return 'started'
}

function halt(id) {
  const job = jobs.get(id)
  if (!job) return 'not going'
  try { job.proc?.kill() } catch { /* already gone */ }
  jobs.delete(id)
  return 'stopped'
}

async function startComfy(api) {
  if ((await comfyStats()).up) return 'already running'
  if (comfy) return 'already starting'
  const python = COMFY_DIR + '\\venv\\Scripts\\python.exe'
  if (!existsSync(python)) throw new Error('no ComfyUI python at ' + python)
  comfy = api.spawn(python, ['main.py', '--listen', '127.0.0.1', '--port', '8188'], {
    cwd: COMFY_DIR,
    onExit: (code) => { comfy = null; log('ComfyUI stopped (' + code + ')') }
  })
  log('starting ComfyUI')
  return 'starting'
}

const gb = (n) => (n / 1e9).toFixed(2) + ' GB'
const mbs = (n) => (n / 1e6).toFixed(1) + ' MB/s'
function clock(secs) {
  if (!secs || !isFinite(secs)) return 'unknown'
  const m = Math.floor(secs / 60)
  if (m < 1) return Math.round(secs) + 's'
  if (m < 60) return m + 'm'
  return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
}

export default {
  async start(api) {
    emit = (ev, data) => api.emit(ev, data)
    log = (...a) => api.log(...a)
    shell = (cmd, opts) => api.shell(cmd, opts)
    // the panel is told where things stand once a second while anything is moving
    watch = setInterval(() => {
      void (async () => {
        if (!jobs.size && !comfy) {
          // nothing is happening: a slower heartbeat is enough to notice it start
          if (Date.now() % 5000 > 1200) return
        }
        emit('state', await snapshot())
      })()
    }, 1000)
    const now = await look()
    for (const m of now) if (m.total) sizes.set(m.id, m.total)
    log(now.map((m) => m.name + ' ' + gb(m.bytes) + (m.total ? ' of ' + gb(m.total) : '')).join(', '))
  },

  async stop() {
    clearInterval(watch)
    for (const [, job] of jobs) { try { job.proc?.kill() } catch { /* gone */ } }
    jobs.clear()
  },

  handlers: {
    async state() { return snapshot() },
    async begin({ id }, api) { begin(api, id); return snapshot() },
    async halt({ id }) { halt(id); return snapshot() },
    async comfy(_args, api) { await startComfy(api); return snapshot() }
  },

  tools: [
    {
      name: 'status',
      description: 'How far the big model downloads have got, how fast, how much longer, and whether the music server is running.',
      parameters: { type: 'object', properties: {} },
      async execute() {
        const s = await snapshot()
        const lines = s.models.map((m) => {
          if (m.done) return m.name + ' — ready, ' + gb(m.bytes)
          const pct = m.total ? Math.floor((m.bytes / m.total) * 100) + '%' : '?'
          if (!m.running) return m.name + ' — stopped at ' + pct + ' (' + gb(m.bytes) + (m.total ? ' of ' + gb(m.total) : '') + '), not downloading'
          return m.name + ' — ' + pct + ', ' + gb(m.bytes) + ' of ' + gb(m.total) +
            (m.rate ? ', ' + mbs(m.rate) + ', about ' + clock(m.eta) + ' left' : ', working out the speed')
        })
        lines.push('', s.comfy.up
          ? 'ComfyUI is up' + (s.comfy.device ? ' on ' + s.comfy.device : '') +
            (s.comfy.vramTotal ? ', ' + gb(s.comfy.vramFree) + ' of ' + gb(s.comfy.vramTotal) + ' graphics memory free' : '')
          : s.comfy.starting ? 'ComfyUI is starting' : 'ComfyUI is not running')
        lines.push(gb(s.free) + ' free on this disk')
        return lines.join('\n')
      }
    },
    {
      name: 'start',
      description: 'Starts or carries on a model download. It resumes from whatever is already on disk rather than starting again.',
      parameters: { type: 'object', properties: { model: { type: 'string', description: 'Which one, e.g. ace-step. Leave out for everything unfinished.' } } },
      async execute({ model }, api) {
        const s = await snapshot()
        const want = model ? s.models.filter((m) => m.id === model) : s.models.filter((m) => !m.done)
        if (!want.length) return model ? 'Nothing here called ' + model + '.' : 'Everything is already downloaded.'
        const said = []
        for (const m of want) {
          if (m.done) { said.push(m.name + ' is already here'); continue }
          begin(api, m.id)
          said.push(m.name + ' carrying on from ' + gb(m.bytes))
        }
        return said.join('\n')
      }
    },
    {
      name: 'stop',
      description: 'Stops a download. What has come down is kept, so it can carry on later.',
      parameters: { type: 'object', properties: { model: { type: 'string', description: 'Which one' } }, required: ['model'] },
      async execute({ model }) {
        const r = halt(model)
        const s = await snapshot()
        const m = s.models.find((x) => x.id === model)
        return r === 'stopped' ? 'Stopped at ' + gb(m?.bytes ?? 0) + '. Nothing lost.' : 'That one was not downloading.'
      }
    },
    {
      name: 'start_server',
      description: 'Starts ComfyUI, which is what runs the music model.',
      parameters: { type: 'object', properties: {} },
      async execute(_args, api) {
        const r = await startComfy(api)
        if (r === 'already running') return 'ComfyUI is already up.'
        return 'ComfyUI is starting. It takes most of a minute to be ready.'
      }
    }
  ]
}
