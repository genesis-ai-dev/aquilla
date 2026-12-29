import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { Link, useLocation } from "react-router-dom"
import { usePanelRef } from "react-resizable-panels"
import { PanelLeft, PanelLeftClose, PanelLeftOpen } from "lucide-react"
import { cn } from "@/lib/utils"
import { BrandContext } from "@/branding/use-brand"
import { useI18nOptional, useT } from "@/lib/i18n/I18nProvider"
import { LanguageSwitcher } from "@/lib/i18n/LanguageSwitcher"
import { HelpMenu } from "./HelpMenu"
import { EnvironmentDot, VersionTag } from "./VersionBadge"
import { BetaBadge } from "./BetaBadge"
import { ConnectivityStatusChip } from "./ConnectivityStatusChip"
import { NavHistoryControls } from "./NavHistoryControls"
import { ErrorBoundary } from "./ErrorBoundary"
import { DockStripContext, type DockStripValue } from "./dock-strip-context"
import { useNavHistory } from "@/context/NavHistoryContext"
import { AppTooltip } from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import { useIsDockPinned } from "@/hooks/useIsLgUp"
import { readSidebarOpen, useSidebarHeldOpen, writeSidebarOpen } from "@/lib/sidebar-open"
import { useDockRailPosition } from "@/hooks/useDockRailPosition"
import { useAppFrame } from "@/hooks/useAppFrame"
import { usePhoneTyping } from "@/hooks/usePhoneTyping"
import { useAppShellTitlebar } from "@/hooks/useAppShellTitlebar"
import { useMacTitlebarOverlay } from "@/hooks/useMacTitlebarOverlay"

export { useIsDockPinned, useIsLgUp } from "@/hooks/useIsLgUp"

// Project-wide z-index scale (Tailwind v4 dynamic):
//   (no z) — in-flow chrome (workspace header, status bar, sidebar). It sits
//            above main content physically via flex layout — adding z-index
//            would trap dropdowns inside the chrome's stacking context and
//            cause portal'd menus/tooltips to paint BEHIND the chrome.
//   z-10 — content stickies (table headers, sticky cells)
//   z-20 — in-content floats (action rails, expansion glyphs)
//   z-30 — fixed bottom action chips/bars (SelectionBar, AudioBulkProgressBanner)
//          that float over the editor. AI model download/load uses a toast.
//   z-40 — sticky app banners, popovers, menus,
//          dropdowns, tooltips, autocomplete
//   z-50 — modals, sheets, dialogs (+ their backdrops)
//   z-60 — toasts / transient notices that must beat everything
// Anything else is a bug. Don't reach for z-[999].

const DOCK_MIN_WIDTH = 200
const DOCK_MAX_WIDTH = 520
const DOCK_DEFAULT_WIDTH = 256
/** Organization pages' sidebar (w-56). */
const PAGE_SIDEBAR_WIDTH = 224
/** The tab column (LeftDock's `w-10`), for people who keep the tabs on the
 *  side. It comes on top of the panel's width and stays while the dock is
 *  closed. With the tabs across the top there is none, and a closed dock takes
 *  no room. Stored widths are always the panel's own, without the column. */
const DOCK_COLUMN_WIDTH = 40
/** q284 addition 1: how long the pointer rests on the button or the edge before the
 *  overlay slides out, and how long after leaving it before it goes back. */
const PEEK_OPEN_DELAY_MS = 250
const PEEK_CLOSE_DELAY_MS = 250

const VIDEO_STORAGE_KEY = "aquilla:video-height"
const VIDEO_DEFAULT_HEIGHT = 320
const VIDEO_MIN_HEIGHT = 120

function readStoredDockWidth(storageKey: string | undefined, fallback = DOCK_DEFAULT_WIDTH): number {
  if (!storageKey) return fallback
  try {
    const saved = localStorage.getItem(`left-dock-width:${storageKey}`)
    if (saved) {
      const n = parseInt(saved, 10)
      if (n >= DOCK_MIN_WIDTH && n <= DOCK_MAX_WIDTH) return n
    }
  } catch {
    // ignore
  }
  return fallback
}

function isInside(el: Element | null, at: { x: number; y: number } | null): boolean {
  if (!el || !at) return false
  const rect = el.getBoundingClientRect()
  return at.x >= rect.left && at.x <= rect.right && at.y >= rect.top && at.y <= rect.bottom
}

function writeStoredDockWidth(storageKey: string | undefined, width: number) {
  if (!storageKey) return
  try {
    localStorage.setItem(`left-dock-width:${storageKey}`, String(Math.round(width)))
  } catch {
    // ignore
  }
}

function readStoredVideoHeight(): number {
  try {
    const stored = localStorage.getItem(VIDEO_STORAGE_KEY)
    if (stored) {
      const n = parseInt(stored, 10)
      if (n >= VIDEO_MIN_HEIGHT) return n
    }
  } catch {
    // ignore
  }
  return VIDEO_DEFAULT_HEIGHT
}

