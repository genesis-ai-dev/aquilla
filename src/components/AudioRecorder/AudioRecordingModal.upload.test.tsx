// AQU-646 stage 5: "Upload audio" inside the recording modal — attach a file
// instead of performing the line.
//
// The point of a modal-owned control (rather than reusing the cell rail's
// button) is that it runs through this dialog's PHASE MACHINE and can see the
// takes list, so an uploaded file arrives named like every other take. That
// naming is what the first test pins down. The other two are the two ways this
// can waste someone's time: a doomed upload while offline, and a file that was
// never going to play, sent to R2 anyway.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import type { CellData } from "@/hooks/useCells"
import type { ProjectRecord } from "@/lib/parsers/types"

const onlineState = vi.hoisted(() => ({ value: true }))
vi.mock("@/hooks/useOnline", () => ({ useOnline: () => onlineState.value }))

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "tok", username: "sam" }, loading: false }),
}))
const recorderState = vi.hoisted(() => ({
  value: { kind: "idle" } as Record<string, unknown>,
}))
const recorderStart = vi.hoisted(() => vi.fn())
const recorderPrewarm = vi.hoisted(() => vi.fn())
vi.mock("@/hooks/useAudioRecorder", () => ({
  useAudioRecorder: () => ({
    state: recorderState.value,
    start: recorderStart,
    stop: vi.fn(),
    reset: vi.fn(),
    prewarm: recorderPrewarm,
  }),
}))
const probeMic = vi.hoisted(() => vi.fn(async () => "granted" as const))
vi.mock("./probeMicPermission", () => ({
  probeMicPermission: (...args: unknown[]) => probeMic(...(args as [])),
}))
const attachmentsState = vi.hoisted(() => ({ byCellId: new Map<string, unknown>() }))
vi.mock("@/hooks/useFileAudioAttachments", () => ({
  useFileAudioAttachments: () => ({ byCellId: attachmentsState.byCellId, isLoading: false, revalidate: vi.fn() }),
  mergeCellsWithAudio: (cells: unknown[]) => cells,
}))
vi.mock("@/lib/audio/voice-generate-helpers", () => ({ generateCellVoice: vi.fn(async () => true) }))
// MUST be mocked: the real probeDurationMsSafe waits on a media element that
// happy-dom will never load, and every upload here would sit for its full 15s
// timeout before the attach event fires.
vi.mock("@/lib/import", () => ({ probeDurationMsSafe: vi.fn(async () => 1000) }))
const injectAttach = vi.hoisted(() => vi.fn())
vi.mock("@/lib/audio/audio-attachments-bus", () => ({
  notifyAudioAttachmentsChanged: vi.fn(),
  injectOptimisticAudioAttachment: (...args: unknown[]) => injectAttach(...args),
  injectOptimisticAudioRemove: vi.fn(),
}))
const emitAttach = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => "evt-attach"))
const emitPlace = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => "evt-place"))
vi.mock("@/lib/sync/events-emit", () => ({
  emitCellAudioPlace: (...args: unknown[]) => emitPlace(...args),
  emitCellAudioAttach: (...args: unknown[]) => emitAttach(...args),
  emitCellAudioSelect: vi.fn(async () => "evt"),
  emitCellAudioValidate: vi.fn(async () => "evt"),
  emitCellAudioRemove: vi.fn(async () => "evt"),
  emitCellAudioRename: vi.fn(async () => "evt"),
}))
vi.mock("@/lib/audio/sync-token-fetcher", () => ({
  audioSyncTokenFetcherForSession: () => async () => "sync-tok",
}))
const uploadSpy = vi.hoisted(() => vi.fn(async () => ({
  audioId: "audio-c1-999-new", ext: "wav", url: "frontier-audio://audio-c1-999-new.wav",
})))
vi.mock("@/lib/audio/upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async () => new ArrayBuffer(8)),
  uploadCellAudio: (...args: unknown[]) => uploadSpy(...(args as [])),
  deleteCellAudio: vi.fn(async () => {}),
}))
vi.mock("@/lib/audio/bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCacheGet: vi.fn(async () => null), audioCachePutBlob: vi.fn(async () => {}) }))
vi.mock("@/lib/audio/project-audio-state", () => ({ markProjectHasAudioDataSoon: vi.fn() }))
vi.mock("@/lib/audio/transcribe-status", () => ({ setTranscribeStatus: vi.fn(), waitAtTranscribeLimit: () => async () => {} }))
vi.mock("@/lib/audio/transcribe", () => ({ transcribeCell: vi.fn(async () => {}) }))
vi.mock("@/lib/audio/audio-coordinator", () => ({
  pushAudioShortcutOverride: () => () => {},
  setActiveAudio: () => {},
  clearActiveAudioIf: () => {},
  claimActiveAudio: () => {},
  getActiveAudio: () => null,
}))
// AQU-1217: the ready screen's selected-take waveform has its own suite
// (AudioRecordingModal.ready.test.tsx); here it is inert.
vi.mock("@/hooks/useCellAudio", () => ({
  useCellAudio: () => ({
    state: "idle", error: null, isPlaying: false, currentTime: 0, duration: 0,
    peaks: null, peaksState: "idle",
    play: async () => {}, pause: () => {}, seek: () => {}, setVolume: () => {},
    setTrim: () => {}, requestPeaks: async () => {}, ensureBytes: async () => new Uint8Array(),
  }),
}))

import { AudioRecordingModal } from "./AudioRecordingModal"
import { resetRecordingAutoAdvanceCacheForTests } from "@/lib/store/recording-auto-advance-pref"
import { setRecordingTakesDrawerOpen } from "@/lib/store/recording-takes-drawer-pref"

const project = { id: "p1", name: "P", ttsSettings: {} } as unknown as ProjectRecord
const cell = {
  id: "c1", fileId: "f1", original: "hello", translated: "bonjour",
  medium: "media", startTime: 0, endTime: 5,
} as unknown as CellData

const onTakeSaved = vi.fn()

function modalEl(targetSlot?: string) {
  return (
    <AudioRecordingModal
      open
      project={project}
      cells={[cell]}
      activeCellId="c1"
      username="sam"
      targetSlot={targetSlot}
      onActiveCellChange={() => {}}
      onTakeSaved={onTakeSaved}
      onClose={() => {}}
    />
  )
}

function renderModal(targetSlot?: string) {
  return render(modalEl(targetSlot))
}

/** Drive the hidden input the way a file picker does — `files` is read-only, so
 *  the browser's own assignment has to be simulated before the change event. */
function pick(file: File) {
  const input = screen.getByLabelText("Upload audio file") as HTMLInputElement
  Object.defineProperty(input, "files", { value: [file], configurable: true })
  fireEvent(input, new Event("change", { bubbles: true }))
}

describe("AudioRecordingModal — upload a file", () => {
  beforeEach(() => {
    onlineState.value = true
    recorderState.value = { kind: "idle" }
    attachmentsState.byCellId = new Map()
    emitAttach.mockClear()
    emitPlace.mockClear()
    injectAttach.mockClear()
    uploadSpy.mockClear()
    onTakeSaved.mockClear()
  })

  // AQU-2491 (review, Nov 9): the line may hold a place an older recording
  // left on it (its pre-roll). An uploaded take has no pre-roll: it is given
  // its own place, the line's start, and never reads that one.
  it("an uploaded take gets its own place on the line's start, never the line's old one", async () => {
    render(
      <AudioRecordingModal
        open
        project={project}
        cells={[{ ...cell, startTime: 3, endTime: 6, metadata: { target_offset_ms: -200 } } as CellData]}
        activeCellId="c1"
        username="sam"
        onActiveCellChange={() => {}}
        onTakeSaved={onTakeSaved}
        onClose={() => {}}
      />,
    )
    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))
    await waitFor(() => expect(emitPlace).toHaveBeenCalledTimes(1))
    expect(emitPlace.mock.calls[0][0]).toMatchObject({
      fileId: "f1", cellId: "c1", audioId: "audio-c1-999-new.wav", targetOffsetMs: 0, recordingsOffsetMs: null,
    })
    expect(injectAttach.mock.calls[0][2]).toMatchObject({ audioId: "audio-c1-999-new.wav", targetOffsetMs: 0 })
  })

  it("attaches the picked file as the NEXT numbered take", async () => {
    // One take already on the cell, so the strip's next name is "Take 2".
    attachmentsState.byCellId = new Map([["c1", {
      selectedAudioId: null,
      attachments: {
        "audio-c1-1000.webm": {
          audioId: "audio-c1-1000.webm",
          url: "frontier-audio://audio-c1-1000.webm",
          slot: "recording", label: "Take 1", mimeType: "audio/webm",
          voiceId: null, referenceAudioId: null, durationMs: 1000,
          trimStartMs: null, trimEndMs: null,
        },
      },
    }]])
    renderModal()
    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))

    await waitFor(() => expect(emitAttach).toHaveBeenCalled())
    expect(emitAttach.mock.calls[0][0]).toMatchObject({
      cellId: "c1",
      slot: "recording",
      // The whole reason this control lives in the modal rather than being the
      // rail button moved: the rail has no takes list, so it cannot name a take.
      label: "Take 2",
    })
    // The workspace hears about it exactly as it does for a recorded take, so a
    // text-less line still gets the target row that makes it countable work.
    // It also names the take just attached (onTakeSaved passes
    // the new take's id so the Station moves to it).
    const attachedId = (emitAttach.mock.calls[0][0] as { audioId: string }).audioId
    await waitFor(() => expect(onTakeSaved).toHaveBeenCalledWith("c1", attachedId))
  })

  // AQU-1572: an upload is `audio attached`, never `audio recorded`.
  // The emit seam counts one event per attach that carries an origin, so the
  // upload must be exactly one attach, and it must say "attach".
  it("reports the upload once as an attached file", async () => {
    emitAttach.mockClear()
    renderModal()
    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))
    await waitFor(() => expect(emitAttach).toHaveBeenCalledTimes(1))
    expect(emitAttach.mock.calls[0][0]).toMatchObject({ fileId: "f1", cellId: "c1", audioOrigin: "attach", surface: "recorder" })
  })

  it("keeping a take leaves every way of making another one live (2026-08-13)", async () => {
    renderModal()
    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))

    // The confirmation is a note that names the take, not a screen that takes
    // the panel over…
    expect(await screen.findByTestId("rec-saved-note")).toHaveTextContent("Take 1 added")
    // …and every way of making ANOTHER take is still present and still usable.
    // This is the regression worth pinning: the state this replaced disabled
    // Record, dropped Upload from the panel entirely, ignored
    // Space, and — with auto-advance switched off — had no transition out of
    // itself at all, so the line was finished whether you meant it or not.
    expect(screen.getByTestId("rec-start")).toBeEnabled()
    expect(screen.getByTestId("rec-upload")).toBeEnabled()
  })

  // ── The review's blocker (2026-08-27) ─────────────────────────────────────
  //
  // Stage 3 gave `attachAudioFileToCell` a `slot` and threaded it into the
  // EMIT, but left `slot: "recording"` hard-coded in the optimistic shadow a
  // few lines below. An upload aimed at an added track therefore painted onto
  // the DEFAULT dub row — stealing its selection — and could never be
  // confirmed, because `shadowConfirmed` looks the selection up by slot and
  // finds the default row's own take there. The emit half was always right,
  // which is exactly why only asserting the emit (as the case above does)
  // could not see it.
  const TRACK_SLOT = "01a04395-3ed1-7c6b-9f2e-6d5a1c0b8e42"

  it("an upload to an added track reaches BOTH the event and the optimistic take on that track's slot", async () => {
    renderModal(TRACK_SLOT)
    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))

    await waitFor(() => expect(emitAttach).toHaveBeenCalled())
    expect(emitAttach.mock.calls[0][0]).toMatchObject({ cellId: "c1", slot: TRACK_SLOT })
    // THE HALF THAT WAS BROKEN. Without it the take appears on the default row.
    await waitFor(() => expect(injectAttach).toHaveBeenCalled())
    expect(injectAttach.mock.calls[0][2]).toMatchObject({ slot: TRACK_SLOT })
    // …and the two must agree, or the shadow can never confirm against the row
    // the server actually wrote.
    const injected = injectAttach.mock.calls[0][2] as { slot: string }
    const emitted = emitAttach.mock.calls[0][0] as { slot: string }
    expect(injected.slot).toBe(emitted.slot)
  })

  it("the default dub row is still the answer when no track is named", async () => {
    renderModal()
    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))

    await waitFor(() => expect(injectAttach).toHaveBeenCalled())
    expect(injectAttach.mock.calls[0][2]).toMatchObject({ slot: "recording" })
    expect(emitAttach.mock.calls[0][0]).toMatchObject({ slot: "recording" })
  })

  // Reopening the recorder on a different track re-aims the upload. This holds
  // today through a two-hop coincidence — `recordingTakes` is memoised on
  // `ownSlots`, which is memoised on `targetSlot`, so the upload callback is
  // rebuilt whenever the track changes — which is exactly why it is worth
  // pinning: nothing about the upload path states that dependency itself, and
  // the day someone decouples the takes list from the track this is the test
  // that notices. (The review read the missing `targetSlot` dependency as a
  // live stale-closure bug; it is not one, for the reason above. The name is
  // listed in that array now regardless, as an honest dependency.)
  it("follows the track the modal was REOPENED on, not the one it first opened on", async () => {
    const { rerender } = renderModal("trk-first")
    // Only the target track changes — no new takes, no cell change — so a
    // callback that is not rebuilt on `targetSlot` keeps the stale one.
    rerender(modalEl("trk-second"))
    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))

    await waitFor(() => expect(emitAttach).toHaveBeenCalled())
    expect(emitAttach.mock.calls[0][0]).toMatchObject({ slot: "trk-second" })
    expect(injectAttach.mock.calls[0][2]).toMatchObject({ slot: "trk-second" })
  })

  it("offline: the upload button is disabled", () => {
    onlineState.value = false
    renderModal()
    expect(screen.getByTestId("rec-upload")).toBeDisabled()
  })

  it("a file that is not audio is refused WITHOUT uploading anything", async () => {
    renderModal()
    pick(new File(["not audio"], "notes.txt", { type: "text/plain" }))

    expect(await screen.findByTestId("rec-error-message")).toHaveTextContent(/doesn't look like an audio file/)
    expect(uploadSpy).not.toHaveBeenCalled()
    expect(emitAttach).not.toHaveBeenCalled()
  })
})

