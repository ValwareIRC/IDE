// Prism on Valerie's OS: the companion's AI, name, personality, face, voice and memory, taken as working
// defaults with no setup (docs/ai/os-companion.md has the agreement with the OS and the reasons).
// The OS gives each Flatpak app its own socket file, so finding it is how Prism knows it is on the OS,
// and the OS knows which app is asking. Anywhere else there is no socket and none of this runs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { netFetch, unixUrl } from '@core/providers/unixFetch'
import { setCompanionPersona, type CompanionIdentity } from '@core/companion/persona'
import { formatMemory, memorySlug, memoryWatch, type Memory } from '@core/memory/memory'
import type { Repo } from '@core/store/repo'
import type { SettingsStore } from '@core/store/settings'
import type { ModelMeta, Settings } from '@shared/types'
import type { CompanionFaceEvent, CompanionStatus } from '@shared/ipc'
import type { OsLook } from '@shared/osLook'
import { setCompanionFace } from './face'

export const APP_ID = 'com.valware.prism'
export const COMPANION_ENDPOINT = 'os-companion'

type Follow = NonNullable<Settings['companion']>
const FOLLOW_ALL: Follow = { model: true, persona: true, voice: true, face: true, memory: true, look: true }

interface MemoryEntry {
  id: string
  text?: string
  kind?: string
  at?: string
  source?: string
  app?: string
  deleted?: boolean
}

/** Where the socket is: set by hand for testing, else where the OS puts it for this Flatpak. */
export function companionSocket(): string | null {
  const given = process.env.PRISM_COMPANION_SOCKET
  if (given) return given
  const run = process.env.XDG_RUNTIME_DIR
  if (process.platform !== 'linux' || !run) return null
  const p = join(run, 'app', process.env.FLATPAK_ID || APP_ID, 'os-companion.sock')
  return existsSync(p) ? p : null
}

/**
 * On the OS, following its look, the OS draws Prism's window frame in the design's own style (Luna, Platinum,
 * frosted glass), as for every other window; Prism then opens a framed window and drops its own window buttons.
 * Decided when a window opens, so switching it takes effect for windows opened afterwards.
 */
export function osFrame(s: Settings): boolean {
  return !!companionSocket() && s.companion?.look !== false
}

class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(`The OS answered ${status} ${code}`)
  }
}

export class Companion {
  readonly socket = companionSocket()
  private status: CompanionStatus = { present: !!this.socket, ai: 'unknown', memory: 'unknown', name: null, modelLabel: null }
  private identity: CompanionIdentity | null = null
  /** How the desktop looks now (colours, fonts, shapes), for Prism to wear the same; null before the first design. */
  private look: OsLook | null = null
  private lookListeners = new Set<(l: OsLook | null) => void>()
  private dir: string
  private memoryDir: string
  private links: { version: number; byId: Record<string, string> }
  private stopped = false
  private events: AbortController | null = null
  private faceListeners = new Set<(e: CompanionFaceEvent) => void>()
  private statusListeners = new Set<(s: CompanionStatus) => void>()
  private syncing: Promise<void> | null = null
  private listening: { token: string; stop: AbortController } | null = null

  constructor(
    userData: string,
    private settings: SettingsStore,
    private repo: Repo
  ) {
    this.dir = join(userData, 'companion')
    this.memoryDir = join(userData, 'memory')
    this.links = this.readLinks()
  }

  private follow(): Follow {
    return { ...FOLLOW_ALL, ...this.settings.get().companion }
  }

  start(): void {
    // not on the OS (any more): its model must not linger in the lists, unreachable
    if (!this.socket) {
      if (this.repo.getEndpoint?.(COMPANION_ENDPOINT)) this.repo.deleteEndpoint(COMPANION_ENDPOINT)
      return
    }
    mkdirSync(this.dir, { recursive: true })
    memoryWatch.saved = (m, slug) => void this.memorySaved(m, slug).catch(() => {})
    memoryWatch.removed = (_m, slug) => void this.memoryRemoved(slug).catch(() => {})
    this.settings.onChange(() => {
      this.applyFollow()
      void this.syncMemory()
    })
    void this.refreshModel()
    void this.refreshIdentity()
    void this.refreshLook()
    void this.syncMemory()
    void this.listen()
  }

