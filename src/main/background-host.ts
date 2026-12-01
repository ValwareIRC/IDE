// Delivers notices to sessions and keeps the timers agents set (see core/agent/background.ts).
// A notice for a session in the middle of a turn waits in its inbox until the engine's next step; for an
// idle session it starts a new turn, unless the user's limit of wake-ups in a row has been reached or the
// session belongs to a project that is not open, in which case it is written into the conversation to be
// seen later. Either way the user gets a desktop notification while Prism is in the background.
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AgentEvent, BackgroundState, SessionWorktree, SystemItem, Wakeup } from '@shared/types'
import type { BackgroundHost, NoticeTarget, SessionBrief } from '@core/agent/background'
import { nextDue } from '@core/agent/background'
import { runningHelpers } from '@core/agent/helpers'
import { jobsOf } from '@core/agent/tools/shell'
import { git } from '@core/git/git'
import { createWorktree, removeWorktree } from '@core/git/worktree'
import type { Repo } from '@core/store/repo'
import type { Settings } from '@shared/types'
import { isRemote } from '@shared/place'
import type { LinkRequest } from '@shared/ipc'
import { agentReplied, agentSaid, agentToUser, catchUp, joinRoom, leaveRoom, owedUser, roomOf } from './rooms'

export interface BackgroundDeps {
  repo: Repo
  settings(): Settings
  userData: string
  /** The open project's folder, or null. */
  projectRoot(): string | null
  running(rootSessionId: string): boolean
  status(sessionId: string): 'idle' | 'running' | 'waiting'
  emit(rootSessionId: string, ev: AgentEvent): void
  /** Start a turn opened by these notices. */
  wake(rootSessionId: string, notices: SystemItem[]): Promise<void>
  /** A desktop notification, when Prism is not in front. */
  desktop(sessionId: string, title: string, body: string): void
  /** The other projects open now (in a window or working in the background), for messages between them. */
  elsewhere?(): Array<{ root: string; status(sessionId: string): 'idle' | 'running' | 'waiting'; doing(sessionId: string): string }>
  /** One line on what one of this project's sessions is doing (AgentHost.doing). */
  doing?(sessionId: string): string
  /** The deliverer of the other open project a session belongs to; null when it is this project's, or its project is not open. */
  peer?(sessionId: string): Background | null
  /** Put a notice straight into a turn that runs its own loop (Claude Code), which never stops to take its inbox; false when that is not the case. */
  nudge?(rootSessionId: string, item: SystemItem): boolean
}

/**
 * Sessions the user has allowed to talk, across every project (one set for all of Prism). A connection
 * starts with the user's OK on the first message and lasts until either agent or the user hangs up, or
 * Prism closes. Nothing else can make one, so no outside program can pass itself off as a session.
 */
const links = new Map<string, { a: string; b: string; since: number }>()
const linkKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)
export const linked = (a: string, b: string): boolean => links.has(linkKey(a, b))
function linksOf(id: string): Array<{ other: string; since: number }> {
  return [...links.values()].filter((l) => l.a === id || l.b === id).map((l) => ({ other: l.a === id ? l.b : l.a, since: l.since }))
}

/** How long a request to talk waits for the user before giving up. */
const LINK_ASK_MS = 10 * 60_000

/**
 * Requests to talk, waiting for the user. The question is put to the conversation being reached, not the
 * one asking: letting someone in is the receiving side's call. Only conversations in this Prism can ask;
 * nothing outside it can reach this at all.
 */
const linkAsks = new Map<string, { id: string; from: string; to: string; text: string; at: number; resolve: (ok: boolean | 'timeout') => void }>()
/** Told when the waiting requests change, so every window can show them (main/host.ts). */
export const linkWatch: { changed?(): void } = {}

export function linkRequests(repo: Repo): LinkRequest[] {
  return [...linkAsks.values()].map((r) => {
    const a = repo.getSession(r.from)
    const b = repo.getSession(r.to)
    return { id: r.id, from: r.from, to: r.to, fromTitle: a?.title ?? 'a session', fromProject: a ? basename(a.workspace) : '', toTitle: b?.title ?? 'a session', toProject: b ? basename(b.workspace) : '', text: r.text.slice(0, 1200), at: r.at }
  })
}

