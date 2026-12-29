// The take that PLAYS for a line, at the top of its Recording tab (Sam,
// 2026-09-29): what it is, how it compares with the text, its shape to play
// and trim, and — only when the words differ — its transcript. The line's
// other takes are listed under it by the tab (TakesStrip, variant "tab").
// Validation is not here: the line's own audio check, just above the expanded
// cell, judges this very take.
//
// Extracted from EditorTable's Recording tab (2026-08-22, review feedback) for
// one reason: a subtitle line's takes do not necessarily live ON that line.
// In the dubbing arrangement a take hangs off the HEARD LINE that performs it —
// a cell in the hidden audio-cue sibling file — so an expanded row may need to
// show several takes owned by several different cells in another file. Hooks
// cannot be called in a loop, so each take needs its own component instance;
// that is what this is.
//
// THE OWNER IS THE WHOLE POINT. Every read and every write here is scoped to
// `owner` — the cell that actually holds the take — never to the row the block
// happens to be rendered in. `useCellAudio` takes an explicit `fileId` (used
// only for the R2 read), and `transcribeCell` / `emitCellAudioAttach` take the
// owner's own `fileId`/`id`, so pointing this at a cue in the sibling file
// lands every effect on that cue. The single deliberate exception is
// `onUseAsCellText`, which fills the ROW's target text — that is the text
// surface the reader is looking at.

import { useCallback, useMemo, useRef, useState, type CSSProperties } from "react"
import { AudioWaveform, Combine, FileClock, GraduationCap, Mic, Pencil, Trash2 } from "lucide-react"
import { openInStation, useStationAvailable } from "@/lib/station/target"
import { STATION_PICKS } from "@/lib/station/picks"

