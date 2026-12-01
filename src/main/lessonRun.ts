// Playing a lesson by itself, start to end, so it can be checked or recorded without anyone at the
// controls, and without touching the Prism you are using.
//
// It runs in a second Prism with a throwaway profile and a scratch project, so nothing of yours is on
// its screen (no projects, conversations or messages) and nothing it does reaches your settings. When
// the lesson has a sandbox, its terminal is a shell in a fresh Docker container that is deleted
// afterwards: the commands really run (a compiler really compiles) but cannot touch this computer.
//
// Two halves: playLesson, in your Prism, sets it all up and waits for the result; the second Prism
// reads what to play from PRISM_LESSON_RUN (runRequest) and hands back how it went (finishRun).
import { app, BrowserWindow, desktopCapturer, screen, session } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export interface LessonStepLog {
  i: number
  do: string
  caption: string | null
  narrate: string | null
  startMs: number
  endMs: number
  ok: boolean
  why: string | null
  /** For a failed step: the last 40 lines the terminal showed. */
  output?: string
}

export interface LessonRunLog {
  ok: boolean
  title: string
  steps: LessonStepLog[]
  why: string | null
  /** How long setting up the sandbox took, before the lesson started (not on screen). */
  setupMs?: number
  /** With record: the film (WebM, VP9), its size and frame rate, and pictures from its start, middle and end. */
  video?: string
  size?: [number, number]
  fps?: number
  frames?: { first: string; middle: string; last: string }
  /** A picture of the window as each step began, by step number. */
  stepFrames?: string[]
}

interface Sandbox {
  image: string
  network?: 'none' | 'internet'
  user?: string
  mount?: string
  setup?: string[]
}

interface Lesson {
  title: string
  steps: Array<{ do: string; timeout?: number }>
  sandbox?: Sandbox
  stage?: Array<{ path: string; content: string }>
}

/** What the second Prism is told, in a file named by PRISM_LESSON_RUN. */
interface RunRequest {
  demo: Lesson
  sandboxed: boolean
  log: string
  /** Where the second Prism keeps saying how far it has got. */
  progress: string
  /** Filming it: the folder the film and pictures go in. */
  film?: string
}

// ------------------------------------------------------------------ the second Prism

export function runRequest(): { demo: unknown; sandboxed: boolean; record: boolean } | null {
  const file = process.env['PRISM_LESSON_RUN']
  if (!file) return null
  try {
    const r = JSON.parse(readFileSync(file, 'utf8')) as RunRequest
    return { demo: r.demo, sandboxed: r.sandboxed, record: !!r.film }
  } catch {
    return null
  }
}

/** Writes how the lesson went where the first Prism is waiting for it, then closes this Prism. */
export function finishRun(log: unknown): void {
  const file = process.env['PRISM_LESSON_RUN']
  if (!file) return
  try {
    const r = JSON.parse(readFileSync(file, 'utf8')) as RunRequest
    writeFileSync(r.log, JSON.stringify(log, null, 2))
  } finally {
    setTimeout(() => app.quit(), 500)
  }
}

/** How far the lesson has got: kept up to date, for a run that is stopped or runs out of time. */
export function runProgress(p: unknown): void {
  const file = process.env['PRISM_LESSON_RUN']
  if (!file) return
  try {
    const r = JSON.parse(readFileSync(file, 'utf8')) as RunRequest
    writeFileSync(r.progress, JSON.stringify(p))
  } catch {
    /* the next report will do */
  }
}

function filmDir(): string | null {
  const file = process.env['PRISM_LESSON_RUN']
  if (!file) return null
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as RunRequest).film ?? null
  } catch {
    return null
  }
}

export function runFilm(piece: Uint8Array): void {
  const dir = filmDir()
  if (dir) appendFileSync(join(dir, 'lesson.webm'), Buffer.from(piece))
}

