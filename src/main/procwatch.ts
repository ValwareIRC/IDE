// Everything the agents started that is still running, across every window: what a command is running
// now, and what it left behind after it ended (a test server, a game, a watcher), with which conversation
// started it and how long it has run, so it can be stopped. Windows keeps the number of the program that
// started each one even after that program ends, which is how a leftover is traced back to its command.
// Windows is only asked while something is being followed, so it costs nothing the rest of the time.
import { spawn, execFile } from 'node:child_process'

export interface Started {
  pid: number
  name: string
  /** Its own command line, shortened. */
  commandLine: string
  startedAt: number
  /** The agent's command it came from. */
  command: string
  sessionId: string | null
  /** The command that started it has ended, and it is still running. */
  leftBehind: boolean
}

interface Shell {
  pid: number
  command: string
  sessionId: string | null
  startedAt: number
  /** When it ended; null while it runs. */
  endedAt: number | null
}

interface Proc {
  pid: number
  ppid: number
  name: string
  cmd: string
  created: number
}

/** The shells agents ran commands in: Prism's own, by number; Claude Code's, matched by their command. */
const shells = new Map<number, Shell>()
/** Programs seen descending from a shell, kept after their parents end so leftovers can be traced. */
const family = new Map<number, { shell: number; created: number }>()
/** Commands Claude asked to run, waiting to be matched to the shell Claude Code starts for them. */
const claudeAsked: Array<{ sessionId: string; command: string; at: number; taken?: boolean }> = []

let listeners = new Set<(count: number) => void>()
let timer: ReturnType<typeof setInterval> | null = null
let lastCount = -1
let looking: Promise<Started[]> | null = null

/** Prism's own agent started a command (core/agent/tools/shell.ts). */
export function shellStarted(pid: number, command: string, sessionId: string | null): void {
  shells.set(pid, { pid, command, sessionId, startedAt: Date.now(), endedAt: null })
  keepLooking()
}

export function shellEnded(pid: number): void {
  const s = shells.get(pid)
  if (s) s.endedAt = Date.now()
  // what it started is still a child of it now: look before anything else can blur that
  void look()
}

/** Claude is about to run a command; the shell Claude Code starts for it is matched by its text. */
export function claudeRuns(sessionId: string, command: string): void {
  claudeAsked.push({ sessionId, command, at: Date.now() })
  while (claudeAsked.length > 40) claudeAsked.shift()
  keepLooking()
  setTimeout(() => void look(), 2500)
}

export function onCount(cb: (count: number) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

function keepLooking(): void {
  timer ??= setInterval(() => void look(), 30_000)
}

/** Every program the agents started that still runs (Windows only; elsewhere, nothing yet). */
export function list(): Promise<Started[]> {
  return look()
}

/** Stop one, and whatever it started in turn. */
export function stop(pid: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true }, () => resolve())
    else {
      try {
        process.kill(pid)
      } catch {
        /* already gone */
      }
      resolve()
    }
  }).then(() => void look())
}

function snapshot(): Promise<Proc[]> {
  if (process.platform !== 'win32') return Promise.resolve([])
  const script =
    "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p = $_.ProcessId; q = $_.ParentProcessId; n = $_.Name; c = [string]$_.CommandLine; t = if ($_.CreationDate) { [long]([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 } } } | ConvertTo-Json -Compress"
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true })
    let out = ''
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')))
    const give = setTimeout(() => p.kill(), 20_000)
    p.on('close', () => {
      clearTimeout(give)
      try {
        const raw = JSON.parse(out) as Array<{ p: number; q: number; n: string; c: string; t: number }>
        resolve((Array.isArray(raw) ? raw : [raw]).map((r) => ({ pid: r.p, ppid: r.q, name: r.n, cmd: r.c ?? '', created: r.t })))
      } catch {
        resolve([])
      }
    })
    p.on('error', () => resolve([]))
  })
}

const QUIET = /^(conhost|openconsole|cmd|powershell|pwsh|bash|sh)\.exe$/i

function look(): Promise<Started[]> {
  looking ??= (async () => {
    try {
      const procs = await snapshot()
      const alive = new Map(procs.map((p) => [p.pid, p]))
      // Claude Code's shells: its children whose command line holds a command Claude asked to run
      const claudes = new Set(procs.filter((p) => p.ppid === process.pid && /^claude(\.exe)?$/i.test(p.name)).map((p) => p.pid))
      for (const p of procs) {
        if (!claudes.has(p.ppid) || shells.has(p.pid) || !QUIET.test(p.name)) continue
        // by its text when the command line shows it; else (Claude Code often hands the command over
        // out of sight) the command asked for just before this shell appeared
        const open = claudeAsked.filter((a) => !a.taken)
        const asked =
          open.find((a) => a.at <= p.created + 5000 && p.cmd.includes(a.command.slice(0, 60).trim())) ??
          open.filter((a) => a.at <= p.created + 1000 && p.created - a.at < 8000).sort((a, b) => b.at - a.at)[0]
        if (!asked) continue
        asked.taken = true
        shells.set(p.pid, { pid: p.pid, command: asked.command, sessionId: asked.sessionId, startedAt: p.created, endedAt: null })
      }
      // a shell that is gone has ended, whoever started it
      for (const s of shells.values()) if (s.endedAt === null && !alive.has(s.pid)) s.endedAt = Date.now()
      // follow each shell's descendants; a child is never older than its parent, which rules out reused numbers
      let grew = true
      while (grew) {
        grew = false
        for (const p of procs) {
          if (family.has(p.pid)) continue
          const parentShell = shells.get(p.ppid)
          const parent = family.get(p.ppid)
          const shell = parentShell && p.created + 2000 >= parentShell.startedAt ? p.ppid : parent && p.created + 2000 >= parent.created ? parent.shell : null
          if (shell === null) continue
          family.set(p.pid, { shell, created: p.created })
          grew = true
        }
      }
      for (const pid of family.keys()) if (!alive.has(pid)) family.delete(pid)
      for (const [pid, s] of shells) if (s.endedAt !== null && Date.now() - s.endedAt > 60_000 && ![...family.values()].some((f) => f.shell === pid)) shells.delete(pid)
      const out: Started[] = []
      for (const [pid, f] of family) {
        const p = alive.get(pid)
        const s = shells.get(f.shell)
        if (!p || !s || QUIET.test(p.name)) continue
        out.push({ pid, name: p.name, commandLine: p.cmd.replace(/\s+/g, ' ').slice(0, 300), startedAt: p.created, command: s.command, sessionId: s.sessionId, leftBehind: s.endedAt !== null })
      }
      out.sort((a, b) => Number(b.leftBehind) - Number(a.leftBehind) || a.startedAt - b.startedAt)
      const count = out.filter((x) => x.leftBehind).length
      if (count !== lastCount) {
        lastCount = count
        for (const l of listeners) l(count)
      }
      if (!shells.size && !family.size && timer) {
        clearInterval(timer)
        timer = null
      }
      return out
    } finally {
      looking = null
    }
  })()
  return looking
}

export function disposeProcWatch(): void {
  if (timer) clearInterval(timer)
  timer = null
  listeners = new Set()
}
