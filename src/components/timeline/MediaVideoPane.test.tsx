import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { HOLD_PATIENCE_MS } from "@/lib/audio/hold-rules"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { FrontierSession } from "@/lib/frontier/types"

vi.mock("@/lib/audio/sync-token-fetcher", () => ({
  audioSyncTokenFetcherForSession: () => async () => "picture-token",
}))

import type { CellData } from "@/hooks/useCells"
import type { QueueForFile } from "@/lib/audio/queue-scope"

// The queue is a module singleton driving real Audio elements; the pane only
// reads it. Stub the three entry points it uses so a test can put the transport
// wherever it likes without any audio.
let mockQueue: QueueForFile = {
  active: false,
  playing: false,
  running: false,
  cellId: null,
  kind: "idle",
  errorMessage: null,
  progress: { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false },
}
let mockAudibility: { source: boolean; target: boolean } = { source: true, target: true }
vi.mock("@/lib/audio/play-queue", () => ({
  useQueueForFile: () => mockQueue,
  // Mirrors the real rule: the queue's clock is file time only for a media cell
  // backed by the shared source clip.
  queueClockIsFileTime: (c: CellData | undefined | null) =>
    c?.medium === "media" && Boolean(c?.attachments),
  // Whether the film's soundtrack is on — the pane honours it when it is the
  // thing making the sound.
  useQueueAudibility: () => mockAudibility,
  // Stage 2: the pane seeds this file's persisted preference into the store on
  // mount and writes it back from the header's mute button, both through
  // @/lib/audio/audibility, which reaches for these two. The setter is inert on
  // purpose — `mockAudibility` stays the ONE thing deciding what the pane sees,
  // so a test can still put the flag wherever it likes before rendering.
  getQueueAudibility: () => mockAudibility,
  setQueueAudibility: () => {},
  stopQueue: () => stopQueue(),
  // AQU-2253 (review, Nov 9): where the film is the clock the pane reports the
  // film's second to the queue, and pauses and resumes it around a film the
  // browser will not start.
  getQueueProgress: () => mockQueue.progress,
  tickProgrammeFilm: (...args: [number, boolean?]) => tickProgrammeFilm(...args),
  pauseQueue: () => pauseQueue(),
  resumeQueue: () => resumeQueue(),
}))
// Hoisted with the mock above, so the factory can reach it.
const { stopQueue, tickProgrammeFilm, pauseQueue, resumeQueue } = vi.hoisted(() => ({
  stopQueue: vi.fn(),
  tickProgrammeFilm: vi.fn(),
  pauseQueue: vi.fn(),
  resumeQueue: vi.fn(async () => {}),
}))

// AQU-1565 follow-up: the sound menu stops both players before it hands the
// transport over. Spied, so a test can see the pause without real audio.
const pauseAllTransports = vi.fn()
vi.mock("@/lib/audio/transport-pause", () => ({
  pauseAllTransports: () => pauseAllTransports(),
}))

vi.mock("youtube-video-element", () => {
  class FakeYouTubeVideo extends HTMLElement {
    paused = true
    currentTime = 0
    readyState = 0
    muted = false
    // The real element has a `config` property, so React hands the object over
    // as a property rather than stringifying it into an attribute.
    config: Record<string, unknown> | null = null
    play() { return Promise.resolve() }
    pause() {}
    load() {}
  }
  if (!customElements.get("youtube-video")) customElements.define("youtube-video", FakeYouTubeVideo)
  return {}
})

import { MediaVideoPane, readCaptionPlacement, readSubtitleMode } from "./MediaVideoPane"
import { createVideoSeekStore } from "./video-seek-store"
import { DOCK_HOST_MOVING } from "./media-dock-layout"
import { applyFilmSoundDb } from "@/lib/audio/track-volume"
import { getVideoController } from "@/lib/timeline/video-controller"
import { __resetPlaybackSourceForTests, playbackSourceKey } from "@/lib/audio/playback-source"
import {
  getVideoBuffering,
  getVideoSoundingCellId,
  resetVideoClockForTests,
} from "@/lib/timeline/video-clock"

const cell = (o: Partial<CellData>): CellData =>
  ({ id: "c1", fileId: "f1", original: "", translated: "", medium: "media", ...o }) as unknown as CellData

// `attachments` present = backed by the shared source clip, i.e. the queue's
// clock is file-timeline seconds and the pane can be slaved to it.
const CELLS = [
  cell({
    id: "c1",
    original: "episode-12.mp3",
    attachments: {},
    transcription: "Let the peace of Christ rule in your hearts.",
    translated: "Que la paz de Cristo reine en sus corazones.",
  }),
  cell({ id: "c2", original: "episode-12.mp3", attachments: {}, translated: "Y sean agradecidos." }),
]

function sounding(cellId: string, over: Partial<QueueForFile> = {}) {
  mockQueue = {
    ...mockQueue,
    active: true,
    playing: true,
    running: true,
    cellId,
    kind: "playing",
    ...over,
  }
}

function renderPane(props: Partial<React.ComponentProps<typeof MediaVideoPane>> = {}) {
  return render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} {...props} />)
}

