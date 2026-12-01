import { create } from 'zustand'
import type { AppInfo, Endpoint, ModelInfo, ModelRef, Settings } from '@shared/types'
import { prism } from '@/lib/ipc'
import { activeTheme, applyTheme } from '@/theme/apply'
import { sandboxFontPath, themeFromLook, type OsLook } from '@shared/osLook'
import { bootMark, bootStep } from '@/lib/bootMark'

interface AppState {
  info: AppInfo | null
  settings: Settings | null
  workspace: string | null
  endpoints: Endpoint[]
  models: ModelInfo[]
  booted: boolean
  /** Why start-up could not finish, shown on the start screen instead of waiting for ever. */
  bootProblem: string | null
  boot(): Promise<void>
  refreshModels(): Promise<void>
  updateSettings(patch: Parameters<typeof prism.settings.update>[0]): Promise<void>
  openWorkspace(): Promise<void>
  setWorkspace(path: string): Promise<void>
}

export const useApp = create<AppState>((set, get) => ({
  info: null,
  settings: null,
  workspace: null,
  endpoints: [],
  models: [],
  booted: false,
  bootProblem: null,

  async boot() {
    bootMark('starting')
    // the phone asks over its own connection, which has its own limits (remote/connection.ts)
    const limit = window.__prismMobile ? 10 * 60_000 : 30_000
    let info: AppInfo, settings: Settings, workspace: string | null
    try {
      ;[info, settings, workspace] = await Promise.all([
        bootStep('what Prism this is', prism.app.info(), limit),
        bootStep('the settings', prism.settings.get(), limit),
        bootStep('the open project', prism.workspace.current(), limit)
      ])
    } catch (e) {
      set({ bootProblem: e instanceof Error ? e.message : String(e) })
      return
    }
    set({ info, settings, workspace })
    osLook = (await prism.companion?.look().catch(() => null)) ?? null
    applyAppearance(settings)
    // the companion redesigned the desktop: Prism changes with it
    prism.companion?.onLook((l) => {
      osLook = l
      const cur = get().settings
      if (cur) applyAppearance(cur)
    })
    try {
      // the model list can wait on the network: without it Prism still starts, and fills it in later
      await bootStep('the list of models', get().refreshModels(), window.__prismMobile ? limit : 15_000, () => undefined)
    } catch (e) {
      console.error('[prism] model list failed', e)
    }
    prism.settings.onChanged((s) => {
      set({ settings: s })
      applyAppearance(s)
    })
    // Claude Code was asked what it offers: its models may have changed
    prism.claude.onChanged(() => void get().refreshModels().catch(() => {}))
    // on Valerie's OS its AI joins the list only once the user allows it there, after start-up
    prism.companion?.onChanged(() => void get().refreshModels().catch(() => {}))
    prism.workspace.onChanged((w) => set({ workspace: w }))
    set({ booted: true })
    bootMark('ready')
  },

  async refreshModels() {
    const [endpoints, models] = await Promise.all([prism.endpoints.list(), prism.models.list()])
    set({ endpoints, models })
  },

  async updateSettings(patch) {
    const s = await prism.settings.update(patch)
    set({ settings: s })
    applyAppearance(s)
  },

  async openWorkspace() {
    await flushEdits()
    const p = await prism.workspace.open()
    if (p) set({ workspace: p })
  },

  async setWorkspace(path) {
    await flushEdits()
    const p = await prism.workspace.set(path)
    set({ workspace: p })
  }
}))

/**
 * Writes out anything unsaved while this project is still the open one. It has to
 * happen before the switch: afterwards a path like `src/main.ts` means a file in
 * the *other* project, so saving then would put your work in the wrong place.
 * Imported here rather than at the top because the editor store reads this one.
 */