export async function runFrame(name: string): Promise<void> {
  const dir = filmDir()
  const win = BrowserWindow.getAllWindows()[0]
  if (!dir || !win || !/^[\w-]+$/.test(name)) return
  const img = await win.webContents.capturePage()
  writeFileSync(join(dir, `${name}.png`), img.toPNG())
}

/**
 * A Prism started to play a lesson: its browser kept to the lesson's documentation, and when it is filmed, a
 * window laid out as 1920 by 1080 (shrunk to fit a smaller screen, and the film scaled back up), drawn at full
 * speed even when covered, and offering its own picture, and only that, to be filmed.
 */
export function prepareLessonRunner(): void {
  guardLessonBrowser()
  const req = runRequest()
  if (!req?.record) return
  app.on('browser-window-created', (_e, win) => {
    win.webContents.setBackgroundThrottling(false)
    const area = screen.getDisplayMatching(win.getBounds()).workAreaSize
    const scale = Math.min(1, (area.width - 20) / 1920, (area.height - 20) / 1080)
    const w = Math.floor(1920 * scale)
    const h = Math.floor(1080 * scale)
    win.setMinimumSize(Math.min(w, 600), Math.min(h, 400))
    win.setContentSize(w, h)
    win.center()
    win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(scale))
  })
  session.defaultSession.setDisplayMediaRequestHandler((_req, answer) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win) return answer({})
    void desktopCapturer.getSources({ types: ['window'] }).then((all) => {
      const mine = all.find((s) => s.id === win.getMediaSourceId())
      answer(mine ? { video: mine } : {})
    })
  })
}

export const isLessonRunner = (): boolean => !!process.env['PRISM_LESSON_RUN']

// ------------------------------------------------------------------ your Prism

function run(file: string, args: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0
      resolve({ code, out: `${stdout}${stderr}`.trim() })
    })
  })
}

function dockerExe(): string {
  const known = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'
  return process.platform === 'win32' && existsSync(known) ? known : 'docker'
}

/** Docker answering, starting Docker Desktop if it is installed but not running. */
async function dockerReady(docker: string): Promise<void> {
  if ((await run(docker, ['info'], 20_000)).code === 0) return
  const desktop = 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe'
  if (process.platform !== 'win32' || !existsSync(desktop)) throw new Error('Docker is not running, so the lesson has nowhere safe to run its commands. Start Docker and try again.')
  // through the shell, as a double-click would: started straight from here, Docker Desktop keeps copies of
  // Prism's open ports and holds them long after Prism has closed
  spawn('explorer.exe', [desktop], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  const until = Date.now() + 180_000
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 4000))
    if ((await run(docker, ['info'], 20_000)).code === 0) return
  }
  throw new Error('Docker Desktop did not start within 3 minutes, so the lesson has nowhere safe to run its commands.')
}

/**
 * What a lesson's container may use. Never privileged, and the scratch project is its only folder from
 * this computer; on top of that it gets a share of the processor and memory, and a ceiling on how many
 * programs it can start, so a runaway build or a fork bomb stays inside it.
 */
const LIMITS = ['--cpus', '4', '--memory', '6g', '--memory-swap', '6g', '--pids-limit', '1024', '--cap-drop', 'NET_RAW', '--cap-drop', 'SYS_ADMIN']

/**
 * Set in every container: package installs never stop to ask a question (tzdata asks which part of the world
 * you are in, and nobody is there to answer), and the clock is UTC.
 */
const QUIET_SETUP = ['-e', 'DEBIAN_FRONTEND=noninteractive', '-e', 'TZ=Etc/UTC']

