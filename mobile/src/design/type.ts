// Type for the phone design (area 3 fresh mock-up): scripture in Literata (q182), everything else in Schibsted
// Grotesk. Sizes and line heights are the mock-up's CSS in points. Fonts are bundled, so they work offline; if a
// face ever fails to load, NitroUI falls back to the system font at the same size and line height.

import { useSyncExternalStore } from 'react'
import type { FontAsset } from 'nitro-ui-renderer'
import literataRegular from '../assets/fonts/Literata-Regular.ttf'
import literataText from '../assets/fonts/Literata-Text.ttf'
import literataSemibold from '../assets/fonts/Literata-Semibold.ttf'
import literataItalic from '../assets/fonts/Literata-Italic.ttf'
import grotRegular from '../assets/fonts/SchibstedGrotesk-Regular.ttf'
import grotSemiBold from '../assets/fonts/SchibstedGrotesk-SemiBold.ttf'
import grotBold from '../assets/fonts/SchibstedGrotesk-Bold.ttf'

export const fonts = {
  lit: literataRegular,
  litText: literataText,
  litSemibold: literataSemibold,
  litItalic: literataItalic,
  grot: grotRegular,
  grotSemi: grotSemiBold,
  grotBold: grotBold,
} satisfies Record<string, FontAsset>

// ------------------------------------------------------------------ "Use phone's font" (Sam, Dec 14)
// The one place fonts are chosen. Off (the default), text is in the bundled faces above. On, every face becomes the
// phone's own at the same weight and slant: Literata → the system serif, Schibsted Grotesk → the system sans. The
// renderer reads "system_<family>_<weight>[_italic]" (patches/nitro-ui-renderer: AssetFonts.load). Sizes and line
// heights don't change. The laptop's monospaced counters already use the system mono and aren't touched.

const SYSTEM_FACE: Record<keyof typeof fonts, string> = {
  lit: 'system_serif_400',
  litText: 'system_serif_400',
  litSemibold: 'system_serif_600',
  litItalic: 'system_serif_400_italic',
  grot: 'system_sans_400',
  grotSemi: 'system_sans_600',
  grotBold: 'system_sans_700',
}
const toSystem = new Map<string, FontAsset>(Object.entries(fonts).map(([k, f]) => [f as string, SYSTEM_FACE[k as keyof typeof fonts] as FontAsset]))

/** A face in the given mode: the bundled one, or the phone's own at the same weight and slant. */
export function resolveFont(font: FontAsset, systemFont: boolean): FontAsset {
  return systemFont ? (toSystem.get(font as string) ?? font) : font
}

