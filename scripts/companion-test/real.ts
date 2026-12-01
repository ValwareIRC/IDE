// Prism's side of the companion agreement against the real OS, from inside Prism's Flatpak:
//   ELECTRON_RUN_AS_NODE=1 /app/prism/prism real.cjs
// (built by: node scripts/companion-test/run.mjs --real, which leaves scripts/companion-test/.out/real.cjs).
// It uses the socket the OS gives Prism, asks the OS's AI one short question, adds one memory and
// forgets it again, sends one gesture, says one short line and borrows the microphone for a moment.
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Companion, COMPANION_ENDPOINT, companionSocket } from '../../src/main/companion'
import { openaiAdapter } from '../../src/core/providers/openai'
import { companionPersona } from '../../src/core/companion/persona'
import { MemoryStore } from '../../src/core/memory/memory'

let failed = 0
const check = (what: string, ok: unknown, detail?: unknown): void => {
  if (ok) console.log(`  ok   ${what}`)
  else {
    failed++
    console.log(`  FAIL ${what}`, detail ?? '')
  }
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (ok: () => boolean, ms: number): Promise<void> => {
  for (let t = 0; t < ms && !ok(); t += 200) await wait(200)
}

const endpoints = new Map<string, Record<string, unknown>>()
const models = new Map<string, Record<string, unknown>>()
const repo = {
  upsertEndpoint: (e: Record<string, unknown>) => endpoints.set(e.id as string, e),
  deleteEndpoint: (id: string) => endpoints.delete(id),
  replaceModels: (id: string, ids: string[]) => ids.forEach((m) => models.set(`${id}::${m}`, { endpointId: id, modelId: m })),
  setModelMeta: (key: string, meta: Record<string, unknown>) => models.set(key, { ...models.get(key), ...meta }),
  getModel: (ref: { endpointId: string; modelId: string }) => models.get(`${ref.endpointId}::${ref.modelId}`) ?? null
}
const settings = { get: () => ({ companion: { model: true, persona: true, voice: true, face: true, memory: true } }), onChange: () => () => {} }

async function main(): Promise<void> {
  const sock = companionSocket()
  console.log(`socket: ${sock ?? '(none)'}`)
  check('the OS gives Prism a socket', !!sock)
  if (!sock) process.exit(1)
  const userData = mkdtempSync(join(tmpdir(), 'prism-companion-real-'))
  const c = new Companion(userData, settings as never, repo as never)
  const faces: Array<{ type: string }> = []
  c.onFace((e) => faces.push(e))
  c.start()
  // the first request may wait on the OS's question to the user (up to two minutes)
  await until(() => c.state().ai !== 'unknown', 150_000)

  console.log('the AI')
  check('allowed', c.state().ai === 'ok', c.state())
  const m = models.get(`${COMPANION_ENDPOINT}::os`) as { supportsTools?: boolean; label?: string } | undefined
  console.log(`  (the mind: ${m?.label ?? '?'}, tools: ${m?.supportsTools})`)
  if (c.state().ai === 'ok') {
    const ep = endpoints.get(COMPANION_ENDPOINT) as never
    const gen = openaiAdapter.chat(ep, null, { model: 'os', messages: [{ role: 'user', content: 'Reply with the single word: ready' }], maxTokens: 20 })
    let text = ''
    let r = await gen.next()
    while (!r.done) {
      if (r.value.type === 'text') text += r.value.text
      r = await gen.next()
    }
    check('a reply streams back', text.trim().length > 0, text)
  }

  console.log('name, personality, face')
  await until(() => !!companionPersona(), 10_000)
  check('identity read', !!companionPersona()?.name, companionPersona())
  if (companionPersona()?.vrm) check('face kept', existsSync(join(userData, 'companion', 'figure.vrm')))
  else console.log('  (no VRM on the OS yet)')

  console.log('memory')
  await until(() => c.state().memory !== 'unknown', 150_000)
  check('memory allowed', c.state().memory === 'ok', c.state())
  if (c.state().memory === 'ok') {
    const store = new MemoryStore({} as never, join(userData, 'memory'))
    await store.save({ name: 'Prism test entry', description: 'A test entry from Prism, safe to forget', body: 'A test entry from Prism, safe to forget.', scope: 'personal' })
    await wait(1500)
    const links = (c as unknown as { links: { byId: Record<string, string> } }).links.byId
    const id = Object.entries(links).find(([, slug]) => slug === 'prism-test-entry')?.[0]
    check('added on the OS', !!id, links)
    await store.remove('Prism test entry')
    await wait(1500)
    check('and forgotten again', !Object.values(links).includes('prism-test-entry'))
  }

  console.log('face and voice')
  c.mirror({ act: 'nod' })
  check('a gesture sent (the desktop companion should nod)', true)
  const said = await c.speak('Testing.').catch((e: Error) => ({ done: false, why: e.message }))
  check('a line is said', said.done, said)
  check('the mouth had something to follow', faces.some((f) => f.type === 'speaking'))
  const lent = await c.claimMic(() => {})
  check('the microphone is lent', lent)
  await wait(500)
  await c.releaseMic()
  check('and given back', true)

  c.dispose()
  console.log(failed ? `\n${failed} failed` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