/** Quotes one word for sh. */
const sh = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** A fresh container for the lesson, set up as it asks, its shell reporting how each command ends. */
async function makeSandbox(box: Sandbox, project: string, note: (s: string) => void): Promise<{ docker: string; name: string; shell: { file: string; args: string[] } }> {
  if (!box.image || typeof box.image !== 'string') throw new Error('The lesson\'s sandbox needs an image, for example "debian:12".')
  const docker = dockerExe()
  await dockerReady(docker)
  const name = `prism-lesson-${randomUUID().slice(0, 8)}`
  const mount = box.mount || '/work'
  note(`starting a ${box.image} container`)
  const made = await run(docker, ['run', '-d', '--name', name, '--hostname', 'lesson', '--network', box.network === 'internet' ? 'bridge' : 'none', ...LIMITS, '-v', `${project}:${mount}`, '-w', mount, ...QUIET_SETUP, box.image, 'sleep', 'infinity'], 15 * 60_000)
  if (made.code !== 0) throw new Error(`The sandbox would not start: ${made.out.slice(-600)}`)
  const asRoot = async (cmd: string, why: string): Promise<void> => {
    const r = await run(docker, ['exec', '-u', 'root', name, 'sh', '-c', cmd], 20 * 60_000)
    if (r.code !== 0) throw new Error(`${why} failed (exit ${r.code}): ${cmd}\n${r.out.slice(-800)}`)
  }
  try {
    for (const cmd of box.setup ?? []) {
      note(`setting up: ${cmd.slice(0, 80)}`)
      await asRoot(cmd, 'Setting up the sandbox')
    }
    const user = box.user || 'root'
    // The shell's own report of each finished command, which the lesson player reads (renderer/src/demo/player.ts).
    // It is a start-up file of its own, outside the user's home: a lesson may give its user any home (the project
    // folder, say), and one without the usual files never ran a line put in ~/.bashrc, so no command ever ended.
    // It sets up the shell as a login would, then puts the report first, so nothing the user's files do removes it.
    const rc = [
      '[ -f /etc/profile ] && . /etc/profile',
      'if [ -f ~/.profile ]; then . ~/.profile; elif [ -f ~/.bashrc ]; then . ~/.bashrc; fi',
      `__prism_report() { printf '\\033]633;D;%s\\007' "$?"; }`,
      'PROMPT_COMMAND="__prism_report${PROMPT_COMMAND:+;$PROMPT_COMMAND}"'
    ].join('\n')
    await asRoot(`printf '%s\\n' ${sh(rc)} > /etc/prism-lesson.rc && chmod 644 /etc/prism-lesson.rc && { chown -R ${sh(user)} ${sh(mount)} 2>/dev/null; true; }`, 'Preparing the terminal')
    return { docker, name, shell: { file: docker, args: ['exec', '-it', '-u', user, '-w', mount, '-e', 'TERM=xterm-256color', ...QUIET_SETUP, name, 'bash', '--rcfile', '/etc/prism-lesson.rc', '-i'] } }
  } catch (e) {
    await run(docker, ['rm', '-f', name], 60_000)
    throw e
  }
}

/**
 * Deletes a finished run's folder. It runs on a timer, where a thrown error would bring up an error box over
 * Prism, so nothing here may throw: Windows' rmdir takes what Node cannot (a Linux link is a directory to
 * it), and what still will not go is left for the system's own temp clean-up.
 */
async function tidy(dir: string): Promise<void> {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
    return
  } catch {
    /* tried another way below */
  }
  if (process.platform === 'win32') await run('cmd.exe', ['/d', '/c', 'rmdir', '/s', '/q', dir], 60_000).catch(() => null)
}

/** The longest a lesson could reasonably take, from its own waits, so a stuck one is given up on. */
function limitOf(lesson: Lesson): number {
  const waits = lesson.steps.reduce((n, s) => n + (s.do === 'await.output' ? (s.timeout ?? 20_000) : s.do === 'terminal' ? 30_000 : 15_000), 0)
  // in a sandbox a terminal step lasts as long as its command (an install, a compile), which its own waits do not
  // say: such a lesson gets at least an hour, and each command its own half hour (renderer/src/demo/player.ts)
  return Math.min(3 * 3600_000, Math.max(waits + 5 * 60_000, lesson.sandbox ? 60 * 60_000 : 0))
}

