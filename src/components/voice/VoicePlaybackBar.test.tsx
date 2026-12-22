/**
 * VoicePlaybackBar.test.tsx — the global Audio-lens playback bar.
 *
 * Confirms the transport renders (play-all / prev / next / speed / time /
 * volume) and that play-all is disabled when no line has voiced audio.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { act, render, screen, fireEvent } from "@testing-library/react"
import { renderWithTooltips, expectTooltip } from "@/test-utils/tooltip"

// No session → useFileAudioAttachments bails before any network read and
// returns an empty map, so the player hydrates purely from the `cells` prop.
// This isolates the transport/canPlay assertions from the audio-read hook
// (which otherwise pulls in useFrontierSession → react-query).
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: null, loading: false }),
}))

// Spy on startQueue while keeping the rest of the queue real (canPlay/state
// selectors). We only assert which index Play hands the queue (AQU-666).
vi.mock("@/lib/audio/play-queue", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/audio/play-queue")>()
  return { ...actual, startQueue: vi.fn(), setQueueRate: vi.fn(), pauseQueue: vi.fn(), queueRunsChosenLines: vi.fn(() => false) }
})

// A film owns the clock. `useVideoController` is how the bar reaches it, and
// `useTransportForFile` is what reports WHO is driving — both stubbed so the
// speed test can put the bar in the film-driven state without a video element.
const videoController = vi.hoisted(() => ({ setRate: vi.fn(), setVolume: vi.fn(), pause: vi.fn() }))
const transportSource = vi.hoisted(() => ({ value: "queue" as "queue" | "video" | "virtual" }))
// AQU-1565 follow-up: what the bar asked the transport, so a test can see the
// playback source it read from the store.
const transportArgs = vi.hoisted(() => ({ last: null as null | { playbackSource?: string } }))
vi.mock("@/lib/timeline/video-controller", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/timeline/video-controller")>()
  return { ...actual, useVideoController: () => videoController }
})
vi.mock("@/hooks/useTransportForFile", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useTransportForFile")>()
  return {
    ...actual,
    useTransportForFile: (args: Parameters<typeof actual.useTransportForFile>[0]) => {
      transportArgs.last = args
      return {
        ...actual.useTransportForFile(args),
        source: transportSource.value,
      }
    },
  }
})

// Lets a test hold the file's attachment read open (a signed-in cold load).
const audioRead = vi.hoisted(() => ({ hasLoaded: true }))
vi.mock("@/hooks/useFileAudioAttachments", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useFileAudioAttachments")>()
  return {
    ...actual,
    useFileAudioAttachments: (...args: Parameters<typeof actual.useFileAudioAttachments>) => ({
      ...actual.useFileAudioAttachments(...args),
      hasLoaded: audioRead.hasLoaded,
    }),
  }
})

// Counts the bar's own programme layouts (AQU-1758), laying out as ever.
vi.mock("@/lib/timeline/programme", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/timeline/programme")>()
  return { ...actual, layOutProgramme: vi.fn(actual.layOutProgramme) }
})

import { VoicePlaybackBar } from "./VoicePlaybackBar"
import { noteClockSeek } from "@/lib/timeline/video-clock"
import { startQueue, setQueueRate, pauseQueue, setProgrammeFilm, queueRunsChosenLines, __setQueuePlaybackForTests, stopQueue, setQueueVolume, getQueueProgress } from "@/lib/audio/play-queue"
import { layOutProgramme } from "@/lib/timeline/programme"
import { TimingModeControl } from "@/components/timeline/TimingModeControl"
import { pushAudioShortcutOverride } from "@/lib/audio/audio-coordinator"
import type { CellData } from "@/hooks/useCells"
import type { FrontierSession } from "@/lib/frontier/types"
import { __resetPlaybackSourceForTests, setPlaybackSource } from "@/lib/audio/playback-source"
import { resetSkipSilentLinesPrefCacheForTests, setSkipSilentLinesPref } from "@/lib/store/skip-silent-lines-pref"
import { getPlayThrough, resetPlayThroughCacheForTests, setPlayThrough } from "@/lib/store/play-through-pref"

function cell(over: Partial<CellData> = {}): CellData {
  return {
    id: "c1", fileId: "f1", cellLabel: "GEN 1:1", original: "", translated: "hello",
    context: "", group: "", type: "text", status: "empty",
    validationStatus: "none", activeValidators: [], validationHistory: [],
    history: [], threads: [],
    ...over,
  } as CellData
}

describe("VoicePlaybackBar", () => {
  it("renders the transport and disables play-all with no audio", async () => {
    renderWithTooltips(
      <VoicePlaybackBar cells={[cell()]} projectId="dev-project" session={null} settings={undefined} />,
    )
    const play = screen.getByLabelText("Play all") as HTMLButtonElement
    expect(play).toBeTruthy()
    expect(play.disabled).toBe(true)
    expect(screen.getByLabelText("Previous line")).toBeTruthy()
    expect(screen.getByLabelText("Next line")).toBeTruthy()
    // Sam, Dec 7: the speed lives behind the settings button, named by its tooltip.
    await expectTooltip(screen.getByLabelText("Play settings"), "Play settings")
    expect(screen.getByText("0:00 / 0:00")).toBeTruthy()
    expect(screen.getByText("No voiced lines yet")).toBeTruthy()
  })

  // Question 151 review: Play selected plays a chosen line with nothing to
  // hear in silence even with "Skip lines with nothing to play" on, so while
  // such a run plays on these lines the bar's Pause and steps stay usable.
  it("with nothing to play, a Play selected run playing on its lines can still be paused and stepped", () => {
    vi.mocked(queueRunsChosenLines).mockReturnValue(true)
    renderWithTooltips(
      <VoicePlaybackBar cells={[cell(), cell({ id: "c2" })]} projectId="dev-project" session={null} settings={undefined} />,
    )
    act(() => __setQueuePlaybackForTests({ cellId: "c1", currentTime: 0.5, playing: true, duration: 3 }))
    try {
      expect((screen.getByLabelText("Pause") as HTMLButtonElement).disabled).toBe(false)
      expect((screen.getByLabelText("Next line") as HTMLButtonElement).disabled).toBe(false)
      expect(screen.queryByText("No voiced lines yet")).toBeNull()
    } finally {
      act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 }))
      vi.mocked(queueRunsChosenLines).mockReturnValue(false)
    }
  })

  // The browser pass of question 151: any other run on these lines (the
  // timeline's restore cues the queue paused on a line) leaves Play greyed out
  // on lines with nothing to play, as before.
  it("with nothing to play, the queue cued on one of its lines (not a Play selected run) leaves Play greyed out", () => {
    renderWithTooltips(
      <VoicePlaybackBar cells={[cell(), cell({ id: "c2" })]} projectId="dev-project" session={null} settings={undefined} />,
    )
    act(() => __setQueuePlaybackForTests({ cellId: "c1", currentTime: 0.5, playing: true, duration: 3 }))
    try {
      expect((screen.getByLabelText("Next line") as HTMLButtonElement).disabled).toBe(true)
      expect((screen.getByLabelText("Previous line") as HTMLButtonElement).disabled).toBe(true)
    } finally {
      act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 }))
    }
  })

  it("enables play-all when a line has playable audio", () => {
    const voiced = cell({
      selectedGeneratedVoiceAudioId: "a1",
      attachments: { a1: { url: "blob:x", type: "audio/wav" } },
    })
    render(
      <VoicePlaybackBar cells={[voiced]} projectId="dev-project" session={null} settings={undefined} />,
    )
    const play = screen.getByLabelText("Play all") as HTMLButtonElement
    expect(play.disabled).toBe(false)
    expect(screen.getByText("Press play to listen")).toBeTruthy()
  })

  // Question 59: with "Skip lines with nothing to play" off, the queue plays
  // a line nobody has recorded through in silence only when the file follows
  // its recordings. There, Play is enabled on a file with no takes; following
  // the source the queue would play nothing, so Play stays greyed out.
  it.each([
    ["following the recordings: enabled", true, false],
    ["following the source: still greyed out", false, true],
  ] as const)("with Skip off and no takes, %s", (_label, freeTiming, disabled) => {
    setSkipSilentLinesPref(false)
    try {
      render(
        <VoicePlaybackBar cells={[cell()]} projectId="p" session={null} settings={undefined} freeTiming={freeTiming} />,
      )
      expect((screen.getByLabelText("Play all") as HTMLButtonElement).disabled).toBe(disabled)
    } finally {
      setSkipSilentLinesPref(true)
    }
  })

  // AQU-1643: a source clip arriving with the read hands the file from the
  // picture to the queue, so a press before it lands went to the wrong engine.
  it("holds play-all until the file's audio has been read", () => {
    transportSource.value = "video"
    audioRead.hasLoaded = false
    try {
      const { rerender } = render(
        <VoicePlaybackBar cells={[cell()]} projectId="p" session={null} settings={undefined} />,
      )
      const play = screen.getByLabelText("Play all") as HTMLButtonElement
      expect(play.disabled).toBe(true)
      expect(screen.queryByText("Press play to listen")).toBeNull()
      expect(screen.queryByText("No voiced lines yet")).toBeNull()
      audioRead.hasLoaded = true
      rerender(<VoicePlaybackBar cells={[cell()]} projectId="p" session={null} settings={undefined} />)
      expect((screen.getByLabelText("Play all") as HTMLButtonElement).disabled).toBe(false)
    } finally {
      transportSource.value = "queue"
      audioRead.hasLoaded = true
    }
  })

  it("renders nested below content under now-playing", () => {
    render(
      <VoicePlaybackBar
        cells={[cell()]}
        projectId="dev-project"
        session={null}
        settings={undefined}
        below={<span>Synced</span>}
      />,
    )
    expect(screen.getByText("Synced")).toBeTruthy()
    expect(screen.getByText("Nothing playing")).toBeTruthy()
  })

  describe("start section (AQU-666)", () => {
    const session = { jwt: "t" } as unknown as FrontierSession
    const voiced = (id: string): CellData =>
      cell({ id, selectedAudioId: `${id}-a`, attachments: { [`${id}-a`]: { url: `blob:${id}`, type: "audio/mpeg" } } })
    const sections = [voiced("s0"), voiced("s1"), voiced("s2")]

    beforeEach(() => { vi.mocked(startQueue).mockClear() })

    it("starts from the highlighted section, not the file start", () => {
      render(
        <VoicePlaybackBar cells={sections} projectId="p" session={session} settings={undefined} startCellId="s1" />,
      )
      fireEvent.click(screen.getByLabelText("Play all"))
      expect(startQueue).toHaveBeenCalledTimes(1)
      expect(vi.mocked(startQueue).mock.calls[0][1]).toBe(1)
    })

    it("starts from the top of the file when the first section is highlighted", () => {
      render(
        <VoicePlaybackBar cells={sections} projectId="p" session={session} settings={undefined} startCellId="s0" />,
      )
      fireEvent.click(screen.getByLabelText("Play all"))
      expect(vi.mocked(startQueue).mock.calls[0][1]).toBe(0)
    })

    it("falls back to the file start when nothing is highlighted", () => {
      render(
        <VoicePlaybackBar cells={sections} projectId="p" session={session} settings={undefined} startCellId={null} />,
      )
      fireEvent.click(screen.getByLabelText("Play all"))
      expect(vi.mocked(startQueue).mock.calls[0][1]).toBe(0)
    })

    // MERGE 2026-07-27 (AQU-660 × SUB-44/SUB-52). The media timeline and the
    // recording modal each claim Space for their own transport while on
    // screen. This bar binds Space on `window`, so without a guard it fired
    // as well: Space in the media lens toggled twice (net: nothing), and
    // Space in the recorder started playback underneath it — the very bug
    // SUB-52 fixed, re-entering from a new place.
    describe("spacebar yields to whoever claimed the audio shortcut", () => {
      const press = () =>
        fireEvent.keyDown(document.body, { key: " ", code: "Space" })

      it("toggles play/pause when nothing else has claimed it", () => {
        render(
          <VoicePlaybackBar cells={sections} projectId="p" session={session} settings={undefined} startCellId="s1" />,
        )
        press()
        expect(startQueue).toHaveBeenCalledTimes(1)
      })

      it("stands down while the timeline or the recorder holds the claim", () => {
        render(
          <VoicePlaybackBar cells={sections} projectId="p" session={session} settings={undefined} startCellId="s1" />,
        )
        const release = pushAudioShortcutOverride()
        press()
        expect(startQueue).not.toHaveBeenCalled()
        // …and takes it back the moment that claim is dropped.
        release()
        press()
        expect(startQueue).toHaveBeenCalledTimes(1)
      })
    })
  })
})

// AQU-2495 (review, Nov 9): after a run has ended the queue still holds the
// run's lines, which may be a chapter the person has since left, and Next
// played its first line whatever was now selected or showing; Previous did
// nothing. With nothing playing, both now step from where the person is: the
// selected line, else the chapter showing.
describe("VoicePlaybackBar — Next and Previous with nothing playing (AQU-2495)", () => {
  const session = { jwt: "t" } as unknown as FrontierSession
  const voiced = (id: string): CellData =>
    cell({ id, selectedAudioId: `${id}-a`, attachments: { [`${id}-a`]: { url: `blob:${id}`, type: "audio/mpeg" } } })
  const silent = (id: string): CellData => cell({ id })
  // The chapter now showing: Ruth 1.
  const ruth1 = [voiced("r1v1"), silent("r1v2"), voiced("r1v3"), voiced("r1v4")]
  const bar = (startCellId: string | null) => (
    <VoicePlaybackBar cells={ruth1} projectId="p" session={session} settings={undefined} startCellId={startCellId} />
  )
  const started = () => vi.mocked(startQueue).mock.calls.map(([ctx, from]) => [ctx.cells[from as number]?.id, ctx.cells === ruth1])

  beforeEach(() => { vi.mocked(startQueue).mockClear() })

  it("with a line selected, Next starts the line after it and Previous the one before with anything to play", () => {
    const { unmount } = render(bar("r1v3"))
    fireEvent.click(screen.getByLabelText("Next line"))
    fireEvent.click(screen.getByLabelText("Previous line"))
    expect(started()).toEqual([["r1v4", true], ["r1v1", true]])
    unmount()
  })

  it("with nothing selected, Next starts the chapter's first line and Previous its last", () => {
    render(bar(null))
    fireEvent.click(screen.getByLabelText("Next line"))
    fireEvent.click(screen.getByLabelText("Previous line"))
    expect(started()).toEqual([["r1v1", true], ["r1v4", true]])
  })

  // Sam (Nov 30): a run that ended inside a line leaves the playhead there;
  // Previous goes to that line's start, as it does while playing or paused,
  // and only from its first second to the line before.
  it("following the recordings, more than a second into the selected line, Previous starts that line again", () => {
    const { programme } = layOutProgramme(ruth1)
    const slot = programme.slots.find((s) => s.cellId === "r1v3")!
    expect(slot.slotLenSec).toBeGreaterThan(1.25)
    __setQueuePlaybackForTests({ cellId: null, currentTime: slot.startSec + 1.2, playing: false })
    const { unmount } = render(<VoicePlaybackBar cells={ruth1} projectId="p" session={session} settings={undefined} startCellId="r1v3" freeTiming />)
    fireEvent.click(screen.getByLabelText("Previous line"))
    unmount()
    __setQueuePlaybackForTests({ cellId: null, currentTime: slot.startSec + 0.5, playing: false })
    render(<VoicePlaybackBar cells={ruth1} projectId="p" session={session} settings={undefined} startCellId="r1v3" freeTiming />)
    fireEvent.click(screen.getByLabelText("Previous line"))
    expect(started()).toEqual([["r1v3", true], ["r1v1", true]])
    __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false })
  })

  it("past either end of the chapter there is nothing to step to, and nothing starts", () => {
    const { unmount } = render(bar("r1v4"))
    fireEvent.click(screen.getByLabelText("Next line"))
    unmount()
    render(bar("r1v1"))
    fireEvent.click(screen.getByLabelText("Previous line"))
    expect(startQueue).not.toHaveBeenCalled()
  })
})

// ── Speed reaches the takes, not just whoever owns the clock ────────────────
//
// The dubs always fire through the queue's overlay pool no matter which engine
// owns the clock, and that pool takes its speed from the QUEUE's rate. The bar
// used to hand the rate to one engine or the other — `drivesVideo ?
// videoController.setRate : setQueueRate` — so on a film the picture sped up
// and every take went on playing at 1x internally: it fired on cue (firing
// reads the clock) and then drifted within itself. Sam verified it live on a
// real film before this was fixed.
describe("VoicePlaybackBar — playback speed", () => {
  // Sam, Dec 7: a slider in the settings panel, in steps of 0.05×. One key
  // press from 1× is 1.05× (up) or 0.95× (down).
  const pickSpeed = (key: "ArrowRight" | "ArrowLeft") => {
    fireEvent.click(screen.getByLabelText("Play settings"))
    // The thumb is unmeasured here (no layout), so it is hidden from the
    // accessibility tree; its range input is what the keys reach.
    const slider = screen.getByTestId("transport-speed-slider").querySelector("input[type=range]") as HTMLInputElement
    expect(slider).toHaveAttribute("aria-label", "Playback speed")
    fireEvent.keyDown(slider, { key })
  }

  beforeEach(() => {
    transportSource.value = "queue"
    videoController.setRate.mockClear()
    vi.mocked(setQueueRate).mockClear()
  })

  it("tells the queue, so the dub overlays actually change speed", () => {
    render(<VoicePlaybackBar cells={[cell()]} projectId="p1" session={null} settings={undefined} />)
    pickSpeed("ArrowRight")
    expect(setQueueRate).toHaveBeenCalledWith(1.05)
  })

  it("tells BOTH the film and the queue when the film owns the clock", () => {
    transportSource.value = "video"
    render(<VoicePlaybackBar cells={[cell()]} projectId="p1" session={null} settings={undefined} />)
    pickSpeed("ArrowRight")
    // The picture…
    expect(videoController.setRate).toHaveBeenCalledWith(1.05)
    // …and the takes playing over it. This is the assertion the old
    // `? :` failed: it reached exactly one of these two.
    expect(setQueueRate).toHaveBeenCalledWith(1.05)
  })

  it("leaves the film alone when the queue owns the clock", () => {
    render(<VoicePlaybackBar cells={[cell()]} projectId="p1" session={null} settings={undefined} />)
    pickSpeed("ArrowLeft")
    expect(setQueueRate).toHaveBeenCalledWith(0.95)
    expect(videoController.setRate).not.toHaveBeenCalled()
  })
})

// AQU-2503 (Sam, Nov 9): following the source on a file with a film, a hidden
// line is gone, as a removed one is — the film plays on through its time, and
// Next and Previous line step past it to the lines either side.
describe("VoicePlaybackBar — a hidden line on a film's clock", () => {
  const seek = vi.fn()
  const cells = [
    cell({ id: "a", startTime: 0, endTime: 2 } as Partial<CellData>),
    cell({ id: "b", startTime: 3, endTime: 5, hidden: true } as Partial<CellData>),
    cell({ id: "c", startTime: 6, endTime: 8 } as Partial<CellData>),
  ]
  beforeEach(() => {
    transportSource.value = "video"
    seek.mockClear()
    ;(videoController as unknown as { seek: typeof seek }).seek = seek
  })
  afterEach(() => {
    transportSource.value = "queue"
    __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 })
  })

  it("next line goes past the hidden line, to the line after it", () => {
    act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 0.5, playing: false, duration: 8 }))
    render(<VoicePlaybackBar cells={cells} projectId="p1" session={null} settings={undefined} />)
    fireEvent.click(screen.getByLabelText("Next line"))
    expect(seek).toHaveBeenLastCalledWith(6)
  })

  it("previous line goes back past the hidden line, to the line before it", () => {
    act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 6.5, playing: false, duration: 8 }))
    render(<VoicePlaybackBar cells={cells} projectId="p1" session={null} settings={undefined} />)
    fireEvent.click(screen.getByLabelText("Previous line"))
    expect(seek).toHaveBeenLastCalledWith(0)
  })
})

// AQU-1565 follow-up. WHY: on a YouTube file with an uploaded recording the bar
// must drive the same engine the pane is sounding, which is the video's own
// sound until the person picks the recording. The bar reads that choice from
// the shared store, per file.
describe("VoicePlaybackBar — the chosen sound", () => {
  const YT = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"
  const media = cell({
    id: "m1", medium: "media", type: "media", original: "episode.wav",
    selectedAudioId: "f1-clip", attachments: { "f1-clip": { url: "frontier-audio://f1-clip.wav", type: "audio" } },
  })

  it("asks for the video's own sound by default, and the recording once picked", () => {
    __resetPlaybackSourceForTests()
    localStorage.removeItem("aquilla:playbackSource:f1")
    const { rerender } = render(
      <VoicePlaybackBar cells={[media]} projectId="p" session={null} settings={undefined} coreMediaUrl={YT} videoPaneOnScreen />,
    )
    expect(transportArgs.last?.playbackSource).toBe("video")
    act(() => setPlaybackSource("f1", "recording"))
    rerender(
      <VoicePlaybackBar cells={[media]} projectId="p" session={null} settings={undefined} coreMediaUrl={YT} videoPaneOnScreen />,
    )
    expect(transportArgs.last?.playbackSource).toBe("recording")
    localStorage.removeItem("aquilla:playbackSource:f1")
    __resetPlaybackSourceForTests()
  })

  it("asks for the recording on a streamed film, as it always did", () => {
    render(
      <VoicePlaybackBar cells={[media]} projectId="p" session={null} settings={undefined} coreMediaUrl="https://cdn/ep.m3u8" videoPaneOnScreen />,
    )
    expect(transportArgs.last?.playbackSource).toBe("recording")
  })
})

// Media redesign, layout (Sam, Oct 27): the media view's transport is a thin
// strip along its bottom — the time, previous · play · next, speed, volume,
// and nothing else.
describe("VoicePlaybackBar — the media view's strip", () => {
  it("is 40 px with the time at the left, the three transport buttons, then speed and volume", () => {
    render(<VoicePlaybackBar variant="strip" cells={[cell()]} projectId="p" session={null} settings={undefined} />)
    const strip = screen.getByTestId("media-play-strip")
    expect(strip.className).toContain("h-10")
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 0:00")
    const centre = screen.getByTestId("top-transport")
    expect(Array.from(centre.querySelectorAll("button")).map((b) => b.getAttribute("aria-label"))).toEqual([
      "Previous line",
      "Play all",
      "Next line",
    ])
    // Sam, Dec 7: the volume and its mute sit at the left beside the time;
    // speed lives behind the settings button at the right.
    expect(screen.getByTestId("transport-volume")).toBeInTheDocument()
    expect(screen.getByTestId("transport-volume-slider")).toBeInTheDocument()
    expect(screen.getByTestId("transport-settings")).toHaveAccessibleName("Play settings")
    expect(screen.queryByTestId("transport-speed")).toBeNull()
    // No "now playing" line, no scrubber, no status.
    expect(screen.queryByRole("slider", { name: "Seek" })).toBeNull()
    expect(strip).not.toHaveTextContent(/Nothing playing|Press play/)
  })

  it("mutes from the speaker itself, without opening a volume popover", () => {
    render(<VoicePlaybackBar variant="strip" cells={[cell()]} projectId="p" session={null} settings={undefined} />)
    const speaker = screen.getByTestId("transport-volume")
    expect(speaker).toHaveAttribute("aria-pressed", "false")
    fireEvent.click(speaker)
    expect(screen.queryByRole("slider", { name: "Volume" })).toBeNull()
    expect(screen.getByTestId("transport-volume")).toHaveAttribute("aria-pressed", "true")
    fireEvent.click(screen.getByTestId("transport-volume"))
    expect(screen.getByTestId("transport-volume")).toHaveAttribute("aria-pressed", "false")
  })

  // On a timed file with no film the virtual clock drives, and the takes are
  // what you hear: the speaker is the playback's, not a film's.
  it("on a timed file with no film, the speaker mutes playback, not a film", async () => {
    const { setQueueVolume } = await import("@/lib/audio/play-queue")
    transportSource.value = "virtual"
    try {
      render(<VoicePlaybackBar variant="strip" cells={[cell()]} projectId="p" session={null} settings={undefined} />)
      const speaker = screen.getByTestId("transport-volume")
      expect(speaker).toHaveAttribute("aria-label", "Mute playback")
      fireEvent.click(speaker)
      expect(screen.getByTestId("transport-volume")).toHaveAttribute("aria-pressed", "true")
      expect(screen.getByTestId("transport-volume")).toHaveAttribute("aria-label", "Unmute playback")
    } finally {
      transportSource.value = "queue"
      setQueueVolume(1)
    }
  })

  // AQU-2677 (ETEN 3.2): Play is as big as the Station's (StationTransport's
  // station-play: size-8, a size-4 filled icon), so it is easy to spot; the
  // buttons beside it keep their size.
  it("has a Play button as big as the Station's, with its name and focus ring", () => {
    render(<VoicePlaybackBar variant="strip" cells={[cell()]} projectId="p" session={null} settings={undefined} />)
    const play = screen.getByTestId("transport-play")
    expect(play.className).toMatch(/\bsize-8\b/)
    expect(play.className).toContain("focus-visible:ring-3")
    expect(play).toHaveAttribute("aria-label", "Play all")
    const icon = play.querySelector("svg")!
    expect(icon.getAttribute("class")).toMatch(/\bsize-4\b/)
    expect(icon.getAttribute("fill")).toBe("currentColor")
    const prev = screen.getByRole("button", { name: "Previous line" })
    expect(prev.className).toMatch(/\bsize-6\b/)
  })

  it("drops the time first on a narrow view (a container query), never the buttons", () => {
    render(<VoicePlaybackBar variant="strip" cells={[cell()]} projectId="p" session={null} settings={undefined} />)
    expect(screen.getByTestId("transport-time").className).toMatch(/\bhidden\b.*@md:inline/)
    expect(screen.getByTestId("transport-play").className).not.toContain("hidden")
  })
})

// AQU-1758, from the removal's own screenshots: before anything played, a
// book's strip read "0:00 / 0:00"; while Ruth 1 played it read "1:16 / 1:27"
// beside a Timing control saying "1 min 28 s long". Both are the same number —
// the chapter laid out end to end, 87.94 s — and the strip floored it.
describe("VoicePlaybackBar — the strip's length (AQU-1758)", () => {
  const take = (id: string, ms: number): CellData => {
    const audioId = `audio-${id}-1700000000-take.wav`
    return cell({
      id, cellLabel: id, translated: "",
      selectedAudioId: audioId,
      attachments: { [audioId]: { type: "audio", url: "frontier-audio://take", durationMs: ms } },
    } as Partial<CellData>)
  }
  // A book: no times, two recorded verses, 87.94 s laid end to end.
  const BOOK = [take("v1", 43_700), take("v2", 44_240)]
  const strip = () => (
    <VoicePlaybackBar variant="strip" cells={BOOK} projectId="p" session={null} settings={undefined} freeTiming />
  )
  beforeEach(() => {
    transportSource.value = "queue"
    __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 })
  })

  it("writes hours once the length passes an hour", () => {
    // 278794 s is what the strip used to print as 4646:34.
    act(() => __setQueuePlaybackForTests({ cellId: "v1", currentTime: 3661, playing: true, duration: 278794 }))
    render(strip())
    expect(screen.getByTestId("transport-time")).toHaveTextContent("1:01:01 / 77:26:34")
    act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 }))
  })

  it("shows the book's laid-out length before anything plays", () => {
    expect(layOutProgramme(BOOK).programme.totalSec).toBeCloseTo(87.94, 2)
    render(strip())
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 1:28")
  })

  it("states that length as the Timing menu does, while it plays too", async () => {
    // Board 55: the length is in the Timing menu, beside each choice.
    render(<TimingModeControl mode="audioFirst" onChange={() => {}} sourceUnavailable lengths={{ audioFirst: 87.94 }} />)
    fireEvent.click(screen.getByTestId("tl-timing-mode-trigger"))
    expect(await screen.findByTestId("tl-timing-mode-audioFirst-length")).toHaveTextContent("1 min 28 s")
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
    act(() => __setQueuePlaybackForTests({ cellId: "v1", currentTime: 79.46, playing: true, duration: 87.94 }))
    render(strip())
    expect(screen.getByTestId("transport-time")).toHaveTextContent("1:19 / 1:28")
    act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 }))
  })

  // The timeline and the play queue each lay the same lines out already; the
  // strip's own layout is only for the length before play.
  it("lays nothing out while it plays: the queue gives the length then", () => {
    act(() => __setQueuePlaybackForTests({ cellId: "v1", currentTime: 10, playing: true, duration: 87.94 }))
    vi.mocked(layOutProgramme).mockClear()
    const { rerender } = render(strip())
    // A generate lands on a line mid-play.
    rerender(<VoicePlaybackBar variant="strip" cells={[...BOOK]} projectId="p" session={null} settings={undefined} freeTiming />)
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:10 / 1:28")
    expect(layOutProgramme).not.toHaveBeenCalled()
    act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 }))
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 1:28")
  })

  it("keeps a file that follows its source as it was before play", () => {
    render(<VoicePlaybackBar variant="strip" cells={BOOK} projectId="p" session={null} settings={undefined} />)
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 0:00")
  })

  // Found in the browser, Oct 29: with the last line hidden, the strip read
  // 0:18 while it played and 0:20 after a reload, because before play it laid
  // the lines out with the hidden line's music still running on past its end.
  // AQU-2503: a hidden line is gone altogether now, its music and its own
  // length with it, on the timeline and the strip alike.
  it("before play, leaves out a hidden line and what it would play, as the queue does (AQU-2252, AQU-2503)", () => {
    const TRACK = "01a17e67-ef58-74f7-a093-be935876197b"
    const music = `audio-v3-1700000500-music.wav`
    const v3 = {
      ...take("v3", 2_900),
      hidden: true,
      selectedBySlot: { [TRACK]: music },
    } as CellData
    v3.attachments = { ...v3.attachments, [music]: { type: "audio", url: "frontier-audio://music", slot: TRACK, durationMs: 30_000, targetOffsetMs: 0 } } as never
    const cells = [...BOOK, v3]
    const tracks = { layerTrackSlots: [TRACK] }
    // Shown, v3's 30 s of music runs on to 1:58. Hidden, v3 and its music are
    // gone, so the chapter ends with v2: the book's own 1:28.
    expect(layOutProgramme(cells.map((c) => ({ ...c, hidden: false })), tracks).programme.totalSec).toBeCloseTo(117.94, 2)
    expect(layOutProgramme(cells, tracks).programme.totalSec).toBeCloseTo(87.94, 2)
    render(<VoicePlaybackBar variant="strip" cells={cells} projectId="p" session={null} settings={undefined} freeTiming programmeTracks={tracks} />)
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 1:28")
  })
})

describe("VoicePlaybackBar — keeps the selection bar off Play/Pause (question 123)", () => {
  let rectSpy: ReturnType<typeof vi.spyOn> | null = null
  const root = document.documentElement
  const clearance = () => root.style.getPropertyValue("--playback-bar-clearance")

  beforeEach(() => {
    Object.defineProperty(root, "clientHeight", { configurable: true, value: 900 })
  })
  afterEach(() => {
    rectSpy?.mockRestore()
    rectSpy = null
    // @ts-expect-error -- drop the test's own clientHeight, back to jsdom's.
    delete root.clientHeight
    root.style.removeProperty("--playback-bar-clearance")
  })

  /** Every element reports the bar's box: its top `top` px down a 900 px window. */
  function barTopAt(top: number, height: number) {
    rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      { top, bottom: top + height, height, width: 1000, left: 0, right: 1000, x: 0, y: top, toJSON: () => ({}) } as DOMRect,
    )
  }

  it("the Media view's strip publishes its height from the window's bottom, and takes it back when it goes", () => {
    barTopAt(868, 32)
    const { unmount } = render(
      <VoicePlaybackBar variant="strip" cells={[cell()]} projectId="p" session={null} settings={undefined} />,
    )
    expect(clearance()).toBe("32px")
    unmount()
    expect(clearance()).toBe("")
  })

  it("the Text view's bar publishes its real height, status rows and all", () => {
    barTopAt(812, 88)
    render(
      <VoicePlaybackBar cells={[cell()]} projectId="p" session={null} settings={undefined} below={<span>Synced</span>} />,
    )
    expect(clearance()).toBe("88px")
  })
})

