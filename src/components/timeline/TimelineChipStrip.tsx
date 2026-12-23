// What the CURRENT chip is — the selected one, else the one sounding, else the
// last one touched — split across the two columns of the media band.
//
// 2026-08-07 this was one strip spanning the whole width. 2026-08-08 the band
// below it split at the divider (video | text), the strip's header moved with
// the text column, and the timing pills came along for the ride — which was
// wrong: Source/Target/Diff/Overlap describe the CHIPS ON THE TIMELINE, not the
// dialogue list beneath. So the two halves now live where their subject does:
//
//   TimelineTimingRow — the numbers, full width at the bottom of the timeline
//     block, ending that section (Sam: "those times are then just listed down
//     there at the bottom").
//   MediaTextHeader   — the section label, the line's Speaker/Camera, and the
//     segment navigator, heading the text column opposite the Video header.
//
// The timing row keeps every `tl-detail*` testid: three browser passes read
// them (media-table-sync, overlap-backdrag, sub53) and none of them care which
// component does the rendering.

import { VolumeX } from "lucide-react"
import { fmtClock } from "./format"
import { MISSING_AUDIO_MESSAGE } from "@/lib/audio/play-queue"
import { NoteOnClick } from "@/components/ui/info-note"
import { uiSlotRef } from "@/lib/ui-slots"
import type { CellData } from "@/hooks/useCells"
import type { CameraState } from "@/lib/sync/cells-read-types"
import type { PairingReadout } from "@/lib/dub/reference-lane"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat, type LocaleFormatters } from "@/lib/i18n/format"
import {
  TranscribeSelectionControls,
  type TranscribeSelectionControlsProps,
} from "./TranscribeSelectionControls"

/** The current dub chip's own numbers, computed by TimelineEditor (this
 *  component never reads lane geometry). Null when there is no measured dub. */
export type ChipStats =
  | {
      kind: "dubbing"
      /** A split take reads as one: its first piece's start… */
      startSec: number
      /** …to its last piece's end. */
      endSec: number
      /** The sound it keeps — a split take's pieces added up, not the span. */
      durationSec: number
      /** AQU-1767: how many pieces the take is cut into; absent when whole. */
      pieces?: number
      /** Dub start − original start: negative when the dub begins BEFORE its
       *  verse. Shown only in the Diff pill's hover. */
      startDiffSec: number | null
      /** Original end − dub end: negative when the dub outruns its verse.
       *  Shown only in the Diff pill's hover. */
      endDiffSec: number | null
      /** 2026-08-08 (Sam): the headline Diff — source duration − target
       *  duration (= startDiff + endDiff), positive exactly when the target
       *  is shorter. INFORMATIONAL (2026-08-06): a difference can be
       *  intentional — never styled as a warning. */
      durationDiffSec: number | null
      /** How much this chip double-sounds over the PREVIOUS chip
       *  (trespasser-gated, masked when that width is a guess). */
      headOverlapSec: number | null
      /** …and over the NEXT one. Overlap is ALWAYS a problem — shown red;
       *  both sides at once render as two labeled pills. */
      tailOverlapSec: number | null
    }
  | {
      /** Free timing (2026-08-06): file-clock ranges are meaningless
       *  against the re-flowed track — durations are the only honest
       *  numbers, so that's all this variant carries. */
      kind: "free"
      srcDurationSec: number | null
      tgtDurationSec: number | null
    }
  | null

export interface TimelineChipStripProps {
  cell: CellData | null
  chipStats?: ChipStats
  /** The current clip's stored recording is permanently gone (404). Shows a
   *  compact red pill — the chip's corner badge and the transport agree. */
  audioMissing?: boolean
  /** COMEANDSEE batch 1 (D2, board 9): on a Dub, the line reads as "Heard 19:
   *  …" and is followed by its subtitles' "Subtitle 85: …". */
  pairing?: PairingReadout | null
}

const ONE_DECIMAL = { minimumFractionDigits: 1, maximumFractionDigits: 1 }

/** One-decimal, explicitly signed seconds (− is the typographic minus so the
 *  readouts match the rest of the strip). */
function signedSec(format: LocaleFormatters, sec: number): string {
  const tenths = Math.round(sec * 10) / 10
  return `${tenths < 0 ? "−" : "+"}${format.duration(Math.abs(tenths), "second", ONE_DECIMAL)}`
}

function Pill({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-foreground/80">
      {children}
    </span>
  )
}

