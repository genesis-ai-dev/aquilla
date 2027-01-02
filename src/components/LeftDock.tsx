/**
 * LeftDock.tsx — AQU-308 + AQU-320
 *
 * Collapsible left dock that replaces the fixed-width sidebar.
 * Hosts multiple surfaces as icon-tab switchers (like Claude's sidebar):
 *   - files   : project file list (was the old sidebar content)
 *   - agent   : AI agent (was a right-side Sheet drawer — AQU-320)
 *   - search  : search / parallel passages / find-replace panel
 *
 * Collapsed: with the tabs in a column on the side, that column of icon buttons
 * stays (no labels). With the tabs across the top, nothing does (AppShell).
 * Expanded: shows the full panel. Width is owned by AppShell's shadcn
 * ResizablePanelGroup (drag handle lives there).
 *
 * Tab rail position (left vs top) is a user preference — see Preferences.
 */

import {
  useEffect,
  useCallback,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react"
import {
  Files,
  Bot,
  Search,
  Blocks,
  AudioLines,
  PanelLeftOpen,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { AccountSwitcher } from "@/components/AccountSwitcher"
import { useDockRailPosition } from "@/hooks/useDockRailPosition"
import { useDockTabs } from "@/hooks/useDockTabs"
import { AppTooltip } from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import { useT } from "@/lib/i18n/I18nProvider"
import { useDockStrip } from "./dock-strip-context"
import { presentDockTabs, type DockTab } from "@/lib/dock-tab"

export type { DockTab }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LeftDockProps {
  /** Slot rendered when "files" tab is active */
  filesPanel: ReactNode
  /** Slot rendered when "agent" tab is active */
  agentPanel: ReactNode
  /** Slot rendered when "search" tab is active */
  searchPanel: ReactNode
  /** Slot rendered when "voices" tab is active. When omitted, the Voices tab
   *  is hidden (e.g. a project without the Audio lens available). */
  voicesPanel?: ReactNode
  /** Slot rendered when the "tools" tab is active (Aquilla Tools panel
   *  mounts). Hidden when omitted. */
  toolsPanel?: ReactNode
  /** Badge on the agent tab (e.g. unread) */
  agentBadge?: number
  /**
   * AQU-1079: a tab whose surface is currently showing OUTSIDE the dock — the
   * Agent workbench taking over the center pane is the only one today. The
   * rail renders that tab as active so it reads "you are here" instead of
   * looking unvisited, and its click is routed to `onSurfaceTabToggle`.
   *
   * Without this the rail tracked `activeTab` (the dock's own tab) only, so
   * while the workbench was open the Agent icon rendered inactive AND its
   * click produced no visible change — the sidebar read as broken.
   */
  surfaceTab?: DockTab | null
  /**
   * Clicking the rail icon of `surfaceTab` while its surface is showing
   * outside the dock. The owner closes/minimizes that surface, mirroring the
   * dock's own "click the active tab to collapse it" toggle. Only reached from
   * the rail — the expand affordance still goes through `onActiveTabChange`.
   */
  onSurfaceTabToggle?: (tab: DockTab) => void
  /** Default tab to show when dock opens */
  defaultTab?: DockTab
  /** Externally controlled active tab (useful for "open chat" button in header) */
  activeTab?: DockTab | null
  /** Controlled owners retain this across responsive dock unmounts. */
  restoreTab?: DockTab
  onActiveTabChange?: (tab: DockTab | null) => void
  /** The tab shown while a collapsed dock is slid out over the page (`null`
   *  when it shows none); `picked` when the person clicked it. */
  onPeekTab?: (tab: DockTab | null, picked: boolean) => void
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

type TabMeta = { icon: typeof Files; labelKey: Parameters<ReturnType<typeof useT>>[0] }

/** The rail's order is `DOCK_TABS` (src/lib/dock-tab.ts). */
const TAB_META: Record<DockTab, TabMeta> = {
  files: { icon: Files, labelKey: "nav.dock.filesTab" },
  voices: { icon: AudioLines, labelKey: "common.voices" },
  agent: { icon: Bot, labelKey: "nav.dock.agentTab" },
  search: { icon: Search, labelKey: "nav.search" },
  tools: { icon: Blocks, labelKey: "extensions.title" },
}

// ---------------------------------------------------------------------------
// Tab rail
// ---------------------------------------------------------------------------

interface TabRailProps {
  tabs: readonly DockTab[]
  activeTab: DockTab | null
  surfaceTab?: DockTab | null
  agentBadge?: number
  onTabClick: (tab: DockTab) => void
  orientation: "left" | "top"
}

function TabRail({ tabs, activeTab, surfaceTab, agentBadge, onTabClick, orientation }: TabRailProps) {
  const t = useT()
  const isTop = orientation === "top"

  return (
    <div
      className={cn(
        isTop
          ? "mx-2 mt-2 flex min-w-0 items-center gap-0.5 rounded-md p-1 bg-muted"
          : "flex h-full w-10 shrink-0 flex-col items-center gap-1 pt-2",
      )}
    >
      {tabs.map((id) => {
        const { icon: Icon, labelKey } = TAB_META[id]
        const label = t(labelKey)
        // AQU-1079: active means "this tab's surface is what you are looking
        // at" — in the dock OR taking over the center pane.
        const isActive = activeTab === id || surfaceTab === id
        const button = (
          <button
            key={id}
            type="button"
            aria-label={label}
            aria-pressed={isActive}
            onClick={() => onTabClick(id)}
            className={cn(
              "relative flex items-center justify-center transition-colors",
              isTop
                ? cn(
                    "h-7 gap-1.5 rounded-md px-2 text-xs",
                    // Only the active tab shows its label (and flexes to fill);
                    // the rest collapse to icon-only so 4+ tabs never overflow.
                    isActive
                      ? "min-w-0 flex-1 bg-card font-medium text-foreground"
                      : "shrink-0 text-muted-foreground hover:text-foreground",
                  )
                : cn(
                    "h-8 w-8 rounded-lg",
                    // Touch: 36px targets, edge to edge, looking the same.
                    "pointer-coarse:after:absolute pointer-coarse:after:-inset-0.5 pointer-coarse:after:content-['']",
                    isActive
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  ),
            )}
          >
            <Icon className={cn("shrink-0", isTop ? "h-3 w-3" : "h-4 w-4")} />
            {isTop && isActive && <span className="truncate">{label}</span>}
            {id === "agent" && agentBadge != null && agentBadge > 0 && (
              <span
                aria-label={t("nav.dock.agentUnread", { count: agentBadge })}
                className={cn(
                  "flex items-center justify-center rounded-md bg-primary text-primary-foreground",
                  isTop
                    ? "ms-0.5 h-4 min-w-4 px-1 text-[9px]"
                    : "absolute -end-0.5 -top-0.5 h-3.5 w-3.5 text-[9px]",
                )}
              >
                {agentBadge > 9 ? "9+" : agentBadge}
              </span>
            )}
          </button>
        )
        return isTop ? (
          button
        ) : (
          <AppTooltip key={id} content={label} side="right">
            {button}
          </AppTooltip>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------------------
// LeftDock
// ---------------------------------------------------------------------------

export function LeftDock({
  filesPanel,
  agentPanel,
  searchPanel,
  voicesPanel,
  toolsPanel,
  agentBadge,
  defaultTab = "files",
  surfaceTab,
  onSurfaceTabToggle,
  activeTab: controlledTab,
  restoreTab,
  onActiveTabChange,
  onPeekTab,
}: LeftDockProps) {
  const t = useT()
  const { position: railPosition } = useDockRailPosition()
  const isTopRail = railPosition === "top"

  // ---- collapsed / expanded ------------------------------------------------
  // null = dock is collapsed (rail only), string = expanded with that tab active
  const {
    activeTab: internalTab,
    lastOpenTab,
    setActiveTab: setInternalTab,
  } = useDockTabs(controlledTab ?? defaultTab)
  useEffect(() => {
    if (controlledTab != null && restoreTab === undefined) setInternalTab(controlledTab)
  }, [controlledTab, restoreTab, setInternalTab])

  const activeTab = controlledTab !== undefined ? controlledTab : internalTab
  const setActiveTab = useCallback(
    (t: DockTab | null) => {
      if (controlledTab === undefined) setInternalTab(t)
      onActiveTabChange?.(t)
    },
    [controlledTab, onActiveTabChange, setInternalTab],
  )

  // ---- content map ---------------------------------------------------------
  const panels: Record<DockTab, ReactNode> = {
    files: filesPanel,
    agent: agentPanel,
    search: searchPanel,
    voices: voicesPanel,
    tools: toolsPanel,
  }
  // Only surface tabs whose panel slot is provided (Voices is conditional).
  // The panels are new elements on every render of the owner; which of them
  // are there is not, and the rail is drawn from that.
  const visibleTabs = presentDockTabs({
    files: filesPanel != null,
    voices: voicesPanel != null,
    agent: agentPanel != null,
    search: searchPanel != null,
    tools: toolsPanel != null,
  })
  const rememberedTab = restoreTab ?? lastOpenTab
  const tabToRestore = panels[rememberedTab] != null ? rememberedTab : visibleTabs[0]

  // ---- slid out while closed (q262 / q284) ----------------------------------
  // A closed dock is only AppShell's button in the top bar, and this dock is
  // only seen in the overlay that slides out over the page, so it renders open
  // there on the last-used tab. A tab picked in the overlay is shown without
  // pinning (for the rest of this collapse); Keep open pins the tab on show.
  // The panel stays mounted once it has been seen.
  const dockStrip = useDockStrip()
  const stripMode = Boolean(dockStrip?.strip) && activeTab === null
  const [peekTab, setPeekTab] = useState<DockTab | null>(null)
  if (activeTab !== null && peekTab !== null) setPeekTab(null)
  const peekShownTab = peekTab != null && panels[peekTab] != null ? peekTab : tabToRestore ?? null
  const shownTab: DockTab | null = activeTab ?? (stripMode && dockStrip?.contentShown ? peekShownTab : null)
  // Closed to the tab column, the panel is hidden but stays mounted, like the
  // overlay's, so what was typed in it is still there on opening.
  const mountedTab: DockTab | null = shownTab ?? (dockStrip?.contentShown ? peekShownTab : null)
  const pinTab = activeTab ?? peekShownTab
  const setStripPin = dockStrip?.setPin
  useLayoutEffect(() => {
    if (!setStripPin) return
    // While the project loads there is no tab yet: AppShell opens the dock itself.
    setStripPin(pinTab ? () => setActiveTab(pinTab) : null)
    return () => setStripPin(null)
  }, [setStripPin, pinTab, setActiveTab])

  // The workspace prepares what a tab needs (Voices' lines) for the overlay too.
  const peekedTab = stripMode ? shownTab : null
  useEffect(() => { onPeekTab?.(peekedTab, false) }, [onPeekTab, peekedTab])

  const isOpen = shownTab !== null
  const showColumn = !isTopRail || !isOpen

  // ---- toggle collapsed ↔ expanded -----------------------------------------
  function handleRailIconClick(tab: DockTab) {
    if (stripMode) {
      // In the overlay: show that tab there; nothing pins until Keep open.
      if (surfaceTab === tab && onSurfaceTabToggle) onSurfaceTabToggle(tab)
      else {
        setPeekTab(tab)
        onPeekTab?.(tab, true)
      }
    } else if (activeTab === tab) {
      // Clicking the active tab collapses the dock
      setActiveTab(null)
    } else if (surfaceTab === tab && onSurfaceTabToggle) {
      // AQU-1079: this tab's surface is showing outside the dock (the Agent
      // workbench in the center pane). Same toggle as above — hand it to the
      // owner to close, rather than re-opening a surface that is already up
      // and leaving the click with nothing to show for itself.
      onSurfaceTabToggle(tab)
    } else {
      setActiveTab(tab)
    }
  }

  // AppShell renders the sidebar's own open/close button. This EXPAND
  // affordance is only for a dock used without it, on its 40px icon rail.
  const expandButton = (
    <AppTooltip content={t("nav.dock.expandSidebar")} side="right">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("nav.dock.expandSidebar")}
        disabled={!tabToRestore}
        onClick={() => { if (tabToRestore) setActiveTab(tabToRestore) }}
        className="mt-3"
      >
        <PanelLeftOpen className="h-3.5 w-3.5 rtl:-scale-x-100" />
      </Button>
    </AppTooltip>
  )

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 flex-1 select-none flex-col overflow-hidden">
      {/* One tree for both tab layouts, open or closed, so changing the
          preference never remounts the panel. */}
      <div className={cn("relative flex min-h-0 flex-1 overflow-hidden", showColumn ? "flex-row" : "flex-col")}>
        <div className={showColumn ? "flex h-full w-10 shrink-0 flex-col items-center" : "contents"}>
          {!isOpen && !dockStrip && expandButton}
          <TabRail
            tabs={visibleTabs}
            activeTab={shownTab}
            surfaceTab={surfaceTab}
            agentBadge={agentBadge}
            onTabClick={handleRailIconClick}
            orientation={showColumn ? "left" : "top"}
          />
        </div>
        {mountedTab && (
          <div
            data-slot="left-dock-panel"
            className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden", !isOpen && "hidden")}
          >
            {panels[mountedTab]}
          </div>
        )}
      </div>

      {/* Account stays at the dock root so it is present in every tab and even
          when collapsed. Help now shares AppShell's utility row with locale. */}
      <div
        className={cn(
          "shrink-0 border-t pt-2",
          isOpen ? "flex flex-col gap-1 px-2 pb-1" : "flex flex-col items-center gap-1 pb-1",
        )}
      >
        <div data-tour="account-switcher">
          <AccountSwitcher variant="sidebar" compact={!isOpen} />
        </div>
      </div>
    </div>
  )
}
