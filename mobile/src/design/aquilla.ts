// The phone design's own colour names (area 3 "fresh" mock-up, Nov 30; Sam's answers Dec 8), light and dark.
//
// The screens use these names so each element can be checked against the mock-up's CSS (mist, paper, wash, ink…).
// The core values are the same ones colors.ts already maps onto HeroUI's roles; the extras (mark, dock, keybar…)
// exist only in the phone design. Aquilla blue is #0E6EAC light and #92BDE2 dark (no deeper blue, Sam Dec 8).

import { Application, type BoxShadow } from 'nitro-ui-renderer'
import { colors, useScheme, type ColorScheme } from './colors'

function palette(scheme: ColorScheme) {
  const c = colors[scheme]
  const isDark = scheme === 'dark'
  return {
    mist: c.background, // the canvas behind cards and sheets
    paper: c.surface, // cards, the translation, the page
    wash: c.surfaceSecondary, // the source half of a card, input fields
    ink: c.foreground, // translation text and titles
    slate: c.foregroundSecondary, // source text
    quiet: c.muted, // labels and secondary words
    blue: c.accent, // actions, verse numbers, links
    onBlue: c.accentForeground,
    leaf: c.success, // validated
    amber: c.warning, // translated, not validated yet; offline
    onAmber: c.warningForeground, // words on an amber fill: white in light, near-black in dark (white on the dark theme's light amber can't be read)
    violet: c.ai, // AI drafts
    plum: c.audio, // audio and chapter progress
    red: c.danger, // remove, delete
    tint: c.accentSoft,
    line: c.border,
    chip: c.surfaceTertiary,
    track: c.separator,
    leafSoft: c.successSoft,
    violetSoft: c.aiSoft,
    plumSoft: c.audioSoft,
    sheet: c.sheet,
    scrim: c.backdrop,
    // Phone-only roles
    mark: isDark ? '#6B5517' : '#FFE49B', // search match highlight
    // NitroUI has no backdrop blur, so the dock is a solid fill (the mock-up's Low-memory look)
    dock: isDark ? '#1C2432' : '#FFFFFF',
    // The selection bar and toasts are inverted: ink fill, paper words
    inverse: isDark ? '#E8EDF5' : '#16203A',
    onInverse: isDark ? '#0C1118' : '#FFFFFF',
    inverseSoft: isDark ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.12)',
    inverseLink: isDark ? '#0E6EAC' : '#9DB6FF',
    // Text fields (q268): their font and colours are set natively (ui/Input.tsx), so dark mode gets dark fields
    inputFill: c.field,
    inputInk: c.fieldForeground,
    inputPlaceholder: c.fieldPlaceholder,
    keybar: isDark ? '#2B2E35' : '#D3D7DE', // the bar above the keyboard
    key: isDark ? '#5C5F66' : '#FFFFFF',
    leafWash: isDark ? 'rgba(79,199,138,0.14)' : 'rgba(17,128,74,0.12)',
    selection: isDark ? 'rgba(146,189,226,0.22)' : 'rgba(14,110,172,0.22)',
    // The laptop's text progress colours (src/index.css --progress-text-validated / -translated): the dock's bar
    progressValidated: isDark ? '#78C6FF' : '#3689DD',
    progressTranslated: isDark ? '#346D9F' : '#9BC6EC',
    avatarC: '#C2577A',
    avatarA: '#3E7C6B',
    avatarV: '#7656C9',
    avatarB: '#B2742F',
  }
}

export type Palette = ReturnType<typeof palette>

const palettes: Record<ColorScheme, Palette> = { light: palette('light'), dark: palette('dark') }

/** The phone design's colours for the current scheme (follows the phone's light/dark setting, q187). */
export function usePalette(): Palette {
  return palettes[useScheme()]
}

export function paletteFor(scheme: ColorScheme): Palette {
  return palettes[scheme]
}

// The mock-up's --sh-card and --sh-float. Android draws shadows only on API 31+ (and throws below), so older
// phones get flat cards, which is also the mock-up's Low-memory look.
const cardShadow: Record<ColorScheme, BoxShadow[]> = {
  light: [
    { offsetX: 0, offsetY: 1, blurRadius: 2, color: 'rgba(22,32,58,0.05)' },
    { offsetX: 0, offsetY: 10, blurRadius: 28, spreadDistance: -14, color: 'rgba(22,32,58,0.22)' },
  ],
  dark: [{ offsetX: 0, offsetY: 10, blurRadius: 28, spreadDistance: -14, color: 'rgba(0,0,0,0.7)' }],
}
const floatShadow: Record<ColorScheme, BoxShadow[]> = {
  light: [
    { offsetX: 0, offsetY: 2, blurRadius: 6, color: 'rgba(22,32,58,0.08)' },
    { offsetX: 0, offsetY: 18, blurRadius: 40, spreadDistance: -12, color: 'rgba(22,32,58,0.30)' },
  ],
  dark: [{ offsetX: 0, offsetY: 18, blurRadius: 40, spreadDistance: -12, color: 'rgba(0,0,0,0.8)' }],
}

export function useShadows(lowMemory = false): { card?: BoxShadow[]; float?: BoxShadow[] } {
  const scheme = useScheme()
  if (lowMemory || !Application.supportsShadows) return {}
  return { card: cardShadow[scheme], float: floatShadow[scheme] }
}

/** Sizes from the mock-up's CSS, in points (the mock-up is drawn at 390 × 844). */
export const metrics = {
  gutter: 12, // .ct padding
  cardRadius: 24,
  cardGap: 14,
  sheetGroupRadius: 20,
  rowHeight: 54,
  dockHeight: 66,
  dockRadius: 26,
  dockBottom: 14, // above the gesture bar; the mock-up's 30 includes the iPhone home indicator
  headerHeight: 56,
  buttonHeight: 54,
  buttonRadius: 18,
  touch: 44,
} as const
