import { createContext, useContext } from "react"

/**
 * q262 / q284 (Sam, Dec 10 and Dec 12): on lg+ screens a collapsed project
 * dock is only a 48px strip holding Expand. Resting the pointer on the strip
 * slides the whole sidebar out OVER the page; Expand (or Keep open in the
 * overlay) pins it open and pushes the page over.
 *
 * AppShell owns the strip, the overlay and its timers. LeftDock, which knows
 * the tabs, reads this to render itself open inside the overlay and hands back
 * how to pin the dock on the tab it is showing.
 */
export interface DockStripValue {
  /** The dock is collapsed to the strip (lg+ only). LeftDock is then shown
   *  only inside the overlay, so it renders open there. */
  strip: boolean
  /** The overlay is out. */
  peeking: boolean
  /** The overlay's panel content should be mounted: while it is out and
   *  during its slide back. */
  contentShown: boolean
  /** LeftDock registers how to pin the dock open (`null` on unmount). */
  setPin: (pin: (() => void) | null) => void
  /** LeftDock reports the tab the overlay shows, so AppShell can size the
   *  overlay as the pinned dock would be on that tab. */
  setShownTab: (tab: string | null) => void
}

export const DockStripContext = createContext<DockStripValue | null>(null)

export function useDockStrip(): DockStripValue | null {
  return useContext(DockStripContext)
}
