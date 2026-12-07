// A single timeline clip. Positioned by time; drag the body to move and drag
// the edge grips to stretch start/end. Commits once on pointer-up via onRetime
// (seconds); the parent converts to ms and emits. Hand-rolled with
// window-level pointer listeners (robust when the pointer leaves the card, and
// testable under happy-dom). Read-only files disable drag but still select.
//
// Round 6 (SUB-36): the SOURCE row is frozen (`retimable=false` — no grips,
// no move); a subtitle card on a MEDIA cell renders/edits its independent
// subtitle span (metadata) rather than the source split; drags snap to
// neighboring edges when snapping is on — preview and commit run through the
// same seconds-domain transform, so what you see is what lands.

import { useRef, useState, type ReactNode } from "react"
import { Ellipsis, Rows3, X } from "lucide-react"
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import { referenceCardText } from "@/lib/dub/reference-lane"
import { TRACK_HOVER_FILL_CLASS } from "@/lib/timeline/track-colors"
import { secToPx, pxToSec, clampRange, chipRadiusPx } from "@/lib/timeline/scale"
import {
  MIN_CHIP_GRIP_H_PX,
  MIN_CHIP_LABEL_H_PX,
  MIN_CHIP_META_H_PX,
  MIN_CHIP_REMOVE_H_PX,
  TL_CHIP_BOX_CLASS,
} from "@/lib/timeline/row-metrics"
import { useRowMetrics } from "./useRowMetrics"
import { subtitleMirrorText } from "@/lib/timeline/lanes"
import { subtitleSpanSec } from "@/lib/timeline/lane-timing"
import { snapSpan, SNAP_THRESHOLD_PX } from "@/lib/timeline/snap"
import { readSelectMods, type SelectMods } from "./selection"
import { fmtClock, fmtDragTime } from "./format"
import { DragTimeChip } from "./DragTimeChip"
import type { CellData } from "@/hooks/useCells"
import { isHiddenCell } from "@/lib/cells/hidden"
import { useT } from "@/lib/i18n/I18nProvider"
import { dragSlopPx } from "@/lib/timeline/drag-slop"
import { useTimelineOriginPx } from "./timeline-origin"
import { AppTooltip } from "@/components/ui/tooltip"

const MIN_DUR_SEC = 0.2

/**
 * Below this a chip renders no text at all — no label, no clock, no remove
 * button. It is a plain block, which is what it should be at that size.
 * (AQU-646 round 9)
 *
 * ONE threshold, not two. The first cut staggered it — the clock left at 72px
 * and the label at 40 — because the clock has no `truncate` and slices
 * mid-glyph while the label degrades politely to an ellipsis. Measured against
 * the real episode that was far too eager: 1,064 cues with a median of 1.67s,
 * and at Sam's working zoom 30% of them lost their text and 69% lost their
 * timing, on chips that were perfectly readable. Sam asked for both at 40, and
 * the honest way to give him that is to make the clock degrade the same way the
 * label already does (see `truncate` on the meta row below) rather than to keep
 * hiding it early to hide a rendering flaw.
 */
export const MIN_CARD_TEXT_PX = 40

/**
 * Below this a chip drops its horizontal padding.
 *
 * SEPARATE from the text threshold on purpose, though both were one number for
 * a while. px-2.5 plus two 1px borders is 22px of chrome, and under border-box
 * that is a hard FLOOR on the rendered width — a chip narrower than that gets
 * drawn too wide and spills into its neighbour. So this gate is load-bearing
 * for geometry, not decoration, and it must never be lowered past 22 no matter
 * where the text threshold moves.
 */
const MIN_CARD_PADDING_PX = 24

/**
 * The colored stripe down a chip's left edge. A shared constant because the
 * left resize grip has to start where it ENDS — see below.
 */
const ACCENT_BAR_PX = 3