async function flushEdits(): Promise<void> {
  const { useEditor, isDirty } = await import('./editor')
  const unsaved = Object.values(useEditor.getState().docs).filter(isDirty).length
  if (!unsaved) return
  await useEditor.getState().saveAll()
  const { useUi } = await import('./ui')
  useUi.getState().toast('info', `Saved ${unsaved} file${unsaved === 1 ? '' : 's'} before switching project`)
}

/** How Valerie's OS looks, while Prism follows it (shared/osLook.ts); null anywhere else. */
let osLook: OsLook | null = null
const fontsLoaded = new Set<string>()

/** The OS's fonts, read from where Prism's sandbox sees them; a font that will not load falls back to Prism's own. */
function loadOsFonts(l: OsLook): void {
  for (const [family, files] of [[l.fonts?.body, l.fonts?.body_files], [l.fonts?.heading, l.fonts?.heading_files]] as const) {
    for (const file of files ?? []) {
      if (!family || fontsLoaded.has(file)) continue
      fontsLoaded.add(file)
      // each face is told what it is from its file name, so an italic one never stands in for plain text
      const name = file.split('/').pop() ?? file
      const weight = /black|heavy/i.test(name) ? '900' : /extrabold|ultrabold/i.test(name) ? '800' : /semibold|demibold/i.test(name) ? '600' : /bold/i.test(name) ? '700' : /medium/i.test(name) ? '500' : /light|thin/i.test(name) ? '300' : '400'
      const style = /italic|oblique/i.test(name) ? 'italic' : 'normal'
      const face = new FontFace(family, `url("file://${sandboxFontPath(file)}")`, { weight, style })
      void face.load().then((f) => document.fonts.add(f)).catch(() => {})
    }
  }
}

function applyAppearance(s: Settings): void {
  const root = document.documentElement
  const look = osLook && s.companion?.look !== false ? osLook : null
  if (look) loadOsFonts(look)
  applyTheme(look ? themeFromLook(look) : activeTheme(s), { glow: s.appearance.glow })
  root.dataset['accent'] = s.appearance.accent
  // the design says how much things move, and the person may have asked for stillness
  root.dataset['motion'] = s.appearance.motion && !(look && (look.comfort?.reduce_motion || look.motion < 0.15)) ? 'on' : 'off'
  root.style.zoom = look && look.comfort?.text_scale && look.comfort.text_scale !== 1 ? String(look.comfort.text_scale) : ''
  root.dataset['glow'] = s.appearance.glow ? 'on' : 'off'
  root.dataset['density'] = s.appearance.density
}

export function modelKey(ref: ModelRef | null | undefined): string {
  return ref ? `${ref.endpointId}::${ref.modelId}` : ''
}

export function refFromKey(key: string): ModelRef | null {
  const i = key.indexOf('::')
  if (i < 0) return null
  return { endpointId: key.slice(0, i), modelId: key.slice(i + 2) }
}

/** Sessions on this endpoint are run by Claude Code instead of Prism's own agent. */
export const CLAUDE_ENDPOINT = 'claude-agent'

export function isClaude(ref: { endpointId: string } | null | undefined): boolean {
  return ref?.endpointId === CLAUDE_ENDPOINT
}

/**
 * Whether a model's visible thinking is a summary. Claude never sends its raw reasoning,
 * only a summary written for display, so the screen calls it that; other providers send
 * their own reasoning text.
 */
export function thoughtIsSummary(ref: { endpointId: string; modelId?: string } | null | undefined): boolean {
  return isClaude(ref) || /claude/i.test(ref?.modelId ?? '')
}

/** A model's name in a list that already says which provider it belongs to. */
export function modelName(m: ModelInfo): string {
  return m.label ?? m.modelId
}

export function modelLabel(models: ModelInfo[], ref: ModelRef | null | undefined): string {
  if (!ref) return 'no model'
  const m = models.find((x) => x.endpointId === ref.endpointId && x.modelId === ref.modelId)
  if (isClaude(ref)) return `Claude · ${m?.label ?? ref.modelId}`
  return m ? m.modelId : ref.modelId
}