/** The user's answer to a request to talk. */
export function answerLink(id: string, allow: boolean): { from: string; to: string } | null {
  const r = linkAsks.get(id)
  if (!r) return null
  r.resolve(allow)
  return { from: r.from, to: r.to }
}

/** Who wants to hear the reply when a session finishes its turn: one map for every window, as sessions in different projects talk. */
const replyTo = new Map<string, string[]>()

const TICK_MS = 15_000

export class Background implements BackgroundHost {
  /** Sessions the engine is running a loop for, and their lead session. */
  private active = new Map<string, string>()
  private inbox = new Map<string, SystemItem[]>()
  /** Automatic wake-ups in a row, per session, since the user last wrote. */
  private wakes = new Map<string, number>()
  /** Sessions already told they hit the limit, so the note is not repeated. */
  private toldLimit = new Set<string>()
  /** Notices gathered for a moment so news that arrives together wakes the agent once. */
  private gathering = new Map<string, { items: SystemItem[]; wake: boolean; timer: ReturnType<typeof setTimeout> }>()
  private changedTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private ticker: ReturnType<typeof setInterval> | null = null

  constructor(private d: BackgroundDeps) {
    if (d.repo.sessionsWithWakeups().length) this.startTicker()
  }

  dispose(): void {
    if (this.ticker) clearInterval(this.ticker)
    for (const g of this.gathering.values()) clearTimeout(g.timer)
  }

  // ------------------------------------------------------------ notices

  notify(target: NoticeTarget, text: string, meta: Record<string, unknown>, wake: boolean): void {
    // a session in another open project is woken by that project, which runs its turns
    const peer = this.d.peer?.(target.rootSessionId)
    if (peer && peer !== this) return peer.notify(target, text, meta, wake)
    const item: SystemItem = { kind: 'system', id: randomUUID(), ts: Date.now(), subkind: 'notice', text, meta: { ...meta, wake } }
    // a helper still at work hears it before its next step
    if (target.sessionId !== target.rootSessionId && this.active.has(target.sessionId)) return this.toInbox(target.sessionId, item)
    const root = target.rootSessionId
    if (this.d.running(root) && this.d.nudge?.(root, item)) return
    if (this.active.has(root) || this.d.running(root)) return this.toInbox(root, item)
    const g = this.gathering.get(root)
    if (g) {
      g.items.push(item)
      g.wake ||= wake
      return
    }
    this.gathering.set(root, { items: [item], wake, timer: setTimeout(() => void this.deliver(root), 400) })
  }

  private toInbox(sessionId: string, item: SystemItem): void {
    const q = this.inbox.get(sessionId) ?? []
    q.push(item)
    this.inbox.set(sessionId, q)
    this.changed(this.active.get(sessionId) ?? sessionId)
  }

  private async deliver(root: string): Promise<void> {
    const g = this.gathering.get(root)
    this.gathering.delete(root)
    if (!g) return
    await this.handIn(root, g.items, g.wake)
  }

  /** Notices for an idle session: start a turn with them, or write them down to be read later. */
  private async handIn(root: string, items: SystemItem[], wake: boolean): Promise<void> {
    const s = this.d.repo.getSession(root)
    if (!s) return
    // it started working in the meantime: they go in before its next step
    if (this.d.running(root)) {
      for (const i of items) this.toInbox(root, i)
      return
    }
    // a message the user sent while the agent worked counts as the user writing
    if (items.some((i) => i.meta?.['source'] === 'steer')) this.userSpoke(root)
    const first = items[0]!.text.split('\n')[0]!.slice(0, 140)
    this.d.desktop(root, s.title, items.length > 1 ? `${first} (+${items.length - 1} more)` : first)
    const limit = Math.max(0, this.d.settings().agent.wakeLimit ?? 10)
    const n = this.wakes.get(root) ?? 0
    const here = this.d.projectRoot() === s.workspace
    if (wake && here && n < limit) {
      this.wakes.set(root, n + 1)
      try {
        await this.d.wake(root, items)
        return
      } catch {
        /* could not start: written down below */
      }
    }
    const why = !wake ? null : !here ? 'This project was not open, so the agent was not woken. Open it and send a message to carry on.' : n >= limit && !this.toldLimit.has(root) ? `The agent has been woken ${n === 1 ? 'once' : `${n} times in a row`} without you, so it is waiting for you now. Send a message to let it carry on (the limit is in Settings, Agent).` : null
    if (why) {
      this.toldLimit.add(root)
      items.push({ kind: 'system', id: randomUUID(), ts: Date.now(), subkind: 'info', text: why, meta: { wakePaused: true } })
    }
    for (const i of items) {
      this.d.repo.appendItem(root, i)
      this.d.emit(root, { type: 'item', item: i })
    }
  }

