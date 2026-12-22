import { useSyncExternalStore } from "react"

/** Tailwind `lg`. */
const LG_MIN_WIDTH_QUERY = "(min-width: 1024px)"

/**
 * Where the workspace dock (Files, Voices, Agent…) is pinned beside the page
 * instead of opening as a sheet over it.
 *
 * q332 (Sam, Dec 20): a touch screen narrower than 1280px (an iPad held
 * sideways, 1180) slides the sidebar over the page, as it already does upright,
 * so the page keeps its width. A mouse or trackpad keeps the pinned dock from
 * `lg` up, as before.
 */
export const DOCK_PINNED_ANY_POINTER_QUERY = "(min-width: 1280px)"
export const DOCK_PINNED_FINE_POINTER_QUERY = "(min-width: 1024px) and (pointer: fine)"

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

/** The dock is pinned beside the page (else it opens as a sheet over it). */
export function useIsDockPinned(): boolean {
  const wide = useMediaQuery(DOCK_PINNED_ANY_POINTER_QUERY, true)
  const lgWithMouse = useMediaQuery(DOCK_PINNED_FINE_POINTER_QUERY, true)
  return wide || lgWithMouse
}