  dispose(): void {
    this.stopped = true
    this.events?.abort()
    void this.releaseMic()
    memoryWatch.saved = undefined
    memoryWatch.removed = undefined
  }

  state(): CompanionStatus {
    return { ...this.status }
  }

  onStatus(cb: (s: CompanionStatus) => void): () => void {
    this.statusListeners.add(cb)
    return () => this.statusListeners.delete(cb)
  }

  onFace(cb: (e: CompanionFaceEvent) => void): () => void {
    this.faceListeners.add(cb)
    return () => this.faceListeners.delete(cb)
  }

  /** The OS's model, when Prism should start new conversations on it: present, allowed, able to use tools. */
  preferredModel(): { endpointId: string; modelId: string } | null {
    if (!this.socket || !this.follow().model || this.status.ai !== 'ok') return null
    // the companion's own mind when it can use tools, else the model built into this computer
    for (const id of ['os', 'local']) {
      const m = this.repo.getModel({ endpointId: COMPANION_ENDPOINT, modelId: id })
      if (m?.supportsTools) return { endpointId: COMPANION_ENDPOINT, modelId: id }
    }
    return null
  }

  // ---------------------------------------------------------------- talking to the OS

  private async call(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<unknown> {
    if (!this.socket) throw new Error('Prism is not running on the OS.')
    const res = await netFetch(unixUrl(this.socket, path), {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
    const text = await res.text()
    let json: unknown = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      /* not JSON */
    }
    if (!res.ok) throw new Refused(res.status, String((json as { error?: string } | null)?.error ?? text.slice(0, 120)))
    return json
  }

  private setStatus(patch: Partial<CompanionStatus>): void {
    this.status = { ...this.status, ...patch }
    for (const l of this.statusListeners) l(this.state())
  }

  /** The OS's "is it allowed" answers, as Prism keeps them. */
  private consentOf(e: unknown): 'denied' | 'pending' | 'no_mind' | null {
    if (!(e instanceof Refused)) return null
    if (e.code === 'consent_denied') return 'denied'
    if (e.code === 'consent_pending') return 'pending'
    if (e.code === 'no_mind') return 'no_mind'
    return null
  }

  /** Asks the OS to put its "Prism wants to…" question up again, after the user said no and now wants it. */
  async askAgain(): Promise<void> {
    await this.call('POST', '/consent/request', {})
    void this.refreshModel()
    void this.syncMemory()
  }

  // ---------------------------------------------------------------- the AI

  /** Lists the OS's model among Prism's. The first request is what puts the OS's question to the user, and waits on it. */
  async refreshModel(): Promise<void> {
    if (!this.socket) return
    try {
      const j = (await this.call('GET', '/v1/models', undefined, 150_000)) as { data?: Array<{ id?: string; label?: string; tools?: boolean; context?: number }> }
      // "os" is the companion's own mind, whatever it is; "local" the model built into this computer, when there
      // is one, which can use tools even when the companion's mind cannot (Claude through the PC's bridge)
      const offered = (j.data ?? []).filter((m): m is { id: string; label?: string; tools?: boolean; context?: number } => typeof m.id === 'string' && !!m.id)
      const os = offered.find((m) => m.id === 'os') ?? offered[0]
      if (!os) throw new Refused(503, 'no_mind')
      this.repo.upsertEndpoint({ id: COMPANION_ENDPOINT, name: "This computer's AI", adapter: 'openai-compat', baseUrl: unixUrl(this.socket, '/v1'), auth: { kind: 'none' }, extraHeaders: {} })
      this.repo.replaceModels(COMPANION_ENDPOINT, offered.map((m) => m.id))
      for (const m of offered) this.repo.setModelMeta(`${COMPANION_ENDPOINT}::${m.id}`, { supportsTools: m.tools !== false, ...(m.label ? { label: m.label } : {}), ...(typeof m.context === 'number' && m.context > 0 ? { contextWindow: m.context } : {}) } as Partial<ModelMeta>)
      this.setStatus({ ai: 'ok', modelLabel: os.label ?? null })
    } catch (e) {
      const why = this.consentOf(e)
      // refused or nothing behind it: it leaves the pickers rather than failing every message sent to it
      if (why === 'denied' || why === 'no_mind') this.repo.deleteEndpoint(COMPANION_ENDPOINT)
      this.setStatus({ ai: why ?? 'unknown' })
    }
  }

  // ---------------------------------------------------------------- name, personality, face

  async refreshIdentity(): Promise<void> {
    try {
      this.identity = (await this.call('GET', '/identity')) as CompanionIdentity
      this.setStatus({ name: this.identity.name || null })
      if (this.identity.vrm) await this.keepFace(this.identity.vrm.sha256)
    } catch {
      /* kept from last time, if any */
      this.identity ??= this.readJson<CompanionIdentity>('identity.json')
    }
    if (this.identity) writeFileSync(join(this.dir, 'identity.json'), JSON.stringify(this.identity))
    this.applyFollow()
  }

  private async keepFace(sha: string): Promise<void> {
    const file = join(this.dir, 'figure.vrm')
    const shaFile = join(this.dir, 'figure.sha256')
    if (existsSync(file) && existsSync(shaFile) && readFileSync(shaFile, 'utf8').trim() === sha) return
    const res = await netFetch(unixUrl(this.socket!, '/identity/vrm'), { signal: AbortSignal.timeout(120_000) })
    if (!res.ok) return
    await writeFile(file, Buffer.from(await res.arrayBuffer()))
    await writeFile(shaFile, sha)
  }

  /** What Prism takes from the companion right now, after a change on either side. */
  private applyFollow(): void {
    const f = this.follow()
    setCompanionPersona(f.persona ? this.identity : null)
    const face = join(this.dir, 'figure.vrm')
    setCompanionFace(f.face && this.identity?.vrm && existsSync(face) ? face : null)
    for (const l of this.lookListeners) l(this.currentLook())
  }

/** How the OS's desktop looks, while Prism follows it; null when it does not, or there is no design yet. */
  currentLook(): OsLook | null {
    return this.socket && this.follow().look ? this.look : null
  }

  onLook(cb: (l: OsLook | null) => void): () => void {
    this.lookListeners.add(cb)
    return () => this.lookListeners.delete(cb)
  }

  async refreshLook(): Promise<void> {
    try {
      this.look = (await this.call('GET', '/look')) as OsLook
      writeFileSync(join(this.dir, 'look.json'), JSON.stringify(this.look))
    } catch {
      // no design yet, or not reachable: the last one seen, if any
      this.look ??= this.readJson<OsLook>('look.json')
    }
    for (const l of this.lookListeners) l(this.currentLook())
  }

  /** The OS's voice, when Prism should speak and listen through it. */
  usesVoice(): boolean {
    return !!this.socket && this.follow().voice
  }

  // ---------------------------------------------------------------- what happens on the OS, as it happens

  private async listen(): Promise<void> {
    let wait = 1000
    while (!this.stopped) {
      this.events = new AbortController()
      try {
        const res = await netFetch(unixUrl(this.socket!, '/events'), { headers: { accept: 'text/event-stream' }, signal: this.events.signal })
        if (!res.ok || !res.body) throw new Error(`events: ${res.status}`)
        wait = 1000
        // a reconnect may have missed changes, and the AI may not have been reachable before
        if (this.status.ai === 'unknown') void this.refreshModel()
        void this.refreshIdentity()
        void this.syncMemory()
        await this.readEvents(res.body)
      } catch {
        /* the OS restarted its side, or went away for a moment */
      }
      if (this.stopped) return
      await new Promise((r) => setTimeout(r, wait))
      wait = Math.min(wait * 2, 30_000)
    }
  }

  private async readEvents(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    let name = 'message'
    let data: string[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buf += decoder.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '')
        buf = buf.slice(nl + 1)
        if (line === '') {
          if (data.length) this.onEvent(name, data.join('\n'))
          name = 'message'
          data = []
        } else if (line.startsWith('event:')) name = line.slice(6).trim()
        else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
      }
    }
  }

