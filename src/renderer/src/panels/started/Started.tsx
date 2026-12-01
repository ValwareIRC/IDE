// Everything the agents started that is still running, in every window: what a command is running now,
// and what it left behind after it ended (a test server, a game), so it can be stopped before it gets in
// the way. Something left running for over an hour is flagged.
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Square, TriangleAlert } from 'lucide-react'
import { prism } from '@/lib/ipc'
import { toastError } from '@/state/ui'
import { cx } from '@/lib/format'

type Started = Awaited<ReturnType<typeof prism.app.started>>[number]

const HOUR = 60 * 60_000

const age = (ms: number): string => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`
}

export function StartedPanel(): React.JSX.Element {
  const [list, setList] = useState<Started[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState<Set<number>>(new Set())

  const refresh = useCallback(() => {
    setBusy(true)
    prism.app
      .started()
      .then(setList)
      .catch(toastError)
      .finally(() => setBusy(false))
  }, [])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 15_000)
    const off = prism.app.onStartedCount(() => refresh())
    return () => {
      clearInterval(t)
      off()
    }
  }, [refresh])

  const stop = (pid: number): void => {
    setStopping((s) => new Set(s).add(pid))
    prism.app
      .stopStarted(pid)
      .then(refresh)
      .catch(toastError)
      .finally(() =>
        setStopping((s) => {
          const n = new Set(s)
          n.delete(pid)
          return n
        })
      )
  }

  const left = (list ?? []).filter((x) => x.leftBehind)
  const running = (list ?? []).filter((x) => !x.leftBehind)

  const row = (x: Started): React.JSX.Element => {
    const old = x.leftBehind && Date.now() - x.startedAt > HOUR
    return (
      <div key={x.pid} className={cx('started-row', old && 'old')}>
        <div className="started-main">
          <div className="started-name">
            {old && <TriangleAlert size={13} className="warn" aria-label="Running for over an hour" />}
            <b>{x.name.replace(/\.exe$/i, '')}</b>
            <span className="faint small">running {age(x.startedAt)}</span>
            {x.sessionTitle && (
              <span className="faint small truncate">
                · from “{x.sessionTitle}”{x.project ? ` (${x.project})` : ''}
              </span>
            )}
          </div>
          <div className="started-cmd mono small truncate" title={x.command}>
            {x.command.split('\n')[0]}
          </div>
          <div className="started-cmd mono xs faint truncate" title={x.commandLine}>
            {x.commandLine}
          </div>
        </div>
        <button className="btn sm" disabled={stopping.has(x.pid)} onClick={() => stop(x.pid)} title="Stop it, and anything it started">
          <Square size={12} /> {stopping.has(x.pid) ? 'Stopping…' : 'Stop'}
        </button>
      </div>
    )
  }

  return (
    <div className="started-panel">
      <div className="started-head">
        <h2>Running programs</h2>
        <span className="faint small">What the agents started, in every window.</span>
        <span className="grow" />
        <button className="icon-btn sm" title="Look again" aria-label="Look again" disabled={busy} onClick={refresh}>
          <RefreshCw size={13} className={cx(busy && 'spin')} />
        </button>
      </div>
      {list === null ? (
        <div className="faint small">Looking…</div>
      ) : !list.length ? (
        <div className="faint small">Nothing the agents started is running.</div>
      ) : (
        <>
          {left.length > 0 && (
            <section>
              <h3>Left running</h3>
              <p className="faint small">The command that started each of these has finished, but they carried on. Stop the ones nobody needs.</p>
              {left.map(row)}
            </section>
          )}
          {running.length > 0 && (
            <section>
              <h3>Running a command now</h3>
              {running.map(row)}
            </section>
          )}
        </>
      )}
    </div>
  )
}
