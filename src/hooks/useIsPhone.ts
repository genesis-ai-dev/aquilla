import { useSyncExternalStore } from "react"

/** A phone: narrow (under Tailwind `md`) AND a finger for a pointer. Tablets
 *  (768px and up, touch or not), desktops and narrow or zoomed desktop
 *  windows never match. The CSS twin is the `phone:` variant (index.css). */
export const PHONE_QUERY = "(max-width: 767.98px) and (pointer: coarse)"

export function useIsPhone(): boolean {
  return useSyncExternalStore(
    (onStoreChange) => {
      const mq = window.matchMedia(PHONE_QUERY)
      mq.addEventListener("change", onStoreChange)
      return () => mq.removeEventListener("change", onStoreChange)
    },
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  )
}