  private onEvent(name: string, raw: string): void {
    let d: Record<string, unknown> = {}
    try {
      d = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return
    }
    const num = (k: string): number => (typeof d[k] === 'number' ? (d[k] as number) : 0)
    switch (name) {
      case 'look':
        if (num('version') !== this.look?.version) void this.refreshLook()
        return
      case 'hello':
        if (typeof d.look === 'number' && d.look !== this.look?.version) void this.refreshLook()
        return
      // what /v1/models says changed: the built-in model started, and with how much room
      case 'models':
        void this.refreshModel()
        return
      case 'identity':
        if (num('version') !== this.identity?.version) void this.refreshIdentity()
        return
      case 'memory':
        if (num('version') !== this.links.version) void this.syncMemory()
        return
      case 'mood':
      case 'act':
        if (typeof d.name === 'string') this.face({ type: name, name: d.name })
        return
      case 'speaking':
        this.face({ type: 'speaking', level: num('level'), f1: num('f1'), f2: num('f2') })
        return
      case 'gaze':
        this.face({ type: 'gaze', x: num('x'), y: num('y') })
        return
    }
  }

  private face(e: CompanionFaceEvent): void {
    if (!this.follow().face) return
    for (const l of this.faceListeners) l(e)
  }

  /** Prism's face moved (a gesture in a call): the companion on the desktop does the same. */
  mirror(gesture: { mood?: string; act?: string }): void {
    if (!this.socket || !this.follow().face) return
    void this.call('POST', '/avatar', gesture).catch(() => {})
  }