// AQU-2253 (Sam, Nov 9): following the recordings a LINKED film plays on its
// own clock, so Play runs to whichever ends later: the lines or the film. The
// workspace tells the queue the film's length and which lines are its file's
// (`setProgrammeFilm`); the strip offers Play wherever there is a film to run,
// and shows the length Play will run to.
describe("VoicePlaybackBar: a linked film following the recordings (AQU-2253)", () => {
  const session = { jwt: "t" } as unknown as FrontierSession
  const take = (id: string, ms: number): CellData => {
    const audioId = `audio-${id}-1700000000-take.wav`
    return cell({
      id, cellLabel: id, translated: "",
      selectedAudioId: audioId,
      attachments: { [audioId]: { type: "audio", url: "frontier-audio://take", durationMs: ms } },
    } as Partial<CellData>)
  }
  // Nothing recorded yet: two lines with words and no take.
  const UNRECORDED = [cell({ id: "u1", original: "One" }), cell({ id: "u2", original: "Two" })]
  // Two recorded lines, 87.94 s laid end to end.
  const RECORDED = [take("v1", 43_700), take("v2", 44_240)]
  const strip = (cells: CellData[], over: Partial<React.ComponentProps<typeof VoicePlaybackBar>> = {}) => (
    <VoicePlaybackBar
      variant="strip" cells={cells} projectId="p" session={session} settings={undefined}
      coreMediaUrl="https://films.test/episode.m3u8" videoPaneOnScreen freeTiming {...over}
    />
  )
  const filmFor = (cells: CellData[], endSec: number) =>
    act(() => setProgrammeFilm({ endSec, cellIds: new Set(cells.map((c) => c.id)) }))

  beforeEach(() => {
    transportSource.value = "queue"
    vi.mocked(startQueue).mockClear()
    __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 })
  })
  afterEach(() => {
    act(() => setProgrammeFilm(null))
  })

  it("nothing recorded yet and no film to run: Play is off, as before", () => {
    render(strip(UNRECORDED))
    expect((screen.getByTestId("transport-play") as HTMLButtonElement).disabled).toBe(true)
  })

  it("nothing recorded yet: Play is offered, and runs the film", () => {
    render(strip(UNRECORDED))
    filmFor(UNRECORDED, 2700)
    const play = screen.getByTestId("transport-play") as HTMLButtonElement
    expect(play.disabled).toBe(false)
    fireEvent.click(play)
    expect(startQueue).toHaveBeenCalledTimes(1)
    expect(vi.mocked(startQueue).mock.calls[0][0].cells.map((c) => c.id)).toEqual(["u1", "u2"])
  })

  it("a film that could not be loaded (the workspace takes it away): Play goes off again", () => {
    render(strip(UNRECORDED))
    filmFor(UNRECORDED, 2700)
    expect((screen.getByTestId("transport-play") as HTMLButtonElement).disabled).toBe(false)
    act(() => setProgrammeFilm(null))
    expect((screen.getByTestId("transport-play") as HTMLButtonElement).disabled).toBe(true)
  })

  it("another file's film does not switch Play on here", () => {
    render(strip(UNRECORDED))
    act(() => setProgrammeFilm({ endSec: 2700, cellIds: new Set(["x1", "x2"]) }))
    expect((screen.getByTestId("transport-play") as HTMLButtonElement).disabled).toBe(true)
  })

  it("following the source the film's length is not the strip's business", () => {
    render(strip(UNRECORDED, { freeTiming: false, videoPaneOnScreen: false }))
    filmFor(UNRECORDED, 2700)
    expect((screen.getByTestId("transport-play") as HTMLButtonElement).disabled).toBe(true)
  })

  it("before play, the length shown is the film's when it outlasts the lines", () => {
    render(strip(RECORDED))
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 1:28")
    filmFor(RECORDED, 2700)
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 45:00")
  })

  it("before play, a film shorter than the lines leaves the lines' length", () => {
    render(strip(RECORDED))
    filmFor(RECORDED, 30)
    expect(screen.getByTestId("transport-time")).toHaveTextContent("0:00 / 1:28")
  })

  // AQU-2253 (Sam, Nov 9): the film is the lines' source, so Play is offered
  // wherever it plays behind the lines, not only where Play runs on past them.
  it("the film's length not known yet: Play is offered with nothing recorded, and the length shown is the lines'", () => {
    render(strip(UNRECORDED))
    act(() => setProgrammeFilm({ endSec: null, cellIds: new Set(UNRECORDED.map((c) => c.id)) }))
    expect((screen.getByTestId("transport-play") as HTMLButtonElement).disabled).toBe(false)
    render(strip(RECORDED))
    act(() => setProgrammeFilm({ endSec: null, cellIds: new Set(RECORDED.map((c) => c.id)) }))
    expect(screen.getAllByTestId("transport-time")[1]).toHaveTextContent("0:00 / 1:28")
  })

  it("one chapter of a book under the film: Play is offered with nothing recorded, and the length shown is the chapter's", () => {
    // The film is named with every chapter's lines, and runs on past none.
    const otherChapter = [cell({ id: "u9", original: "Nine" })]
    render(strip(UNRECORDED))
    act(() => setProgrammeFilm({ endSec: 2700, runsOn: false, cellIds: new Set([...UNRECORDED, ...RECORDED, ...otherChapter].map((c) => c.id)) }))
    expect((screen.getByTestId("transport-play") as HTMLButtonElement).disabled).toBe(false)
    render(strip(RECORDED))
    expect(screen.getAllByTestId("transport-time")[1]).toHaveTextContent("0:00 / 1:28")
  })
})

