// Runs the stand-in OS on its own, for a test window to use (PRISM_COMPANION_SOCKET=<pipe>):
//   node scripts/companion-test/serve.mjs <pipe or socket path> [holdMs] [restyleAfterMs]
// With restyleAfterMs, the desktop is redesigned once (to a light, solid look) after that long.
import { startStandin } from './standin.mjs'

const [, , path, hold, restyle] = process.argv
const os = await startStandin(path, { holdMs: Number(hold) || 0 })
console.log(`stand-in OS listening on ${path}`)
if (Number(restyle) > 0)
  setTimeout(() => {
    os.state.look = {
      ...os.state.look,
      version: os.state.look.version + 1,
      dark: false,
      colors: { bg: '#c9cde6', bg2: '#dde0f0', surface: '#eeeeee', surface_text: '#111111', text: '#111111', muted: '#555566', accent: '#3355cc', accent2: '#cc3366' },
      material: 'solid',
      radius: 2,
      glow: 0
    }
    os.emit('look', { version: os.state.look.version })
    console.log('restyled')
  }, Number(restyle))
