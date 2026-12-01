// Bundles test.ts (Electron stood in for, since none of this needs a window) and runs it.
// With --real, bundles real.ts instead and only builds it, for running inside Prism's Flatpak on the OS.
import { build } from '../../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const real = process.argv.includes('--real')
const out = join(here, '.out', real ? 'real.cjs' : 'test.cjs')
await build({
  entryPoints: [join(here, real ? 'real.ts' : 'test.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'warning',
  alias: { '@core': join(root, 'src', 'core'), '@shared': join(root, 'src', 'shared'), electron: join(here, 'electron-stub.cjs') }
})
if (real) {
  console.log(`built ${out}`)
  process.exit(0)
}
const r = spawnSync(process.execPath, [out], { stdio: 'inherit' })
process.exit(r.status ?? 1)
