// How tall the media lens's timeline is, and where that number is kept.
// (AQU-646 stage 3)
//
// Sibling of video-pane-layout.ts and written to the same idiom on purpose: one
// small module per divider, holding the constants the ResizablePanelGroup in
// ProjectWorkspace needs plus the read/write pair for the stored size. The
// workspace is 7,000 lines; a `parseInt` and a try/catch inlined there is a
// thing nobody can find and nobody can test.
//
// The one real difference from the video pane's width: THIS IS PER FILE. Sam's
// call, matching the horizontal zoom and the row height — a four-row episode and
// a two-row dubbing file want different amounts of timeline, and one global
// number would have each visit undo the other.

import type { PanelSize } from "./media-layout-start"

/**
 * The height the timeline takes on a file nobody has resized.
 *
 * IT MUST REPRODUCE WHAT THE PANEL REPLACED. Until this round the timeline sat
 * in a `shrink-0` div and was simply as tall as its content, so anyone opening
 * a file for the first time after this change has to see the same layout they
 * saw before it — a divider that silently resizes the timeline on first load is
 * the change announcing itself as a bug.
 *
 * THIS NUMBER IS AN ESTIMATE AND IS OWED A MEASUREMENT. It is arithmetic over
 * the shipped chrome — 39 toolbar (a 26px button row inside `py-1.5` plus the
 * border) + 28 ruler (`h-7`) + 3 rows x 66 (`ROW_H_DEFAULT`) + 39 timing row (a
 * 23px pill inside `py-2` plus the border) — and line heights can land a pixel
 * either way, and NO COMMITTED BROWSER PASS MEASURES IT: the pass this comment
 * used to cite (`browser-verify-media-table-sync.mjs`) was never committed on
 * any ref, and nothing under `scripts/browser-verify/` logs the timeline's
 * height. True this number up from a real measurement — a build with three
 * rows and no notice bars showing — the next time someone is in front of one.
 */
export const TIMELINE_PANE_DEFAULT_HEIGHT = 304

/**
 * The floor, and it is not arbitrary: 39 toolbar + 28 ruler + one 24px compact
 * band + 39 timing row. Below this the divider would start eating the chrome
 * that explains what you are looking at, and the first thing to go would be the
 * only row of actual content.
 */
export const TIMELINE_PANE_MIN_HEIGHT = 130

/** How much of the pane the timeline may take at the bottom of the drag. The
 *  ceiling exists for the same reason the video pane has one — the table below
 *  has a pixel floor of its own, and on a tall window that floor stops binding
 *  long before the layout stops being sensible. */
export const TIMELINE_PANE_MAX_SHARE = "70%"

/**
 * The floor under everything BELOW the timeline — the chip-strip header, the
 * video pane and the dialogue table.
 *
 * This is now the only thing keeping the table usable, and that is a change
 * worth stating: before this round the timeline had no height control, so the
 * table's share was whatever the window left over. `browser-verify-media-table
 * -sync.mjs` checks the table clears 80px on a 1280x700 window; with a divider
 * in the layout that check passes because of THIS constant and nothing else.
 * The extra over 80 is the chip-strip header the table sits under, plus enough
 * for a row or two of text — a table squeezed to exactly its guard is not a
 * table anyone can work in.
 */
export const MEDIA_BODY_MIN_HEIGHT = 168

// "2" since q329 (Dec 20): heights stored before then were written by ANY
// divider gesture, not only the timeline's, so they don't say the person chose
// this height. Under the new key only a drag that moved the timeline's own
// divider is stored, and every file starts from the fit to its tracks.
const timelinePaneHeightKey = (fileId: string) => `aquilla:timelinePaneHeight2:${fileId}`

/**
 * Range-validated on the way in, not just on the way out. The stored number was
 * written by whatever build (and whatever window) the user last had this file
 * open in, and a height from a taller window applied on a short one would push
 * the table under its own floor before the group had a chance to arbitrate.
 */
