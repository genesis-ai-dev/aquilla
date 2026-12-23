// How a person likes the InDesign preview: as pages or as text, how large, and
// with facing pages side by side or not. Kept on this device, and read through
// a hook, like the panel's open flag (open-state.ts), so neither the workspace
// nor the panel holds state for it.

import { useSyncExternalStore } from "react"

const STORAGE_KEY = "aquilla:document-preview:idml-view"

/** Zoom steps, as a fraction of the page's real size. */
export const PAGED_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const

export interface PagedPreviewPrefs {
  /** `pages`: the file laid out as InDesign lays it out. `text`: its text in reading order. */
  readonly mode: "pages" | "text"
  /** The pages of a spread side by side. */
  readonly spreads: boolean
  /** `fit`: a page (or a spread) as wide as the panel. */
  readonly zoom: "fit" | number
}

const DEFAULTS: PagedPreviewPrefs = { mode: "pages", spreads: false, zoom: "fit" }

const listeners = new Set<() => void>()
let cached: { raw: string | null; prefs: PagedPreviewPrefs } | null = null

function parse(raw: string | null): PagedPreviewPrefs {
  if (!raw) return DEFAULTS
  try {
    const stored = JSON.parse(raw) as Partial<Record<keyof PagedPreviewPrefs, unknown>>
    return {
      mode: stored.mode === "text" ? "text" : "pages",
      spreads: stored.spreads === true,
      zoom: typeof stored.zoom === "number" && stored.zoom > 0 && stored.zoom <= 8 ? stored.zoom : "fit",
    }
  } catch {
    return DEFAULTS
  }
}

export function readPagedPreviewPrefs(): PagedPreviewPrefs {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(STORAGE_KEY)
  } catch {
    // localStorage may be unavailable: the defaults then apply.
  }
  // The same object for the same stored text: a store's snapshot must not change on its own.
  if (!cached || cached.raw !== raw) cached = { raw, prefs: parse(raw) }
  return cached.prefs
}

export function writePagedPreviewPrefs(change: Partial<PagedPreviewPrefs>): void {
  const raw = JSON.stringify({ ...readPagedPreviewPrefs(), ...change })
  try {
    window.localStorage.setItem(STORAGE_KEY, raw)
  } catch {
    // Not stored: the choice still holds until the page is left.
    cached = { raw: null, prefs: parse(raw) }
  }
  for (const listener of listeners) listener()
}

/** The next zoom step up or down from where the view is. From `fit`, steps start at real size. */
export function stepPagedZoom(zoom: PagedPreviewPrefs["zoom"], direction: 1 | -1): number {
  const from = zoom === "fit" ? 1 : zoom
  if (direction > 0) return PAGED_ZOOM_STEPS.find((step) => step > from + 0.001) ?? PAGED_ZOOM_STEPS[PAGED_ZOOM_STEPS.length - 1]!
  return [...PAGED_ZOOM_STEPS].reverse().find((step) => step < from - 0.001) ?? PAGED_ZOOM_STEPS[0]
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function usePagedPreviewPrefs(): PagedPreviewPrefs {
  return useSyncExternalStore(subscribe, readPagedPreviewPrefs, () => DEFAULTS)
}