import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { NoteOnClick } from "@/components/ui/info-note"
import { TakeTextVerdict } from "./audio/TakeTextVerdict"
import { takeApproved, transcriptVerdict } from "@/lib/audio/transcript-verdict"
import type { RecordingTextDrift } from "@/lib/audio/text-drift"
import { TakeWaveform } from "./audio/TakeWaveform"
import { TakeTimeReadout } from "./audio/TakeTimeReadout"
import { CellTranscriptPreview } from "./CellTranscriptPreview"
import { mayRetranscribeTake, takeTranscriptHumanCorrected } from "@/lib/transcript-cleanup/rows"
import { loadTranscriptCorrections } from "@/lib/store/transcript-corrections-store"
import { CellTranscribeBadge } from "./CellTranscribeBadge"
import { DenoiseButton } from "./audio/DenoiseButton"
import { useCellAudio, type UseCellAudioResult } from "@/hooks/useCellAudio"
import { keptWindowSec, piecesWindowSec, type KeptWindow } from "@/lib/audio/kept-window"
import { takeTrackVars, tracksForTakesIn } from "@/lib/timeline/take-colors"
import { TRACK_DOT_CLASS } from "@/lib/timeline/track-colors"
import { minHeadTrimSec } from "@/lib/timeline/lane-timing"
import { persistTakeTrim, trimMs } from "@/lib/audio/persist-trim"
import { pieceStretchOf, playingInSlot, recordTakeWindowRun } from "@/lib/history/take-steps"
import { useTranscribeStatus } from "@/lib/audio/transcribe-status"
import { transcribeTake } from "@/lib/audio/transcribe-take"
import { isGeneratedTake } from "@/lib/audio/track-audio"
import { saveTranscript } from "@/lib/transcript-cleanup/save"
import { tokenizeWords } from "@/lib/audio/timings"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { fmtShortCalendarDate } from "@/lib/format-date"
import { DateTooltip } from "@/components/ui/date-tooltip"
import type { CellData } from "@/hooks/useCells"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CodexCell, WordTiming } from "@/lib/codex-editor/types"
import type { FrontierSession } from "@/lib/frontier/types"
import { AudioValidationControl } from "./cell/AudioValidationControl"
import { namedCellRef } from "@/lib/cell-named-ref"
import { PiecesApproved } from "./audio/PiecesApproved"
import { useAudioValidation } from "@/hooks/useAudioValidation"
import { hasOwnRecordingLeft, removeTake, removeWholeTake, renameTake, renameWholeTake } from "@/lib/audio/take-actions"
import { splitTakeName, takeDisplayName } from "@/lib/audio/take-groups"
import { pieceGroupOf, type AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"
import { TakesStrip, nextTakeLabel } from "@/components/AudioRecorder/TakesStrip"
import { attachmentOutFrom } from "@/lib/audio/cut-take"
import { GENERATED_VOICE_SLOT, programmeTrackSlots, RECORDING_SLOT, slotsForTrack, trackIdForSlot } from "@/lib/timeline/track-slots"
import { formatTakeSeconds, takePlayedMs } from "@/lib/audio/take-length"
import { useInRouterContext, useNavigate } from "react-router-dom"
import { isVoiceChangedAudioId } from "@/lib/audio/change-voice"
import { joinTakePieces } from "@/lib/audio/join-pieces"
import { audioIdSeededWith } from "@/lib/audio/upload"
import { toUserFacingError } from "@/lib/errors/user-error"

export interface CellTakeBlockProps {
  project: ProjectRecord
  /**
   * The cell that HOLDS this recording — the row's own cell for its own audio,
   * or a linked audio cue for a heard line's take. Its `fileId` is where every
   * write goes, so it must be the cue sibling's id for a linked take (cells
   * from `useAudioCueCells` already carry it).
   */
  owner: CellData
  /** Which of the owner's attachments to sound. Defaults to its recorded
   *  selection; the generated-voice block passes its own. */
  audioId?: string | null
  /** Word timings for that attachment, when it has been transcribed. */
  timings?: readonly unknown[] | null
  /**
   * The words this take should say — what its transcript is compared with:
   * the row's text for its own take, the text of every line a heard line
   * performs for that heard line's. Null when nothing can say which words it
   * should say (a heard line saying one part of a split line).
   */
  cellText: string | null
  editable: boolean
  username: string
  session: FrontierSession | null
  /** Open the recorder on this take's owner, recording onto `slot`. */
  onOpenRecording?: (cellId: string, slot?: string) => void
  /** Put the transcript into the ROW's target text (not the owner's). Absent
   *  where the take does not say exactly the row's text (a heard line shared
   *  with other lines, or one part of a split line). */
  onUseAsCellText?: (transcript: string) => void
  /** Flush + revalidate after a write. Given the OWNER's id. */
  onCommitted?: (cellId: string) => void | Promise<void>
  /** A line above the take saying where it lives. Only a heard line's take
   *  needs one — the row's own audio is self-evident. */
  header?: React.ReactNode
  /** Generated voice: no transcribe and no correcting — it is not a
   *  performance anybody recorded. Its noise can be removed, as in the
   *  Station: the cleaned take keeps its voice, place and level. */
  readOnlyTranscript?: boolean
  /**
   * Play this recording on the row's existing player. The cell highlight reads
   * that player's clock; a second player here would sound the take without
   * ever moving the highlight. Omit for a linked take the row does not play.
   */
  controller?: UseCellAudioResult
  /** AQU-1462: lane the member is working in. Omitted for the default lane. */
  targetLang?: string
  /** When and by whom the take was made, and whether the text has changed
   *  since — read once by the tab for all of a line's takes. */
  provenance?: RecordingTextDrift | null
  /** The owner's last RECORDING was deleted here — the workspace resets the
   *  target row it justified, as it does for a delete in the recorder. */
  onLastTakeRemoved?: (cellId: string) => void
  /**
   * The file whose timeline this take is on, for its track's colour. The
   * owner's own file, except for a heard line's take: that lives in the
   * hidden audio-cue sibling while its tracks are the subtitle file's.
   */
  trackFileId?: string
  /**
   * The track this take sits on, named before the take's own name — given
   * when the line has takes on more than one track, where every track's first
   * take is a "Take 1" (Sam, 2026-09-30).
   */
  trackName?: string | null
  /**
   * AQU-1767 (Sam, 2026-10-14): the take that plays was SPLIT — its live
   * pieces, in clip order. It shows as one take ("Take 1 · split in 2"): one
   * waveform with the pieces lit and the cuts marked, Transcribe and Remove
   * noise on the whole take, delete removing every piece, and a row per piece
   * under it (play, approve, rename, delete). Each piece is approved and named
   * on its own there (decision 7), so the take itself takes no vote. Absent,
   * or one piece: a take as before.
   */
  pieces?: readonly AudioAttachmentOut[]
  /** The line's take history, already read by the tab — for the piece rows. */
  takesHistory?: ReadonlyMap<string, RecordingTextDrift>
  /**
   * AQU-1758 / AQU-2291: "Train a voice from this recording" — opens New
   * voice on the Train voice tab with this take as its first recording.
   * Offered on a person's take only. Absent hides it.
   */
  onTrainFromTake?: () => void
  /** The line's name as its row reads it ("GEN 1:1", "row 4"): what a
   *  screen reader hears on the approve check, for a holder with no name of
   *  its own. */
  cellRef?: string
}

type BadgeProps = React.ComponentProps<typeof CellTranscribeBadge>

/** The transcription badge, plus "Change model" (Preferences → Local models)
 *  when a router is mounted to navigate with. Some isolated renders of this
 *  block have no router; they get the badge without that action. */
function TranscribeBadge({ routed, projectId, ...badge }: BadgeProps & { routed: boolean; projectId: string }) {
  return routed
    ? <RoutedTranscribeBadge projectId={projectId} {...badge} />
    : <CellTranscribeBadge {...badge} />
}

function RoutedTranscribeBadge({ projectId, ...badge }: BadgeProps & { projectId: string }) {
  const navigate = useNavigate()
  return (
    <CellTranscribeBadge
      {...badge}
      onChangeModel={() => navigate(`/preferences/local-models?project=${encodeURIComponent(projectId)}`)}
    />
  )
}

export function CellTakeBlock(props: CellTakeBlockProps) {
  if (props.controller) return <CellTakeBlockView {...props} controller={props.controller} />
  return <CellTakeBlockOwned {...props} />
}

function CellTakeBlockOwned(props: Omit<CellTakeBlockProps, "controller">) {
  const selectedAudioId = props.audioId ?? props.owner.selectedAudioId ?? undefined
  const cellForAudio = useMemo(
    () =>
      ({
        metadata: { attachments: props.owner.attachments, selectedAudioId },
      }) as unknown as CodexCell,
    [props.owner.attachments, selectedAudioId],
  )
  const controller = useCellAudio(props.project, cellForAudio, props.owner.fileId)
  return <CellTakeBlockView {...props} controller={controller} />
}

function CellTakeBlockView({
  project,
  owner,
  audioId,
  timings,
  cellText,
  editable,
  username,
  session,
  onOpenRecording,
  onUseAsCellText,
  onCommitted,
  header,
  readOnlyTranscript = false,
  controller,
  targetLang,
  provenance = null,
  onLastTakeRemoved,
  trackName = null,
  trackFileId,
  pieces,
  takesHistory,
  onTrainFromTake,
  cellRef,
}: CellTakeBlockProps & { controller: UseCellAudioResult }) {
  const { t, locale } = useI18n()
  const format = useFormat()
  const transcriptPreviewRef = useRef<HTMLDivElement | null>(null)
  // AQU-2327: the Station's way in from here shows while the Station exists.
  const stationHere = useStationAvailable() && STATION_PICKS.wayIn.recordingTabButton

  const selectedAudioId = audioId ?? owner.selectedAudioId ?? undefined
  const attachment = selectedAudioId ? owner.attachments?.[selectedAudioId] : undefined
  const lineRefFor = namedCellRef(owner) ?? cellRef ?? owner.id
  // AQU-490. This block shows ONE take, so the control gets one — but built
  // through the same adapter the gutter uses, so the project's role floor,
  // allowlist and self-validation rule all apply identically here.
  const audioValidation = useAudioValidation({
    project,
    fileId: owner.fileId,
    cellId: owner.id,
    username,
    onCommitted,
    jwt: session?.jwt ?? null,
    ...(targetLang ? { targetLang } : {}),
    surface: "recording-tab",
  })
  const split = pieces && pieces.length > 1 ? pieces : null
  // A split take has no vote of its own: each piece is approved on its row
  // below (decision 7, replacing Sam's 2026-10-15 ruling that the take was
  // approved whole from here). It says how many of them are, read-only (Sam,
  // 2026-10-22).
  const validationTakes = split ? [] : audioValidation.takeFor(owner, selectedAudioId)
  const pieceVotes = split
    ? audioValidation.takesFor({
        attachments: Object.fromEntries(split.map((p) => [p.audioId, p])),
        selectedBySlot: { [split[0].slot]: split[0].audioId },
      })
    : []

  // AQU-1217: the part of the clip that plays for this line — the take's
  // stored trim, or, for an imported source-audio section, the section itself.
  // TakeWaveform applies it to the player; this block used to play the whole
  // file (an untrimmed take, and on a source section the entire reading).
  const piecesWindow = useMemo(() => (split ? piecesWindowSec(split) : null), [split])
  // A cleaned take's original, for Revert to paint at once.
  const originalId = (split ? split[0].referenceAudioId : attachment?.referenceAudioId) ?? null
  const originalAtt = originalId ? owner.attachments?.[originalId] : undefined
  const originalTake = originalId && originalAtt
    ? attachmentOutFrom(originalId, originalAtt, originalAtt.slot ?? split?.[0].slot ?? attachment?.slot
      ?? (isGeneratedTake(owner, selectedAudioId, attachment) ? GENERATED_VOICE_SLOT : "recording"))
    : null
  const kept: KeptWindow = piecesWindow
    ? { start: piecesWindow.start, end: piecesWindow.end, kind: "trim" }
    : keptWindowSec(owner, selectedAudioId, attachment)
  // AQU-2235: the one rule the timeline and the takes list ask too — an added
  // track's AI voice sits in its single slot, known by its `voiceId`.
  const isGenerated = isGeneratedTake(owner, selectedAudioId, attachment)
  // AQU-2495 (review, Nov 9): a take's clip may start before 0:00; its sound
  // may not (`minHeadTrimSec`).
  const startFloorSec = attachment ? minHeadTrimSec(owner, attachment) : 0
  // Trimmed where it is shown (Sam, 2026-09-25): the edit lands on the cell
  // that HOLDS the take — a linked heard-line take writes to its cue.
  const commitTrim = useCallback((start: number | null, end: number | null) => {
    if (!selectedAudioId || !attachment) return
    // AQU-2492 (review, Nov 9): the same trim on the timeline is an Undo step,
    // and here it was none, so ⌘Z straight after it undid something else
    // (possibly on another line). The step and its guard are the timeline's.
    const before = { trimStartMs: attachment.trimStartMs ?? undefined, trimEndMs: attachment.trimEndMs ?? undefined }
    const after = { trimStartMs: trimMs(start) ?? undefined, trimEndMs: trimMs(end) ?? undefined }
    // Finding 14 (same review): a held arrow key saves on every repeat; a run
    // of them close together is one step.
    if (before.trimStartMs !== after.trimStartMs || before.trimEndMs !== after.trimEndMs) {
      recordTakeWindowRun({ cellId: owner.id, audioId: selectedAudioId, before, after }, { fileId: owner.fileId })
    }
    void persistTakeTrim({
      projectId: project.id,
      fileId: owner.fileId,
      cellId: owner.id,
      audioId: selectedAudioId,
      att: attachment,
      selectedAudioId: owner.selectedAudioId,
      trimStartMs: trimMs(start),
      trimEndMs: trimMs(end),
      ...(targetLang ? { targetLang } : {}),
      author: username,
    })
  }, [selectedAudioId, attachment, project.id, owner.fileId, owner.id, owner.selectedAudioId, username, targetLang])

  const inRouter = useInRouterContext()
  const transcribeStatus = useTranscribeStatus(selectedAudioId)
  const isTranscribing = transcribeStatus.kind === "loading" || transcribeStatus.kind === "transcribing"

  const handleTranscribe = useCallback(async () => {
    if (!selectedAudioId) return
    // AQU-2733: a person's edit wins — replacing a transcript someone
    // corrected by hand asks first; an untouched one re-runs straight away.
    if (
      !mayRetranscribeTake(attachment, timings as never, loadTranscriptCorrections(project.id), () =>
        window.confirm(t("workspace.transcriptPreview.confirmReplaceEdited")))
    ) return
    // AQU-1619: the sequence (language by provenance, run, flush, poke the
    // owner's attachment read) lives in `transcribe-take.ts`, because the
    // source/target row's Retry runs exactly the same one. THIS take, on its
    // own slot: the transcriber reads the cell's selected recording, which for
    // a take on an added track is a different take — that block used to
    // transcribe the default track's recording instead. A split take is
    // transcribed whole (Sam, 2026-10-14). For a linked take the owner is the
    // cue sibling, which is the read the row's linked takes are drawn from.
    await transcribeTake({
      project,
      owner,
      selectedAudioId,
      slot: attachment?.slot,
      session,
      ...(targetLang ? { targetLang } : {}),
      ...(split ? { pieces: split } : {}),
      ...(onCommitted ? { onCommitted } : {}),
    })
  }, [owner, selectedAudioId, attachment, timings, session, project, targetLang, onCommitted, split, t])

  // AQU-981: "Join into one recording" — a split take (cut, or uploaded in
  // parts) becomes one new take of its pieces, in order; the pieces stay.
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const handleJoin = useCallback(async () => {
    if (!split) return
    setJoining(true)
    setJoinError(null)
    let failed: string | null = null
    // Sam, Oct 29: the joined take is "Take N", numbered as the recorder
    // numbers a new take — over this track's takes, a take in pieces counting
    // once, the source clip (seeded with the file's id) and removed takes left
    // out.
    const slot = split[0].slot
    const ownSlots = new Set(slotsForTrack(trackIdForSlot(slot)))
    const trackTakes = Object.entries(owner.attachments ?? {})
      .filter(([id, a]) => !a.isDeleted && ownSlots.has(a.slot ?? RECORDING_SLOT) && !audioIdSeededWith(id, owner.fileId))
      .map(([audioId, a]) => ({ audioId, label: a.label ?? null, pieceOf: a.pieceOf ?? null, trimStartMs: a.trimStartMs ?? null }))
    // AQU-2492 (review, Nov 9): an Undo step, naming what played in the slot
    // before (the take in pieces), read outside the try for the compiler.
    const history = { selectedBefore: playingInSlot(owner, slot) }
    // Merge review, Nov 13: a take on a track made a layer is placed as it is
    // following the source, in both timings (the joined take's place). The
    // tracks are the timeline's: a heard line's take lives in the cue sibling.
    const onLayer = programmeTrackSlots(tracksForTakesIn(project.files, trackFileId ?? owner.fileId)).layerTrackSlots.includes(slot)
    try {
      await joinTakePieces({
        session,
        projectId: project.id,
        fileId: owner.fileId,
        cellId: owner.id,
        pieces: split,
        line: owner,
        onLayer,
        slot,
        label: nextTakeLabel(trackTakes),
        ...(targetLang ? { targetLang } : {}),
        username,
        history,
      })
    } catch (e) {
      failed = toUserFacingError(e).message
    }
    setJoining(false)
    if (failed) setJoinError(failed)
    else await onCommitted?.(owner.id)
  }, [split, session, project.id, project.files, trackFileId, owner, targetLang, username, onCommitted])

  // Deletable even when it is the line's only take (Sam, 2026-09-29) — the
  // same removal as the takes lists. Nothing is chosen in its place: the line
  // plays its generated voice if it has one, and otherwise says no take plays.
  const [deleting, setDeleting] = useState(false)
  // Only the player's play/pause state and its pause, not the whole player:
  // the player is a new object on every frame of playback.
  const { isPlaying: takePlaying, pause: pauseTake } = controller
  const handleDelete = useCallback(async () => {
    if (!selectedAudioId || !attachment) return
    setDeleting(true)
    const slot = attachment.slot ?? (selectedAudioId === owner.selectedGeneratedVoiceAudioId ? GENERATED_VOICE_SLOT : RECORDING_SLOT)
    const lane = targetLang ? { targetLang } : {}
    // AQU-2492 (review, Nov 9), finding 8: with who had approved it (each
    // piece of a split take), so only an approval given after its Undo stops
    // the Redo.
    const removal = { projectId: project.id, fileId: owner.fileId, cellId: owner.id, audioId: selectedAudioId, slot, ...lane, author: username, history: { wasSelected: true, approvedBy: attachment.validators ?? [], stretch: pieceStretchOf(selectedAudioId, attachment) } }
    // A split take goes whole, every piece in one step (Sam, 2026-10-14).
    const removing = split ? split.map((piece) => ({ audioId: piece.audioId, slot: piece.slot ?? slot, validators: piece.validators ?? [] })) : null
    const remove = removing
      ? () => removeWholeTake({ ...removal, pieces: removing })
      : () => removeTake(removal)
    if (takePlaying) pauseTake()
    // THE TRY HOLDS THE AWAIT AND NOTHING ELSE, deliberately: the React
    // Compiler cannot compile a try/finally, or a conditional inside a try,
    // and skips the WHOLE component for either — which left this block
    // re-rendering all its tooltips and popovers on every frame of playback
    // (2026-09-30). The catch swallows everything, so the lines after it run
    // whatever happens, as a finally would.
    let removed = false
    try {
      await remove()
      removed = true
    } catch {
      // The remove overlay drops itself and refetches; the take comes back.
    }
    setDeleting(false)
    if (!removed) return
    const gone = new Set(removing?.map((r) => r.audioId) ?? [selectedAudioId])
    const takes = Object.entries(owner.attachments ?? {}).map(([audioId, a]) => ({
      audioId, voiceId: a.voiceId ?? null, role: a.role ?? null,
      isDeleted: a.isDeleted || (gone.has(audioId) && audioId !== selectedAudioId),
    }))
    if (!hasOwnRecordingLeft(takes, selectedAudioId, owner)) onLastTakeRemoved?.(owner.id)
  }, [selectedAudioId, attachment, takePlaying, pauseTake, project.id, owner, username, onLastTakeRemoved, targetLang, split])

  // Renameable in place, as every take in the lists is (Sam, 2026-09-29).
  // The new name shows at once, for as long as the take still carries the
  // name it replaced — a rename made elsewhere meanwhile is never hidden.
  const [renaming, setRenaming] = useState(false)
  const [renameDraft, setRenameDraft] = useState("")
  // Escape closes the box, and a closing box loses focus — whose handler
  // would then save what Escape meant to throw away.
  const renameCancelledRef = useRef(false)
  const [renamed, setRenamed] = useState<{ audioId: string; from: string | null; to: string } | null>(null)
  const storedLabel = attachment?.label ?? null
  // A split take goes by the name its pieces share; a piece renamed on its own
  // does not change it (decision 7).
  const takeName = split ? splitTakeName(split) : storedLabel
  const shownLabel =
    renamed && renamed.audioId === selectedAudioId && renamed.from === takeName ? renamed.to : takeName
  const commitRename = useCallback(async () => {
    setRenaming(false)
    if (renameCancelledRef.current) { renameCancelledRef.current = false; return }
    const label = renameDraft.trim()
    // Against the name as SHOWN: an unnamed take shows "Take", and saving
    // that unchanged would turn the placeholder into a real name. A split
    // take is shown, and renamed, by its own name (AQU-1767, Sam 2026-10-15).
    const shownName = takeDisplayName(shownLabel, t) ?? t("audio.takesStrip.takeFallback")
    if (!selectedAudioId || !label || label === shownName) return
    setRenamed({ audioId: selectedAudioId, from: takeName, to: label })
    // Worked out before the try: a conditional inside one makes the React
    // Compiler skip the whole component (see handleDelete).
    const lane = targetLang ? { targetLang } : {}
    const where = { projectId: project.id, fileId: owner.fileId, cellId: owner.id, author: username, ...lane }
    const save = split
      ? () => renameWholeTake({ ...where, pieces: split, name: label })
      : () => renameTake({ ...where, audioId: selectedAudioId, label, labelBefore: storedLabel })
    try {
      await save()
    } catch {
      setRenamed(null)
    }
  }, [renameDraft, selectedAudioId, shownLabel, storedLabel, takeName, split, project.id, owner.fileId, owner.id, username, t, targetLang])

  const handleCorrectTranscript = useCallback(
    (corrected: string) => {
      if (!selectedAudioId || !timings || timings.length === 0 || !attachment) return
      // AQU-463 learning, the timing remap and the attach live in
      // saveTranscript, shared with the Transcribe lens.
      saveTranscript({
        projectId: project.id,
        owner,
        audioId: selectedAudioId,
        attachment,
        timings: timings as WordTiming[],
        text: corrected,
        ...(targetLang ? { targetLang } : {}),
        author: username,
      }).catch((err) => {
        console.warn("[transcript] correct emit failed:", err)
      })
    },
    [owner, selectedAudioId, timings, attachment, project.id, username, targetLang],
  )

  const isSection = kept.kind === "section"
  // The words heard against the words written. A source section speaks the
  // SOURCE language, so comparing it with the target text says nothing; its
  // transcript card shows as it always has.
  const verdict = transcriptVerdict({
    timings: timings as never,
    cellText,
    approved: takeApproved(split ?? [attachment]),
  })
  const showVerdict = !isSection && !readOnlyTranscript
  const showTranscript = Boolean(timings && timings.length > 0) && (isSection || verdict.kind !== "match")
  const label = isSection
    ? t("editor.recordingTab.sourceSection")
    : takeDisplayName(shownLabel, t) ?? t("audio.takesStrip.takeFallback")
  // The length that PLAYS (AQU-1217: a trimmed take shows its trimmed
  // length) — the head said the whole file's while the timer under it said
  // the kept part's.
  const keptMs = takePlayedMs(split ?? (attachment ? [attachment] : []))
  const trackVars = takeTrackVars({
    files: project.files,
    fileId: trackFileId ?? owner.fileId,
    slot: attachment?.slot,
    sourceSection: isSection,
  })
  // New take records onto THIS take's track (a generated voice's is the main
  // track, whose recordings share its row). It opened the recorder on the main
  // track whichever take it sat beside.
  const newTakeSlot = !attachment?.slot || attachment.slot === GENERATED_VOICE_SLOT ? RECORDING_SLOT : attachment.slot

  return (
    <div data-testid="cell-take-block" className="flex flex-col gap-2">
      {header}
      <div data-testid="cell-take-head" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {trackName && !isSection && (
          <span data-testid="cell-take-track" className="flex items-center gap-1.5 font-medium">
            <span aria-hidden className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${TRACK_DOT_CLASS}`} style={trackVars as CSSProperties} />
            {trackName}
            <span aria-hidden className="font-normal text-muted-foreground">·</span>
          </span>
        )}
        {/* AQU-2235: no star here — the one in the waveform's corner below
            is an AI voice's only mark (Sam, Oct 25). */}
        {renaming ? (
          <input
            autoFocus
            data-testid="cell-take-rename"
            aria-label={t("audio.takesStrip.renameTooltip")}
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onBlur={() => void commitRename()}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void commitRename() }
              else if (e.key === "Escape") { e.preventDefault(); renameCancelledRef.current = true; setRenaming(false) }
            }}
            className="w-40 min-w-0 rounded border border-border bg-background px-1 py-0.5 text-xs font-medium"
          />
        ) : (
          <span data-testid="cell-take-label" className="font-medium">{label}</span>
        )}
        {/* Slice 3A (Sam, Oct 29): not beside the pieces count below, which
            says how many pieces the take is in. */}
        {split && pieceVotes.length === 0 && (
          <span data-testid="cell-take-split" className="text-muted-foreground">
            · {t("editor.recordingTab.splitInto", { count: split.length })}
          </span>
        )}
        {!isSection && keptMs != null && (
          <span data-testid="cell-take-length" className="tabular-nums text-muted-foreground">{formatTakeSeconds(keptMs)}s</span>
        )}
        {provenance && (
          <span
            data-testid="cell-take-recorded"
            className="inline-flex min-w-0 items-center text-[11px] text-muted-foreground"
          >
            <DateTooltip
              value={provenance.recordedAt}
              label={t(isGenerated ? "audio.takesStrip.generatedLabel" : "audio.takesStrip.recordedLabel")}
            >
              {t("audio.takesStrip.recordedByBadge", {
                date: fmtShortCalendarDate(provenance.recordedAt, undefined, locale),
                author: provenance.recordedBy,
              })}
            </DateTooltip>
          </span>
        )}
        {/* Not when its transcript matches the line as it reads now: the
            recording says the current text, however the text got there
            (Sam, 2026-10-15 — using a transcript AS the text flagged its own
            take). */}
        {/* What it means opens on a click of it, never a hover (AQU-2260). */}
        {!isGenerated && provenance?.drifted && !(showVerdict && verdict.kind === "match") && (
          <NoteOnClick
            note={t("audio.takesStrip.textDriftTooltip", {
              date: format.date(provenance.recordedAt),
              text: provenance.textAtRecording ?? "",
            })}
          >
            <span className="flex items-center gap-0.5 rounded px-1 text-[10px] text-amber-700 dark:text-amber-400">
              <FileClock className="h-3 w-3" /> {t("audio.takesStrip.textDriftBadge")}
            </span>
          </NoteOnClick>
        )}
        {showVerdict && (
          <TakeTextVerdict
            verdict={verdict}
            onTranscribe={editable ? handleTranscribe : undefined}
            transcribeDisabled={isTranscribing}
            testId="cell-take-verdict"
          />
        )}
        {/* A split take is renamed whole, here: the pieces that go by its
            name follow, numbered; a piece renamed on its own keeps its name. */}
        {!isSection && selectedAudioId && !renaming && (
          <AppTooltip content={t("audio.takesStrip.renameTooltip")}>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              data-testid="cell-take-rename-button"
              aria-label={t("audio.takesStrip.renameTooltip")}
              disabled={!editable}
              onClick={() => { renameCancelledRef.current = false; setRenameDraft(label); setRenaming(true) }}
              className="rounded-md text-muted-foreground/40 hover:bg-background hover:text-foreground"
            >
              <Pencil className="h-3 w-3" />
            </Button>
          </AppTooltip>
        )}
        {!readOnlyTranscript && (
          // Model download %, failures (click to expand, with Retry) and a
          // success flash — the only place a transcription reports itself.
          <TranscribeBadge
            routed={inRouter}
            projectId={project.id}
            audioId={selectedAudioId}
            hasTimings={(timings?.length ?? 0) > 0}
            onJumpToTranscript={() => transcriptPreviewRef.current?.scrollIntoView({ block: "nearest" })}
            onRetry={handleTranscribe}
          />
        )}
        {/* Its validation, in its own line (Sam, 2026-09-29), beside what
            else is said about the take — and the vote (Sam, 2026-09-30).
            This is the take that PLAYS, heard right here, so it can be
            validated here as from the line's audio check; the takes listed
            under it show theirs read-only. A split take's pieces carry theirs
            on their own rows instead, and the take says how many are
            approved. */}
        {split && (
          <PiecesApproved
            pieces={pieceVotes}
            requirement={audioValidation.validationRequirement}
            testId="cell-take-pieces-approved"
          />
        )}
        {validationTakes.length > 0 && (
          <span data-testid="cell-take-validation" className="flex items-center">
            <AudioValidationControl
              // The line's name, never its internal id (what a screen
              // reader hears): the holder's own reference, else the row's.
              cellRef={lineRefFor}
              takes={validationTakes}
              currentUsername={username}
              validationRequirement={audioValidation.validationRequirement}
              canValidate={audioValidation.canValidate}
              onValidationChange={audioValidation.onValidationChange}
              variant="inline"
            />
          </span>
        )}
        <span className="ms-auto flex items-center gap-1.5">
          {split && !isGenerated && (
            <AppTooltip content={t("recordingsUpload.join.tooltip")}>
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="cell-take-join"
                onClick={() => void handleJoin()}
                disabled={!editable || joining}
              >
                <Combine className="h-3 w-3" />
                {joining ? t("recordingsUpload.join.joining") : t("recordingsUpload.join.button")}
              </Button>
            </AppTooltip>
          )}
          {/* AQU-2327 (Q1): open the take that plays in the Station, beside
              Remove noise. A source section opens too, to listen only (Q10). */}
          {stationHere && selectedAudioId && attachment && (
            <AppTooltip content={t("editor.station.editIn")}>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-testid="cell-take-station"
                aria-label={t("editor.station.editIn")}
                onClick={() => openInStation({ fileId: owner.fileId, cellId: owner.id, audioId: selectedAudioId }, { show: true })}
                className="rounded-md text-muted-foreground hover:text-foreground"
              >
                <AudioWaveform className="h-3.5 w-3.5" />
              </Button>
            </AppTooltip>
          )}
          {!isSection && selectedAudioId && attachment && (
            <DenoiseButton
              projectId={project.id}
              fileId={owner.fileId}
              cellId={owner.id}
              // A split take reads as cleaned by its group: the first piece of
              // a cleaned take may have been deleted since.
              selectedAudioId={split ? pieceGroupOf(split[0], split[0].audioId) : selectedAudioId}
              pieces={split ?? undefined}
              originalTake={originalTake}
              selectedUrl={attachment.url}
              // An AI voice whose slot isn't written down plays from the
              // generated slot; the cleaned take must land in that one.
              source={attachment.slot || !isGenerated ? attachment : { ...attachment, slot: GENERATED_VOICE_SLOT }}
              referenceAudioId={attachment.referenceAudioId ?? null}
              originalUrl={
                attachment.referenceAudioId
                  ? owner.attachments?.[attachment.referenceAudioId]?.url ?? null
                  : null
              }
              originalDurationMs={
                attachment.referenceAudioId
                  ? owner.attachments?.[attachment.referenceAudioId]?.durationMs ?? null
                  : null
              }
              author={username}
              session={session}
              editable={editable}
              targetLang={targetLang}
            />
          )}
          {/* AQU-1758: the Audio view's voice card turned a take into a
              voice; this take does now (the timeline's take menu too).
              AQU-2291: cloning means training — a person's take opens New
              voice on the Train voice tab, seeded with it. */}
          {!isSection && selectedAudioId && attachment && onTrainFromTake
            && !attachment.voiceId && !isVoiceChangedAudioId(selectedAudioId) && (
            <AppTooltip content={t("editor.voice.trainFromTake")}>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-testid="cell-take-train-voice"
                aria-label={t("editor.voice.trainFromTake")}
                disabled={!editable}
                onClick={onTrainFromTake}
                className="rounded-md text-muted-foreground/60 hover:bg-background hover:text-foreground"
              >
                <GraduationCap className="h-3.5 w-3.5" />
              </Button>
            </AppTooltip>
          )}
          {/* The one way into the recorder from here: it records, uploads
              and generates, and switches takes too. Its words name it: no
              hover (AQU-2260). */}
          <Button
            type="button"
            size="xs"
            variant="outline"
            data-testid="cell-take-new"
            onClick={() => onOpenRecording?.(owner.id, newTakeSlot)}
            disabled={!editable || !onOpenRecording}
          >
            <Mic className="h-3 w-3" />
            {t("editor.recordingTab.newTake")}
          </Button>
          {!isSection && selectedAudioId && attachment && (
            <AppTooltip content={t("audio.takesStrip.deleteTakeTooltip")}>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                data-testid="cell-take-delete"
                aria-label={t("audio.takesStrip.deleteTakeTooltip")}
                onClick={() => void handleDelete()}
                disabled={!editable || deleting}
                className="rounded-md text-muted-foreground/60 hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </AppTooltip>
          )}
        </span>
      </div>
      {joinError && (
        <p role="alert" data-testid="cell-take-join-error" className="text-[11px] text-destructive">
          {t("recordingsUpload.join.failed", { message: joinError })}
        </p>
      )}
      {/* The take, drawn as its timeline chip (AQU-1217). Play from its
          corner; trim right here. No mic on it: New take, above, is the way
          into the recorder. */}
      <TakeWaveform
        controller={controller}
        audioId={selectedAudioId}
        kept={kept}
        height={56}
        // In its track's colour (Sam, 2026-09-26): a source section in the
        // source row's blue, a take in its own track's. AQU-2235: "generated"
        // now only adds the sparkle — the two kinds are drawn alike — so a
        // source section, which is no AI voice, is drawn as a take.
        kind={isGenerated ? "generated" : "take"}
        trackVars={trackVars}
        strategy={project.audioMediaStrategy ?? "lazy"}
        {...(piecesWindow ? { pieces: piecesWindow } : {})}
        trimEditable={editable && !split}
        // AQU-2495 (review, Nov 9): its start comes back only as far as keeps
        // its sound inside the file, as the timeline's left trim handle does.
        {...(startFloorSec > 0 ? { trimLimits: { minStart: startFloorSec, maxEnd: null } } : {})}
        onCommitTrim={commitTrim}
        testId="cell-take-waveform"
      >
        {/* The running time, as on the Audio view card (Sam, 2026-09-29). */}
        <span className="pointer-events-none absolute bottom-1 left-2 z-10 flex items-center gap-1">
          <TakeTimeReadout
            currentTime={controller.currentTime}
            duration={controller.duration}
            kept={kept}
            testId="cell-take-time"
          />
        </span>
      </TakeWaveform>
      {split && (
        // A row per piece (Sam, 2026-10-14): play it, approve it, rename it,
        // delete it. Approving and renaming are the piece's alone (decision 7);
        // choosing stays with the whole take.
        <TakesStrip
          variant="pieces"
          cellRef={lineRefFor}
          projectId={project.id}
          project={project}
          fileId={owner.fileId}
          trackFileId={trackFileId ?? owner.fileId}
          cellId={owner.id}
          takes={[...split]}
          selectedAudioId={selectedAudioId ?? null}
          author={username}
          session={session}
          targetLang={targetLang}
          history={takesHistory}
          onLastTakeRemoved={onLastTakeRemoved}
          readOnly={!editable}
        />
      )}
      {showTranscript && timings && (
        <CellTranscriptPreview
          ref={readOnlyTranscript ? undefined : transcriptPreviewRef}
          timings={timings as never}
          cellText={cellText ?? ""}
          cellId={owner.id}
          alignedToCellText={cellText != null && tokenizeWords(cellText).length === timings.length}
          editable={editable}
          approved={verdict.kind === "approved"}
          // AQU-2733 (Sam, Nov 27): the same test Transcribe again asks by.
          corrected={takeTranscriptHumanCorrected(attachment, timings as never, loadTranscriptCorrections(project.id))}
          {...(readOnlyTranscript
            ? {}
            : { onRetranscribe: handleTranscribe, onCorrectTranscript: handleCorrectTranscript })}
          onUseAsCellText={onUseAsCellText}
        />
      )}
    </div>
  )
}
