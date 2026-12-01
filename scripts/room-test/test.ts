// The room's rules (main/rooms.ts, main/background-host.ts) with stand-in conversations: the request
// to talk waits on the side being reached, only the one addressed is woken, the others catch up later,
// a question to the user goes back only to the one who asked, the guard pauses a long run between
// agents, and hanging up ends the room. Run with: node scripts/room-test/run.mjs
import { Background, answerLink, linkRequests } from '../../src/main/background-host'
import { answerInRoom, listRooms, resume, roomOf, roomQuestion, roomState, setRoomDeps, userSaid } from '../../src/main/rooms'

let failed = 0
const check = (what: string, ok: unknown, detail?: unknown): void => {
  if (ok) console.log(`  ok   ${what}`)
  else {
    failed++
    console.log(`  FAIL ${what}`, detail ?? '')
  }
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const sessions: Record<string, { id: string; title: string; workspace: string; model: null; updatedAt: number }> = {
  A: { id: 'A', title: 'Prism work', workspace: 'C:/p/prism', model: null, updatedAt: 0 },
  B: { id: 'B', title: 'OS work', workspace: 'C:/p/os', model: null, updatedAt: 0 },
  C: { id: 'C', title: 'Third', workspace: 'C:/p/os', model: null, updatedAt: 0 }
}
const repo = {
  getSession: (id: string) => sessions[id] ?? null,
  listSessions: () => Object.values(sessions),
  listItems: () => [],
  appendItem: () => {},
  getSessionExtras: () => ({}),
  setSessionExtras: () => {},
  sessionsWithWakeups: () => []
}
/** What each conversation was woken with. */
const woken: Record<string, string[]> = { A: [], B: [], C: [] }
let limit = 3
const bg = new Background({
  repo: repo as never,
  settings: () => ({ agent: { wakeLimit: 50, roomLimit: limit } }) as never,
  userData: '.',
  projectRoot: () => null,
  running: () => false,
  status: () => 'idle',
  emit: () => {},
  wake: async () => {},
  desktop: () => {}
})
// every conversation runs in the same place here; notices land straight in "woken"
;(bg as unknown as { notify: (t: { rootSessionId: string }, text: string) => void }).notify = (t, text) => {
  woken[t.rootSessionId]!.push(text)
}
const answered: string[] = []
setRoomDeps({
  title: (id) => sessions[id]?.title ?? id,
  project: () => '',
  notify: (id, text) => woken[id]!.push(text),
  userSpoke: () => {},
  answer: (id, q, a) => answered.push(`${id}:${q}:${a}`),
  limit: () => limit,
  changed: () => {}
})

async function main(): Promise<void> {
  console.log('letting in, on the side being reached')
  const sending = bg.sessions.message('A', 'B', 'Hello from A', true)
  await wait(20)
  const asks = linkRequests(repo as never)
  check('the request waits, addressed to the one being reached', asks.length === 1 && asks[0]!.to === 'B' && asks[0]!.fromTitle === 'Prism work', asks)
  check('nothing delivered before the user answers', woken.B!.length === 0)
  answerLink(asks[0]!.id, true)
  await sending
  check('let in: delivered', woken.B!.some((t) => t.includes('Hello from A')))
  const room = roomOf('A')
  check('they share a room', !!room && roomOf('B') === room && listRooms().length === 1)

  console.log('only the one addressed is woken')
  woken.A = []
  woken.B = []
  userSaid(room!.id, 'A, what do you think?', 'A')
  check('A is woken', woken.A.some((t) => t.includes('what do you think')))
  check('B is not', woken.B.length === 0)
  bg.turnEnded('A', 'I think yes.', false)
  const entries = roomState(room!.id)!.entries
  check("A's answer to the user is in the room", entries.some((e) => e.from === 'A' && e.to === 'user' && e.text === 'I think yes.'))

  console.log('catching up')
  woken.B = []
  await bg.sessions.message('A', 'B', 'Next thing', false)
  const toB = woken.B.join('\n')
  check('B gets the message', toB.includes('Next thing'))
  check('and what the room said meanwhile, for others', toB.includes('what do you think') && toB.includes('I think yes.'), toB)
  woken.B = []
  await bg.sessions.message('A', 'B', 'And another', false)
  check('but only once', !woken.B.join('\n').includes('what do you think'))

  console.log('a question for the user')
  woken.A = []
  woken.B = []
  roomQuestion('B', { questionId: 'q1', question: 'Blue or green?', options: [{ label: 'Blue', description: '' }], multi: false })
  const q = roomState(room!.id)!.entries.find((e) => e.kind === 'question')
  check('it is in the room', q?.text === 'Blue or green?')
  answerInRoom(room!.id, q!.id, 'Blue')
  check('the answer goes to the one who asked', answered.includes('B:q1:Blue'))
  check('nobody else is woken', woken.A.length === 0)

  console.log('the guard')
  // two messages from A since the user last wrote, so one more reaches the limit of 3
  limit = 3
  await bg.sessions.message('B', 'A', 'third in a row', false)
  check('the room pauses at the limit', roomState(room!.id)!.paused)
  let refused = ''
  try {
    await bg.sessions.message('A', 'B', 'one too many', false)
  } catch (e) {
    refused = (e as Error).message
  }
  check('and refuses more until the user says', /paused/.test(refused), refused)
  resume(room!.id)
  await bg.sessions.message('A', 'B', 'carrying on', false)
  check('carry on lets them talk again', !roomState(room!.id)!.paused && roomState(room!.id)!.entries.some((e) => e.text === 'carrying on'))

  console.log('an agent writes to the user')
  bg.sessions.toUser('A', 'Valerie, one question for you in here.')
  check('it shows in the room, to the user', roomState(room!.id)!.entries.some((e) => e.from === 'A' && e.to === 'user' && e.text.includes('one question')))

  console.log('a third joins, and hanging up')
  const third = bg.sessions.message('C', 'A', 'May I join?', false)
  await wait(20)
  answerLink(linkRequests(repo as never)[0]!.id, true)
  await third
  check('one room of three', roomOf('C') === roomOf('A') && roomState(room!.id)!.members.length === 3)
  bg.sessions.disconnect('A', 'B', 'user')
  check('A stays while still connected to C', roomOf('A') === roomOf('C'))
  bg.sessions.disconnect('C', 'A', 'user')
  check('the last hang-up ends the room', listRooms().length === 0)

  console.log('not let in')
  const no = bg.sessions.message('A', 'B', 'again?', false)
  await wait(20)
  answerLink(linkRequests(repo as never)[0]!.id, false)
  let why = ''
  try {
    await no
  } catch (e) {
    why = (e as Error).message
  }
  check('says it was not let in', /did not let you in/.test(why), why)

  console.log(failed ? `\n${failed} failed` : '\nall passed')
  process.exit(failed ? 1 : 0)
}

void main().catch((e) => {
  console.error(e)
  process.exit(1)
})