function writeStoredVideoHeight(height: number) {
  try {
    localStorage.setItem(VIDEO_STORAGE_KEY, String(Math.round(height)))
  } catch {
    // ignore
  }
}

interface Props {
  /** AQU-308: The left dock (collapsible, resizable, multi-tab panel).
   * Replaces the old fixed-width `sidebar` prop. Width is owned by the
   * shadcn ResizablePanelGroup in this shell. */
  leftDock?: ReactNode
  /** Persist dock width per project (`left-dock-width:${key}`). */
  dockStorageKey?: string
  /** @deprecated Use `leftDock` for ProjectWorkspace. Other pages still use
   * this for OrgSidebar until they migrate. */
  sidebar?: ReactNode
  header: ReactNode
  statusBar: ReactNode
  /** Rendered on the chrome frame directly above the main content card
   *  (e.g. file tabs). Stays outside the card border/background. */
  aboveCard?: ReactNode
  beforeMain?: ReactNode
  /**
   * Optional top pane inside the content card (e.g. subtitle video), resized
   * vertically against `main` via shadcn Resizable.
   */
  resizableTop?: ReactNode
  main: ReactNode
  /**
   * Right-side editor drawers/sidebars. Each panel owns its own width via
   * `RightSidebarPanel` — AppShell only lays them out in a row.
   */
  aside?: ReactNode
  /**
   * Non-resizable right-edge chrome (e.g. collapsed Parallel Bibles tab).
   */
  asideEdge?: ReactNode
  /** Brand logo mark rendered at the top of the dock rail — passed here so
   * AppShell can stay the single source for the logo placement. */
  logoSlot?: ReactNode
  /** The project dock is closed (its owner keeps which tab it shows), and how
   *  to close or reopen it. Organization pages leave both out: the shell keeps
   *  their open state itself. */
  railCollapsed?: boolean
  onDockSnap?: (collapsed: boolean) => void
  /** Bump to open the dock from code (e.g. "open this extension in the side
   *  panel"): in a narrow window the dock lives in a sheet, so a tab change alone shows
   *  nothing. */
  dockOpenRequest?: number
}

