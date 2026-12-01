// Bundles test.ts (Electron stood in for) and runs it.
import { build } from '../../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const out = join(here, '.out', 'test.cjs')
await build({
  entryPoints: [join(here, 'test.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: out,
  logLevel: 'warning',
  external: ['node-pty', '@vscode/ripgrep', 'electron-updater'],
  alias: { '@core': join(root, 'src', 'core'), '@shared': join(root, 'src', 'shared'), electron: join(here, '..', 'companion-test', 'electron-stub.cjs') }
})
const r = spawnSync(process.execPath, [out], { stdio: 'inherit' })
process.exit(r.status ?? 1)