/** The compact segment-navigator slot on the strip's right (Sam 2026-08-07):
 *  EditorTable PORTALS its MilestoneNavigator here — the nav's items and
 *  scroll handlers live in the table, but the strip row is where it sits.
 *  The data-chapter-nav-slot marker drives the nav's own width-collapse; the
 *  [&_button] overrides shrink its size-8 buttons to a strip-friendly h-7. */
function StripNavSlot() {
  return (
    <div
      // Registered as a named slot: the strip is itself portaled into the
      // media band now, so it commits AFTER the table — a querySelector in the
      // table's mount effect would run before this exists and never retry.
      ref={uiSlotRef("strip-nav")}
      data-strip-nav-slot=""
      data-chapter-nav-slot=""
      data-testid="tl-strip-nav"
      // w-72 = the nav's xl-mode width exactly (fixed 224px trigger + two
      // 32px arrows) — anything narrower and the buttons run off-screen.
      // The 45% cap that used to sit here was written for the full-width strip;
      // once this header became the TEXT COLUMN's alone, 45% fell below 288px
      // and squeezed a control that cannot shrink (its xl sizing is keyed to
      // the viewport, not this box), leaving it scrolling inside its own slot.
      // The header has room for it at every width the table is allowed to be.
      className="ms-auto w-72 max-w-full shrink-0 empty:hidden [&_button]:h-7 [&_button]:text-[11px]"
    />
  )
}

/**
 * The timeline's own bottom row: what the current chip measures. Full width
 * under the lanes, closing the timeline section off from the band below.
 */