/**
 * Plays a lesson in a second Prism and returns how each step went. `note` hears what is happening,
 * for anyone waiting. Everything it made (the profile, the scratch project, the container) is gone
 * when it returns.
 */
export async function playLesson(lesson: Lesson, opts: { note?: (s: string) => void; signal?: AbortSignal; film?: string } = {}): Promise<LessonRunLog> {
  const note = opts.note ?? (() => {})
  if (!lesson || typeof lesson.title !== 'string' || !Array.isArray(lesson.steps) || !lesson.steps.length) throw new Error('A lesson needs a title and at least one step.')
  const dir = mkdtempSync(join(tmpdir(), 'prism-lesson-'))
  const profile = join(dir, 'profile')
  const project = join(dir, 'project')
  mkdirSync(profile, { recursive: true })
  mkdirSync(project, { recursive: true })
  // a fresh profile would start on the welcome screen: this one opens straight onto the scratch project
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ onboarded: true, recentWorkspaces: [project] }))
  const logFile = join(dir, 'log.json')
  const progressFile = join(dir, 'progress.json')
  const reqFile = join(dir, 'request.json')
  let box: Awaited<ReturnType<typeof makeSandbox>> | null = null
  const t0 = Date.now()
  try {
    if (lesson.sandbox) box = await makeSandbox(lesson.sandbox, project, note)
    const setupMs = Date.now() - t0
    writeFileSync(reqFile, JSON.stringify({ demo: lesson, sandboxed: !!box, log: logFile, progress: progressFile, ...(opts.film ? { film: opts.film } : {}) } satisfies RunRequest))
    note('playing the lesson')
    const env: Record<string, string> = { ...(process.env as Record<string, string>), PRISM_USER_DATA: profile, PRISM_LESSON_RUN: reqFile }
    delete env['ELECTRON_RUN_AS_NODE']
    if (box) env['PRISM_LESSON_SHELL'] = JSON.stringify(box.shell)
    // in development the program is Electron, which needs the app's folder; installed, it is Prism itself
    const args = process.defaultApp ? [app.getAppPath()] : []
    const child = spawn(process.execPath, args, { env, stdio: 'ignore', windowsHide: false })
    const limit = limitOf(lesson)
    const ended = await new Promise<'done' | 'gone' | 'late' | 'stopped'>((resolve) => {
      const timer = setTimeout(() => resolve('late'), limit)
      const poll = setInterval(() => {
        if (existsSync(logFile)) {
          clearInterval(poll)
          clearTimeout(timer)
          resolve('done')
        }
      }, 1000)
      child.on('exit', () => setTimeout(() => {
        clearInterval(poll)
        clearTimeout(timer)
        resolve(existsSync(logFile) ? 'done' : 'gone')
      }, 1500))
      opts.signal?.addEventListener('abort', () => resolve('stopped'))
    })
    if (ended !== 'done' && child.exitCode === null) child.kill()
    if (ended !== 'done') {
      const why = ended === 'late' ? `the lesson had not finished after ${Math.round(limit / 60_000)} minutes, so it was stopped` : ended === 'stopped' ? 'it was stopped' : 'the Prism playing the lesson closed before it finished'
      // what it had got through, and the step it was on with what the terminal last showed
      let steps: LessonStepLog[] = []
      try {
        const p = JSON.parse(readFileSync(progressFile, 'utf8')) as { steps?: LessonStepLog[]; current?: Omit<LessonStepLog, 'endMs' | 'ok' | 'why'> | null; at?: number }
        steps = p.steps ?? []
        if (p.current) steps.push({ ...p.current, endMs: p.at ?? p.current.startMs, ok: false, why: `still running when ${ended === 'stopped' ? 'it was stopped' : ended === 'late' ? 'time ran out' : 'its Prism closed'}` })
      } catch {
        /* it had not got as far as the first step */
      }
      return { ok: false, title: lesson.title, steps, why, setupMs }
    }
    const log = JSON.parse(readFileSync(logFile, 'utf8')) as LessonRunLog
    if (opts.film) {
      const video = join(opts.film, 'lesson.webm')
      const steps = (log.stepFrames ?? []).map((n) => join(opts.film!, n))
      return { ...log, setupMs, ...(existsSync(video) ? { video } : {}), fps: 30, ...(steps.length ? { frames: { first: steps[0]!, middle: steps[Math.floor(steps.length / 2)]!, last: join(opts.film, 'end.png') } } : {}), stepFrames: steps }
    }
    return { ...log, setupMs }
  } finally {
    if (box) {
      // What the lesson made in its folder is emptied from inside the container first: Linux links made
      // there (a source tree's src/include, say) cannot be followed or removed by Windows' own deleting
      await run(box.docker, ['exec', '-u', 'root', box.name, 'sh', '-c', `rm -rf ${sh(lesson.sandbox?.mount || '/work')}/* ${sh(lesson.sandbox?.mount || '/work')}/.[!.]* 2>/dev/null; true`], 120_000)
      await run(box.docker, ['rm', '-f', box.name], 60_000)
    }
    // the second Prism may still be letting go of its profile for a moment
    setTimeout(() => void tidy(dir), 3000)
  }
}

