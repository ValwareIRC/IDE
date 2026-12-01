// Whether the build is running, what it last said, and whether the installer has
// turned up in prism\dist.
//
// Written because the build kept dying halfway. A build started by the agent is one of
// Prism's own shell jobs, and Prism kills every one of them when a turn ends or when it
// quits — so two builds in a row were killed partway, and the notification that should
// have said so never arrived either, which left the agent poking at dist with ls to
// guess. So the build lives here instead: this panel's backend is its own process, out
// of reach of a turn ending, and when the build finishes it tells the agent directly
// rather than leaving anyone to poll for it.
import { readFile, readdir, stat } from 'node:fs/promises'

const WORK = 'C:\\Users\\Valerie\\prism-work'
const DIST = 'C:\\Users\\Valerie\\prism\\dist'

/** The build in hand: null until one is started, and kept afterwards so its result stays readable. */
let build = null
let watch = 0
let emit = () => {}
let log = () => {}
let agent = () => {}
let toast = () => {}

/** The version being built, read from the project rather than remembered. */
async function version() {
  try {
    return String(JSON.parse(await readFile(WORK + '\\package.json', 'utf8')).version ?? '')
  } catch {
    return ''
  }
}

async function installerFor(v) {
  if (!v) return null
  const name = `Prism-Setup-${v}.exe`
  try {
    const s = await stat(DIST + '\\' + name)
    return { name, at: s.mtimeMs, size: s.size }
  } catch {
    return null
  }
}

/** The newest installer of any version, so building the wrong one is obvious. */
async function newestInstaller() {
  try {
    const names = (await readdir(DIST)).filter((n) => /^Prism-Setup-.+\.exe$/.test(n))
    let best = null
    for (const n of names) {
      const s = await stat(DIST + '\\' + n).catch(() => null)
      if (s && (!best || s.mtimeMs > best.at)) best = { name: n, at: s.mtimeMs, size: s.size }
    }
    return best
  } catch {
    return null
  }
}

async function snapshot() {
  const v = await version()
  return {
    version: v,
    running: !!build && !build.done,
    startedAt: build?.at ?? 0,
    endedAt: build?.endedAt ?? 0,
    code: build?.code ?? null,
    stopped: build?.stopped ?? false,
    lines: build ? build.lines.slice(-14) : [],
    installer: await installerFor(v),
    newest: await newestInstaller()
  }
}

function begin(api) {
  if (build && !build.done) return 'already building'
  const job = { at: Date.now(), endedAt: 0, lines: [], code: null, done: false, stopped: false, proc: null }
  build = job

  const keep = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      const t = line.trim()
      if (t) job.lines.push(t)
    }
    // only the tail is ever shown or reported, so the rest is not worth holding
    if (job.lines.length > 200) job.lines.splice(0, job.lines.length - 200)
  }

  job.proc = api.spawn('corepack', ['pnpm', 'dist', '--out', DIST], {
    cwd: WORK,
    shell: true,
    onData: keep,
    onExit: (code) => {
      void (async () => {
        job.done = true
        job.code = code
        job.endedAt = Date.now()
        const v = await version()
        const made = await installerFor(v)
        const mins = Math.max(0.1, Math.round((job.endedAt - job.at) / 6000) / 10)
        if (job.stopped) {
          log('build stopped by hand')
          agent(`[Build watch] The build of Prism ${v} was stopped by hand after ${mins} minutes. Nothing was installed.`)
        } else if (code === 0 && made) {
          toast('Build finished', `Prism ${v} took ${mins} minutes.`)
          log(`built ${v} in ${mins}m`)
          agent(`[Build watch] Prism ${v} is built — ${mins} minutes. The installer is ${DIST}\\${made.name}. Upgrading is what comes next.`)
        } else {
          toast('Build failed', `Prism ${v} did not build.`)
          log(`build failed (${code})`)
          agent(`[Build watch] The build of Prism ${v} ended after ${mins} minutes without an installer (it exited ${code}). Do not report it as done. The last of what it said:\n${job.lines.slice(-8).join('\n') || '(it said nothing)'}`)
        }
        emit('state', await snapshot())
      })()
    }
  })
  log('building')
  return 'started'
}

