// The fade handles and the volume line (AQU-2327, spec items 21–22; AQU-2668,
// board 75). Both are the clip's own data (cell.audio.gain) — they never
// change the recording, and each change is one Undo step (`take.gain`).
//
// Sam, Nov 2: a fade handle is a round knob on the waveform's top edge, where
// the fade reaches full level; the fade itself is drawn on the lane always
// (StationLane's FadeShapes), a line from the bottom corner up to the knob.
// With no fade the knob waits just inside the top corner.
//
// AQU-2668 (Sam, Nov 19; board 75): the volume is a LINE you shape, like Pro
// Tools' clip gain. On the line's own scale (line-scale.ts; Sam, Nov 30: 0 dB
// in the middle, +24 at the top, −∞ at the bottom), with its ticks at the
// lane's left edge.
// - A take with points always shows its line, thin and quiet (A); its points
//   show while the pointer is over the lane (B).
// - Click the line: a point lands on it at its own level (C). Drag a point:
//   left and right between its neighbours, Shift keeps it to up and down (D).
//   Drag the line between two points: both move up or down together.
// - Click a point to select it, then ⌫ (E); Option-click removes one at once;
//   right-click for Delete point / Remove all points (F); double-click to type
//   its level (P). Dragged to the very bottom, a point is silence, −∞ (O).
// - No points: today's flat line and its − value + (G, S); clicking it adds
//   the first point. With points, − value + shrinks to a quiet readout of the
//   line's range in the lane's corner, at full strength on hover or focus,
//   and moves the whole line (Q, R).
// Sam, Nov 30 (Logic's curve tool): with Curve on, or ⌘ / Ctrl held, a drag
// on the line between two points bends that segment and moves nothing: up or
// down for one bow toward the pointer, sideways for an S; a double-click makes
// it straight again. The bend is the segment's own (volume-line.ts `curve`).
// AQU-2670 (board 84 G): points go wherever the zoom shows — between samples
// at the deepest zoom, where snapping is off; their times keep the
// microsecond (volume-line.ts).

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from "react"
import { RotateCcw, Trash2 } from "lucide-react"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { formatDbValue, parseDbValue } from "@/lib/audio/fader-scale"
import { LINE_SCALE_TICKS, lineDb, linePos } from "@/lib/audio/line-scale"
import { LINE_MAX_DB, SILENCE_FLOOR_DB, insertPoint, isBent, lineDbAt, pointDb, roundTimeMs, storedPointDb, withBend, type GainPoint } from "@/lib/audio/volume-line"
import { isApplePlatform } from "@/lib/platform"
import { round2 } from "@/lib/station/edit-list"
import { formatStationTime } from "@/lib/station/time"
import { formatSampleNumber, formatStationTimeMs, snapStep, snapTime } from "@/lib/station/zoom"
import { cn } from "@/lib/utils"
import type { StationEditor } from "./useStationEditor"

/** With no fade, how far inside its corner a knob sits, clear of the edge's
 *  own drag strip and the Start / End flag's point. */
const KNOB_INSET_PX = 12
/** The scale runs from 4% (top, +24 dB) through 50% (0 dB) to 96% (bottom, −∞) of the lane. */
const TOP_PCT = 4
const RANGE_PCT = 92
/** Curve tool: this many px of drag bends a segment all the way (−1…1). */
const CURVE_PX = 120
/** The Curve tool's pointer: a small S, dark with a light halo so it reads on
 *  the waveform in either theme; ns-resize where custom cursors don't load. */
const CURVE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><path d="M3 16 C 9 16, 11 4, 17 4" fill="none" stroke="white" stroke-width="4" stroke-linecap="round"/><path d="M3 16 C 9 16, 11 4, 17 4" fill="none" stroke="black" stroke-width="1.6" stroke-linecap="round"/><circle cx="3" cy="16" r="2" fill="black" stroke="white"/><circle cx="17" cy="4" r="2" fill="black" stroke="white"/></svg>',
)}") 10 10, ns-resize`
/** Within this many px of the bottom, a dragged point is silence (−∞). */
const SILENCE_SNAP_PX = 4
/** dB → the line's height on the lane, % from the top. */
export const levelTopPct = (db: number) => TOP_PCT + (1 - linePos(db)) * RANGE_PCT
/** A height on the lane (0…1 from the top) → dB, −∞ in the bottom few px. */
function levelAtY(y: number, heightPx: number): number {
  if ((1 - y) * heightPx <= SILENCE_SNAP_PX + 0.04 * heightPx) return -Infinity
  const pos = 1 - (y * 100 - TOP_PCT) / RANGE_PCT
  const db = lineDb(Math.max(0, Math.min(1, pos)))
  return db === -Infinity ? db : Math.min(LINE_MAX_DB, Math.round(db * 10) / 10)
}
/** A level as the line keeps it once set: to `step` dB, never louder than
 *  LINE_MAX_DB, and silence (−∞) at or below the floor (SILENCE_FLOOR_DB). */
