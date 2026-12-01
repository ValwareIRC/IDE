// The room: one shared place for the conversations the user has let talk to each other, and the user.
// Everyone in it sees everything said there, but only the one a message is for is woken by it, so a
// question one agent asks the user waits for the user's answer without setting the others off. When an
// agent is woken it is also told what the room said since it last looked, so nobody acts blind.
// Each agent keeps its own conversation, project, tools and memory; the room is what passes between them.
// Like the connections it is built on (background-host.ts), it lasts until they hang up or Prism closes.
import { randomUUID } from 'node:crypto'
import type { QuestionRequest } from '@shared/types'
import type { RoomEntry, RoomSummary } from '@shared/ipc'

interface Room {
  id: string
  members: string[]
  since: number
  entries: RoomEntry[]
  /** How far each member has been told, as an index into entries. */
  seen: Map<string, number>
  /** Messages between agents since the user last said anything in the room. */
  run: number
  paused: boolean
}

export interface RoomDeps {
  title(sessionId: string): string
  project(sessionId: string): string
  /** A notice for a session, delivered by whichever window runs it. */
  notify(sessionId: string, text: string, meta: Record<string, unknown>, wake: boolean): void
  /** The user said something: the session may be woken again (Background.userSpoke). */
  userSpoke(sessionId: string): void
  answer(sessionId: string, questionId: string, answer: string): void
  /** How many agent-to-agent messages before the room waits for the user; 0 never. */
  limit(): number
  changed(roomId: string): void
}

const rooms = new Map<string, Room>()
let deps: RoomDeps | null = null

export function setRoomDeps(d: RoomDeps): void {
  deps = d
}

export function roomOf(sessionId: string): Room | undefined {
  for (const r of rooms.values()) if (r.members.includes(sessionId)) return r
  return undefined
}

export function roomById(id: string): Room | undefined {
  return rooms.get(id)
}

export function listRooms(): RoomSummary[] {
  return [...rooms.values()].map((r) => ({ id: r.id, members: r.members.map((m) => ({ id: m, title: deps?.title(m) ?? m, project: deps?.project(m) ?? '' })), since: r.since }))
}

function add(r: Room, entry: Omit<RoomEntry, 'id' | 'ts'>): RoomEntry {
  const e: RoomEntry = { id: randomUUID(), ts: Date.now(), ...entry }
  r.entries.push(e)
  if (r.entries.length > 2000) r.entries.splice(0, r.entries.length - 2000)
  deps?.changed(r.id)
  return e
}

/** Two sessions were connected: the room either already holds one of them, or starts here. */
export function joinRoom(a: string, b: string): string {
  const ra = roomOf(a)
  const rb = roomOf(b)
  if (ra && rb && ra !== rb) {
    // two rooms meet: one room
    for (const m of rb.members) if (!ra.members.includes(m)) ra.members.push(m)
    ra.entries.push(...rb.entries)
    ra.entries.sort((x, y) => x.ts - y.ts)
    rooms.delete(rb.id)
    deps?.changed(ra.id)
    return ra.id
  }
  const r: Room = ra ?? rb ?? { id: randomUUID(), members: [], since: Date.now(), entries: [], seen: new Map(), run: 0, paused: false }
  rooms.set(r.id, r)
  for (const m of [a, b]) {
    if (r.members.includes(m)) continue
    r.members.push(m)
    // what was said before it joined is not news to it
    r.seen.set(m, r.entries.length)
    add(r, { from: m, to: 'all', kind: 'joined', text: '' })
  }
  return r.id
}

/** A session has no connections left in its room: it leaves, and a room of one is over. */
export function leaveRoom(sessionId: string): void {
  const r = roomOf(sessionId)
  if (!r) return
  r.members = r.members.filter((m) => m !== sessionId)
  r.seen.delete(sessionId)
  add(r, { from: sessionId, to: 'all', kind: 'left', text: '' })
  if (r.members.length < 2) rooms.delete(r.id)
  deps?.changed(r.id)
}

/**
 * What the room said since this session last looked, other than what it said itself or was sent
 * directly (that arrives on its own). Marks it told.
 */
export function catchUp(sessionId: string): string {
  const r = roomOf(sessionId)
  if (!r || !deps) return ''
  const from = r.seen.get(sessionId) ?? 0
  r.seen.set(sessionId, r.entries.length)
  const name = (id: string): string => (id === 'user' ? 'the user' : id === sessionId ? 'you' : `"${deps!.title(id)}"`)
  const lines = r.entries
    .slice(from)
    .filter((e) => e.from !== sessionId && e.to !== sessionId && (e.kind === 'message' || e.kind === 'question' || e.kind === 'answer'))
    .map((e) => {
      const to = e.to === 'all' ? 'everyone' : name(e.to)
      if (e.kind === 'question') return `- ${name(e.from)} asked the user: ${e.question?.question ?? e.text}`
      if (e.kind === 'answer') return `- the user answered ${name(e.to)}: ${e.text}`
      return `- ${name(e.from)} to ${to}: ${e.text.length > 1500 ? `${e.text.slice(0, 1500)}…` : e.text}`
    })
  return lines.length ? `Said in the room since you last looked (you were not woken for these; they were for others):\n${lines.join('\n')}` : ''
}