// ------------------------------------------------------------------ for programs on this computer
//
// The News channel's own program (not an agent in Prism) has lessons played too. It reaches Prism on
// 127.0.0.1 only, with a token kept in Prism's data folder, which only this Windows account can read.
//
//   lessons-control.json   { "url": "http://127.0.0.1:<port>", "port": <port>, "token": "<token>" }
//   POST /lessons/play     { lesson, record } → waits, then the timing log
//   POST /lessons/runs     { lesson, record } → { run }, at once
//   GET  /lessons/runs/<run>                  → { state: "running" | "done", log? }
//
// One lesson plays at a time: a second is refused with 409 rather than queued, since each one is a
// whole Prism and a container.

interface Run {
  state: 'running' | 'done'
  log?: LessonRunLog
  /** Stops it (DELETE /lessons/runs/<run>). */
  stop?: AbortController
}

const runs = new Map<string, Run>()
let busy = false

export async function startLessonControl(userData: string): Promise<void> {
  const { createServer } = await import('node:http')
  const { randomBytes, timingSafeEqual } = await import('node:crypto')
  const token = randomBytes(32).toString('hex')
  const sameToken = (given: string): boolean => {
    const a = Buffer.from(given)
    const b = Buffer.from(token)
    return a.length === b.length && timingSafeEqual(a, b)
  }
  const reply = (res: import('node:http').ServerResponse, code: number, body: unknown): void => {
    res.writeHead(code, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const start = (body: { lesson?: unknown; record?: unknown }): { id: string; done: Promise<LessonRunLog> } | string => {
    if (busy) return 'A lesson is already playing; try again when it has finished.'
    const lesson = body.lesson as Lesson
    if (!lesson || typeof lesson !== 'object') return 'Send the lesson as "lesson".'
    busy = true
    const id = randomUUID()
    const stop = new AbortController()
    const run: Run = { state: 'running', stop }
    runs.set(id, run)
    const film = body.record === true ? join(userData, 'lesson-films', id) : undefined
    if (film) mkdirSync(film, { recursive: true })
    const done = playLesson(lesson, { signal: stop.signal, film })
      .catch((e: unknown): LessonRunLog => ({ ok: false, title: String(lesson.title ?? ''), steps: [], why: e instanceof Error ? e.message : String(e) }))
      .then((log) => {
        run.state = 'done'
        run.log = log
        delete run.stop
        busy = false
        // the finished ones are kept a while for whoever polls, then let go
        setTimeout(() => runs.delete(id), 24 * 3600_000)
        return log
      })
    return { id, done }
  }
  const server = createServer((req, res) => {
    const auth = String(req.headers['authorization'] ?? '')
    if (!auth.startsWith('Bearer ') || !sameToken(auth.slice(7))) return reply(res, 401, { error: 'Missing or wrong token.' })
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const poll = /^\/lessons\/runs\/([\w-]+)$/.exec(url.pathname)
    if (req.method === 'GET' && poll) {
      const run = runs.get(poll[1]!)
      return run ? reply(res, 200, { state: run.state, log: run.log }) : reply(res, 404, { error: 'No run with that id.' })
    }
    // stopping a run: its Prism and container go, and its log says it was stopped
    if (req.method === 'DELETE' && poll) {
      const run = runs.get(poll[1]!)
      if (!run) return reply(res, 404, { error: 'No run with that id.' })
      run.stop?.abort()
      return reply(res, 202, { state: run.state })
    }
    if (req.method !== 'POST' || (url.pathname !== '/lessons/play' && url.pathname !== '/lessons/runs')) return reply(res, 404, { error: 'Not here.' })
    let size = 0
    const parts: Buffer[] = []
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > 4 * 1024 * 1024) req.destroy()
      else parts.push(c)
    })
    req.on('end', () => {
      let body: { lesson?: unknown; record?: unknown }
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8')) as typeof body
      } catch {
        return reply(res, 400, { error: 'The body is not JSON.' })
      }
      const started = start(body)
      if (typeof started === 'string') return reply(res, started.startsWith('A lesson is already') ? 409 : 400, { error: started })
      if (url.pathname === '/lessons/runs') return reply(res, 202, { run: started.id })
      // HTTP clients give up on a reply that is slow to start or goes quiet (Node's fetch after five minutes),
      // and a lesson takes longer: the answer starts at once and a space (which JSON ignores) follows each
      // half minute until the log is ready. Whether it worked is in the log's "ok".
      res.writeHead(200, { 'content-type': 'application/json' })
      res.flushHeaders()
      const alive = setInterval(() => res.write(' '), 30_000)
      void started.done.then((log) => {
        clearInterval(alive)
        res.end(JSON.stringify(log))
      })
    })
  })
  // a lesson can take an hour or more, and the caller waits on /lessons/play for all of it
  server.requestTimeout = 0
  server.headersTimeout = 60_000
  server.setTimeout(0)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const port = (server.address() as import('node:net').AddressInfo).port
  writeFileSync(join(userData, 'lessons-control.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, port, token }, null, 2))
}

/**
 * In a Prism playing a lesson: its Browser panel may only show the lesson's documentation sites, never opens
 * new windows, and never downloads. The lesson player checks too, but a redirect or a script on a page would
 * get past a check made only before a click.
 */
function guardLessonBrowser(): void {
  const req = runRequest()
  if (!req) return
  const docs = (((req.demo as { docs?: unknown }).docs ?? []) as unknown[]).map(String)
  const allowed = (url: string): boolean => {
    if (url === 'about:blank') return true
    try {
      const u = new URL(url)
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
      const host = u.hostname.toLowerCase()
      return docs.some((d) => {
        const p = d.toLowerCase().trim()
        return p.startsWith('*.') ? host === p.slice(2) || host.endsWith(p.slice(1)) : host === p
      })
    } catch {
      return false
    }
  }
  app.on('web-contents-created', (_e, wc) => {
    if (wc.getType() !== 'webview') return
    const stop = (e: Electron.Event, url: string): void => {
      if (!allowed(url)) e.preventDefault()
    }
    wc.on('will-navigate', stop)
    wc.on('will-redirect', stop)
    wc.on('will-frame-navigate', (e) => {
      if (e.isMainFrame && !allowed(e.url)) e.preventDefault()
    })
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.session.on('will-download', (e) => e.preventDefault())
  })
}
