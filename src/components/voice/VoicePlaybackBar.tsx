// The Audio lens' global playback bar, pinned at the bottom of the workspace.
// One transport for the whole file: play-all walks every line in order (via the
// shared play-queue), with prev/next, a scrubbable progress line, speed, and
// volume. It mirrors ElevenLabs' bottom player — the per-line buttons stay for
// voicing a single line, but listening to the take in sequence happens here.

import { progressSpanFraction, progressSpanSec } from "@/lib/audio/transport"
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, type ReactNode } from "react"
import {
  Pause, Play, SkipBack, SkipForward, SlidersHorizontal, Volume2, VolumeX,
} from "lucide-react"
import { useT } from "@/lib/i18n/I18nProvider"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { setPlayThrough, usePlayThrough, type PlayThroughKind } from "@/lib/store/play-through-pref"
import { AppTooltip } from "@/components/ui/tooltip"
import { VoiceAvatar } from "@/components/voice/VoiceAvatar"
import { cn } from "@/lib/utils"
import {
  getQueueJumpSerial, linesPlaybackStopsAt, pauseQueue, queueRunsChosenLines, queueClockIsFileTime, resumeQueue, seekQueueToTime,
  setQueueRate, setQueueVolume, skipBack, skipForward, startQueue, updateQueueCells, useProgrammeFilm, PREVIOUS_RESTARTS_AFTER_SEC,
} from "@/lib/audio/play-queue"
import { toggleAudibility, useQueueAudibility } from "@/lib/audio/audibility"
import { useTransportForFile } from "@/hooks/useTransportForFile"
import { usePlaybackSource } from "@/lib/audio/playback-source"
import { useVideoController } from "@/lib/timeline/video-controller"
import { getClockSeekSerial } from "@/lib/timeline/video-clock"
import { spacebarShouldToggle } from "@/lib/audio/playback-keys"
import { isTopAudioShortcutOwner, pushAudioShortcutOverride } from "@/lib/audio/audio-coordinator"
import { resolveCastVoice } from "@/lib/audio/voices"
import { useFileAudioAttachments, mergeCellsWithAudio } from "@/hooks/useFileAudioAttachments"
import { filmOverRun, layOutProgramme, playedProgramme, type ProgrammeTrackOptions } from "@/lib/timeline/programme"
import { isVisibleCell } from "@/lib/cells/hidden"
import { useSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { fmtClock } from "@/components/timeline/format"
import { usePlaybackBarClearance } from "@/hooks/usePlaybackBarClearance"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"


interface Props {
  cells: CellData[]
  projectId: string
  session: FrontierSession | null
  settings: ProjectTtsSettings | undefined
  /** Scroll a line into view when the queue advances to it. */
  onActiveCell?: (cellId: string) => void
  /** The highlighted section (e.g. selected on the Dialogue timeline). When
   *  set, pressing Play starts from this section instead of the file's start
   *  (AQU-666). */
  startCellId?: string | null
  /** AQU-646 round 5: the linked picture, when this file has one. With it, the
   *  bar reports and drives the FILM rather than a queue that is idle — the
   *  arrangement where it used to read "paused / 0:00" over a running video. */
  coreMediaUrl?: string | null
  /** Round 6: whether the video PANE is on screen. A linked video is not enough
   *  — the pane is what registers the controller, so in Free timing the bar was
   *  claiming a transport with nothing behind it and every control went dead. */
  videoPaneOnScreen?: boolean
  /** AQU-646 stage 3h: end of the last cue, for a file with timings and no
   *  master. 0 (the default) means this file has a master or no timeline. */
  timelineDurationSec?: number
  /** The line the virtual playhead is on. Null on every other arrangement. */
  virtualSoundingCellId?: string | null
  /** AQU-1704: the file is in Free timing, so the queue plays it (see `virtualOwnsFile`). */
  freeTiming?: boolean
  /** AQU-2252: the file's added tracks and which are layers
   *  (`programmeTrackSlots`), so the length shown before anything plays is
   *  the one the timeline lays out. Absent, every added track sets lengths. */
  programmeTracks?: ProgrammeTrackOptions
  /** Status chips / stats nested under "now playing" so transport stays vertically centered. */
  below?: ReactNode
  /** AQU-1591: the active target-language lane. The bar plays this lane's takes
   *  (plus the shared programme audio), so a line voiced only in another
   *  language reads as unvoiced here, which is what it is. */
  lane?: string
  /**
   * Media redesign, layout: "strip" is the same transport as a thin 32 px
   * strip along the bottom of the media view (Sam, Oct 27: the controls back
   * at the bottom, in a very narrow footprint) — the time at the left,
   * previous · play · next in the centre, speed and volume at the right, and
   * nothing else: the status lives in the top bar's ring.
   */
  variant?: "bar" | "strip"
  /**
   * Sam, Dec 7: the file's chapters (a book) or milestones, for the settings
   * button's "Play through" switch. `divisionOf` names the chapter or
   * milestone a line is in, for the lines this bar plays (heard lines too).
   * Absent: the file has neither, and the switch is not shown.
   */
  playThrough?: { kind: PlayThroughKind; divisionOf: (cellId: string) => string | null } | null
}

/** A running clock: the whole seconds gone by. Past an hour, `h:mm:ss`. */
function fmtTime(s: number): string {
  return fmtClock(s)
}

/**
 * AQU-1758: a LENGTH, to the nearest second — the rounding the Timing control
 * states it with ("1 min 28 s long"). Floored like the clock, an 87.6 s
 * chapter read "1:27" here beside "1 min 28 s" there. Past an hour the same
 * clock the ruler uses, so `4646:34` reads `77:26:34`.
 */
function fmtLength(s: number): string {
  if (!Number.isFinite(s) || s <= 0) return "0:00"
  return fmtClock(Math.round(s))
}

export function VoicePlaybackBar({
  cells: rawCells, projectId, session, settings, onActiveCell, startCellId, coreMediaUrl,
  videoPaneOnScreen = false, timelineDurationSec = 0, virtualSoundingCellId = null, freeTiming = false, below,
  lane, variant = "bar", programmeTracks, playThrough = null,
}: Props) {
  const t = useT()
  // Question 123: tells the selection bar how much room to leave below it.
  const clearanceRef = usePlaybackBarClearance()

  // The cells handed down from useCells carry no audio attachments — those are
  // read per-file by useFileAudioAttachments and merged in (the editor table
  // does the same). Hydrating here keeps the player subscribed to the audio
  // bus, so generating/recording a take flips "No voiced lines yet" at once
  // instead of staying stale until reload.
  const fileId = rawCells[0]?.fileId ?? null
  const { byCellId: audioByCellId, hasLoaded: audioLoaded } = useFileAudioAttachments(projectId, fileId, lane)
  const cells = useMemo(
    () => mergeCellsWithAudio(rawCells, audioByCellId),
    [rawCells, audioByCellId],
  )

  // WHICH ENGINE owns this file. On a subtitle file timed against footage the
  // picture is the transport; everywhere else this is the queue, scoped to
  // these cells (it was previously read unscoped, so another file's playback
  // drove this bar).
  const cellIds = useMemo(() => new Set(cells.map((c) => c.id)), [cells])
  const anyCellClockIsFileTime = useMemo(() => cells.some((c) => queueClockIsFileTime(c)), [cells])
  // AQU-1565 follow-up: a YouTube picture keeps its own sound unless the person
  // picked the uploaded recording. The same hook the pane and the workspace
  // read, so the bar never drives a different engine from the one sounding.
  const playbackSource = usePlaybackSource(fileId, coreMediaUrl)
  const transport = useTransportForFile({
    cellIds,
    coreMediaUrl,
    anyCellClockIsFileTime,
    playbackSource,
    paneOnScreen: videoPaneOnScreen,
    timelineDurationSec,
    virtualSoundingCellId,
    freeTiming,
  })
  const videoController = useVideoController()
  // AQU-646 stage 3h: "not the queue", rather than "the video".
  //
  // A third engine could have meant a third arm in each of the six branches
  // below, which is six chances to wire one to the wrong half — the exact
  // failure `transport.ts` exists to prevent. The virtual clock registers into
  // the SAME controller store instead, so every one of them stays two-way and
  // this rename is the whole change.
  const drivesVideo = transport.source !== "queue"
  // The speaker and its slider belong to the film only where a film plays.
  // On a timed file with no film the virtual clock drives, and what you hear
  // is the takes, played by the queue: the speaker is the queue's volume, as
  // on a text document. It read "Mute the film's own sound" there and its
  // slider moved a volume nothing plays at.
  const filmSound = transport.source === "video"
  const sourceAudible = useQueueAudibility().source
  const { currentTime, duration, rate, volume } = transport.progress
  // AQU-1758: before anything plays, the queue has no length to report, and a
  // book read "0:00 / 0:00". A file that follows its recordings shows how long
  // its lines come out laid end to end — the layout the timeline draws and the
  // Timing control states (`layOutProgramme`), which is also what the queue
  // reports once it plays. So only until then: while the queue runs, a take
  // landing would otherwise lay a long book out here a third time over, beside
  // the timeline and the queue's own.
  //
  // Not the timeline's total, though it is the same number: this bar also
  // stands where no timeline is drawn, its lines carry its own read of the
  // audio (what the queue plays from it), and handing the timeline's total
  // down to it would be a workspace state change on every take.
  //
  // AQU-2252: laid out as the queue PLAYS it (`playedProgramme`). AQU-2503: a
  // hidden line, and its music, are not in it. A book whose takes the queue
  // cannot measure yet keeps the plain layout, as it does.
  const showsLaidOut = freeTiming && transport.source === "queue" && !transport.active
  const laidOutSec = useMemo(
    () => (showsLaidOut
      ? (playedProgramme(cells, programmeTracks)?.programme ?? layOutProgramme(cells, programmeTracks).programme).totalSec
      : 0),
    [showsLaidOut, cells, programmeTracks],
  )
  // AQU-2253 (Sam, Nov 9): following the recordings a LINKED film plays on its
  // own clock, so Play runs to whichever ends later: the lines or the film.
  // The workspace's word about the film, through the queue: where Play runs on
  // past these lines to the film's end, the length shown before play reaches
  // it, as the queue's own does once it plays.
  const film = useProgrammeFilm()
  const filmCounts = freeTiming && transport.source === "queue"
  const filmRunsOnToSec = useMemo(
    () => (filmCounts ? filmOverRun(film, cellIds).runsOnToSec : 0),
    [filmCounts, film, cellIds],
  )
  const shownLengthSec = showsLaidOut ? Math.max(laidOutSec, filmRunsOnToSec) : duration

  // A picture is always playable; the queue needs a clip to play. Neither is
  // knowable before the file's attachments are read: a source clip arriving
  // makes the cells file-timed, which hands the file from the picture or the
  // virtual clock to the queue. A press in that window went to the engine that
  // was about to lose the file, so nothing sounded (AQU-1643).
  // AQU-2253 (Sam, Nov 9): …or a linked film playing behind the lines, their
  // source: with nothing recorded yet, Play was off here and the film could
  // not be watched. Following the source the film is not the queue's to play
  // here: the lines' own takes and originals alone. Nov 12 (the review of
  // question 44): one call, the queue's own answer for these lines, with this
  // bar's timing and tracks (`linesPlaybackStopsAt`). AQU-2495 (review, Nov 9):
  // following the recordings a take on an added track is a stop there too, so
  // a chapter recorded only on added tracks can be played.
  // The check of the q44 fixes (Nov 12): with "Skip lines with nothing to
  // play" read here and handed on, so a change to it moves Play at once.
  // Question 151 review: a run of chosen lines the queue is running on this
  // file's lines (Play selected) can always be paused and stepped, whatever
  // these lines would offer: it plays a chosen line with nothing to hear in
  // silence even with the setting on, so a run of only such lines must not
  // leave Pause greyed out. Any other run (a line cued paused) asks as before.
  const skipSilent = useSkipSilentLinesPref()
  const queueRunning = transport.source === "queue" && transport.active && queueRunsChosenLines()
  const canPlay = useMemo(
    () => audioLoaded && (drivesVideo || queueRunning || linesPlaybackStopsAt(cells, {
      freeTiming: filmCounts, ...(programmeTracks ? { tracks: programmeTracks } : {}), film, skipSilent,
    }).size > 0),
    [audioLoaded, drivesVideo, queueRunning, filmCounts, film, cells, programmeTracks, skipSilent],
  )
  const activeIndex = transport.cellId ? cells.findIndex((c) => c.id === transport.cellId) : -1
  const activeCell = activeIndex >= 0 ? cells[activeIndex] : undefined
  const activeVoice = activeCell ? resolveCastVoice(settings, activeCell) : undefined

  // Keep the running queue's snapshot fresh so a mid-playback generate is heard
  // on the next advance.
  useEffect(() => {
    if (transport.source === "queue" && transport.kind !== "idle") updateQueueCells(cells)
  }, [cells, transport.source, transport.kind])

  const isPlaying = transport.playing
  const isLoading = transport.kind === "loading" || !audioLoaded

  // Sam, Dec 7: with "Play through" off, Play stops where the next chapter or
  // milestone begins. Following the recordings, the queue stops a run itself,
  // in the player, at its division's scheduled end (`setQueueStopsAtDivisions`,
  // handed over by the workspace): nothing past it is started. A run on the
  // film, the virtual clock or a recording played line by line is stopped
  // here, by the same pause the button makes. A run that plays out at its own end is the workspace's
  // (`onQueueRanOut`), which then does not go on.
  //
  // Only Play RUNNING ON into another one is a crossing (reviews, Dec 7): a
  // pick in the chapter picker, a click on the timeline, a seek, Previous and
  // Next are jumps, and play on in the chapter they land in. Every tick while
  // running looks for a jump (the queue counts deliberate moves,
  // `getQueueJumpSerial`; the film and virtual clock count seeks,
  // `getClockSeekSerial`), silences and lines in no
  // chapter included, and the next chapter seen decides. Running on past an
  // empty chapter is still a crossing; chapters are told apart by name, so a
  // milestone added while playing does not look like one. The place is kept
  // through the queue's `loading` between lines (`running`, not `playing`).
  // A layout effect, so the next chapter is heard for as short a moment as can be.
  const playThroughOn = usePlayThrough()
  const divisionOf = playThrough?.divisionOf
  const running = transport.running
  const tickRef = useRef<{ at: number; serial: number; source: string; file: string | null } | null>(null)
  const lastDivisionRef = useRef<string | null>(null)
  const jumpedRef = useRef(false)
  useLayoutEffect(() => {
    // Not running (paused, or the queue on no line of this file for a moment):
    // the place is kept. A restart elsewhere is a deliberate move, which the
    // queue's count or the film's clock shows; Play after a pause goes on
    // from the same place.
    if (!running) return
    // The film and the virtual clock count the seeks asked of them as the
    // queue counts its moves (third review, Dec 7: a clock's leap is no guide;
    // skipping silent lines leaps, a short Next does not). A clock running
    // backwards, another engine or another file is a jump too.
    const serial = drivesVideo ? getClockSeekSerial() : getQueueJumpSerial()
    const source = transport.source
    const file = fileId ?? null
    const prev = tickRef.current
    if (prev && (serial !== prev.serial || source !== prev.source || file !== prev.file || currentTime < prev.at - 0.05)) {
      jumpedRef.current = true
    }
    tickRef.current = { at: currentTime, serial, source, file }
    const division = divisionOf && transport.cellId ? divisionOf(transport.cellId) : null
    if (division == null) return
    const last = lastDivisionRef.current
    const jumped = jumpedRef.current
    lastDivisionRef.current = division
    jumpedRef.current = false
    if (last == null || last === division || jumped || playThroughOn) return
    lastDivisionRef.current = null
    if (drivesVideo) videoController?.pause()
    else pauseQueue()
  }, [running, transport.cellId, transport.source, fileId, currentTime, divisionOf, playThroughOn, drivesVideo, videoController])

  const changeRate = useCallback((r: number) => {
    // EVERY ENGINE THAT IS SOUNDING (see the bar's speed comment below).
    setQueueRate(r)
    if (drivesVideo) videoController?.setRate(r)
  }, [drivesVideo, videoController])

  const startAt = useCallback((from: number, explicit = false) => {
    if (!session?.jwt) return
    startQueue({ cells, projectId, session, onCellChange: (_, cellId) => onActiveCell?.(cellId) }, from, explicit)
  }, [cells, projectId, session, onActiveCell])

  const onPlayPause = useCallback(() => {
    // The picture owns this file: drive the element, never the queue. Starting
    // the queue here is what played a lone recorded take with no film behind it.
    if (drivesVideo) {
      if (!videoController) return
      // Round 6: a press while the picture is getting ready CANCELS the start,
      // the same as it does during the queue's cold load below. The element is
      // still `paused` all through that wait, so without this the press would
      // just re-ask and the spinner would be the only way out.
      if (transport.kind === "loading") { videoController.pause(); return }
      if (videoController.isPaused()) videoController.play()
      else videoController.pause()
      return
    }
    if (isPlaying) { pauseQueue(); return }
    // FORTIFY: during a cold load the button shows a spinner — clicking it (or
    // Space) must CANCEL the pending start, not dispose the in-flight load and
    // start over from the top (which also made the transport unstoppable
    // until sound was already playing).
    if (transport.kind === "loading") { pauseQueue(); return }
    if (transport.kind === "paused") { void resumeQueue(); return }
    // Start from the highlighted section when one is selected, else the top of
    // the file (AQU-666). A selected start is "explicit": if that clip's audio
    // is missing, surface it there instead of skipping to a neighbour (AQU-660);
    // plain play-all keeps skipping forward past a missing clip.
    const from = startCellId ? cells.findIndex((c) => c.id === startCellId) : -1
    startAt(from >= 0 ? from : 0, from >= 0)
  }, [drivesVideo, videoController, isPlaying, transport.kind, startAt, cells, startCellId])

  // Spacebar toggles play/pause while the Audio-lens bar is mounted (this bar
  // only renders in the audio lens, so the binding is naturally scoped to it).
  // The predicate ignores the key when the user is typing or a control is
  // focused, so editing a line or clicking a button keeps Space's normal effect.
  //
  // FORTIFY: the bar now CLAIMS the audio-shortcut owner stack for its mount
  // lifetime and acts only while it is the TOP owner. Two bugs die at once:
  // the global capture handler (which yields to the stack) can no longer
  // steal Space to replay the last previewed cell clip in the audio lens, and
  // the timeline/recorder still win whenever they claim above us (SUB-52's
  // arbitration, now with every Space owner in ONE stack). The claim lives in
  // its own MOUNT-LIFETIME effect — re-claiming on every canPlay flip would
  // hoist the bar back above a timeline/recorder that claimed later.
  const spaceOwnerRef = useRef<number | null>(null)
  useEffect(() => {
    // "base" tier: the bar yields to the timeline and the recording modal no
    // matter who mounted first — in the media lens the bar mounts AFTER the
    // timeline, and a normal claim would hoist it above the surface designed
    // to own Space (SUB-52's order: bar < timeline < recorder).
    const releaseOverride = pushAudioShortcutOverride("base")
    spaceOwnerRef.current = releaseOverride.owner
    return () => {
      spaceOwnerRef.current = null
      releaseOverride()
    }
  }, [])
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (spaceOwnerRef.current == null || !isTopAudioShortcutOwner(spaceOwnerRef.current)) return
      if (!spacebarShouldToggle(e) || !canPlay) return
      e.preventDefault()
      onPlayPause()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [canPlay, onPlayPause])

  // PREV/NEXT on a picture step between LINES of the film, which is what the
  // buttons say. Left on the queue's `skipBack`/`skipForward` they walked a
  // programme that is not running, so on a video-first file they did nothing.
  // AQU-2503: a hidden line is gone, so they step past its time to the next
  // line (the workspace hands the bar no hidden line; this keeps it so).
  const lineStarts = useMemo(() => {
    if (!drivesVideo) return []
    return cells
      .filter(isVisibleCell)
      .map((c) => c.startTime)
      .filter((t): t is number => typeof t === "number" && Number.isFinite(t))
      .sort((a, b) => a - b)
  }, [drivesVideo, cells])
  const stepLine = useCallback(
    (dir: -1 | 1) => {
      if (!drivesVideo) {
        // AQU-2495 (review, Nov 9): with nothing playing, a run that has ended
        // left the queue holding ITS lines, which may be a chapter the person
        // has since left. Step from where they are now, as Play starts: from
        // the selected line, else in the chapter showing. Next starts the line
        // after it (the first line, with none selected); Previous the nearest
        // before it with anything to play (the last such line, with none).
        if (transport.kind === "idle") {
          const at = startCellId ? cells.findIndex((c) => c.id === startCellId) : -1
          if (dir > 0) {
            if (at + 1 < cells.length) startAt(at >= 0 ? at + 1 : 0)
            return
          }
          // The merge with the film bundle: "anything to play" is the queue's
          // own answer (`linesPlaybackStopsAt`), the film behind the lines and
          // "Skip lines with nothing to play" counted as Play counts them.
          const stops = linesPlaybackStopsAt(cells, {
            freeTiming, ...(programmeTracks ? { tracks: programmeTracks } : {}), film, skipSilent,
          })
          // Sam (Nov 30): as while playing or paused, Previous more than a
          // second past the start of the line's take (a run that ended in it
          // leaves the playhead there) plays that line again, not the line before.
          if (freeTiming && at >= 0 && stops.has(cells[at].id)) {
            const slots = (playedProgramme(cells, programmeTracks)?.programme ?? layOutProgramme(cells, programmeTracks).programme).slots
            const slot = slots.find((s) => s.cellId === cells[at].id)
            if (slot && currentTime > slot.startSec + (slot.targetWindow ? (slot.targetLeadSec ?? 0) : 0) + PREVIOUS_RESTARTS_AFTER_SEC && currentTime <= slot.startSec + slot.slotLenSec + 0.05) {
              startAt(at)
              return
            }
          }
          for (let i = (at >= 0 ? at : cells.length) - 1; i >= 0; i--) {
            if (stops.has(cells[i].id)) { startAt(i); return }
          }
          return
        }
        if (dir < 0) skipBack()
        else skipForward()
        return
      }
      if (!videoController) return
      // A small lead-in on the way back, so pressing Previous just after a line
      // starts returns to the line before it rather than jumping in place —
      // the same courtesy every media player extends.
      const from = dir < 0 ? currentTime - 0.75 : currentTime
      const next = dir < 0
        ? [...lineStarts].reverse().find((t) => t < from)
        : lineStarts.find((t) => t > from)
      videoController.seek(Math.max(0, next ?? (dir < 0 ? 0 : duration)))
    },
    [drivesVideo, videoController, currentTime, duration, lineStarts, transport.kind, startCellId, cells, startAt, freeTiming, programmeTracks, film, skipSilent],
  )

  // AQU-2711 x AQU-2253 (review, Nov 25): over the clock's span, which starts
  // at a milestone's first heard line where the line-by-line clock does.
  const progressFraction = progressSpanFraction(transport.progress)

  if (variant === "strip") {
    // The same controls as the bar below, wired identically (the comments on
    // each are there). A container query drops the time first when the view
    // is narrow; the buttons stay. No scrubber: the timeline is the scrubber.
    //
    // `dir="ltr"` (AQU-2434): the strip runs left to right in every language,
    // as media controls do and as the timeline above it does (AQU-2340).
    // Mirrored by an Arabic or Urdu `<html dir="rtl">`, Next would sit left of
    // Play, its arrow pointing back at it, while the playhead moves right; the
    // speed and volume would swap ends with the time. Nothing in here is
    // words, so nothing takes a direction of its own; the tooltips and menus
    // opened from it render in a portal under `<html>` and still follow the
    // interface. Keep `rtl:` classes out: Tailwind's `rtl:` matches anything
    // under `[dir="rtl"]`, so one would still flip an icon in here.
    return (
      <div
        ref={clearanceRef}
        dir="ltr"
        data-testid="media-play-strip"
        className="@container relative flex h-10 shrink-0 items-center border-t border-border bg-muted/30 px-2"
      >
        {/* Sam, Dec 7: the volume and its mute at the left; the time at the
            right beside the settings, so the two sides balance. */}
        <div className="flex min-w-0 items-center gap-2">
          <VolumeControl
            compact
            withSlider
            volume={volume}
            muted={filmSound ? !sourceAudible : volume === 0}
            muteIsVolume={!filmSound}
            what={filmSound ? "filmSound" : "playback"}
            onChange={(v) => (filmSound ? videoController?.setVolume(v) : setQueueVolume(v))}
            onToggleMute={() => {
              if (filmSound && fileId) {
                toggleAudibility(fileId, "source")
                return
              }
              setQueueVolume(volume === 0 ? 1 : 0)
            }}
          />
        </div>
        <div className="absolute left-1/2 flex -translate-x-1/2 items-center gap-1" data-testid="top-transport">
          <IconButton small title={t("audio.playbackBar.previousLine")} disabled={!canPlay} onClick={() => stepLine(-1)}>
            <SkipBack className="h-3.5 w-3.5" />
          </IconButton>
          <AppTooltip content={isPlaying ? t("common.pause") : t("audio.playbackBar.playAllSpace")}>
            {/* AQU-2677 (ETEN 3.2): as big as the Station's Play
                (StationTransport, station-play: 32 px, a 16 px filled icon),
                so it is easy to spot; Previous and Next keep their size. */}
            <Button
              type="button"
              size="icon"
              variant="default"
              onClick={onPlayPause}
              disabled={!canPlay}
              aria-label={isPlaying ? t("common.pause") : t("audio.playbackBar.playAll")}
              data-testid="transport-play"
              className="rounded-md bg-foreground text-background hover:bg-foreground/90"
            >
              {isLoading ? <Spinner /> : isPlaying ? <Pause className="size-4" fill="currentColor" /> : <Play className="size-4" fill="currentColor" />}
            </Button>
          </AppTooltip>
          <IconButton small title={t("audio.playbackBar.nextLine")} disabled={!canPlay} onClick={() => stepLine(1)}>
            <SkipForward className="h-3.5 w-3.5" />
          </IconButton>
        </div>
        {/* Sam, Dec 7: the time, then speed and "Play through" behind one
            settings button, at the right. */}
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <span className="hidden shrink-0 text-[11.5px] tabular-nums text-muted-foreground @md:inline" data-testid="transport-time">
            {fmtTime(currentTime)} / {fmtLength(shownLengthSec)}
          </span>
          <PlaySettings compact rate={rate} onRate={changeRate} playThrough={playThrough?.kind ?? null} />
        </div>
      </div>
    )
  }

  return (
    <div ref={clearanceRef} className="border-t">
      {/* Full-width progress line doubling as a scrubber. */}
      {/* Gated on the TRANSPORT being active, not on a line being under the
          playhead: a film sitting in a silence has a real position and a real
          duration, and `activeIndex < 0` used to make the scrubber dead there. */}
      <BarScrubber
        fraction={progressFraction}
        disabled={!audioLoaded || !transport.active || duration <= 0}
        onSeek={(f) => (drivesVideo ? videoController?.seek(progressSpanSec(transport.progress, f)) : seekQueueToTime(progressSpanSec(transport.progress, f)))}
      />

      {/* Equal flex side columns keep the transport truly centered; stretch +
          self-center let it sit mid-height when status chips/stats nest below. */}
      <div className="flex items-stretch gap-3 px-4 py-1.5">
        {/* Now playing (+ optional status stack) */}
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            {activeVoice && <VoiceAvatar voice={activeVoice} size={26} />}
            <div className="min-w-0">
              <div className="truncate text-xs font-medium leading-tight">
                {activeCell ? (activeCell.cellLabel || t("audio.playbackBar.lineFallback")) : t("audio.playbackBar.nothingPlaying")}
              </div>
              <div className="truncate text-[10px] leading-tight text-muted-foreground">
                {transport.errorMessage != null
                  ? transport.errorMessage
                  : activeVoice
                    ? activeVoice.name
                    : !audioLoaded
                      ? null
                      : canPlay ? t("audio.playbackBar.pressPlayToListen") : t("audio.playbackBar.noVoicedLines")}
              </div>
            </div>
          </div>
          {below}
        </div>

        {/* Transport */}
        <div className="flex shrink-0 items-center gap-0.5 self-center">
          <PlaySettings
            rate={rate}
            playThrough={playThrough?.kind ?? null}
            // EVERY ENGINE THAT IS SOUNDING, not whichever one drives
            // (2026-08-27, verified by Sam on a real film). The dubs always
            // fire through the queue's overlay pool no matter who owns the
            // clock, and the pool takes its speed from the queue's own rate —
            // which this `? :` never set when a film or the virtual clock was
            // driving. So takes fired at the right MOMENT (firing reads the
            // clock) and then played at 1x internally: every take started on
            // cue and drifted within itself while the film ran fast. The
            // elements keep their pitch at speed by browser default, same as
            // the film. (`changeRate`.)
            onRate={changeRate}
          />
          <IconButton title={t("audio.playbackBar.previousLine")} disabled={!canPlay} onClick={() => stepLine(-1)}>
            <SkipBack className="h-4 w-4" />
          </IconButton>
          <AppTooltip content={isPlaying ? t("common.pause") : t("audio.playbackBar.playAll")}>
            <Button
              type="button"
              size="icon"
              variant="default"
              onClick={onPlayPause}
              disabled={!canPlay}
              aria-label={isPlaying ? t("common.pause") : t("audio.playbackBar.playAll")}
              className="bg-foreground text-background hover:bg-foreground/90"
            >
              {isLoading ? <Spinner /> : isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </Button>
          </AppTooltip>
          <IconButton title={t("audio.playbackBar.nextLine")} disabled={!canPlay} onClick={() => stepLine(1)}>
            <SkipForward className="h-4 w-4" />
          </IconButton>
          <span className="ms-1.5 shrink-0 text-[11px] tabular-nums text-muted-foreground">
            {fmtTime(currentTime)} / {fmtLength(shownLengthSec)}
          </span>
        </div>

        {/* Volume — matching flex-1 balances the left column for true center */}
        <div className="flex min-w-0 flex-1 items-center justify-end self-center">
          <VolumeControl
            volume={volume}
            // Driving the film, the mute that counts is the audibility flag the
            // corner button owns — the same one, so the two surfaces cannot
            // disagree. Driving the queue there is no such flag and mute stays
            // what it always was: volume 0.
            muted={filmSound ? !sourceAudible : volume === 0}
            muteIsVolume={!filmSound}
            // Driving the film this reaches the SOURCE flag only, so the dub
            // takes playing over the picture are untouched — which is exactly
            // what an operator wants and could not tell from the word "Mute".
            // Driving the queue it is the queue's own volume, i.e. everything.
            what={filmSound ? "filmSound" : "playback"}
            onChange={(v) => (filmSound ? videoController?.setVolume(v) : setQueueVolume(v))}
            onToggleMute={() => {
              if (filmSound && fileId) {
                toggleAudibility(fileId, "source")
                return
              }
              setQueueVolume(volume === 0 ? 1 : 0)
            }}
          />
        </div>
      </div>
    </div>
  )
}

function IconButton({
  children, title, onClick, disabled, small = false,
}: {
  children: ReactNode
  title: string
  onClick: () => void
  disabled?: boolean
  /** 24 px buttons for the media view's strip (40 px tall since AQU-2677; Play there is 32 px, as big as the Station's). */
  small?: boolean
}) {
  return (
    <AppTooltip content={title}>
      <Button
        type="button"
        size={small ? "icon-xs" : "icon-sm"}
        variant="ghost"
        // q330: the media strip's 24 px buttons are 32 px on touch screens.
        className={small ? "pointer-coarse:size-8" : undefined}
        aria-label={title}
        onClick={onClick}
        disabled={disabled}
      >
        {children}
      </Button>
    </AppTooltip>
  )
}

/** Thin full-width progress line that's draggable to seek. */
function BarScrubber({ fraction, onSeek, disabled }: {
  fraction: number
  onSeek: (f: number) => void
  disabled: boolean
}) {
  const t = useT()
  const fracFromEvent = (e: React.PointerEvent<HTMLDivElement>): number => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)))
  }
  return (
    <div
      role="slider"
      aria-label={t("common.seek")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
      onPointerDown={(e) => {
        if (disabled) return
        e.currentTarget.setPointerCapture?.(e.pointerId)
        onSeek(fracFromEvent(e))
      }}
      onPointerMove={(e) => { if (!disabled && e.buttons === 1) onSeek(fracFromEvent(e)) }}
      className={cn(
        "group/bar relative h-1 w-full touch-none bg-muted",
        disabled ? "cursor-default" : undefined,
      )}
    >
      <div className="absolute inset-y-0 left-0 bg-primary" style={{ width: `${fraction * 100}%` }} />
    </div>
  )
}

