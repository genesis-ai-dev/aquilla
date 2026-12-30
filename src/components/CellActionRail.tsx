// Floating action rail for the cell row. Quiet by default — slides out from
// the row's right edge on hover/focus/tap-select with the same bouncy spring
// the codex-editor desktop sparkle popout uses.
//
// Visibility is driven by the parent (it already owns hover, focus, and
// "selected" state for the row). This file is intentionally just chrome:
// RailButton (one rail icon) + CellActionRail (the container with chevron).

import { ChevronDown, MoreHorizontal } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useT } from "@/lib/i18n/I18nProvider"

// Bouncy spring matches the reference popout, slightly tamed for desktop.
// Original: cubic-bezier(.68,-0.75,.27,1.75)
const SPRING = "cubic-bezier(.68,-0.55,.32,1.45)"

/** Notification-dot tones, shared by RailButton and the `⋯` trigger (AQU-200). */
const DOT_CLASS = {
  amber: "bg-amber-500",
  red: "bg-red-500",
  primary: "bg-primary",
  emerald: "bg-emerald-500",
} as const

type DotTone = keyof typeof DOT_CLASS

interface RailButtonProps {
  icon: React.ReactNode
  tooltip: string
  onClick?: () => void
  disabled?: boolean
  /** Tiny notification dot on the button. Use sparingly. */
  dot?: DotTone
  /** Indicates this button is in a transient busy state. */
  pulsing?: boolean
  /** Override the default muted tone (e.g. open-comments uses primary). */
  toneClass?: string
  onMouseDown?: (e: React.MouseEvent) => void
  onMouseEnter?: () => void
}

export function RailButton({
  icon, tooltip, onClick, disabled, dot, pulsing, toneClass,
  onMouseDown, onMouseEnter,
}: RailButtonProps) {
  const dotColor = dot ? DOT_CLASS[dot] : null

  return (
    <div className="relative">
      {/* AQU-755: AppTooltip (not native `title`) so the tooltip surfaces on
          keyboard focus as well as hover. `data-tooltip` stays as the e2e/test
          hook; AppTooltip strips `title` so nothing double-renders. */}
      <AppTooltip content={tooltip}>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          data-tooltip={tooltip}
          onClick={(e) => { e.stopPropagation(); if (!disabled) onClick?.() }}
          onMouseDown={onMouseDown}
          onMouseEnter={onMouseEnter}
          disabled={disabled}
          aria-label={tooltip}
          className={cn(
            // Touch screens (phones and tablets): a fingertip-sized button; mouse unchanged.
            "pointer-coarse:size-8",
            disabled
              ? "text-muted-foreground/30"
              : toneClass ?? "text-muted-foreground/70 hover:text-foreground",
            pulsing && "animate-pulse",
          )}
        >
          {icon}
        </Button>
      </AppTooltip>
      {dotColor && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute end-0.5 top-0.5 size-1.5 rounded-full ring-2 ring-background",
            dotColor,
          )}
        />
      )}
    </div>
  )
}

interface CellActionRailProps {
  /** Drives visibility of the spring-out portion of the rail. Parent computes
   *  this from row hover OR focus-within OR tap-selected. */
  revealed: boolean
  expanded: boolean
  onToggleExpanded: () => void
  /** Faint chevron persists when not revealed so the affordance is always
   *  discoverable even without hovering. */
  alwaysShowChevron?: boolean
  /** Hide the details toggle when the surrounding surface has no expansion panel. */
  showDetailsToggle?: boolean
  /** Tiny dot on the chevron — set when something inside the expansion needs
   *  attention (stale BT, transcript mismatch, unresolved infraction). */
  expansionAttentionDot?: DotTone | null
  /**
   * AQU-200: the only actions that stay visible as direct buttons. Everything
   * passed as `children` collapses behind the single `⋯` overflow beside them.
   */
  primary?: React.ReactNode
  /** AQU-200: `⋯` open state, lifted so the row can pin the rail while it is
   *  open (the popup portals out of the rail, so focus-capture can't see it). */
  overflowOpen?: boolean
  onOverflowOpenChange?: (open: boolean) => void
  /** AQU-200: dot on the `⋯` trigger, carrying the at-a-glance signal of
   *  whatever it now hides (unread comments, an existing take). */
  overflowAttentionDot?: DotTone | null
  /** Accessible name for the `⋯` trigger. */
  overflowLabel?: string
  children: React.ReactNode
}

/**
 * Horizontal rail rendered at the row's right edge. The chevron is anchored;
 * `primary` and the `⋯` overflow spring/fade into view when `revealed` flips
 * true, and the lower-frequency actions live inside the overflow (AQU-200).
 */
