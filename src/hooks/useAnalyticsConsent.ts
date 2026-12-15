import { useSyncExternalStore } from "react"
import { analyticsAccount, type AnalyticsAccountState } from "@/lib/analytics-account"

const sharingIsOn = (state: AnalyticsAccountState) => state.decision?.allowed === true && !state.blocked
const readSharingIsOn = () => sharingIsOn(analyticsAccount.getSnapshot())

export function useAnalyticsConsent() {
  const state = useSyncExternalStore(analyticsAccount.subscribe, analyticsAccount.getSnapshot, analyticsAccount.getSnapshot)
  return {
    enabled: sharingIsOn(state),
    disabled: !state.accountId || state.saving,
    saving: state.saving,
    retry: analyticsAccount.refresh,
    error: state.error,
    setEnabled: (next: boolean) => { void analyticsAccount.choose(next).catch(() => { /* rendered from state.error */ }) },
  }
}

/**
 * Whether usage sharing is on, and nothing else.
 *
 * For a component that only shows that one answer. The account store also
 * publishes each step of a consent read (suspended, account cleared, answer
 * in), three or four times on every return to the tab, and a subscriber to the
 * whole state renders for each of them. This one renders when the answer
 * changes (AQU-2655).
 */
export function useAnalyticsEnabled(): boolean {
  return useSyncExternalStore(analyticsAccount.subscribe, readSharingIsOn, readSharingIsOn)
}
