// The room: the conversations the user let talk to each other, and the user, in one place
// (main/rooms.ts). Everything said between them shows here in order; what each agent did in between
// folds into a row, as a helper's work does. The user can write to everyone or to one of them, and
// answer a question one of them asked; only the one addressed is woken.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, Bot, ChevronDown, ChevronRight, CircleHelp, Hand, Loader2, MessagesSquare, Pause, PhoneOff, Play, User } from 'lucide-react'
import type { LinkRequest, RoomEntry, RoomView } from '@shared/ipc'
import { prism } from '@/lib/ipc'
import { toastError } from '@/state/ui'
import { cx } from '@/lib/format'
import { Markdown } from '@/components/Markdown'
import { useLayout } from '@/state/layout'
import { useSessions } from '@/state/sessions'

/** Each participant keeps one colour for the whole room. */
const HUES = [265, 190, 25, 140, 330, 55]

export function RoomPanel({ roomId }: { roomId: string }): React.JSX.Element {
  const [room, setRoom] = useState<RoomView | null | undefined>(undefined)
  const [text, setText] = useState('')
  const [to, setTo] = useState('all')
  const flow = useRef<HTMLDivElement>(null)

  const load = useCallback(() => {
    void prism.rooms.get(roomId).then(setRoom).catch(() => setRoom(null))
  }, [roomId])
  useEffect(() => {
    load()
    const off = prism.rooms.onChanged((id) => id === roomId && load())
    // what each agent is doing changes without the room changing
    const t = setInterval(load, 2000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [roomId, load])

  const count = room?.entries.length ?? 0
  useEffect(() => {
    flow.current?.scrollTo({ top: flow.current.scrollHeight, behavior: 'smooth' })
  }, [count])

  const hue = useMemo(() => new Map((room?.members ?? []).map((m, i) => [m.id, HUES[i % HUES.length]!])), [room?.members])
  if (room === undefined) return <div className="room-panel faint small">Opening the room…</div>
  if (room === null) return <div className="room-panel faint small">This room has ended: everyone in it hung up, or Prism was restarted.</div>

  const name = (id: string): string => (id === 'user' ? 'You' : id === 'all' ? 'everyone' : (room.members.find((m) => m.id === id)?.title ?? 'someone who left'))
  const send = (): void => {
    let body = text.trim()
    let target = to
    // "@name …" picks who it is for
    const at = /^@(\S+)\s+/.exec(body)
    if (at) {
      const hit = room.members.find((m) => m.title.toLowerCase().replace(/\s+/g, '').startsWith(at[1]!.toLowerCase()))
      if (hit) {
        target = hit.id
        body = body.slice(at[0].length)
      }
    }
    if (!body) return
    setText('')
    void prism.rooms.post(roomId, body, target).then(load).catch(toastError)
  }
  const open = (m: RoomView['members'][number]): void => {
    if (!m.here) return
    void useSessions.getState().select(m.id)
    useLayout.getState().openAgent()
  }
  const working = room.members.filter((m) => m.status !== 'idle')

  return (
    <div className="room-panel">
      <div className="room-head">
        <MessagesSquare size={15} className="accent" />
        <b>Talking together</b>
        <div className="room-people">
          <span className="room-person you" title="You">
            <User size={12} /> You
          </span>
          {room.members.map((m) => (
            <button
              key={m.id}
              className={cx('room-person', m.status)}
              style={{ ['--hue' as string]: hue.get(m.id) }}
              title={`${m.title}${m.project ? ` (project ${m.project})` : ''}${m.model ? `, on ${m.model}` : ''}${m.doing ? `\n${m.doing}` : ''}${m.here ? '\nOpen its own conversation' : '\nIts own conversation is in the window for that project'}`}
              onClick={() => open(m)}
            >
              <Bot size={12} />
              <span className="truncate">{m.title}</span>
              <span className="room-status">{m.status === 'running' ? 'working' : m.status === 'waiting' ? 'waiting for you' : 'idle'}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        <button className="btn sm ghost" title="Disconnect everyone in this room. Talking again needs your OK." onClick={() => void prism.rooms.leave(roomId).catch(toastError)}>
          <PhoneOff size={13} /> Hang up
        </button>
      </div>

      <div className="room-flow selectable" ref={flow}>
        {room.entries.map((e) => (
          <Entry key={e.id} e={e} name={name} hue={hue} roomId={roomId} onDone={load} />
        ))}
        {working.map((m) => (
          <div key={m.id} className="room-live" style={{ ['--hue' as string]: hue.get(m.id) }}>
            <Loader2 size={12} className="spin" />
            <b>{m.title}</b>
            <span className="faint truncate">{m.doing || (m.status === 'waiting' ? 'is waiting for you' : 'is working')}</span>
          </div>
        ))}
      </div>

      {room.paused && (
        <div className="room-paused">
          <Pause size={13} />
          <span>
            They have sent each other {room.run} messages without you, so the room is waiting for you. Write something, or let them carry on.
          </span>
          <button className="btn sm" onClick={() => void prism.rooms.resume(roomId).then(load).catch(toastError)}>
            <Play size={12} /> Carry on
          </button>
        </div>
      )}

      {/* the same message box as a conversation's: same frame, text box and send button */}
      <div className="composer room-compose">
        <div className="composer-input">
        <textarea
          rows={1}
          value={text}
          placeholder={to === 'all' ? 'Write to everyone here, or start with @name for one of them' : `Write to ${name(to)}; only they are woken`}
          aria-label="Your message"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              send()
            }
          }}
        />
          <span className="send-group">
            <button className="send-btn" title="Send (Enter)" aria-label="Send" disabled={!text.trim()} onClick={send}>
              <ArrowUp size={16} strokeWidth={2.5} />
            </button>
          </span>
        </div>
        <div className="composer-bar">
          <span className="faint xs">To</span>
          <div className="room-to" role="radiogroup" aria-label="Who it is for">
            <button role="radio" aria-checked={to === 'all'} className={cx('room-to-pick', to === 'all' && 'on')} onClick={() => setTo('all')}>
              everyone
            </button>
            {room.members.map((m) => (
              <button key={m.id} role="radio" aria-checked={to === m.id} className={cx('room-to-pick', to === m.id && 'on')} style={{ ['--hue' as string]: hue.get(m.id) }} onClick={() => setTo(m.id)}>
                {m.title}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function Entry({ e, name, hue, roomId, onDone }: { e: RoomEntry & { steps?: string[] }; name: (id: string) => string; hue: Map<string, number>; roomId: string; onDone: () => void }): React.JSX.Element | null {
  const [openSteps, setOpenSteps] = useState(false)
  const [reply, setReply] = useState('')
  if (e.kind === 'joined' || e.kind === 'left') return <div className="room-event faint small">{name(e.from)} {e.kind === 'joined' ? 'joined' : 'left'}</div>
  if (e.kind === 'paused') return <div className="room-event faint small">{e.text}</div>
  if (e.kind === 'resumed') return <div className="room-event faint small">You let them carry on</div>
  if (e.kind === 'answer') return null
  const mine = e.from === 'user'
  const style = mine ? undefined : { ['--hue' as string]: hue.get(e.from) }
  const answer = (a: string): void => void prism.rooms.answerQuestion(roomId, e.id, a).then(onDone).catch(toastError)
  return (
    <div className={cx('room-msg', mine && 'mine', e.kind === 'question' && 'question')} style={style}>
      {e.steps && e.steps.length > 0 && (
        <button className="room-steps" onClick={() => setOpenSteps((o) => !o)}>
          {openSteps ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          <Bot size={12} />
          {name(e.from)} worked: {e.steps.length} step{e.steps.length === 1 ? '' : 's'}
        </button>
      )}
      {openSteps && (
        <ul className="room-step-list mono xs">
          {e.steps!.map((s, i) => (
            <li key={i} className="truncate">
              {s}
            </li>
          ))}
        </ul>
      )}
      <div className="room-who">
        {e.kind === 'question' ? <CircleHelp size={12} /> : mine ? <User size={12} /> : <Bot size={12} />}
        <b>{name(e.from)}</b>
        <span className="faint">
          {e.kind === 'question' ? 'asks you' : `to ${e.to === 'user' ? 'you' : name(e.to)}`} · {new Date(e.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>
      <div className="room-text">
        <Markdown text={e.text} />
      </div>
      {e.kind === 'question' &&
        (e.answered !== undefined ? (
          <div className="room-answered">
            <Hand size={12} /> You answered: <b>{e.answered}</b>
          </div>
        ) : (
          <div className="room-options">
            {(e.question?.options ?? []).map((o) => (
              <button key={o.label} className="btn sm" title={o.description} onClick={() => answer(o.label)}>
                {o.label}
              </button>
            ))}
            <input
              className="input sm"
              placeholder="Or answer in your own words"
              value={reply}
              onChange={(ev) => setReply(ev.target.value)}
              onKeyDown={(ev) => ev.key === 'Enter' && reply.trim() && answer(reply.trim())}
            />
          </div>
        ))}
    </div>
  )
}

/**
 * Conversations asking to talk with one of the user's, shown in every window so the request is seen
 * wherever the user is. The question belongs to the side being reached: letting someone in.
 */
export function LinkRequestCards(): React.JSX.Element | null {
  const [asks, setAsks] = useState<LinkRequest[]>([])
  useEffect(() => {
    if (!prism.rooms) return
    void prism.rooms.requests().then(setAsks).catch(() => {})
    return prism.rooms.onRequests(setAsks)
  }, [])
  if (!asks.length) return null
  const answer = (r: LinkRequest, allow: boolean): void => {
    setAsks((a) => a.filter((x) => x.id !== r.id))
    void prism.rooms
      .answer(r.id, allow)
      .then((roomId) => roomId && useLayout.getState().openRoom(roomId))
      .catch(toastError)
  }
  return (
    <div className="link-asks">
      {asks.map((r) => (
        <div key={r.id} className="link-ask" role="dialog" aria-label={`${r.fromTitle} wants to talk with ${r.toTitle}`}>
          <div className="link-ask-head">
            <MessagesSquare size={14} className="accent" />
            <span>
              <b>{r.fromTitle}</b>
              {r.fromProject ? <span className="faint"> ({r.fromProject})</span> : null} wants to talk with <b>{r.toTitle}</b>
              {r.toProject ? <span className="faint"> ({r.toProject})</span> : null}
            </span>
          </div>
          <div className="link-ask-first selectable">{r.text}</div>
          <div className="faint xs">Only conversations in this Prism can ask; nothing outside it can. Once you let it in, they can talk until one of them or you hangs up, and you see it all in a shared room.</div>
          <div className="link-ask-buttons">
            <button className="btn sm ghost" onClick={() => answer(r, false)}>
              Not now
            </button>
            <button className="btn sm primary" onClick={() => answer(r, true)}>
              Let it in
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