export function heldDb(db: number, step = 0.1): number {
  if (!(db > SILENCE_FLOOR_DB)) return -Infinity
  const r = Math.min(LINE_MAX_DB, Math.round(db / step) * step)
  return Math.round(r * 10) / 10 || 0
}
/** The scale steps that show their number; the rest are bare marks. */
const LABELLED_TICKS: ReadonlySet<number> = new Set([12, 0, -12, -Infinity])
const tickLabel = (db: number) => (db === -Infinity ? "−∞" : db > 0 ? `+${db}` : db < 0 ? `−${-db}` : "0")
/** "−6 to 0 dB": the line's range, as the corner readout shows it. */
function rangeText(points: readonly GainPoint[]): string {
  const dbs = points.map(pointDb)
  const lo = Math.min(...dbs)
  const hi = Math.max(...dbs)
  const one = (d: number) => formatDbValue(d).replace(/ dB$/, "").replace(/\.0$/, "").replace(/^[+−]0$/, "0")
  return lo === hi ? `${one(lo)} dB` : `${one(lo)} to ${one(hi)} dB`
}

type Drag =
  | { kind: "fadeIn" | "fadeOut" | "vol"; x: number; y: number; moved: boolean }
  | { kind: "point"; i: number; x: number; y: number; moved: boolean; from: GainPoint[]; last?: GainPoint[] }
  | { kind: "line"; x: number; y: number; moved: boolean; t: number; db0: number; from: GainPoint[] | null; last?: GainPoint[] }
  | { kind: "curve"; seg: number; x: number; y: number; moved: boolean; axis: "v" | "h" | null; from: GainPoint[]; last?: GainPoint[] }