  // ---------------------------------------------------------------- memory, both ways

  /** OS entries become personal memories here, each linked to its id; forgotten ones go. */
  syncMemory(): Promise<void> {
    if (!this.socket || !this.follow().memory) return Promise.resolve()
    this.syncing ??= (async () => {
      try {
        const j = (await this.call('GET', `/memory?since=${this.links.version}`, undefined, 150_000)) as { version: number; entries: MemoryEntry[] }
        for (const e of j.entries ?? []) {
          if (e.deleted) {
            const slug = this.links.byId[e.id]
            if (slug) await rm(join(this.memoryDir, `${slug}.md`), { force: true })
            delete this.links.byId[e.id]
            continue
          }
          // one Prism wrote is already here under its own name
          if (e.source === 'app' && e.app === APP_ID && this.links.byId[e.id]) continue
          await this.keepEntry(e)
        }
        this.links.version = j.version ?? this.links.version
        this.saveLinks()
        this.setStatus({ memory: 'ok' })
      } catch (e) {
        const why = this.consentOf(e)
        this.setStatus({ memory: why === 'denied' || why === 'pending' ? why : 'unknown' })
      } finally {
        this.syncing = null
      }
    })()
    return this.syncing
  }

  private async keepEntry(e: MemoryEntry): Promise<void> {
    const text = (e.text ?? '').trim()
    if (!text) return
    const old = this.links.byId[e.id]
    const words = text.replace(/\s+/g, ' ').split(' ').slice(0, 8).join(' ')
    const name = `${words} [${e.id}]`
    const slug = memorySlug(name)
    if (old && old !== slug) await rm(join(this.memoryDir, `${old}.md`), { force: true })
    const from = e.source === 'app' ? `the ${e.app ?? 'an app'} app` : e.source === 'person' ? 'the user, on the OS' : 'the companion on the OS'
    const memory = { name, description: text.replace(/\s+/g, ' ').slice(0, 200), body: `${text}\n\n(Learned by ${from}${e.kind ? `, as ${e.kind}` : ''}. Changing or forgetting this memory does the same on the OS.)` }
    mkdirSync(this.memoryDir, { recursive: true })
    await writeFile(join(this.memoryDir, `${slug}.md`), formatMemory(memory), 'utf8')
    this.links.byId[e.id] = slug
  }

  private idOf(slug: string): string | null {
    return Object.entries(this.links.byId).find(([, s]) => s === slug)?.[0] ?? null
  }