export function readStoredTimelinePaneHeight(
  fileId: string,
  // The height this KIND of file starts at when it has none of its own (the
  // media redesign's starting layouts; see media-layout-start.ts): pixels, or
  // a share of the media view for a file with a film (AQU-2343).
  fallback: PanelSize = TIMELINE_PANE_DEFAULT_HEIGHT,
): PanelSize {
  if (typeof window === "undefined") return fallback
  try {
    const saved = window.localStorage.getItem(timelinePaneHeightKey(fileId))
    if (saved) {
      const n = parseInt(saved, 10)
      if (Number.isFinite(n) && n >= TIMELINE_PANE_MIN_HEIGHT) return n
    }
  } catch {
    /* private mode / unavailable — the height just won't persist */
  }
  return fallback
}

/** This person has set this file's timeline height themselves (a drag). */
export function hasStoredTimelinePaneHeight(fileId: string): boolean {
  if (typeof window === "undefined") return false
  try {
    return window.localStorage.getItem(timelinePaneHeightKey(fileId)) != null
  } catch {
    return false
  }
}

/**
 * q329 (Sam, Dec 20): "always just figure out how many tracks there are and go
 * just like 5 mm below that bottom timeline track as where the bottom panel
 * opens by default". On every screen and every kind of file, until the person
 * drags the divider, the timeline is as tall as its tracks plus this gap
 * (5 mm is about 19 CSS px), and follows them as tracks come and go.
 */
export const TIMELINE_FIT_GAP_PX = 19

/** However many tracks there are, the panel below keeps at least this share of
 *  the view by default, so a short screen (an iPad sideways) never squeezes the
 *  Text or the Station to a strip; past it the tracks scroll. */
export const MEDIA_BODY_MIN_SHARE = 0.45

/**
 * The timeline height that ends `TIMELINE_FIT_GAP_PX` below the last track,
 * within both floors; null when the view is too short to hold both.
 * `currentPx` is the timeline panel now; `contentPx` the ruler and tracks;
 * `viewportPx` the part of the panel they scroll in; `groupPx` the timeline and
 * the panel below together. Pure, for the tests.
 */
export function fitTimelinePaneHeight({
  currentPx,
  contentPx,
  viewportPx,
  groupPx,
}: {
  currentPx: number
  contentPx: number
  viewportPx: number
  groupPx: number
}): number | null {
  // Too short for both floors (the timeline's and the panel below's): leave
  // the split to the panel group, which settles it by its own rules.
  if (groupPx < TIMELINE_PANE_MIN_HEIGHT + MEDIA_BODY_MIN_HEIGHT) return null
  const want = currentPx + (contentPx - viewportPx) + TIMELINE_FIT_GAP_PX
  const max = Math.min(groupPx * 0.7, groupPx - Math.max(MEDIA_BODY_MIN_HEIGHT, groupPx * MEDIA_BODY_MIN_SHARE))
  return Math.round(Math.max(TIMELINE_PANE_MIN_HEIGHT, Math.min(want, Math.max(max, TIMELINE_PANE_MIN_HEIGHT))))
}

export function writeStoredTimelinePaneHeight(fileId: string, px: number): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(timelinePaneHeightKey(fileId), String(Math.round(px)))
  } catch {
    /* ignore */
  }
}

/** "Reset layout": the file goes back to its kind's starting height. */
export function clearStoredTimelinePaneHeight(fileId: string): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.removeItem(timelinePaneHeightKey(fileId))
  } catch {
    /* ignore */
  }
}

/**
 * The last height each file's timeline was fitted to (q329), for this page
 * load: a file opens, unfolds or resets at its fitted height instead of the
 * old default and then a jump. Not stored: the fit is measured again anyway.
 */
const fittedHeights = new Map<string, number>()
export function fittedTimelinePaneHeight(fileId: string): number | undefined {
  return fittedHeights.get(fileId)
}
export function noteFittedTimelinePaneHeight(fileId: string, px: number): void {
  fittedHeights.set(fileId, px)
}
