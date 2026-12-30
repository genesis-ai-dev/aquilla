import { useSyncExternalStore } from "react"
import { SIDEBAR_DOCK_MIN_WIDTH } from "@/lib/sidebar-open"

/** Tailwind `lg`. */
const LG_MIN_WIDTH_QUERY = "(min-width: 1024px)"

/**
 * Where the sidebar sits beside the page, opened and closed by its button.
 * Narrower than this (a phone, an iPad in Slide Over, a small window) it opens
 * as a sheet over the page. The same for touch and mouse (Sam, Dec 22).
 */
export const DOCK_PINNED_QUERY = `(min-width: ${SIDEBAR_DOCK_MIN_WIDTH}px)`

export function useMediaQuery(query: string, serverValue: boolean): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      const mq = window.matchMedia(query)
      mq.addEventListener("change", onStoreChange)
      return () => mq.removeEventListener("change", onStoreChange)
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  )
}

export function useIsLgUp(): boolean {
  return useMediaQuery(LG_MIN_WIDTH_QUERY, true)
}

/** The sidebar sits beside the page (else it opens as a sheet over it). */
export function useIsDockPinned(): boolean {
  return useMediaQuery(DOCK_PINNED_QUERY, true)
}
