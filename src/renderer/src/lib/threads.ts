// Threads: a conversation about one part of an answer, started by selecting the words. The thread is a copy
// of the conversation up to that answer, so it knows everything said so far, and nothing it says goes back.
// The words it is about stay marked in the answer, and clicking them opens the thread again.
import { create } from 'zustand'
import type { SessionThread } from '@shared/types'
import { prism } from './ipc'
import { useApp } from '@/state/app'
import { useLayout } from '@/state/layout'
import { useSessions } from '@/state/sessions'
import { toastError } from '@/state/ui'

export type Thread = SessionThread & { id: string }
export type ThreadsWhere = 'side' | 'under' | 'tab'

const NONE: Thread[] = []

interface ThreadsState {
  /** Each conversation's threads, by the conversation's id. */
  of: Record<string, Thread[]>
  /** Threads shown under their answer (when threads open there), by the thread's id. */
  shown: Record<string, boolean>
  load(sessionId: string): Promise<void>
  toggle(threadId: string, on?: boolean): void
}

export const useThreads = create<ThreadsState>((set) => ({
  of: {},
  shown: {},
  async load(sessionId) {
    const x = await prism.sessions.extras(sessionId).catch(() => null)
    set((s) => ({ of: { ...s.of, [sessionId]: x?.threads?.length ? x.threads : NONE } }))
  },
  toggle(threadId, on) {
    set((s) => ({ shown: { ...s.shown, [threadId]: on ?? !s.shown[threadId] } }))
  }
}))

/** The threads of one answer that still exist (a thread deleted from the list is left out). */
export function useAnswerThreads(sessionId: string | null | undefined, itemId: string): Thread[] {
  const all = useThreads((s) => (sessionId ? (s.of[sessionId] ?? NONE) : NONE))
  const known = useSessions((s) => s.sessions)
  return all.filter((t) => t.itemId === itemId && known.some((k) => k.id === t.id))
}

export function threadsWhere(): ThreadsWhere {
  return useApp.getState().settings?.conversation?.threads ?? 'side'
}

/** The selected words as a quote at the top of the thread's first message. */
function quoted(quote: string): string {
  return `${quote.trim().split('\n').map((l) => `> ${l}`).join('\n')}\n\n`
}

