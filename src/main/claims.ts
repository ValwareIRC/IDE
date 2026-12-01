// Which agent is editing which file, across every project and window, so two agents do not
// change the same file without knowing. A file an agent writes is its own while that agent is
// working and for a while after its last change. Another agent that goes to write it is stopped
// once and told who has it, to ask them first (message_session); trying again goes ahead, so
// agents that have agreed, or one the user told to carry on, are never locked out.

/** How long after its last change a file stays an idle agent's. */
const HOLD_MS = 10 * 60_000
/** How long a warned agent has to try again and go ahead anyway. */
const AGAIN_MS = 5 * 60_000

const held = new Map<string, { sessionId: string; at: number }>()
const warned = new Map<string, number>()

export interface Holder {
  sessionId: string
  /** When it last wrote the file. */
  at: number
}

/**
 * Before a session writes a file: null to go ahead (the file is now its own), or the session that
 * has it. `working` says whether a session is in the middle of a turn right now.
 */
export function claim(sessionId: string, absPath: string, working: (sessionId: string) => boolean): Holder | null {
  const key = absPath.replace(/\\/g, '/').toLowerCase()
  const now = Date.now()
  const h = held.get(key)
  const theirs = h && h.sessionId !== sessionId && (working(h.sessionId) || now - h.at < HOLD_MS)
  const w = `${sessionId}|${key}`
  if (theirs && !(now - (warned.get(w) ?? 0) < AGAIN_MS)) {
    warned.set(w, now)
    return { sessionId: h.sessionId, at: h.at }
  }
  warned.delete(w)
  held.set(key, { sessionId, at: now })
  return null
}

/** A session that is gone lets go of its files. */
export function releaseAll(sessionId: string): void {
  for (const [k, h] of held) if (h.sessionId === sessionId) held.delete(k)
}
