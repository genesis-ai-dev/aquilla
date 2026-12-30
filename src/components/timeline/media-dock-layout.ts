// The media view's docking layout: which panel sits in which area, what is
// folded, and what full screen folded. (Media redesign, layout — the canvas's
// board 23 "your mix" and the docking boards 18/19, Sam, Oct 23–24.)
//
// Pure and localStorage-only, like the layout modules beside it: nothing in
// the suite renders ProjectWorkspace, so every rule lives where a unit test
// can reach it.
//
// THE MODEL. The timeline is the anchor across the top. Below it are two
// areas, Bottom left and Bottom right, and each holds one or more panels as
// tabs (today: Film and Text). Any region — the timeline or an area — can be
// FOLDED, and a folded region takes no space at all. Full screen is not a
// mode: it is folding every other region (and the left panel) and keeping a
// note of exactly what was folded, so "Restore the other panels" can unfold
// just those. Opening one of them by hand takes only that one off the note
// (AQU-2497); the note goes once everything on it is open again. Esc restores
// only while one region has the whole view; after that the Panels menu's
// Restore does. A fresh full screen starts a fresh note.

// The Station (AQU-2327) is a tab beside Lines (the text): Sam, Oct 28.
// References (COMEANDSEE batch 3, board 18): the other files this one shows,
// a tab in the right-hand area while the file has any.
export type DockPanel = "film" | "text" | "station" | "references"
export type DockArea = "ll" | "lr"
export type DockRegion = "tl" | DockArea

export const DOCK_AREAS: readonly DockArea[] = ["ll", "lr"]
export const DOCK_REGIONS: readonly DockRegion[] = ["tl", "ll", "lr"]
export const DOCK_PANELS: readonly DockPanel[] = ["film", "text", "station", "references"]

/** The Station's narrowest width (AQU-2327, spec item 42). */
export const STATION_MIN_WIDTH = 480

/** Dispatched on a panel's host element just before the dock moves it to
 *  another area, for anything inside that cannot survive a DOM move (an
 *  iframe reloads: the YouTube picture). */
export const DOCK_HOST_MOVING = "mediadock:hostmoving"

/** What full screen folded, so restoring can unfold exactly that. "left:<tab>"
 *  is the left panel, with the tab it had open. */
export type UndoEntry = DockRegion | `left:${string}`

export interface DockLayout {
  areas: Record<DockArea, DockPanel[]>
  active: Record<DockArea, DockPanel | null>
  folded: Record<DockRegion, boolean>
  fullUndo: UndoEntry[]
}

// THE SIZES ARE NOT HERE. The timeline's height keeps the per-file key it
// already had (timeline-pane-layout.ts), and the film's width, one shared key
// before, is per file now and still reads the shared one for a file with none
// (video-pane-layout.ts), so nobody's remembered sizes are lost to this. With
// neither, a file starts from its kind's sizes (media-layout-start.ts).

/**
 * The classes on the box that holds the whole media view below its top bar:
 * the timeline, the grip under it, and the row of panels (AQU-2341).
 *
 * `isolate` makes that box its own stacking context, and that is the whole fix
 * for a bug, not tidiness. The expanded search results cover the view from a
 * sibling layer at `z-20`. Without the isolate, everything in here ranked
 * against that layer directly, and several things in here are `z-20` too and
 * come later in the page, so they won the tie: the timeline's ruler and
 * playhead, the grip between the timeline and the panels, the grip between the
 * panels, and the film's hidden controls all drew over the results, and the
 * ruler and the grips could be grabbed through them. Isolated, the box ranks
 * as one layer under the results however its insides are numbered.
 *
 * Menus, popovers and tooltips opened from in here are unaffected: they render
 * in a portal under `<body>`. Full screen is a fold of the other regions, so
 * it never needs to rise out of this box either.
 */
export const MEDIA_VIEW_BODY_CLASS = "isolate min-h-0 flex-1"

/** Every file starts here: the film bottom left, the text bottom right, and
 *  the Station a tab behind the text (AQU-2327), References behind that
 *  (only a file with references has the tab). */
export function startDockLayout(): DockLayout {
  return {
    areas: { ll: ["film"], lr: ["text", "station", "references"] },
    active: { ll: "film", lr: "text" },
    folded: { tl: false, ll: false, lr: false },
    fullUndo: [],
  }
}