export function StationLevels({ ed, lane, hover, editable: canEdit = true }: { ed: StationEditor; lane: HTMLElement | null; hover: boolean; editable?: boolean }) {
  const t = useT()
  const format = useFormat()
  const dragRef = useRef<Drag | null>(null)
  const [dragging, setDragging] = useState<Drag["kind"] | null>(null)
  const [pointer, setPointer] = useState<{ t: number; db: number } | null>(null)
  // The point being typed, by its time (review, Nov 30: never a neighbour after an Undo).
  const [typingAt, setTypingAt] = useState<number | null>(null)
  const [readoutFocus, setReadoutFocus] = useState(false)
  const { va, w, laneWidth, rate } = ed.view
  const vb = va + w
  const pct = (x: number) => `${(((Math.max(va, Math.min(vb, x)) - va) / w) * 100).toFixed(3)}%`
  // Zoomed in, a corner whose place is out of view is hidden, as 40b hides a
  // flag (item 14): pinned to the view's edge it would mark a fade that
  // isn't there.
  const inView = (x: number) => x >= va - 1e-6 && x <= vb + 1e-6
  const lv = ed.level
  const fadeInAt = ed.trimA + lv.fadeIn
  const fadeOutAt = ed.trimB - lv.fadeOut
  const kept = ed.trimB - ed.trimA
  const step = kept > 2 ? 0.3 : 0.05
  const points = ed.points
  const lined = points != null && points.length > 0
  // Shaping the line needs the right to change takes, and no unsaved deletes
  // or inserts (the points are on the recording's own clock).
  const editable = canEdit && ed.lineEditable
  // The line as drawn: the points themselves while they may be shaped; with
  // deletes or inserts unsaved, the line carried through them onto the
  // edited clock (Sam, Nov 30: an insert pushes the automation along with
  // the audio after it, and holds the level across the new part) — exactly
  // what plays (`ed.clip.line`) and what Save stores.
  const drawn = ed.lineEditable || !lined ? points : (ed.clip.line ?? null)
  // Review (Nov 30): a take with no points keeps today's flat-line drag even
  // while deletes or inserts wait unsaved; only adding a point waits.
  const canDragLine = editable || (canEdit && !(ed.points?.length))
  // Review (Nov 30): on a touch screen there is no hover before the finger
  // lands, so the line and its points take a finger whenever they may.
  const touchOnly = useTouchOnly()
  // The Curve tool: its button, or ⌘ (Ctrl elsewhere) held.
  const modHeld = useModHeld()
  const curving = ed.curveTool || modHeld
  const snap = snapStep(w, laneWidth)
  const typing = typingAt == null || !points ? null : (() => {
    const i = points.findIndex((p) => p.atMs === typingAt)
    return i < 0 ? null : i
  })()
  const setTyping = (i: number | null) => setTypingAt(i == null ? null : (points?.[i]?.atMs ?? null))

  const at = (e: { clientX: number; clientY: number }) => {
    const r = lane?.getBoundingClientRect()
    if (!r || r.width <= 0) return { t: va, y: 0.5, h: 128 }
    return { t: va + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * w, y: (e.clientY - r.top) / Math.max(1, r.height), h: r.height }
  }
  const flatDb = lv.gainDb
  /** The line's own level at `sec` (its points, or the flat volume). */
  const lineAt = (sec: number) => (lined ? lineDbAt(points, sec * 1000) : flatDb)

  const down = (kind: "fadeIn" | "fadeOut" | "vol") => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = { kind, x: e.clientX, y: e.clientY, moved: false }
  }
  const downPoint = (i: number) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !points || !editable) return
    e.preventDefault()
    e.stopPropagation()
    // Option-click removes it at once (Pro Tools).
    if (e.altKey) {
      void ed.deletePoint(i)
      return
    }
    e.currentTarget.setPointerCapture?.(e.pointerId)
    dragRef.current = { kind: "point", i, x: e.clientX, y: e.clientY, moved: false, from: points.map((p) => ({ ...p })) }
  }
  /** The segment (its first point's index) under `e`, between two points; null outside them. */
  const segAt = (e: { clientX: number; clientY: number }) => {
    if (!points || points.length < 2) return null
    const ms = at(e).t * 1000
    const j = points.findIndex((q) => q.atMs > ms)
    return j > 0 ? j - 1 : null
  }
  const downLine = (e: PointerEvent<SVGElement>) => {
    if (e.button !== 0) return
    // Sam, Nov 30 (Logic's curve tool): with Curve on, or ⌘ / Ctrl held, a
    // drag between two points bends that segment and never moves the line.
    if (curving || (isApplePlatform() ? e.metaKey : e.ctrlKey)) {
      e.preventDefault()
      e.stopPropagation()
      const seg = editable ? segAt(e) : null
      if (seg == null || !points) return
      e.currentTarget.setPointerCapture?.(e.pointerId)
      dragRef.current = { kind: "curve", seg, x: e.clientX, y: e.clientY, moved: false, axis: null, from: points.map((q) => ({ ...q })) }
      return
    }
    if (!canDragLine) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const p = at(e)
    dragRef.current = { kind: "line", x: e.clientX, y: e.clientY, moved: false, t: p.t, db0: levelAtY(p.y, p.h), from: points ? points.map((q) => ({ ...q })) : null }
  }
  const move = (e: PointerEvent<Element>) => {
    const d = dragRef.current
    if (!d) {
      if (hover) {
        const p = at(e)
        setPointer({ t: p.t, db: lineAt(p.t) })
      }
      return
    }
    if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) d.moved = true
    if (!d.moved) return
    setDragging(d.kind)
    const p = at(e)
    const half = kept / 2
    if (d.kind === "fadeIn") ed.setLiveLevel({ ...lv, fadeIn: round2(Math.max(0, Math.min(half, p.t - ed.trimA))) })
    else if (d.kind === "fadeOut") ed.setLiveLevel({ ...lv, fadeOut: round2(Math.max(0, Math.min(half, ed.trimB - p.t))) })
    else if (d.kind === "vol") {
      const db = levelAtY(p.y, p.h)
      ed.setLiveLevel({ ...lv, gainDb: heldDb(db, 0.5) })
    } else if (d.kind === "point") {
      const prev = d.from[d.i - 1]
      const next = d.from[d.i + 1]
      const orig = d.from[d.i]
      // Shift keeps it to up and down (board 75 D).
      let ms = e.shiftKey ? orig.atMs : roundTimeMs(snapTime(p.t, snap) * 1000)
      const lo = prev ? prev.atMs + 0.001 : 0
      const hi = next ? next.atMs - 0.001 : (ed.pcm?.duration ?? vb) * 1000
      ms = Math.max(lo, Math.min(hi, ms))
      const db = levelAtY(p.y, p.h)
      const moved = { ...orig, atMs: ms, db: storedPointDb(db) }
      d.last = d.from.map((q, k) => (k === d.i ? moved : q))
      ed.setLivePoints(d.last)
      setPointer({ t: ms / 1000, db })
    } else if (d.kind === "curve") {
      // Up or down: one bow toward the pointer. Sideways: an S. The first
      // clear direction picks which, for the whole drag.
      const dx = e.clientX - d.x
      const dy = e.clientY - d.y
      if (!d.axis) d.axis = Math.abs(dy) >= Math.abs(dx) ? "v" : "h"
      const a = d.from[d.seg]
      const b = d.from[d.seg + 1]
      const shape = d.axis === "h" ? ("s" as const) : undefined
      const c0 = a.shape === shape ? (a.curve ?? 0) : 0
      let c = c0 + dx / CURVE_PX
      if (d.axis === "v") {
        // Toward the pointer: a bow whose middle moves the way it is dragged.
        const ya = levelTopPct(pointDb(a))
        const yb = levelTopPct(pointDb(b))
        c = Math.abs(yb - ya) < 0.01 ? c0 : c0 - (dy / CURVE_PX) * Math.sign(yb - ya)
      }
      d.last = d.from.map((q, k) => (k === d.seg ? withBend(q, c, shape) : q))
      ed.setLivePoints(d.last)
    } else if (d.kind === "line") {
      const db = levelAtY(p.y, p.h)
      if (!d.from) {
        // No points: today's flat line, dragged up or down.
        ed.setLiveLevel({ ...lv, gainDb: heldDb(db, 0.5) })
        return
      }
      // Between two points: both move up or down together.
      const delta = (db === -Infinity ? -80 : db) - (d.db0 === -Infinity ? -80 : d.db0)
      const ms = d.t * 1000
      let j = d.from.findIndex((q) => q.atMs > ms)
      if (j === -1) j = d.from.length
      const pair = j === 0 ? [0] : j === d.from.length ? [d.from.length - 1] : [j - 1, j]
      d.last = d.from.map((q, k) => (pair.includes(k) && q.db != null ? { ...q, db: storedPointDb(heldDb(q.db + delta)) } : q))
      ed.setLivePoints(d.last)
    }
  }
  const up = (e: PointerEvent<Element>) => {
    const d = dragRef.current
    dragRef.current = null
    setDragging(null)
    if (!d) return
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    if (d.kind === "point") {
      if (d.moved) {
        // The last move's points, never the last render's (a quick flick
        // lets go before its final move has drawn).
        const last = d.last ?? ed.points
        void ed.commitLine(last)
        const at = last?.[d.i]?.atMs
        if (at != null) ed.pickPointAt(at)
      } else ed.pickPoint(d.i)
      return
    }
    if (d.kind === "curve") {
      if (d.moved) void ed.commitLine(d.last ?? ed.points)
      return
    }
    if (d.kind === "line") {
      if (d.moved) {
        if (d.from) void ed.commitLine(d.last ?? ed.points)
        else void ed.commitLevel(ed.level)
        return
      }
      // A click on the line adds a point there, at the line's own level, so
      // nothing sounds different until it is dragged (board 75 C).
      if (!editable) return
      const ms = roundTimeMs(snapTime(d.t, snap) * 1000)
      const db = lineAt(ms / 1000)
      // A point on a bent segment splits it into two that keep its curve.
      const next = points?.length ? insertPoint(points, ms) : [{ atMs: ms, db: storedPointDb(db) }]
      void ed.commitLine(next).then(() => ed.pickPointAt(ms))
      return
    }
    if (d.moved) {
      void ed.commitLevel(ed.level)
      return
    }
    // A click on a corner turns its fade on or off (40b).
    if (d.kind === "fadeIn") void ed.commitLevel({ ...lv, fadeIn: lv.fadeIn > 0 ? 0 : step })
    if (d.kind === "fadeOut") void ed.commitLevel({ ...lv, fadeOut: lv.fadeOut > 0 ? 0 : step })
  }

  /** A drag the browser took back (a system gesture, a lost capture): nothing
   *  is saved and nothing stays live. */
  const cancel = () => {
    const d = dragRef.current
    dragRef.current = null
    setDragging(null)
    if (!d) return
    if (d.kind === "point" || d.kind === "curve" || (d.kind === "line" && d.from)) ed.setLivePoints(undefined)
    else ed.setLiveLevel(null)
  }

  // The line, sampled across the view (straight in dB between points, so it
  // bows gently on the fader scale), plus each point's own place.
  const path = useMemo(() => {
    const xs: number[] = []
    const N = 240
    for (let k = 0; k <= N; k++) xs.push(va + (w * k) / N)
    if (drawn) for (const p of drawn) if (p.atMs / 1000 > va && p.atMs / 1000 < vb) xs.push(p.atMs / 1000)
    // A bent segment is drawn as its curve: 96 more samples along it.
    if (drawn)
      for (let i = 0; i < drawn.length - 1; i++) {
        if (!isBent(drawn[i])) continue
        const a = drawn[i].atMs / 1000
        const b = drawn[i + 1].atMs / 1000
        if (b <= va || a >= vb) continue
        for (let k = 1; k < 96; k++) {
          const x = a + ((b - a) * k) / 96
          if (x > va && x < vb) xs.push(x)
        }
      }
    xs.sort((a, b) => a - b)
    return xs
      .map((x) => {
        const db = drawn?.length ? lineDbAt(drawn, x * 1000) : flatDb
        return `${(((x - va) / w) * 1000).toFixed(2)},${levelTopPct(db).toFixed(2)}`
      })
      .join(" ")
  }, [drawn, flatDb, va, w, vb])

  const shown = ((hover || touchOnly) && canEdit) || lined || dragging != null
  if (!shown) return null
  // Board 75: points show over the lane; on a touch screen whenever they may
  // be shaped. Otherwise they are there but unseen, so the keyboard still
  // reaches them (review, Nov 30) and one shows as it takes the focus.
  const handlesShown = hover || touchOnly || dragging != null || ed.selPoint != null || typing != null
  const handles = editable
  const fadeInT = lv.fadeIn > 0 ? t("editor.station.fadeInLen", { len: format.number(lv.fadeIn, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }) : t("editor.station.fadeIn")
  const fadeOutT = lv.fadeOut > 0 ? t("editor.station.fadeOutLen", { len: format.number(lv.fadeOut, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }) : t("editor.station.fadeOut")
  const flatTop = `${levelTopPct(flatDb)}%`
  const volT = flatDb === -Infinity ? "−∞ dB" : `${flatDb > 0 ? "+" : flatDb < 0 ? "−" : ""}${Math.abs(flatDb)} dB`
  const knob =
    "absolute top-0 z-[6] size-[11px] -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none rounded-full border-[1.5px] border-sky-700 bg-white p-0 shadow-sm transition-transform hover:scale-125 dark:border-sky-400 dark:bg-background"
  // Where each knob sits: on the fade's end, or just inside its corner.
  const fadeInLeft = lv.fadeIn > 0 ? pct(fadeInAt) : `calc(${pct(ed.trimA)} + ${KNOB_INSET_PX}px)`
  const fadeOutLeft = lv.fadeOut > 0 ? pct(fadeOutAt) : `calc(${pct(ed.trimB)} - ${KNOB_INSET_PX}px)`
  const active = hover || touchOnly || dragging != null
  const dragPoint = dragging === "point" && dragRef.current?.kind === "point" ? dragRef.current.i : null
  // Board 84 G: deep in, the time tag reads between samples.
  const deep = snap == null
  const timeTag = (sec: number) => (deep ? formatStationTimeMs(sec, true) : snap === 0.001 ? formatStationTimeMs(sec) : formatStationTime(sec))
  const sampleOf = (sec: number) => formatSampleNumber(Math.floor(sec * rate))

  return (
    <>
      {/* The line scale's ticks at the lane's left edge. */}
      {/* Sam, Dec 17: "too dense, make this less busy". Every step keeps a faint
          mark; only +12, 0, −12 and −∞ carry a number (+24 sat on the ruler's time). */}
      {LINE_SCALE_TICKS.map((db) => {
        const labelled = LABELLED_TICKS.has(db)
        return (
          <span key={db} aria-hidden className="pointer-events-none absolute left-0 z-[3]" style={{ top: `${levelTopPct(db)}%` }}>
            <span className={cn("absolute left-0 h-px", labelled ? "w-[5px] bg-foreground/50" : "w-[3px] bg-foreground/25")} />
            {labelled ? (
              <span className="absolute top-[-6px] left-[7px] font-mono text-[9px] leading-3 text-foreground/50">{tickLabel(db)}</span>
            ) : null}
          </span>
        )
      })}
      {/* Item 22 / board 75: the volume line. Thin and quiet at rest; 1.5 px
          over the lane. An 11 px band along it takes the pointer. */}
      <svg
        aria-hidden
        viewBox="0 0 1000 100"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 z-[4] h-full w-full overflow-visible"
      >
        <polyline
          points={path}
          fill="none"
          strokeWidth={active ? 1.5 : 1}
          vectorEffect="non-scaling-stroke"
          className={cn("stroke-sky-700 dark:stroke-sky-400", active ? "opacity-100" : "opacity-50")}
        />
        {canDragLine && (hover || touchOnly) ? (
          <polyline
            data-testid="station-volume-line"
            points={path}
            fill="none"
            stroke="transparent"
            strokeWidth={11}
            vectorEffect="non-scaling-stroke"
            pointerEvents="stroke"
            onPointerDown={downLine}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={cancel}
            onLostPointerCapture={() => dragRef.current && cancel()}
            onPointerLeave={() => !dragRef.current && setPointer(null)}
            onDoubleClick={(e) => {
              // Curve tool: a double-click makes the segment straight again.
              if (!(curving || (isApplePlatform() ? e.metaKey : e.ctrlKey)) || !points || !editable) return
              e.stopPropagation()
              const seg = segAt(e)
              if (seg == null || !isBent(points[seg])) return
              void ed.commitLine(points.map((q, k) => (k === seg ? { atMs: q.atMs, db: q.db } : q)))
            }}
            className={cn("touch-none", !curving && "cursor-copy")}
            style={curving ? { cursor: CURVE_CURSOR } : undefined}
          >
            <title>{t(curving ? "editor.station.curveLineTip" : "editor.station.volumeDragTip")}</title>
          </polyline>
        ) : null}
      </svg>
      {/* Board 75 B: the level right beside the pointer on the line. */}
      {hover && pointer && dragging == null && editable ? (
        // The line's level there NOW (a typed level, an Undo, a colleague's
        // change), never the one read when the pointer last moved.
        <LevelBox t={pointer.t} db={lineAt(pointer.t)} va={va} w={w} off={8} />
      ) : null}
      {/* The points (board 75 B–F, O, P). */}
      {handles && points
        ? points.map((p, i) => {
            const sec = p.atMs / 1000
            if (!inView(sec)) return null
            const db = pointDb(p)
            const filled = ed.selPoint === i || dragPoint === i
            const label = t("editor.station.volumePoint", { n: i + 1, db: formatDbValue(db) })
            if (typing === i) {
              return (
                <PointField
                  key={`type-${i}`}
                  left={pct(sec)}
                  top={`${levelTopPct(db)}%`}
                  value={db}
                  label={label}
                  onDone={(text) => {
                    setTyping(null)
                    if (text == null) return
                    const v = parseDbValue(text, LINE_MAX_DB)
                    if (v == null) return
                    void ed.commitLine(points.map((q, k) => (k === i ? { ...q, db: storedPointDb(Math.min(LINE_MAX_DB, v)) } : q)))
                  }}
                />
              )
            }
            return (
              // The menu is drawn elsewhere on the page but its presses still
              // pass up React's tree to the lane, which took them as a click
              // on the waveform (the menu did nothing and a cursor landed).
              // They stop here.
              <span key={`pt-${i}`} className="contents" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
              <ContextMenu>
                <ContextMenuTrigger
                  render={
                    <button
                      type="button"
                      data-testid="station-volume-point"
                      aria-label={label}
                      aria-pressed={filled}
                      title={t("editor.station.volumePointTip")}
                      onPointerDown={downPoint(i)}
                      onPointerMove={move}
                      onPointerUp={up}
                      onPointerCancel={cancel}
                      onLostPointerCapture={() => dragRef.current && cancel()}
                      onDoubleClick={(e) => {
                        e.stopPropagation()
                        setTyping(i)
                      }}
                      onKeyDown={(e: ReactKeyboardEvent<HTMLButtonElement>) => {
                        if (e.key === "Enter") {
                          e.preventDefault()
                          e.stopPropagation()
                          setTyping(i)
                          return
                        }
                        // Review (Nov 30): the keyboard shapes a point too —
                        // ↑ ↓ 0.5 dB (Shift: 3 dB), ← → one snap step (or one
                        // sample deep in), between its neighbours.
                        const k = e.key
                        if (k !== "ArrowUp" && k !== "ArrowDown" && k !== "ArrowLeft" && k !== "ArrowRight") return
                        e.preventDefault()
                        e.stopPropagation()
                        const cur = points[i]
                        let next: GainPoint
                        if (k === "ArrowUp" || k === "ArrowDown") {
                          const by = (e.shiftKey ? 3 : 0.5) * (k === "ArrowUp" ? 1 : -1)
                          const from = cur.db == null ? (by > 0 ? -60 : -Infinity) : cur.db + by
                          next = { ...cur, db: storedPointDb(heldDb(from)) }
                        } else {
                          const stepMs = (snap ?? 1 / rate) * 1000 * (e.shiftKey ? 10 : 1)
                          const lo = i > 0 ? points[i - 1].atMs + 0.001 : 0
                          const hi = i < points.length - 1 ? points[i + 1].atMs - 0.001 : (ed.pcm?.duration ?? vb) * 1000
                          next = { ...cur, atMs: roundTimeMs(Math.max(lo, Math.min(hi, cur.atMs + (k === "ArrowRight" ? stepMs : -stepMs)))) }
                        }
                        void ed.commitLine(points.map((q, j) => (j === i ? next : q))).then(() => ed.pickPointAt(next.atMs))
                      }}
                      onFocus={() => ed.pickPoint(i)}
                      className={cn(
                        // A finger gets a 24 px target around the 8 px point.
                        "absolute z-[6] size-2 -translate-x-1/2 -translate-y-1/2 cursor-move touch-none rounded-full border-[1.5px] border-sky-700 p-0 outline-none after:absolute after:-inset-2 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-sky-500/50 dark:border-sky-400",
                        !handlesShown && "pointer-events-none opacity-0",
                        filled ? "bg-sky-700 dark:bg-sky-400" : "bg-white dark:bg-background",
                        dragPoint === i && "shadow-[0_0_0_3px_rgba(0,166,244,.25)]",
                      )}
                      style={{ left: pct(sec), top: `${levelTopPct(db)}%` }}
                    />
                  }
                />
                <ContextMenuContent className="min-w-44">
                  <ContextMenuItem data-testid="station-point-delete" onClick={() => void ed.deletePoint(i)}>
                    <Trash2 />
                    {t("editor.station.deletePoint")}
                  </ContextMenuItem>
                  <ContextMenuItem data-testid="station-points-clear" onClick={() => void ed.commitLine(null)}>
                    <RotateCcw />
                    {t("editor.station.removeAllPoints")}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
              </span>
            )
          })
        : null}
      {/* Board 75 D / 84 G: while a point is dragged, its level beside it and
          a thin guide up to the ruler with its time there. */}
      {dragPoint != null && pointer ? (
        <>
          <LevelBox t={pointer.t} db={pointer.db} va={va} w={w} off={12} />
          <span
            aria-hidden
            className="pointer-events-none absolute top-0 z-[7] w-0 border-l border-sky-700/60 dark:border-sky-400/60"
            style={{ left: pct(pointer.t), height: `${levelTopPct(pointer.db)}%` }}
          />
          <span
            data-testid="station-point-time"
            title={deep ? t("editor.station.sampleAt", { n: sampleOf(pointer.t) }) : undefined}
            className="pointer-events-none absolute top-[3px] z-[9] -translate-x-1/2 rounded-[3px] bg-sky-700 px-[3px] font-mono text-[9.5px] leading-[14px] whitespace-nowrap text-white dark:bg-sky-400 dark:text-background"
            style={{ left: pct(pointer.t) }}
          >
            {timeTag(pointer.t)}
          </span>
        </>
      ) : null}
      {/* Item 22: the readout with − and +. No points: today's, on the line at
          the right (board 75 G, S). With points: a quiet readout of the line's
          range in the lane's bottom-right corner, at full strength on hover
          or keyboard focus; − and + move every point by 3 dB (board 75 Q, R). */}
      {active && canEdit && !lined ? (
        <span
          className="absolute right-1.5 z-[5] inline-flex -translate-y-1/2 items-center gap-0.5 rounded-[4.8px] bg-white px-0.5 py-px ring-1 ring-sky-200 dark:bg-background dark:ring-sky-900"
          style={{ top: flatTop }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            aria-label={t("editor.station.quieter")}
            title={t("editor.station.quieterTip")}
            onClick={() => void ed.commitLevel({ ...lv, gainDb: heldDb(lv.gainDb - 3, 0.5) })}
            className="size-[18px] p-0 text-[13px] text-sky-700 dark:text-sky-400"
          >
            −
          </button>
          <span
            data-testid="station-volume"
            onPointerDown={down("vol")}
            onPointerMove={move}
            onPointerUp={up}
            className="cursor-ns-resize touch-none font-mono text-[10.5px] text-sky-700 dark:text-sky-400"
          >
            {volT}
          </span>
          <button
            type="button"
            aria-label={t("editor.station.louder")}
            title={t("editor.station.louderTip")}
            onClick={() => void ed.commitLevel({ ...lv, gainDb: heldDb(lv.gainDb === -Infinity ? -60 : lv.gainDb + 3, 0.5) })}
            className="size-[18px] p-0 text-[13px] text-sky-700 dark:text-sky-400"
          >
            +
          </button>
        </span>
      ) : null}
      {/* Points wait while deletes or inserts are unsaved (they are on the
          recording's own clock): one short line says so, where they were. */}
      {lined && canEdit && !ed.lineEditable && active ? (
        <span data-testid="station-points-wait" className="pointer-events-none absolute right-[5px] bottom-1 z-[5] text-[11px] text-muted-foreground/70">
          {t("editor.station.pointsAfterSave")}
        </span>
      ) : null}
      {lined && editable && (active || readoutFocus) ? (
        <span
          data-testid="station-line-range"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerEnter={() => setReadoutFocus(true)}
          onPointerLeave={() => setReadoutFocus(false)}
          onFocus={() => setReadoutFocus(true)}
          onBlur={() => setReadoutFocus(false)}
          className={cn(
            "group/range absolute right-[5px] bottom-1 z-[5] inline-flex items-center gap-px rounded-[4px] px-0.5 py-px font-mono transition-colors",
            readoutFocus
              ? "bg-white text-[10.5px] text-sky-700 shadow-[0_0_0_1px_var(--color-sky-200),0_0_0_3px_rgba(0,166,244,.20)] dark:bg-background dark:text-sky-400 dark:shadow-[0_0_0_1px_var(--color-sky-900),0_0_0_3px_rgba(0,188,255,.22)]"
              : "bg-transparent text-[9.5px] text-foreground/50",
          )}
        >
          <button
            type="button"
            aria-label={t("editor.station.lineQuieter")}
            title={t("editor.station.lineQuieterTip")}
            onClick={() => void ed.shiftPoints(-3)}
            className={cn("p-0 text-center font-sans", readoutFocus ? "w-4 text-[12px]" : "w-[11px] text-[10px]")}
          >
            −
          </button>
          {rangeText(points)}
          <button
            type="button"
            aria-label={t("editor.station.lineLouder")}
            title={t("editor.station.lineLouderTip")}
            onClick={() => void ed.shiftPoints(3)}
            className={cn("p-0 text-center font-sans", readoutFocus ? "w-4 text-[12px]" : "w-[11px] text-[10px]")}
          >
            +
          </button>
        </span>
      ) : null}
      {/* Item 21: the fade knobs, where each fade reaches full level (40b).
          No words on the waveform: the Station's (i) explains them (Sam, Nov 2). */}
      {active && canEdit && inView(fadeInAt) ? (
        <button
          type="button"
          data-testid="station-fade-in"
          aria-label={fadeInT}
          title={t("editor.station.fadeTip", { fade: fadeInT })}
          onPointerDown={down("fadeIn")}
          onPointerMove={move}
          onPointerUp={up}
          className={knob}
          style={{ left: fadeInLeft }}
        />
      ) : null}
      {active && canEdit && inView(fadeOutAt) ? (
        <button
          type="button"
          data-testid="station-fade-out"
          aria-label={fadeOutT}
          title={t("editor.station.fadeTip", { fade: fadeOutT })}
          onPointerDown={down("fadeOut")}
          onPointerMove={move}
          onPointerUp={up}
          className={knob}
          style={{ left: fadeOutLeft }}
        />
      ) : null}
    </>
  )
}

/** Board 75 B/D: a small level-only readout right beside the line, flipping
 *  to the left of the pointer away from the lane's left edge. */
function LevelBox({ t: sec, db, va, w, off }: { t: number; db: number; va: number; w: number; off: number }) {
  const f = (sec - va) / w
  const side = f < 0.18 ? { left: `calc(${(f * 100).toFixed(3)}% + ${off}px)` } : { right: `calc(${(100 - f * 100).toFixed(3)}% + ${off}px)` }
  return (
    <span
      data-testid="station-level-box"
      className="pointer-events-none absolute z-[9] inline-flex h-4 -translate-y-1/2 items-center rounded-[3px] border border-border bg-popover px-1 font-mono text-[9.5px] whitespace-nowrap text-foreground shadow-sm"
      style={{ ...side, top: `${levelTopPct(db)}%` }}
    >
      {formatDbValue(db)}
    </span>
  )
}

/** Board 75 P: a point's level, typed, over the point (the track fader's field, board 74). */
function PointField({ left, top, value, label, onDone }: { left: string; top: string; value: number; label: string; onDone(text: string | null): void }) {
  const done = useRef(false)
  const finish = (text: string | null) => {
    if (done.current) return
    done.current = true
    onDone(text)
  }
  return (
    <span
      className="absolute z-[12] inline-flex h-5 w-16 -translate-x-1/2 -translate-y-1/2 items-center gap-0.5 rounded-[4px] border border-sky-500 bg-background px-[5px] font-mono text-[10.5px] text-foreground shadow-[0_0_0_2px_rgba(0,166,244,.20)] dark:border-sky-400 dark:shadow-[0_0_0_2px_rgba(0,188,255,.22)]"
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <input
        autoFocus
        data-testid="station-point-field"
        aria-label={label}
        defaultValue={value === -Infinity ? "−∞" : (Math.round(value * 10) / 10).toString().replace("-", "−")}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === "Enter") finish(e.currentTarget.value)
          else if (e.key === "Escape") finish(null)
        }}
        onBlur={(e) => finish(e.currentTarget.value)}
        className="w-0 min-w-0 flex-1 bg-transparent p-0 outline-none"
      />
      <span aria-hidden className="text-muted-foreground">
        dB
      </span>
    </span>
  )
}