// The check of the q44 fixes (Nov 12), SHOULD A: the strip's Play is the
// queue's own answer (`linesPlaybackStopsAt`), and that answer depends on
// "Skip lines with nothing to play". The strip reads the setting itself and
// hands it on, so turning it on or off in the timeline's settings moves Play
// at once, as the queue would play it.
describe("VoicePlaybackBar — the strip's Play follows \"Skip lines with nothing to play\"", () => {
  const session = { jwt: "t" } as unknown as FrontierSession
  const UNRECORDED = [cell({ id: "u1", original: "One" }), cell({ id: "u2", original: "Two" })]
  const strip = (cells: CellData[]) => (
    <VoicePlaybackBar variant="strip" cells={cells} projectId="p" session={session} settings={undefined} freeTiming />
  )
  const playOff = () => (screen.getByTestId("transport-play") as HTMLButtonElement).disabled
  beforeEach(() => {
    localStorage.removeItem("aq.skip-silent-lines.v1")
    resetSkipSilentLinesPrefCacheForTests()
    transportSource.value = "queue"
    __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 })
  })
  afterEach(() => {
    act(() => setSkipSilentLinesPref(true))
    localStorage.removeItem("aq.skip-silent-lines.v1")
    resetSkipSilentLinesPrefCacheForTests()
  })

  it("Skip off: Play is offered on a book with nothing recorded, which the queue plays through", () => {
    setSkipSilentLinesPref(false)
    render(strip(UNRECORDED))
    expect(playOff()).toBe(false)
  })

  it("Skip turned off while the strip is up: Play comes on; turned on again: it goes off", () => {
    render(strip(UNRECORDED))
    expect(playOff()).toBe(true)
    act(() => setSkipSilentLinesPref(false))
    expect(playOff()).toBe(false)
    act(() => setSkipSilentLinesPref(true))
    expect(playOff()).toBe(true)
  })
})