describe("MediaVideoPane", () => {
  beforeEach(() => {
    localStorage.removeItem("aquilla:video-subtitle-mode")
    localStorage.removeItem("aquilla:video-caption-placement")
    mockQueue = {
      active: false,
      playing: false,
      running: false,
      cellId: null,
      kind: "idle",
      errorMessage: null,
      progress: { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false },
    }
    mockAudibility = { source: true, target: true }
  })

  // AQU-646 2026-08-11: when the picture is the transport, the queue is idle,
  it("loads imported video through an authenticated streaming URL", async () => {
    const onVideoDuration = vi.fn()
    render(<MediaVideoPane
      src="frontier-audio://imported.mp4"
      projectId="p1" fileId="f1" cells={[]}
      session={{ username: "dev", jwt: "identity" } as FrontierSession}
      onVideoDuration={onVideoDuration}
    />)
    await waitFor(() => {
      const src = screen.getByTestId("video-pane-media").getAttribute("src")
      expect(src).toContain("/audio/p1/f1/imported.mp4?t=picture-token")
    })
    const video = screen.getByTestId("video-pane-media")
    Object.defineProperty(video, "duration", { value: 12, configurable: true })
    fireEvent.loadedMetadata(video)
    expect(onVideoDuration).toHaveBeenCalledWith("frontier-audio://imported.mp4", 12)
  })

  // The film bundle's browser pass (Nov 27): a film whose metadata is in
  // before the pane is on screen (a cached or fast film: the element is made,
  // with its address, while the workspace is still rendering) fires
  // `loadedmetadata` when React is not yet listening, and the event never comes
  // again. The film's length was then never told: the strip read the lines'
  // 0:24 for the film's 1:00 and Play stopped with the lines.
  it("tells the film's length it already knows when it comes on screen, with no event to say it", () => {
    const proto = HTMLMediaElement.prototype
    const ready = Object.getOwnPropertyDescriptor(proto, "readyState")
    const dur = Object.getOwnPropertyDescriptor(proto, "duration")
    Object.defineProperty(proto, "readyState", { get: () => 1, configurable: true })
    Object.defineProperty(proto, "duration", { get: () => 60, configurable: true })
    try {
      const onVideoDuration = vi.fn()
      renderPane({ onVideoDuration })
      expect(onVideoDuration).toHaveBeenCalledWith("https://cdn/episode.webm", 60)
    } finally {
      if (ready) Object.defineProperty(proto, "readyState", ready)
      else delete (proto as { readyState?: number }).readyState
      if (dur) Object.defineProperty(proto, "duration", dur)
      else delete (proto as { duration?: number }).duration
    }
  })

  // so everything that used to ask it "what is sounding" and "is it playing"
  // got nothing. Both are now answered by the element itself.
  describe("the picture as the transport", () => {
    const subs = [
      cell({ id: "s1", medium: "text", original: "Line one", translated: "Ligne un", startTime: 0, endTime: 5 }),
      cell({ id: "s2", medium: "text", original: "Line two", translated: "Ligne deux", startTime: 10, endTime: 15 }),
    ]
    const renderStandalone = (props = {}) =>
      render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} {...props} />)

    /** happy-dom has no media pipeline, so currentTime has to be planted. */
    const tickTo = (video: HTMLVideoElement, sec: number) => {
      Object.defineProperty(video, "currentTime", { value: sec, configurable: true })
      fireEvent.timeUpdate(video)
    }

    it("burns the line the picture is actually on", () => {
      renderStandalone()
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      expect(screen.queryByTestId("video-pane-caption")).not.toBeInTheDocument()
      tickTo(video, 2)
      expect(screen.getByTestId("video-pane-caption-target")).toHaveTextContent("Ligne un")
    })

    it("changes the line as the picture crosses into the next one", () => {
      renderStandalone()
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      tickTo(video, 2)
      expect(screen.getByTestId("video-pane-caption-target")).toHaveTextContent("Ligne un")
      tickTo(video, 12)
      expect(screen.getByTestId("video-pane-caption-target")).toHaveTextContent("Ligne deux")
    })

    it("clears the caption in a silence — there is no line to burn", () => {
      renderStandalone()
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      tickTo(video, 2)
      expect(screen.getByTestId("video-pane-caption")).toBeInTheDocument()
      tickTo(video, 7) // between the two cues
      expect(screen.queryByTestId("video-pane-caption")).not.toBeInTheDocument()
    })

    it("plays on a Space press, and pauses on the next one", () => {
      const play = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
      const pause = vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
      try {
        const { rerender } = renderStandalone({ togglePlay: { nonce: 0 } })
        const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
        Object.defineProperty(video, "paused", { value: true, configurable: true })
        // Round 6: an element that cannot start yet is HELD rather than played
        // blind (see "play waits for the picture to be ready" below), and
        // happy-dom reports readyState 0 for everything. This test is about the
        // toggle, so give it a picture that is genuinely ready.
        Object.defineProperty(video, "readyState", { value: 4, configurable: true })
        rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} togglePlay={{ nonce: 1 }} />)
        expect(play).toHaveBeenCalled()

        Object.defineProperty(video, "paused", { value: false, configurable: true })
        rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} togglePlay={{ nonce: 2 }} />)
        expect(pause).toHaveBeenCalled()
      } finally {
        play.mockRestore()
        pause.mockRestore()
      }
    })

    // AQU-2501 (stage 2 review, finding 6): held for the play queue (a take due
    // over the film not ready), the film is stopped with the person's intent
    // kept. Space and the bar's Pause then only tell the queue — Space used to
    // start the film — and a Play is the queue's to decide; the hold's end plays it.
    it("held for the play queue, Space and Pause only tell the queue, Play is the queue's to decide, and the hold's end plays the film", async () => {
      const vc = (await import("@/lib/timeline/video-controller")) as unknown as {
        getVideoController: () => import("@/lib/timeline/video-controller").VideoController | null
        setHeldIntentListener?: (f: ((play: boolean) => void) | null) => void
      }
      const play = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
      const pause = vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
      const told: boolean[] = []
      vc.setHeldIntentListener?.((p) => told.push(p))
      try {
        const { rerender } = renderStandalone({ togglePlay: { nonce: 0 } })
        const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
        Object.defineProperty(video, "paused", { value: true, configurable: true })
        Object.defineProperty(video, "readyState", { value: 4, configurable: true })
        const c = vc.getVideoController()!
        c.play()
        expect(play).toHaveBeenCalledTimes(1)
        c.hold!(true)
        expect(pause).toHaveBeenCalled()
        expect(c.isPaused()).toBe(false) // what the person means: it plays
        play.mockClear()
        // Space while held is the bar's button, which shows Pause.
        rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} togglePlay={{ nonce: 1 }} />)
        expect(play).not.toHaveBeenCalled()
        expect(told).toEqual([false])
        expect(c.isPaused()).toBe(true)
        // Play while held: the queue is told, the film is not started.
        c.play()
        expect(told).toEqual([false, true])
        expect(play).not.toHaveBeenCalled()
        // The hold is over: it plays.
        c.hold!(false, true)
        expect(play).toHaveBeenCalledTimes(1)
      } finally {
        vc.setHeldIntentListener?.(null)
        play.mockRestore()
        pause.mockRestore()
      }
    })

    // 2026-09-30: when the picture is the transport it takes the floor — a
    // take sounding on a waveform stops — and the next thing to start stops
    // the picture. It used to go on under a take (the throttled browser pass).
    it("takes the floor when it starts, and a take that starts stops it", async () => {
      const { claimActiveAudio, clearActiveAudioIf, getActiveAudio } = await import("@/lib/audio/audio-coordinator")
      const pause = vi.spyOn(window.HTMLMediaElement.prototype, "pause").mockImplementation(() => {})
      try {
        let takePlaying = true
        const take = { isPlaying: () => takePlaying, play: async () => { takePlaying = true }, pause: vi.fn(() => { takePlaying = false }) }
        claimActiveAudio(take)
        renderStandalone()
        const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
        Object.defineProperty(video, "paused", { value: false, configurable: true })
        fireEvent.play(video)
        expect(take.pause).toHaveBeenCalledTimes(1)
        expect(getActiveAudio()).not.toBe(take)
        // Now a take starts: the picture is paused through its own controller.
        const next = { isPlaying: () => true, play: async () => {}, pause: vi.fn() }
        claimActiveAudio(next)
        expect(pause).toHaveBeenCalled()
        clearActiveAudioIf(next)
      } finally {
        pause.mockRestore()
      }
    })

    it("lets go of the floor when it pauses", async () => {
      const { getActiveAudio } = await import("@/lib/audio/audio-coordinator")
      renderStandalone()
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      Object.defineProperty(video, "paused", { value: false, configurable: true })
      fireEvent.play(video)
      expect(getActiveAudio()).not.toBeNull()
      Object.defineProperty(video, "paused", { value: true, configurable: true })
      fireEvent.pause(video)
      expect(getActiveAudio()).toBeNull()
    })

    it("never takes the floor from the queue it follows (slaved)", async () => {
      const { claimActiveAudio, clearActiveAudioIf } = await import("@/lib/audio/audio-coordinator")
      const queue = { isPlaying: () => true, play: async () => {}, pause: vi.fn() }
      claimActiveAudio(queue)
      // renderPane()'s CELLS are media cells with the shared clip → slaved.
      render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
      fireEvent.play(screen.getByTestId("video-pane-media"))
      expect(queue.pause).not.toHaveBeenCalled()
      clearActiveAudioIf(queue)
    })

    it("ignores Space when the QUEUE is the transport — two writers would fight", () => {
      const play = vi.spyOn(window.HTMLMediaElement.prototype, "play").mockResolvedValue(undefined)
      try {
        // renderPane()'s CELLS are media cells with the shared clip → slaved.
        const { rerender } = render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} togglePlay={{ nonce: 0 }} />)
        play.mockClear()
        rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} togglePlay={{ nonce: 1 }} />)
        expect(play).not.toHaveBeenCalled()
      } finally {
        play.mockRestore()
      }
    })
  })

  // AQU-646 2026-08-11: when the source chips come from a linked video, the
  // video IS the source audio — so the timeline's Source-track speaker button
  // has to reach it. Muting the original while listening back to a take is the
  // reason that button exists on that row.
  describe("the Source-track speaker button", () => {
    const subtitleCells = [cell({ id: "s1", medium: "text", original: "Line one" })]
    const renderStandalone = () =>
      render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subtitleCells} />)

    it("mutes the picture when the source track is muted", () => {
      mockAudibility = { source: false, target: true }
      renderStandalone()
      // The PROPERTY, not the attribute — happy-dom falls back to the attribute,
      // so an attribute check would pass even if React never set it.
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
    })

    it("leaves it audible when the source track is audible", () => {
      renderStandalone()
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
    })

    it("ignores the TARGET track — that one is the dub overlay's, not the video's", () => {
      mockAudibility = { source: true, target: false }
      renderStandalone()
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
    })

    it("keeps a slaved picture silent whatever the source track says", () => {
      // Slaved means the queue is making the sound and the picture never should.
      mockAudibility = { source: true, target: true }
      renderPane()
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
    })
  })

  // AQU-2253: following the recordings, the film is shown and runs on the
  // programme's clock — the playhead's time is the film's time — and it keeps
  // its own sound, which plays straight through with its picture.
  describe("following the recordings", () => {
    const subs = [
      cell({ id: "s1", medium: "text", original: "Line one", translated: "Ligne un", startTime: 0.5, endTime: 4, attachments: { a1: { url: "blob:x", type: "audio" } } }),
      cell({ id: "s2", medium: "text", original: "Line two", translated: "Ligne deux", startTime: 4.6, endTime: 8.8 }),
    ]
    const renderFollowing = (props: Partial<React.ComponentProps<typeof MediaVideoPane>> = {}) =>
      render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} followsRecordings {...props} />)

    it("follows the programme instead of driving, and keeps the film's own sound", () => {
      renderFollowing()
      expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
    })

    it("the Source audio mute silences it", () => {
      mockAudibility = { source: false, target: true }
      renderFollowing()
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
    })

    it("goes to the programme's second, the same moment as the playhead", () => {
      const view = renderFollowing()
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      Object.defineProperty(video, "duration", { value: 27, configurable: true })
      video.play = vi.fn(() => Promise.resolve())
      sounding("s1", { progress: { currentTime: 12.5, duration: 20, rate: 1, volume: 1, programmeClock: true } })
      view.rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} followsRecordings />)
      expect(video.currentTime).toBe(12.5)
    })

    // AQU-2253 (Sam, Nov 9): a linked film plays on its own clock, so Play
    // runs on past the last line to the film's end. The queue keeps its clock
    // running there (still "playing", still on the last line, which is how it
    // stays this file's), and the picture simply carries on.
    describe("over the film's tail, after the last line", () => {
      // A new element each time: the queue here is a mock the pane reads on render.
      const following = () => <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} followsRecordings />
      const at = (sec: number, filmTail: boolean) =>
        sounding("s2", { progress: { currentTime: sec, duration: 27, rate: 1, volume: 1, programmeClock: true, filmTail } })

      it("the picture is left running: not stopped, not sent anywhere, as the clock runs on", () => {
        vi.useFakeTimers()
        try {
          vi.setSystemTime(1_000_000)
          const view = render(following())
          const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
          Object.defineProperty(video, "duration", { value: 27, configurable: true })
          video.play = vi.fn(() => Promise.resolve())
          video.pause = vi.fn()
          // The last line plays to its end at 9 s…
          at(8.9, false)
          view.rerender(following())
          expect(video.currentTime).toBe(8.9)
          // …and the clock runs on over the film, a beat at a time.
          let seeks = 0
          let sec = 8.9
          Object.defineProperty(video, "currentTime", {
            configurable: true,
            get: () => sec,
            set: (v: number) => { seeks++; sec = v },
          })
          for (const tick of [9.0, 9.1, 9.2, 9.3]) {
            vi.setSystemTime(1_000_000 + Math.round((tick - 8.9) * 1000))
            sec = tick // the film, playing on by itself
            at(tick, true)
            view.rerender(following())
          }
          expect(seeks).toBe(0)
          expect(video.pause).not.toHaveBeenCalled()
          expect(video.muted).toBe(false)
        } finally {
          vi.useRealTimers()
        }
      })

      it("the last line's caption does not stay on the picture", () => {
        const view = render(following())
        at(8, false)
        view.rerender(following())
        expect(screen.getByTestId("video-pane-caption-target")).toHaveTextContent("Ligne deux")
        at(9.2, true)
        view.rerender(following())
        expect(screen.queryByTestId("video-pane-caption")).toBeNull()
      })
    })

    // AQU-2253 (review, Nov 9), finding 4: following the recordings the bottom
    // strip's volume and mute are the queue's, and they did nothing to the
    // film's own sound, which is part of what plays under the lines and all
    // there is over the tail. The film takes the queue's volume, and is muted
    // at zero (the strip's mute, and the part iPhone and iPad honour).
    describe("the bottom strip's volume and mute reach the film's own sound", () => {
      const following = (over: Partial<React.ComponentProps<typeof MediaVideoPane>> = {}) => (
        <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} followsRecordings {...over} />
      )
      const volumeAt = (volume: number, filmTail = false) =>
        sounding("s2", { progress: { currentTime: filmTail ? 12 : 6, duration: 27, rate: 1, volume, programmeClock: true, filmTail, filmClock: filmTail } })
      const media = () => screen.getByTestId("video-pane-media") as HTMLVideoElement

      it("under a line, the film's sound is at the strip's volume", () => {
        volumeAt(0.4)
        render(following())
        expect(media().volume).toBeCloseTo(0.4, 5)
        expect(media().muted).toBe(false)
      })

      it("over the film's tail too, and it follows the slider as it is dragged", () => {
        volumeAt(0.4, true)
        const view = render(following())
        expect(media().volume).toBeCloseTo(0.4, 5)
        volumeAt(0.15, true)
        view.rerender(following())
        expect(media().volume).toBeCloseTo(0.15, 5)
      })

      it("the strip's mute (volume zero) mutes the film, and unmuting brings it back", () => {
        volumeAt(0, true)
        const view = render(following())
        expect(media().muted).toBe(true)
        volumeAt(1, true)
        view.rerender(following())
        expect(media().muted).toBe(false)
        expect(media().volume).toBe(1)
      })

      it("before anything plays, the volume already set on the strip is the film's", () => {
        mockQueue = { ...mockQueue, progress: { ...mockQueue.progress, volume: 0.25 } }
        render(following())
        expect(media().volume).toBeCloseTo(0.25, 5)
      })

      it("the Source audio row's speaker still mutes it, whatever the volume", () => {
        mockAudibility = { source: false, target: true }
        volumeAt(0.8)
        render(following())
        expect(media().muted).toBe(true)
      })

      it("back following the source, the film has its own volume again", () => {
        volumeAt(0.4)
        const view = render(following())
        expect(media().volume).toBeCloseTo(0.4, 5)
        mockQueue = { ...mockQueue, active: false, playing: false, running: false, cellId: null, kind: "idle" }
        view.rerender(following({ followsRecordings: false }))
        expect(media().volume).toBe(1)
      })

      it("following the source, the queue's volume is not the film's", () => {
        mockQueue = { ...mockQueue, progress: { ...mockQueue.progress, volume: 0.4 } }
        render(following({ followsRecordings: false }))
        expect(media().volume).toBe(1)
        expect(media().muted).toBe(false)
      })
    })

    // Sam, Nov 27: the film's row has a volume slider like every track's. Its
    // level reaches the film's own element, on top of the bar's volume, in
    // both timings, and live while the slider is dragged.
    describe("the film row's volume reaches the film's own sound", () => {
      afterEach(() => act(() => applyFilmSoundDb(0)))
      const media = () => screen.getByTestId("video-pane-media") as HTMLVideoElement
      const half = Math.pow(10, -6 / 20)

      it("following the source: the film plays at its row's level", () => {
        render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} />)
        expect(media().volume).toBe(1)
        act(() => applyFilmSoundDb(-6))
        expect(media().volume).toBeCloseTo(half, 5)
      })

      it("the bar's volume and the row's level multiply, and the bar's stays the bar's", () => {
        render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} />)
        act(() => applyFilmSoundDb(-6))
        act(() => getVideoController()?.setVolume(0.5))
        expect(media().volume).toBeCloseTo(0.5 * half, 5)
        // The bar still reads its own 0.5, not the film's level folded in.
        fireEvent.volumeChange(media())
        act(() => applyFilmSoundDb(0))
        expect(media().volume).toBeCloseTo(0.5, 5)
      })

      it("following the recordings: the queue's volume times the row's level", () => {
        sounding("s2", { progress: { currentTime: 6, duration: 27, rate: 1, volume: 0.4, programmeClock: true } })
        render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} followsRecordings />)
        act(() => applyFilmSoundDb(-6))
        expect(media().volume).toBeCloseTo(0.4 * half, 5)
      })

      it("at −∞ the film is muted, which iPhone and iPad honour", () => {
        render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} />)
        act(() => applyFilmSoundDb(-Infinity))
        expect(media().muted).toBe(true)
        act(() => applyFilmSoundDb(0))
        expect(media().muted).toBe(false)
      })
    })

    // AQU-2253 (review, Nov 9), finding 2: over the film's tail, and for the
    // whole run when nothing is recorded, only the film plays, so the film is
    // the clock (the queue says so: `filmClock`). The pane reports the film's
    // own second, keeps the film wanted while the transport waits on it, and
    // recovers it the way it does following the source.
    describe("where only the film plays, the film is the clock", () => {
      const following = () => <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} followsRecordings />
      type Kind = "playing" | "loading" | "paused"
      const clockAt = (sec: number, kind: Kind = "playing", filmClock = true) =>
        sounding("s2", {
          kind,
          playing: kind === "playing",
          running: kind !== "paused",
          progress: { currentTime: sec, duration: 27, rate: 1, volume: 1, programmeClock: true, filmTail: filmClock, filmClock },
        })
      /** The pane over a film at `filmSec`, with the queue's clock at `clockSec`. */
      const mount = (filmSec: number, clockSec: number, kind: Kind = "playing", filmClock = true) => {
        const view = render(following())
        const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
        const film = { sec: filmSec, seeks: [] as number[] }
        Object.defineProperty(video, "duration", { value: 27, configurable: true })
        Object.defineProperty(video, "currentTime", {
          configurable: true,
          get: () => film.sec,
          set: (v: number) => { film.seeks.push(v); film.sec = v },
        })
        video.play = vi.fn(() => Promise.resolve())
        video.pause = vi.fn()
        clockAt(clockSec, kind, filmClock)
        view.rerender(following())
        return { view, video, film }
      }
      beforeEach(() => {
        tickProgrammeFilm.mockClear()
        pauseQueue.mockClear()
        resumeQueue.mockClear()
      })

      it("reports the film's own second to the queue as the film plays", () => {
        const { video, film } = mount(9.2, 9.0)
        film.sec = 9.45
        fireEvent.timeUpdate(video)
        expect(tickProgrammeFilm).toHaveBeenCalledWith(9.45)
      })

      it("reports nothing under a line the queue plays: there the film follows the queue", () => {
        const { video, film } = mount(4.0, 4.0, "playing", false)
        film.sec = 4.25
        fireEvent.timeUpdate(video)
        expect(tickProgrammeFilm).not.toHaveBeenCalled()
      })

      it("does not report a film that is somewhere else, or still on its way to a seek", () => {
        const { video, film } = mount(9.0, 9.0)
        // Where it was before a seek that has not landed yet.
        film.sec = 20
        fireEvent.timeUpdate(video)
        Object.defineProperty(video, "seeking", { value: true, configurable: true })
        film.sec = 9.2
        fireEvent.timeUpdate(video)
        expect(tickProgrammeFilm).not.toHaveBeenCalled()
      })

      it("put back a little (Previous line on a short line), it goes back, and does not report from where it was first", () => {
        const { video, film, view } = mount(10.2, 10.25)
        // The queue's clock has gone back half a second; the pane has not rendered it yet.
        clockAt(9.75)
        film.sec = 10.45
        fireEvent.timeUpdate(video)
        expect(tickProgrammeFilm).not.toHaveBeenCalled()
        view.rerender(following())
        expect(film.seeks).toEqual([9.75])
      })

      it("is not sent anywhere while it is near the clock, ahead or behind, from the first beat", () => {
        const { film, view } = mount(8.4, 9.0)
        clockAt(9.0, "loading")
        view.rerender(following())
        film.sec = 9.6
        clockAt(9.0, "playing")
        view.rerender(following())
        expect(film.seeks).toEqual([])
      })

      it("is sent to the playhead when the playhead is put somewhere else", () => {
        const { film, view, video } = mount(9.0, 9.0)
        clockAt(20, "playing")
        view.rerender(following())
        expect(film.seeks).toEqual([20])
        expect(video.pause).not.toHaveBeenCalled()
      })

      it("is kept playing, not paused, while the transport waits for it", () => {
        const { video } = mount(9.0, 9.0, "loading")
        expect(video.pause).not.toHaveBeenCalled()
        expect(video.play).toHaveBeenCalled()
      })

      it("under a line that is still loading the film is paused, as before", () => {
        const { video } = mount(4.0, 4.0, "loading", false)
        expect(video.pause).toHaveBeenCalled()
        expect(video.play).not.toHaveBeenCalled()
      })

      it("a film the browser will not start pauses the transport behind Click to start, and the click starts both", async () => {
        const view = render(following())
        const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
        Object.defineProperty(video, "duration", { value: 27, configurable: true })
        video.pause = vi.fn()
        video.play = vi.fn(() => Promise.reject(new Error("NotAllowedError")))
        clockAt(9.0)
        view.rerender(following())
        const overlay = await screen.findByTestId("video-pane-play-gesture")
        expect(pauseQueue).toHaveBeenCalled()

        // The queue paused, as asked. The click is the gesture: the film is
        // started inside it, and the transport with it.
        clockAt(9.0, "paused")
        view.rerender(following())
        video.play = vi.fn(() => Promise.resolve())
        fireEvent.click(overlay)
        expect(video.play).toHaveBeenCalled()
        expect(resumeQueue).toHaveBeenCalled()
      })

      it("under a line, a film the browser will not start does not stop the lines", async () => {
        const view = render(following())
        const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
        Object.defineProperty(video, "duration", { value: 27, configurable: true })
        video.pause = vi.fn()
        video.play = vi.fn(() => Promise.reject(new Error("NotAllowedError")))
        clockAt(4.0, "playing", false)
        view.rerender(following())
        await screen.findByTestId("video-pane-play-gesture")
        expect(pauseQueue).not.toHaveBeenCalled()
      })

      // AQU-2253 (review 2, Nov 9), finding 2: the transport waits for the
      // film where it is the clock, so a film whose length has not come in
      // must still be asked to play there, or the wait never ends.
      it("a film whose length has not come in yet is asked to play where it is the clock", () => {
        for (const kind of ["loading", "playing"] as const) {
          const view = render(following())
          const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
          Object.defineProperty(video, "duration", { value: Number.NaN, configurable: true })
          video.play = vi.fn(() => Promise.resolve())
          video.pause = vi.fn()
          clockAt(9.0, kind)
          view.rerender(following())
          expect(video.play, kind).toHaveBeenCalled()
          expect(video.pause, kind).not.toHaveBeenCalled()
          view.unmount()
        }
      })

      it("a YouTube film, its length not reported yet, is asked to play there too", () => {
        const youTube = () => <MediaVideoPane src="https://youtu.be/dQw4w9WgXcQ" fileId="f1" cells={subs} followsRecordings />
        const view = render(youTube())
        const media = screen.getByTestId("video-pane-media") as HTMLVideoElement
        expect(media.tagName.toLowerCase()).toBe("youtube-video")
        Object.defineProperty(media, "duration", { value: Number.NaN, configurable: true })
        media.play = vi.fn(() => Promise.resolve())
        media.pause = vi.fn()
        clockAt(9.0, "loading")
        view.rerender(youTube())
        expect(media.play).toHaveBeenCalled()
        expect(media.pause).not.toHaveBeenCalled()
      })

      it("under a line the queue plays, a film with no length yet is paused, as before", () => {
        const view = render(following())
        const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
        Object.defineProperty(video, "duration", { value: Number.NaN, configurable: true })
        video.play = vi.fn(() => Promise.resolve())
        video.pause = vi.fn()
        clockAt(4.0, "playing", false)
        view.rerender(following())
        expect(video.pause).toHaveBeenCalled()
        expect(video.play).not.toHaveBeenCalled()
      })

      it("while the queue listens for a film it gave up waiting on, the film's second is reported as it follows the playhead", () => {
        const { video, film, view } = mount(4.0, 4.0, "playing", false)
        sounding("s2", { progress: { currentTime: 4.0, duration: 27, rate: 1, volume: 1, programmeClock: true, filmClock: false, filmQuiet: true } })
        view.rerender(following())
        film.sec = 4.25
        fireEvent.timeUpdate(video)
        expect(tickProgrammeFilm).toHaveBeenCalledWith(4.25)
      })

      it("tells the queue the film is over when the clock is at the film's own last frame", () => {
        // The stored length said more than the 27 s the film really has.
        // The picture is put on its last frame, and says so.
        mount(26.5, 26.9)
        expect(tickProgrammeFilm).toHaveBeenCalledWith(26.75, true)
      })

      describe("a film that has stopped without saying so", () => {
        beforeEach(() => vi.useFakeTimers())
        afterEach(() => vi.useRealTimers())
        const tick = (n = 1) => act(() => { vi.advanceTimersByTime(1000 * n) })
        /** A film that claims to be running and whose clock does not move,
         *  over film it has loaded. */
        const wedge = (video: HTMLVideoElement) => {
          Object.defineProperty(video, "duration", { value: 27, configurable: true })
          Object.defineProperty(video, "buffered", { value: { length: 1, start: () => 0, end: () => 27 }, configurable: true })
          Object.defineProperty(video, "readyState", { value: 4, configurable: true })
          Object.defineProperty(video, "seeking", { value: false, configurable: true })
          Object.defineProperty(video, "paused", { value: false, configurable: true })
          Object.defineProperty(video, "ended", { value: false, configurable: true })
          Object.defineProperty(video, "currentTime", { value: 9, writable: true, configurable: true })
          video.play = vi.fn(() => Promise.resolve())
          video.pause = vi.fn()
          video.load = vi.fn()
          return video
        }

        it("is put through the recovery it gets following the source, and the transport pauses when that runs out", () => {
          const view = render(following())
          const video = wedge(screen.getByTestId("video-pane-media") as HTMLVideoElement)
          clockAt(9.0, "loading")
          view.rerender(following())
          ;(video.play as ReturnType<typeof vi.fn>).mockClear()
          tick(3) // a baseline, two frozen samples: the nudge
          expect(video.play).toHaveBeenCalled()
          tick(2) // reopen the source
          expect(video.load).toHaveBeenCalled()
          tick(3) // rebuild the element
          const rebuilt = wedge(screen.getByTestId("video-pane-media") as HTMLVideoElement)
          expect(rebuilt).not.toBe(video)
          expect(pauseQueue).not.toHaveBeenCalled()
          tick(3) // still stuck: out of ideas
          expect(screen.getByTestId("video-pane-play-gesture")).toBeInTheDocument()
          expect(pauseQueue).toHaveBeenCalled()
          // The bar's spinner is the queue's here, not the picture's own.
          expect(getVideoBuffering()).toBe(false)
        })

        it("is left alone under a line the queue plays, as before", () => {
          const view = render(following())
          const video = wedge(screen.getByTestId("video-pane-media") as HTMLVideoElement)
          clockAt(4.0, "playing", false)
          view.rerender(following())
          tick(10)
          expect(video.load).not.toHaveBeenCalled()
        })

        // AQU-2253 (review, Nov 13): a film that loads nothing, where it is the
        // clock: after a minute the transport pauses and the panel says why.
        it("that loads nothing for a minute pauses the transport and says the film isn't arriving", () => {
          const view = render(following())
          const video = wedge(screen.getByTestId("video-pane-media") as HTMLVideoElement)
          Object.defineProperty(video, "buffered", { value: { length: 0, start: () => 0, end: () => 0 }, configurable: true })
          clockAt(9.0, "loading")
          view.rerender(following())
          tick(30)
          expect(pauseQueue).not.toHaveBeenCalled()
          tick(32)
          expect(pauseQueue).toHaveBeenCalled()
          expect(screen.getByTestId("video-pane-not-arriving")).toHaveTextContent("The film isn't arriving. Check the connection, then press Play.")
          expect(screen.queryByTestId("video-pane-play-gesture")).toBeNull()
          expect(video.load).not.toHaveBeenCalled()
        })
      })
    })

    // AQU-2253 (review, Nov 9): the sound pick counts following the recordings
    // too. A streamed film beside an uploaded recording starts on the
    // recording (today's default), so the film is the quiet one in both
    // timings; a YouTube film starts on its own sound until the person picks
    // the recording.
    describe("beside an uploaded recording", () => {
      const YT = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"
      afterEach(() => {
        localStorage.removeItem(playbackSourceKey("f1"))
        __resetPlaybackSourceForTests()
      })

      it("a streamed film stays quiet: the recording is the sound, as it is following the source", () => {
        renderFollowing({ cells: CELLS })
        expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
        expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
      })

      it("a YouTube film keeps its own sound until the recording is picked, then goes quiet", async () => {
        renderFollowing({ cells: CELLS, src: YT })
        expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
        fireEvent.click(screen.getByTestId("video-sound-source-picker"))
        fireEvent.click(await screen.findByTestId("video-sound-source-recording"))
        expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
        expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
      })
    })

    // AQU-2227 (review, Nov 9): a file that plays its heard lines (its takes
    // live on them) does not play its own recording lines, so the film's own
    // sound is the original there, linked or imported.
    describe("on a file that plays its heard lines", () => {
      it("a streamed film beside an uploaded recording keeps its own sound", () => {
        renderFollowing({ cells: CELLS, playsHeardLines: true })
        expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
        expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
      })

      it("an imported film voices the original too, and the Source audio mute still silences it", () => {
        const view = renderFollowing({ cells: CELLS, importedFilm: true, playsHeardLines: true })
        expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
        view.unmount()
        mockAudibility = { source: false, target: true }
        renderFollowing({ cells: CELLS, importedFilm: true, playsHeardLines: true })
        expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
      })
    })

    // AQU-2253 (review, Nov 9): a film that cannot play voices nothing, so the
    // workspace is told and gives the lines' original its sound back.
    it("tells the workspace when the film could not be loaded, and again when it is retried or leaves", () => {
      const onFilmFailed = vi.fn()
      const view = renderFollowing({ onFilmFailed })
      expect(onFilmFailed).toHaveBeenLastCalledWith(false)
      fireEvent.error(screen.getByTestId("video-pane-media"))
      expect(onFilmFailed).toHaveBeenLastCalledWith(true)
      view.unmount()
      expect(onFilmFailed).toHaveBeenLastCalledWith(false)
    })

    it("a take played on its own clock leaves the film where it is", () => {
      const view = renderFollowing()
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      Object.defineProperty(video, "duration", { value: 27, configurable: true })
      video.currentTime = 3
      sounding("s1", { progress: { currentTime: 1.2, duration: 3.1, rate: 1, volume: 1, programmeClock: false } })
      view.rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} followsRecordings />)
      expect(video.currentTime).toBe(3)
    })
  })

  // AQU-2253 (Sam, Oct 30): an IMPORTED film (a video uploaded through the
  // importer) is picture only — its sound is the Source audio row's — and
  // following the recordings it is cut into its lines' pieces.
  describe("an imported film", () => {
    const UPLOAD = "frontier-audio://f1/audio-f1-1-film.webm"
    const lines = [
      cell({ id: "a", original: "Line a", attachments: {}, startTime: 0.5, endTime: 4 }),
      cell({ id: "b", original: "Line b", attachments: {}, startTime: 4.6, endTime: 8.8 }),
    ]
    // Line a fits its 3.5 s exactly; line b's recording is 6 s against 4.2 s
    // of film, so its piece holds from 7.7 s to 9.5 s on the timeline.
    const pieces = [
      { cellId: "a", atSec: 0, lenSec: 3.5, filmStartSec: 0.5, filmEndSec: 4.0 },
      { cellId: "b", atSec: 3.5, lenSec: 6, filmStartSec: 4.6, filmEndSec: 8.8 },
    ]
    const pane = (props: Partial<React.ComponentProps<typeof MediaVideoPane>> = {}) => (
      <MediaVideoPane src={UPLOAD} fileId="f1" cells={lines} importedFilm {...props} />
    )
    const programmeAt = (sec: number, cellId: string, over: Partial<QueueForFile> = {}) =>
      sounding(cellId, { progress: { currentTime: sec, duration: 9.5, rate: 1, volume: 1, programmeClock: true }, ...over })
    const media = () => {
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      Object.defineProperty(video, "duration", { value: 27, configurable: true })
      video.play = vi.fn(() => Promise.resolve())
      video.pause = vi.fn() as unknown as HTMLVideoElement["pause"]
      return video
    }

    it("is muted following the source, whatever the Source audio mute says", () => {
      mockAudibility = { source: true, target: true }
      render(pane())
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
    })

    it("is muted following the recordings too, where a linked film keeps its own sound", () => {
      mockAudibility = { source: true, target: true }
      const view = render(pane({ followsRecordings: true, filmPieces: pieces }))
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
      // The same pane on a linked film plays its own sound (unchanged).
      // AQU-2253 (review, Nov 9): on lines with no uploaded recording; beside
      // one, the sound pick decides (see "beside an uploaded recording").
      view.unmount()
      const textLines = lines.map((l) => ({ ...l, medium: "text", attachments: undefined }) as unknown as CellData)
      render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={textLines} followsRecordings />)
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
    })

    it("following the recordings, shows the piece under the playhead: that line's own stretch", () => {
      const view = render(pane({ followsRecordings: true, filmPieces: pieces }))
      const video = media()
      programmeAt(1, "a")
      view.rerender(pane({ followsRecordings: true, filmPieces: pieces }))
      expect(video.currentTime).toBe(1.5)
      // 5 s on the timeline is 1.5 s into line b's piece: 6.1 s of the film,
      // not 5 s (the film's own clock, which a linked film would show). A
      // second later, past the seek cooldown.
      const now = Date.now()
      const clock = vi.spyOn(Date, "now").mockReturnValue(now + 1000)
      try {
        programmeAt(5, "b")
        view.rerender(pane({ followsRecordings: true, filmPieces: pieces }))
        expect(video.currentTime).toBeCloseTo(6.1, 6)
        expect(video.play).toHaveBeenCalled()
      } finally {
        clock.mockRestore()
      }
    })

    it("a recording longer than its line's original: the last frame of the line's stretch, held still", () => {
      const view = render(pane({ followsRecordings: true, filmPieces: pieces }))
      const video = media()
      programmeAt(8.5, "b")
      view.rerender(pane({ followsRecordings: true, filmPieces: pieces }))
      expect(video.currentTime).toBeCloseTo(8.76, 6)
      expect(video.pause).toHaveBeenCalled()
      ;(video.play as ReturnType<typeof vi.fn>).mockClear()
      programmeAt(9.2, "b")
      view.rerender(pane({ followsRecordings: true, filmPieces: pieces }))
      expect(video.currentTime).toBeCloseTo(8.76, 6)
      expect(video.play).not.toHaveBeenCalled()
    })

    it("an explicit seek lands in the piece under the timeline's second", () => {
      const seeks = createVideoSeekStore()
      render(pane({ followsRecordings: true, filmPieces: pieces, seek: seeks }))
      const video = media()
      act(() => seeks.request(4))
      expect(video.currentTime).toBeCloseTo(5.1, 6)
    })

    it("opened following the recordings with nothing playing: the first line's piece, not the film's 0:00", () => {
      render(pane({ followsRecordings: true, filmPieces: pieces }))
      expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).currentTime).toBe(0.5)
    })

    it("switching timing while nothing plays puts the picture where the playhead's second is in the new timing", () => {
      // Paused following the recordings at 5 s: line b's piece, 6.1 s of film.
      const view = render(pane({ followsRecordings: true, filmPieces: pieces }))
      const video = media()
      programmeAt(5, "b", { playing: false, running: false, kind: "paused" })
      view.rerender(pane({ followsRecordings: true, filmPieces: pieces }))
      expect(video.currentTime).toBeCloseTo(6.1, 6)
      // The switch stops the queue; the playhead stays on 5, which following
      // the source is 5 s of the film.
      mockQueue = { ...mockQueue, active: false, playing: false, running: false, cellId: null, kind: "idle" }
      view.rerender(pane())
      expect(video.currentTime).toBe(5)
      // …and back: 5 s on the recordings' timeline is line b's piece again.
      view.rerender(pane({ followsRecordings: true, filmPieces: pieces }))
      expect(video.currentTime).toBeCloseTo(6.1, 6)
    })

    it("following the source, the film's own clock: the recording's second is the film's", () => {
      const view = render(pane())
      const video = media()
      sounding("b", { progress: { currentTime: 5, duration: 27, rate: 1, volume: 1, programmeClock: false } })
      view.rerender(pane())
      expect(video.currentTime).toBe(5)
    })

    it("a linked film following the recordings keeps the film's own clock, pieces or none", () => {
      const view = render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={lines} followsRecordings />)
      const video = media()
      programmeAt(5, "b")
      view.rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={lines} followsRecordings />)
      expect(video.currentTime).toBe(5)
    })
  })

  it("is a muted picture surface with no competing controls", () => {
    renderPane()
    const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
    // Assert the PROPERTY, not the attribute: happy-dom falls back to reading
    // the attribute, so an attribute-only check would pass even if React had
    // stopped setting it.
    expect(video.muted).toBe(true)
    expect(video.controls).toBe(false)
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
  })

  it("burns the sounding line over the picture, and follows playback", () => {
    const { rerender } = renderPane()
    expect(screen.queryByTestId("video-pane-caption")).toBeNull()

    sounding("c1")
    rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
    expect(screen.getByTestId("video-pane-caption-target")).toHaveTextContent(
      "Que la paz de Cristo reine en sus corazones.",
    )

    sounding("c2")
    rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
    expect(screen.getByTestId("video-pane-caption-target")).toHaveTextContent("Y sean agradecidos.")
  })

  it("shows the transcript in Source mode — never the import filename", () => {
    sounding("c1")
    renderPane()
    fireEvent.click(screen.getByRole("tab", { name: "Source" }))
    const caption = screen.getByTestId("video-pane-caption-source")
    expect(caption).toHaveTextContent("Let the peace of Christ rule in your hearts.")
    expect(caption).not.toHaveTextContent("episode-12.mp3")
    expect(screen.queryByTestId("video-pane-caption-target")).toBeNull()
  })

  it("leaves the picture clean when a media line has no transcript yet", () => {
    // c2's stored source value is the filename. Blank beats "episode-12.mp3".
    sounding("c2")
    renderPane()
    fireEvent.click(screen.getByRole("tab", { name: "Source" }))
    expect(screen.queryByTestId("video-pane-caption")).toBeNull()
  })

  it("Both shows two lines, each with its own direction; Off shows none", () => {
    sounding("c1")
    renderPane({ targetDirectionMode: "rtl", sourceDirectionMode: "ltr" })
    fireEvent.click(screen.getByRole("tab", { name: "Both" }))
    expect(screen.getByTestId("video-pane-caption-target")).toHaveAttribute("dir", "rtl")
    expect(screen.getByTestId("video-pane-caption-source")).toHaveAttribute("dir", "ltr")

    fireEvent.click(screen.getByRole("tab", { name: "Off" }))
    expect(screen.queryByTestId("video-pane-caption")).toBeNull()
  })

  it("remembers the caption choice, and ignores a stored value it doesn't know", () => {
    renderPane()
    fireEvent.click(screen.getByRole("tab", { name: "Off" }))
    expect(localStorage.getItem("aquilla:video-subtitle-mode")).toBe("off")
    expect(readSubtitleMode()).toBe("off")

    localStorage.setItem("aquilla:video-subtitle-mode", "sideways")
    expect(readSubtitleMode()).toBe("both")
  })

  // 2026-08-11 (Sam): was "target", which burns nothing at all on a file with
  // no translation yet — the common case for footage being timed — and reads as
  // a broken caption rather than an empty one.
  it("defaults to showing BOTH lines when nothing is stored", () => {
    localStorage.removeItem("aquilla:video-subtitle-mode")
    expect(readSubtitleMode()).toBe("both")
    sounding("c1")
    renderPane()
    expect(screen.getByTestId("video-pane-caption-target")).toHaveTextContent(
      "Que la paz de Cristo reine en sus corazones.",
    )
    expect(screen.getByTestId("video-pane-caption-source")).toHaveTextContent(
      "Let the peace of Christ rule in your hearts.",
    )
  })

  it("still burns the source line when there is no translation yet", () => {
    // The reason the default moved off "target": footage being timed usually
    // has no target text at all, and a target-only caption burns nothing.
    localStorage.removeItem("aquilla:video-subtitle-mode")
    const untranslated = [
      cell({ id: "u1", medium: "media", attachments: {}, transcription: "In the beginning was the Word.", translated: "" }),
    ]
    sounding("u1")
    render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={untranslated} />)
    expect(screen.getByTestId("video-pane-caption-source")).toHaveTextContent("In the beginning was the Word.")
    expect(screen.queryByTestId("video-pane-caption-target")).toBeNull()
  })

  it("hands the video back its controls when the queue cannot own the clock", () => {
    // A subtitle file timed against its footage: its cells are text, so the
    // queue can never produce file-timeline seconds. The video IS the player
    // and reports its own time upward.
    //
    // This is deliberately asserted on a file that DOES carry a dub, because
    // "has playable audio" was the first thing tried here and is wrong: it says
    // yes for this file, the pane slaves itself, every tick then fails the
    // file-time test and pauses — leaving a frozen frame nothing can restart.
    const subtitleCells = [
      cell({ id: "s1", medium: "text", original: "Line one", translated: "Ligne un", attachments: { a1: { url: "blob:x", type: "audio" } } }),
    ]
    const onVideoTime = vi.fn()
    render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subtitleCells} onVideoTime={onVideoTime} />)
    const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
    // What "the video is the player" means here is that it keeps its SOUND and
    // its own clock — not that it keeps the browser's controls. Those are off
    // in both arrangements as of 2026-08-14; the app's playback bar drives this
    // element through the video controller, and a native bar whose size no API
    // reports cannot be laid out around (it was landing on the captions).
    expect(video.controls).toBe(false)
    expect(video.muted).toBe(false)
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "standalone")
    // And no mute of its own: the picture honours the audibility flag but offers
    // no control for it. That lives on the Source-audio row in the timeline
    // gutter and on the playback bar — one piece of state, two places, both of
    // them where the rest of the file's sound is managed.
    expect(screen.queryByTestId("video-pane-mute")).not.toBeInTheDocument()

    fireEvent.timeUpdate(video)
    expect(onVideoTime).toHaveBeenCalled()
  })

  it("has no header row: the panel's strip names it, the top bar names the film", () => {
    // Media redesign, layout: the Film panel's 24 px strip carries its name
    // and controls, and the film's name is on the top bar's Film button.
    renderPane()
    expect(screen.queryByTestId("video-pane-header")).toBeNull()
    expect(screen.getByTestId("tl-video-pane")).not.toHaveTextContent("episode.webm")
  })

  it("keeps the caption controls on the picture, revealed while playback starts", () => {
    const { rerender } = renderPane()
    const controls = screen.getByTestId("video-pane-controls")
    // At rest they are faded out AND pointer-inert, so a click near a corner
    // hits the video rather than an invisible control.
    expect(controls.className).toContain("opacity-0")
    expect(controls.className).toContain("pointer-events-none")

    sounding("c1")
    rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
    expect(screen.getByTestId("video-pane-controls").className).toContain("opacity-100")
  })

  it("lays the two caption controls out so they cannot cross", () => {
    // Positioned independently (one pinned left, one right) they overlapped by
    // 34px at the default pane width, and the later-painted one swallowed
    // clicks meant for the other — a press on "Target" toggled "In bar". One
    // row that wraps cannot do that at any width.
    renderPane()
    const controls = screen.getByTestId("video-pane-controls")
    expect(controls.className).toContain("flex-wrap")
    expect(controls.contains(screen.getByTestId("video-pane-placement-overlay"))).toBe(true)
    expect(controls.contains(screen.getByTestId("video-pane-mode-overlay"))).toBe(true)
  })

  it("puts the caption on the picture, not in the bars, by default", () => {
    // The exported video has no black bars, so the picture is where the line
    // really lives (Sam, 2026-08-08). Anchoring to the picture layer is also
    // what stops it drifting into a bar as the pane is resized.
    sounding("c1")
    renderPane()
    const caption = screen.getByTestId("video-pane-caption")
    const picture = screen.getByTestId("video-pane-picture")
    expect(picture.contains(caption)).toBe(true)
  })

  it("moves the caption off the picture when asked, and remembers", () => {
    sounding("c1")
    renderPane()
    fireEvent.click(screen.getByRole("tab", { name: "In bar" }))
    const caption = screen.getByTestId("video-pane-caption")
    expect(screen.getByTestId("video-pane-picture").contains(caption)).toBe(false)
    expect(screen.getByTestId("video-pane-field").contains(caption)).toBe(true)
    expect(localStorage.getItem("aquilla:video-caption-placement")).toBe("bar")
    expect(readCaptionPlacement()).toBe("bar")

    localStorage.setItem("aquilla:video-caption-placement", "sideways")
    expect(readCaptionPlacement()).toBe("picture")
  })

  it("hides the position control when captions are off — it would steer nothing", () => {
    renderPane()
    expect(screen.getByTestId("video-pane-placement-overlay")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("tab", { name: "Off" }))
    expect(screen.queryByTestId("video-pane-placement-overlay")).toBeNull()
    // ...and the control that turns them back on stays.
    expect(screen.getByTestId("video-pane-mode-overlay")).toBeInTheDocument()
  })

  it("says so when the source will not load, and offers a way to fix it", () => {
    const onChangeVideo = vi.fn()
    renderPane({ onChangeVideo })
    fireEvent.error(screen.getByTestId("video-pane-media"))

    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "error")
    expect(screen.getByText("This film could not be loaded")).toBeInTheDocument()
    // A reason in a sentence, not the raw address (import map X-D-youtube-film-card).
    expect(screen.getByTestId("video-pane-error-reason")).toHaveTextContent(
      "The film at cdn didn't play. Check that the link still works.")
    expect(screen.queryByText("https://cdn/episode.webm")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Change film" }))
    expect(onChangeVideo).toHaveBeenCalledTimes(1)
  })

  // Import map D#14: the card printed the address the film was fetched from,
  // signed token and all. An imported film's card gives a reason, never it.
  it("never shows an imported film's signed address when it will not load", async () => {
    const pane = (
      <MediaVideoPane
        src="frontier-audio://imported.mp4"
        projectId="p1" fileId="f1" cells={[]}
        session={{ username: "dev", jwt: "identity" } as FrontierSession}
      />
    )
    const view = render(pane)
    await waitFor(() => expect(screen.getByTestId("video-pane-media").getAttribute("src")).toContain("picture-token"))
    // waitFor can see the signed address before the pane's new-film reset
    // (which clears `failed`) has run. An error fired then is wiped when that
    // reset lands, and the card never shows: a CI-only flake. A render runs
    // the pending reset first, so the error below is the last word.
    view.rerender(pane)
    fireEvent.error(screen.getByTestId("video-pane-media"))
    expect(screen.getByTestId("video-pane-error-reason")).toBeInTheDocument()
    expect(screen.getByTestId("tl-video-pane").textContent).not.toMatch(/picture-token|frontier-audio|\/audio\//)
  })

  it("offers only Retry when no way to change the film is given", () => {
    renderPane()
    fireEvent.error(screen.getByTestId("video-pane-media"))
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Change film" })).toBeNull()
  })

  // ── Round 6: waiting for the picture before starting it ──────────────────
  //
  // Sam's report: pause mid-film, drag the playhead back, press play
  // immediately — the picture starts with sound while the playhead and the bar
  // sit still, then everything lurches. Part of that was the queue being cued
  // behind our backs (fixed in ProjectWorkspace, which is not unit-testable),
  // and part was here: the play command went straight to `element.play()` with
  // a seek still in flight, and nothing in the app knew or could say so.
  describe("play waits for the picture to be ready", () => {
    /** A subtitle file with footage linked — the standalone arrangement. */
    const subs = [
      cell({ id: "s1", medium: "text", original: "Line one", translated: "Ligne un", startTime: 0, endTime: 5 }),
      cell({ id: "s2", medium: "text", original: "Line two", translated: "Ligne deux", startTime: 10, endTime: 15 }),
    ]

    /** happy-dom has no media pipeline: readiness and play() have to be planted. */
    const plant = (video: HTMLVideoElement, o: { readyState?: number; seeking?: boolean } = {}) => {
      Object.defineProperty(video, "readyState", { value: o.readyState ?? 0, configurable: true })
      Object.defineProperty(video, "seeking", { value: o.seeking ?? false, configurable: true })
      const play = vi.fn(() => Promise.resolve())
      video.play = play as unknown as HTMLVideoElement["play"]
      video.pause = vi.fn() as unknown as HTMLVideoElement["pause"]
      return play
    }

    /** Mount standalone, then arm the element, then press. */
    const pressPlay = (o: { readyState?: number; seeking?: boolean } = {}) => {
      const view = render(
        <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} onVideoTime={vi.fn()} />,
      )
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      const play = plant(video, o)
      const press = (nonce: number) =>
        view.rerender(
          <MediaVideoPane
            src="https://cdn/episode.webm"
            fileId="f1"
            cells={subs}
            onVideoTime={vi.fn()}
            togglePlay={{ nonce }}
          />,
        )
      press(1)
      return { video, play, press, view }
    }

    beforeEach(() => {
      resetVideoClockForTests()
    })

    it("starts at once when the picture is already able to", () => {
      // The overwhelmingly common case has to behave exactly as it always did:
      // no wait, no spinner, no deferral.
      const { play } = pressPlay({ readyState: 4 })
      expect(play).toHaveBeenCalledTimes(1)
      expect(getVideoBuffering()).toBe(false)
    })

    it("holds the start while a seek is still landing, and says it is waiting", () => {
      // `readyState` alone is not enough: an element that has the old position
      // buffered reports 4 while seeking somewhere it does not.
      const { play } = pressPlay({ readyState: 4, seeking: true })
      expect(play).not.toHaveBeenCalled()
      expect(getVideoBuffering()).toBe(true)
    })

    it("starts when the seek lands", () => {
      const { video, play } = pressPlay({ readyState: 0 })
      expect(play).not.toHaveBeenCalled()
      fireEvent.seeked(video)
      expect(play).toHaveBeenCalledTimes(1)
      expect(getVideoBuffering()).toBe(false)
    })

    it("starts when a freshly opened element reports it can play", () => {
      // Both events are needed and they are not interchangeable: `seeked` is
      // what a streamed, unbuffered range fires; `canplay` is what a fresh open
      // reports. Waiting on either alone hangs half the time.
      const { video, play } = pressPlay({ readyState: 0 })
      fireEvent.canPlay(video)
      expect(play).toHaveBeenCalledTimes(1)
    })

    it("only starts once, however many events arrive", () => {
      const { video, play } = pressPlay({ readyState: 0 })
      fireEvent.seeked(video)
      fireEvent.canPlay(video)
      fireEvent.seeked(video)
      expect(play).toHaveBeenCalledTimes(1)
    })

    it("a second press during the wait CANCELS it", () => {
      // The element stays `paused` all through the wait, so a toggle that only
      // looked at `paused` would re-arm the gate and the spinner would be the
      // only way out of a start you had changed your mind about.
      const { video, play, press } = pressPlay({ readyState: 0 })
      expect(getVideoBuffering()).toBe(true)
      press(2)
      expect(getVideoBuffering()).toBe(false)
      fireEvent.seeked(video)
      expect(play).not.toHaveBeenCalled()
    })

    it("gives up if the picture turns out to be unplayable", () => {
      const { video, play } = pressPlay({ readyState: 0 })
      fireEvent.error(video)
      expect(play).not.toHaveBeenCalled()
      expect(getVideoBuffering()).toBe(false)
    })

    it("starts anyway rather than waiting forever", () => {
      // Patience, not a promise: a stream that never reports ready must not
      // leave a dead button and a spinner.
      vi.useFakeTimers()
      try {
        const { play } = pressPlay({ readyState: 0 })
        expect(play).not.toHaveBeenCalled()
        vi.advanceTimersByTime(HOLD_PATIENCE_MS) // AQU-2501 (stage 2): the hold's one patience
        expect(play).toHaveBeenCalledTimes(1)
        expect(getVideoBuffering()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it("does not start a picture the recorder has since silenced", () => {
      // The transport can change its mind while we wait, and the take must not
      // pick up the film starting behind it.
      const view = render(
        <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} onVideoTime={vi.fn()} />,
      )
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      const play = plant(video, { readyState: 0 })
      view.rerender(
        <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} onVideoTime={vi.fn()} togglePlay={{ nonce: 1 }} />,
      )
      expect(getVideoBuffering()).toBe(true)
      view.rerender(
        <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} onVideoTime={vi.fn()} togglePlay={{ nonce: 1 }} suspended />,
      )
      fireEvent.seeked(video)
      expect(play).not.toHaveBeenCalled()
      expect(getVideoBuffering()).toBe(false)
    })
  })

  // ── AQU-1117: "Play from this cue" — a seek that also rolls ──────────────
  //
  // The press promised "play from here" and delivered a frame. The start now
  // rides down WITH the seek rather than being issued from the press site,
  // which is what makes it start at the cue: the element is at (or seeking to)
  // the cue's second by the time anything calls play, so the first frame heard
  // is the right one.
  describe("a seek that also asks for playback", () => {
    const subs = [
      cell({ id: "s1", medium: "text", original: "Line one", translated: "Ligne un", startTime: 0, endTime: 5 }),
      cell({ id: "s2", medium: "text", original: "Line two", translated: "Ligne deux", startTime: 10, endTime: 15 }),
    ]

    const plant = (video: HTMLVideoElement, o: { readyState?: number; seeking?: boolean } = {}) => {
      Object.defineProperty(video, "readyState", { value: o.readyState ?? 4, configurable: true })
      Object.defineProperty(video, "seeking", { value: o.seeking ?? false, configurable: true })
      const play = vi.fn(() => Promise.resolve())
      video.play = play as unknown as HTMLVideoElement["play"]
      video.pause = vi.fn() as unknown as HTMLVideoElement["pause"]
      return play
    }

    /** Mount, arm the element, then deliver one seek. */
    const seek = (
      stamp: { sec: number; play?: boolean },
      props: Partial<React.ComponentProps<typeof MediaVideoPane>> = {},
      planted: { readyState?: number; seeking?: boolean } = {},
    ) => {
      const seeks = createVideoSeekStore()
      const base = { src: "https://cdn/episode.webm", fileId: "f1", cells: subs, onVideoTime: vi.fn(), ...props }
      render(<MediaVideoPane {...base} seek={seeks} />)
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      const play = plant(video, planted)
      act(() => seeks.request(stamp.sec, stamp.play))
      return { video, play }
    }

    beforeEach(() => {
      resetVideoClockForTests()
    })

    it("starts the film, at the cue's second", () => {
      const { video, play } = seek({ sec: 10, play: true })
      expect(video.currentTime).toBe(10)
      expect(play).toHaveBeenCalledTimes(1)
    })

    it("a plain cue moves the frame and leaves the film stopped", () => {
      // The row click / chip click contract, unchanged — this is the assertion
      // that stops the fix leaking onto every other way of pointing at a line.
      const { video, play } = seek({ sec: 10 })
      expect(video.currentTime).toBe(10)
      expect(play).not.toHaveBeenCalled()
    })

    it("holds the start until the seek lands, then plays once", () => {
      // A cold or streaming element is still seeking when the command arrives.
      // Starting it then would sound the position it is leaving.
      const { video, play } = seek({ sec: 10, play: true }, {}, { readyState: 0 })
      expect(play).not.toHaveBeenCalled()
      expect(getVideoBuffering()).toBe(true)
      fireEvent.seeked(video)
      fireEvent.canPlay(video)
      expect(play).toHaveBeenCalledTimes(1)
    })

    it("stands down while the recorder holds the floor", () => {
      // `suspended` has a 250ms watchdog that would pause it back — 250ms of
      // the soundtrack in the take. Never starting it is the honest answer.
      const { play } = seek({ sec: 10, play: true }, { suspended: true })
      expect(play).not.toHaveBeenCalled()
    })

    it("stands down when the QUEUE owns the picture — two writers would fight", () => {
      // Slaved, the queue re-issues play and corrective seeks every tick. A
      // second driver is the failure the transport module exists to prevent.
      // `CELLS` carry attachments, which is what makes the pane slaved — the
      // seek still lands (it is deliberately ungated) but the start does not.
      const { video, play } = seek({ sec: 10, play: true }, { cells: CELLS })
      expect(video.currentTime).toBe(10)
      expect(play).not.toHaveBeenCalled()
    })
  })

  // ── Round 6: publishing where the picture is ─────────────────────────────
  describe("the position it publishes", () => {
    const subs = [
      cell({ id: "s1", medium: "text", original: "Line one", translated: "Ligne un", startTime: 0, endTime: 5 }),
      cell({ id: "s2", medium: "text", original: "Line two", translated: "Ligne deux", startTime: 10, endTime: 15 }),
    ]

    beforeEach(() => {
      resetVideoClockForTests()
    })

    it("says where a seek is going without waiting to be told it arrived", () => {
      // `timeupdate` is silent for the whole duration of a seek, and a browser
      // may not fire it at all against an element that has not opened yet — so
      // on a PAUSED film this is what stops the playhead, the bar's readout and
      // the marked row from sitting on the position the film used to be at.
      const onVideoTime = vi.fn()
      const seeks = createVideoSeekStore()
      render(
        <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} onVideoTime={onVideoTime} seek={seeks} />,
      )
      onVideoTime.mockClear()
      act(() => seeks.request(12))
      expect(onVideoTime).toHaveBeenCalledWith(12)
      // ...and the line under the new position comes with it, so the dialogue
      // table's marked row moves on a scrub rather than on the next tick.
      expect(getVideoSoundingCellId()).toBe("s2")
    })

    it("confirms where it actually landed", () => {
      const onVideoTime = vi.fn()
      render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={subs} onVideoTime={onVideoTime} />)
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      Object.defineProperty(video, "currentTime", { value: 11.5, configurable: true })
      onVideoTime.mockClear()
      fireEvent.seeked(video)
      expect(onVideoTime).toHaveBeenCalledWith(11.5)
    })

    it("publishes nothing while the queue owns the clock", () => {
      // A slaved picture is the queue's to report; two writers would fight.
      const onVideoTime = vi.fn()
      const seeks = createVideoSeekStore()
      render(
        <MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} onVideoTime={onVideoTime} seek={seeks} />,
      )
      onVideoTime.mockClear()
      act(() => seeks.request(12))
      expect(onVideoTime).not.toHaveBeenCalledWith(12)
    })
  })
})