  private async memorySaved(m: Memory, slug: string): Promise<void> {
    if (!this.follow().memory) return
    const body = m.body.replace(/\n*\(Learned by [^)]*\)\s*$/, '').trim()
    const text = body.includes(m.description) || !m.description ? body : `${m.description}\n\n${body}`
    const id = this.idOf(slug)
    const saved = (await this.call('POST', '/memory', id ? { id, text } : { text, kind: 'note' })) as MemoryEntry | null
    if (saved?.id) {
      this.links.byId[saved.id] = slug
      this.saveLinks()
    }
  }

  private async memoryRemoved(slug: string): Promise<void> {
    if (!this.follow().memory) return
    const id = this.idOf(slug)
    if (!id) return
    await this.call('DELETE', `/memory/${encodeURIComponent(id)}`)
    delete this.links.byId[id]
    this.saveLinks()
  }

  private readLinks(): { version: number; byId: Record<string, string> } {
    return this.readJson('memory-links.json') ?? { version: 0, byId: {} }
  }

  private saveLinks(): void {
    mkdirSync(this.dir, { recursive: true })
    writeFileSync(join(this.dir, 'memory-links.json'), JSON.stringify(this.links))
  }

  private readJson<T>(name: string): T | null {
    try {
      return JSON.parse(readFileSync(join(this.dir, name), 'utf8')) as T
    } catch {
      return null
    }
  }

  // ---------------------------------------------------------------- voice

  /** Says a line in the companion's voice, on the OS's speaker, and resolves once it has been said or stopped. */
  async speak(text: string): Promise<{ done: boolean }> {
    const voice = this.identity?.voice?.id
    const j = (await this.call('POST', '/voice/speak', { text, ...(voice ? { voice } : {}) }, 5 * 60_000)) as { done?: boolean } | null
    return { done: !!j?.done }
  }

  async stopSpeaking(): Promise<void> {
    await this.call('POST', '/voice/stop', {}).catch(() => {})
  }

  /** Takes the microphone from the companion for a call, and passes on what it hears until released. */
  async claimMic(heard: (t: { text: string; final: boolean; speech?: 'start' | 'end'; overVoice?: boolean }) => void): Promise<boolean> {
    await this.releaseMic()
    const j = (await this.call('POST', '/voice/listen/claim', {})) as { granted?: boolean; token?: string }
    if (!j.granted || !j.token) return false
    const stop = new AbortController()
    this.listening = { token: j.token, stop }
    void (async () => {
      try {
        const res = await netFetch(unixUrl(this.socket!, `/voice/listen?token=${encodeURIComponent(j.token!)}`), { headers: { accept: 'text/event-stream' }, signal: stop.signal })
        if (!res.body) return
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buf = ''
        let name = 'message'
        for (;;) {
          const { done, value } = await reader.read()
          if (done) return
          buf += decoder.decode(value, { stream: true })
          let nl: number
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).replace(/\r$/, '')
            buf = buf.slice(nl + 1)
            if (line.startsWith('event:')) name = line.slice(6).trim()
            else if (line.startsWith('data:')) {
              const raw = line.slice(5).trim()
              let text = raw
              let state = ''
              let overVoice = false
              try {
                const d = JSON.parse(raw) as { text?: string; state?: string; over_voice?: boolean }
                text = d.text ?? ''
                state = d.state ?? ''
                overVoice = d.over_voice === true
              } catch {
                /* plain text */
              }
              // the OS hears someone start or stop talking before it has their words
              if (name === 'speech' && (state === 'start' || state === 'end')) heard({ text: '', final: false, speech: state, ...(overVoice ? { overVoice } : {}) })
              else if (text) heard({ text, final: name === 'final' })
            } else if (line === '') name = 'message'
          }
        }
      } catch {
        /* released, or the OS went away */
      }
    })()
    return true
  }

  async releaseMic(): Promise<void> {
    const l = this.listening
    if (!l) return
    this.listening = null
    l.stop.abort()
    await this.call('POST', '/voice/listen/release', { token: l.token }).catch(() => {})
  }
}

