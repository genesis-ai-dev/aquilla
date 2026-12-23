import { useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"

import { cn } from "@/lib/utils"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import { useT } from "@/lib/i18n/I18nProvider"

/** A label that already ends in dots ("Loading…") must not get them twice. */
const withoutDots = (label: string) => label.replace(/\s*(…|\.{3})\s*$/, "")

/**
 * The loading line: "Loading project… ▌". Every loading state draws this one,
 * at one size, and a page draws it 24px in from the top-left of the main card.
 * Opening a project goes through several of them (the route's code, the
 * project, the file): same corner, same size, only the words change. The
 * corner itself moves once, when the file's tabs and wider sidebar arrive.
 */
function LoadingLine({ label, detail, className }: { label: string; detail?: ReactNode; className?: string }) {
  return (
    <div data-slot="loading-line" className={cn("p-6 text-sm text-muted-foreground", className)}>
      <span className="inline-flex items-center gap-1.5">
        <span>{withoutDots(label)}…{detail}</span>
        <LoadingCursor />
      </span>
    </div>
  )
}

type LoadingTemplateProps = Omit<React.ComponentProps<"div">, "children"> & {
  label?: string
  statusDetail?: ReactNode
  /** Only for a region whose container already insets its content: "p-0". */
  lineClassName?: string
}

/**
 * Container-safe loading boundary for first-data transitions: the loading line
 * at the top of the region, and one concise live status for assistive
 * technology. No pill, no scrim.
 */
function LoadingTemplate({
  label: labelProp,
  className,
  statusDetail,
  lineClassName,
  ...props
}: LoadingTemplateProps) {
  const t = useT()
  const label = labelProp ?? t("common.loadingSpinner")
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={withoutDots(label)}
      aria-live="polite"
      className={cn("w-full overflow-hidden", className)}
      {...props}
    >
      <div inert aria-hidden="true" className="pointer-events-none select-none">
        <LoadingLine label={label} detail={statusDetail} className={lineClassName} />
      </div>
    </div>
  )
}

/** Where the main card is, for a layer that has to sit exactly over it. */
function mainCardRect(): { top: number; left: number; width: number; height: number } | null {
  const rect = document.querySelector("[data-slot='app-shell-main']")?.getBoundingClientRect()
  if (!rect || rect.width === 0) return null
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
}

/**
 * Viewport-blocking overlay for in-flight route transitions (AQU-737).
 *
 * This overlay portals to <body> and swallows pointer input for the whole
 * display area, so no other control can be activated while the destination
 * chunk/data loads. Render it only while the transition is actually pending;
 * it carries no timer of its own.
 *
 * What it shows: the main card emptied, with the loading line where the next
 * screen will draw its own. The sidebar and header stay as they are. The line
 * is never printed over the page being left. The input block starts at once;
 * the emptied card fades in a moment later, so a fast open does not flash it.
 */
function BlockingLoadingOverlay({
  label: labelProp,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  label?: string
}) {
  const t = useT()
  const label = labelProp ?? t("common.loadingSpinner")
  const ref = useRef<HTMLDivElement>(null)
  const [card, setCard] = useState(mainCardRect)
  useEffect(() => {
    // The card itself is watched too: a window resize that hides the sidebar
    // reaches here before the shell has moved the card.
    const measure = () => setCard(mainCardRect())
    window.addEventListener("resize", measure)
    const main = document.querySelector("[data-slot='app-shell-main']")
    const observer = main && typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null
    if (main) observer?.observe(main)
    return () => {
      window.removeEventListener("resize", measure)
      observer?.disconnect()
    }
  }, [])
  // AQU-1332: pointer input is already swallowed by the scrim, but keyboard
  // focus, screen readers, and DOM-driven agents could still reach every
  // control on the source screen React keeps mounted during the transition —
  // a page full of live-looking controls that do nothing. Make the rest of
  // <body> inert for the overlay's lifetime so every input path sees the
  // same thing: one busy status and nothing else to act on.
  useEffect(() => {
    const own = ref.current
    const made: Element[] = []
    for (const el of Array.from(document.body.children)) {
      if (el === own || el.hasAttribute("inert")) continue
      el.setAttribute("inert", "")
      made.push(el)
    }
    return () => {
      for (const el of made) el.removeAttribute("inert")
    }
  }, [])
  return createPortal(
    <div
      ref={ref}
      role="status"
      aria-busy="true"
      aria-label={label}
      aria-live="polite"
      className={cn("fixed inset-0 z-50", className)}
      {...props}
    >
      <div
        className={cn("absolute overflow-hidden bg-background animate-loading-cover", card ? "rounded-xl" : "inset-0")}
        style={card ?? undefined}
      >
        <LoadingLine label={label} />
      </div>
    </div>,
    document.body,
  )
}

/**
 * Full-screen loading boundary for route/chunk transitions.
 *
 * When a route cannot supply a destination template, the neutral shell avoids
 * a blank screen without guessing at labels or values.
 */
function LoadingOverlay({
  label,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  label?: string
}) {
  const t = useT()
  const text = label ?? t("common.loading")
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={withoutDots(text)}
      aria-live="polite"
      className={cn("h-full min-h-screen w-full overflow-hidden", className)}
      {...props}
    >
      <NeutralLoadingTemplate label={text} />
    </div>
  )
}

/**
 * Neutral major-panel fallback for lazily loaded workspace surfaces. It
 * communicates shape and activity without fabricating route-specific data.
 */
function LoadingPanel({
  label,
  className,
  ...props
}: LoadingTemplateProps) {
  const t = useT()
  return <LoadingTemplate label={label ?? t("common.loading")} className={cn("h-full min-h-64", className)} {...props} />
}

/**
 * Route-agnostic fallback for lazy chunks: the app's empty frame, with the
 * loading line in its card. The sidebar and header are left blank, because what
 * belongs there is the route's and must not be invented while its module or
 * data is unresolved.
 */
function NeutralLoadingTemplate({ label }: { label: string }) {
  return (
    <div data-testid="loading-neutral-template" inert aria-hidden="true" className="flex min-h-screen select-none bg-sidebar">
      <aside className="hidden w-56 shrink-0 sm:block" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="h-[52px] shrink-0" />
        {/* Same insets as AppShell's main card (no top margin), so the card
            does not drop 8px when the real shell replaces this one. */}
        <div className="mx-2 mb-2 min-h-0 flex-1 rounded-xl border bg-background">
          <LoadingLine label={label} />
        </div>
      </div>
    </div>
  )
}

export { BlockingLoadingOverlay, LoadingLine, LoadingOverlay, LoadingPanel, LoadingTemplate }
