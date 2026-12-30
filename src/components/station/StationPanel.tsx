// The Station: the media view's audio editing panel (AQU-2327). Built from the
// Media Redesign canvas, board 40 ("Station, one design") and board 40b ("the
// working build"), element by element: station-spec/spec.md numbers each one,
// and the numbers in the comments below are those items.
//
// It opens on a TAKE, never on a cell (decided Oct 22), and sits as a tab
// beside Lines and Film (Oct 28). Calm by default: the waveform and Play; a
// selection brings its own actions; the rest appears where and when it is
// needed.

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react"
import { AudioWaveform, Check, Undo2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { AppTooltip } from "@/components/ui/tooltip"
import { castNameOf } from "@/lib/audio/voices"
import { historyView, subscribeHistory, undoLast, undoStepById } from "@/lib/history/history"
import { stripBidiIsolates } from "@/lib/i18n/bidi"
import { takeDisplayName } from "@/lib/audio/take-groups"
import { useT } from "@/lib/i18n/I18nProvider"
import { audioIdSeededWith } from "@/lib/audio/upload"
import { isGeneratedTake } from "@/lib/audio/track-audio"
import { placeHoldingStart } from "@/lib/station/hold-place"
import { cutSinceStationStep, movedSinceStationStep, newestStationStep } from "@/lib/station/own-steps"
import { levelsShown, STATION_PICKS } from "@/lib/station/picks"
import { setStationUi } from "@/lib/station/ui"
import { ZOOM_KEY_STEP } from "@/lib/station/zoom"
import { audioCachePutBlob } from "@/lib/audio/bytes-cache"
import { decodeToMono48k } from "@/lib/audio/decode-mono"
import { draftKey, readDraft } from "@/lib/station/drafts"
import { lineThroughEdits, mapWindow, type EditOp } from "@/lib/station/edit-list"
import { settledLevel, withFlatEdit } from "@/lib/audio/volume-line"
import type { VersionChanges } from "@/lib/sync/outbox-types"
import { assertStationCanOpen, loadStationPcm, pcmKey, putStationPcm, StationTooLongError } from "@/lib/station/load"
import { renderSegments } from "@/lib/station/render"
import { formatStationTime } from "@/lib/station/time"
import { spacebarShouldToggle } from "@/lib/audio/playback-keys"
import { isApplePlatform } from "@/lib/platform"
import { versionOfId } from "@/lib/station/version"
import { saveStationVersion, type VersionPlacement } from "@/lib/station/save"
import { isNetworkFailure } from "@/lib/sync/fetch-timeout"
import { markStationSaving } from "@/lib/station/saving"
import {
  clearStationMessage,
  openInStation,
  sameTarget,
  useStationMessage,
  useStationTarget,
  type StationTarget,
} from "@/lib/station/target"
import { StationEvenLine, useEvenLineShown } from "./StationEvenLine"
import type { StationHost, StationTake } from "./station-host"
import { changedKinds, StationInsertMenu, StationSave, useChangedText, type InsertChoice, type SaveHow } from "./StationEdits"
import { StationHistory } from "./StationHistory"
import { StationLane } from "./StationLane"
import { StationLevels } from "./StationLevels"
import { StationRecordBar, useStationRecorder } from "./StationRecorder"
import { StationOverview, StationTransport } from "./StationTransport"
import { BASE_SRC, STATION_EDIT_MAX_SEC, useStationEditor } from "./useStationEditor"
import { pieceStretchOf } from "@/lib/history/take-steps"
import { errorText } from "@/lib/errors/user-error"

/** The Station's tab content: the open recording, or how to open one. */
export function StationPanel({ host, visible }: { host: StationHost | null; visible: boolean }) {
  const t = useT()
  const target = useStationTarget()
  const stored = useStationMessage()
  // Q5: leaving a recording with unsaved changes keeps them, and says so.
  const [prev, setPrev] = useState<StationTarget | null>(target)
  const [kept, setKept] = useState<string | null>(null)
  if (!sameTarget(prev, target)) {
    setPrev(target)
    const old = prev && host ? host.readTake(prev.cellId, prev.audioId) : null
    setKept(
      prev && old && readDraft(draftKey(prev))
        ? t("editor.station.keptForLater", {
            name: t("editor.station.nameOnLine", { take: takeDisplayName(old.att.label, t) ?? t("audio.takesStrip.takeFallback"), line: host!.lineName(prev.cellId) }),
          })
        : null,
    )
  }
  const take = target && host ? host.readTake(target.cellId, target.audioId) : null
  // Undo of a Save takes the saved take away and brings back the one it was
  // made from: the Station opens that one again rather than saying the
  // recording is gone (found in the Nov 2 browser check).
  const madeFrom = take?.att.referenceAudioId ?? null
  const [origin, setOrigin] = useState<{ audioId: string; from: string } | null>(null)
  if (target && madeFrom && (origin?.audioId !== target.audioId || origin.from !== madeFrom)) {
    setOrigin({ audioId: target.audioId, from: madeFrom })
  }
  const backTo = !take && target && host && origin?.audioId === target.audioId && host.readTake(target.cellId, origin.from) ? origin.from : null
  useEffect(() => {
    if (backTo && target) openInStation({ ...target, audioId: backTo })
  }, [backTo, target])
  if (!target || !host) return <StationEmpty />
  if (!take) return backTo ? null : <StationNote>{<GoneText />}</StationNote>
  return (
    <StationOpen
      key={`${target.fileId}|${target.cellId}|${target.audioId}`}
      host={host}
      take={take}
      target={target}
      visible={visible}
      initialMessage={stored ?? kept}
    />
  )
}

function GoneText() {
  const t = useT()
  return <>{t("editor.station.gone")}</>
}

/** Item 39 (Q1): nothing open — one quiet line says how to open something. */
function StationEmpty() {
  const t = useT()
  return (
    <div data-testid="station-empty" className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-muted/40 text-muted-foreground/50">
        <AudioWaveform className="h-5 w-5" />
      </div>
      <p className="max-w-xs text-xs text-muted-foreground">{t("editor.station.empty")}</p>
    </div>
  )
}

function StationNote({ children }: { children: ReactNode }) {
  return (
    <div data-testid="station-note" className="flex h-full min-h-0 items-center justify-center p-6 text-center text-xs text-muted-foreground">
      {children}
    </div>
  )
}

/** Item 3: the message line under the strip. */
export function StationMessage({ text, onClose, action }: { text: string; onClose(): void; action?: { label: string; onClick(): void } }) {
  const t = useT()
  return (
    <div
      role="status"
      data-testid="station-message"
      className="flex shrink-0 items-start gap-2 border-b border-sky-200 bg-sky-50 px-2.5 py-[7px] text-xs leading-[1.4] text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200"
    >
      <span className="min-w-0">{text}</span>
      {/* AQU-2493 (review, Nov 9): what the message offers to do ("Try again"). */}
      {action ? (
        <button
          type="button"
          data-testid="station-message-action"
          onClick={action.onClick}
          className="ms-auto h-6 shrink-0 px-1 text-xs font-semibold text-sky-700 dark:text-sky-400"
        >
          {action.label}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onClose}
        className={`${action ? "" : "ms-auto "}h-6 shrink-0 px-1 text-xs font-semibold text-sky-700 dark:text-sky-400`}
      >
        {t("common.close")}
      </button>
    </div>
  )
}

/** Has this take, or its version chain, been approved enough? (items 5, 6)
 *  The app's own automatic vote on a fresh take is not a person's verdict
 *  (AQU-2733), so it is not counted. */
export function approvalState(att: StationTake["att"], needed: number): { approved: boolean; count: number } {
  const auto = att.autoValidators?.length ?? 0
  const count = Math.max(0, Math.max(att.validatorCount ?? 0, att.validators?.length ?? 0) - auto)
  return { approved: count >= Math.max(1, needed), count }
}

/** The kinds of change a version holds, each once, in the order they happened. */
/** The placements the person sees, named and counted: every one whose line
 *  is not hidden, and the open take's own, which is on screen here even when
 *  its line was hidden while the Station was open on it (second review,
 *  Nov 10, finding 7). */
export function seenPlacements(placements: readonly StationTake[], take: StationTake): StationTake[] {
  return placements.filter((p) => !p.hidden || p.cell.id === take.cell.id)
}

/**
 * AQU-2503 (Sam's call, review Nov 10, finding 11): which placements a save
 * reaches (`targets`) and which are named to the person (`shown`). A save
 * that reaches every line the person can see — "Everywhere", or a recording
 * they see used once — reaches the hidden lines that play it too, so a line
 * shown again never plays an old version; those are never named or counted.
 * "For this clip only", of several they can see, leaves the hidden ones alone.
 */
export function stationSaveReach(args: {
  placements: readonly StationTake[]
  /** The open take (its line's placement). */
  take: StationTake
  scope: SaveHow["scope"]
}): { targets: StationTake[]; shown: StationTake[] } {
  const { placements, take, scope } = args
  const seen = seenPlacements(placements, take)
  const hidden = placements.filter((p) => !seen.includes(p))
  const everywhere = scope === "all" && seen.length > 1
  const shown = everywhere ? seen.map((p) => (p.cell.id === take.cell.id ? take : p)) : [take]
  const reachesAllSeen = everywhere || seen.length <= 1
  return { targets: [...shown, ...(reachesAllSeen ? hidden : [])], shown }
}

export function versionKinds(ops: readonly EditOp[]): VersionChanges["kinds"] {
  return changedKinds(ops).filter((k): k is "deleted" | "inserted" => k === "deleted" || k === "inserted")
}

/** Which version this take is: 1 for an original, 2 for its first saved
 *  version (Q2: the take keeps its name, "Version 2" beside it). A take saved
 *  over isn't counted (lib/station/version.ts). */
export function versionOf(take: StationTake): number {
  return versionOfId(take.cell.attachments ?? {}, take.att.referenceAudioId)
}

interface OpenProps {
  host: StationHost
  take: StationTake
  target: StationTarget
  visible: boolean
  initialMessage?: string | null
}

function StationOpen({ host, take, target, visible, initialMessage }: OpenProps) {
  const t = useT()
  const [message, setMessage] = useState<string | null>(initialMessage ?? null)
  // AQU-2493 (review, Nov 9): an action offered with one message, shown only
  // while that message is the one on screen.
  const [messageAction, setMessageAction] = useState<{ text: string; label: string; run(): void } | null>(null)
  const ed = useStationEditor(host, take, target, visible)
  // Q10 (Sam, Oct 30): the imported source recording is everyone's timing
  // reference — it opens to listen, select and loop, its tools hidden, with a
  // plain line saying why. One switch: STATION_PICKS.sourceEditable.
  const isSource = take.att.role === "source" || audioIdSeededWith(target.audioId, take.fileId)
  const editable = host.editable && (!isSource || STATION_PICKS.sourceEditable)
  const [hovering, setHovering] = useState(false)
  const [insertOpen, setInsertOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  // AQU-2836: Save's Cancel, while the recording uploads.
  const saveAbort = useRef<AbortController | null>(null)
  // Sam (Nov 30): Save keeps the recording's edits from the moment it was
  // pressed, uploads them (seconds on a slow connection), then starts the
  // Station afresh on the saved version. An edit or a recording made while it
  // uploaded was thrown away with no word. So the recording waits, as it does
  // while Record now runs, until the save is done.
  const changeable = editable && !saving
  const [saveMenu, setSaveMenu] = useState(false)
  const changedText = useChangedText()
  const unsaved = ed.ops.length > 0
  const calm = ed.sel == null && !hovering && !unsaved
  const evenLineShown = useEvenLineShown(take, target)
  const tooLong = (ed.pcm?.duration ?? 0) > STATION_EDIT_MAX_SEC
  const line = host.lineName(target.cellId)
  // AQU-2503 (finding 11): the places named and counted are the ones the
  // person can see; a hidden line on the same recording only follows.
  const allPlaces = host.placementsOf(take.fileId, take.att.url)
  const places = seenPlacements(allPlaces, take)
  const placeLines = places.length > 1 ? places.map((p) => host.lineName(p.cell.id)) : [line]

  // Item 2 / slice 9: the ⋯ menu's Remove noise and Change the voice, each
  // making a new version (the original is kept).
  const versionNext = versionOf(take) + 1
  // AQU-2493 (review, Nov 9), finding 13: …never while Record now counts in,
  // records or finishes. The Station would switch to the new version and the
  // recording, which belongs to the take open now, would be lost mid-take.
  const recordingRef = useRef(false)
  useEffect(() => {
    if (!editable) return
    setStationUi({
      removeNoise: () => {
        if (recordingRef.current) return
        setMessage(t("editor.station.noiseRunning"))
        void host
          .removeNoise(target.cellId, target.audioId)
          .then((id) => {
            if (id) openInStation({ ...target, audioId: id }, { message: t("editor.station.noiseDone", { n: versionNext, line }) })
          })
          .catch((e: unknown) => setMessage(t("editor.station.saveFailed", { message: errorText(e) })))
      },
      changeVoice: () => {
        if (recordingRef.current) return
        setMessage(host.changeVoice(target.cellId, target.audioId) ?? t("editor.station.voiceStarted"))
      },
    })
    return () => setStationUi({ removeNoise: null, changeVoice: null })
  }, [editable, host, target, line, versionNext, t])

  const approve = () => {
    const v = host.voteState(target.cellId, target.audioId)
    if (v.canVote && !v.voted) void host.vote(target.cellId, target.audioId, true)
  }

  // Item 18: the audio to insert — another recording, a file, or one made now.
  // Each arrives later, so it goes into the edit list as it stands THEN.
  const edRef = useRef(ed)
  useEffect(() => {
    edRef.current = ed
  })
  const insertChoice = (c: InsertChoice) => {
    setInsertOpen(false)
    void loadStationPcm({ url: c.url, projectId: host.project.id, fileId: c.fileId, getSyncToken: host.getSyncToken })
      .then((pcm) => edRef.current.insertAudio(pcmKey(c.url), pcm, { kind: "take", url: c.url, fileId: c.fileId, label: c.label }))
      .catch((e: unknown) => setMessage(t(e instanceof StationTooLongError ? "editor.station.tooLongToInsert" : "editor.station.loadFailed")))
  }
  const insertFile = (file: File) => {
    setInsertOpen(false)
    const name = file.name.replace(/\.[^.]+$/, "")
    const ext = (file.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? "bin").toLowerCase()
    const cacheId = `station-insert-${Date.now().toString(36)}`
    void file
      .arrayBuffer()
      .then((ab) => {
        // AQU-2835: the same limit as opening a recording (this device's
        // memory, on a phone or an iPad).
        const bytes = new Uint8Array(ab)
        try {
          assertStationCanOpen(bytes)
        } catch {
          setMessage(t("editor.station.tooLongToInsert"))
          return null
        }
        return decodeToMono48k(bytes)
      })
      .then((data) => {
        if (!data) return
        void audioCachePutBlob(cacheId, ext, file)
        const pcm = putStationPcm(cacheId, data)
        edRef.current.insertAudio(cacheId, pcm, { kind: "file", cacheId, ext, label: stripBidiIsolates(t("editor.station.fileLabel", { name })) })
      })
      .catch(() => setMessage(t("editor.station.notAudio", { name: file.name })))
  }
  // Slice 14 (Sam, Nov 2): Record now records here, at the cursor, with no
  // recording window (StationRecorder.tsx).
  const rec = useStationRecorder(ed, setMessage)
  const recording = rec.phase.kind === "counting" || rec.phase.kind === "recording" || rec.phase.kind === "finishing"
  recordingRef.current = recording
  // AQU-2493 (review, Nov 9), finding 13: the ⋯ menu's two new-version items
  // are greyed meanwhile, with the reason.
  useEffect(() => {
    setStationUi({ versionsWait: recording ? t("editor.station.versionsWhileRecording") : null })
    return () => setStationUi({ versionsWait: null })
  }, [recording, t])
  const insertRecording = () => {
    setInsertOpen(false)
    if (ed.sel && !saving) rec.start(ed.sel.a)
  }
  const recPart =
    rec.phase.kind === "idle"
      ? undefined
      : {
          at: rec.phase.at,
          t1:
            rec.phase.kind === "pending"
              ? rec.phase.at + rec.phase.len
              : ed.live
                ? rec.phase.at + ed.live.src.data.length / ed.live.src.rate
                : null,
          flag:
            rec.phase.kind === "counting"
              ? rec.count != null
                ? t("editor.station.recordFlagIn", { n: rec.count })
                : t("editor.station.recordFlagReady")
              : rec.phase.kind === "pending"
                ? t("editor.station.newRecording")
                : t("editor.station.recordFlag", { time: formatStationTime(rec.phase.at) }),
        }

  // Item 35: render the edited recording and save it — over the take on
  // every line it is used on (Sam, Nov 2), or as a new version on this line
  // only or everywhere it is placed (slice 6).
  /** Sam, Nov 30: Discard changes drops the unsaved edits at once, and the
   *  message it leaves can bring them back (Undo), so it never asks first. */
  const discard = () => {
    const was = ed.discardUnsaved()
    if (!was) return
    const text = t("editor.station.discarded")
    setMessage(text)
    setMessageAction({
      text,
      label: t("editor.station.discardUndo"),
      run: () => {
        ed.restoreDraft(was)
        setMessage(null)
      },
    })
  }
  const save = async (how: SaveHow) => {
    if (!ed.pcm || !unsaved || saving) return
    // AQU-2493 (review, Nov 9): never while Record now counts in, records or
    // finishes. The recording so far is only its drawing; a save then wrote a
    // click and silence in its place and the recording itself was lost.
    if (recording) return
    // AQU-2493 (review, Nov 9): inserted audio with no samples here (a draft
    // brought back after a reload, its file or recording gone from this
    // device, or not loaded again yet) would be saved as silence. Save waits,
    // and says why.
    if (ed.insertsMissing) {
      setSaveMenu(false)
      // (Review, Nov 9, finding 14) What is true: gone from this device, or
      // not loaded this time (offered again), and that deleting the silent
      // stretch clears it and keeps the edits made after it.
      if (ed.insertsMissing === "failed") {
        const text = t("editor.station.insertFailed")
        setMessage(text)
        setMessageAction({
          text,
          label: t("editor.station.insertRetry"),
          run: () => {
            ed.retryInserts()
            setMessage(t("editor.station.insertLoading"))
          },
        })
      } else setMessage(t(ed.insertsMissing === "lost" ? "editor.station.insertLost" : "editor.station.insertLoading"))
      return
    }
    setSaving(true)
    setSaveMenu(false)
    ed.pause()
    const abort = new AbortController()
    saveAbort.current = abort
    let unmark: (() => void) | null = null
    try {
      const samples = renderSegments(ed.placed, ed.lookup, ed.pcm.rate)
      const L = samples.length / ed.pcm.rate
      const everywhere = how.scope === "all" && places.length > 1
      const { targets, shown } = stationSaveReach({ placements: allPlaces, take, scope: how.scope })
      // Q6: a piece of a split take is replaced in place, as a piece.
      const atts = take.cell.attachments ?? {}
      const isPiece = Boolean(take.att.pieceOf) || Object.values(atts).some((a) => !a.isDeleted && a.pieceOf === target.audioId)
      const pieceRoot = take.att.pieceOf ?? target.audioId
      // AQU-2493 (review, Nov 9): the take's other pieces, for the save's Undo.
      const otherPieces = Object.entries(atts)
        .filter(([id, a]) => id !== target.audioId && !a.isDeleted && (a.pieceOf ?? id) === pieceRoot)
        .map(([id]) => id)
      const placements: VersionPlacement[] = targets.map((p) => {
        const isOpen = p.cell.id === target.cellId
        // The open clip keeps the kept part as edited; another placement keeps
        // exactly the sound it had (its own window, carried through the edits).
        const w = isOpen
          ? { start: ed.trimA, end: ed.trimB }
          : mapWindow(
              { start: (p.att.trimStartMs ?? 0) / 1000, end: p.att.trimEndMs != null ? p.att.trimEndMs / 1000 : ed.pcm!.duration },
              ed.ops,
            )
        const slot = p.att.slot ?? "recording"
        const fromAudioId = Object.entries(p.cell.attachments ?? {}).find(([, a]) => a === p.att)?.[0] ?? target.audioId
        // AQU-2493 (review, Nov 9): a delete or an insert before Start moved
        // Start inside the recording; the clip moves the other way, so the
        // take still sounds where it did (lib/station/hold-place.ts). Measured
        // from the STORED Start carried through the edits, so a Start dragged
        // before saving stays a trim, as Keep is.
        const startWasMs = p.att.trimStartMs ?? 0
        const startNowMs = Math.round(mapWindow({ start: startWasMs / 1000, end: startWasMs / 1000 }, ed.ops).start * 1000)
        // (Review, Nov 9, finding 7) The open clip's Start can be moved by hand
        // between the edits: its shift is the one the draft kept as they were
        // made, each from where Start was then. The other lines' clips are not
        // trimmed here, so theirs is their stored Start's, carried through.
        const shift = ed.draft.startShiftSec
        const movedMs = isOpen && shift != null ? Math.round(shift * 1000) : startNowMs - startWasMs
        const held = placeHoldingStart(p.cell, isOpen ? target.audioId : fromAudioId, movedMs, host.takeIsLayer(p.fileId, p.att.slot))
        const trimStartMs = w.start > 0.0005 ? Math.round(w.start * 1000) : null
        const trimEndMs = w.end < L - 0.0005 ? Math.round(w.end * 1000) : null
        // Its volume and fades go with it: the clip's, not the recording's.
        const flatLevel = isOpen
          ? { gainDb: ed.level.gainDb || null, fadeInMs: ed.level.fadeIn > 0 ? Math.round(ed.level.fadeIn * 1000) : null, fadeOutMs: ed.level.fadeOut > 0 ? Math.round(ed.level.fadeOut * 1000) : null }
          : { gainDb: p.att.gainDb ?? null, fadeInMs: p.att.fadeInMs ?? null, fadeOutMs: p.att.fadeOutMs ?? null }
        // AQU-2668: and its volume line, carried through the edits onto the
        // new recording's clock (its average stored as the flat volume).
        // Review M1: a flat-volume change made here moves the line first.
        const recLine = withFlatEdit(p.att, flatLevel).gainPoints ?? p.att.gainPoints
        const level = recLine?.length
          ? settledLevel({ ...flatLevel, gainPoints: lineThroughEdits(recLine, p.att.gainDb ?? 0, ed.placed, BASE_SRC).points }, { trimStartMs, trimEndMs, durationMs: Math.round(L * 1000) })
          : flatLevel
        return {
          fileId: p.fileId,
          cellId: p.cell.id,
          fromAudioId: isOpen ? target.audioId : fromAudioId,
          // AQU-2494 (review, Nov 9): an AI voice's new version is still one.
          voiceId: p.att.voiceId ?? null,
          slot,
          label: p.att.label ?? null,
          trimStartMs,
          trimEndMs,
          ...held,
          selectedBefore: host.selectedIn(p.cell.id, slot),
          level,
          // AQU-2664: and its evening out.
          evenTargetLufs: p.att.evenTargetLufs ?? null,
          ...(isOpen && isPiece ? { pieceOf: pieceRoot, otherPieces, ...(p.att.cardTs != null ? { cardTs: p.att.cardTs } : {}) } : {}),
          // AQU-2492 (review, Nov 9), finding 8: who had approved the take it replaces.
          approvedBy: p.att.validators ?? [],
          // AQU-2492 (review, round 2): and the stretch of its recording it plays.
          replacedStretch: pieceStretchOf(isOpen ? target.audioId : fromAudioId, p.att),
        }
      })
      // The timeline marks the takes this save replaces until it is done.
      unmark = markStationSaving(placements.map((p) => ({ cellId: p.cellId, audioId: p.fromAudioId })))
      const res = await saveStationVersion({
        projectId: host.project.id,
        samples,
        rate: ed.pcm.rate,
        placements,
        author: host.username,
        ...(host.lane ? { targetLang: host.lane } : {}),
        getSyncToken: host.getSyncToken,
        where: { fileId: take.fileId, fileName: host.fileName(take.fileId) },
        // Item 30: what changed and where it went, for its History row.
        changes: { kinds: versionKinds(ed.ops), usedOn: shown.map((p) => p.cell.id) },
        mode: how.mode,
        signal: abort.signal,
      })
      const n = versionOf(take) + 1
      ed.clearDraft()
      const text =
        how.mode === "over"
          ? t("editor.station.savedOver", {
              take: takeDisplayName(take.att.label, t) ?? t("audio.takesStrip.takeFallback"),
              lines: everywhere ? placeLines.join(", ") : line,
            })
          : everywhere
            ? t("editor.station.savedEverywhere", { n, lines: placeLines.join(", ") })
            : t("editor.station.saved", { n, line })
      const openIdx = targets.findIndex((p) => p.cell.id === target.cellId)
      openInStation({ fileId: take.fileId, cellId: target.cellId, audioId: res.audioIds[Math.max(0, openIdx)] }, { message: text })
    } catch (e) {
      // AQU-2836: the draft is untouched on any failure; say so. A dropped or
      // stalled connection, or Cancel, needs no technical reason after it.
      // Sam (Nov 30): a save that failed (the upload, most often, on a weak
      // connection) offers to try again; the edits are all still here. A
      // Save the person cancelled offers no Retry: they chose to stop it.
      const text = abort.signal.aborted
        ? t("editor.station.notSavedKept")
        : isNetworkFailure(e)
          ? t("editor.station.notSavedConnection")
          : t("editor.station.notSavedReason", { message: errorText(e) })
      setMessage(text)
      if (!abort.signal.aborted) setMessageAction({ text, label: t("common.retry"), run: () => void saveRef.current(how) })
    } finally {
      unmark?.()
      if (saveAbort.current === abort) saveAbort.current = null
      setSaving(false)
    }
  }

  // Retry runs the Save of the render it is pressed in, with every edit made since.
  const saveRef = useRef(save)
  saveRef.current = save

  // A button pressed in the Station that goes away when pressed (Insert ›
  // Record now, Keep, Record again, Delete this, the message's Close), or is
  // disabled for a moment (Stop, while the recording finishes), took the
  // focus with it, so Space, Esc, Enter and ⌘S stopped reaching the Station
  // (found in the Nov 2 browser check). When the focus was last in the
  // Station and has fallen to nothing, without a press somewhere else on the
  // page, the Station takes it back.
  //
  // A key pressed with the keyboard on nothing is a press elsewhere too, as
  // in the Library (AQU-2525): the page takes it (Space plays the timeline,
  // which stops the Station), so the Station lets go, and its redraw never
  // brings the keyboard back — the next Space, meant to pause the timeline,
  // started the Station again.
  const rootRef = useRef<HTMLDivElement | null>(null)
  const lastFocused = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const letGo = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) lastFocused.current = null
    }
    // A key counts only with the keyboard on nothing: the Station's own menus
    // are drawn elsewhere on the page, and a key in one is still the Station's.
    const keyOnNothing = (e: Event) => {
      if (e.target === document.body || e.target === document.documentElement) lastFocused.current = null
    }
    document.addEventListener("pointerdown", letGo, true)
    document.addEventListener("keydown", keyOnNothing, true)
    return () => {
      document.removeEventListener("pointerdown", letGo, true)
      document.removeEventListener("keydown", keyOnNothing, true)
    }
  }, [])
  useEffect(() => {
    const was = lastFocused.current
    const now = document.activeElement
    if (was && was !== now && (now == null || now === document.body)) rootRef.current?.focus({ preventScroll: true })
  })

  // Item 33: the keys, while the Station has the focus. A text field keeps
  // its own. ⌘Z takes back an unsaved edit first; otherwise it is the
  // project's own Undo (Q4), which the window's shortcut runs.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement | null
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return
    // The Station's own menus (Save's, the speed's) are drawn elsewhere on
    // the page but still pass their keys up here: they keep them, so Esc
    // closes the menu and a letter never runs a Station command (Nov 2
    // shortcut review).
    if (el?.closest('[role="menu"], [role="listbox"], [role="dialog"]')) return
    const k = e.key
    // A letter as typed, or the key's place when the layout types no Latin
    // letter (Russian, Arabic, Thai…), so K, I, A, L, ⌘Z and ⌘S still work.
    const letter = /^[a-z]$/i.test(k) ? k.toLowerCase() : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : ""
    // Slice 14: while recording, Space and Esc stop it and other keys wait.
    // After, Enter keeps it; Esc never throws it away (the recording window
    // asks before it does): Record again or Undo takes it out.
    if (recording || (rec.phase.kind === "pending" && k === "Enter")) {
      if (recording) {
        if (k === " " || k === "Escape") rec.stop()
      } else rec.keep()
      e.preventDefault()
      e.stopPropagation()
      return
    }
    const mod = e.metaKey || e.ctrlKey
    let handled = true
    // Never with Alt: AltGr on a Windows layout arrives as Ctrl+Alt, and
    // AltGr+S types ś in Polish (Nov 2 shortcut review).
    if (mod && !e.altKey && !e.shiftKey && letter === "z") handled = ed.undoUnsaved()
    // ⌘S is Save: over the take, wherever it is used (Sam, Nov 2).
    else if (mod && !e.altKey && letter === "s") void save({ mode: "over", scope: "all" })
    // The timeline's ⌘Enter (back to the start) would rewind it from here.
    else if (mod && k === "Enter") handled = true
    else if (mod || e.altKey) handled = false
    // Space presses a focused button rather than playing (playback-keys.ts).
    else if (k === " ") {
      if (spacebarShouldToggle(e.nativeEvent)) ed.togglePlay()
      else handled = false
    }
    // AQU-2493 (review, Nov 9): K is the Keep button's key, so it follows the
    // button: nothing on the imported source recording (listen only: its trim
    // is what transcription reads as the speech bounds) and nothing for
    // someone who may not change takes. The key still stops here.
    else if (letter === "k") {
      if (changeable) void ed.keepSelection()
    }
    // AQU-2668 (board 75 E): with a volume point selected, ⌫ removes the
    // point and never the audio (picking a point clears the audio selection).
    else if ((k === "Backspace" || k === "Delete") && changeable && ed.selPoint != null) void ed.deletePoint(ed.selPoint)
    else if ((k === "Backspace" || k === "Delete") && changeable && !tooLong) ed.deleteSelection()
    else if (letter === "i" && changeable && !tooLong && ed.sel) setInsertOpen(true)
    // AQU-2493 (review, Nov 9): the source recording shows no Approve button
    // (it is never approved), so A does nothing on it either.
    else if (letter === "a") {
      if (!isSource) approve()
    }
    // AQU-2670 (board 84): = and − zoom smoothly, ×1.3 a press; 0 fits the take.
    else if (k === "=" || k === "+") ed.zoomBy(ZOOM_KEY_STEP)
    else if (k === "-") ed.zoomBy(1 / ZOOM_KEY_STEP)
    else if (k === "0") ed.fit()
    else if (letter === "l") ed.toggleLoop()
    // The timeline's S (split) and B (blade) listen on the whole window: from
    // the Station they would cut the take open here, unseen. They stop here.
    else if (letter === "s" || letter === "b") handled = true
    else if (k === "Escape") {
      ed.clearSel()
      ed.pickPoint(null)
      setInsertOpen(false)
    } else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  return (
    <div
      ref={rootRef}
      data-testid="station"
      tabIndex={0}
      onFocus={(e) => {
        lastFocused.current = e.target as HTMLElement
      }}
      // Item 33: Esc here clears the selection and closes Insert; while there
      // is one of those, full screen's own Esc stands down (useMediaDock).
      data-owns-escape={ed.sel != null || ed.selPoint != null || insertOpen || rec.busy ? "true" : undefined}
      onKeyDown={onKeyDown}
      className="flex h-full min-h-0 flex-col overflow-y-auto outline-none"
    >
      {message ? (
        <StationMessage
          text={message}
          {...(messageAction && messageAction.text === message ? { action: { label: messageAction.label, onClick: messageAction.run } } : {})}
          onClose={() => {
            setMessage(null)
            clearStationMessage()
          }}
        />
      ) : null}
      <StationHeader
        host={host}
        take={take}
        target={target}
        places={placeLines}
        unsaved={unsaved}
        undoUnsaved={ed.undoUnsaved}
        recording={recording}
        isSource={isSource}
        controlsInfo={editable}
        onMessage={setMessage}
        {...(unsaved ? { notSaved: changedText(changedKinds(ed.ops)) } : {})}
      />
      {isSource && !STATION_PICKS.sourceEditable ? (
        <p data-testid="station-source-note" className="shrink-0 px-3 pb-1 text-[11.5px] text-muted-foreground">
          {t("editor.station.sourceReadOnly")}
        </p>
      ) : null}
      {ed.status === "error" ? (
        <StationNote>{t(ed.loadError === "tooLong" ? "editor.station.tooLongToOpen" : "editor.station.loadFailed")}</StationNote>
      ) : (
        <>
          <StationLane
            ed={ed}
            editable={changeable && !rec.busy}
            {...(recPart ? { recording: recPart } : {})}
            trackVars={host.trackVars(take.fileId, take.att.slot)}
            // AQU-2235 (merged in): the one rule every surface asks before it
            // draws an AI voice's sparkle, so the Station agrees with the timeline
            // and the takes lists about which takes wear it.
            generated={isGeneratedTake(take.cell, target.audioId, take.att)}
            onHover={setHovering}
            // AQU-2668 (board 75 A): a shaped line shows to everyone; only
            // someone who may change takes gets its points and controls.
            {...(levelsShown() ? { hoverLayer: (h: boolean, lane: HTMLElement | null) => <StationLevels ed={ed} lane={lane} hover={h} editable={editable} /> } : {})}
            {...(editable && tooLong ? { editNote: t("editor.station.tooLong") } : {})}
            {...(changeable && !tooLong
              ? {
                  onDelete: ed.deleteSelection,
                  onInsert: () => setInsertOpen((o) => !o),
                  insertOpen: insertOpen && ed.sel != null,
                  insertMenu: (
                    <StationInsertMenu
                      choices={host.insertChoices(take.fileId, target.cellId, take.att.url)}
                      onPick={insertChoice}
                      onFile={insertFile}
                      onRecord={insertRecording}
                    />
                  ),
                }
              : {})}
          />
          <StationOverview ed={ed} trackVars={host.trackVars(take.fileId, take.att.slot)} />
          <StationTransport
            ed={ed}
            editable={changeable && !recording}
            locked={recording}
            {...(rec.busy ? { status: <StationRecordBar rec={rec} /> } : {})}
            calm={calm}
            hint={editable ? t("editor.station.hint", { mod: modKey(), hold: isApplePlatform() ? "⌘" : "Ctrl" }) : t("editor.station.hintListen")}
            // AQU-2664 (board 72, evidence 72D): the Even out line, right under
            // the transport in the hint's place.
            {...(evenLineShown ? { lead: <StationEvenLine host={host} take={take} target={target} ownDb={ed.level.gainDb} editable={changeable && !recording} /> } : {})}
            onMessage={setMessage}
            // Sam, Nov 30: "nothing tells me the insert is unsaved, and there
            // are no buttons to save with." While changes wait, what is not
            // saved, Discard changes and a solid Save sit at the right of the
            // transport, where the person works. The header has no Save of
            // its own (one Save, never two).
            {...(unsaved
              ? {
                  save: (
                    <span data-testid="station-unsaved" className="ms-auto inline-flex items-center gap-2 ps-2">
                      <span className="text-[11.5px] font-semibold text-amber-700 dark:text-amber-400">
                        {t("editor.station.notSaved", { what: changedText(changedKinds(ed.ops)) })}
                      </span>
                      <Button type="button" variant="ghost" size="sm" data-testid="station-discard" disabled={saving || recording} onClick={discard} className="text-[12.5px] text-muted-foreground">
                        {t("editor.station.discard")}
                      </Button>
                      <span className="solid-primary inline-flex">
                        <StationSave
                          places={placeLines}
                          openLine={line}
                          saving={saving}
                          locked={recording}
                          onSave={(how) => void save(how)}
                          onCancelSave={() => saveAbort.current?.abort()}
                          menuOpen={saveMenu}
                          onMenuOpen={setSaveMenu}
                        />
                      </span>
                    </span>
                  ),
                }
              : {})}
          />
          <StationHistory
            host={host}
            take={take}
            cellId={target.cellId}
            audioId={target.audioId}
            ops={ed.ops}
            durationSec={ed.pcm?.duration ?? null}
            refreshKey={`${take.att.trimStartMs}|${take.att.trimEndMs}|${take.att.validatorCount}|${take.att.label}`}
          />
        </>
      )}
    </div>
  )
}