  /** The user wrote: the agent may be woken again. */
  userSpoke(root: string): void {
    this.wakes.delete(root)
    this.toldLimit.delete(root)
  }

  /** A turn ended. News that came too late for it starts the next one; a session that was asked for a reply sends it. */
  turnEnded(root: string, lastText: string, aborted: boolean): void {
    const waiting = this.inbox.get(root)
    this.inbox.delete(root)
    if (waiting?.length && !aborted) void this.handIn(root, waiting, waiting.some((i) => i.meta?.['wake'] === true))
    else if (waiting?.length) for (const i of waiting) {
      this.d.repo.appendItem(root, i)
      this.d.emit(root, { type: 'item', item: i })
    }
    const askers = replyTo.get(root)
    if (askers?.length && !aborted) {
      replyTo.delete(root)
      const title = this.d.repo.getSession(root)?.title ?? 'another session'
      // only while they are still connected: a hung-up session hears nothing more
      for (const a of askers.filter((x) => linked(x, root))) {
        agentReplied(root, a, lastText.trim())
        const news = catchUp(a)
        this.notify({ sessionId: a, rootSessionId: a }, `Session "${title}" (${root.slice(0, 8)}) replied:\n\n${lastText.trim() || '(it said nothing)'}${news ? `\n\n${news}` : ''}`, { source: 'session-reply', from: root }, true)
      }
    }
    // it was answering the user in the room: the answer is shown there
    if (!aborted && owedUser(root)) agentToUser(root, lastText.trim())
    this.changed(root)
  }

  pending(sessionId: string): boolean {
    return (this.inbox.get(sessionId)?.length ?? 0) > 0
  }

  drain(sessionId: string): SystemItem[] {
    const q = this.inbox.get(sessionId) ?? []
    this.inbox.delete(sessionId)
    return q
  }

  enter(sessionId: string, rootSessionId: string): void {
    this.active.set(sessionId, rootSessionId)
  }

  leave(sessionId: string): void {
    const root = this.active.get(sessionId)
    this.active.delete(sessionId)
    // a helper that has finished passes on what it did not get to read
    if (root && root !== sessionId) {
      const left = this.drain(sessionId)
      for (const i of left) this.notify({ sessionId: root, rootSessionId: root }, i.text, { ...(i.meta ?? {}), forHelper: true }, i.meta?.['wake'] === true)
    }
  }

  changed(root: string): void {
    const t = this.changedTimers.get(root)
    if (t) clearTimeout(t)
    this.changedTimers.set(
      root,
      setTimeout(() => {
        this.changedTimers.delete(root)
        this.d.emit(root, { type: 'background', state: this.state(root) })
      }, 120)
    )
  }

  state(root: string): BackgroundState {
    const running = runningHelpers(root)
    const helpers = (this.d.repo.getSessionExtras(root).helpers ?? [])
      .filter((h) => running.includes(h.name) || h.copy)
      .map((h) => ({ name: h.name, task: h.task, running: running.includes(h.name), startedAt: h.startedAt, isolated: !!h.copy }))
    const withWhom = linksOf(root).map((l) => {
      const s = this.d.repo.getSession(l.other)
      return { id: l.other, title: s?.title ?? 'a session', project: s ? basename(s.workspace) : '', since: l.since }
    })
    const asks = linkRequests(this.d.repo)
    return {
      jobs: jobsOf(root),
      timers: this.timers.list(root),
      helpers,
      links: withWhom,
      incoming: asks.filter((r) => r.to === root),
      asking: asks.filter((r) => r.from === root),
      room: roomOf(root)?.id ?? null,
      wakes: this.wakes.get(root) ?? 0,
      wakeLimit: this.d.settings().agent.wakeLimit ?? 10
    }
  }

  // ------------------------------------------------------------ timers