function short(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

/**
 * Starts a thread on part of an answer. `panel` is the dock panel showing the conversation, so the
 * thread can open beside it or among its tabs.
 */
export async function startThread(sessionId: string, itemId: string, quote: string, panel: string): Promise<void> {
  const q = quote.trim()
  if (!q) return
  try {
    const copy = await prism.sessions.duplicate(sessionId, { upTo: itemId, title: `Thread: ${short(q, 44)}`, sideOf: sessionId, thread: { itemId, quote: q } })
    await useSessions.getState().refresh()
    await useThreads.getState().load(sessionId)
    const thread: Thread = { id: copy.id, itemId, quote: q }
    // the question is the user's to write: the quote waits in the message box above it
    useSessions.getState().hand(copy.id, quoted(q), [])
    openThread(thread, panel, copy.title)
  } catch (e) {
    toastError(e, 'Could not start the thread')
  }
}

/** Opens a thread where the setting says: beside the conversation, under its answer, or as a tab. */
export function openThread(t: Thread, panel: string, title?: string): void {
  const where = threadsWhere()
  const name = title ?? useSessions.getState().sessions.find((s) => s.id === t.id)?.title ?? `Thread: ${short(t.quote, 44)}`
  void useSessions.getState().ensure(t.id)
  if (where === 'under' && !window.__prismMobile) {
    useThreads.getState().toggle(t.id, true)
    return
  }
  useLayout.getState().controller?.open({
    kind: 'agent',
    id: `agent:${t.id}`,
    title: name,
    params: { sessionId: t.id },
    area: 'right',
    near: { panel, how: where === 'tab' ? 'within' : 'right' },
    focus: true
  })
}

// ---- marking the words a thread is about

type Registry = { set(name: string, h: unknown): void; delete(name: string): void }
const registry = (): Registry | null => (CSS as unknown as { highlights?: Registry }).highlights ?? null
const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight

/** Every panel's marks, put together: the page has one set of marks under one name. */
const marks = new Map<string, Array<{ range: Range; thread: Thread }>>()

function redraw(): void {
  const reg = registry()
  if (!reg || !HighlightCtor) return
  const all = [...marks.values()].flat().map((m) => m.range)
  if (all.length) reg.set('prism-thread', new HighlightCtor(...all))
  else reg.delete('prism-thread')
}

/** The answer's own words: not its thinking, its buttons, or a thread shown under it. */
const SKIP = '.msg-meta, .thinking, .thread-under, .thread-chips, button, script, style'

/** Finds the quote in an answer's text (spacing and line breaks ignored, since a selection and the page differ in them). */
export function rangeOf(answer: Element, quote: string): Range | null {
  const nodes: Text[] = []
  const walk = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  for (let n = walk.nextNode(); n; n = walk.nextNode()) nodes.push(n as Text)
  // the answer's text without any spacing, and where each letter of it is on the page
  let flat = ''
  const where: Array<[Text, number]> = []
  for (const n of nodes) {
    const v = n.nodeValue ?? ''
    for (let i = 0; i < v.length; i++) {
      if (/\s/.test(v[i]!)) continue
      flat += v[i]
      where.push([n, i])
    }
  }
  const want = quote.replace(/\s+/g, '')
  if (!want) return null
  const at = flat.indexOf(want)
  if (at < 0) return null
  const [sn, so] = where[at]!
  const [en, eo] = where[at + want.length - 1]!
  const r = document.createRange()
  r.setStart(sn, so)
  r.setEnd(en, eo + 1)
  return r
}

/** Marks every thread's words inside one panel's conversation. */
export function markThreads(panel: string, root: HTMLElement | null, threads: Thread[]): void {
  // nothing to mark and nothing marked: this runs on every redraw, so leave the page alone
  if (!threads.length && !marks.has(panel)) return
  const found: Array<{ range: Range; thread: Thread }> = []
  if (root) {
    for (const t of threads) {
      const answer = root.querySelector(`.msg-assistant[data-item="${CSS.escape(t.itemId)}"]`)
      const range = answer ? rangeOf(answer, t.quote) : null
      if (range) found.push({ range, thread: t })
    }
  }
  if (found.length) marks.set(panel, found)
  else marks.delete(panel)
  redraw()
}

export function unmarkThreads(panel: string): void {
  marks.delete(panel)
  redraw()
}

/** The thread whose marked words are at this point of the page, if any. */
export function threadAt(panel: string, x: number, y: number): Thread | null {
  const list = marks.get(panel)
  if (!list?.length) return null
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
  const pos = doc.caretPositionFromPoint?.(x, y)
  const node = pos?.offsetNode ?? document.caretRangeFromPoint?.(x, y)?.startContainer
  const offset = pos?.offset ?? document.caretRangeFromPoint?.(x, y)?.startOffset
  if (!node || offset === undefined) return null
  for (const m of list) {
    try {
      if (m.range.isPointInRange(node, offset)) {
        // the caret sits between letters: make sure the click really was on a marked word
        const boxes = [...m.range.getClientRects()]
        if (boxes.some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)) return m.thread
      }
    } catch {
      /* a range from a redraw that has since gone */
    }
  }
  return null
}

/** The words selected inside one answer of this conversation, if the selection is wholly inside one. */
export function selectedInAnswer(root: HTMLElement | null): { itemId: string; quote: string; rect: DOMRect } | null {
  const sel = window.getSelection()
  if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  const el = (n: Node): Element | null => (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement)
  const a = el(range.startContainer)?.closest('.msg-assistant[data-item]')
  const b = el(range.endContainer)?.closest('.msg-assistant[data-item]')
  if (!a || a !== b || !root.contains(a)) return null
  if (el(range.commonAncestorContainer)?.closest(SKIP)) return null
  const quote = sel.toString().trim()
  if (!quote) return null
  return { itemId: a.getAttribute('data-item')!, quote, rect: range.getBoundingClientRect() }
}