/** Items 4–7: the recording's name, where it is placed, its status and
 *  version; Undo, Save (item 8, while a change isn't saved) and Approve. */
export function StationHeader({
  host,
  take,
  target,
  places,
  unsaved = false,
  undoUnsaved,
  recording = false,
  isSource = false,
  notSaved,
  save,
  controlsInfo = false,
  onMessage,
}: {
  host: StationHost
  take: StationTake
  target: StationTarget
  /** The lines it is placed on (slice 6); the open one when only one. */
  places?: readonly string[]
  /** Unsaved sound edits: it waits again (40b), and Undo takes them back first. */
  unsaved?: boolean
  undoUnsaved?(): boolean
  /** AQU-2493 (review, Nov 9): Record now is counting in, recording or
   *  finishing. Undo waits: it would take an edit out from under the take. */
  recording?: boolean
  /** Q10: the imported source recording — named as the source, with no
   *  approval status (it is never approved) and no "placed on". */
  isSource?: boolean
  /** Item 8: what isn't saved yet ("a part deleted, audio inserted"). */
  notSaved?: string
  /** Item 8: the Save button, between Undo and Approve. */
  save?: ReactNode
  /** The (i) beside the name that explains the controls (Sam, Nov 2). */
  controlsInfo?: boolean
  /** AQU-2493 (review, Nov 9): a sentence for the Station's message line. */
  onMessage?(text: string): void
}) {
  const t = useT()
  const [infoOpen, toggleInfo] = useInfoOpen()
  const { cellId, audioId } = target
  const line = host.lineName(cellId)
  const name = isSource ? t("editor.station.sourceName") : (takeDisplayName(take.att.label, t) ?? t("audio.takesStrip.takeFallback"))
  const character = castNameOf(take.cell)
  const vars = host.trackVars(take.fileId, take.att.slot)
  const counted = approvalState(take.att, host.approvalsNeeded)
  const approved = counted.approved && !unsaved
  const count = unsaved ? 0 : counted.count
  const lines = places && places.length > 0 ? places : [line]
  const placedText =
    lines.length > 2
      ? t("editor.station.placedOnMany", { count: lines.length, open: line })
      : lines.length === 2
        ? t("editor.station.placedOnTwo", { a: lines[0], b: lines[1], open: line })
        : t("editor.station.placedOn", { line })
  const version = versionOf(take)
  const vote = host.voteState(cellId, audioId)
  const statusText = approved
    ? `✓ ${t("editor.station.approved")}`
    : vote.auto && count === 0 && !unsaved
      ? `◷ ${t("editor.station.approvedAuto")}`
      : STATION_PICKS.showApprovalCount && host.approvalsNeeded > 1 && count > 0
      ? `◷ ${t("editor.station.waitingCount", { done: count, need: host.approvalsNeeded })}`
      : `◷ ${t("editor.station.waiting")}`

  // Q4 (Sam, Oct 30): the Station's own Undo always takes back your last
  // change to THIS recording, even if you have changed other things since;
  // ⌘Z stays the project's newest step. Unsaved edits go first.
  const view = useSyncExternalStore(subscribeHistory, historyView, historyView)
  // AQU-2493 (review, Nov 9): only steps that change or approve THIS take;
  // the line's text, timing and visibility are not the Station's to undo.
  // AQU-2493 (review, Nov 9): …and a bulk change made elsewhere is not its own.
  const step = STATION_PICKS.undoButton === "project" ? (view.nextUndo ?? null) : view.canUndo ? newestStationStep(cellId, audioId) : null
  const canUndo = !recording && (unsaved || step != null)
  // AQU-2493 (review, Nov 9), finding 12: the take was cut on the timeline
  // since the Station's last change. A cut is not the Station's to undo, and
  // undoing the change past it would drop it as "changed since": say so.
  const cutSince = !unsaved && step != null && STATION_PICKS.undoButton !== "project" && cutSinceStationStep(cellId, audioId, step.id)
  // Review of 152db3f40: …and the same for a move of the take on the timeline.
  const movedSince = !cutSince && !unsaved && step != null && STATION_PICKS.undoButton !== "project" && movedSinceStationStep(cellId, audioId, step.id)
  const cutTip = cutSince
    ? t("editor.station.undoAfterCut", { mod: modKey() })
    : movedSince
      ? t("editor.station.undoAfterMove", { mod: modKey() })
      : null
  const undoTip = recording
    ? t("editor.station.undoWhileRecording")
    : unsaved
      ? t("editor.station.undoUnsaved")
      : step
        ? (cutTip ?? t("editor.station.undoTip"))
        : t("editor.station.nothingToUndo")
  const undo = () => {
    if (recording) return
    if (unsaved && undoUnsaved?.()) return
    if (!step) return
    if (cutTip) {
      onMessage?.(cutTip)
      return
    }
    void (STATION_PICKS.undoButton === "project" ? undoLast() : undoStepById(step.id)).then((r) => {
      if (r) host.reportHistory("undo", r)
    })
  }

  return (
    <div data-testid="station-header" className="shrink-0 pt-2 pb-1.5 ps-3 pe-2">
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-col">
          <span className="inline-flex items-center gap-1 text-[13px] font-semibold whitespace-nowrap text-foreground">
            {t("editor.station.nameOnLine", { take: name, line })}
            {controlsInfo ? (
              <InfoToggle open={infoOpen} onToggle={toggleInfo} label={t("editor.station.controlsInfo")} controls="station-controls-info" testId="station-info" />
            ) : null}
          </span>
          {isSource && !character ? null : (
            <span data-testid="station-subline" className="truncate text-[11px] text-muted-foreground">
              {character ? (
                <>
                  <span className="font-bold" style={{ color: vars["--tl-track-hue"] }}>
                    {character}
                  </span>
                  {isSource ? null : " · "}
                </>
              ) : null}
              {isSource ? null : (
                <>
                  {placedText}
                  {" · "}
                  <span
                    data-testid="station-status"
                    className={approved ? "font-semibold text-green-700 dark:text-green-400" : "font-semibold text-sky-700 dark:text-sky-400"}
                  >
                    {statusText}
                  </span>
                  {version > 1 ? ` · ${t("editor.station.version", { n: version })}` : null}
                  {notSaved ? (
                    <>
                      {" · "}
                      <span data-testid="station-not-saved" className="font-semibold text-amber-700 dark:text-amber-400">
                        {t("editor.station.notSaved", { what: notSaved })}
                      </span>
                    </>
                  ) : null}
                </>
              )}
            </span>
          )}
        </span>
        <span className="ms-auto inline-flex shrink-0 items-center gap-1">
          <AppTooltip content={undoTip}>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              data-testid="station-undo"
              aria-label={undoTip}
              aria-disabled={!canUndo}
              onClick={undo}
              className={canUndo ? "text-foreground" : "text-muted-foreground/40 hover:bg-background"}
            >
              <Undo2 className="size-3.5" />
            </Button>
          </AppTooltip>
          {save}
          {vote.canVote && !vote.voted && !approved && !isSource ? (
            <AppTooltip content={t("editor.station.approveTip", { line })}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="station-approve"
                onClick={() => void host.vote(cellId, audioId, true)}
                className="text-[12.5px] font-medium"
              >
                <Check className="size-[13px]" />
                {t(vote.auto ? "editor.station.approveAuto" : "editor.station.approve")}
              </Button>
            </AppTooltip>
          ) : null}
        </span>
      </div>
      {controlsInfo ? (
        <InfoReveal open={infoOpen} id="station-controls-info" testId="station-controls-info">
          <StationControlsHelp />
        </InfoReveal>
      ) : null}
    </div>
  )
}

