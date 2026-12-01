# Prism on the OS: inheriting the companion

When Prism runs on Valerie's OS (as the Flatpak `com.valware.prism`), it takes the companion's AI,
identity, face, voice and memory as working defaults, with no setup. Every one of them can still be
changed inside Prism. Agreed with the OS project's agent on 2026-10-31; the OS keeps the same contract
in `docs/companion-api.md`. If the two copies disagree, the OS's copy is the contract.

Decisions (Valerie, 2026-10-31):
- Apps reach the OS's AI only through the OS, never its keys; the OS asks once per app.
- One character: inherit everything possible, as defaults, never as locks.
- Prism still offers all its other models; the OS's AI is the default that needs no setup.
- Approvals for Prism's tool calls come from Prism's own cards.
- The companion's personality is inherited, but Prism's working rules win wherever they meet
  (accuracy, terse code and comments, tool discipline).
- Memory is fully integrated, both ways. The face works both ways.
- The microphone: the OS voice service lends it to one listener; a Prism voice call holds it, and
  it goes back when the call ends or Prism closes.

## The contract

### Finding it
- Socket per app: `$XDG_RUNTIME_DIR/app/<app-id>/os-companion.sock`
  (Prism: `/run/user/1000/app/com.valware.prism/os-companion.sock`). Flatpak mounts that folder into
  the sandbox, so no manifest permission or network is needed. The path names the app.
- No socket means the app isn't on this OS.
- HTTP/1.1 over the socket. AI requests use the OpenAI shapes, everything else is JSON, events come
  as SSE on `GET /events`.

### Consent
- One prompt, two lines that can each be allowed on their own: "Prism wants to use your AI" and
  "share what I know about you, both ways".
- While the prompt is up, requests are held open for up to 2 minutes, then answered normally if
  allowed. Requests made meanwhile all wait on the same prompt.
- `403 {"error":"consent_denied"}` when refused; `403 {"error":"consent_pending"}` only on timeout.
  `POST /consent/request` asks again, only when the person asks the app to.
- Stored by the OS; changed in Settings > Apps. `/memory` uses the memory line, everything else the
  AI line.

### AI
- `POST /v1/chat/completions` (streaming or not) and `GET /v1/models`, forwarded to whichever mind
  she chose (built-in, local or cloud). Nothing is added to the prompt.
- `/v1/models` lists one model, `"os"`, with a `label` (e.g. "Claude Sonnet (yours)"), and
  `"tools":false` when the mind cannot call tools (Prism then keeps it for chat).
- Function calling passes through: `tools`, `tool_choice`, `tool_calls`, `role:"tool"` messages with
  `tool_call_id`, `image_url` data URLs and `stream_options`. OpenAI-speaking minds get the body
  byte for byte with only `model` and the key swapped; Anthropic and Gemini minds are translated.
  Usage comes in the final stream chunk when the mind gives it.
- `503 {"error":"no_mind"}` when no mind is set up.

### Identity
- `GET /identity` returns `{"name","pronouns" (only if set),"persona","voice":{"id","pitch"},
  "vrm":{"version","sha256"} or null,"version"}`.
- `GET /identity/vrm` returns the file, with the sha256 as its ETag.
- `/events` sends `identity {"version"}` when anything changes.

### The face (both ways)
- `/events`: `mood {"name"}` and `act {"name"}` (the names used by `[[mood:]]` and `[[act:]]`),
  `speaking {"level","f1","f2"}` every 20 ms while the OS speaks, and `gaze {"x","y"}`.
- `POST /avatar {"mood"}` or `{"act"}`: the desktop companion does the same.
- Apps render the VRM themselves; the OS sends no frames.

### Voice
- `POST /voice/speak {"text","voice"?}`: one queue shared with the companion, so they never overlap.
  The reply waits until the line has been said: `{"done":true}`, or `{"done":false,"why":"stopped"}`.
- `POST /voice/stop` stops everything this app queued, at once.
- In the Flatpak, PulseAudio plays (so Web Audio works for other sounds) but records nothing, so the
  page has no microphone: calls hear only through `/voice/*`, and speak only through `/voice/speak`,
  which also moves the companion's face.
- `POST /voice/listen/claim` returns `{"granted","token"}`. While an app holds the mic, the companion
  stops listening and shows that it is in a call.
- With the token: `GET /voice/listen?token=` gives SSE `partial` and `final` transcripts (the OS's
  whisper); `GET /voice/mic?token=` gives raw 16 kHz mono s16 PCM.
- `POST /voice/listen/release` gives the mic back. Closing the socket releases it too.

### Memory (both ways)
- An entry: `{"id":"m_…","text","kind","at":"ISO time","source","app"}`.
  - kind: `rhythm|protect|words|voice|presence|boundaries|redesign` (the learned fields), `about`
    (something she said about herself), or `note`.
  - source: `onboarding|companion|person|app`, and `app` holds the app id when source is `app`.
- `GET /memory` returns `{"version","entries"}`. `GET /memory?since=n` returns only changes; a
  forgotten entry comes back as `{"id","deleted":true}`.
- `POST /memory {"text","kind"}` adds an entry; `{"id","text"}` corrects one. The reply is the stored
  entry, id included, so the app can link its own copy to it. The OS stores it as if
  the companion had learned it (shown in Settings as "from Prism").
- `DELETE /memory/<id>` forgets it.
- Every change, from either side, bumps the version and sends `memory {"version"}` on `/events`.
- "Forget that" in either place deletes the entry, so it is gone from both. The OS keeps only the
  forgotten entry's id, never its text.