  private startTicker(): void {
    this.ticker ??= setInterval(() => this.tick(), TICK_MS)
  }

  private tick(): void {
    // only this project's sessions: another open project has its own
    const root = this.d.projectRoot()
    const ids = this.d.repo.sessionsWithWakeups().filter((id) => !!root && this.d.repo.getSession(id)?.workspace === root)
    if (!ids.length && this.ticker) {
      clearInterval(this.ticker)
      this.ticker = null
      return
    }
    const now = Date.now()
    for (const id of ids) {
      const list = this.d.repo.getSessionExtras(id).wakeups ?? []
      const due = list.filter((w) => w.dueAt <= now)
      if (!due.length) continue
      const keep = list
        .map((w) => {
          if (w.dueAt > now) return w
          const next = w.every ? nextDue(w.every, Math.max(now, w.dueAt)) : null
          return next ? { ...w, dueAt: next } : null
        })
        .filter((w): w is Wakeup => !!w)
      this.d.repo.setSessionExtras(id, { wakeups: keep })
      for (const w of due) {
        const late = now - w.dueAt > 5 * 60_000 ? ` (it was due at ${new Date(w.dueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}; Prism was closed or asleep then)` : ''
        this.notify({ sessionId: id, rootSessionId: id }, `Your timer ${w.id}${w.every ? ` (every ${w.every})` : ''} went off${late}. Your note:\n${w.note}`, { source: 'timer', wakeup: w.id }, true)
      }
      this.changed(id)
    }
  }

  timers = {
    add: (root: string, t: { dueAt: number; every?: string; note: string }): Wakeup => {
      const w: Wakeup = { id: randomUUID().slice(0, 6), dueAt: t.dueAt, ...(t.every ? { every: t.every } : {}), note: t.note.slice(0, 2000), createdAt: Date.now() }
      const list = this.d.repo.getSessionExtras(root).wakeups ?? []
      this.d.repo.setSessionExtras(root, { wakeups: [...list, w].slice(-50) })
      this.startTicker()
      this.changed(root)
      return w
    },
    list: (root: string): Wakeup[] => [...(this.d.repo.getSessionExtras(root).wakeups ?? [])].sort((a, b) => a.dueAt - b.dueAt),
    cancel: (root: string, id: string): boolean => {
      const list = this.d.repo.getSessionExtras(root).wakeups ?? []
      if (!list.some((w) => w.id === id)) return false
      this.d.repo.setSessionExtras(root, { wakeups: list.filter((w) => w.id !== id) })
      this.changed(root)
      return true
    }
  }

  // ------------------------------------------------------------ other sessions

