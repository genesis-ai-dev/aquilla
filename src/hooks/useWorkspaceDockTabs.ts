import { useCallback, useEffect, useRef, type SetStateAction } from "react"
import { readLastDockTab, writeLastDockTab } from "@/lib/dock-tab"
import { isSidebarSheetWidth, readSidebarOpen, writeSidebarOpen } from "@/lib/sidebar-open"
import { useDockTabs, type DockTab } from "./useDockTabs"

/**
 * Navigation may choose a visible panel, but must not undo a user's collapse.
 *
 * FRO-308: with a `projectId`, the last real tab is restored from localStorage
 * per project so a reload returns to Files / Voices / Agent / Search instead of
 * always landing on Files. Whether the sidebar is open at all is one choice for
 * the device, shared with the organization pages (lib/sidebar-open).
 */
export function useWorkspaceDockTabs(inAgentView: boolean, projectId?: string) {
  const dock = useDockTabs(
    inAgentView ? "agent" : projectId ? readLastDockTab(projectId) : "files",
    readSidebarOpen(),
  )
  const previousAgentView = useRef(inAgentView)
  const panelBeforeAgent = useRef<DockTab>("files")
  const previousProjectId = useRef(projectId)
  // A switch the app made for the user mid-takeover (the workbench's "Choose
  // file" picker) is not a manual pick: leaving Agent still restores the saved
  // panel. A manual pick clears it.
  const switchedProgrammatically = useRef(false)
  const { activeTab, lastOpenTab, setActiveTab: setDockTab, selectVisibleTab, switchTo } = dock

  const setActiveTab = useCallback((update: SetStateAction<DockTab | null>) => {
    switchedProgrammatically.current = false
    // In a narrow window's sheet a tab is picked, not opened beside the page:
    // widening the window must not find the sidebar opened by it.
    if (isSidebarSheetWidth() && typeof update !== "function") {
      if (update !== null) switchTo(update)
      return
    }
    setDockTab(update)
  }, [setDockTab, switchTo])

  /** A person's own open or close: remembered on the device. What the app does
   *  for a while (the media timeline's Full screen) is not. */
  const chooseTab = useCallback((tab: DockTab | null) => {
    setActiveTab(tab)
    writeSidebarOpen(tab !== null)
  }, [setActiveTab])

  const showProgrammatically = useCallback((tab: DockTab) => {
    switchedProgrammatically.current = true
    if (isSidebarSheetWidth()) switchTo(tab)
    else setDockTab(tab)
  }, [setDockTab, switchTo])

  useEffect(() => {
    if (previousProjectId.current === projectId) return
    previousProjectId.current = projectId
    switchedProgrammatically.current = false
    if (projectId) switchTo(readLastDockTab(projectId))
  }, [projectId, switchTo])

  useEffect(() => {
    if (projectId) writeLastDockTab(projectId, lastOpenTab)
  }, [projectId, lastOpenTab])

  useEffect(() => {
    if (previousAgentView.current === inAgentView) return
    previousAgentView.current = inAgentView
    if (inAgentView) {
      panelBeforeAgent.current = lastOpenTab
      switchedProgrammatically.current = false
      selectVisibleTab("agent")
    } else if (activeTab === "agent" || switchedProgrammatically.current) {
      switchedProgrammatically.current = false
      selectVisibleTab(panelBeforeAgent.current)
    }
  }, [inAgentView, activeTab, lastOpenTab, selectVisibleTab])

  return { ...dock, setActiveTab, chooseTab, showProgrammatically }
}