export function TimelineTimingRow({ cell, chipStats, audioMissing, pairing }: TimelineChipStripProps) {
  const t = useT()
  const format = useFormat()
  const start = cell?.startTime ?? 0
  const end = cell?.endTime ?? start

  return (
    <div className="flex items-center gap-2 border-t border-border px-4 py-2">
      {!cell ? (
        <div data-testid="tl-detail-empty" className="flex min-w-0 items-center text-xs text-muted-foreground">
          {t("workspace.chipStrip.selectClipPrompt")}
        </div>
      ) : (
      <div
        data-testid="tl-detail"
        data-cell-id={cell.id}
        className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground"
      >
        {/* Free timing: no ranges — the file clock doesn't match the
            re-flowed track. Durations only (2026-08-06). */}
        {chipStats?.kind === "free" ? (
          <>
            {chipStats.srcDurationSec != null && (
              <Pill>
                <span data-testid="tl-detail-src-duration" className="font-mono tabular-nums">
                  {t("workspace.chipStrip.sourceLabel")} {format.duration(chipStats.srcDurationSec, "second", ONE_DECIMAL)}
                </span>
              </Pill>
            )}
            {chipStats.tgtDurationSec != null && (
              <Pill>
                <span data-testid="tl-detail-tgt-duration" className="font-mono tabular-nums">
                  {t("workspace.chipStrip.targetLabel")} {format.duration(chipStats.tgtDurationSec, "second", ONE_DECIMAL)}
                </span>
              </Pill>
            )}
          </>
        ) : pairing ? (
          <>
            <Pill>
              <span data-testid="tl-detail-heard" className="font-mono tabular-nums">
                {pairing.heard
                  ? t("workspace.chipStrip.heardRange", { number: pairing.heard, range: `${fmtClock(start, true)}–${fmtClock(end, true)}` })
                  : `${fmtClock(start, true)}–${fmtClock(end, true)}`}
              </span>
            </Pill>
            {pairing.subtitles && (
              <Pill>
                <span data-testid="tl-detail-subtitles" className="font-mono tabular-nums">
                  {t(pairing.subtitles.count > 1 ? "workspace.chipStrip.subtitlesRange" : "workspace.chipStrip.subtitleRange", {
                    first: pairing.subtitles.first,
                    last: pairing.subtitles.last,
                    range: `${fmtClock(pairing.subtitles.startSec, true)}–${fmtClock(pairing.subtitles.endSec, true)}`,
                  })}
                </span>
              </Pill>
            )}
          </>
        ) : (
          <Pill>
            <span data-testid="tl-detail-src-range" className="font-mono tabular-nums">
              {chipStats ? `${t("workspace.chipStrip.sourceLabel")} ` : ""}
              {/* `dir="ltr"` (AQU-2498, review, Nov 9): a time range runs left
                  to right in every language, as the timeline above does
                  (AQU-2340). The row keeps the interface's direction for its
                  words, but after an Arabic or Urdu label the browser reads
                  the digits as Arabic numbers and put the end first
                  (0:08.8–0:04.5). An element with `dir` is its own run, so
                  only the range is pinned, never the label with it. */}
              <span dir="ltr">{fmtClock(start, true)}–{fmtClock(end, true)}</span>
              {/* A pipe, not a middot: the range already contains a dash, and
                  at this size the dot read as part of the numbers (Sam,
                  2026-08-21). */}
              {" | "}
              {format.duration(end - start, "second", ONE_DECIMAL)}
            </span>
          </Pill>
        )}
        {/* i18n-exempt "dubbing" is a ChipStats union tag, not copy */}
        {/* i18n-exempt "dubbing" is a ChipStats union tag, not copy */}
        {chipStats?.kind === "dubbing" && (
          <Pill>
            <span data-testid="tl-detail-dub-range" className="font-mono tabular-nums">
              {t("workspace.chipStrip.targetLabel")}{" "}
              {/* Left to right, as the Source range is (AQU-2498). */}
              <span dir="ltr">{fmtClock(chipStats.startSec, true)}–{fmtClock(chipStats.endSec, true)}</span>
              {" | "}
              {chipStats.pieces != null && chipStats.pieces > 1 && (
                <span data-testid="tl-detail-pieces">
                  {t("workspace.chipStrip.pieceCount", { count: chipStats.pieces })}
                  {" · "}
                </span>
              )}
              <span data-testid="tl-detail-duration">{format.duration(chipStats.durationSec, "second", ONE_DECIMAL)}</span>
            </span>
          </Pill>
        )}
        {/* i18n-exempt "dubbing" is a ChipStats union tag, not copy */}
        {chipStats?.kind === "dubbing" &&
          chipStats.durationDiffSec != null &&
          (() => {
            // One-decimal display; the sign follows the DISPLAYED value.
            // INFORMATIONAL by decision (2026-08-06): a length difference can
            // be intentional — chip OVERLAP below is the warning. The hover
            // keeps the halves for anyone who needs to know WHERE it differs
            // (2026-08-08).
            const parts = [
              chipStats.startDiffSec != null
                ? t("workspace.chipStrip.diffStartDetail", { value: signedSec(format, chipStats.startDiffSec) })
                : null,
              chipStats.endDiffSec != null
                ? t("workspace.chipStrip.diffEndDetail", { value: signedSec(format, chipStats.endDiffSec) })
                : null,
            ].filter((part): part is string => part !== null)
            return (
              <Pill>
                {/* Where it differs opens on a click of it, never a hover
                    (AQU-2260). */}
                <NoteOnClick
                  note={
                    parts.length > 0
                      ? t("workspace.chipStrip.durationDiffTooltipWithDetail", { detail: parts.join(" · ") })
                      : t("workspace.chipStrip.durationDiffTooltip")
                  }
                >
                  <span data-testid="tl-detail-diff" className="font-mono tabular-nums">
                    {t("workspace.chipStrip.diffLabel")} {signedSec(format, chipStats.durationDiffSec)}
                  </span>
                </NoteOnClick>
              </Pill>
            )
          })()}
        {/* Overlap: one side → one plain pill (today's shape); BOTH sides →
            two labeled pills, because a single summed number would say
            nothing about where the collision is (Sam 2026-08-08). */}
        {/* i18n-exempt "dubbing" is a ChipStats union tag, not copy */}
        {chipStats?.kind === "dubbing" &&
          chipStats.headOverlapSec != null &&
          chipStats.tailOverlapSec != null && (
            <>
              {/* Which neighbour it runs over opens on a click of the pill,
                  never a hover (AQU-2260). */}
              <Pill>
                <NoteOnClick note={t("workspace.chipStrip.startOverlapTooltip")}>
                  <span
                    data-testid="tl-detail-overlap-start"
                    className="font-mono tabular-nums font-semibold text-red-600 dark:text-red-400"
                  >
                    {t("workspace.chipStrip.startOverlapValue", { sec: format.number(chipStats.headOverlapSec, ONE_DECIMAL) })}
                  </span>
                </NoteOnClick>
              </Pill>
              <Pill>
                <NoteOnClick note={t("workspace.chipStrip.endOverlapTooltip")}>
                  <span
                    data-testid="tl-detail-overlap-end"
                    className="font-mono tabular-nums font-semibold text-red-600 dark:text-red-400"
                  >
                    {t("workspace.chipStrip.endOverlapValue", { sec: format.number(chipStats.tailOverlapSec, ONE_DECIMAL) })}
                  </span>
                </NoteOnClick>
              </Pill>
            </>
          )}
        {/* i18n-exempt "dubbing" is a ChipStats union tag, not copy */}
        {chipStats?.kind === "dubbing" &&
          (chipStats.headOverlapSec == null) !== (chipStats.tailOverlapSec == null) && (
            <Pill>
              <NoteOnClick note={t("workspace.chipStrip.eitherOverlapTooltip")}>
                <span
                  data-testid="tl-detail-overlap"
                  className="font-mono tabular-nums font-semibold text-red-600 dark:text-red-400"
                >
                  {t("workspace.chipStrip.overlapValue", {
                    sec: format.number(chipStats.headOverlapSec ?? chipStats.tailOverlapSec ?? 0, ONE_DECIMAL),
                  })}
                </span>
              </NoteOnClick>
            </Pill>
          )}
        {audioMissing && (
          <Pill>
            <span
              data-testid="tl-detail-audio-missing"
              role="status"
              className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400"
            >
              <VolumeX className="h-3 w-3 shrink-0" />
              {MISSING_AUDIO_MESSAGE}
            </span>
          </Pill>
        )}
      </div>
      )}
    </div>
  )
}

