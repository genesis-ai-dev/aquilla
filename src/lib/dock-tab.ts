/**
 * Last-open left-dock tab (Files / Voices / Agent / Search).
 *
 * Per-project chrome preference — same threat model as editor-lens: localStorage
 * only, never synced. Collapsed (`null`) is not stored; we remember the last
 * actual tab so reload and expand reopen that surface.
 */

export const DOCK_TABS = ["files", "voices", "agent", "search", "tools"] as const
export type DockTab = (typeof DOCK_TABS)[number]

const STORAGE_PREFIX = "aquilla:dockTab:"
const DEFAULT_TAB: DockTab = "files"

function storageKey(projectId: string): string {
  return `${STORAGE_PREFIX}${projectId}`
}

export function isDockTab(value: string | null): value is DockTab {
  return value === "files" || value === "voices" || value === "agent" || value === "search" || value === "tools"
}

export function readLastDockTab(projectId: string): DockTab {
  if (!projectId || typeof window === "undefined") return DEFAULT_TAB
  try {
    const raw = window.localStorage.getItem(storageKey(projectId))
    return isDockTab(raw) ? raw : DEFAULT_TAB
  } catch {
    return DEFAULT_TAB
  }
}

export function writeLastDockTab(projectId: string, tab: DockTab): void {
  if (!projectId || typeof window === "undefined") return
  try {
    window.localStorage.setItem(storageKey(projectId), tab)
  } catch {
    // quota / private mode — in-memory tab still updates
  }
}

const PRESENT_TABS = new Map<string, readonly DockTab[]>()

/**
 * The tabs that are present, in rail order: the same array for the same
 * combination, every time.
 *
 * AQU-2655, decision 0013 ("a row's props are stable"): the dock is handed its
 * panels as elements, which are new on every render of its parent, so a tab
 * list filtered from them was a new array each time and redrew the tab rail
 * and its icons on every render of the workspace.
 */
export function presentDockTabs(present: Readonly<Record<DockTab, boolean>>): readonly DockTab[] {
  const key = DOCK_TABS.map((tab) => (present[tab] ? "1" : "0")).join("")
  let tabs = PRESENT_TABS.get(key)
  if (!tabs) {
    tabs = DOCK_TABS.filter((tab) => present[tab])
    PRESENT_TABS.set(key, tabs)
  }
  return tabs
}