/** Which panels this file has right now. Text always; the film only when one
 *  is linked and shown (`shouldShowVideoPane`); the Station unless a caller
 *  says otherwise (Q1 pick: always there, a quiet tab until chosen). */
export interface DockPresence {
  film: boolean
  station?: boolean
  /** The file refers to another file, or another refers to it. Absent: no tab. */
  references?: boolean
}

export interface DockView {
  layout: DockLayout
  present: DockPanel[]
  /** An area's panels that exist right now, as tabs in order. */
  list(area: DockArea): DockPanel[]
  /** The area a panel sits in, or null. */
  areaOf(panel: DockPanel): DockArea | null
  /** The tab an area shows. */
  activeOf(area: DockArea): DockPanel | null
  /** A region that exists: the timeline always, an area while it holds a panel. */
  exists(region: DockRegion): boolean
  /** On screen: exists and not folded. */
  isOpen(region: DockRegion): boolean
  openRegions: DockRegion[]
  /** The row below the timeline has something open. */
  bodyOpen: boolean
  /** Folding this would not empty the view. */
  canFold(region: DockRegion): boolean
  /** Is this panel on screen (its area open and it the active tab)? */
  isShowing(panel: DockPanel): boolean
}

export function dockView(layout: DockLayout, presence: DockPresence): DockView {
  const present = DOCK_PANELS.filter((p) =>
    p === "film" ? presence.film : p === "station" ? presence.station !== false : p === "references" ? presence.references === true : true,
  )
  const list = (area: DockArea) => layout.areas[area].filter((p) => present.includes(p))
  const areaOf = (panel: DockPanel) => DOCK_AREAS.find((a) => layout.areas[a].includes(panel)) ?? null
  const activeOf = (area: DockArea) => {
    const tabs = list(area)
    const a = layout.active[area]
    return a && tabs.includes(a) ? a : (tabs[0] ?? null)
  }
  const exists = (region: DockRegion) => region === "tl" || list(region).length > 0
  const isOpen = (region: DockRegion) => exists(region) && !layout.folded[region]
  const openRegions = DOCK_REGIONS.filter(isOpen)
  return {
    layout,
    present,
    list,
    areaOf,
    activeOf,
    exists,
    isOpen,
    openRegions,
    bodyOpen: isOpen("ll") || isOpen("lr"),
    canFold: (region) => isOpen(region) && openRegions.some((r) => r !== region),
    isShowing: (panel) => {
      const area = areaOf(panel)
      return area !== null && present.includes(panel) && isOpen(area) && activeOf(area) === panel
    },
  }
}

const clone = (l: DockLayout): DockLayout => ({
  areas: { ll: [...l.areas.ll], lr: [...l.areas.lr] },
  active: { ...l.active },
  folded: { ...l.folded },
  fullUndo: [...l.fullUndo],
})

/** Fold a region. Refused when it would leave nothing on screen. */
export function foldRegion(layout: DockLayout, presence: DockPresence, region: DockRegion): DockLayout {
  const v = dockView(layout, presence)
  if (!v.canFold(region)) return layout
  const next = clone(layout)
  next.folded[region] = true
  return next
}

/**
 * AQU-2497 (review, Nov 9): opening one thing full screen folded takes only
 * that thing off the note, and the rest can still be restored. The note was
 * dropped whole, so ⌥1 on a timeline folded before full screen, or the left
 * panel opening on a reload, lost the way back to everything else.
 */
const offTheNote = (next: DockLayout, entry: DockRegion | "left"): void => {
  next.fullUndo = next.fullUndo.filter((u) => (entry === "left" ? !u.startsWith("left:") : u !== entry))
}

/** Unfold a region by hand. It comes off full screen's note; the rest stays
 *  (AQU-2497). A region already open unfolds nothing, so it changes nothing:
 *  showing the timeline while it is the full-screen region keeps the way back. */
export function unfoldRegion(layout: DockLayout, region: DockRegion): DockLayout {
  if (!layout.folded[region]) return layout
  const next = clone(layout)
  next.folded[region] = false
  offTheNote(next, region)
  return next
}

/** Show a panel: its area unfolds and it becomes the area's tab. An area that
 *  was folded comes off full screen's note (AQU-2497). */