function halt() {
  if (!build || build.done) return 'not building'
  build.stopped = true
  try {
    build.proc?.kill()
  } catch {
    /* already gone */
  }
  return 'stopping'
}

const mb = (n) => (n / 1e6).toFixed(1) + ' MB'
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
function mins(from, to) {
  const m = Math.max(0, (to || Date.now()) - from) / 60000
  return m < 1 ? Math.round(m * 60) + ' seconds' : m.toFixed(1) + ' minutes'
}

/** The same words for the agent as the panel shows, so neither of us has a private story. */
async function inWords() {
  const s = await snapshot()
  const out = []
  if (s.running) {
    out.push(`Building Prism ${s.version} — ${mins(s.startedAt, 0)} so far.`)
    out.push(s.lines.length ? 'Last said: ' + s.lines[s.lines.length - 1] : 'It has not said anything yet.')
  } else if (!s.startedAt) {
    out.push(`Not building. The project is at ${s.version}.`)
  } else if (s.stopped) {
    out.push(`The last build of ${s.version} was stopped by hand.`)
  } else if (s.code === 0 && s.installer) {
    out.push(`Built Prism ${s.version} in ${mins(s.startedAt, s.endedAt)}.`)
  } else {
    out.push(`The last build of ${s.version} ended without an installer (it exited ${s.code}).`)
    if (s.lines.length) out.push('The last of what it said:\n' + s.lines.slice(-6).join('\n'))
  }
  out.push(s.installer
    ? `The installer for ${s.version} is there: ${s.installer.name}, ${mb(s.installer.size)}, ${clock(s.installer.at)}.`
    : `There is no installer for ${s.version} yet.` + (s.newest ? ` The newest in dist is ${s.newest.name} from ${clock(s.newest.at)}.` : ''))
  return out.join('\n')
}

export default {
  async start(api) {
    emit = (ev, data) => api.emit(ev, data)
    log = (...a) => api.log(...a)
    agent = (text) => api.agent.send(text)
    toast = (title, detail) => api.ui.toast(title, detail)
    // the panel is told where things stand once a second while a build is moving
    watch = setInterval(() => {
      void (async () => {
        // nothing building: a slower heartbeat is enough to notice an installer appear
        if (!build || build.done) {
          if (Date.now() % 5000 > 1200) return
        }
        emit('state', await snapshot())
      })()
    }, 1000)
    const v = await version()
    const made = await installerFor(v)
    log(`${v}${made ? ' is built' : ' has no installer yet'}`)
  },

  async stop() {
    clearInterval(watch)
  },

  handlers: {
    async state() {
      return snapshot()
    },
    async begin(_args, api) {
      begin(api)
      return snapshot()
    },
    async halt() {
      halt()
      return snapshot()
    }
  },

  tools: [
    {
      name: 'status',
      description: 'Whether the build is running, what it last said, and whether the installer for the current version is in prism\\dist. Answers at once, and is not killed when a session ends.',
      parameters: { type: 'object', properties: {} },
      async execute() {
        return inWords()
      }
    },
    {
      name: 'start',
      description: 'Starts the Electron build (pnpm dist) in this panel\'s own process, so a turn ending cannot kill it. Returns at once; the agent is told when it finishes.',
      parameters: { type: 'object', properties: {} },
      async execute(_args, api) {
        const r = begin(api)
        if (r === 'already building') return 'A build is already running.\n' + (await inWords())
        const v = await version()
        return `Building Prism ${v}. It takes a few minutes, and you will be told when it ends — do not poll for it.`
      }
    },
    {
      name: 'stop',
      description: 'Stops the build that is running. Nothing is installed.',
      parameters: { type: 'object', properties: {} },
      async execute() {
        return halt() === 'not building' ? 'No build was running.' : 'Stopping the build.'
      }
    }
  ]
}
