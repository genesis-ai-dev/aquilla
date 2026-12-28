// The Station's transport row and what hangs off it (AQU-2327, spec items
// 24–29, 31–32): Play, the listening speed, the time, zoom, Start / End / the
// kept length (click to type), the typing help row, the zoom scroll bar and
// the quiet hint.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { Pause, Play, Repeat, Spline, ZoomIn, ZoomOut } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { envelopePathD } from "@/lib/audio/waveform-shape"
import { viewPeaks } from "@/lib/station/render"
import { formatSampleNumber, formatStationTimeMs, readsMs, sliderOf, snapStep, spanAtSlider, spanReading, ZOOM_KEY_STEP } from "@/lib/station/zoom"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useT } from "@/lib/i18n/I18nProvider"
import { clampTrim } from "@/lib/station/edit-list"
import { formatStationLength, formatStationTime, parseStationTime } from "@/lib/station/time"
import { isApplePlatform } from "@/lib/platform"
import { cn } from "@/lib/utils"
import { isRange, SPEEDS, type StationEditor } from "./useStationEditor"

/**
 * Item 32, AQU-2670 (board 84 D): under the lane while zoomed, the whole
 * take's waveform with the visible span boxed. Drag it (one finger on an
 * iPad) or click to move the view. Drawn from the coarsest peaks, so it costs
 * next to nothing.
 */
export function StationOverview({ ed, trackVars }: { ed: StationEditor; trackVars?: Record<string, string> }) {
  const t = useT()
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const { w, va, whole } = ed.view
  const bins = 160
  const peaks = useMemo(
    () => (ed.pcm && !whole ? viewPeaks(ed.placed, ed.lookup, 0, ed.length, bins, ed.pcm.peak, ed.clip) : null),
    [ed.pcm, ed.placed, ed.lookup, ed.length, ed.clip, whole],
  )
  const drag = useRef<{ grab: number } | null>(null)
  if (whole) return null
  const max = Math.max(0, ed.length - w)
  const timeAt = (clientX: number) => {
    const r = box?.getBoundingClientRect()
    if (!r || r.width <= 0) return 0
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * ed.length
  }
  const a = (va / ed.length) * 100
  const width = (w / ed.length) * 100
  return (
    <div dir="ltr" className="shrink-0 px-3 pt-2">
      <div
        ref={setBox}
        role="slider"
        tabIndex={0}
        data-testid="station-overview"
        aria-label={t("editor.station.scroll")}
        title={t("editor.station.overviewTip")}
        aria-valuemin={0}
        aria-valuemax={Math.round(max * 1000)}
        aria-valuenow={Math.round(va * 1000)}
        aria-valuetext={formatStationTime(va)}
        style={trackVars as CSSProperties}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.preventDefault()
          e.currentTarget.setPointerCapture?.(e.pointerId)
          const at = timeAt(e.clientX)
          // Inside the box: it is carried from where it was taken; outside, it centres there.
          const grab = at >= va && at <= va + w ? at - va : w / 2
          drag.current = { grab }
          ed.setViewStart(Math.max(0, Math.min(max, at - grab)))
        }}
        onPointerMove={(e) => {
          if (!drag.current) return
          ed.setViewStart(Math.max(0, Math.min(max, timeAt(e.clientX) - drag.current.grab)))
        }}
        onPointerUp={(e) => {
          drag.current = null
          e.currentTarget.releasePointerCapture?.(e.pointerId)
        }}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
          e.preventDefault()
          e.stopPropagation()
          const by = (e.key === "ArrowLeft" ? -1 : 1) * w * (e.shiftKey ? 0.5 : 0.1)
          ed.setViewStart(Math.max(0, Math.min(max, va + by)))
        }}
        className="relative h-[18px] cursor-pointer touch-none overflow-hidden rounded-[4px] bg-[var(--tl-track-ground,var(--muted))] outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
      >
        {peaks ? (
          <svg aria-hidden viewBox={`0 0 ${bins} 18`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
            <path d={envelopePathD(peaks, 18)} className="fill-[var(--tl-track-wave,var(--muted-foreground))] opacity-45" />
          </svg>
        ) : null}
        <span
          aria-hidden
          className="pointer-events-none absolute top-0 bottom-0 rounded-[3px] border-[1.5px] border-sky-700 bg-sky-500/20 dark:border-sky-400"
          style={{ left: `${a}%`, width: `max(3px, ${width}%)` }}
        />
      </div>
    </div>
  )
}

/**
 * AQU-2670 (board 84 B): the zoom control, in the stepper's place: a slider
 * between a zoom-out and a zoom-in glyph on the gestures' own exponential
 * scale, the span it shows ("6.58 s", "400 ms", "48 samples"), and Fit. The
 * gestures (pinch, ⌘ or Ctrl + scroll over the waveform) stay the main way.
 * Board 84 G: "Snap off" once dragged times land exactly where dropped.
 */