export function CellActionRail({
  revealed, expanded, onToggleExpanded,
  alwaysShowChevron, showDetailsToggle = true, expansionAttentionDot,
  primary, overflowOpen = false, onOverflowOpenChange,
  overflowAttentionDot, overflowLabel = "More actions", children,
}: CellActionRailProps) {
  const t = useT()
  const mountActions = revealed || expanded || overflowOpen || import.meta.env.MODE === "test"

  return (
    <div
      data-slot="cell-action-rail"
      data-revealed={revealed ? "true" : "false"}
      className={cn(
        // Match icon-xs Button radius so nested padding reads even.
        "flex items-center justify-end rounded-[min(var(--radius-md),10px)] p-0.5",
        // Filled surface only when revealed, so the rail reads as a distinct
        // cluster off the cell surface instead of competing with text.
        revealed && "bg-card",
      )}
      style={{ transition: "background-color 200ms ease-out, box-shadow 200ms ease-out" }}
    >
      <div
        className="flex items-center"
        style={{
          opacity: revealed ? 1 : 0,
          // Scale only — no translate. A translate moves the button's hit-box
          // during the reveal transition, which races mouse/Playwright clicks
          // (the click coord is computed pre-reveal and the button slides out
          // from underneath the cursor mid-transition).
          transform: revealed ? "scale(1)" : "scale(0.85)",
          transformOrigin: "right center",
          transition: `opacity 180ms ease-out, transform 220ms ${SPRING}`,
          pointerEvents: revealed ? "auto" : "none",
        }}
      >
        {mountActions ? primary : null}
      </div>
      {/* Keep the menu discoverable without hover, including on touch and
          through the accessibility tree. Its contents still mount on open. */}
      {/* AQU-200: one `⋯` in place of the five-to-seven buttons that used to
          sit here. The popup mounts the SAME action nodes, so every
          conditional gate (record-only-when-supported, play-only-with-audio,
          …) still decides whether its button exists at all — the overflow
          only decides where it is drawn. */}
      {children != null && (
        <Popover open={overflowOpen} onOpenChange={(open) => onOverflowOpenChange?.(open)}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-tooltip={overflowLabel}
                data-slot="cell-action-rail-overflow"
                aria-label={overflowLabel}
                onClick={(e) => e.stopPropagation()}
                // AQU-2173: the rail is chrome — it must not take the caret
                // off the cell the user is editing. Without this the browser
                // moves focus to the `⋯` on mouse-down, which drops the text
                // selection (and with it the footnote anchor) before any
                // action inside the menu gets to run. Keyboard focus is
                // unaffected: Tab still lands here and Enter/Space still open
                // the menu.
                onMouseDown={(e) => e.preventDefault()}
                className="relative text-muted-foreground/70 hover:text-foreground pointer-coarse:size-8"
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
                {overflowAttentionDot && (
                  <span
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute end-0.5 top-0.5 size-1.5 rounded-full ring-2 ring-background",
                      DOT_CLASS[overflowAttentionDot],
                    )}
                  />
                )}
              </Button>
            }
          />
          {/* Override the popover default (fixed-width vertical stack): this
              is the rail's own button cluster, just relocated. */}
          <PopoverContent
            align="end"
            side="bottom"
            className="w-auto flex-row items-center gap-0 p-1"
            // AQU-2173: this popup is the rail's own button cluster, not a
            // dialog — pulling focus into it on a mouse open would blur the
            // cell editor and drop the selection the actions inside act on.
            // A keyboard open still focuses the first item, or the menu would
            // be unreachable from the `⋯`.
            initialFocus={(openType) => openType === "keyboard"}
          >
            {children}
          </PopoverContent>
        </Popover>
      )}
      {showDetailsToggle && (
        <div
          className={cn(
            "transition-opacity duration-150",
            revealed
              ? "opacity-100"
              : alwaysShowChevron
                ? "opacity-30 hover:opacity-100"
                : "pointer-events-none opacity-0",
          )}
        >
          <RailButton
            icon={
              <ChevronDown
                className="h-3.5 w-3.5"
                style={{
                  transform: expanded ? "rotate(180deg)" : "rotate(0deg)",
                }}
              />
            }
            tooltip={expanded ? t("editor.cell.closeDetails") : t("editor.cell.openDetails")}
            onClick={onToggleExpanded}
            dot={expansionAttentionDot ?? undefined}
            toneClass={expanded
              ? "bg-card text-foreground"
              : "text-muted-foreground/70 hover:text-foreground"}
          />
        </div>
      )}
    </div>
  )
}

/** Returns true if the click target is something the user is meaningfully
 *  interacting with (button, link, input, contentEditable). Used to decide
 *  whether a click on the row should toggle "selected" or pass through. */
export function isInteractiveTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  return Boolean(
    el.closest(
      "button, a, input, textarea, [contenteditable=true], [role='button'], [role='tab']",
    ),
  )
}