/** Marks what a session has now been shown, without telling it again. */
export function markSeen(sessionId: string): void {
  const r = roomOf(sessionId)
  if (r) r.seen.set(sessionId, r.entries.length)
}

/**
 * One agent to another. Counts towards the run of messages without the user; at the limit the room
 * waits for the user, and further messages are refused until they say carry on.
 */
export function agentSaid(from: string, to: string, text: string): void {
  const r = roomOf(from)
  if (!r || !r.members.includes(to)) return
  if (r.paused) throw new Error('The room is paused: the agents have talked a while without the user, so it waits for them. They can carry it on from the room.')
  add(r, { from, to, kind: 'message', text })
  r.run++
  const limit = deps?.limit() ?? 10
  if (limit > 0 && r.run >= limit) {
    r.paused = true
    add(r, { from: 'user', to: 'all', kind: 'paused', text: `${r.run} messages between the agents without you, so the room waits for you before they carry on.` })
  }
}

/**
 * An agent's reply to the one that messaged it, at the end of its turn. It counts towards the run like
 * any message between agents, but is never refused: it answers something already let through.
 */
export function agentReplied(from: string, to: string, text: string): void {
  const r = roomOf(from)
  if (!r || !r.members.includes(to)) return
  add(r, { from, to, kind: 'message', text: text || '(it said nothing)' })
  r.run++
  const limit = deps?.limit() ?? 10
  if (!r.paused && limit > 0 && r.run >= limit) {
    r.paused = true
    add(r, { from: 'user', to: 'all', kind: 'paused', text: `${r.run} messages between the agents without you, so the room waits for you before they carry on.` })
  }
}

/** Sessions the user wrote to in the room, whose answer at the end of the turn goes back there. */
const owed = new Set<string>()

/** Whether this session's turn was answering the user in the room; asking settles it. */
export function owedUser(sessionId: string): boolean {
  return owed.delete(sessionId)
}

/** An agent's answer to the user, at the end of a turn the user's message in the room started. */
export function agentToUser(from: string, text: string): void {
  const r = roomOf(from)
  if (!r || !text.trim()) return
  add(r, { from, to: 'user', kind: 'message', text })
}

/** The user wrote in the room, to everyone or to one of them: only they are woken. */
export function userSaid(roomId: string, text: string, to: string): string[] {
  const r = rooms.get(roomId)
  if (!r || !deps || !text.trim()) return []
  const targets = to === 'all' ? r.members : r.members.filter((m) => m === to)
  if (!targets.length) throw new Error('That conversation is no longer in the room.')
  add(r, { from: 'user', to: to === 'all' ? 'all' : to, kind: 'message', text })
  r.run = 0
  r.paused = false
  const others = (id: string): string =>
    r.members
      .filter((m) => m !== id)
      .map((m) => `"${deps!.title(m)}"`)
      .join(' and ')
  for (const id of targets) {
    owed.add(id)
    deps.userSpoke(id)
    const news = catchUp(id)
    deps.notify(
      id,
      `The user wrote in the room you share with ${others(id)}, ${to === 'all' ? 'to everyone' : 'to you'}:\n\n${text}${news ? `\n\n${news}` : ''}\n\n(Your answer at the end of this turn is shown to the user in the room. To say something to another agent there, use message_session.)`,
      { source: 'room', room: r.id, fromUser: true },
      true
    )
  }
  return targets
}

/** The user lets the agents carry on after the room paused. */
export function resume(roomId: string): void {
  const r = rooms.get(roomId)
  if (!r) return
  r.run = 0
  r.paused = false
  add(r, { from: 'user', to: 'all', kind: 'resumed', text: '' })
}

/** An agent in a room asked the user something: it waits in the room too, answerable there. */
export function roomQuestion(sessionId: string, q: QuestionRequest): void {
  const r = roomOf(sessionId)
  if (r) add(r, { from: sessionId, to: 'user', kind: 'question', text: q.question, question: q })
}

/** Answered, wherever it was answered: the room shows it, and only the one who asked goes on. */
export function roomAnswered(sessionId: string, questionId: string, answer: string): void {
  const r = roomOf(sessionId)
  const q = r?.entries.find((e) => e.kind === 'question' && e.from === sessionId && e.question?.questionId === questionId)
  if (!r || !q || q.answered !== undefined) return
  q.answered = answer
  add(r, { from: 'user', to: sessionId, kind: 'answer', text: answer })
}

export function answerInRoom(roomId: string, entryId: string, answer: string): void {
  const r = rooms.get(roomId)
  const q = r?.entries.find((e) => e.id === entryId && e.kind === 'question')
  if (!r || !q?.question || q.answered !== undefined) throw new Error('That question has already been answered.')
  deps?.answer(q.from, q.question.questionId, answer)
}

export function roomState(roomId: string): { members: string[]; entries: RoomEntry[]; paused: boolean; run: number; since: number } | null {
  const r = rooms.get(roomId)
  return r ? { members: [...r.members], entries: r.entries, paused: r.paused, run: r.run, since: r.since } : null
}
