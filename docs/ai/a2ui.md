# A2UI in Prism

Prism implements A2UI protocol v1.0 (https://a2ui.org) using the project's own packages. Read the spec before changing this; A2UI's guide warns against writing it from memory.

- Agent side: `src/core/agent/tools/a2ui.ts`. `a2ui_catalog` gives the SDK's Direct JSON prompt for the basic catalog; `a2ui_send` validates with `RendererState` and returns the protocol's error format so the model can correct itself. Both are offered to Prism's agent and to Claude Agent.
- Renderer side: `src/renderer/src/panels/agent/A2ui.tsx`. One `MessageProcessor` per conversation, drawn with `A2uiSurface`. Accepted messages are stored on the tool call (`meta.a2ui`), and the history is the source of truth, so rewinds and branches rebuild correctly.
- Transport: renderer-to-agent messages go as one conversation message, plain words plus an `<a2ui_event>` block with the message and metadata (`src/shared/a2ui.ts`).
- Look: `src/renderer/src/panels/agent/A2uiCatalog.tsx` keeps A2UI's basic catalog (same id, schemas and functions, through `basicCatalog.withEntries`) and draws all 18 components with Prism's own controls. A2UI's React wrappers are `display: contents`, so a weight or alignment goes on the element drawn inside them.
- A press shows as a small note under the card, not a chat bubble (`isA2uiEvent`). What someone typed into a form is not kept across a restart: only what the agent sent is stored.
- Dependencies: `@a2ui/react` declares zod 3 as a peer, but only its types use it. Its runtime schemas come from `@a2ui/web_core`, which has its own zod 3. The peer warning is expected.
- The content security policy blocks remote images, video and audio on purpose: an agent must not be able to make the app fetch a URL just by showing something.
