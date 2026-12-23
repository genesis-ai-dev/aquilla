// Target-duration progress bar. Green while comfortably inside the target
// window, yellow in the last 500ms approaching the target, red past it.
// Used for subtitle cells that carry cue startTime/endTime. Cells without a
// target duration hit the elapsed-only fallback elsewhere.

import type { CSSProperties } from "react"
import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { RECORDING_OK_GREEN } from "@/lib/timeline/track-colors"

interface Props {
  elapsedMs: number
  /** Target duration in seconds (endTime − startTime). */
  targetSec: number
  /** Extra headroom past the target shown before the bar pins to 100%. */
  overrunHeadroomSec?: number
  className?: string
}

function formatTime(ms: number): string {
  const totalMs = Math.max(0, Math.round(ms))
  const s = Math.floor(totalMs / 1000)
  const m = Math.floor(s / 60)
  const ss = String(s % 60).padStart(2, "0")
  const tenths = Math.floor((totalMs % 1000) / 100)
  return `${m}:${ss}.${tenths}`
}

export function DurationBar({ elapsedMs, targetSec, overrunHeadroomSec = 1.5, className }: Props) {
  const t = useT()
  const format = useFormat()
  const elapsedSec = elapsedMs / 1000
  const axisSec = targetSec + overrunHeadroomSec
  const pct = Math.min(100, (elapsedSec / axisSec) * 100)
  const targetPct = (targetSec / axisSec) * 100

  const state: "good" | "warn" | "over" =
    elapsedSec > targetSec
      ? "over"
      : elapsedSec > targetSec - 0.5
        ? "warn"
        : "good"

  // Sam, Oct 28: the green backed off blue "just like a hair", with the
  // timeline's green track (AQU-2235) — its hue at emerald-500's own
  // lightness and chroma, where emerald-500's 162.5 read slightly teal. One
  // custom property carries it, so the window's tint and the fill can't drift.
  const fillClass =
    state === "over" ? "bg-red-500" : state === "warn" ? "bg-amber-400" : "bg-[color:var(--rec-ok)]"

  return (
    <div
      data-testid="rec-duration"
      className={cn("space-y-1", className)}
      style={{ "--rec-ok": RECORDING_OK_GREEN } as CSSProperties}
    >
      <div className="relative h-2 w-full overflow-hidden rounded-full bg-muted">
        {/* Target-window shading up to the target mark */}
        <div
          data-testid="rec-duration-window"
          className="absolute inset-y-0 left-0 bg-[color:color-mix(in_oklab,var(--rec-ok)_10%,transparent)]"
          style={{ width: `${targetPct}%` }}
        />
        {/* Fill */}
        <div
          data-testid="rec-duration-fill"
          className={cn("absolute inset-y-0 left-0 rounded-full transition-[width,background-color] duration-100 ease-out", fillClass)}
          style={{ width: `${pct}%` }}
        />
        {/* Target tick */}
        <div
          className="absolute inset-y-0 w-px bg-foreground/40"
          style={{ left: `${targetPct}%` }}
          aria-hidden="true"
        />
      </div>
      <div className="flex items-center justify-between text-xs tabular-nums text-muted-foreground">
        <span className={cn(state === "over" && "font-medium text-red-500")}>
          {formatTime(elapsedMs)}
        </span>
        {/* HOW FAR OVER, so nobody has to subtract two timecodes in their head
            while a take is running (Sam, 2026-08-26). Only past the window: a
            take that is going fine has nothing to say here, and a third number
            on a row this small would be read every time for no reason.

            It appears exactly when the bar turns red, so the colour and the
            number always agree — and it needs no separate idle case, because
            an un-started take is never over its window. */}
        {/* RIGHT-JUSTIFIED, NOT CENTRED (Sam, 2026-08-27). With three flat
            children a `justify-between` row puts the middle one wherever the
            other two leave it, so the difference drifted around under the bar
            as the digits changed. Grouping it with the target label makes the
            row two children again — running time left, the target and how far
            past it right — so the number has a fixed edge to sit against.

            The red stays on the difference itself rather than moving to this
            wrapper: it is the thing that turns red, and the elapsed time beside
            it reddens on its own. */}
        <span className="flex items-center gap-2">
          {/* i18n-exempt "over" is this bar's own state tag, not copy */}
          {state === "over" && (
            <span data-testid="rec-overrun-by" className="font-medium text-red-500">
              {t("workspace.durationBar.overBy", { seconds: format.number(elapsedSec - targetSec, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
            </span>
          )}
          <span>{t("workspace.durationBar.targetLabel", { time: formatTime(targetSec * 1000) })}</span>
        </span>
      </div>
    </div>
  )
}