/** ⌘ on a Mac, Ctrl+ elsewhere, before a letter in the Station's key lists. */
const modKey = () => (isApplePlatform() ? "⌘" : "Ctrl+")

/** What the (i) opens: each control in one plain line, then the keys. */
function StationControlsHelp() {
  const t = useT()
  // Full keys, so the word check finds every one.
  const rows = [
    [t("editor.station.helpSelectTerm"), t("editor.station.helpSelect")],
    [t("editor.station.helpTrimTerm"), t("editor.station.helpTrim")],
    [t("editor.station.helpEditTerm"), t("editor.station.helpEdit")],
    [t("editor.station.helpVolumeTerm"), t("editor.station.helpVolume", { mod: isApplePlatform() ? "⌘" : "Ctrl" })],
    // AQU-2664 (board 72F): evening out comes before your volume.
    [t("editor.station.helpEvenTerm"), t("editor.station.helpEven")],
    [t("editor.station.helpFadesTerm"), t("editor.station.helpFades")],
    [t("editor.station.helpSaveTerm"), t("editor.station.helpSave")],
    [t("editor.station.helpKeysTerm"), t("editor.station.helpKeys", { mod: modKey() })],
  ]
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pt-1.5 pb-0.5 text-[11.5px] leading-[1.45]">
      {rows.map(([term, text]) => (
        <div key={term} className="contents">
          <dt className="font-semibold text-foreground">{term}</dt>
          <dd className="m-0 text-muted-foreground">{text}</dd>
        </div>
      ))}
    </dl>
  )
}
