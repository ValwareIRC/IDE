// What a thread looks like in the conversation it came from: a button by selected words to start one,
// the threads of an answer listed under it, and (when threads open there) the thread itself under the answer.
import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUp, Maximize2, MessageSquare, X } from 'lucide-react'
import { Markdown } from '@/components/Markdown'
import { useSessions } from '@/state/sessions'
import { useLayout } from '@/state/layout'
import { openThread, selectedInAnswer, startThread, useAnswerThreads, useThreads, type Thread } from '@/lib/threads'
import { useApp } from '@/state/app'

/** Which conversation, and which dock panel shows it, for everything drawn inside that panel. */
export const ThreadPlace = createContext<{ sessionId: string | null; panel: string }>({ sessionId: null, panel: 'agent' })

function short(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1)}…` : one
}

/** A small button above words selected in an answer, to start a thread on them. */
export function SelectionBubble({ root }: { root: React.RefObject<HTMLElement | null> }): React.JSX.Element | null {
  const { sessionId, panel } = useContext(ThreadPlace)
  const [at, setAt] = useState<{ itemId: string; quote: string; x: number; y: number } | null>(null)
  useEffect(() => {
    let timer = 0
    const check = (): void => {
      window.clearTimeout(timer)
      // wait for the selection to settle, so the button does not chase the mouse while dragging
      timer = window.setTimeout(() => {
        const s = selectedInAnswer(root.current)
        setAt(s ? { itemId: s.itemId, quote: s.quote, x: s.rect.left + s.rect.width / 2, y: s.rect.top } : null)
      }, 220)
    }
    document.addEventListener('selectionchange', check)
    const box = root.current
    const hide = (): void => setAt(null)
    box?.addEventListener('scroll', hide, { passive: true })
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('selectionchange', check)
      box?.removeEventListener('scroll', hide)
    }
  }, [root])
  if (!at || !sessionId) return null
  const y = Math.max(8, at.y - 38)
  // drawn on the page itself: inside the dock, "fixed" is measured from the panel, not the window
  return createPortal(
    <button
      className="thread-bubble"
      style={{ left: Math.max(8, at.x - 40), top: y }}
      // keep the selection: pressing a button would otherwise clear it before the click
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const s = at
        setAt(null)
        window.getSelection()?.removeAllRanges()
        void startThread(sessionId, s.itemId, s.quote, panel)
      }}
      title="Start a thread about these words"
    >
      <MessageSquare size={13} /> Thread
    </button>,
    document.body
  )
}

/** The threads started on parts of one answer, under it; and any of them open there. */
export function AnswerThreads({ itemId }: { itemId: string }): React.JSX.Element | null {
  const { sessionId, panel } = useContext(ThreadPlace)
  const threads = useAnswerThreads(sessionId, itemId)
  const shown = useThreads((s) => s.shown)
  const under = useApp((s) => (s.settings?.conversation?.threads ?? 'side') === 'under') && !window.__prismMobile
  if (!threads.length) return null
  return (
    <>
      <div className="thread-chips">
        {threads.map((t) => (
          <button key={t.id} className={`thread-chip${under && shown[t.id] ? ' on' : ''}`} onClick={() => (under && shown[t.id] ? useThreads.getState().toggle(t.id, false) : openThread(t, panel))} title={`Thread about: ${t.quote}`}>
            <MessageSquare size={11} />
            <span className="truncate">“{short(t.quote, 40)}”</span>
          </button>
        ))}
      </div>
      {under && threads.filter((t) => shown[t.id]).map((t) => <ThreadUnder key={t.id} thread={t} panel={panel} />)}
    </>
  )
}

/** A thread drawn under the answer it is about: its messages and a box to reply in. */
function ThreadUnder({ thread, panel }: { thread: Thread; panel: string }): React.JSX.Element {
  const session = useSessions((s) => s.sessions.find((x) => x.id === thread.id))
  const items = useSessions((s) => s.items[thread.id])
  const live = useSessions((s) => s.live[thread.id])
  const inbox = useSessions((s) => s.inbox[thread.id])
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => void useSessions.getState().ensure(thread.id), [thread.id])
  // the quote handed over when the thread was started goes in this box
  useEffect(() => {
    if (!inbox?.text) return
    setText((t) => t + inbox.text)
    useSessions.getState().takeInbox(thread.id)
    requestAnimationFrame(() => {
      const el = box.current
      if (el) {
        el.focus()
        el.selectionStart = el.selectionEnd = el.value.length
      }
    })
  }, [inbox?.text, thread.id])
  // only what was said in the thread: the conversation it was copied from is above it already
  const since = session?.createdAt ?? 0
  const said = (items ?? []).filter((i) => i.ts >= since && (i.kind === 'user' || (i.kind === 'assistant' && i.text.trim())))
  const send = (): void => {
    const t = text.trim()
    if (!t || live?.running) return
    setText('')
    void useSessions.getState().send(t, undefined, thread.id)
  }
  return (
    <div className="thread-under">
      <div className="thread-under-head">
        <MessageSquare size={12} />
        <span className="grow truncate">“{short(thread.quote, 70)}”</span>
        <button
          className="icon-btn"
          title="Open it beside the conversation"
          onClick={() => {
            useThreads.getState().toggle(thread.id, false)
            useLayout.getState().controller?.open({ kind: 'agent', id: `agent:${thread.id}`, title: session?.title ?? 'Thread', params: { sessionId: thread.id }, area: 'right', near: { panel, how: 'right' }, focus: true })
          }}
        >
          <Maximize2 size={12} />
        </button>
        <button className="icon-btn" title="Fold it away" onClick={() => useThreads.getState().toggle(thread.id, false)}>
          <X size={12} />
        </button>
      </div>
      {said.map((i) =>
        i.kind === 'user' ? (
          <div key={i.id} className="thread-msg you">
            <Markdown text={i.text} />
          </div>
        ) : i.kind === 'assistant' ? (
          <div key={i.id} className="thread-msg">
            <Markdown text={i.text} />
          </div>
        ) : null
      )}
      {live?.running && <div className="thread-msg working">{live.text.trim() ? <Markdown text={live.text} /> : 'Thinking…'}</div>}
      <div className="composer thread-composer">
        <textarea
          ref={box}
          className="composer-input"
          rows={2}
          value={text}
          placeholder="Reply in this thread"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
        <div className="composer-bar">
          <span className="grow" />
          <button className="send-btn" disabled={!text.trim() || !!live?.running} onClick={send} title="Send">
            <ArrowUp size={14} />
          </button>
        </div>
      </div>
    </div>
  )
}