export function showPanel(layout: DockLayout, panel: DockPanel): DockLayout {
  const area = DOCK_AREAS.find((a) => layout.areas[a].includes(panel))
  if (!area) return layout
  const next = clone(layout)
  if (next.folded[area]) offTheNote(next, area)
  next.folded[area] = false
  next.active[area] = panel
  return next
}

/** Move a panel to another area, where it becomes the shown tab. */
export function movePanel(layout: DockLayout, panel: DockPanel, to: DockArea): DockLayout {
  const from = DOCK_AREAS.find((a) => layout.areas[a].includes(panel))
  if (from === to) return layout
  const next = clone(layout)
  if (from) {
    next.areas[from] = next.areas[from].filter((p) => p !== panel)
    if (next.active[from] === panel) next.active[from] = next.areas[from][0] ?? null
  }
  next.areas[to] = [...next.areas[to], panel]
  next.active[to] = panel
  if (next.folded[to]) offTheNote(next, to)
  next.folded[to] = false
  return next
}

/** The left panel was opened by hand (or opens on a reload): it comes off
 *  full screen's note, and the regions on it can still be restored
 *  (AQU-2497). The same layout back when it was not on the note. */
export function leftPanelOpened(layout: DockLayout): DockLayout {
  if (!layout.fullUndo.some((u) => u.startsWith("left:"))) return layout
  const next = clone(layout)
  offTheNote(next, "left")
  return next
}

/**
 * The region that has the whole view: the only one open, with the left panel
 * folded too. Derived every time, never stored.
 */
export function fullScreenRegion(view: DockView, leftFolded: boolean): DockRegion | null {
  return view.openRegions.length === 1 && leftFolded ? view.openRegions[0] : null
}

/**
 * Something full screen folded is still folded, so the Panels menu's Restore
 * has something to bring back. AQU-2497 (review, Nov 9): not only while one
 * region has the whole view. After ⌥1 the timeline and the text show and the
 * film is still folded; after a reload the left panel is open and the film
 * and the text are still folded. `leftFolded`: the left panel sits folded on
 * its rail (a narrow window's sheet is never folded by full screen).
 * Esc is narrower: it also needs `fullScreenRegion` (useMediaDock).
 */
export function canRestore(view: DockView, leftFolded: boolean): boolean {
  return view.layout.fullUndo.some((u) =>
    u.startsWith("left:") ? leftFolded : view.exists(u as DockRegion) && !view.isOpen(u as DockRegion),
  )
}

/**
 * Give a region the whole view: fold every other open region and, when it is
 * open, the left panel (`leftTab`: the tab it shows; null while it is folded
 * or a narrow window's sheet). Pressing full screen on a second region FROM
 * full screen keeps the note already there, so Restore still goes back to the
 * original arrangement.
 *
 * AQU-2497 (review, Nov 9): a full screen begun from any other layout starts
 * a fresh note. The note outlives full screen now, and an old one was added
 * to, so Esc then reopened what the person had kept folded since.
 */
export function enterFullScreen(
  layout: DockLayout,
  presence: DockPresence,
  region: DockRegion,
  leftTab: string | null,
): { layout: DockLayout; foldLeft: boolean } {
  const v = dockView(layout, presence)
  if (!v.exists(region)) return { layout, foldLeft: false }
  const next = clone(layout)
  const fromFullScreen = fullScreenRegion(v, leftTab === null) !== null
  const undo: UndoEntry[] = fromFullScreen ? next.fullUndo.filter((u) => u !== region) : []
  next.folded[region] = false
  for (const r of DOCK_REGIONS) {
    if (r === region || !v.isOpen(r)) continue
    next.folded[r] = true
    if (!undo.includes(r)) undo.push(r)
  }
  const foldLeft = leftTab !== null
  if (foldLeft && !undo.some((u) => u.startsWith("left:"))) undo.push(`left:${leftTab}`)
  next.fullUndo = undo
  return { layout: next, foldLeft }
}

/** Unfold exactly what full screen folded. Returns the left panel's tab to
 *  reopen, when it folded that too. */
export function restoreFromFullScreen(layout: DockLayout): { layout: DockLayout; leftTab: string | null } {
  if (layout.fullUndo.length === 0) return { layout, leftTab: null }
  const next = clone(layout)
  let leftTab: string | null = null
  for (const u of layout.fullUndo) {
    if (u.startsWith("left:")) leftTab = u.slice("left:".length)
    else next.folded[u as DockRegion] = false
  }
  next.fullUndo = []
  return { layout: next, leftTab }
}