### Settled while building (the OS's copy has the full wording)
- `/events` opens with `event: hello` `{"identity":n,"memory":n|null}` and sends `: ping` every 15 s.
- `speaking` comes at most about 30 times a second.
- `/voice/speak`'s `why`: `stopped`, `unavailable`, `voice_off` or `no_text`.
- `/voice/listen` sends `ready`, `speech {"state":"start"|"end"}` (with `"over_voice":true` when it
  started while the OS was speaking), `final {"text"}` and `end`; no partials yet. The OS has no echo
  cancelling, so Prism ignores an `over_voice` start in the first 300 ms of each line it says.
- The mic stays lent while a listen stream is open, and goes back 10 s after the last one closes.
- `GET /consent` gives `{"ai","memory"}` without asking; `POST /consent/request` waits for the answer.
- `POST /memory` may answer `409 {"error":"full"}`; Prism lets it go.
- Names: Prism's wave, nod, shake and laugh are the OS's own; Prism's smile is the OS's mood `happy`
  both ways. An app's own `/avatar` is never echoed back to it.
- On the real OS: `node scripts/companion-test/run.mjs --real` builds `.out/real.cjs`, run inside the
  Flatpak with `ELECTRON_RUN_AS_NODE=1 /app/prism/prism real.cjs`.

### The built-in model (added 2026-11-04)
- `/v1/models` lists `"os"` (the companion's own mind, whatever it is) and, when this computer has one,
  `"local"`: the built-in model, e.g. `{"id":"local","label":"Qwen3 8B (on this computer)","tools":true,
  "context":N,"loaded":false,"load_seconds":60}`. The OS keeps it on disk until asked, and stops it after
  about ten idle minutes unless it is the companion's mind.
- A chat with `"local"` starts it; until it is ready the OS answers `503 {"error":"loading","seconds_left"}`.
  Not enough memory: `503 {"error":"no_room"}`.
- Prism lists every model offered, and prefers `"os"` when it can use tools, else `"local"` (in the
  default model and the message box). While loading it waits up to five minutes, showing "Starting the
  model on this computer…" as the step's status; `no_room` is said plainly.
- `models {}` on `/events` whenever what `/v1/models` reports changes (the built-in model started, and with
  how much context); Prism lists the models again. A step that does not fit the model's context, tool
  descriptions included, stops at once with a plain message instead of being sent.

### The look (added 2026-10-31)
- `GET /look` (AI consent; `404 {"error":"no_design_yet"}` before the first desktop) gives the design's
  colours, glass (surface_opacity, blur), radius, shadows, material, glow, motion, fonts (names and
  file paths), a wallpaper description, and comfort (text_scale, high_contrast, reduce_motion).
  `look {"version"}` on `/events` whenever the desktop is restyled or redesigned; `hello` carries `look`.
- Prism turns it into a theme (`shared/osLook.ts`): colours as given, code and terminal colours
  worked out from them, text nudged until it reads, panels see-through only for glass and frost,
  motion off when the design or the person says so, text scale as zoom. Fonts load from
  `/run/host/fonts/` inside the Flatpak (unchecked on the OS). The wallpaper is not used: Valerie
  chose colours only.
- On the OS, following the look, Prism opens framed windows so the design draws the frame (the shell
  offers xdg-decoration, server side by default; Prism runs as a native Wayland app there), and its
  own bar drops its window buttons. Choosing a theme in Prism's Appearance turns following off.

## Prism's side, as built

- `main/companion.ts`: the link. Finds the socket (`PRISM_COMPANION_SOCKET` overrides it, for tests),
  lists the model, keeps identity and face (`userData/companion/`), follows `/events` and reconnects,
  links memories (`companion/memory-links.json`: OS id to personal memory file), and lends the voice.
- `core/providers/unixFetch.ts`: `http+unix://` addresses for the OpenAI adapter.
- `core/companion/persona.ts`: the "Who you are" part of the instructions, below the working rules.
- Settings → This computer (`CompanionSection.tsx`), shown only on the OS: a switch per thing followed.
- Calls (`lib/call.ts`, `lib/speech.ts`, `lib/face.ts`) speak, listen and move the face through the OS.
- `scripts/companion-test/`: a stand-in OS (`standin.mjs`) and the checks run against it
  (`node scripts/companion-test/run.mjs`). Not yet tried against the real OS.
- Open: the OS's `[[act:]]`/`[[mood:]]` names against Prism's five gestures (wave, nod, shake, smile,
  laugh), and not echoing an app's own `/avatar` back to it. Gaze events arrive but the call face has
  no use for them yet.

## Prism's side, as planned

1. **The link** (`src/main/companion.ts`). On Linux only, look for the socket; HTTP over it with
   Node's `socketPath`; hold `/events` open and reconnect after a drop. No socket, nothing runs.
2. **The AI.** A built-in provider "This computer's AI" (the OpenAI provider over the socket),
   offered first and chosen when no model has been picked. Consent refused hides it; `no_mind` and a
   timed-out prompt say so plainly in the conversation.
3. **Identity as defaults.** Name, pronouns and persona become the assistant's "who you are",
   placed under Prism's working rules, which take precedence. The voice id sets the speaking
   voice and the VRM sets the call face. Settings shows each as "from the OS" with a way to change
   it; a change made in Prism stops that one item following the OS.
4. **Memory both ways.** OS entries join Prism's memory, keyed by their id; what Prism learns is
   posted back; forgetting in Prism deletes on the OS, and a deletion from the OS removes it here.
5. **The face both ways.** The call face follows mood, act, speaking and gaze; Prism's own gestures
   are posted to `/avatar`.
6. **Voice.** In a call on the OS, speak through `/voice/speak` and listen by claiming the mic and
   reading `/voice/listen`; release when the call ends.
7. **Testing.** A stand-in companion server (a named pipe on Windows, a socket on Linux) to build
   against before the OS side exists; then end to end with the Flatpak in the OS VM.