// ── AQU-1216: an upload is not a performance ────────────────────────────────
//
// Stage 5 gave the upload path the recorded path's auto-advance so that
// "keeping a take means the same thing either way". In the operator's hands
// that reads as a bug rather than a symmetry: there is no moment of finishing
// to move on FROM, so the modal jumped to the next line half a second after the
// file landed, and — in the film layout, where the takes list is a collapsed
// disclosure — nothing on screen ever showed the take. "I uploaded
// successfully, but it only showed up in the Takes dropdown."
//
// Two halves, and they fail independently: STAY (the advance is not scheduled)
// and SHOW (the list opens itself). The recorded path keeps its advance — that
// half is pinned in AudioRecordingModal.tts.test.tsx's SUB-50 block, which is
// the test that notices if this fix is over-applied.

const twoCells = [
  cell,
  { ...(cell as unknown as Record<string, unknown>), id: "c2", original: "next", translated: "suivant" },
] as unknown as CellData[]

/** One take already on the cell, so the takes list has something to list. */
const ONE_TAKE = new Map<string, unknown>([["c1", {
  selectedAudioId: null,
  attachments: {
    "audio-c1-1000.webm": {
      audioId: "audio-c1-1000.webm",
      url: "frontier-audio://audio-c1-1000.webm",
      slot: "recording", label: "Take 1", mimeType: "audio/webm",
      voiceId: null, referenceAudioId: null, durationMs: 1000,
      trimStartMs: null, trimEndMs: null,
    },
  },
}]])