// Sam, Dec 7: one settings button where the speed menu was: the speed on a
// slider, and on a file with chapters or milestones, "Play through".
describe("VoicePlaybackBar — play settings and Play through", () => {
  const divisions = { a: "ch1", a2: "ch1", b: "ch2", c: "ch3" } as Record<string, string>
  const playThrough = { kind: "chapters" as const, divisionOf: (id: string) => divisions[id] ?? null }
  const milestones = { ...playThrough, kind: "milestones" as const }
  const three = [cell({ id: "a" }), cell({ id: "a2" }), cell({ id: "b" }), cell({ id: "c" })]
  const at = (cellId: string | null, currentTime: number, playing = true) =>
    act(() => __setQueuePlaybackForTests({ cellId, currentTime, playing, duration: 12 }))

  beforeEach(() => {
    try {
      localStorage.removeItem("aq.play-through.v2")
    } catch { /* no storage */ }
    resetPlayThroughCacheForTests()
    vi.mocked(pauseQueue).mockClear()
    transportSource.value = "queue"
  })
  afterEach(() => {
    act(() => __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false, duration: 0 }))
  })

  it("shows no Play through switch on a file without chapters or milestones", () => {
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} />)
    fireEvent.click(screen.getByLabelText("Play settings"))
    expect(screen.getByTestId("transport-speed-slider")).toBeInTheDocument()
    expect(screen.queryByTestId("transport-play-through")).toBeNull()
  })

  it("names chapters on a book, starts off, and turning it on is remembered", () => {
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    fireEvent.click(screen.getByLabelText("Play settings"))
    expect(screen.getByText("Play through chapters")).toBeInTheDocument()
    expect(screen.getByText("Play stops at the end of each chapter.")).toBeInTheDocument()
    const sw = screen.getByTestId("transport-play-through")
    expect(sw).toHaveAttribute("aria-checked", "false")
    fireEvent.click(sw)
    expect(getPlayThrough()).toBe(true)
    expect(localStorage.getItem("aq.play-through.v2")).toBe("on")
    expect(screen.getByText("When a chapter ends, Play carries on into the next one.")).toBeInTheDocument()
  })

  it("names milestones on any other file: the same setting, off by default (Sam, Dec 7)", () => {
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={milestones} />)
    fireEvent.click(screen.getByLabelText("Play settings"))
    expect(screen.getByText("Play through milestones")).toBeInTheDocument()
    expect(screen.getByTestId("transport-play-through")).toHaveAttribute("aria-checked", "false")
    act(() => setPlayThrough(true))
    expect(screen.getByTestId("transport-play-through")).toHaveAttribute("aria-checked", "true")
  })

  it("off: pauses when Play runs on into the next chapter", () => {
    setPlayThrough(false)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    expect(pauseQueue).not.toHaveBeenCalled()
    at("b", 4.1)
    expect(pauseQueue).toHaveBeenCalledTimes(1)
  })

  it("off: still stops when the next chapter's first line is loading, not yet playing", () => {
    setPlayThrough(false)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    act(() => __setQueuePlaybackForTests({ cellId: "b", currentTime: 4.0, playing: false, loading: true, duration: 12 }))
    expect(pauseQueue).toHaveBeenCalledTimes(1)
  })

  it("off: a deliberate move into the next chapter (a pick, a seek, Next) plays on", () => {
    setPlayThrough(false)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    act(() => stopQueue()) // counts as a deliberate move, like a pick or a seek
    at("b", 4.1)
    expect(pauseQueue).not.toHaveBeenCalled()
  })

  it("off: running on past an empty chapter still stops", () => {
    setPlayThrough(false)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    at("c", 8.1) // chapter 2 had nothing to play: the queue stepped over it by itself
    expect(pauseQueue).toHaveBeenCalledTimes(1)
  })

  it("off: after Next within a chapter, the next chapter end still stops", () => {
    setPlayThrough(false)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    act(() => stopQueue()) // Next: a deliberate move
    at("a2", 2.0)
    at("a2", 2.5)
    at("b", 4.1) // ran on
    expect(pauseQueue).toHaveBeenCalledTimes(1)
  })

  it("off: a stretch with no line playing between chapters does not hide the crossing", () => {
    setPlayThrough(false)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    act(() => __setQueuePlaybackForTests({ cellId: "", currentTime: 3, playing: false, loading: true, duration: 12 }))
    at("b", 4.1)
    expect(pauseQueue).toHaveBeenCalledTimes(1)
  })

  it("film: Play running on still stops when the clock leaps over silent lines", () => {
    setPlayThrough(false)
    transportSource.value = "video"
    videoController.pause.mockClear()
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    at("b", 9.0) // skipping silent lines moves the clock several seconds in one tick
    expect(videoController.pause).toHaveBeenCalledTimes(1)
  })

  it("film: a short seek into the next chapter (Next, a click) plays on", () => {
    setPlayThrough(false)
    transportSource.value = "video"
    videoController.pause.mockClear()
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 3.3)
    act(() => noteClockSeek())
    at("b", 4.0)
    expect(videoController.pause).not.toHaveBeenCalled()
  })

  it("on: plays on into the next chapter", () => {
    setPlayThrough(true)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("a", 0.5)
    at("b", 4.1)
    expect(pauseQueue).not.toHaveBeenCalled()
  })

  it("off: a press of Play in the new chapter plays it, without stopping again at once", () => {
    setPlayThrough(false)
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} playThrough={playThrough} />)
    at("b", 4.1)
    expect(pauseQueue).not.toHaveBeenCalled()
  })

  it("dragging the volume up from muted, driving the queue, sets that volume (not full)", () => {
    act(() => setQueueVolume(0))
    render(<VoicePlaybackBar variant="strip" cells={three} projectId="p" session={null} settings={undefined} />)
    const input = screen.getByTestId("transport-volume-slider").querySelector("input[type=range]") as HTMLInputElement
    fireEvent.change(input, { target: { value: "0.3" } })
    expect(getQueueProgress().volume).toBeCloseTo(0.3)
    act(() => setQueueVolume(1))
  })
})
