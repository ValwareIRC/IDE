// A2UI (https://a2ui.org): the agent describes an interface as data and Prism draws it with A2UI's own
// renderer. This is the agent's half of the protocol's prompt, generate, validate loop, using A2UI's SDK
// and its basic catalog. The surfaces a conversation holds are worked out from its own history, so a
// rewound or branched conversation is checked against what it really shows.
import { randomUUID } from 'node:crypto'
import { A2uiError, A2uiGenerator, CatalogConfig, DirectJsonFormatFactory, InMemoryCatalogProvider, RendererState } from '@a2ui/agent'
import type { TranscriptItem } from '@shared/types'
import catalogDocument from '../../../../node_modules/@a2ui/web_core/src/v1_0/schemas/catalogs/basic/catalog.json'
import { err, type AgentTool } from './types'

export const A2UI_CATALOG_ID = catalogDocument.catalogId

/** One accepted send, as kept on its tool call. */
export interface A2uiBatch {
  id: string
  messages: unknown[]
}

/** A single send is a screenful of interface, not a data dump. */
const MAX_CHARS = 400_000

const PRISM_NOTES = `

## In Prism

Send your messages with the a2ui_send tool, as a JSON array in its "messages" argument, not in your reply. Use protocol version 1.0 and this catalog id: ${A2UI_CATALOG_ID}

Use an interface when it is easier than prose: choices, forms, comparisons, or anything the person will act on. Surfaces stay in the conversation, so change one with updateComponents or updateDataModel rather than making a new one, and remove one with deleteSurface. A surfaceId cannot be reused until that surface is deleted.

When the person uses a Button with an event action, you receive a message containing an <a2ui_event> block holding the A2UI action, with its context resolved. It is what they chose: act on it. Put the values you need in the action's context, or set sendDataModel on the surface to get the whole data model in the block's metadata.

Images, video and audio must be data: URLs. Prism does not load them from the internet.`

let loaded: { catalog: CatalogConfig; prompt: string } | null = null

function a2ui(): { catalog: CatalogConfig; prompt: string } {
  if (loaded) return loaded
  const catalog = new CatalogConfig(new InMemoryCatalogProvider(catalogDocument as unknown as Record<string, unknown>).load())
  const processor = new A2uiGenerator([catalog], undefined, new DirectJsonFormatFactory()).createProcessor({ '1.0': { supportedCatalogIds: [A2UI_CATALOG_ID] } })
  loaded = { catalog, prompt: processor.promptSnippet + PRISM_NOTES }
  return loaded
}

export function a2uiBatchOf(item: TranscriptItem): A2uiBatch | null {
  if (item.kind !== 'tool' || item.isError) return null
  const b = item.meta?.['a2ui'] as Partial<A2uiBatch> | undefined
  return b && typeof b.id === 'string' && Array.isArray(b.messages) ? { id: b.id, messages: b.messages } : null
}

/** The protocol's standard error, so a model can correct what it sent. */
function rejected(e: unknown, messages: unknown[]): string {
  const code = e instanceof A2uiError && e.constructor.name === 'A2uiIntegrityError' ? 'INTEGRITY_ERROR' : 'VALIDATION_FAILED'
  const first = messages[0] as Record<string, Record<string, unknown> | undefined> | undefined
  const body = first?.['createSurface'] ?? first?.['updateComponents'] ?? first?.['updateDataModel'] ?? first?.['deleteSurface']
  const surfaceId = typeof body?.['surfaceId'] === 'string' ? body['surfaceId'] : ''
  const message = e instanceof Error ? e.message : String(e)
  return `Nothing was shown. Correct this and send it again.\n${JSON.stringify({ version: '1.0', error: { code, surfaceId, path: '/messages', message } })}`
}

export function createA2uiTools(history: (sessionId: string) => TranscriptItem[]): AgentTool[] {
  // accepted but perhaps not yet written to the conversation, when calls follow each other quickly
  const unsaved = new Map<string, A2uiBatch[]>()

  const catalogTool: AgentTool = {
    spec: {
      name: 'a2ui_catalog',
      description: 'The A2UI component catalog and message format. Read it once in a conversation before your first a2ui_send.',
      parameters: { type: 'object', properties: {} }
    },
    primaryArg: null,
    readOnly: true,
    risk: () => null,
    summary: () => 'read the interface catalog',
    async execute() {
      return { content: a2ui().prompt, isError: false }
    }
  }

  const sendTool: AgentTool = {
    spec: {
      name: 'a2ui_send',
      description:
        'Show the user a real interface in the conversation (forms, choices, cards, lists, tabs, buttons) using A2UI v1.0 messages: createSurface, updateComponents, updateDataModel, deleteSurface. Read a2ui_catalog first. Good for choices, forms and comparisons. Invalid messages are rejected with the reason and nothing is shown.',
      parameters: {
        type: 'object',
        properties: { messages: { type: 'array', items: { type: 'object' }, description: 'A2UI v1.0 agent-to-renderer messages, in order' } },
        required: ['messages']
      }
    },
    primaryArg: null,
    readOnly: true,
    risk: () => null,
    summary: (a) => {
      const n = Array.isArray(a['messages']) ? a['messages'].length : 0
      return `show an interface (${n} message${n === 1 ? '' : 's'})`
    },
    async execute(args, ctx) {
      const messages = args['messages']
      if (!Array.isArray(messages) || !messages.length) return err('Send at least one A2UI message in "messages".')
      if (JSON.stringify(messages).length > MAX_CHARS) return err('That interface is too large to show. Send less at once.')
      const { catalog } = a2ui()
      const state = new RendererState([catalog.transformedCatalog])
      const saved = history(ctx.sessionId).map(a2uiBatchOf).filter((b): b is A2uiBatch => !!b)
      const known = new Set(saved.map((b) => b.id))
      const pending = (unsaved.get(ctx.sessionId) ?? []).filter((b) => !known.has(b.id))
      for (const b of [...saved, ...pending]) {
        try {
          state.checkTopology(state.apply(b.messages))
        } catch {
          // kept from an older version of the catalog: the new messages are checked without it
        }
      }
      try {
        const surfaces = state.apply(messages)
        state.checkTopology(surfaces)
        const batch: A2uiBatch = { id: randomUUID(), messages }
        unsaved.set(ctx.sessionId, [...pending, batch].slice(-20))
        return { content: `Shown to the user (${surfaces.join(', ')}). If it has buttons, wait for their choice unless you have other work to do; it arrives as a message.`, isError: false, meta: { a2ui: batch } }
      } catch (e) {
        return { content: rejected(e, messages), isError: true }
      }
    }
  }
  return [catalogTool, sendTool]
}
