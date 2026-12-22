// AQU-646 stage 3b: how wide the track gutter is, and remembering it.
//
// Sam, 2026-08-24: "make the gutter collapsible, and when it's expanded it
// should be fully expanded so that you can see the full name and all the
// information." Two states, not a drag handle — and ALL THE ROWS TOGETHER,
// never one at a time ("they would all do so at once"). So this is one boolean
// per file, not a per-track anything.
//
// THE OLD 128px IS NEITHER OF THE TWO STATES, and that is deliberate rather
// than an oversight. 128px was a compromise that did both jobs badly: it was
// wide enough to spend real timeline on, and too narrow to show a name — a
// two-word track truncated, which is what prompted the request. Splitting it
// gives each state one job. Expanded is sized to show the longest name the app
// generates plus a dot, a speaker and the `⋯` with room to spare;
// collapsed keeps only the glyphs that stay meaningful without words.
//
// DEFAULT EXPANDED on a wide window. The names are the reason the gutter exists,
// and a file that opened with every track anonymous would read as broken rather
// than as tidy. Below 1024px it starts collapsed instead (q331, below).

/**
 * The strip: a colour dot (or a folder's triangle) and a speaker, and nothing
 * that needs words.
 *
 * 44 WAS TOO NARROW AND CLIPPED THE MUTE BUTTON (Sam, 2026-08-24). The row is
 * `px-1.5` around a 6px dot, a 4px gap and a 24px speaker — 46px of content
 * asking for 44px of box, inside an `overflow-hidden` column, so the control
 * simply disappeared off the edge. The `⋯` made it worse: `opacity-0` hides it
 * until hover but it still takes its width, so it is withheld entirely while
 * collapsed. 56 leaves ~10px of slack over the honest measurement rather than
 * sitting exactly on it, because the speaker grows to `p-1` at taller rows and
 * a strip that fits only at one row height is a strip that breaks at another.
 */
export const GUTTER_COLLAPSED_PX = 56

/** "Fully expanded" — Sam's words. Sized off the longest label this build
 *  produces ("Source text" / "takes · generated", plus a user's own track names,
 *  which run longer) with the dot, speaker and `⋯` all present. */
export const GUTTER_EXPANDED_PX = 240

/** The width of the gutter column in px, for the grid template. */
export function gutterWidthPx(collapsed: boolean): number {
  return collapsed ? GUTTER_COLLAPSED_PX : GUTTER_EXPANDED_PX
}

// PER FILE, which is Sam's call and not the obvious one — the neighbouring
// snap preference is global. His reasoning is the same as the row height's next
// to it: a file whose tracks are called "Armenian dub (rerecord, take 3)" wants
// the names on screen, and a two-row dubbing file does not, and one shared
// setting would have each visit undo the other.
const KEY_PREFIX = "aquilla:tlGutterCollapsed:"

const keyFor = (fileId: string) => `${KEY_PREFIX}${fileId}`

/**
 * q331 (Sam, Dec 20): on a screen narrower than 1024px (an iPad upright, 820;
 * an iPad mini, 744) the names take a third of the timeline, so a file nobody
 * has toggled STARTS collapsed there. Wider windows start expanded, as above.
 */
export const GUTTER_START_COLLAPSED_BELOW_PX = 1024

/** The state a file starts in when this person has never toggled its gutter. */
export function defaultGutterCollapsed(windowWidth: number | null = typeof window === "undefined" ? null : window.innerWidth): boolean {
  return windowWidth != null && windowWidth < GUTTER_START_COLLAPSED_BELOW_PX
}

/** Is this person's gutter collapsed on this file? Their own last toggle ("1"
 *  collapsed, "0" expanded) wins; anything else (never toggled, private mode,
 *  a cleared store, a corrupt value) is the default for this window's width. */
export function loadGutterCollapsed(fileId: string | null | undefined, fallback: boolean = defaultGutterCollapsed()): boolean {
  if (!fileId) return fallback
  try {
    const v = localStorage.getItem(keyFor(fileId))
    if (v === "1") return true
    if (v === "0") return false
  } catch {
    /* private mode */
  }
  return fallback
}

/** A person's toggle. Written only when they toggle, never for a default, so a
 *  file nobody touched keeps following the window's width. */
export function saveGutterCollapsed(fileId: string | null | undefined, collapsed: boolean): void {
  if (!fileId) return
  try {
    localStorage.setItem(keyFor(fileId), collapsed ? "1" : "0")
  } catch {
    /* private mode — just won't persist */
  }
}
