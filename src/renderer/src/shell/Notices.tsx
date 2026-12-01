// Prism's messages on the computer: a line in the status bar for a few seconds, and a bell that keeps
// the recent ones. Nothing is drawn over the work.
import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle, Bell, CheckCircle2, Info } from 'lucide-react'
import { useUi, type Toast } from '@/state/ui'
import { timeAgo } from '@/lib/format'

function Mark({ kind }: { kind: Toast['kind'] }): React.JSX.Element {
  if (kind === 'error') return <AlertCircle size={12} className="rose" aria-hidden />
  if (kind === 'success') return <CheckCircle2 size={12} className="mint" aria-hidden />
  return <Info size={12} className="accent" aria-hidden />
}

/** The newest message, while it lasts. Always on the page, so a screen reader hears each one arrive. */
export function NoticeLine(): React.JSX.Element {
  const now = useUi((s) => s.toasts[s.toasts.length - 1])
  return (
    <span className="sb-notice-live" role="status" aria-live="polite">
      {now && (
        <button className={`sb-item clickable sb-notice ${now.kind}`} title={now.detail ? `${now.title}: ${now.detail}` : now.title} onClick={() => useUi.getState().setNoticesOpen(true)}>
          <Mark kind={now.kind} />
          <span className="truncate">
            {now.title}
            {now.detail ? `: ${now.detail.replace(/\s+/g, ' ')}` : ''}
          </span>
        </button>
      )}
    </span>
  )
}

/** The bell, and the list of recent messages it opens. */
export function NoticeBell(): React.JSX.Element | null {
  const notices = useUi((s) => s.notices)
  const open = useUi((s) => s.noticesOpen)
  const setOpen = useUi((s) => s.setNoticesOpen)
  const unread = notices.filter((n) => !n.read)
  const list = useRef<HTMLDivElement>(null)
  const bell = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent): void => {
      const at = e.target as Node
      if (!list.current?.contains(at) && !bell.current?.contains(at) && !(at as Element).closest?.('.sb-notice')) setOpen(false)
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('keydown', key)
    }
  }, [open, setOpen])
  if (!notices.length) return null
  const say = unread.length ? `${unread.length} new message${unread.length === 1 ? '' : 's'}` : 'Recent messages'
  return (
    <>
      <button ref={bell} className={`sb-item clickable sb-bell${unread.some((n) => n.kind === 'error') ? ' error' : ''}`} title={say} aria-label={say} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Bell size={12} aria-hidden />
        {unread.length > 0 && <span>{unread.length}</span>}
      </button>
      {open &&
        createPortal(
          <div ref={list} className="popover notice-list" role="dialog" aria-label="Recent messages">
            <div className="notice-head">
              <b className="grow">Recent</b>
              <button
                className="btn sm ghost"
                onClick={() => {
                  useUi.getState().clearNotices()
                  setOpen(false)
                }}
              >
                Clear
              </button>
            </div>
            {[...notices].reverse().map((n) => (
              <div key={n.id} className="notice-row">
                <Mark kind={n.kind} />
                <div className="grow">
                  <div className="notice-title">
                    <span className="grow">{n.title}</span>
                    <span className="faint">{timeAgo(n.ts)}</span>
                  </div>
                  {n.detail && <div className="dim small selectable notice-detail">{n.detail}</div>}
                </div>
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  )
}