/** Whether "Use phone's font" is on: set from the preference (app/state.tsx), read by every piece of text. */
class FontMode {
  private on = false
  private listeners = new Set<() => void>()
  get = () => this.on
  set(on: boolean) {
    if (on === this.on) return
    this.on = on
    for (const l of [...this.listeners]) l()
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
}
export const fontMode = new FontMode()

/** The face to draw a font in now; re-renders the text when the preference changes (live, no restart). */
export function useFace(): (font: FontAsset) => FontAsset {
  const on = useSyncExternalStore(fontMode.subscribe, fontMode.get)
  return (font) => resolveFont(font, on)
}

export type TypeStyle = { font: FontAsset; size: number; lineHeight: number }

const t = (font: FontAsset, size: number, lineHeightRatio: number): TypeStyle => ({
  font,
  size,
  lineHeight: Math.round(size * lineHeightRatio * 10) / 10,
})

/** Named after the mock-up's CSS classes they come from. */
export const type = {
  // Scripture
  heroTitle: t(fonts.litSemibold, 36, 1.1), // .hero h1
  pageHero: t(fonts.litSemibold, 36, 1.32), // .lib h1 (room for descenders: "Library")
  target: t(fonts.litText, 19.5, 1.6), // .card .tt
  source: t(fonts.lit, 16.5, 1.58), // .card .st
  lineSource: t(fonts.lit, 14.5, 1.45), // .cgroup .cline (area 7: a line's words above its comments)
  lineTarget: t(fonts.litText, 16.5, 1.5),
  bigNumber: t(fonts.litSemibold, 32, 1.1),
  agentTitle: t(fonts.litSemibold, 26, 1.2), // area 7: “Ask about …” // area 8: the Overview's big numbers
  headingTarget: t(fonts.litSemibold, 21, 1.35), // .card.hdg .tt
  headingSource: t(fonts.litItalic, 16.5, 1.58), // .card.hdg .st
  backTranslation: t(fonts.litItalic, 15, 1.45), // .card .bt
  reading: t(fonts.lit, 20, 1.74), // .page p
  readingUntranslated: t(fonts.litItalic, 20, 1.74), // .page .un
  pageTitle: t(fonts.litSemibold, 15, 1.4), // .page .ptitle
  pageHeading: t(fonts.litItalic, 19, 1.4), // .page h2
  editorSource: t(fonts.lit, 17, 1.58), // .etx
  editorTarget: t(fonts.litText, 23, 1.55), // .eta .big
  dockChapter: t(fonts.litSemibold, 19, 1.15), // .dock .ch b
  editorRef: t(fonts.litSemibold, 19, 1.2), // .edh .mid b
  result: t(fonts.lit, 17, 1.55), // .res .rx
  version: t(fonts.lit, 17.5, 1.55), // .ver p
  stat: t(fonts.litSemibold, 26, 1.2), // .stat b
  chapterRow: t(fonts.litSemibold, 18, 1.2), // .crow .nm b
  startTitle: t(fonts.litSemibold, 21, 1.3), // .startc .h
  endTitle: t(fonts.litSemibold, 23, 1.25), // .endch h3

  // Interface
  verseNumber: t(fonts.grotBold, 15, 1.58), // .card .vn
  dropCap: t(fonts.grotBold, 76, 0.95), // .page .drop
  superscript: t(fonts.grotBold, 12.5, 1.2), // .page sup
  headerTitle: t(fonts.grotBold, 18, 1.15), // .hd .tl b
  headerSub: t(fonts.grot, 14, 1.3), // .hd .tl small
  headerButton: t(fonts.grotSemi, 16, 1.2), // .tb
  label: t(fonts.grotSemi, 14, 1.3), // .card .lbl
  state: t(fonts.grotSemi, 15, 1.3), // .st-ok and friends
  meterCaption: t(fonts.grot, 15, 1.4), // .hero .cap
  meterCaptionBold: t(fonts.grotSemi, 15, 1.4),
  dockSub: t(fonts.grot, 13, 1.2), // .dock .ch small
  sheetTitle: t(fonts.grotBold, 20, 1.2), // .shh .t b
  sheetSub: t(fonts.grot, 14.5, 1.3), // .shh .t small
  groupLabel: t(fonts.grotSemi, 14.5, 1.3), // .gl
  row: t(fonts.grot, 17, 1.3), // .ro
  rowStrong: t(fonts.grotSemi, 17, 1.3), // .ro.pri
  rowSub: t(fonts.grot, 14, 1.35), // .ro .sub
  rowRight: t(fonts.grot, 15.5, 1.3), // .ro .rt
  rowRightStrong: t(fonts.grotSemi, 15.5, 1.3), // .ro .rt.b
  body: t(fonts.grot, 16, 1.45), // .sinfo, .cmt p (16.5)
  bodyStrong: t(fonts.grotSemi, 16, 1.45),
  hint: t(fonts.grot, 15, 1.4), // .hint
  button: t(fonts.grotBold, 17, 1.2), // .btn
  buttonSmall: t(fonts.grotBold, 16, 1.2), // .startc .btn, .edh .vbtn
  editorDone: t(fonts.grotBold, 17, 1.2), // .edh .done
  editorHead: t(fonts.grotSemi, 14.5, 1.3), // .ehead
  key: t(fonts.grotSemi, 15.5, 1.2), // .acc .k
  segment: t(fonts.grotSemi, 15, 1.2), // .seg a
  tab: t(fonts.grotSemi, 15.5, 1.2), // .tabs2 a
  field: t(fonts.grot, 17, 1.3), // .fld
  resultRef: t(fonts.grotBold, 14.5, 1.3), // .res .rf
  resultField: t(fonts.grot, 14, 1.3), // .res .rf small
  toast: t(fonts.grot, 16, 1.3), // .toast
  toastAction: t(fonts.grotBold, 16, 1.3),
  small: t(fonts.grot, 14, 1.35),
  avatar: t(fonts.grotBold, 14, 1.2),

  // The app frame and getting in (areas 1 and 2)
  projectTitle: t(fonts.litSemibold, 32, 1.12), // project h1
  pickTitle: t(fonts.litSemibold, 25, 1.25), // Home's "Pick up where you left off" chapter
  emptyTitle: t(fonts.litSemibold, 21, 1.3), // .empty-note title
  orgSwitch: t(fonts.grotBold, 16.5, 1.2), // Home's organization name
  section: t(fonts.grotSemi, 14.5, 1.3), // .sec
  listTitle: t(fonts.grotSemi, 17, 1.25), // .lrow .lb b
  listSub: t(fonts.grot, 14.5, 1.3), // .lrow .lb small
  fileTitle: t(fonts.litSemibold, 19, 1.25), // .lrow b.lit (a file on a project page)
  tileBig: t(fonts.grotSemi, 15, 1.15), // project tiles
  tabDock: t(fonts.grotSemi, 12.5, 1.15), // .tabdock button
  tile: t(fonts.grotSemi, 14, 1.15), // project tiles
  tileSub: t(fonts.grotSemi, 12.5, 1.15),
  pct: t(fonts.grotSemi, 14, 1.3), // "Text 26% validated"
  strip: t(fonts.grotSemi, 14, 1.2), // the offline strip
  pinDigit: t(fonts.grotSemi, 30, 1.1), // the PIN pad's keys
  pinBox: t(fonts.litSemibold, 30, 1.1),
  // Audio (areas 4–6)
  readAloud: t(fonts.litText, 31, 1.38), // .rc-read .txt (27–31, smaller for long lines: scaled)
  listenLine: t(fonts.litText, 26, 1.42), // .ls-now .txt
  sideLabel: t(fonts.grotSemi, 14, 1.2), // .rc-side
  bigCount: t(fonts.grotBold, 48, 1.1), // .rc-count b
  meta: t(fonts.grot, 14.5, 1.3), // .rc-meta
  metaStrong: t(fonts.grotSemi, 14.5, 1.3),
  playerState: t(fonts.grotSemi, 16.5, 1.25), // .ls-pl .st
  listRow: t(fonts.litText, 17, 1.35), // .ls-list .tx
  speedButton: t(fonts.grotBold, 16, 1.2), // .ls-ctl .sp
  ctlLabel: t(fonts.grotSemi, 12, 1.3), // .ls-ctl .rep small
  miniTitle: t(fonts.grotSemi, 15.5, 1.25), // .mini b
  // Area 6 (media)
  mediaTime: t(fonts.grotBold, 23, 1.2), // .tl-time b
  mediaTotal: t(fonts.grot, 23, 1.2), // .tl-time span
  mediaSub: t(fonts.grot, 17, 1.3), // .tl-time small
  mediaLink: t(fonts.grotBold, 17, 1.3), // .tl-hid ("1 hidden track")
  filmWords: t(fonts.litText, 21, 1.38), // .film-cap (words under the film)
  bigLine: t(fonts.litText, 25, 1.4), // .tl-big (the verse under the playhead, no film)
  toolLabel: t(fonts.grotSemi, 14.5, 1.2), // .tl-dock b, .tl-tools b
  // Dec 12 (Sam's S23 notes): compact, laptop-shaped menus and bars — one short label per space
  dockShort: t(fonts.litSemibold, 17, 1.15), // the dock's short chapter name ("Mark 1")
  menuItem: t(fonts.grot, 16, 1.25), // File options: one line per item, no sub-lines
  menuSection: t(fonts.grot, 13.5, 1.25), // File options' small section names
  menuRight: t(fonts.grot, 14, 1.25),
  switcher: t(fonts.grotSemi, 15, 1.2), // the view switcher's open view
  cardTitle: t(fonts.grotSemi, 16, 1.25), // Import's radio cards and tiles
  cardSub: t(fonts.grot, 13.5, 1.3),
  chip: t(fonts.grotSemi, 14, 1.2), // Live / Synced chips
  popTitle: t(fonts.grotBold, 16, 1.25), // the chips' popups
} satisfies Record<string, TypeStyle>

export type TypeName = keyof typeof type