/**
 * Below this a chip offers no resize grips.
 *
 * The arithmetic: each grip is an 8px target, and the left one starts after the
 * accent bar, so the two together claim 3 + 8 + 8 = 19px. Under about 28px
 * there is no body left between them to grab for a MOVE, and the grips
 * themselves start to overlap — you would be aiming at a target smaller than
 * the pointer. A chip this narrow is also a poor thing to resize by hand: at
 * the widest zoom-out a single pixel is an eighth of a second. Move it, or zoom
 * in to trim it.
 */
const MIN_CARD_GRIP_PX = 28

type DragMode = "move" | "resize-l" | "resize-r"

export interface TimelineCardProps {
  cell: CellData
  pxPerSec: number
  /** Time (s) at the left edge of the track; usually 0. */
  laneStartSec: number
  /** AQU-646 stage 2: "target-subtitle" is a third VARIANT rather than a text
   *  resolver the lane passes in, because it is the DOM's `data-variant` that
   *  tells the two subtitle-shaped rows apart, and because this component stays
   *  the single home of per-variant text policy (see `labelText`). It borrows
   *  the subtitle look wholesale — only the words differ. */
  variant: "subtitle" | "dialogue" | "target-subtitle" | "reference"
  selected: boolean
  /** AQU-928: in the selection, but not the primary chip — a batch-scope
   *  member. Rung more lightly so "the chip the strip describes" stays
   *  visually distinct from "also selected". */
  multiSelected?: boolean
  editable: boolean
  /** Round 6: whether this LANE allows retiming at all (the source row never
   *  does — its split is frozen at import). */
  retimable: boolean
  /** Round 6: edge snapping — candidate edge seconds from the lane. */
  snap?: { enabled: boolean; candidates: number[] }
  /** SUB-53: where this card sits, resolved by the lane's layout. Absent falls
   *  back to the pre-SUB-53 computation (the dubbing answer). */
  span?: { start: number; end: number }
  /** AQU-2204: leave the time range off this card. A file that follows its
   *  recordings shows no SOURCE times anywhere (Sam, Oct 26), so its source
   *  rows' cards carry their words and nothing else. */
  hideTime?: boolean
  /** AQU-2204: the card's length is a stand-in — the line has no times of its
   *  own and no recording yet — so it is drawn dashed and shows no time. */
  standIn?: boolean
  /**
   * AQU-646 round 8: hard walls this card may not cross. Absent = unbounded,
   * which is every lane but the VTT-plus-footage Subtitles track.
   *
   * AQU-1068 item 5 (Sam, 2026-09-09) narrowed what these mean. They used to be
   * the neighbouring cues' near EDGES — no crossing and no overlapping, on the
   * reasoning that cues are a transcript. Overlap is now allowed in full: two
   * speakers talking over each other is a real thing a subtitle says, and the
   * timed exporters already sort by start time. What is left is the one limit
   * that keeps the clock order and the anchor chain agreeing — a card's START
   * stays between its neighbours' STARTS. Hence `maxStartSec`, which bounds
   * where a card may BEGIN; `maxEndSec` bounds where it may END and the
   * subtitle lanes now pass Infinity for it.
   */
  bounds?: { minStartSec: number; maxEndSec: number; maxStartSec?: number }
  /** AQU-928: `mods` is undefined for a plain click (which also seeks) and set
   *  when a modifier made this a selection-building gesture. */
  onSelect(cellId: string, mods?: SelectMods): void
  /** Final bounds in seconds, fired once on pointer-up. */
  onRetime(cellId: string, startSec: number, endSec: number): void
  /** AQU-646: navigate playback to this clip on a CLEAN click (a drag that
   *  moved the pointer >3px is a retime, not a seek). Optional — read-only
   *  surfaces select without seeking. */
  onSeek?(cellId: string): void
  /** AQU-646: offered only on a line a person added that is still empty —
   *  the workspace decides, this just draws the control. */
  onRemove?(cellId: string): void
  /**
   * AQU-2426: a SOURCE recording clip's own menu — a ⋯ on hover (as on a
   * take) and the same menu on a right-click: what the clip is, then Split
   * into lines…. Absent on every other card.
   *
   * AQU-2426 (review, Nov 9): `splitDisabledReason` greys Split into lines…
   * and says why under it: a recording added by web address is streamed, not
   * stored, so it can't be split here.
   */
  recordingMenu?: { details: string; name: string; onSplitIntoLines(): void; splitDisabledReason?: string | null }
  /** AQU-2426: drawn inside the clip after its name and times ("Not split into lines yet"). */
  notice?: ReactNode
}