/** Is ⌘ (Ctrl off Apple) held right now? Let go on blur, so a ⌘-Tab away
 *  never leaves the Curve tool stuck on. */
function useModHeld(): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (typeof window === "undefined") return
    const key = isApplePlatform() ? "Meta" : "Control"
    const down = (e: KeyboardEvent) => e.key === key && setHeld(true)
    const up = (e: KeyboardEvent) => e.key === key && setHeld(false)
    const off = () => setHeld(false)
    window.addEventListener("keydown", down)
    window.addEventListener("keyup", up)
    window.addEventListener("blur", off)
    return () => {
      window.removeEventListener("keydown", down)
      window.removeEventListener("keyup", up)
      window.removeEventListener("blur", off)
    }
  }, [])
  return held
}

const TOUCH_ONLY_QUERY = "(hover: none) and (pointer: coarse)"
/** A device whose only pointer is a finger (a phone, an iPad without a
 *  trackpad): nothing hovers before it touches. */
function useTouchOnly(): boolean {
  const get = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(TOUCH_ONLY_QUERY).matches
  const [on, setOn] = useState(get)
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const mq = window.matchMedia(TOUCH_ONLY_QUERY)
    const read = () => setOn(mq.matches)
    mq.addEventListener?.("change", read)
    return () => mq.removeEventListener?.("change", read)
  }, [])
  return on
}