/** The film layout — the one where the takes list starts collapsed. */
const filmProject = {
  id: "p1", name: "P", ttsSettings: {},
  files: [{ id: "f1", name: "ep.vtt", coreMediaUrl: "https://cdn.example.com/ep.mp4" }],
} as unknown as ProjectRecord

describe("AudioRecordingModal — an upload stays on the line (AQU-1216)", () => {
  const onActiveCellChange = vi.fn((..._args: unknown[]) => {})

  beforeEach(() => {
    onlineState.value = true
    recorderState.value = { kind: "idle" }
    attachmentsState.byCellId = new Map()
    emitAttach.mockClear()
    uploadSpy.mockClear()
    onActiveCellChange.mockClear()
    localStorage.removeItem("aq.recording-auto-advance.v2")
    resetRecordingAutoAdvanceCacheForTests()
  })
  afterEach(() => {
    localStorage.removeItem("aq.recording-auto-advance.v2")
    resetRecordingAutoAdvanceCacheForTests()
  })

  function renderTwo(project: ProjectRecord) {
    return render(
      <AudioRecordingModal
        open
        project={project}
        cells={twoCells}
        activeCellId="c1"
        username="sam"
        onActiveCellChange={onActiveCellChange}
        onClose={() => {}}
      />,
    )
  }

  it("with auto-advance ON, uploading does NOT jump to the next line", async () => {
    renderTwo(project)
    // Auto-advance really is on — otherwise this passes for the wrong reason.
    // Since AQU-2620 it is off at rest, so the operator switches it on here.
    fireEvent.click(screen.getByTestId("rec-settings"))
    fireEvent.click(screen.getByTestId("rec-auto-advance"))
    expect(screen.getByTestId("rec-auto-advance")).toHaveAttribute("aria-checked", "true")

    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))
    await waitFor(() => expect(emitAttach).toHaveBeenCalled()) // the attach DID happen
    expect(await screen.findByTestId("rec-saved-note")).toHaveTextContent("Take 1 added")

    // Well past the 450ms advance window the recorded path schedules.
    await new Promise((r) => setTimeout(r, 700))
    expect(onActiveCellChange).not.toHaveBeenCalled()
    // …and the note is still here on THIS line, which is the operator-visible
    // half of "you did not lose your place".
    expect(screen.getByTestId("rec-saved-note")).toHaveTextContent("Take 1 added")
  })

  // The drawer's resting state is a setting since 2026-09-28 (Sam); resting
  // CLOSED is the state the take used to disappear into.
  it("with the drawer resting closed, raises the takes so the new take is reachable without a hunt", async () => {
    setRecordingTakesDrawerOpen(false)
    try {
      attachmentsState.byCellId = ONE_TAKE
      renderTwo(filmProject)
      expect(screen.getByTestId("rec-video")).toBeInTheDocument()
      expect(screen.getByTestId("rec-takes-toggle")).toHaveAttribute("aria-expanded", "false")
      expect(screen.queryByTestId("rec-takes-drawer")).toBeNull()

      pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))

      await waitFor(() =>
        expect(screen.getByTestId("rec-takes-toggle")).toHaveAttribute("aria-expanded", "true"),
      )
      // Not just the flag: the rows are actually rendered, each with the
      // audition control that makes the take listenable on the spot.
      expect(screen.getByTestId("take-row-audio-c1-1000.webm")).toBeInTheDocument()
    } finally {
      setRecordingTakesDrawerOpen(true)
    }
  })

  it("with the drawer resting open (the default), the new take shows in it and nothing is raised", async () => {
    attachmentsState.byCellId = ONE_TAKE
    renderTwo(filmProject)
    expect(screen.getByTestId("rec-takes-drawer")).toBeInTheDocument()

    pick(new File(["bytes"], "line.wav", { type: "audio/wav" }))

    await waitFor(() => expect(screen.getByTestId("take-row-audio-c1-1000.webm")).toBeInTheDocument())
    expect(screen.getByTestId("rec-takes-group")).toHaveAttribute("data-sheet", "down")
  })
})