// ── A stall is not a pause (Sam, 2026-08-18, twice) ──────────────────────
//
// "It buffers, then 'plays' for half a second, then gets stuck again but the
// button still indicates that it is playing."
//
// The first attempt listened for `waiting` and `stalled`. Safari fires NEITHER
// for this: the element keeps `paused === false`, keeps reporting a healthy
// `readyState`, and just stops producing frames. So these tests never touch an
// event — they freeze the clock, which is the only honest witness, and let the
// watchdog find it.

describe("a stalled picture is noticed, and gets out of it", () => {
  const subs = [
    cell({ id: "s1", medium: "text", original: "Line one", translated: "Ligne un", startTime: 0, endTime: 5 }),
    cell({ id: "s2", medium: "text", original: "Line two", translated: "Ligne deux", startTime: 10, endTime: 15 }),
  ]

  /** One second of wall clock, flushed into the tree. */
  const tick = (n = 1) => act(() => { vi.advanceTimersByTime(1000 * n) })
  /** The clock frozen through the grace: a baseline sample, then two frozen. */
  const STALL_TICKS = 3

  const mount = (o: { onVideoPlaying?: (playing: boolean) => void } = {}) => {
    const onVideoPlaying = o.onVideoPlaying ?? vi.fn()
    const seeks = createVideoSeekStore()
    const props = {
      src: "https://cdn/episode.webm",
      fileId: "f1",
      cells: subs,
      onVideoTime: vi.fn(),
      onVideoPlaying,
      seek: seeks,
    }
    const view = render(<MediaVideoPane {...props} />)
    /** Make an element look like one that is running, over film it has loaded. */
    const equip = (video: HTMLVideoElement, at = 12) => {
      Object.defineProperty(video, "readyState", { value: 4, configurable: true })
      Object.defineProperty(video, "buffered", { value: { length: 1, start: () => 0, end: () => 60 }, configurable: true })
      Object.defineProperty(video, "seeking", { value: false, configurable: true, writable: true })
      Object.defineProperty(video, "paused", { value: false, configurable: true, writable: true })
      Object.defineProperty(video, "ended", { value: false, configurable: true, writable: true })
      Object.defineProperty(video, "currentTime", { value: at, writable: true, configurable: true })
      video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"]
      video.pause = vi.fn() as unknown as HTMLVideoElement["pause"]
      video.load = vi.fn() as unknown as HTMLVideoElement["load"]
      return video
    }
    const element = () => equip(screen.getByTestId("video-pane-media") as HTMLVideoElement)
    const video = element()
    const press = (nonce: number) => view.rerender(<MediaVideoPane {...props} togglePlay={{ nonce }} />)
    return { video, press, view, onVideoPlaying, equip, props }
  }

  beforeEach(() => {
    resetVideoClockForTests()
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  it("notices a frozen clock even though the element fires nothing at all", () => {
    const { press } = mount()
    press(1) // the transport wants playback
    tick(STALL_TICKS)
    expect(getVideoBuffering()).toBe(true)
  })

  it("stops the button claiming playback", () => {
    // THE SYMPTOM. `selectTransportForFile` suppresses the spinner while
    // anything reports playback, and a stall fires no `pause` to clear it — so
    // saying "not playing" is the whole of what turns the lie into a spinner.
    const onVideoPlaying = vi.fn()
    const { press } = mount({ onVideoPlaying })
    press(1)
    onVideoPlaying.mockClear()
    tick(STALL_TICKS)
    expect(onVideoPlaying).toHaveBeenCalledWith(false)
  })

  it("nudges the element at the same position", () => {
    const { video, press } = mount()
    press(1)
    const before = (video.play as ReturnType<typeof vi.fn>).mock.calls.length
    tick(STALL_TICKS)
    expect((video.play as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before)
    expect(video.currentTime).toBe(12)
  })

  // AQU-2253 (browser pass, Nov 11: 4-hls-stream in WebKit): a film that has
  // played out what it loaded is waiting on the network. It shows the spinner
  // and is nudged (asked to fetch again where it is), but what it has loaded is
  // never thrown away to reopen or rebuild it, and it carries on when the
  // network does.
  it("waits with the spinner, nudged once, for a film that has played out what it loaded", () => {
    const { video, press } = mount()
    Object.defineProperty(video, "buffered", { value: { length: 1, start: () => 0, end: () => 12 }, configurable: true })
    press(1)
    const before = (video.play as ReturnType<typeof vi.fn>).mock.calls.length
    tick(STALL_TICKS)
    expect(getVideoBuffering()).toBe(true)
    expect((video.play as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before)
    tick(30)
    expect(video.load).not.toHaveBeenCalled()
    expect(screen.getByTestId("video-pane-media")).toBe(video)
    expect(screen.queryByTestId("video-pane-play-gesture")).toBeNull()
    expect(getVideoBuffering()).toBe(true)
    video.currentTime = 13
    tick(1)
    expect(getVideoBuffering()).toBe(false)
  })

  // AQU-2253 (review, Nov 13; probes P4, P5): waiting on the network has a
  // ceiling. A film that loads nothing for a minute stops, is paused, and the
  // pane says why in place of "Click to start"; Play tries again from the start.
  const EMPTY = { length: 0, start: () => 0, end: () => 0 }
  it("P4: a film that loads nothing waits a minute with the spinner, then stops and says the film isn't arriving", () => {
    const onVideoPlaying = vi.fn()
    const { video, press } = mount({ onVideoPlaying })
    Object.defineProperty(video, "buffered", { value: EMPTY, configurable: true })
    press(1)
    tick(30)
    expect(getVideoBuffering()).toBe(true)
    expect(screen.queryByTestId("video-pane-not-arriving")).toBeNull()
    tick(32)
    expect(screen.getByTestId("video-pane-not-arriving")).toHaveTextContent("The film isn't arriving. Check the connection, then press Play.")
    expect(screen.queryByTestId("video-pane-play-gesture")).toBeNull()
    expect(getVideoBuffering()).toBe(false)
    expect(video.pause).toHaveBeenCalled()
    expect(onVideoPlaying).toHaveBeenLastCalledWith(false)
    expect(video.load).not.toHaveBeenCalled()
    expect(screen.getByTestId("video-pane-media")).toBe(video)
  })

  it("Play after 'not arriving' tries again from the start of the ladder", () => {
    const { video, press } = mount()
    Object.defineProperty(video, "buffered", { value: EMPTY, configurable: true })
    press(1)
    tick(62)
    expect(screen.getByTestId("video-pane-not-arriving")).toBeInTheDocument()
    ;(video.play as ReturnType<typeof vi.fn>).mockClear()
    press(2)
    expect(screen.queryByTestId("video-pane-not-arriving")).toBeNull()
    expect(video.play).toHaveBeenCalled()
    ;(video.play as ReturnType<typeof vi.fn>).mockClear()
    tick(3) // a baseline, two frozen samples: the nudge again
    expect(getVideoBuffering()).toBe(true)
    expect(video.play).toHaveBeenCalled()
  })

  // AQU-2253 (re-review, Nov 13): the message is about film not arriving, so
  // it goes the moment film arrives. The connection came back and a click on
  // the ruler loaded the frame there: the frame shows, not the dark message.
  it("after the message, a scrub while stopped lands on film that has arrived: the message goes", () => {
    const { video, press, props } = mount()
    Object.defineProperty(video, "buffered", { value: EMPTY, configurable: true })
    press(1)
    tick(62)
    expect(screen.getByTestId("video-pane-not-arriving")).toBeInTheDocument()
    tick(10) // still nothing: it stays
    expect(screen.getByTestId("video-pane-not-arriving")).toBeInTheDocument()
    Object.defineProperty(video, "buffered", { value: { length: 1, start: () => 0, end: () => 60 }, configurable: true })
    act(() => props.seek.request(20))
    tick(2)
    expect(screen.queryByTestId("video-pane-not-arriving")).toBeNull()
    // Stopped it stays: the frame is shown, nothing starts by itself.
    expect(getVideoBuffering()).toBe(false)
  })

  it("P5: a wedge over loaded film climbs to a rebuild; a rebuilt player that loads nothing stops after a minute the same way", () => {
    const m = mount()
    m.press(1)
    tick(STALL_TICKS) // nudge
    tick(2) // reopen
    expect(m.video.load).toHaveBeenCalled()
    tick(3) // rebuild
    const rebuilt = m.equip(screen.getByTestId("video-pane-media") as HTMLVideoElement)
    expect(rebuilt).not.toBe(m.video)
    Object.defineProperty(rebuilt, "buffered", { value: EMPTY, configurable: true })
    tick(30)
    expect(screen.queryByTestId("video-pane-play-gesture")).toBeNull()
    expect(getVideoBuffering()).toBe(true)
    tick(32)
    expect(screen.getByTestId("video-pane-not-arriving")).toBeInTheDocument()
    expect(screen.queryByTestId("video-pane-play-gesture")).toBeNull()
  })

  it("P6: the same rebuilt player over loaded film still ends with 'Click to start'", () => {
    const m = mount()
    m.press(1)
    tick(8)
    const rebuilt = screen.getByTestId("video-pane-media") as HTMLVideoElement
    expect(rebuilt).not.toBe(m.video)
    m.equip(rebuilt)
    tick(3)
    expect(screen.getByTestId("video-pane-play-gesture")).toBeInTheDocument()
    expect(screen.queryByTestId("video-pane-not-arriving")).toBeNull()
  })

  it("says nothing about a film the user paused", () => {
    const { video, press } = mount()
    press(1)
    Object.defineProperty(video, "paused", { value: true, configurable: true })
    tick(10)
    expect(getVideoBuffering()).toBe(false)
    expect(video.load).not.toHaveBeenCalled()
  })

  it("says nothing while a seek is still landing", () => {
    const { video, press } = mount()
    press(1)
    Object.defineProperty(video, "seeking", { value: true, configurable: true })
    // Over film it has loaded (the mount's), a seek has SEEK_STUCK_MS to land
    // before it counts as stuck: the next tests.
    tick(4)
    expect(getVideoBuffering()).toBe(false)
  })

  /** What the element says it has loaded, as `TimeRanges`. */
  const loaded = (...ranges: Array<[number, number]>) => ({
    length: ranges.length,
    start: (i: number) => ranges[i]![0],
    end: (i: number) => ranges[i]![1],
  })

  // AQU-2253 (browser pass, Nov 9; review, Nov 9): in WebKit, a click ahead of
  // what the film had loaded and then Play left the seek unfinished for good
  // while the film went on to load all of it: seeking, not paused, enough
  // data, a still clock. Read as a seek still landing, the watchdog never
  // looked. After SEEK_STUCK_MS over loaded film it is a stall, and its ladder
  // starts at reopening the film, never a second seek on top of the first
  // (MediaVideoPane.stuckSeek.test.tsx has the rest).
  it("treats a seek that never lands, though the film has loaded where it was sent, as a stall after five seconds", () => {
    const { video, press } = mount()
    press(1)
    Object.defineProperty(video, "seeking", { value: true, configurable: true })
    Object.defineProperty(video, "buffered", { value: loaded([0, 40]), configurable: true })
    tick(STALL_TICKS)
    expect(getVideoBuffering()).toBe(false)
    tick(5)
    expect(getVideoBuffering()).toBe(true)
    expect(video.load).toHaveBeenCalled()
    expect(video.currentTime).toBe(12)
  })

  it("still waits on a seek whose place in the film has not loaded yet", () => {
    const { video, press } = mount()
    press(1)
    Object.defineProperty(video, "seeking", { value: true, configurable: true })
    Object.defineProperty(video, "buffered", { value: loaded([0, 5]), configurable: true })
    tick(10)
    expect(getVideoBuffering()).toBe(false)
    expect(video.load).not.toHaveBeenCalled()
  })

  it("says nothing at the end of the film", () => {
    const { video, press } = mount()
    press(1)
    Object.defineProperty(video, "ended", { value: true, configurable: true })
    tick(10)
    expect(getVideoBuffering()).toBe(false)
  })

  it("takes the spinner down the moment the clock moves again", () => {
    const onVideoPlaying = vi.fn()
    const { video, press } = mount({ onVideoPlaying })
    press(1)
    tick(STALL_TICKS)
    expect(getVideoBuffering()).toBe(true)
    onVideoPlaying.mockClear()
    video.currentTime = 13
    tick(1)
    expect(getVideoBuffering()).toBe(false)
    expect(onVideoPlaying).toHaveBeenCalledWith(true)
  })

  it("does not hand the ladder back for the twitch a nudge buys", () => {
    // The failure mode that would have replaced the old one: each rung produces
    // a moment of playback, and a budget reset by any motion at all would sit on
    // rung one forever — nudge, twitch, freeze, nudge, twitch, freeze.
    const { video, press } = mount()
    press(1)
    tick(STALL_TICKS) // nudge
    video.currentTime = 13 // …half a second of picture…
    tick(1)
    tick(STALL_TICKS) // …and stuck again. The NEXT rung, not the same one.
    expect(video.load).toHaveBeenCalled()
  })

  /** Drive the whole ladder: nudge, reopen, rebuild, and finally give up.
   *  Each rung waits out its own patience window, and the two that replace the
   *  element or its source drop the sampling baseline — so the next window
   *  starts with a fresh reading rather than a stale one. */
  const climbToGivingUp = (m: ReturnType<typeof mount>) => {
    tick(STALL_TICKS) // nudge
    tick(2) // reopen the source
    tick(3) // rebuild the element
    const rebuilt = m.equip(screen.getByTestId("video-pane-media") as HTMLVideoElement)
    tick(3) // still stuck: out of ideas
    return rebuilt
  }

  it("escalates to reopening the source, then rebuilding, then offering the click", () => {
    const m = mount()
    m.press(1)
    tick(STALL_TICKS) // nudge
    tick(2)
    expect(m.video.load).toHaveBeenCalled()
    tick(3)
    // A different element entirely: both earlier rungs reused the same decoder,
    // which for this wedge is the thing that is broken.
    expect(screen.getByTestId("video-pane-media")).not.toBe(m.video)
    m.equip(screen.getByTestId("video-pane-media") as HTMLVideoElement)
    tick(3)
    expect(screen.getByTestId("video-pane-play-gesture")).toBeInTheDocument()
    // Stop pretending it is loading, having stopped trying.
    expect(getVideoBuffering()).toBe(false)
  })

  it("puts the picture back where the freeze caught it after a rebuild", () => {
    // Recovering from a stall must not cost the user their place in the film.
    const { video, press, equip } = mount()
    press(1)
    tick(STALL_TICKS)
    tick(2)
    tick(3) // rebuilt
    const rebuilt = equip(screen.getByTestId("video-pane-media") as HTMLVideoElement, 0)
    expect(rebuilt).not.toBe(video)
    act(() => { fireEvent(rebuilt, new Event("loadedmetadata")) })
    expect(rebuilt.currentTime).toBe(12)
    expect(rebuilt.play).toHaveBeenCalled()
  })

  it("PLAYS rather than pauses once recovery has given up", () => {
    // The loop Sam hit: a stalled element has paused === false, so branching on
    // that flag alone made the press pause a thing that was not playing, and
    // the press after play for another half second. Asking what the TRANSPORT
    // wants — not what the element claims — ends it.
    const m = mount()
    m.press(1)
    const current = climbToGivingUp(m)
    expect(screen.getByTestId("video-pane-play-gesture")).toBeInTheDocument()
    ;(current.pause as ReturnType<typeof vi.fn>).mockClear()
    ;(current.play as ReturnType<typeof vi.fn>).mockClear()
    m.press(2)
    expect(current.pause).not.toHaveBeenCalled()
    expect(current.play).toHaveBeenCalled()
  })

  it("a press DURING an active stall cancels it, as the spinner implies", () => {
    // Not a contradiction of the above: while recovery is running the button is
    // showing a spinner, and pressing a spinner means "stop waiting" — the same
    // rule the readiness gate and the queue already follow.
    const { press } = mount()
    press(1)
    tick(STALL_TICKS)
    expect(getVideoBuffering()).toBe(true)
    press(2)
    expect(getVideoBuffering()).toBe(false)
  })

  it("leaves a slaved picture alone — the queue is its watchdog", () => {
    mockQueue = { ...mockQueue, active: true, playing: true, kind: "playing" }
    try {
      render(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
      const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
      Object.defineProperty(video, "paused", { value: false, configurable: true })
      Object.defineProperty(video, "currentTime", { value: 12, writable: true, configurable: true })
      video.load = vi.fn() as unknown as HTMLVideoElement["load"]
      tick(10)
      expect(video.load).not.toHaveBeenCalled()
    } finally {
      mockQueue = { ...mockQueue, active: false, playing: false, kind: "idle" }
    }
  })
})

describe("a YouTube link", () => {
  const YT = "https://youtu.be/dQw4w9WgXcQ?si=share"

  it("plays through the YouTube element, not a <video>", () => {
    const { container } = renderPane({ src: YT })
    const media = screen.getByTestId("video-pane-media")
    expect(media.tagName.toLowerCase()).toBe("youtube-video")
    expect(media.getAttribute("src")).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    expect(container.querySelector("video")).toBeNull()
    // Error 150 if the iframe API is asked to play without the page origin.
    const config = (media as HTMLElement & { config?: { origin?: string; cc_load_policy?: number } }).config
    expect(config?.cc_load_policy).toBe(0)
    expect(config?.origin).toBe(window.location.origin)
  })

  // Import map X-D-youtube-film-card (Nov 2): the card printed the watch
  // address and said nothing a person could act on.
  it("says what YouTube's player said when it fails, not the address", () => {
    renderPane({ src: YT })
    const media = screen.getByTestId("video-pane-media") as HTMLElement & { error?: unknown }
    // The real element keeps the iframe player's error on `error`.
    media.error = { code: 150, message: "YouTube iframe player error #150" }
    fireEvent.error(media)
    expect(screen.getByTestId("video-pane-error-reason")).toHaveTextContent(
      "The video's owner doesn't let it play on other sites.")
    expect(screen.queryByText(/youtu/)).toBeNull()
    expect(screen.getByTestId("video-pane-open-youtube"))
      .toHaveAttribute("href", "https://www.youtube.com/watch?v=dQw4w9WgXcQ")
  })

  // Walk r2 (2026-10-05): the element's shadow :host carries min-width 300px,
  // so at 1440 wide the picture ran 13px past a 287px pane.
  it("lets the YouTube picture shrink below the element's 300px minimum", () => {
    renderPane({ src: YT })
    const media = screen.getByTestId("video-pane-media") as HTMLElement
    expect(media.style.minWidth).toMatch(/^0(px)?$/)
    expect(media.style.minHeight).toMatch(/^0(px)?$/)
  })

  // Walk r3 (2026-10-05): Safari's YouTube player failed with error 153 (no
  // Referer on the embed request) and the pane showed the error card.
  it("asks the YouTube player's iframe to send the page's origin", () => {
    renderPane({ src: YT })
    const media = screen.getByTestId("video-pane-media") as HTMLElement & { config?: Record<string, unknown> }
    expect(media.config?.referrerpolicy).toBe("strict-origin-when-cross-origin")
  })

  // Sam, Oct 5: YouTube's own play button started only a silent picture when
  // the uploaded recording was chosen. Clicks on the picture go to Aquilla's
  // transport instead.
  it("hands a click on the YouTube picture to Aquilla's transport", () => {
    const onPictureClick = vi.fn()
    renderPane({ src: YT, onPictureClick })
    const layer = screen.getByTestId("video-pane-youtube-click-layer")
    expect(layer).toHaveAttribute("aria-hidden", "true")
    fireEvent.click(layer)
    expect(onPictureClick).toHaveBeenCalledTimes(1)
  })

  it("lays nothing over a plain video, or when no transport is handed in", () => {
    const { unmount } = renderPane({ onPictureClick: vi.fn() })
    expect(screen.queryByTestId("video-pane-youtube-click-layer")).toBeNull()
    unmount()
    renderPane({ src: YT })
    expect(screen.queryByTestId("video-pane-youtube-click-layer")).toBeNull()
  })

  it("still hears the element's media events", () => {
    const onVideoDuration = vi.fn()
    renderPane({ src: YT, onVideoDuration })
    const media = screen.getByTestId("video-pane-media")
    Object.defineProperty(media, "duration", { value: 212, configurable: true })
    act(() => { media.dispatchEvent(new Event("durationchange")) })
    expect(onVideoDuration).toHaveBeenCalledWith(YT, 212)
  })

  it("a direct media file still uses <video>", () => {
    renderPane({ src: "https://cdn/episode.mp4" })
    expect(screen.getByTestId("video-pane-media").tagName.toLowerCase()).toBe("video")
  })

  // Review, Oct 29: the dock moves the film between areas by moving the
  // element it is drawn into, and a browser reloads an iframe that moves —
  // the YouTube picture came back at 0:00, stopped, its player cut off from
  // the transport. (happy-dom reloads nothing, so the dock's notice stands in
  // for the move; useMediaDock.test.ts shows the dock sends it.)
  describe("moved to another area by the dock", () => {
    type Media = HTMLElement & { currentTime: number; paused: boolean; readyState: number; play(): Promise<void> }
    function inDockHost(props: Partial<React.ComponentProps<typeof MediaVideoPane>>) {
      const host = document.createElement("div")
      host.dataset.mediaPanel = "film"
      document.body.appendChild(host)
      const draw = (over: Partial<React.ComponentProps<typeof MediaVideoPane>> = {}) => (
        <MediaVideoPane src={YT} fileId="f1" cells={[]} {...props} {...over} />
      )
      const view = render(draw(), { container: host })
      return { host, rerender: (over: Partial<React.ComponentProps<typeof MediaVideoPane>> = {}) => view.rerender(draw(over)) }
    }

    it("is rebuilt where it lands, back at its place, and plays on", () => {
      const onVideoPlaying = vi.fn()
      const { host, rerender } = inDockHost({ onVideoPlaying })
      const media = screen.getByTestId("video-pane-media") as Media
      media.readyState = 4
      const play = vi.spyOn(media, "play")
      rerender({ onVideoPlaying, togglePlay: { nonce: 1 } })
      expect(play).toHaveBeenCalled()
      media.paused = false
      media.currentTime = 80
      act(() => { media.dispatchEvent(new Event("play")) })
      expect(onVideoPlaying).toHaveBeenLastCalledWith(true)

      act(() => { host.dispatchEvent(new Event(DOCK_HOST_MOVING)) })
      const fresh = screen.getByTestId("video-pane-media") as Media
      expect(fresh).not.toBe(media)
      expect(fresh.tagName.toLowerCase()).toBe("youtube-video")
      // Not playing until the new player is.
      expect(onVideoPlaying).toHaveBeenLastCalledWith(false)
      const freshPlay = vi.spyOn(fresh, "play")
      act(() => { fresh.dispatchEvent(new Event("loadedmetadata")) })
      expect(fresh.currentTime).toBe(80)
      expect(freshPlay).toHaveBeenCalled()
    })

    it("stays stopped where it was when it was stopped", () => {
      const { host } = inDockHost({})
      const media = screen.getByTestId("video-pane-media") as Media
      media.currentTime = 42
      act(() => { host.dispatchEvent(new Event(DOCK_HOST_MOVING)) })
      const fresh = screen.getByTestId("video-pane-media") as Media
      expect(fresh).not.toBe(media)
      const freshPlay = vi.spyOn(fresh, "play")
      act(() => { fresh.dispatchEvent(new Event("loadedmetadata")) })
      expect(fresh.currentTime).toBe(42)
      expect(freshPlay).not.toHaveBeenCalled()
    })

    it("leaves a plain <video> alone: it moves without reloading", () => {
      const { host } = inDockHost({ src: "https://cdn/episode.mp4" })
      const media = screen.getByTestId("video-pane-media")
      act(() => { host.dispatchEvent(new Event(DOCK_HOST_MOVING)) })
      expect(screen.getByTestId("video-pane-media")).toBe(media)
    })
  })
})

// AQU-1565 follow-up. WHY: uploading the original recording to a file linked
// to a YouTube video made the recording the master: the picture went silent
// and followed the upload. Sam: the video keeps its own sound and picture by
// default, and the recording plays only when the person picks it.
describe("a YouTube link over an uploaded recording", () => {
  const YT = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"
  afterEach(() => {
    localStorage.removeItem(playbackSourceKey("f1"))
    __resetPlaybackSourceForTests()
    mockQueue = { ...mockQueue, active: false, playing: false, running: false, cellId: null, kind: "idle" }
  })

  it("keeps playing the video with its own sound by default", () => {
    renderPane({ src: YT })
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "standalone")
    expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(false)
    expect(screen.getByTestId("video-sound-source-picker")).toHaveAttribute("data-sound-source", "video")
  })

  it("follows the recording once the person picks it, and remembers the pick", async () => {
    renderPane({ src: YT })
    fireEvent.click(screen.getByTestId("video-sound-source-picker"))
    const option = await screen.findByTestId("video-sound-source-recording")
    // The recording is named from its rows, so the person knows which one.
    expect(option).toHaveTextContent("episode-12.mp3")
    fireEvent.click(option)
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
    expect((screen.getByTestId("video-pane-media") as HTMLVideoElement).muted).toBe(true)
    expect(localStorage.getItem(playbackSourceKey("f1"))).toBe("recording")
  })

  it("stops whatever is playing when the person switches sound, so the two never play together", async () => {
    localStorage.setItem(playbackSourceKey("f1"), "recording")
    renderPane({ src: YT })
    pauseAllTransports.mockClear()
    fireEvent.click(screen.getByTestId("video-sound-source-picker"))
    fireEvent.click(await screen.findByTestId("video-sound-source-video"))
    expect(pauseAllTransports).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "standalone")
    // Picking the source that is already on changes nothing and stops nothing.
    pauseAllTransports.mockClear()
    fireEvent.click(screen.getByTestId("video-sound-source-picker"))
    fireEvent.click(await screen.findByTestId("video-sound-source-video"))
    expect(pauseAllTransports).not.toHaveBeenCalled()
  })

  // Walk 2026-10-02: switching back to the video's sound DURING playback left
  // the picture running (a slaved picture has no controller for
  // pauseAllTransports to reach, and the flip made the pane standalone before
  // its sync effect could stop it), now unmuted. The queue was only paused,
  // so it still owned the playback bar and Play resumed the recording under
  // the video's sound.
  it("stops the running picture and ends the recording's playback when switching back mid-play", async () => {
    localStorage.setItem(playbackSourceKey("f1"), "recording")
    sounding("c1")
    renderPane({ src: YT })
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
    const media = screen.getByTestId("video-pane-media") as HTMLVideoElement
    const pause = vi.spyOn(media, "pause")
    stopQueue.mockClear()
    fireEvent.click(screen.getByTestId("video-sound-source-picker"))
    fireEvent.click(await screen.findByTestId("video-sound-source-video"))
    expect(pause).toHaveBeenCalled()
    expect(stopQueue).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "standalone")
  })

  it("leaves a queue that is not on this file alone when switching", async () => {
    renderPane({ src: YT })
    stopQueue.mockClear()
    fireEvent.click(screen.getByTestId("video-sound-source-picker"))
    fireEvent.click(await screen.findByTestId("video-sound-source-recording"))
    expect(stopQueue).not.toHaveBeenCalled()
  })

  it("shows the corner controls to keyboard focus, not only to hover", () => {
    renderPane({ src: "https://cdn/episode.webm" })
    // CSS cannot run here; pin the reveal rule so a refactor cannot drop it.
    expect(screen.getByTestId("video-audio-overlay").className).toContain("has-[:focus-visible]:opacity-100")
  })

  it("keeps the sound menu on screen over a YouTube picture, which swallows hover", () => {
    renderPane({ src: YT })
    const overlay = screen.getByTestId("video-audio-overlay")
    expect(overlay.className).toContain("opacity-100")
    expect(overlay.className).not.toContain("pointer-events-none")
  })

  it("starts on the recording when that was the stored choice", () => {
    localStorage.setItem(playbackSourceKey("f1"), "recording")
    renderPane({ src: YT })
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
  })

  it("offers no sound menu when there is no recording to choose", () => {
    render(<MediaVideoPane src={YT} fileId="f1" cells={[cell({ id: "s1", medium: "text", original: "Line one" })]} />)
    expect(screen.queryByTestId("video-sound-source-picker")).toBeNull()
  })

  it("leaves a streamed film exactly as it was: the recording drives, no menu", () => {
    renderPane({ src: "https://cdn/episode.webm" })
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
    expect(screen.queryByTestId("video-sound-source-picker")).toBeNull()
  })
})

// Dev-port review, round 2 (Nov 14): following the source, a hold pauses the
// recording the picture follows, and the queue says "playing" for the hold's
// first 250 ms before "loading". The picture followed `playing`, so it ran on
// past the held sound. A held queue is a paused one to the picture: its
// progress says `held` (play-queue `QueueProgress.held`).
describe("a slaved picture while the queue it follows is held", () => {
  beforeEach(() => {
    mockQueue = {
      active: false, playing: false, running: false, cellId: null, kind: "idle", errorMessage: null,
      progress: { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false },
    }
    mockAudibility = { source: true, target: true }
  })

  const mount = () => {
    const view = renderPane()
    expect(screen.getByTestId("tl-video-pane")).toHaveAttribute("data-video-state", "slaved")
    const video = screen.getByTestId("video-pane-media") as HTMLVideoElement
    Object.defineProperty(video, "readyState", { value: 4, configurable: true })
    Object.defineProperty(video, "seeking", { value: false, configurable: true })
    Object.defineProperty(video, "paused", { value: true, configurable: true })
    Object.defineProperty(video, "duration", { value: 60, configurable: true })
    const play = vi.fn(() => Promise.resolve())
    const pause = vi.fn()
    video.play = play as unknown as HTMLVideoElement["play"]
    video.pause = pause as unknown as HTMLVideoElement["pause"]
    return { view, play, pause }
  }
  const at = (sec: number, held: boolean) =>
    ({ currentTime: sec, duration: 0, rate: 1, volume: 1, programmeClock: false, held })

  it("plays with the queue, and stands still from the hold's first moment, though the queue still says playing", () => {
    const { view, play, pause } = mount()
    sounding("c1", { progress: at(2, false) })
    view.rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
    expect(play).toHaveBeenCalled()
    play.mockClear()
    pause.mockClear()
    // The hold: the recording paused at 2.5 s, the queue still "playing".
    sounding("c1", { progress: at(2.5, true) })
    view.rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
    expect(play).not.toHaveBeenCalled()
    expect(pause).toHaveBeenCalled()
    // It plays on with the recording when the hold ends.
    sounding("c1", { progress: at(2.5, false) })
    view.rerender(<MediaVideoPane src="https://cdn/episode.webm" fileId="f1" cells={CELLS} />)
    expect(play).toHaveBeenCalled()
  })
})
