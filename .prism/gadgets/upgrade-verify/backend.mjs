// Whether the last upgrade of Prism worked.
//
// An upgrade shuts Prism, and with it the agent that started it, so every upgrade
// used to end with the agent gone mid-task and the user asking "worked?" once Prism
// was back. The upgrade script already writes a log (scripts/upgrade.ps1); this reads
// it, checks the installed version and the running Prism against it, and when it finds
// a finished upgrade it has not reported yet, it tells the agent by itself.
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const LOGS = process.env.TEMP || tmpdir()
const EXE = join(process.env.LOCALAPPDATA || '', 'Programs', 'Prism', 'Prism.exe')
/** A log older than this is history, not news: it is shown but never announced. */
const NEWS_MS = 2 * 3600_000
/** An upgrade with no end written after this long has stopped partway. */
const STALL_MS = 8 * 60_000

let timer = 0
let emit = () => {}
let shell = async () => ({ code: 1, stdout: '', stderr: '' })
let latest = null

/** The newest upgrade log, by when it was last written. */
async function newestLog() {
  let best = null
  for (const n of await readdir(LOGS).catch(() => [])) {
    if (!/^prism-upgrade-.+\.log$/.test(n)) continue
    const s = await stat(join(LOGS, n)).catch(() => null)
    if (s && (!best || s.mtimeMs > best.at)) best = { name: n, at: s.mtimeMs }
  }
  return best
}

async function ask(ps) {
  const r = await shell(`powershell -NoProfile -Command "${ps}"`, { timeoutMs: 15000 }).catch(() => null)
  return r ? String(r.stdout).trim() : ''
}

async function look() {
  const log = await newestLog()
  const lines = log
    ? (await readFile(join(LOGS, log.name), 'utf8').catch(() => '')).replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : []
  const handed = lines.map((l) => /handed to Windows: (\S+) -> (\S+)/.exec(l)).find(Boolean)
  const from = handed?.[1] ?? ''
  const to = handed?.[2] ?? (log ? log.name.replace(/^prism-upgrade-|\.log$/g, '') : '')
  const failed = lines.find((l) => /FAILED/.test(l)) ?? null
  const up = lines.find((l) => l.includes(`Prism ${to} is up`)) ?? null

  const installed = await ask(`(Get-Item -LiteralPath '${EXE}' -ErrorAction SilentlyContinue).VersionInfo.FileVersion`)
  const started = (await ask("Get-Process Prism -ErrorAction SilentlyContinue | ForEach-Object { $_.StartTime.ToString('o') }"))
    .split(/\r?\n/).map((s) => Date.parse(s.trim())).filter((n) => !Number.isNaN(n))
  const runningSince = started.length ? Math.min(...started) : 0

  let verdict = 'none'
  if (log) {
    if (failed) verdict = 'failed'
    else if (up && installed === to && runningSince) verdict = 'worked'
    else if (up && installed !== to) verdict = 'mismatch'
    else if (Date.now() - log.at > STALL_MS) verdict = 'stalled'
    else verdict = 'going'
  }
  latest = { log: log ? { ...log, path: join(LOGS, log.name) } : null, lines, from, to, verdict, failed, installed, running: started.length > 0, runningSince }
  return latest
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The same words for the agent as the panel shows. */
function inWords(s) {
  const lead = {
    none: 'There is no upgrade log yet.',
    worked: `The upgrade from ${s.from} to ${s.to} worked: ${s.to} is installed and Prism is running (since ${clock(s.runningSince)}).`,
    failed: `The upgrade to ${s.to} FAILED: ${s.failed}. The installed version is ${s.installed || 'unknown'}.`,
    mismatch: `The upgrade log says ${s.to} came up, but the installed version is ${s.installed || 'unknown'}.`,
    stalled: `The upgrade to ${s.to} stopped partway: its log has no ending. The installed version is ${s.installed || 'unknown'}.`,
    going: `The upgrade to ${s.to} is still going.`
  }[s.verdict]
  const tail = s.lines.length ? `\nLog (${s.log.path}):\n${s.lines.join('\n')}` : ''
  return lead + (s.verdict !== 'worked' && !s.running ? ' Prism is not running.' : '') + tail
}

/** A finished upgrade is announced once, and only while it is news. */
async function announce(api) {
  const s = latest
  if (!s?.log || !['worked', 'failed', 'mismatch', 'stalled'].includes(s.verdict)) return
  if (Date.now() - s.log.at > NEWS_MS) return
  const key = `${s.log.name}@${s.log.at}`
  if ((await api.state.get('told', '')) === key) return
  await api.state.set('told', key)
  api.ui.toast(s.verdict === 'worked' ? 'Upgrade worked' : 'Upgrade needs a look', `Prism ${s.verdict === 'worked' ? s.to : s.installed || '?'} is installed.`)
  api.agent.send(`[Upgrade verify] ${inWords(s)}`)
}

export default {
  async start(api) {
    emit = (ev, data) => api.emit(ev, data)
    shell = (cmd, opts) => api.shell(cmd, opts)
    // Prism has just come back: give it a moment to settle before judging it
    setTimeout(async () => {
      await look()
      emit('state', latest)
      await announce(api)
    }, 4000)
    timer = setInterval(async () => {
      await look()
      emit('state', latest)
      await announce(api)
    }, 10_000)
  },

  async stop() {
    clearInterval(timer)
  },

  handlers: {
    async state() {
      return look()
    }
  },

  tools: [
    {
      name: 'status',
      description: 'Whether the last upgrade of Prism worked: its log, the installed version, and whether Prism is running. Read this instead of asking the user or opening the log by hand.',
      parameters: { type: 'object', properties: {} },
      async execute() {
        return inWords(await look())
      }
    }
  ]
}