export function TimelineCard({
  cell,
  pxPerSec,
  laneStartSec,
  variant,
  selected,
  multiSelected,
  editable,
  retimable,
  snap,
  span,
  bounds,
  hideTime = false,
  standIn = false,
  onSelect,
  onRetime,
  onSeek,
  onRemove,
  recordingMenu,
  notice,
}: TimelineCardProps) {
  const t = useT()
  // Round 6: a subtitle card on a media cell shows its INDEPENDENT span.
  const laneSpan = span ?? (variant === "subtitle" ? subtitleSpanSec(cell) : null)
  const startSec = laneSpan?.start ?? cell.startTime ?? 0
  const endSec = laneSpan?.end ?? cell.endTime ?? startSec + MIN_DUR_SEC
  const [drag, setDrag] = useState<{ mode: DragMode; dx: number } | null>(null)
  // Set while a drag gesture moved the pointer — the click event that closes a
  // drag must not also yank playback to the clip's start.
  const movedRef = useRef(false)
  const canRetime = editable && retimable
  // AQU-646 stage 3: how tall this chip is drawn. Outside a timeline (which is
  // what this component's own tests do) the context answers with the shipped
  // 46px row, so every gate below reads exactly as it did before it existed.
  const { chipH } = useRowMetrics()

  // The one span transform shared by drag PREVIEW, READOUT and COMMIT: the
  // per-mode delta, then snapping, then the neighbour walls, then the minimum
  // length. Everything the user can see about a drag comes through here, so the
  // drawn box, the millisecond readout and the value that lands cannot disagree.
  function proposeSpan(mode: DragMode, dxSec: number): { startSec: number; endSec: number } {
    let ns = startSec
    let ne = endSec
    if (mode === "move") {
      ns += dxSec
      ne += dxSec
    } else if (mode === "resize-l") ns += dxSec
    else ne += dxSec
    if (snap?.enabled) {
      const snapped = snapSpan({ start: ns, end: ne }, mode, snap.candidates, SNAP_THRESHOLD_PX / pxPerSec)
      ns = snapped.start
      ne = snapped.end
    }
    // AFTER snapping, deliberately: a neighbour's edge is a legal snap target
    // AND a wall, so a candidate that would land the card past a wall has to
    // lose to the wall. Clamping first would let the snap step step back over it.
    if (bounds) {
      const { minStartSec: lo, maxEndSec: hi, maxStartSec } = bounds
      // The furthest this card may BEGIN. Two sources: an explicit
      // `maxStartSec` (the next cue's start — AQU-1068's order rule), and the
      // end wall minus the card's own length, which is what an end-bounded
      // lane implies. The tighter wins, so a lane passing only one is
      // unaffected by the other.
      const startCeiling = (len: number) =>
        Math.max(lo, Math.min(maxStartSec ?? Number.POSITIVE_INFINITY, hi - len))
      if (mode === "move") {
        // Slide, never squeeze: a move keeps its length and stops at the wall.
        const len = ne - ns
        ns = Math.min(Math.max(ns, lo), startCeiling(len))
        ne = ns + len
      } else if (mode === "resize-l") {
        // The left edge cannot pass the start wall, and cannot swallow the
        // card either.
        ns = Math.min(Math.max(ns, lo), Math.min(maxStartSec ?? Number.POSITIVE_INFINITY, ne - MIN_DUR_SEC))
      } else {
        ne = Math.max(Math.min(ne, hi), ns + MIN_DUR_SEC)
      }
    }
    return clampRange(ns, ne, MIN_DUR_SEC)
  }

  // Computed ONCE per render while a drag is live. Before round 8 the box read
  // a snapped-but-unclamped span while the readout re-derived an unsnapped-but-
  // clamped one — despite a comment claiming they matched — so with snapping on
  // the number under the cursor disagreed with the box being drawn.
  const dragged = drag ? proposeSpan(drag.mode, pxToSec(drag.dx, pxPerSec)) : null

  const originPx = useTimelineOriginPx()
  const left = secToPx((dragged?.startSec ?? startSec) - laneStartSec, pxPerSec) - originPx
  const width = Math.max(
    secToPx((dragged?.endSec ?? endSec) - (dragged?.startSec ?? startSec), pxPerSec),
    secToPx(MIN_DUR_SEC, pxPerSec),
  )

  // Round 9b: the corner shrinks with the chip. A full corner on a 26px
  // chip is a third of its width, and against a dashed neighbour that reads as
  // two shapes interlocking. See chipRadiusPx.
  //
  // Stage 3 caps it by HEIGHT as well, through the existing `maxPx` parameter:
  // a full corner on an 18px band leaves almost no straight edge and the chip
  // reads as a lozenge rather than as a stripe of the track. A third of the
  // height is the cap — at 46px that is still the app's rounded-lg (6px).
  const radiusPx = chipRadiusPx(width, Math.min(6, Math.round(chipH / 3)))

  // Round 9: what there is room to SAY at this width. Stage 3 asks the same
  // question on the other axis, one gate per piece of furniture, because they
  // stop fitting at different heights.
  //
  // A dragging card always shows its text — you are looking straight at it, and
  // its own drag chip is the readout that matters. THAT ESCAPE HATCH OVERRIDES
  // THE WIDTH GATE ONLY. A drag does not change the chip's height, so letting
  // it bypass a height gate would pop a label and a timecode into a 14px band
  // for the duration of the gesture and take them away again on release.
  const fitsLabel = chipH >= MIN_CHIP_LABEL_H_PX
  const showsLabel = fitsLabel && (width >= MIN_CARD_TEXT_PX || Boolean(drag))
  const showsMeta = showsLabel && chipH >= MIN_CHIP_META_H_PX
  const showsRemove = showsLabel && chipH >= MIN_CHIP_REMOVE_H_PX
  // Grips stay while a drag is live, or a resize would cancel itself the moment
  // it dragged the chip below the threshold.
  const showsGrips =
    canRetime && chipH >= MIN_CHIP_GRIP_H_PX && (width >= MIN_CARD_GRIP_PX || Boolean(drag))

  // SUB-11: live preview TIMES during drag; equal to the committed props idle.
  const previewStart = dragged?.startSec ?? startSec
  const previewEnd = dragged?.endSec ?? endSec
  const dragDeltaSec = drag
    ? drag.mode === "resize-r"
      ? previewEnd - endSec
      : previewStart - startSec
    : 0

  function beginDrag(mode: DragMode, e: React.PointerEvent) {
    if (!canRetime) return
    // PRIMARY BUTTON ONLY, AND NOT A MACOS CONTEXT-CLICK. Without this a
    // right-press begins a real retime: `pointerup` calls proposeSpan and
    // EMITS if the pointer moved at all, so a right-drag across a card silently
    // rewrites its timing. `beginTrackDrag` in the gutter has had this guard
    // since it shipped; the two chip drags never got it.
    //
    // BEFORE the stopPropagation, deliberately: bailing first lets the
    // pointerdown bubble, which is harmless (no lane root carries a pointer
    // handler) and leaves the event free to reach a context-menu trigger above.
    if (e.button !== 0 || e.ctrlKey) return
    e.stopPropagation()
    const startX = e.clientX
    // AQU-2491 (review, Nov 9): a finger's tap wanders further than a mouse's.
    const slopPx = dragSlopPx(e.pointerType)
    try {
      ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
    } catch {
      /* happy-dom / unsupported — window listeners still work */
    }
    setDrag({ mode, dx: 0 })
    movedRef.current = false
    const onMove = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) > slopPx) movedRef.current = true
      setDrag((d) => (d ? { ...d, dx: ev.clientX - startX } : d))
    }
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      setDrag(null)
      // AQU-2491 (review, Nov 9): a press that never crossed the drag
      // threshold is a click, and a click retimes nothing. The release used
      // to save the pixel or two the hand slipped.
      if (!movedRef.current) return
      const s = proposeSpan(mode, pxToSec(ev.clientX - startX, pxPerSec))
      if (s.startSec !== startSec || s.endSec !== endSec) {
        onRetime(cell.id, s.startSec, s.endSec)
      }
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
  }

  const isDialogue = variant === "dialogue"
  // AQU-646: a media cell rendered in the SUBTITLE lane is the mirror card of
  // an audio block — it shows the translation once translated, else the
  // transcript (never the filename-ish `original`).
  // COMEANDSEE batch 1 (M1, board 9): a reference card reads "85 · ni se…",
  // its number, then its translation, else its English.
  const isReference = variant === "reference"
  const labelText =
    isReference
      ? referenceCardText(cell)
      : variant === "target-subtitle"
      ? cell.translated
      : isDialogue
        ? cell.transcription || cell.original
        : (cell.medium ?? "text") === "media"
          ? subtitleMirrorText(cell)
          : cell.original
  // AQU-646: a cell that exists but has nothing written in it yet. Dotted means
  // a different thing in each track — on the SUBTITLE track it is exactly this:
  // the cell is real, the words are not here yet. (Source audio uses dotted for
  // the opposite, audio with no cell; the target track only ever uses it to say
  // something is wrong.) A blank chip carries no placeholder text either — an
  // em dash would read as content.
  //
  // Stage 2 adds a fourth reading and no code: on Target subtitles blank means
  // NOT YET TRANSLATED. The test already consults `translated`, which is that
  // row's own text, so an untranslated cue draws the established dashed chip
  // for free — and a cue with a translation but no source (it happens; a
  // translator can get ahead of a missing line) correctly does not.
  const blank = !labelText?.trim() && !cell.translated?.trim()
  // The em-dash placeholder reads as content. A line nobody has written yet
  // shows its timecode and nothing else, in either track.
  const label = blank ? "" : labelText || cell.cellLabel || "—"
  // A hidden line's text card, not the source-audio region it sits on.
  const hiddenLine = isHiddenCell(cell) && !isDialogue
  const castName =
    cell.metadata && typeof cell.metadata.cast_name === "string"
      ? (cell.metadata.cast_name as string)
      : null

  const menuOnClip = Boolean(recordingMenu && isDialogue)
  const card = (
    <div
      data-testid={`tl-card-${cell.id}`}
      role="button"
      tabIndex={0}
      // Space on a just-clicked card toggles the transport (playback-keys
      // honors this opt-in) — a card's activation is selection, already done.
      data-spacebar-transport=""
      data-multi-selected={multiSelected ? "" : undefined}
      data-hidden-line={hiddenLine ? "" : undefined}
      data-stand-in={standIn ? "" : undefined}
      data-tl-drag={drag ? "" : undefined}
      onClick={(e) => {
        // AQU-928: a modified click BUILDS a selection — it must not also yank
        // playback to this clip, which is what makes multi-select usable.
        const mods = readSelectMods(e)
        // Arity matters to spies and to handlers that never learned about
        // `mods`: a plain click stays the one-argument call it always was.
        if (mods) onSelect(cell.id, mods)
        else onSelect(cell.id)
        if (!movedRef.current && !mods) onSeek?.(cell.id)
        movedRef.current = false
      }}
      // AQU-646 stage 2: A RIGHT-CLICK ON A CHIP OPENS NOTHING, DELIBERATELY.
      // `contextmenu` bubbles, and the lane behind this chip is now a
      // context-menu trigger for its TRACK — so without this, right-clicking a
      // take would offer to rename or delete the track it sits on, which is
      // not what the pointer is over. The track menu is for the track; the chip
      // has its own affordances on it already.
      //
      // The result really is nothing at all: the trigger's own document-level
      // listener suppresses the browser's native menu anywhere inside it, and
      // this stops the custom one. That is the intended outcome, not an
      // oversight — noted here because "nothing happened" is otherwise a
      // reasonable thing to file a bug about.
      // AQU-2426: a source recording clip has a menu of its own; its trigger
      // owns `onContextMenu` then and stops the event itself, so the track's
      // menu still never opens over the clip.
      {...(menuOnClip ? {} : {
        onContextMenu: (e: React.MouseEvent) => {
          e.preventDefault()
          e.stopPropagation()
        },
      })}
      onPointerDown={(e) => {
        // …and must not start a retime drag either, or ⌘-clicking a subtitle
        // card would nudge its span.
        if (readSelectMods(e)) return
        beginDrag("move", e)
      }}
      className={cn(
        // Hover fill stays. No colour transition: the pointer is already on
        // the card, so a fade only lags the wash behind it.
        "group absolute flex touch-none select-none flex-col justify-center gap-0.5 border",
        // The row's live geometry, or 10-46-10 outside a timeline.
        TL_CHIP_BOX_CLASS,
        // The padding comes off before the chip gets narrow enough for it to
        // LIE ABOUT THE CHIP'S WIDTH. px-2.5 plus two 1px borders is 22px of
        // chrome, and under border-box that is a hard floor on the rendered
        // box — so a cue shorter than 22px was drawn 22px wide and spilled
        // into its neighbour. That is the "two real chips overlap" Sam saw:
        // the chip was positioned correctly and simply drawn too big. Keyed on
        // width alone rather than `showsLabel`, so a chip being dragged cannot
        // re-inflate itself while you are placing it.
        width >= MIN_CARD_PADDING_PX ? "px-2.5" : "px-0",
        // SUB-11: the drag chip renders above the card bounds, so overflow can't
        // be hidden mid-drag; inner text stays contained by its own `truncate`s.
        drag ? "z-20 overflow-visible" : "overflow-hidden",
        // AQU-646 stage 7: the row's own hue, at the same wash every other
        // clip in the timeline uses, read from the variable the lane
        // publishes. It replaces a hand-written sky pair with its own `dark:`
        // variants — an alpha over the page is already right in both themes.
        //
        // ONLY THE DIALOGUE CARD IS TINTED. A subtitle card is dense text and
        // there are hundreds of them; a wash behind every one would fight the
        // words rather than identify the row, which the gutter's accent bar
        // already does. That asymmetry is the same one the row colours have
        // always had, now said in the shared vocabulary.
        isDialogue
          ? "border-[color:var(--tl-track-hue)] bg-[color:var(--tl-track-gen)] text-foreground"
          : "border-border bg-card text-foreground",
        // Dotted means a different thing in each track (Sam, 2026-08-11). In
        // SUBTITLES it is this: the cell is real, the words are not here yet.
        // The Source track reserves it for the opposite — audio with no cell —
        // so a blank cell there is an ordinary chip with nothing written on it.
        blank && !isDialogue && "border-dashed bg-transparent",
        // COMEANDSEE batch 1 (M1, board 9): another file's line, read-only —
        // dashed, faint, in muted text, whatever it holds.
        isReference && "border-dashed bg-card/55 text-muted-foreground opacity-85",
        // AQU-2204: a stand-in length is not a real time — dashed, like the
        // app's other placeholders, so it never reads as a measured span.
        standIn && "border-dashed",
        selected && "z-10 ring-2 ring-sky-500 ring-offset-1 ring-offset-background",
        // AQU-928: no ring-offset — the lighter, flush ring reads as "also in
        // the selection" next to the primary's offset one.
        !selected && multiSelected && "z-10 ring-2 ring-sky-400/80",
        // AQU-646 stage 7: a source-audio chip answers the pointer in its OWN
        // hue at the hover wash, matching the dotted placeholder between two of
        // them (Sam, 2026-08-27: "hovering any source audio chip region, real
        // or dotted"). It used to go to a neutral grey, which threw the row's
        // colour away at exactly the moment you were pointing at it. Every
        // other card keeps the grey: those rows are dense text, not clips.
        !selected && !multiSelected && !drag && "hover:z-10",
        // …and the FILLED rung, not the lightest one: a dialogue chip already
        // wears `--tl-track-gen`, and both are `background-color`, so the hover
        // replaces the fill instead of layering over it. With the plain hover
        // rung (.18, below the .33 fill) pointing at a chip made it FAINTER —
        // .24 → .12 on source audio, which is where it was obvious enough to
        // report (2026-08-27).
        !selected && !multiSelected && !drag && (isDialogue ? TRACK_HOVER_FILL_CLASS : "hover:bg-muted/30"),
        // Sam's decision: a hidden line is drawn where it sits, faded the way
        // the table fades a revealed hidden row. Its source-audio card is not:
        // the recording under it still plays.
        hiddenLine && "opacity-60",
      )}
      style={{ left: `${left}px`, width: `${width}px`, borderRadius: `${radiusPx}px` }}
    >
      {drag && (
        // SUB-11: live millisecond readout while dragging — anchored to the
        // edge being manipulated; shows the exact value release would commit.
        <DragTimeChip mode={drag.mode} startSec={previewStart} endSec={previewEnd} deltaSec={dragDeltaSec} />
      )}
      <span
        // The card's own identity bar, in the row's hue at full strength —
        // the same solid the gutter's accent and colour dot use.
        className="absolute inset-y-0 left-0 bg-[color:var(--tl-track-hue)]"
        // Follows the card's own corner or it pokes out of a sharpened one.
        style={{
          width: `${ACCENT_BAR_PX}px`,
          borderTopLeftRadius: `${radiusPx}px`,
          borderBottomLeftRadius: `${radiusPx}px`,
        }}
      />
      {onRemove && showsRemove && (
        // Same manners as the slot buttons: nothing at rest, faint on the
        // chip's hover. It must not reach the card's own click, which would
        // select and seek on the way out.
        <AppTooltip content={t("editor.timeline.removeThisLine")}>
          <button
            type="button"
            aria-label={t("editor.timeline.removeThisLine")}
            data-testid={`tl-card-${cell.id}-remove`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onRemove(cell.id)
            }}
            className="absolute right-1 top-1 z-20 flex h-4 w-4 items-center justify-center rounded-lg text-muted-foreground opacity-0 hover:bg-background hover:text-foreground group-hover:opacity-70 focus-visible:opacity-100"
          >
            <X className="h-3 w-3" />
          </button>
        </AppTooltip>
      )}
      {menuOnClip && (
        // As on a take: nothing at rest, shown on the clip's hover; it opens
        // the same menu a right-click does.
        <button
          type="button"
          aria-label={t("editor.splitLines.clipMenuLabel")}
          aria-haspopup="menu"
          data-testid={`tl-card-${cell.id}-more`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            const r = e.currentTarget.getBoundingClientRect()
            e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", {
              bubbles: true, cancelable: true, button: 2, clientX: r.left + r.width / 2, clientY: r.bottom,
            }))
          }}
          className="absolute right-1 top-1 z-20 flex h-4 w-4 items-center justify-center rounded text-foreground/80 opacity-0 transition-opacity hover:bg-background group-hover:opacity-90 focus-visible:opacity-100"
        >
          <Ellipsis className="h-3 w-3" />
        </button>
      )}
      {showsGrips && (
        <span
          aria-hidden
          onPointerDown={(e) => beginDrag("resize-l", e)}
          className="absolute inset-y-0 flex w-2 cursor-ew-resize items-center justify-center opacity-0 group-hover:opacity-100"
          // Starts where the accent bar ENDS. At left-0 its line landed flush
          // against the stripe, and the two read as one thick left edge — which
          // is what made the handle look mis-set to the left next to a right
          // grip that has clear space on both sides (Sam, 2026-08-11).
          style={{ left: `${ACCENT_BAR_PX}px` }}
        >
          <span className="h-4 w-0.5 rounded bg-foreground/30" />
        </span>
      )}
      {/* `dir="auto"` (AQU-2340): the timeline is pinned left to right, and
          the line's words are not. An Arabic line reads right to left on its
          chip, an English one left to right, whatever the interface language. */}
      {showsLabel && <div dir="auto" className="truncate pl-1 text-[11px] leading-tight">{label}</div>}
      {showsMeta && (
      // min-w-0 + truncate: the clock now shrinks to an ellipsis like the label
      // above it instead of wrapping onto extra lines and being sliced
      // mid-glyph by the card's overflow — which is what made narrow chips look
      // like garbage and what the old 72px threshold was really hiding.
      <div className="flex min-w-0 items-center gap-1.5 pl-1 text-[9px] text-muted-foreground">
        {/* NO CAMERA BADGE HERE (Sam, 2026-08-18: "way over cluttered… renders
            poorly at different zooms"). A chip is sized by the clip's duration
            and the vertical zoom, so a fixed-width pill inside it competes with
            the speaker and the clock for room that narrow chips do not have.
            The camera state still shows where it is both readable and useful:
            the header above the dialogue table, which describes ONE selected
            line at a fixed height, and the recording modal, where "on camera"
            is the fact that changes how a take is performed. */}
        {castName && <span dir="auto" className="font-medium text-foreground/80">{castName}</span>}
        {/* AQU-2204: no time on a card whose times aren't shown (a source row
            while the file follows its recordings) or aren't real (a stand-in). */}
        {(drag || (!hideTime && !standIn)) && (
        <span className="truncate font-mono tabular-nums">
          {/* SUB-11: while dragging, show the live preview bounds (ms) rather
              than the stale committed props. */}
          {drag
            ? `${fmtDragTime(previewStart)}–${fmtDragTime(previewEnd)}`
            : `${fmtClock(startSec, true)}–${fmtClock(endSec, true)}`}
        </span>
        )}
        {notice}
      </div>
      )}
      {showsGrips && (
        <span
          aria-hidden
          onPointerDown={(e) => beginDrag("resize-r", e)}
          className="absolute inset-y-0 right-0 flex w-2 cursor-ew-resize items-center justify-center opacity-0 group-hover:opacity-100"
        >
          <span className="h-4 w-0.5 rounded bg-foreground/30" />
        </span>
      )}
    </div>
  )
  if (!menuOnClip || !recordingMenu) return card
  return (
    <ContextMenu>
      <ContextMenuTrigger render={card} />
      <ContextMenuContent className="w-56" data-testid={`tl-card-${cell.id}-menu`}>
        <div className="flex flex-col gap-0.5 px-2 py-1.5 text-xs text-muted-foreground">
          <span>{recordingMenu.details}</span>
          <span className="truncate">{recordingMenu.name}</span>
        </div>
        <ContextMenuSeparator />
        <ContextMenuItem data-testid={`tl-card-${cell.id}-split-lines`}
          disabled={Boolean(recordingMenu.splitDisabledReason)}
          onClick={() => { if (!recordingMenu.splitDisabledReason) recordingMenu.onSplitIntoLines() }}>
          <Rows3 className="mr-2 h-3.5 w-3.5 shrink-0" />
          <span className="flex min-w-0 flex-col">
            <span>{t("editor.splitLines.menuItem")}</span>
            {recordingMenu.splitDisabledReason ? (
              <span data-testid={`tl-card-${cell.id}-split-lines-reason`} className="text-xs text-muted-foreground">
                {recordingMenu.splitDisabledReason}
              </span>
            ) : null}
          </span>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
