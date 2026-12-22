import { useCallback, useState, type SetStateAction } from "react"

import type { DockTab } from "@/lib/dock-tab"

export type { DockTab }

/** Keep panel visibility separate from the last selected panel. */
export function useDockTabs(initialTab: DockTab = "files", initiallyOpen = true) {
  const [state, setState] = useState<{
    activeTab: DockTab | null
    lastOpenTab: DockTab
  }>(() => ({ activeTab: initiallyOpen ? initialTab : null, lastOpenTab: initialTab }))

  const setActiveTab = useCallback((update: SetStateAction<DockTab | null>) => {
    setState((current) => {
      const activeTab = typeof update === "function" ? update(current.activeTab) : update
      if (activeTab === current.activeTab) return current
      return { activeTab, lastOpenTab: activeTab ?? current.lastOpenTab }
    })
  }, [])

  const selectVisibleTab = useCallback((tab: DockTab) => {
    setState((current) => {
      if (current.activeTab === null || current.activeTab === tab) return current
      return { activeTab: tab, lastOpenTab: tab }
    })
  }, [])

  /** Another project's tab: shown if the dock is open, remembered if not. */
  const switchTo = useCallback((tab: DockTab) => {
    setState((current) => ({ activeTab: current.activeTab === null ? null : tab, lastOpenTab: tab }))
  }, [])

  return { ...state, setActiveTab, selectVisibleTab, switchTo }
}
