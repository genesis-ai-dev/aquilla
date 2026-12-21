import { useCallback, useEffect, useRef } from "react"

/**
 * Question 123 (Sam, Nov 27): the selection bar floats above the playback
 * bar, never over its Play/Pause button. The playback bar publishes how much
 * of the bottom of the window it takes up — from its top edge down to the
 * window's bottom, so whatever sits under it counts too — as this variable on
 * `<html>`, and the selection bar adds it to its own bottom offset.
 *
 * Measured, not guessed: the bar's height changes (the strip is 32 px, the
 * Text view's bar grows with its status rows, a narrow screen can wrap it),
 * so it is re-read whenever the bar or the window changes size. With no
 * playback bar on screen the variable is absent and the selection bar sits
 * where it always did.
 */
export const PLAYBACK_BAR_CLEARANCE_VAR = "--playback-bar-clearance"

export function usePlaybackBarClearance(): (element: HTMLElement | null) => void {
  const elementRef = useRef<HTMLElement | null>(null)
  const observerRef = useRef<ResizeObserver | null>(null)

  const measure = useCallback(() => {
    const element = elementRef.current
    const root = document.documentElement
    if (!element) return
    const rect = element.getBoundingClientRect()
    // Hidden (display: none somewhere above it): it covers nothing.
    if (rect.height === 0 && rect.width === 0) {
      root.style.removeProperty(PLAYBACK_BAR_CLEARANCE_VAR)
      return
    }
    const clearance = Math.max(0, Math.round(root.clientHeight - rect.top))
    root.style.setProperty(PLAYBACK_BAR_CLEARANCE_VAR, `${clearance}px`)
  }, [])

  const ref = useCallback(
    (element: HTMLElement | null) => {
      observerRef.current?.disconnect()
      observerRef.current = null
      elementRef.current = element
      if (!element) {
        document.documentElement.style.removeProperty(PLAYBACK_BAR_CLEARANCE_VAR)
        return
      }
      measure()
      if (typeof ResizeObserver === "undefined") return
      const observer = new ResizeObserver(measure)
      observer.observe(element)
      // A sibling below the bar growing moves the bar up without resizing it;
      // the parent sees that.
      if (element.parentElement) observer.observe(element.parentElement)
      observerRef.current = observer
    },
    [measure],
  )

  useEffect(() => {
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [measure])

  return ref
}
