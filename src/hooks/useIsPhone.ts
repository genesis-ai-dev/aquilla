import { useSyncExternalStore } from "react"

/** A phone: narrow (under Tailwind `md`), a finger for a pointer, AND a small
 *  screen (its short side under 600px, in either orientation). Tablets never
 *  match, including an iPad mini in portrait (744px wide) and an iPad in Split
 *  View or Slide Over (a narrow window on a big screen); nor do desktops or
 *  narrow or zoomed desktop windows. The CSS twin is the `phone:` variant
 *  (index.css). */
const PHONE = "(max-width: 767.98px) and (pointer: coarse)"
export const PHONE_QUERY = `${PHONE} and (max-device-width: 599.98px), ${PHONE} and (max-device-height: 599.98px)`

function subscribe(onStoreChange: () => void): () => void {
  const mq = window.matchMedia(PHONE_QUERY)
  mq.addEventListener("change", onStoreChange)
  return () => mq.removeEventListener("change", onStoreChange)
}

const isPhone = () => window.matchMedia(PHONE_QUERY).matches

export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone, () => false)
}