/**
 * The text panel's context row, under its strip: whatever the current line
 * says about ITSELF (who speaks it, how it is shot), the transcribe controls
 * while chips are selected, and the segment navigator — deliberately NOT the
 * timings, which belong to the timeline, and deliberately still the
 * navigator, which walks this list.
 *
 * Media redesign, layout: no heading and no layout controls any more. The
 * panel's strip above names it ("Text") and carries Full screen, Fold and ⋯,
 * and the row hides itself when it has nothing to say.
 */
export function MediaTextHeader({
  cell,
  castName: castNameOverride,
  cameraState: cameraStateOverride,
  transcribe,
}: {
  cell: CellData | null
  /**
   * AQU-646 stage 6: the character, resolved through the cue's LINKS by
   * `resolveCueCharacter` (already "A / B" when a heard line covers two
   * speakers). An audio cue carries no `cast_name` of its own — the
   * spreadsheet is keyed to the subtitle cells — so without this the header
   * went blank the moment a cue was selected, which since stage 4 is always.
   *
   * Optional, and undefined leaves the cell's own name in charge, so every
   * arrangement without audio cues renders exactly as it did.
   */
  castName?: string | null
  /** Ditto for the camera, merged to "mixed" when the linked lines disagree. */
  cameraState?: CameraState | null
  /**
   * AQU-646 stage 3e: the section-scoped transcribe controls, which used to be
   * a full-width row of their own under the lanes.
   *
   * NULL WHEN NOTHING IS SELECTED, and that is the whole point of the move
   * (Sam, 2026-08-25) — the old row was permanently on screen advertising a
   * greyed-out button. The caller owns the selection, so the caller decides;
   * this header just gives them somewhere to sit.
   *
   * They live HERE rather than on the timeline because they act on CELLS. The
   * timing readout below acts on chips and stays where it is.
   */
  transcribe?: TranscribeSelectionControlsProps | null
}) {
  const t = useT()
  const isDialogue = (cell?.medium ?? "media") === "media"
  const ownCastName =
    cell?.metadata && typeof cell.metadata.cast_name === "string"
      ? (cell.metadata.cast_name as string)
      : null
  const castName = castNameOverride ?? ownCastName
  // The cell's own state stays gated on `isDialogue` — a text cell's camera
  // pill was hidden on purpose. A RESOLVED state has already earned its way
  // here through a link, so it is shown whatever kind of cell is selected;
  // that is the entire point of resolving it.
  const cameraState = cameraStateOverride ?? (cell && isDialogue ? cell.cameraState : null)

  // ONE shared row in every state: the nav slot must keep its DOM identity
  // across selection changes, because the table portals into it.
  return (
    <div
      data-testid="tl-dialogue-header"
      // Hidden while every child is empty — nothing selected, no navigator
      // (a file without chapters) — so an empty row never sits under the strip.
      className="flex items-center gap-2 border-b border-border bg-muted/20 px-3 py-1 [&:not(:has(>:not(:empty)))]:hidden"
    >
      {castName && (
        <Pill>
          {t("editor.timeline.chipSpeaker")} <b className="font-semibold text-foreground">{castName}</b>
        </Pill>
      )}
      {cameraState && (
        <Pill>
          {t("editor.timeline.chipCamera")} <b className="font-semibold text-foreground">{cameraState}</b>
        </Pill>
      )}
      {/* Before the nav, which carries `ms-auto` — so these sit next to the
          label and the navigator stays pinned to the right wall. */}
      {transcribe && <TranscribeSelectionControls {...transcribe} />}
      <StripNavSlot />
    </div>
  )
}
