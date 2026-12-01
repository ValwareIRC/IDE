// How Valerie's OS looks right now (its GET /look, docs/ai/os-companion.md), and the Prism theme made from it,
// so Prism on the OS wears the companion's design and changes when it does. Colours, glass, shape, light and
// fonts are taken as they are; code and terminal colours are worked out from the palette; and any text too
// faint to read against its background is nudged until it reads. The wallpaper is not taken, by Valerie's choice.
import type { Theme } from './theme'
import { mix, readable } from './color'
import { buildColors, DEFAULT_LOOK } from './themePresets'

export interface OsLook {
  version: number
  dark: boolean
  colors: { bg: string; bg2: string; surface: string; surface_text: string; text: string; muted: string; accent: string; accent2: string }
  /** 0.3 to 1. */
  surface_opacity: number
  /** 0 to 24. */
  blur: number
  radius: number
  shadows: boolean
  material: 'glass' | 'frost' | 'solid' | 'neon'
  /** 0 to 1. */
  glow: number
  /** 0 to 1: how much things move. */
  motion: number
  fonts: { heading: string; heading_files: string[]; body: string; body_files: string[]; heading_px: number; body_px: number }
  wallpaper?: { kind: string; colors: string[]; intensity: number; animated: boolean }
  comfort: { text_scale: number; high_contrast: boolean; reduce_motion: boolean }
}

export const OS_THEME_ID = 'os-look'

const HEX = /^#[0-9a-f]{6}$/i
const clamp = (n: number, a: number, b: number): number => Math.max(a, Math.min(b, Number.isFinite(n) ? n : a))

export function themeFromLook(l: OsLook): Theme {
  const kind = l.dark ? 'dark' : 'light'
  const c = l.colors
  const pick = (v: string, fallback: string): string => (HEX.test(v) ? v : fallback)
  const bg = pick(c.bg, l.dark ? '#0b0d13' : '#eef0f4')
  const bg2 = pick(c.bg2, mix(bg, l.dark ? '#ffffff' : '#000000', 0.04))
  const surface = pick(c.surface, mix(bg2, l.dark ? '#ffffff' : '#000000', 0.04))
  const accent = pick(c.accent, '#8ad8ff')
  const accent2 = pick(c.accent2, accent)
  const text = pick(c.text, l.dark ? '#f2f4ff' : '#1f2328')
  const muted = pick(c.muted, mix(text, bg, 0.4))
  const strict = l.comfort?.high_contrast === true
  // code and the terminal get colours worked out from the palette, as Prism's own themes do
  const base = buildColors({ kind, bg, accent, accent2, text })
  const bg3 = mix(surface, text, 0.06)
  const bg4 = mix(surface, text, 0.12)
  // what code and text sit on most of the time
  const ground = bg2
  const legible = (col: string, min: number): string => readable(col, ground, strict ? Math.max(min, 7) : min)
  const colors = {
    ...base,
    bg0: bg,
    bg1: bg2,
    bg2: surface,
    bg3,
    bg4,
    text: legible(text, 7),
    text2: legible(muted, 4.5),
    text3: legible(mix(muted, bg, 0.3), 3),
    text4: strict ? legible(mix(muted, bg, 0.45), 3) : mix(muted, bg, 0.5),
    accent: legible(accent, 3),
    accent2: legible(accent2, 3),
    synComment: legible(base.synComment, 3),
    synKeyword: legible(base.synKeyword, 4.5),
    synString: legible(base.synString, 4.5),
    synNumber: legible(base.synNumber, 4.5),
    synFunction: legible(base.synFunction, 4.5),
    synType: legible(base.synType, 4.5),
    synVariable: legible(base.synVariable, 4.5),
    synOperator: legible(base.synOperator, 4.5),
    synTag: legible(base.synTag, 4.5)
  }
  // see-through panels for glass and frost; solid and neon designs have solid panels (neon keeps its glow)
  const seeThrough = l.material === 'glass' || l.material === 'frost'
  const glass = strict || !seeThrough ? 0 : clamp(1 - l.surface_opacity, 0, 0.7)
  return {
    id: OS_THEME_ID,
    name: 'This computer',
    colors,
    look: {
      ...DEFAULT_LOOK,
      kind,
      fontUi: l.fonts?.body || DEFAULT_LOOK.fontUi,
      // Prism's corner scale: 1 is about 10 pixels
      radius: clamp(l.radius / 10, 0, 2.4),
      lines: strict ? 2.4 : 1,
      glow: strict ? 0 : clamp(l.glow * (l.material === 'neon' ? 2 : 1.4), 0, 2),
      glass,
      blur: clamp(l.blur, 0, 24),
      ambience: 'plain',
      ambienceStrength: 0,
      labels: 'plain'
    }
  }
}

/** Where a font file the OS names is found from inside Prism's Flatpak, which sees the OS's fonts under /run/host/fonts. */
export function sandboxFontPath(p: string): string {
  return p.startsWith('/usr/share/fonts/') ? `/run/host/fonts/${p.slice('/usr/share/fonts/'.length)}` : p
}
