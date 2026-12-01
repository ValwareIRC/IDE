// A2UI surfaces in a conversation, drawn by A2UI's React renderer with Prism's own components (A2uiCatalog). Each conversation
// has one message processor, so a later update reaches the surface it names and what the person has typed
// into a form survives it. What they do goes back to the agent as A2UI's renderer-to-agent messages.
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { A2uiSurface } from '@a2ui/react'
import { MessageProcessor, type ProcessableMessage } from '@a2ui/web_core'
import { prismCatalog } from './A2uiCatalog'
import type { ToolItem, TranscriptItem } from '@shared/types'
import { a2uiEventText } from '@shared/a2ui'
import { prism } from '@/lib/ipc'
import { useSessions } from '@/state/sessions'
import { toastError } from '@/state/ui'

type Batch = { id: string; messages: Array<Record<string, unknown>> }
type Processor = MessageProcessor

interface World {
  processor: Processor
  applied: string[]
  version: number
  /** What the renderer could not do, by surface. */
  troubles: Record<string, string>
  watchers: Set<() => void>
}

const worlds = new Map<string, World>()
const NO_ITEMS: TranscriptItem[] = []

/** A function the agent asked for is only run when it has just asked, never when a conversation is reopened. */
const STILL_FRESH_MS = 60_000

function batchOf(it: TranscriptItem): (Batch & { ts: number }) | null {
  if (it.kind !== 'tool' || it.isError) return null
  const b = it.meta?.['a2ui'] as Partial<Batch> | undefined
  return b && typeof b.id === 'string' && Array.isArray(b.messages) ? { id: b.id, messages: b.messages as Batch['messages'], ts: it.ts } : null
}

/** Hands a renderer-to-agent message to the agent: straight into its work if it is busy, else as the next message. */
async function tellAgent(sessionId: string, words: string, message: unknown, metadata?: Record<string, unknown>): Promise<void> {
  const text = a2uiEventText(words, message, metadata)
  const st = useSessions.getState()
  try {
    if (st.live[sessionId]?.running) {
      const took = await prism.agent.steer(sessionId, text).catch(() => false)
      if (!took) st.enqueue(text, sessionId)
    } else await st.send(text, undefined, sessionId)
  } catch (e) {
    toastError(e, 'Could not reach the agent')
  }
}

function makeWorld(sessionId: string): World {
  const world: World = { processor: null as unknown as Processor, applied: [], version: 0, troubles: {}, watchers: new Set() }
  world.processor = new MessageProcessor(
    [prismCatalog],
    (a) => {
      const action = a as unknown as { name: string; userMessage?: string }
      const data = world.processor.getRendererDataModel('v1.0')
      void tellAgent(sessionId, action.userMessage?.trim() || `Chose “${action.name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase()}”`, { version: '1.0', action }, data ? { a2uiRendererDataModel: data } : undefined)
    },
    {
      version: 'v1.0',
      reportErrorsOnly: true,
      outboundListener: (m) => void tellAgent(sessionId, 'The interface answered a function call.', m),
      errorHandler: (e) => {
        const error = (e as unknown as { error?: { message?: string; surfaceId?: string } }).error
        world.troubles[error?.surfaceId ?? ''] = error?.message ?? 'The interface could not be drawn.'
        world.version++
        for (const w of world.watchers) w()
        // the protocol has the renderer report this, and a busy agent can put it right at once
        if (useSessions.getState().live[sessionId]?.running) void tellAgent(sessionId, 'An interface you sent could not be drawn.', e)
      }
    }
  )
  worlds.set(sessionId, world)
  return world
}

/** Brings the conversation's processor up to its history; a rewound conversation starts again. */
function sync(sessionId: string, items: TranscriptItem[]): World {
  const batches = items.map(batchOf).filter((b): b is Batch & { ts: number } => !!b)
  let world = worlds.get(sessionId) ?? makeWorld(sessionId)
  if (world.applied.some((id, i) => batches[i]?.id !== id)) {
    const watchers = world.watchers
    world.processor.model.dispose?.()
    world = makeWorld(sessionId)
    world.watchers = watchers
  }
  let changed = false
  for (const b of batches.slice(world.applied.length)) {
    const fresh = Date.now() - b.ts < STILL_FRESH_MS
    const messages = fresh ? b.messages : b.messages.filter((m) => !('callRendererFunction' in m))
    world.processor.processMessages(messages as unknown as ProcessableMessage[])
    world.applied.push(b.id)
    changed = true
  }
  if (changed) {
    world.version++
    const watchers = [...world.watchers]
    queueMicrotask(() => watchers.forEach((w) => w()))
  }
  return world
}

function Surfaces({ sessionId, ids }: { sessionId: string; ids: string[] }): React.JSX.Element | null {
  const items = useSessions((s) => s.items[sessionId] ?? NO_ITEMS)
  const world = useMemo(() => sync(sessionId, items), [sessionId, items])
  useEffect(() => void sync(sessionId, items), [sessionId, items])
  useSyncExternalStore(
    (w) => {
      world.watchers.add(w)
      return () => world.watchers.delete(w)
    },
    () => world.version
  )
  const shown = ids.map((id) => ({ id, surface: world.processor.model.getSurface(id) })).filter((x) => x.surface || world.troubles[x.id])
  if (!shown.length) return null
  return (
    <>
      {shown.map(({ id, surface }) => (
        <section key={id} className="prism-a2ui" aria-label="Interface from the agent">
          {surface && <A2uiSurface surface={surface as never} />}
          {world.troubles[id] && (
            <div className="a2ui-trouble" role="alert">
              {world.troubles[id]}
            </div>
          )}
        </section>
      ))}
    </>
  )
}

/** The surfaces created by these steps of a turn. Most turns have none, and pay for nothing. */
export function A2uiCards({ sessionId, items }: { sessionId: string | null; items: ToolItem[] }): React.JSX.Element | null {
  const ids: string[] = []
  for (const it of items) {
    const b = batchOf(it)
    for (const m of b?.messages ?? []) {
      const made = m['createSurface'] as { surfaceId?: unknown } | undefined
      if (typeof made?.surfaceId === 'string' && !ids.includes(made.surfaceId)) ids.push(made.surfaceId)
    }
  }
  if (!sessionId || !ids.length) return null
  return <Surfaces sessionId={sessionId} ids={ids} />
}