function StationZoom({ ed }: { ed: StationEditor }) {
  const t = useT()
  const { w, minW, maxW, whole, rate, laneWidth } = ed.view
  const reading = spanReading(w, rate)
  const span =
    reading.unit === "samples"
      ? t("editor.station.zoomSamples", { n: reading.value })
      : reading.unit === "ms"
        ? t("editor.station.zoomMs", { n: reading.value })
        : t("editor.station.zoomSec", { n: reading.value })
  const zoomAt = (pos: number) => {
    const mid = ed.view.va + w / 2
    ed.zoomTo(spanAtSlider(pos, minW, maxW), mid, 0.5)
  }
  return (
    <span data-testid="station-zoom" className="ms-2.5 inline-flex items-center gap-1.5">
      <button
        type="button"
        aria-label={t("editor.station.zoomOut")}
        title={t("editor.station.zoomOut")}
        disabled={whole}
        onClick={() => ed.zoomBy(1 / ZOOM_KEY_STEP)}
        className="inline-flex text-muted-foreground hover:text-foreground disabled:opacity-40"
      >
        <ZoomOut className="size-[13px]" />
      </button>
      {/* The slider fills its box (w-full wins over a width class on it),
          so the box carries board 84's 84 px. */}
      <span className="inline-flex w-[84px] shrink-0">
      <Slider
        data-testid="station-zoom-slider"
        aria-label={t("editor.station.zoomSlider")}
        title={t("editor.station.zoomSliderTip", { mod: isApplePlatform() ? "⌘" : "Ctrl" })}
        min={0}
        max={1000}
        step={1}
        value={[Math.round(sliderOf(w, minW, maxW) * 1000)]}
        onValueChange={(next) => zoomAt((Array.isArray(next) ? next[0] : next) / 1000)}
        className="w-full"
      />
      </span>
      <button
        type="button"
        aria-label={t("editor.station.zoomIn")}
        title={t("editor.station.zoomIn")}
        disabled={w <= minW + 1e-12}
        onClick={() => ed.zoomBy(ZOOM_KEY_STEP)}
        className="inline-flex text-muted-foreground hover:text-foreground disabled:opacity-40"
      >
        <ZoomIn className="size-[13px]" />
      </button>
      <span data-testid="station-zoom-span" className="min-w-16 font-mono text-[11px] text-foreground/80">
        {span}
      </span>
      <button
        type="button"
        data-testid="station-zoom-fit"
        title={t("editor.station.zoomFitTip")}
        disabled={whole}
        onClick={ed.fit}
        className="text-[11.5px] text-sky-700 hover:underline disabled:text-foreground/30 disabled:no-underline dark:text-sky-400"
      >
        {t("editor.station.zoomFit")}
      </button>
      {laneWidth > 0 && snapStep(w, laneWidth) == null ? (
        <span data-testid="station-snap-off" title={t("editor.station.snapOffTip")} className="ms-1 text-[11.5px] text-muted-foreground">
          {t("editor.station.snap")} <b className="font-semibold text-foreground/80">{t("editor.station.snapOff")}</b>
        </span>
      ) : null}
    </span>
  )
}