export function AppShell({
  leftDock,
  dockStorageKey,
  sidebar,
  logoSlot,
  header,
  statusBar,
  aboveCard,
  beforeMain,
  resizableTop,
  main,
  aside,
  asideEdge,
  onDockSnap,
  railCollapsed,
  dockOpenRequest = 0,
}: Props) {
  const dockContent = leftDock ?? sidebar
  const useDockResize = Boolean(leftDock)
  // Route-keyed so a crash in one page's content doesn't stick around after
  // the user navigates elsewhere — a key change unmounts + remounts the
  // boundary, clearing its error state. Chrome (sidebar, header, status bar)
  // stays outside the boundary so navigation itself is never blocked by a
  // crash in the main content.
  const { pathname, search } = useLocation()
  // Optional read (not useBrand) — the shell is rendered by page tests that
  // don't mount BrandProvider; the logo link is chrome, not a hard dependency.
  const brand = useContext(BrandContext)
  // Same optional-read reasoning as `brand` above: AppShell is mounted by
  // ~20 page-level tests that don't wrap I18nProvider, so this reads null
  // there instead of throwing — the switcher just doesn't render.
  const i18n = useI18nOptional()
  const t = useT()
  const brandLogo = logoSlot ?? (brand ? (
    <Link
      to="/"
      aria-label={t("nav.homeLinkAria", { brand: brand.app.name })}
      className="flex w-fit min-w-0 cursor-default items-center gap-1.5 rounded-md p-1.5 hover:bg-accent/60"
    >
      <brand.logo.Mark className="h-6 w-6 shrink-0" aria-hidden />
      <span className="truncate text-sm font-semibold text-foreground">{brand.app.name}</span>
    </Link>
  ) : null)

  const dockPanelRef = usePanelRef()
  // Below 700px the sidebar leaves the page and opens as a sheet from a
  // PanelLeft control beside the breadcrumbs.
  const dockPinned = useIsDockPinned()
  const mobileNav = Boolean(dockContent) && !dockPinned
  const { position: railPosition } = useDockRailPosition()
  const columnMode = useDockResize && !mobileNav && railPosition === "left"
  const columnWidth = columnMode ? DOCK_COLUMN_WIDTH : 0
  /** The column width the panel was last sized for. */
  const sizedColumnRef = useRef(columnWidth)
  // The panel group takes new limits one commit after they change; sizing the
  // panel before that would clamp it to the old ones.
  const [limitsColumn, setLimitsColumn] = useState(columnWidth)
  useLayoutEffect(() => setLimitsColumn(columnWidth), [columnWidth])
  // Changing defaultSize re-registers the panel and ends an active drag.
  const [initialDockWidth] = useState(() => columnWidth + (railCollapsed ? 0 : readStoredDockWidth(dockStorageKey)))
  /** The dock's last reported width, to tell a reopening clamp from a drag. */
  const snappedState = useRef<boolean | null>(null)
  const dockSizeRef = useRef<number | null>(null)
  const [videoHeight] = useState(() => readStoredVideoHeight())
  const [pageSidebarOpen, setPageSidebarOpen] = useState(readSidebarOpen)
  const heldOpen = useSidebarHeldOpen()
  const setSidebarClosed = useCallback((closed: boolean) => {
    if (useDockResize) {
      onDockSnap?.(closed)
      return
    }
    setPageSidebarOpen(!closed)
    writeSidebarOpen(!closed)
  }, [useDockResize, onDockSnap])
  // Sam, Dec 22: one button opens the sidebar beside the page and closes it.
  // Closed, only that button is left, at the start of the top bar. With a
  // mouse, resting on it or on the far edge slides the sidebar out over the
  // page (q262 / q284). With the tabs in a column on the side, closed leaves
  // that column in the page, one click from any panel, and nothing slides out.
  const columnClosed = columnMode && Boolean(railCollapsed)
  const stripMode = Boolean(dockContent) && !mobileNav && !columnMode && (useDockResize ? Boolean(railCollapsed) : !pageSidebarOpen && !heldOpen)
  // The sidebar beside the page (open or closed): the history cluster sits in
  // the top bar beside the breadcrumbs instead of the logo row.
  const dockChrome = Boolean(dockContent) && !mobileNav
  const nav = useNavHistory()
  const [navOpen, setNavOpen] = useState(false)
  useEffect(() => {
    if (dockOpenRequest > 0 && mobileNav) setNavOpen(true)
  }, [dockOpenRequest, mobileNav])
  const openSidebarLabel = i18n?.t("nav.shell.openSidebar") ?? "Open sidebar"
  const navigationLabel = i18n?.t("nav.shell.navigation") ?? "Navigation"
  // macOS desktop: the top strip doubles as the window's title bar.
  const rtl = i18n?.dir === "rtl"
  const { insetSidebarRow, sidebarChromeProps, headerProps } = useAppShellTitlebar({
    mobileNav,
    rtl,
    // Closed, the header starts at the window's edge and clears the traffic
    // lights; the sidebar's own row does when it slides out.
    sidebarClosed: stripMode || columnClosed,
    closedColumnWidth: columnWidth,
  })
  const titlebar = useMacTitlebarOverlay()
  const headerClearsLights = titlebar.inset && !rtl
  // The closed column keeps the open/close button at its top, unless the
  // traffic lights are there: then it stands in the top bar just past them.
  // Either way it does not move when the sidebar opens or closes.
  const columnToggleInHeader = columnClosed && insetSidebarRow
  const resolvedLogo = insetSidebarRow || columnClosed ? null : brandLogo

  // ---- slide-out -------------------------------------------------------
  const [peekWanted, setPeekWanted] = useState(false)
  if (!stripMode && peekWanted) setPeekWanted(false)
  const peeking = stripMode && peekWanted
  // The panel is mounted the first time it is seen, open or slid out, and
  // then stays, so a search, a filter or a window opened from it (New voice,
  // recording) survives the sidebar sliding back or being closed.
  const [peekContent, setPeekContent] = useState(false)
  if ((peeking || !(stripMode || columnClosed)) && !peekContent) setPeekContent(true)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const expandRef = useRef<HTMLButtonElement | null>(null)
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pinRef = useRef<(() => void) | null>(null)
  /** Set by a press on the button, the edge or the overlay (React tree, so portalled
   *  menus opened from the overlay count as inside); read by the document. */
  const pressInsideRef = useRef(false)
  /** What a mouse can rest on to slide the sidebar out: its button and the
   *  page's far edge. */
  const buttonZoneRef = useRef<HTMLDivElement | null>(null)
  const edgeZoneRef = useRef<HTMLDivElement | null>(null)
  const inHotZone = (at: { x: number; y: number } | null) =>
    isInside(buttonZoneRef.current, at) || isInside(edgeZoneRef.current, at)
  const dockToggleRef = useRef<HTMLDivElement | null>(null)
  /** Where the mouse is, and what a press that began in the dock is doing. */
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const pressedInDockRef = useRef(false)
  const mouseDownRef = useRef(false)
  const pendingWidthRef = useRef<number | null>(null)
  /** The button or edge appeared under a pointer that was already there (Hide, a drag
   *  that closed the dock, Escape, picking a file). That is not someone
   *  resting on it: wait until the pointer has left it. */
  const heldBackRef = useRef(false)
  const clearPeekTimer = useCallback(() => {
    if (peekTimer.current) clearTimeout(peekTimer.current)
    peekTimer.current = null
  }, [])
  const schedulePeek = useCallback((open: boolean, delay: number) => {
    clearPeekTimer()
    if (delay <= 0) {
      setPeekWanted(open)
      return
    }
    peekTimer.current = setTimeout(() => {
      peekTimer.current = null
      setPeekWanted(open)
    }, delay)
  }, [clearPeekTimer])
  useEffect(() => clearPeekTimer, [clearPeekTimer])
  useEffect(() => {
    if (!stripMode) clearPeekTimer()
  }, [stripMode, clearPeekTimer])
  // Going back with focus inside (Escape, a press outside) would drop focus
  // to the page once the overlay is inert; hand it to Expand instead.
  // (Layout effect: before the browser's own focus fix-up for inert.)
  useLayoutEffect(() => {
    if (peeking || !stripMode) return
    if (overlayRef.current?.contains(document.activeElement)) expandRef.current?.focus()
  }, [peeking, stripMode])
  // Closed with the mouse still where the sidebar was: wait for it to leave
  // first. By width, since the button is only just moving to its spot.
  useLayoutEffect(() => {
    if (!stripMode || peeking) return
    const x = pointerRef.current?.x
    heldBackRef.current = x !== undefined && (rtl ? window.innerWidth - x : x) <= DOCK_MAX_WIDTH
    clearPeekTimer()
  }, [stripMode, peeking, rtl, clearPeekTimer])
  useEffect(() => {
    if (!dockChrome) return
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return
      pointerRef.current = { x: event.clientX, y: event.clientY }
      // By position: while the handle is dragged it is the target of every move.
      if (heldBackRef.current && !inHotZone(pointerRef.current)) heldBackRef.current = false
    }
    const onDown = (event: PointerEvent) => {
      mouseDownRef.current = true
      // A press on the edge starts a resize; do not slide out under it.
      if (!overlayRef.current?.contains(event.target as Node)) clearPeekTimer()
      if (event.pointerType !== "mouse") return
      pointerRef.current = { x: event.clientX, y: event.clientY }
      pressedInDockRef.current = Boolean(overlayRef.current?.contains(event.target as Node))
    }
    // A press or drag that began in the overlay keeps it out until it ends;
    // `dragend` because a native drag ends without a pointerup.
    const onUp = (event: MouseEvent) => {
      mouseDownRef.current = false
      if (pendingWidthRef.current !== null) {
        writeStoredDockWidth(dockStorageKey, pendingWidthRef.current)
        pendingWidthRef.current = null
      }
      // A drag let go over the edge (the one that closed the dock) is not
      // someone resting on it either.
      if (inHotZone({ x: event.clientX, y: event.clientY })) heldBackRef.current = true
      if (!pressedInDockRef.current) return
      pressedInDockRef.current = false
      if (!isInside(overlayRef.current, { x: event.clientX, y: event.clientY })) schedulePeek(false, PEEK_CLOSE_DELAY_MS)
    }
    document.addEventListener("pointermove", onMove, true)
    document.addEventListener("pointerdown", onDown, true)
    document.addEventListener("pointerup", onUp, true)
    document.addEventListener("dragend", onUp, true)
    // Out of the window (past its edge, onto another screen) it rests on
    // nothing, so coming back to the edge is a fresh hover.
    const onLeave = () => {
      pointerRef.current = null
      heldBackRef.current = false
    }
    document.documentElement.addEventListener("pointerleave", onLeave)
    return () => {
      document.documentElement.removeEventListener("pointerleave", onLeave)
      document.removeEventListener("pointermove", onMove, true)
      document.removeEventListener("pointerdown", onDown, true)
      document.removeEventListener("pointerup", onUp, true)
      document.removeEventListener("dragend", onUp, true)
    }
  }, [dockChrome, dockStorageKey, schedulePeek, clearPeekTimer])
  /** Leaving the overlay waits while someone is typing in it (the file
   *  filter), so a stray mouse does not snatch the text box away. */
  const typingInOverlay = () => {
    const el = document.activeElement as HTMLElement | null
    if (!el || !overlayRef.current?.contains(el)) return false
    return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA"
  }
  // Escape, or a press anywhere outside the button and the overlay (a tap on
  // touch screens), puts the overlay back at once.
  useEffect(() => {
    if (!peeking) return
    // The tap that opened the overlay marked itself inside; start clean.
    pressInsideRef.current = false
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      schedulePeek(false, 0)
    }
    // Listen in the capture phase, so a press the page stops from bubbling
    // (the editor does, under touch) still counts, and decide once the press
    // has gone through React, which marks presses inside (portalled menus
    // opened from the overlay included).
    let decide: ReturnType<typeof setTimeout> | null = null
    const onPointerDown = () => {
      if (decide) clearTimeout(decide)
      decide = setTimeout(() => {
        decide = null
        const inside = pressInsideRef.current
        pressInsideRef.current = false
        if (!inside) schedulePeek(false, 0)
      }, 0)
    }
    document.addEventListener("keydown", onKeyDown)
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => {
      if (decide) clearTimeout(decide)
      document.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("pointerdown", onPointerDown, true)
    }
  }, [peeking, schedulePeek])
  const markPressInside = useCallback(() => {
    pressInsideRef.current = true
  }, [])
  const focusToggleRef = useRef(false)
  const pinDock = useCallback(() => {
    clearPeekTimer()
    // The button just used is about to go; its place is taken by Hide.
    focusToggleRef.current = true
    if (pinRef.current) pinRef.current()
    else setSidebarClosed(false)
  }, [clearPeekTimer, setSidebarClosed])
  useLayoutEffect(() => {
    // Closed to the column (a drag, say) with focus in the panel, now hidden.
    const inPanel = columnClosed && overlayRef.current?.querySelector('[data-slot="left-dock-panel"]')?.contains(document.activeElement)
    if (stripMode || !(focusToggleRef.current || inPanel)) return
    focusToggleRef.current = false
    const toggle = columnToggleInHeader ? expandRef.current : dockToggleRef.current?.querySelector("button")
    toggle?.focus({ preventScroll: true })
  }, [stripMode, columnClosed, columnToggleInHeader])
  const hideDock = () => {
    // Closing to the column can move the button too (beside the traffic lights).
    focusToggleRef.current = columnMode
    setSidebarClosed(true)
  }
  const dockStripValue = useMemo<DockStripValue>(() => ({
    strip: stripMode,
    contentShown: (stripMode || columnClosed) && peekContent,
    setPin: (pin) => { pinRef.current = pin },
  }), [stripMode, columnClosed, peekContent])
  const overlayWidth = readStoredDockWidth(dockStorageKey)

  // A pick inside the sheet can navigate by query alone — choosing an Agent
  // conversation while already on /agent only changes ?conversation=. The
  // sheet is modal, so a URL change while it is open comes from a pick in it;
  // close on the query too. (Push vs replace can't be told apart here: App's
  // `<Routes location=…>` reports every navigation below it as POP.)
  useEffect(() => {
    setNavOpen(false)
    // Picking a file (or anything that navigates) in the overlay closes it.
    setPeekWanted(false)
  }, [pathname, search])

  // `html[data-app-frame]` while on screen: no document scroll, no title-bar band.
  useAppFrame()

  // Phones, while a translation box has focus (keyboard up): the header, the
  // file tabs and the status bar step aside and the frame fits the space
  // above the keyboard (see the hook). Back as soon as the box loses focus
  // or the keyboard closes.
  const frameRef = useRef<HTMLDivElement | null>(null)
  // The overlay is fixed to the window, the shell is not: a notice above the
  // shell pushes it down. Start the overlay where the shell starts, so it
  // leaves the notice readable and its button stays on the Expand spot.
  const [overlayTop, setOverlayTop] = useState(0)
  useLayoutEffect(() => {
    if (peeking) setOverlayTop(Math.max(0, Math.round(frameRef.current?.getBoundingClientRect().top ?? 0)))
  }, [peeking])
  const phoneTyping = usePhoneTyping(frameRef)

  useEffect(() => {
    if (dockPinned) setNavOpen(false)
  }, [dockPinned])

  // Keep the resizable dock panel in sync with tab collapse/expand.
  useEffect(() => {
    if (!useDockResize || mobileNav || limitsColumn !== columnWidth) return
    const panel = dockPanelRef.current
    if (!panel) return
    // Tabs moved between the top and the side: same panel, more or less column.
    const columnChanged = sizedColumnRef.current !== columnWidth
    sizedColumnRef.current = columnWidth
    if (snappedState.current === Boolean(railCollapsed)) {
      snappedState.current = null
      if (!columnChanged) return
    }
    panel.resize(columnWidth + (railCollapsed ? 0 : readStoredDockWidth(dockStorageKey)))
  }, [railCollapsed, useDockResize, dockStorageKey, dockPanelRef, mobileNav, columnWidth, limitsColumn])

  // Status / playback sit at the bottom of the MAIN column (not under `aside`)
  // so the transport/volume share the editor's right edge when drawers/sidebars
  // are open — instead of stretching under them and looking "escaped."
  const mainColumn = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <ErrorBoundary key={pathname} compact>
          {main}
        </ErrorBoundary>
      </div>
      {statusBar ? <div className={cn("shrink-0", phoneTyping && "hidden")}>{statusBar}</div> : null}
    </div>
  )

  const mainStack = (
    <main data-slot="app-shell-main" className="flex min-h-0 flex-1 overflow-hidden">
      {mainColumn}
      {aside}
      {asideEdge}
    </main>
  )

  const cardBody = resizableTop ? (
    <>
      {beforeMain}
      <ResizablePanelGroup orientation="vertical" className="min-h-0 flex-1">
        <ResizablePanel
          id="shell-top"
          defaultSize={videoHeight}
          minSize={VIDEO_MIN_HEIGHT}
          maxSize="70%"
          groupResizeBehavior="preserve-pixel-size"
          onResize={(size) => {
            if (size.inPixels >= VIDEO_MIN_HEIGHT) writeStoredVideoHeight(size.inPixels)
          }}
        >
          <div className="h-full min-h-0 overflow-hidden">{resizableTop}</div>
        </ResizablePanel>
        <ResizableHandle withHandle />
        <ResizablePanel id="shell-main" minSize="30%">
          {mainStack}
        </ResizablePanel>
      </ResizablePanelGroup>
    </>
  ) : (
    <>
      {beforeMain}
      {mainStack}
    </>
  )

  const expandLabel = i18n?.t("nav.dock.expandSidebar") ?? "Expand sidebar"
  const keepOpenLabel = i18n?.t("nav.dock.keepOpen") ?? "Keep sidebar open"
  // In the overlay, in the button's own spot: pins the sidebar open.
  const keepOpenButton = (
    <AppTooltip content={keepOpenLabel} side="bottom">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={keepOpenLabel}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={pinDock}
      >
        <PanelLeftOpen className="size-4 rtl:-scale-x-100" />
      </Button>
    </AppTooltip>
  )

  // Closed: opens the sidebar beside the page on its last panel.
  const expandButton = (
    <AppTooltip content={expandLabel} side="bottom">
      <Button
        ref={expandRef}
        type="button"
        variant="ghost"
        size="icon"
        aria-label={expandLabel}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={pinDock}
      >
        <PanelLeftOpen className="size-4 rtl:-scale-x-100" />
      </Button>
    </AppTooltip>
  )

  // Closing: the same button, in the same spot, while the sidebar is open.
  const hideLabel = i18n?.t("nav.dock.hidePanel") ?? "Hide sidebar panel"
  const hideButton = (
    <AppTooltip content={hideLabel} side="bottom">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={hideLabel}
        className="shrink-0 text-muted-foreground hover:text-foreground"
        onClick={hideDock}
      >
        <PanelLeftClose className="size-4 rtl:-scale-x-100" />
      </Button>
    </AppTooltip>
  )

  const hotZoneProps = {
    onPointerDownCapture: markPressInside,
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType === "mouse" && event.buttons === 0 && !heldBackRef.current) schedulePeek(true, PEEK_OPEN_DELAY_MS)
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType === "mouse") schedulePeek(false, PEEK_CLOSE_DELAY_MS)
    },
  }

  const asideEl = (
    <aside
      className={cn(
        "relative z-10 flex h-full min-h-0 min-w-0 shrink-0 flex-col overflow-hidden",
        // Org pages use a fixed-width sidebar; project workspace width is
        // owned by the Resizable panel below. In the mobile sheet the sheet
        // owns width, so the aside stretches to fill it.
        !leftDock && !mobileNav && "w-56",
        mobileNav && "w-full",
      )}
    >
      {(brandLogo || dockChrome) && (
        <div
          data-slot="app-shell-sidebar-chrome"
          {...sidebarChromeProps}
          style={columnClosed ? undefined : sidebarChromeProps.style}
          className={cn(
            // Align every chrome child on the same vertical midline — no fixed
            // height; natural content size with items-center.
            "flex shrink-0 items-center pt-2",
            dockChrome
              // The open/close button leads the row at x 28, its spot in the
              // top bar while the sidebar is closed, so it never moves.
              ? "justify-between ps-3 pe-2"
              : "justify-between px-2",
            // Centred over the column, and as tall closed (without the logo) as open.
            columnMode && "min-h-11 ps-1",
            columnClosed && "pe-1",
          )}
        >
          <div ref={dockToggleRef} className="flex min-w-0 items-center">
            {dockChrome && !columnToggleInHeader && (stripMode ? keepOpenButton : columnClosed ? expandButton : hideButton)}
            {resolvedLogo}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* Not beside the traffic lights, so the row fits a 200px dock. */}
            {!insetSidebarRow && !columnClosed && <BetaBadge />}
            {/* Beside the page, history lives in the top bar (q284). */}
            {!dockChrome && <NavHistoryControls orientation="horizontal" />}
          </div>
        </div>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{dockContent}</div>
      {/* AQU-1548: two footer rows — build label (AQU-1023), then connectivity
          + Help + localization — under the account row. The labelled Feedback
          button (AQU-1028) that used to lead the footer is gone; feedback is
          the last item in the Help menu again.
          AQU-1523's width rule survives that removal and still binds: the
          build label keeps a line to itself, because at the footer's 10px
          monospace it needs ~190px of the sidebar's 224px and anything sharing
          the row fits it down to "v0" (see the release row below). Help stays
          compact beside localization; the org-only Tour remains hidden in the
          project editor. Both sidebar layouts (org chrome and the project
          dock) render this same footer. */}
      <div
        data-slot="app-shell-sidebar-footer"
        className={cn(
          "flex shrink-0 flex-col gap-1 px-2 pb-2",
          columnClosed && "w-10 items-center px-0",
        )}
      >
        {/* The build label gets a line to itself. Nothing else can share it:
            at the footer's 10px monospace the label needs ~190px, and the
            sidebar's 224px leaves ~208px once the footer's own padding is
            taken — so a 68px Help+localization pair beside it starves the
            label however the row is justified. A preview walk measured
            exactly that, with the label fitted to 13px ("v0"). */}
        {/* No room for it in the closed column: the dot stands in for its data
            warning. It stays mounted so the floating label stands down. */}
        {columnClosed && <div className="flex h-4 items-center empty:hidden"><EnvironmentDot /></div>}
        <div
          data-slot="app-shell-sidebar-release-row"
          className={cn("flex min-w-0 max-w-full items-center", columnClosed && "hidden")}
        >
          <VersionTag />
        </div>
        <div
          data-slot="app-shell-sidebar-utility-row"
          className={cn(
            "flex items-center gap-2",
            "justify-between",
          )}
        >
          {/* Always-present left child: the chip renders null off the Tauri
              runtime (i.e. in every browser), and without a placeholder
              `justify-between` would drop Help and localization to the start
              edge instead of holding them at the end. Hidden in the closed
              column for the same reason as BetaBadge — no room for a text chip. */}
          <div className={cn("flex min-w-0 items-center", columnClosed && "hidden")}>
            <ConnectivityStatusChip />
          </div>
          <div
            className={cn(
              "flex shrink-0 items-center gap-1",
              // Two 32px controls do not fit side by side in the column.
              columnClosed && "flex-col",
            )}
          >
            <HelpMenu compact showTour={!useDockResize} />
            {i18n && (
              <LanguageSwitcher
                ariaLabel={i18n.t("language.switcher.chrome")}
              />
            )}
          </div>
        </div>
      </div>
    </aside>
  )

  const workspaceColumn = (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      {/* Every route gets the same fixed header band. File tabs are a
          separate row below it and must not move the breadcrumb baseline. */}
      <div
        data-slot="app-shell-header"
        {...headerProps}
        className={cn("flex h-[52px] min-h-[52px] shrink-0 items-center", phoneTyping && "hidden")}
      >
        {mobileNav ? (
          <div className="flex shrink-0 items-center ps-2" data-slot="app-shell-sidebar-trigger">
            <AppTooltip content={openSidebarLabel} side="bottom">
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={openSidebarLabel}
                aria-expanded={navOpen}
                onClick={() => setNavOpen(true)}
              >
                <PanelLeft className="rtl:-scale-x-100" />
              </Button>
            </AppTooltip>
          </div>
        ) : null}
        {stripMode ? (
          <div className={cn("flex shrink-0 items-center gap-2", !headerClearsLights && "ps-3")}>
            <div ref={buttonZoneRef} data-slot="app-shell-sidebar-button" className="flex" {...hotZoneProps}>
              {expandButton}
            </div>
            <EnvironmentDot />
          </div>
        ) : null}
        {columnToggleInHeader ? expandButton : null}
        {dockChrome && nav ? (
          <div data-slot="app-shell-header-history" className="flex shrink-0 items-center gap-1 ps-3">
            <NavHistoryControls orientation="horizontal" />
            <div aria-hidden className="ms-1 h-4 w-px bg-border" />
          </div>
        ) : null}
        {/* Org breadcrumbs keep `px-3` as the desktop header inset. When the
            sheet trigger owns that inset, pull most of it back so the title
            sits with the button — leave 4px (`-ms-2` vs `px-3`) so they
            don't kiss. */}
        <div
          data-slot="app-shell-header-body"
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col justify-center",
            mobileNav && "-ms-2",
          )}
        >
          {header}
        </div>
      </div>
      {aboveCard ? (
        <div className="mx-2 mb-2 flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className={cn("min-w-0 shrink-0 pb-1", phoneTyping && "hidden")}>{aboveCard}</div>
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
            {cardBody}
          </div>
        </div>
      ) : (
        // No top margin: the card's top edge should sit on the same baseline as
        // the org switcher (sidebar content starts right under the logo row).
        <div className="mx-2 mb-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background">
          {cardBody}
        </div>
      )}
    </div>
  )

  // One sidebar, mounted once: open it sits beside the page; closed, the same
  // element is the fixed overlay that slides out over it.
  const sidebarEl = (
    <div
      data-slot="app-shell-dock-sidebar"
      ref={overlayRef}
      data-peek={stripMode ? (peeking ? "open" : "closed") : undefined}
      inert={stripMode && !peeking ? true : undefined}
      onPointerDownCapture={stripMode ? markPressInside : undefined}
      onPointerEnter={stripMode ? (event) => {
        if (event.pointerType === "mouse") clearPeekTimer()
      } : undefined}
      onPointerLeave={stripMode ? (event) => {
        if (event.pointerType === "mouse" && !pressedInDockRef.current && !typingInOverlay()) schedulePeek(false, PEEK_CLOSE_DELAY_MS)
      } : undefined}
      className={cn(
        stripMode
          ? cn(
              "fixed inset-y-0 start-0 z-40 border-e border-border bg-sidebar",
              "shadow-[10px_0_28px_-6px_rgba(0,0,0,0.22)] dark:shadow-[16px_0_40px_rgba(0,0,0,0.85)]",
              // RTL: the overlay is on the right, so its shadow falls left.
              "rtl:shadow-[-10px_0_28px_-6px_rgba(0,0,0,0.22)] rtl:dark:shadow-[-16px_0_40px_rgba(0,0,0,0.85)]",
              "transition-[translate,visibility] duration-150 ease-out motion-reduce:transition-none",
              peeking ? "visible translate-x-0" : "invisible -translate-x-full rtl:translate-x-full",
            )
          : useDockResize ? "h-full w-full" : "h-full w-56 shrink-0",
      )}
      style={stripMode ? { width: useDockResize ? overlayWidth : PAGE_SIDEBAR_WIDTH, top: overlayTop } : undefined}
    >
      {asideEl}
    </div>
  )

  // Linear "frame + floating card" model: the sidebar and header share the
  // chrome base (bg-sidebar); the main workspace is a distinct, lighter card
  // inset on every side and fully rounded. Status / playback sit inside the
  // card's main column (alongside any right aside) so they stay aligned with
  // the editor shell on both edges.
  return (
    <DockStripContext.Provider value={dockStripValue}>
    <div
      ref={frameRef}
      data-phone-typing={phoneTyping ? "" : undefined}
      className={cn("flex h-screen min-w-0 overflow-hidden bg-sidebar", phoneTyping && "pt-2")}
    >
      {/* The page's far edge: exactly the gap beside the floating card, so it
          covers nothing. A mouse resting there slides the sidebar out. */}
      {stripMode ? (
        <div ref={edgeZoneRef} data-slot="app-shell-sidebar-edge" aria-hidden className="fixed inset-y-0 start-0 z-30 w-2" {...hotZoneProps} />
      ) : null}
      {useDockResize && !mobileNav ? (
        <ResizablePanelGroup orientation="horizontal" className="h-full w-full">
          <ResizablePanel
            id="shell-dock"
            panelRef={dockPanelRef}
            defaultSize={initialDockWidth}
            collapsible
            collapsedSize={columnWidth}
            minSize={columnWidth + DOCK_MIN_WIDTH}
            maxSize={columnWidth + DOCK_MAX_WIDTH}
            groupResizeBehavior="preserve-pixel-size"
            onResize={(size) => {
              // The tabs just moved to or from the side: this is the old size
              // under the new limits, until the effect above sizes the panel.
              if (sizedColumnRef.current !== columnWidth) {
                dockSizeRef.current = size.inPixels
                return
              }
              // Reopening from the rail, the panel is first clamped up to its
              // minimum before the effect above restores the stored width.
              // That clamp is not a choice: storing it would reopen the panel
              // at 200 px every time.
              const closed = Math.round(size.inPixels) <= columnWidth
              if (dockSizeRef.current !== null && closed !== Boolean(railCollapsed) && snappedState.current !== closed) {
                snappedState.current = closed
                onDockSnap?.(closed)
              }
              if (closed) pendingWidthRef.current = null
              const fromRail = Math.round(dockSizeRef.current ?? 0) <= columnWidth
              dockSizeRef.current = size.inPixels
              const panelWidth = size.inPixels - columnWidth
              if (!railCollapsed && !fromRail && panelWidth >= DOCK_MIN_WIDTH) {
                // While dragging, wait for the release: a drag that ends up
                // closing the dock passes through its minimum on the way.
                if (mouseDownRef.current) pendingWidthRef.current = panelWidth
                else writeStoredDockWidth(dockStorageKey, panelWidth)
              }
            }}
          >
            {sidebarEl}
          </ResizablePanel>
          {/* The library finds its handle by pointer position over the whole
              group, overlay included: off while the overlay is out, or a press
              on the overlay near the edge would start a resize. */}
          <ResizableHandle disabled={peeking} />
          <ResizablePanel id="shell-workspace" minSize="40%">
            {workspaceColumn}
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <>
          {mobileNav ? null : sidebarEl}
          {workspaceColumn}
          {mobileNav ? (
            <Sheet open={navOpen} onOpenChange={setNavOpen}>
              <SheetContent
                side="start"
                showCloseButton={false}
                className={cn(
                  "gap-0 bg-sidebar p-0",
                  useDockResize
                    ? "data-[side=left]:w-64 data-[side=left]:sm:max-w-64 data-[side=right]:w-64 data-[side=right]:sm:max-w-64"
                    : "data-[side=left]:w-56 data-[side=left]:sm:max-w-56 data-[side=right]:w-56 data-[side=right]:sm:max-w-56",
                )}
              >
                <SheetHeader className="sr-only">
                  <SheetTitle>{navigationLabel}</SheetTitle>
                </SheetHeader>
                {asideEl}
              </SheetContent>
            </Sheet>
          ) : null}
        </>
      )}
    </div>
    </DockStripContext.Provider>
  )
}
