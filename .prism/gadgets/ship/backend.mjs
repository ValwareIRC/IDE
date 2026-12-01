// Everything we do to get a change from this folder onto her computer and her phone.
// It is the same four commands every time — build, build the phone app, put the APK
// somewhere the phone can fetch it, upgrade the installed copy — and doing them by hand
// means watching four walls of output go past and remembering which one failed.
//
// One job runs at a time. Its output is streamed out as it arrives, because the point of
// watching a build is seeing where it stops.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const DIST = 'C:\\Users\\Valerie\\prism\\dist'
const INSTALLED = join(process.env.LOCALAPPDATA || '', 'Programs', 'Prism', 'Prism.exe')

/** The job running now, if any. One at a time: two builds in one folder fight. */
let job = null
/** The last few hundred lines, so the panel can be rebuilt after a reload. */
let lines = []
let lastLink = ''

function say(api, text, stream = 'out') {
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    lines.push({ line, stream, at: Date.now() })
    api.emit('line', { line, stream })
  }
  if (lines.length > 400) lines = lines.slice(-400)
}

function builtVersion(api) {
  try {
    return JSON.parse(readFileSync(join(api.root, 'package.json'), 'utf8')).version || '?'
  } catch {
    return '?'
  }
}

function newest(pattern) {
  try {
    const all = readdirSync(DIST)
      .filter((f) => pattern.test(f))
      .map((f) => ({ f, at: statSync(join(DIST, f)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
    return all[0] ? { name: all[0].f, path: join(DIST, all[0].f), at: all[0].at } : null
  } catch {
    return null
  }
}

async function installedVersion(api) {
  if (!existsSync(INSTALLED)) return '(not installed)'
  const r = await api.shell(`powershell -NoProfile -Command "(Get-Item '${INSTALLED}').VersionInfo.FileVersion"`, { timeoutMs: 20000 })
  return (r.stdout || '').trim() || '?'
}

/** What each button runs. Kept here so the panel only ever says what it wants. */
function recipe(what, api) {
  const apk = newest(/^Prism-phone-.*\.apk$/)
  switch (what) {
    case 'installer':
      return { title: 'Building the installer', cmd: 'corepack', args: ['pnpm', 'dist', '--out', DIST], cwd: api.root }
    case 'apk':
      return { title: 'Building the phone app', cmd: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(api.root, 'scripts', 'apk.ps1')], cwd: api.root }
    case 'typecheck':
      return { title: 'Checking the types', cmd: 'corepack', args: ['pnpm', 'typecheck'], cwd: api.root }
    case 'upload':
      if (!apk) return { error: 'There is no phone app built yet.' }
      return { title: `Sending ${apk.name} where the phone can get it`, cmd: 'curl', args: ['-s', '-F', `file=@${apk.path}`, 'https://s.h4ks.com'], cwd: api.root, catchLink: true }
    case 'upgrade':
      return { title: 'Upgrading the installed Prism', cmd: 'powershell', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(api.root, 'scripts', 'upgrade.ps1')], cwd: api.root, note: 'Windows does this a few seconds from now, so Prism closing cannot stop it half way. Prism will come back by itself.' }
    default:
      return { error: `Nothing called ${what}.` }
  }
}

async function start(args, api) {
  if (job) return { ok: false, why: `Already ${job.title.toLowerCase()}.` }
  const r = recipe(String(args?.what || ''), api)
  if (r.error) return { ok: false, why: r.error }

  lines = []
  lastLink = ''
  api.emit('cleared', {})
  say(api, r.title + '\u2026')
  if (r.note) say(api, r.note)

  let caught = ''
  const proc = api.spawn(r.cmd, r.args, {
    cwd: r.cwd,
    shell: true,
    onData: (chunk, stream) => {
      if (r.catchLink) caught += chunk
      say(api, chunk, stream)
    },
    onExit: async (code) => {
      const was = job
      job = null
      if (r.catchLink) {
        const link = (caught.match(/https?:\/\/\S+/) || [''])[0].trim()
        if (link) {
          lastLink = link
          api.emit('link', { link, qr: await qrFor(link, api) })
        }
      }
      say(api, code === 0 ? `${was.title}: done.` : `${was.title}: stopped with code ${code}.`, code === 0 ? 'out' : 'err')
      api.emit('state', await state({}, api))
    }
  })
  job = { what: args.what, title: r.title, proc, since: Date.now() }
  api.emit('state', await state({}, api))
  return { ok: true }
}

async function qrFor(link, api) {
  try {
    const { default: QRCode } = await import('qrcode')
    return await QRCode.toDataURL(link, { margin: 1, width: 240, color: { dark: '#e9ecf4', light: '#0f1219' } })
  } catch (e) {
    api.log('no QR: ' + e.message)
    return ''
  }
}

async function state(_args, api) {
  const apk = newest(/^Prism-phone-.*\.apk$/)
  const setup = newest(/^Prism-Setup-.*\.exe$/)
  return {
    built: builtVersion(api),
    installed: await installedVersion(api),
    apk: apk ? { name: apk.name, at: apk.at } : null,
    setup: setup ? { name: setup.name, at: setup.at } : null,
    running: job ? { what: job.what, title: job.title, since: job.since } : null,
    link: lastLink,
    lines
  }
}

export default {
  async start(api) {
    api.log('ready')
  },
  async stop() {
    try {
      job?.proc.kill()
    } catch {
      /* already gone */
    }
    job = null
  },
  handlers: {
    state,
    start,
    async stop(_args, api) {
      if (!job) return { ok: false, why: 'Nothing is running.' }
      say(api, `${job.title}: stopped.`, 'err')
      job.proc.kill()
      job = null
      api.emit('state', await state({}, api))
      return { ok: true }
    },
    async qr(args, api) {
      const link = String(args?.link || lastLink)
      return link ? { link, qr: await qrFor(link, api) } : { link: '', qr: '' }
    }
  },
  tools: [
    {
      name: 'status',
      description: 'Which version of Prism is built here, which is installed on this computer, and the newest installer and phone app in the dist folder.',
      parameters: { type: 'object', properties: {} },
      async execute(_args, api) {
        const s = await state({}, api)
        return [
          `built here: ${s.built}`,
          `installed:  ${s.installed}`,
          `installer:  ${s.setup ? s.setup.name : '(none)'}`,
          `phone app:  ${s.apk ? s.apk.name : '(none)'}`,
          s.running ? `running:    ${s.running.title}` : 'running:    nothing',
          s.link ? `last link:  ${s.link}` : ''
        ]
          .filter(Boolean)
          .join('\n')
      }
    },
    {
      name: 'run',
      description: 'Build the installer, build the phone app, check the types, send the newest phone app where the phone can fetch it, or upgrade the installed Prism. Returns at once; watch it with ship_status or in the panel.',
      parameters: {
        type: 'object',
        properties: { what: { type: 'string', description: 'installer, apk, typecheck, upload or upgrade' } },
        required: ['what']
      },
      async execute(args, api) {
        const r = await start(args, api)
        return r.ok ? `Started: ${args.what}. The panel shows it as it goes.` : { content: r.why, isError: true }
      }
    },
    {
      name: 'output',
      description: 'The output of the job running now, or of the one that just finished.',
      parameters: { type: 'object', properties: { last: { type: 'number', description: 'How many lines (default 60)' } } },
      async execute(args) {
        const n = Math.max(1, Math.min(400, Number(args?.last) || 60))
        return lines.slice(-n).map((l) => l.line).join('\n') || '(nothing yet)'
      }
    }
  ]
}