export function StationTransport({
  ed,
  editable,
  calm,
  hint,
  onMessage,
  locked = false,
  status,
  lead,
  save,
}: {
  /** Sam, Nov 30: while changes are unsaved, what is unsaved, Discard and
   *  Save, at the right of this row (where the person works). */
  save?: ReactNode
  /** AQU-2664 (evidence 72D): the Even out line, in the hint's place, right
   *  under the transport. It stays while the hint would fade; Record now's
   *  line and the typing help still take the row over it. */
  lead?: ReactNode
  ed: StationEditor
  editable: boolean
  /** Slice 14: Play waits while Record now runs. */
  locked?: boolean
  /** Slice 14: Record now's line, in the hint's place while it runs. */
  status?: ReactNode
  /** Item 29: nothing selected, typed, hovered or unsaved. */
  calm: boolean
  hint: string
  onMessage(text: string): void
}) {
  const t = useT()
  const [typing, setTyping] = useState<"start" | "end" | null>(null)
  const [typed, setTyped] = useState("")
  // q193: what the field was filled with, and whether it reads to the ms.
  const [typedFrom, setTypedFrom] = useState<{ text: string; ms: boolean }>({ text: "", ms: false })
  const inputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (typing) inputRef.current?.select()
  }, [typing])

  // q193 (Sam, Dec 5): zoomed in past what hundredths can place, the time
  // under Play and Start / End read to the millisecond with the sample number
  // (the ruler's own formats), and Start / End take milliseconds typed.
  const ms = readsMs(ed.view.w, ed.view.laneWidth)
  const sampleRate = ed.view.rate
  const timeText = (sec: number) => (ms ? formatStationTimeMs(sec) : formatStationTime(sec))
  const timeWithSample = (sec: number, sampleAt: number) =>
    ms ? t("editor.station.timeAtSample", { time: formatStationTimeMs(sec), n: formatSampleNumber(Math.floor(sampleAt * sampleRate)) }) : formatStationTime(sec)

  const startTyping = (which: "start" | "end") => {
    if (!editable) return
    ed.clearSel()
    setTyping(which)
    const text = timeText(which === "start" ? ed.trimA : ed.trimB)
    setTypedFrom({ text, ms })
    setTyped(text)
  }
  const setTypedTime = () => {
    const fine = typedFrom.ms
    // Enter on the millisecond time as it was filled in leaves the edge where
    // it is, between milliseconds, rather than rounding it.
    if (fine && typed.trim() === typedFrom.text) {
      setTyping(null)
      return
    }
    const v = parseStationTime(typed, fine)
    if (v == null) {
      onMessage(t("editor.station.badTime"))
      return
    }
    const c = typing === "start" ? clampTrim(v, ed.trimB, ed.length) : clampTrim(ed.trimA, v, ed.length)
    setTyping(null)
    void ed.commitTrim(c.trimA, c.trimB)
  }

  const range = isRange(ed.sel)
  const playTip = ed.playing ? t("editor.station.pause") : range ? t("editor.station.playSelection") : t("editor.station.play")
  // AQU-2670 (Dec 8 pass): the readout says where Play is, or, stopped, where
  // a click put the cursor (where Play starts from): zoomed down to samples, a
  // click on one reads its time and number. The zoom's own focus rule.
  const cursor = ed.playing && ed.playT != null ? ed.playT : ed.sel ? ed.sel.a : ed.playT
  const at = cursor != null ? Math.max(0, Math.min(ed.trimB, cursor) - ed.trimA) : 0
  // The sample is the take's own, as the ruler counts them.
  const atSample = ed.trimA + at
  const field = (which: "start" | "end") => {
    const label = which === "start" ? t("editor.station.start") : t("editor.station.end")
    const edge = which === "start" ? ed.trimA : ed.trimB
    const value = timeWithSample(edge, edge)
    if (typing === which) {
      return (
        <span className="inline-flex h-[26px] items-center gap-1 rounded-[4.8px] border border-sky-500 bg-background px-1.5 text-[11.5px] text-muted-foreground ring-3 ring-sky-500/15">
          {label}
          <input
            ref={inputRef}
            data-testid={`station-typed-${which}`}
            aria-label={label}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === "Enter") {
                e.preventDefault()
                setTypedTime()
              } else if (e.key === "Escape") {
                e.preventDefault()
                setTyping(null)
              }
            }}
            className="h-5 w-[72px] border-0 bg-transparent p-0 font-mono text-[11.5px] text-foreground outline-none"
          />
        </span>
      )
    }
    return (
      <button
        type="button"
        data-testid={`station-field-${which}`}
        title={
          which === "start"
            ? t(ms ? "editor.station.typeStartTipMs" : "editor.station.typeStartTip")
            : t(ms ? "editor.station.typeEndTipMs" : "editor.station.typeEndTip")
        }
        disabled={!editable}
        onClick={() => startTyping(which)}
        className="h-[26px] cursor-text rounded-[4.8px] border border-transparent px-1.5 text-[11.5px] text-muted-foreground hover:border-border disabled:cursor-default disabled:hover:border-transparent"
      >
        {label} <span className="font-mono text-foreground">{value}</span>
      </button>
    )
  }

  return (
    <>
      {/* `dir="ltr"` (AQU-2498, review, Nov 9): the transport runs left to
          right in every language, as the timeline (AQU-2340) and the play
          strip (AQU-2434) do. Mirrored by an Arabic or Urdu `<html dir="rtl">`,
          the End field sat left of Start while the Start flag on the waveform
          is on the left, and zoom − and + swapped. Its words are English for
          now (the Station's keys have no translations); one translated later
          keeps its own direction with `dir="auto"` where it is written. The
          speed menu opens in a portal and follows the interface. Keep `rtl:`
          classes out: they match anything under `<html dir="rtl">`. */}
      <div dir="ltr" data-testid="station-transport" className="relative flex shrink-0 flex-wrap items-center gap-1.5 px-3 pt-2.5 pb-1.5">
        {/* Item 24 */}
        <button
          type="button"
          data-testid="station-play"
          aria-label={playTip}
          title={playTip}
          disabled={ed.status !== "ready" || locked}
          onClick={ed.togglePlay}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground text-background disabled:opacity-50"
        >
          {ed.playing ? <Pause className="size-4" fill="currentColor" /> : <Play className="size-4" fill="currentColor" />}
        </button>
        {/* Item 25: the listening speed; the pitch is kept (preview.ts). */}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <button
                type="button"
                data-testid="station-speed"
                title={t("editor.station.speedTip")}
                className="h-6 px-1 text-xs font-medium whitespace-nowrap text-muted-foreground hover:text-foreground"
              />
            }
          >
            {ed.speed}× ▾
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="w-[120px]">
            <DropdownMenuRadioGroup value={String(ed.speed)} onValueChange={(v) => ed.setSpeed(Number(v))}>
              {SPEEDS.map((x) => (
                // A pick closes the menu (found in the walk: it stayed open).
                <DropdownMenuRadioItem key={x} value={String(x)} closeOnClick>
                  {x}×
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {/* Q8: Loop, after the speed. Board 84 J: it folds away when the
            lane is under 520 px (L still loops). */}
        {ed.view.laneWidth > 0 && ed.view.laneWidth < 520 ? null : (
        <button
          type="button"
          data-testid="station-loop"
          aria-pressed={ed.loop}
          title={t("editor.station.loopTip")}
          onClick={ed.toggleLoop}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-sm px-1 text-xs font-semibold",
            ed.loop ? "bg-sky-500/15 text-sky-700 dark:text-sky-400" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Repeat className="size-[13px]" />
          {t("editor.station.loop")}
        </button>
        )}
        {/* Sam, Nov 30: the volume line's Curve tool (Logic's), beside Loop in
            its style; holding ⌘ / Ctrl turns it on while held. Folds away
            with Loop on a narrow lane (⌘ still curves). */}
        {ed.view.laneWidth > 0 && ed.view.laneWidth < 520 ? null : (
        <button
          type="button"
          data-testid="station-curve-tool"
          aria-pressed={ed.curveTool}
          title={t("editor.station.curveTip", { mod: isApplePlatform() ? "⌘" : "Ctrl" })}
          onClick={ed.toggleCurveTool}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-sm px-1 text-xs font-semibold",
            ed.curveTool ? "bg-sky-500/15 text-sky-700 dark:text-sky-400" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Spline className="size-[13px]" />
          {t("editor.station.curve")}
        </button>
        )}
        {/* Item 26 */}
        <span data-testid="station-time" className="text-[11px] text-muted-foreground tabular-nums">
          {t("editor.station.timeOf", { at: timeWithSample(at, atSample), len: timeText(ed.trimB - ed.trimA) })}
        </span>
        {/* Item 31, AQU-2670: the zoom (board 84 B). */}
        <StationZoom ed={ed} />
        {/* Item 27 */}
        <span className="ms-auto inline-flex items-center gap-0.5">
          {field("start")}
          {field("end")}
          <span data-testid="station-length" className="ps-1 text-[11.5px] text-muted-foreground/70">
            {formatStationLength(ed.trimB - ed.trimA)}
          </span>
        </span>
        {save}
      </div>
      {/* Items 28–29 and Record now share one row that never changes height:
          the hint is always laid out and only fades, and the typing help or
          Record now's line sits over it. The lane above fills what is left,
          so a row that came and went made it jump (Sam, Nov 2: it grew on
          hover, when the hint stepped aside). Its height is the tallest line's:
          Record now's and the typing help's 24 px buttons and the 6 px under
          them, so the lane keeps its height when they show too. Sam, Nov 30:
          the space under it is a little more than the band over the lane. */}
      <div data-testid="station-status-row" className="grid min-h-[30px] shrink-0 items-center px-3 pb-5">
        {lead ? (
          <div
            aria-hidden={typing != null || status != null}
            className={cn(
              "[grid-area:1/1] transition-opacity",
              !typing && !status ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          >
            {lead}
          </div>
        ) : (
          <div
            aria-hidden={!calm || typing != null || status != null}
            className={cn(
              "[grid-area:1/1] text-[11.5px] text-muted-foreground/70 transition-opacity",
              calm && !typing && !status ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          >
            {hint}
          </div>
        )}
        {typing ? (
          <div className="flex items-center justify-end gap-2 [grid-area:1/1]">
            <span className="text-[11.5px] text-muted-foreground">{t(typedFrom.ms ? "editor.station.typeHelpMs" : "editor.station.typeHelp")}</span>
            <Button type="button" size="xs" onClick={setTypedTime}>
              {t("editor.station.set")}
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={() => setTyping(null)}>
              {t("common.cancel")}
            </Button>
          </div>
        ) : status ? (
          <div className="[grid-area:1/1]">{status}</div>
        ) : null}
      </div>
    </>
  )
}