/** Speeds the slider snaps to: steps of 0.05× from 0.5× to 2×. */
const SPEED_MIN = 0.5
const SPEED_MAX = 2
function fmtRate(r: number): string {
  return String(Math.round(r * 100) / 100)
}

/**
 * Sam, Dec 7: one settings button where the speed menu was. Inside: the speed
 * on a slider (0.5× to 2×, with a way back to 1×), and, on a file with
 * chapters or milestones, whether Play carries on into the next one.
 */
function PlaySettings({ rate, onRate, playThrough, compact = false }: {
  rate: number
  onRate: (r: number) => void
  playThrough: PlayThroughKind | null
  compact?: boolean
}) {
  const t = useT()
  const on = usePlayThrough()
  const labelId = useId()
  const label = t("audio.playbackBar.playSettings")
  return (
    <Popover>
      <AppTooltip content={label}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size={compact ? "icon-xs" : "icon-sm"}
              aria-label={label}
              data-testid="transport-settings"
            >
              <SlidersHorizontal className="size-4" />
            </Button>
          }
        />
      </AppTooltip>
      <PopoverContent align="end" side="top" className="w-64 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium">{t("audio.playbackBar.playbackSpeed")}</span>
          <span className="flex items-center gap-2">
            {rate !== 1 ? (
              <button
                type="button"
                onClick={() => onRate(1)}
                className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                {t("audio.playbackBar.speedBackToNormal")}
              </button>
            ) : null}
            <span className="min-w-9 text-end text-xs tabular-nums" data-testid="transport-speed">{fmtRate(rate)}×</span>
          </span>
        </div>
        <Slider
          min={SPEED_MIN}
          max={SPEED_MAX}
          step={0.05}
          value={[rate]}
          onValueChange={(next) => {
            const v = Array.isArray(next) ? next[0] : next
            onRate(Math.round(v * 100) / 100)
          }}
          aria-label={t("audio.playbackBar.playbackSpeed")}
          className="mt-2.5"
          data-testid="transport-speed-slider"
        />
        <div className="mt-1.5 flex justify-between text-[10px] tabular-nums text-muted-foreground">
          <span>{SPEED_MIN}×</span>
          <span>{SPEED_MAX}×</span>
        </div>
        {playThrough ? (
          // A div, not a label: a label around the switch sends its click on to
          // the switch a second time, and the switch flips back.
          <div className="mt-3 flex items-start justify-between gap-3 border-t border-border pt-3">
            <span className="min-w-0">
              <span id={labelId} className="block text-xs font-medium">
                {playThrough === "chapters" ? t("audio.playbackBar.playThroughChapters") : t("audio.playbackBar.playThroughMilestones")}
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                {playThrough === "chapters"
                  ? (on ? t("audio.playbackBar.playThroughChaptersOn") : t("audio.playbackBar.playThroughChaptersOff"))
                  : (on ? t("audio.playbackBar.playThroughMilestonesOn") : t("audio.playbackBar.playThroughMilestonesOff"))}
              </span>
            </span>
            <Switch size="sm" className="mt-0.5" checked={on} onCheckedChange={(v) => setPlayThrough(v)} aria-labelledby={labelId} data-testid="transport-play-through" />
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  )
}

/**
 * Volume, plus a mute that may not be volume at all.
 *
 * Driving the queue, mute has always just been volume 0 — there is no other
 * flag to reach. Driving the FILM there is: the button in the corner of the
 * picture sets the element's real `muted` property through the audibility
 * module, and a real mute OVERRIDES volume. So the caller passes both, and this
 * control reports whichever silence is in force. Without that, the bar happily
 * read "volume 80%" beside a film muted from the corner, and nothing on screen
 * said why it was silent. (2026-08-14)
 */
function VolumeControl({
  volume,
  muted,
  what,
  onChange,
  onToggleMute,
  compact = false,
  withSlider = false,
  muteIsVolume = false,
}: {
  volume: number
  muted: boolean
  /** What goes quiet, named. This button silences DIFFERENT things depending on
   *  which engine is driving, and it used to say only "Mute" — so on a film with
   *  takes playing over it there was no way to tell, before clicking, whether
   *  you were about to lose the picture's sound or your own recordings.
   *
   *  AQU-2434 (review, Nov 9): which of the two, not its English name. The
   *  name used to be glued on after a translated verb, so Arabic read
   *  "كتم الصوت the film's own sound"; each sentence is one catalog string. */
  what: "filmSound" | "playback"
  onChange: (v: number) => void
  onToggleMute: () => void
  /** The media view's strip: a small speaker. */
  compact?: boolean
  /** Sam, Dec 7: the strip shows the slider too. */
  withSlider?: boolean
  /** Driving the queue, mute IS volume 0: the slider's own value unmutes, and
   *  the mute button must not be pressed as well (it would jump to full). */
  muteIsVolume?: boolean
}) {
  const t = useT()
  const label =
    what === "filmSound"
      ? t(muted ? "audio.playbackBar.unmuteFilmSound" : "audio.playbackBar.muteFilmSound")
      : t(muted ? "audio.playbackBar.unmutePlayback" : "audio.playbackBar.mutePlayback")
  const speaker = (
    <AppTooltip content={label}>
      <Button
        type="button"
        size={compact ? "icon-xs" : "icon-sm"}
        variant="ghost"
        className={compact ? "pointer-coarse:size-8" : undefined}
        aria-label={label}
        aria-pressed={muted}
        data-testid={compact ? "transport-volume" : undefined}
        onClick={onToggleMute}
      >
        {muted ? <VolumeX className={compact ? "size-4" : "h-4 w-4"} /> : <Volume2 className={compact ? "size-4" : "h-4 w-4"} />}
      </Button>
    </AppTooltip>
  )
  // The strip has no room for a slider, and opening one hid the mute behind a
  // second click. The speaker itself is the mute.
  if (compact && !withSlider) return speaker
  return (
    <div className="flex items-center gap-2">
      {speaker}
      <Slider
        min={0}
        max={1}
        step={0.01}
        value={[volume]}
        onValueChange={(next) => {
          const v = Array.isArray(next) ? next[0] : next
          onChange(v)
          // Reaching for the slider is asking to hear it. Leaving the mute on
          // would make the slider look broken — you would drag it up and get
          // nothing, with the reason two panes away.
          if (muted && v > 0 && !muteIsVolume) onToggleMute()
        }}
        aria-label={t("common.volume")}
        // The Slider's own `w-full` is plain (AQU-2498), so this width replaces it.
        className={compact ? "hidden w-20 shrink-0 @sm:block" : "hidden w-24 shrink-0 sm:block"}
        data-testid={compact ? "transport-volume-slider" : undefined}
      />
    </div>
  )
}
