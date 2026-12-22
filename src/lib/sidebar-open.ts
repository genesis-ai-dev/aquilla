import { useSyncExternalStore } from "react"

/**
 * Whether the sidebar is open beside the page, on this device. One answer for
 * every project and organization page: closing it somewhere keeps it closed.
 * Until someone has chosen, it starts open on a wide window and closed on a
 * narrower one (an iPad held upright), where it would crowd the page.
 */
const KEY = "aquilla:sidebarOpen"
/** Below this the sidebar is a sheet over the page, which is never "open" between visits. */
export const SIDEBAR_DOCK_MIN_WIDTH = 700
const STARTS_OPEN_FROM = 1024

/** Too narrow for the sidebar to sit beside the page: it is a sheet there. */
export function isSidebarSheetWidth(): boolean {
  return typeof window !== "undefined" && window.innerWidth < SIDEBAR_DOCK_MIN_WIDTH
}

export function readSidebarOpen(): boolean {
  if (typeof window === "undefined") return true
  try {
    const saved = window.localStorage.getItem(KEY)
    if (saved === "1" || saved === "0") return saved === "1"
  } catch {
    // private mode: fall through to the width
  }
  return window.innerWidth >= STARTS_OPEN_FROM
}

export function writeSidebarOpen(open: boolean): void {
  if (typeof window === "undefined" || isSidebarSheetWidth()) return
  try {
    window.localStorage.setItem(KEY, open ? "1" : "0")
  } catch {
    // quota or private mode: it still works for this visit
  }
}

// The product tour points at things in the sidebar, so it is shown while the
// tour runs. Not a choice: nothing is saved, and it closes again after.
let held = false
const listeners = new Set<() => void>()

export function holdSidebarOpen(hold: boolean): void {
  if (held === hold) return
  held = hold
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useSidebarHeldOpen(): boolean {
  return useSyncExternalStore(subscribe, () => held, () => false)
}
