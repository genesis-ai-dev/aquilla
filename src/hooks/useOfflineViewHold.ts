// Desktop: an org page with an offline view (home, projects) swaps to it when
// the connection drops mid-session — but not out from under a dialog holding
// what the user typed. The online page reports while such a dialog is open;
// the swap waits until it closes.
import { useCallback, useEffect, useState } from "react"
import { useActiveOrg } from "@/context/OrgContext"

export interface OfflineViewHold {
  /** Show the page's offline view now. */
  showOffline: boolean
  /** Called by the online page: a dialog with the user's input is open (or no longer is). */
  holdOnline: (held: boolean) => void
}

export function useOfflineViewHold(): OfflineViewHold {
  const { offline } = useActiveOrg()
  const [held, setHeld] = useState(false)
  const holdOnline = useCallback((next: boolean) => setHeld(next), [])
  return { showOffline: offline && !held, holdOnline }
}

/**
 * The online page's side of {@link useOfflineViewHold}: holds while `open`,
 * and lets go when the page unmounts with it still open.
 */
export function useHoldOnlineWhileOpen(open: boolean, holdOnline: ((held: boolean) => void) | undefined): void {
  useEffect(() => {
    if (!holdOnline) return
    holdOnline(open)
    return () => holdOnline(false)
  }, [open, holdOnline])
}
