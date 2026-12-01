// Prism's side of the companion agreement against the stand-in OS (standin.mjs): finding it, the AI
// (models, a streamed reply with a tool call), identity and face, memory both ways, the face mirrored,
// and a call's voice. Run with: node scripts/companion-test/run.mjs
import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Companion, COMPANION_ENDPOINT } from '../../src/main/companion'
import { openaiAdapter } from '../../src/core/providers/openai'
import { companionPersona, personaSection } from '../../src/core/companion/persona'
import { MemoryStore } from '../../src/core/memory/memory'
import { faceInfo } from '../../src/main/face'
// @ts-expect-error plain JavaScript
import { startStandin } from './standin.mjs'

const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\prism-companion-test-${process.pid}` : join(tmpdir(), `prism-companion-${process.pid}.sock`)
process.env.PRISM_COMPANION_SOCKET = pipe

let failed = 0
const check = (what: string, ok: unknown, detail?: unknown): void => {
  if (ok) console.log(`  ok   ${what}`)
  else {
    failed++
    console.log(`  FAIL ${what}`, detail ?? '')
  }
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const endpoints = new Map<string, Record<string, unknown>>()
const models = new Map<string, Record<string, unknown>>()
const repo = {
  upsertEndpoint: (e: Record<string, unknown>) => endpoints.set(e.id as string, e),
  deleteEndpoint: (id: string) => {
    endpoints.delete(id)
    for (const k of [...models.keys()]) if (k.startsWith(`${id}::`)) models.delete(k)
  },
  replaceModels: (id: string, ids: string[]) => {
    for (const m of ids) models.set(`${id}::${m}`, { endpointId: id, modelId: m })
  },
  setModelMeta: (key: string, meta: Record<string, unknown>) => models.set(key, { ...models.get(key), ...meta }),
  getModel: (ref: { endpointId: string; modelId: string }) => models.get(`${ref.endpointId}::${ref.modelId}`) ?? null
}
let follow = { model: true, persona: true, voice: true, face: true, memory: true }
const changed = new Set<() => void>()
const settings = {
  get: () => ({ companion: follow }),
  onChange: (cb: () => void) => {
    changed.add(cb)
    return () => changed.delete(cb)
  }
}

async function main(): Promise<void> {
  const os = await startStandin(pipe)
  const userData = mkdtempSync(join(tmpdir(), 'prism-companion-'))
  const c = new Companion(userData, settings as never, repo as never)
  const faces: unknown[] = []
  c.onFace((e) => faces.push(e))
  c.start()
  await wait(600)

  console.log('finding it, and the AI')
  check('present', c.state().present)
  check('AI allowed', c.state().ai === 'ok', c.state())
  check("endpoint listed as This computer's AI", endpoints.get(COMPANION_ENDPOINT)?.name === "This computer's AI")
  check('model takes tools and has its label', (models.get(`${COMPANION_ENDPOINT}::os`) as { supportsTools?: boolean; label?: string })?.supportsTools === true && (models.get(`${COMPANION_ENDPOINT}::os`) as { label?: string }).label === 'Stand-in mind (yours)')
  check('it is the default model', c.preferredModel()?.modelId === 'os')

  const ep = endpoints.get(COMPANION_ENDPOINT) as never
  const listed = await openaiAdapter.listModels(ep, null)
  check('the adapter lists models over the socket', listed.includes('os'), listed)
  const gen = openaiAdapter.chat(ep, null, { model: 'os', messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'read_file', description: 'x', parameters: { type: 'object', properties: {} } }] })
  let text = ''
  let r = await gen.next()
  while (!r.done) {
    if (r.value.type === 'text') text += r.value.text
    r = await gen.next()
  }
  check('a streamed reply comes back whole', text === 'Hello from the OS.', text)
  check('with its tool call', r.value.toolCalls[0]?.name === 'read_file', r.value.toolCalls)
  check('tools reached the OS untouched', (os.state.lastChat?.tools?.[0]?.function?.name as string) === 'read_file')

  console.log('name, personality, face')
  check('persona followed', companionPersona()?.name === 'Mita')
  check('persona section says the working rules win', /wins wherever the two meet/.test(personaSection()))
  check('face kept', existsSync(join(userData, 'companion', 'figure.vrm')))
  check('face used for calls', faceInfo('')?.os === true, faceInfo(''))
  check('own face still wins', faceInfo(join(userData, 'companion', 'figure.vrm'))?.own === true)
  follow = { ...follow, persona: false, face: false }
  for (const cb of changed) cb()
  check('persona off keeps Prism its own', companionPersona() === null && personaSection() === '')
  check('face off keeps Prism its own', !faceInfo('')?.os)
  follow = { ...follow, persona: true, face: true }
  for (const cb of changed) cb()

  console.log('memory both ways')
  const memDir = join(userData, 'memory')
  const files = (): string[] => (existsSync(memDir) ? readdirSync(memDir) : [])
  check("the OS's memory arrived", files().some((f) => f.includes('m-1')), files())
  const store = new MemoryStore({} as never, memDir)
  await store.save({ name: 'Likes dark themes', description: 'She likes dark themes', body: 'She likes dark themes in every app.', scope: 'personal' })
  await wait(300)
  const posted = os.state.memory.entries.find((e: { source?: string; text?: string }) => e.source === 'app')
  check("Prism's memory reached the OS", posted?.text?.includes('dark themes'), os.state.memory.entries)
  check('and did not come back as a copy', files().filter((f) => f.includes('dark')).length === 1, files())
  await store.remove('Likes dark themes')
  await wait(300)
  check('forgetting in Prism forgets on the OS', !os.state.memory.entries.some((e: { id: string }) => e.id === posted?.id))
  // the OS forgets its own one
  os.state.memory.entries = os.state.memory.entries.filter((e: { id: string }) => e.id !== 'm_1')
  os.state.memory.version++
  os.state.memory.gone.push({ id: 'm_1', v: os.state.memory.version })
  os.emit('memory', { version: os.state.memory.version })
  await wait(400)
  check('forgetting on the OS forgets in Prism', !files().some((f) => f.includes('m-1')), files())

  console.log('the face, both ways')
  os.emit('act', { name: 'wave' })
  os.emit('gaze', { x: 0.1, y: -0.2 })
  await wait(200)
  check('the OS face moving reaches Prism', faces.some((f) => (f as { type: string; name?: string }).type === 'act' && (f as { name: string }).name === 'wave'), faces)
  c.mirror({ act: 'nod' })
  await wait(200)
  check("Prism's face moving reaches the OS", os.state.avatar.some((a: { act?: string }) => a.act === 'nod'), os.state.avatar)

  console.log('voice')
  check('calls use the OS voice', c.usesVoice())
  const said = await c.speak('Hello there.')
  check('a line is said and waited for', said.done && os.state.spoken.includes('Hello there.'))
  check('the mouth moves to it', faces.some((f) => (f as { type: string }).type === 'speaking'))
  const heard: Array<{ text: string; final: boolean }> = []
  check('the microphone is lent', await c.claimMic((t) => heard.push(t)))
  await wait(200)
  os.hear('make it', false)
  os.hear('make it blue', true)
  await wait(200)
  check('what was said arrives', heard.some((h) => h.final && h.text === 'make it blue'), heard)
  await c.releaseMic()
  check('and the microphone goes back', os.state.micToken === null)

  console.log('the companion cannot use tools, the computer has its own model')
  c.dispose()
  await os.close()
  const os3 = await startStandin(pipe, { tools: false, local: true })
  const c3 = new Companion(mkdtempSync(join(tmpdir(), 'prism-companion-')), settings as never, repo as never)
  c3.start()
  await wait(2500)
  check('both are listed', models.has(`${COMPANION_ENDPOINT}::os`) && models.has(`${COMPANION_ENDPOINT}::local`), [...models.keys()])
  check('the built-in model is the default', c3.preferredModel()?.modelId === 'local', c3.preferredModel())
  const ep3 = endpoints.get(COMPANION_ENDPOINT) as never
  const gen3 = openaiAdapter.chat(ep3, null, { model: 'local', messages: [{ role: 'user', content: 'hi' }] })
  const statuses: string[] = []
  let answer3 = ''
  let r3 = await gen3.next()
  while (!r3.done) {
    if (r3.value.type === 'status' && r3.value.text) statuses.push(r3.value.text)
    if (r3.value.type === 'text') answer3 += r3.value.text
    r3 = await gen3.next()
  }
  check('it waits while the model starts, and says so', statuses.length >= 1 && /Starting the model/.test(statuses[0] ?? ''), statuses)
  check('then answers', answer3 === 'Hello from the OS.', answer3)
  c3.dispose()
  await os3.close()
  for (const k of [...models.keys()]) models.delete(k)

  console.log('refused')
  const os2 = await startStandin(pipe, { answer: 'deny' })
  const c2 = new Companion(mkdtempSync(join(tmpdir(), 'prism-companion-')), settings as never, repo as never)
  c2.start()
  // the pipe was just reopened; on Windows the first request can fail, and the link tries again
  await wait(2500)
  check('refused: the AI says so', c2.state().ai === 'denied', c2.state())
  check('refused: the model leaves the pickers', !endpoints.has(COMPANION_ENDPOINT))
  check('refused: not the default', c2.preferredModel() === null)
  await c2.askAgain()
  await wait(300)
  check('asking again, then allowed: back', c2.state().ai === 'ok' && endpoints.has(COMPANION_ENDPOINT), c2.state())
  c2.dispose()
  await os2.close()

  void readFileSync
  console.log(failed ? `\n${failed} failed` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