/**
 * AQU-2497 (review, Nov 9): the media view is never blank. A region stops
 * existing when its last panel goes (the film removed while it sat alone in
 * its area), and if everything else was folded, nothing was left open: no
 * panel to press Restore on, and Esc had nothing to act on. With nothing
 * open, what full screen folded comes back (its note says what, the left
 * panel's tab too); with no note, or one that opens nothing, everything there
 * is opens. The same layout comes back when something is open.
 */
export function reopenWhenBlank(layout: DockLayout, presence: DockPresence): { layout: DockLayout; leftTab: string | null } {
  if (dockView(layout, presence).openRegions.length > 0) return { layout, leftTab: null }
  const restored = restoreFromFullScreen(layout)
  if (dockView(restored.layout, presence).openRegions.length > 0) return restored
  const next = clone(layout)
  next.folded = { tl: false, ll: false, lr: false }
  next.fullUndo = []
  return { layout: next, leftTab: restored.leftTab }
}

/** Names for the Panels menu's note: what full screen folded. */
export function undoTargets(layout: DockLayout): Array<DockRegion | "left"> {
  return layout.fullUndo.map((u) => (u.startsWith("left:") ? "left" : (u as DockRegion)))
}

// ——— Storage: one key per file, per browser (this person's arrangement).

const KEY_PREFIX = "aquilla:mediaDock:"

function isPanel(x: unknown): x is DockPanel {
  return x === "film" || x === "text" || x === "station" || x === "references"
}

/** The stored arrangement, or null for anything missing or malformed — the
 *  file then starts from its kind's layout. */
export function readStoredDock(fileId: string | null | undefined): DockLayout | null {
  if (!fileId) return null
  try {
    const raw = localStorage.getItem(`${KEY_PREFIX}${fileId}`)
    if (!raw) return null
    const o = JSON.parse(raw) as Partial<DockLayout>
    const base = startDockLayout()
    const areas = {
      ll: Array.isArray(o.areas?.ll) ? o.areas!.ll.filter(isPanel) : base.areas.ll,
      lr: Array.isArray(o.areas?.lr) ? o.areas!.lr.filter(isPanel) : base.areas.lr,
    }
    // Each panel in exactly one area; a panel lost by a bad write goes home.
    areas.lr = areas.lr.filter((p) => !areas.ll.includes(p))
    for (const p of DOCK_PANELS) {
      if (areas.ll.includes(p) || areas.lr.includes(p)) continue
      // The Station's home is wherever the text is (an arrangement saved
      // before it existed gains it there, behind the text).
      // References, saved before it existed, gain it on the right — unless
      // nothing is there (every panel moved left), when it goes behind the
      // text rather than opening a new column of its own.
      const textArea: DockArea = areas.ll.includes("text") ? "ll" : "lr"
      const home: DockArea =
        p === "film" ? "ll"
          : p === "station" ? textArea
            : p === "references" ? (areas.lr.length > 0 ? "lr" : textArea)
              : "lr"
      areas[home].push(p)
    }
    const active = {
      ll: isPanel(o.active?.ll) ? o.active!.ll : (areas.ll[0] ?? null),
      lr: isPanel(o.active?.lr) ? o.active!.lr : (areas.lr[0] ?? null),
    }
    const folded = {
      tl: o.folded?.tl === true,
      ll: o.folded?.ll === true,
      lr: o.folded?.lr === true,
    }
    const fullUndo = Array.isArray(o.fullUndo)
      ? o.fullUndo.filter((u): u is UndoEntry => typeof u === "string" && (DOCK_REGIONS.includes(u as DockRegion) || u.startsWith("left:")))
      : []
    return { areas, active, folded, fullUndo }
  } catch {
    return null
  }
}

export function writeStoredDock(fileId: string | null | undefined, layout: DockLayout | null): void {
  if (!fileId) return
  try {
    if (layout) localStorage.setItem(`${KEY_PREFIX}${fileId}`, JSON.stringify(layout))
    else localStorage.removeItem(`${KEY_PREFIX}${fileId}`)
  } catch {
    /* private mode — just won't persist */
  }
}
