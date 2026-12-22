import { createContext, useContext } from "react"

/**
 * The project's sidebar while it is closed (Sam, Dec 10, 12 and 22). Resting a
 * mouse on its button, or on the page's far edge, slides the whole sidebar out
 * OVER the page; clicking the button opens it beside the page.
 *
 * AppShell owns the button, the overlay and its timers. LeftDock, which knows
 * the tabs, reads this to render itself open inside the overlay and hands back
 * how to pin the dock on the tab it is showing.
 */
export interface DockStripValue {
  /** The dock is closed (not the sheet of a narrow window). LeftDock is then shown
   *  only inside the overlay, so it renders open there. */
  strip: boolean
  /** The overlay's panel content should be mounted: from the first time
   *  it is seen, open or slid out, so what was typed in it is kept. */
  contentShown: boolean
  /** LeftDock registers how to pin the dock open (`null` on unmount). */
  setPin: (pin: (() => void) | null) => void
}

export const DockStripContext = createContext<DockStripValue | null>(null)

export function useDockStrip(): DockStripValue | null {
  return useContext(DockStripContext)
}