  sessions = {
    list: (root: string): SessionBrief[] => {
      const me = this.d.repo.getSession(root)
      if (!me) return []
      const brief = (s: { id: string; title: string; updatedAt: number; model: { modelId: string } | null }, status: SessionBrief['status'], project?: string, doing?: string): SessionBrief => {
        const items = this.d.repo.listItems(s.id)
        let lastWords = ''
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i]!
          if (it.kind === 'assistant' && it.text.trim()) {
            lastWords = it.text.trim()
            break
          }
        }
        return { id: s.id, title: s.title, status, updatedAt: s.updatedAt, lastWords: lastWords.slice(0, 400), ...(project ? { project } : {}), ...(s.model ? { model: s.model.modelId } : {}), ...(doing ? { doing } : {}) }
      }
      const here = this.d.repo
        .listSessions(me.workspace)
        .filter((s) => s.id !== root && !s.parentId)
        .slice(0, 40)
        .map((s) => brief(s, this.d.status(s.id), undefined, this.d.doing?.(s.id)))
      // the other open projects: the ones busy now first, a few each
      const there = (this.d.elsewhere?.() ?? [])
        .filter((p) => p.root !== me.workspace)
        .flatMap((p) =>
          this.d.repo
            .listSessions(p.root)
            .filter((s) => !s.parentId)
            .slice(0, 15)
            .map((s) => brief(s, p.status(s.id), basename(p.root), p.doing(s.id)))
        )
        .sort((x, y) => Number(y.status !== 'idle') - Number(x.status !== 'idle') || y.updatedAt - x.updatedAt)
      return [...here, ...there]
    },
    toUser: (root: string, text: string): string => {
      if (!roomOf(root)) throw new Error('You share no room with the user right now: write to them in your own reply instead.')
      agentToUser(root, text)
      return 'Written to the user in the room.'
    },
    disconnect: (root: string, other: string, by: 'agent' | 'user'): boolean => {
      if (!links.delete(linkKey(root, other))) return false
      for (const id of [root, other]) if (!linksOf(id).length) leaveRoom(id)
      const who = (id: string): string => this.d.repo.getSession(id)?.title ?? 'the other session'
      const there = this.d.peer?.(other) ?? this
      const mine = by === 'user' ? `The user disconnected you from "${who(other)}"` : `You ended the conversation with "${who(other)}"`
      const theirs = by === 'user' ? `The user disconnected you from "${who(root)}"` : `"${who(root)}" ended the conversation with you`
      this.notify({ sessionId: root, rootSessionId: root }, `${mine} (${other.slice(0, 8)}). Reaching it again needs the user's OK.`, { source: 'session', from: other, ended: true }, false)
      there.notify({ sessionId: other, rootSessionId: other }, `${theirs} (${root.slice(0, 8)}). Reaching it again needs the user's OK.`, { source: 'session', from: root, ended: true }, false)
      this.changed(root)
      there.changed(other)
      return true
    },
    message: async (from: string, to: string, text: string, wantReply: boolean): Promise<string> => {
      const a = this.d.repo.getSession(from)
      const b = this.d.repo.getSession(to)
      if (!a || !b) throw new Error('That session no longer exists.')
      // the first message between two sessions waits for the user to let it in, on the side being reached
      if (!linked(from, to)) {
        const ok = await this.askToLetIn(from, to, text)
        if (ok === 'timeout') throw new Error(`Nobody answered the request to talk with "${b.title}" within ${LINK_ASK_MS / 60_000} minutes, so nothing was sent. Ask again when the user is there.`)
        if (!ok) throw new Error(`The user did not let you in to "${b.title}", so nothing was sent.`)
        if (!linked(from, to)) links.set(linkKey(from, to), { a: from, b: to, since: Date.now() })
        joinRoom(from, to)
        this.changed(from)
        ;(this.d.peer?.(to) ?? this).changed(to)
      }
      // the reply is sent when that session's turn ends, which its own project sees
      const peer = this.d.peer?.(to)
      if (peer && peer !== this) return peer.sessions.message(from, to, text, wantReply)
      // into the room, where the user sees it; past the room's limit this refuses until the user says carry on
      agentSaid(from, to, text)
      // it answered the one waiting on it directly, so the end of its turn is not passed on as well
      const owed = replyTo.get(from)
      if (owed?.includes(to)) replyTo.set(from, owed.filter((x) => x !== to))
      if (wantReply) replyTo.set(to, [...new Set([...(replyTo.get(to) ?? []), from])])
      const news = catchUp(to)
      this.notify(
        { sessionId: to, rootSessionId: to },
        `Message from another session, "${a.title}" (${from.slice(0, 8)}${a.workspace !== b.workspace ? `, in the project ${basename(a.workspace)}` : ''}), sent through Prism with the user's OK:\n\n${text}${wantReply ? '\n\n(Your answer at the end of this turn is passed back to it.)' : ''}${news ? `\n\n${news}` : ''}\n\n(You share a room with it, which the user watches and can write in. message_session reaches it without asking the user again. disconnect_session ends it when you are done; the user can end it too.)`,
        { source: 'session', from },
        true
      )
      return `Delivered to "${b.title}". ${wantReply ? 'Its answer will come back to you as a notice when it finishes.' : ''}`.trim()
    }
  }

  /** Puts the request to the user on the side being reached, and waits for the answer. */
  private askToLetIn(from: string, to: string, text: string): Promise<boolean | 'timeout'> {
    return new Promise((resolve) => {
      const id = randomUUID()
      const there = this.d.peer?.(to) ?? this
      const done = (ok: boolean | 'timeout'): void => {
        if (!linkAsks.delete(id)) return
        clearTimeout(timer)
        this.changed(from)
        there.changed(to)
        linkWatch.changed?.()
        resolve(ok)
      }
      const timer = setTimeout(() => done('timeout'), LINK_ASK_MS)
      linkAsks.set(id, { id, from, to, text, at: Date.now(), resolve: done })
      this.changed(from)
      there.changed(to)
      linkWatch.changed?.()
      // shown as news in the conversation being reached
      const asker = this.d.repo.getSession(from)?.title ?? 'A conversation'
      there.d.desktop(to, this.d.repo.getSession(to)?.title ?? 'A conversation', `"${asker}" wants to talk with it. Let it in or not from the card at the top right.`)
    })
  }

  // ------------------------------------------------------------ helpers' own copies

  copies = {
    make: async (root: string, name: string): Promise<{ path: string; branch: string; base: string }> => {
      const s = this.d.repo.getSession(root)
      const project = s?.workspace ?? this.d.projectRoot()
      if (!project) throw new Error('No project is open.')
      if (isRemote(project)) throw new Error('A helper with its own copy is not available yet for a folder in WSL or on another computer.')
      const tag = `${name}-${randomUUID().slice(0, 6)}`
      const wt = await createWorktree(project, join(this.d.userData, 'worktrees', `${basename(project)}-helper-${tag}`), `prism/helper-${tag}`)
      // start from the project as it is now, not only as it was last committed
      const patch = join(tmpdir(), `prism-start-${tag}.patch`)
      const diff = await git(project, ['diff', 'HEAD', '--binary', `--output=${patch}`])
      if (diff.ok) await git(wt.path, ['apply', '--whitespace=nowarn', patch], 120_000)
      await rm(patch, { force: true })
      const untracked = await git(project, ['ls-files', '--others', '--exclude-standard', '-z'])
      for (const f of untracked.stdout.split('\0').filter(Boolean).slice(0, 5000)) {
        try {
          await mkdir(dirname(join(wt.path, f)), { recursive: true })
          await copyFile(join(project, f), join(wt.path, f))
        } catch {
          /* vanished or unreadable */
        }
      }
      await git(wt.path, ['add', '-A'])
      await git(wt.path, ['-c', 'user.name=Prism', '-c', 'user.email=prism@localhost', 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'Prism: where the helper started'], 120_000)
      const head = await git(wt.path, ['rev-parse', 'HEAD'])
      return { path: wt.path, branch: wt.branch, base: head.ok ? head.stdout.trim() : wt.base }
    },
    changes: async (copy: { path: string; base: string }): Promise<string[]> => {
      await git(copy.path, ['add', '-A'])
      const r = await git(copy.path, ['diff', '--cached', '--name-only', copy.base])
      return r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    },
    apply: async (root: string, copy: { path: string; base: string }): Promise<{ ok: boolean; files: string[]; output: string }> => {
      const project = this.d.repo.getSession(root)?.workspace ?? this.d.projectRoot()
      if (!project) return { ok: false, files: [], output: 'No project is open.' }
      const files = await this.copies.changes(copy)
      if (!files.length) return { ok: true, files: [], output: '' }
      const patch = join(tmpdir(), `prism-merge-${randomUUID().slice(0, 8)}.patch`)
      try {
        const d = await git(copy.path, ['diff', '--cached', '--binary', copy.base, `--output=${patch}`])
        if (!d.ok) return { ok: false, files: [], output: d.stderr }
        const plain = await git(project, ['apply', '--whitespace=nowarn', patch], 120_000)
        if (plain.ok) return { ok: true, files, output: '' }
        // the project changed since: let git merge line by line, then leave the user's staging area as it was
        const three = await git(project, ['apply', '--3way', '--whitespace=nowarn', patch], 120_000)
        await git(project, ['reset', '-q', '--', ...files])
        return { ok: three.ok, files, output: (three.stdout + '\n' + three.stderr).trim() || plain.stderr }
      } finally {
        await rm(patch, { force: true })
      }
    },
    discard: async (root: string, copy: { path: string; branch: string }): Promise<void> => {
      const project = this.d.repo.getSession(root)?.workspace ?? this.d.projectRoot()
      if (!project) return
      await removeWorktree(project, { path: copy.path, branch: copy.branch, base: '' } as SessionWorktree)
      const ex = this.d.repo.getSessionExtras(root)
      this.d.repo.setSessionExtras(root, { helpers: (ex.helpers ?? []).map((h) => (h.copy?.path === copy.path ? { ...h, copy: null } : h)) })
      this.changed(root)
    }
  }
}
