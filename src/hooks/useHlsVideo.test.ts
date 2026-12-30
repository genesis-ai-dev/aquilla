// The streaming player, driven against a stand-in for the library. (AQU-646)
//
// happy-dom has no Media Source Extensions, so `streamingPlayerAvailable()` is
// false here unless a test says otherwise — which is exactly what we want: the
// pane's own suite goes on exercising the native path untouched, and the
// streaming path is opted into where it is the subject.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { createRef } from "react"

import { useHlsVideo, streamingPlayerAvailable, type HlsModule } from "./useHlsVideo"
import { resetSaveDataForTests, setSaveData } from "@/lib/net/save-data"

const HLS_SRC = "https://cdn.thechosen.media/videos/cmkaom6vg0000bca7bhwyicjj/master.m3u8"

/** Episode 101's renditions, ascending by bitrate as a player presents them. */
const LEVELS = [
  { height: 480, bitrate: 1934005, videoCodec: "hvc1.1.6.L90.90" },
  { height: 480, bitrate: 4523175, videoCodec: "avc1.4D401E" },
  { height: 720, bitrate: 7700959, videoCodec: "hvc1.1.6.L93.90" },
  { height: 1080, bitrate: 13609375, videoCodec: "hvc1.1.6.L120.90" },
  { height: 720, bitrate: 15965367, videoCodec: "avc1.4D401F" },
  { height: 2160, bitrate: 92507195, videoCodec: "avc1.4D4033" },
]

/**
 * Episode 101's audio renditions, in the manifest's own order: sixty-five dubs,
 * alphabetical, Amharic first, and only English flagged — with AUTOSELECT, not
 * DEFAULT. Trimmed to the entries the rules turn on. The description track is
 * included deliberately; it is the one that must never be offered.
 */
const AUDIO_TRACKS = [
  { id: 0, name: "Amharic", lang: "am-ET" },
  { id: 16, name: "English", lang: "en", autoselect: true },
  { id: 17, name: "English Audio Descriptions", lang: "en_ad" },
  { id: 50, name: "Spanish (Latin America)", lang: "es-419" },
]

type Handler = (event: string, data: unknown) => void

/** A stand-in for the library: records what it was asked to do and lets a test
 *  fire the events the real one would. */
function makeFakeHls(o: { supported?: boolean } = {}) {
  const instances: FakeHls[] = []

  class FakeHls {
    static Events = {
      MANIFEST_PARSED: "hlsManifestParsed",
      ERROR: "hlsError",
      AUDIO_TRACKS_UPDATED: "hlsAudioTracksUpdated",
      AUDIO_TRACK_SWITCHED: "hlsAudioTrackSwitched",
      SUBTITLE_TRACKS_UPDATED: "hlsSubtitleTracksUpdated",
      LEVEL_LOADED: "hlsLevelLoaded",
    } as const
    static ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError", OTHER_ERROR: "otherError" } as const
    static isSupported = () => o.supported ?? true

    config: Record<string, unknown>
    levels = LEVELS
    audioTracks = AUDIO_TRACKS
    audioTrack = -1
    /** As the library leaves it after autoselecting a DEFAULT-flagged track. */
    subtitleTrack = 0
    currentLevel = 4
    autoLevelCapping = -1
    subtitleDisplay = true
    attached: HTMLVideoElement | null = null
    loaded: string | null = null
    /** The forward buffer as it stood when the first segment was asked for. */
    bufferAtLoad: { maxBufferLength: unknown; maxMaxBufferLength: unknown } | null = null
    /** Every buffer setting written and every source loaded, in order. */
    calls: string[] = []
    destroyed = false
    startLoadCalls = 0
    recoverCalls = 0
    private handlers = new Map<string, Handler[]>()

    constructor(config: Record<string, unknown>) {
      // As the library does: the caller's settings over its own defaults.
      const calls = this.calls
      this.config = new Proxy({ maxBufferLength: 30, maxMaxBufferLength: 600, ...config } as Record<string, unknown>, {
        set(target, key, value) {
          if (key === "maxBufferLength" || key === "maxMaxBufferLength") calls.push(`set ${String(key)}=${String(value)}`)
          target[key as string] = value
          return true
        },
      })
      instances.push(this)
    }

    on(event: string, fn: Handler) {
      const list = this.handlers.get(event) ?? []
      list.push(fn)
      this.handlers.set(event, list)
    }

    emit(event: string, data?: unknown) {
      for (const fn of this.handlers.get(event) ?? []) fn(event, data)
    }

    attachMedia(video: HTMLVideoElement) { this.attached = video }
    /** The library's own reading (the real one applies the 60 MB rule). */
    get maxBufferLength() { return this.config.maxBufferLength }
    loadSource(src: string) {
      this.calls.push("loadSource")
      this.loaded = src
      this.bufferAtLoad = { maxBufferLength: this.config.maxBufferLength, maxMaxBufferLength: this.config.maxMaxBufferLength }
    }
    startLoad() { this.startLoadCalls += 1 }
    recoverMediaError() { this.recoverCalls += 1 }
    destroy() { this.destroyed = true }
  }

  const loader = vi.fn(async () => ({ default: FakeHls }) as unknown as HlsModule)
  return { FakeHls, loader, instances }
}

/** A video element and a ref pointing at it, as the pane would hold. */
function elementRef() {
  const video = document.createElement("video")
  document.body.appendChild(video)
  const ref = createRef<HTMLVideoElement>()
  ;(ref as { current: HTMLVideoElement | null }).current = video
  return { video, ref }
}

const originalMediaSource = window.MediaSource

beforeEach(() => {
  // Pretend this browser has MSE with fragmented-MP4 H.264.
  ;(window as unknown as { MediaSource?: unknown }).MediaSource = {
    isTypeSupported: () => true,
  }
})

afterEach(() => {
  ;(window as unknown as { MediaSource?: unknown }).MediaSource = originalMediaSource
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

describe("choosing a player", () => {
  it("uses the streaming player for a playlist", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    expect(result.current.pipeline).toBe("hls")
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]?.loaded).toBe(HLS_SRC)
  })

  it("leaves an ordinary file to the browser, and never loads the library", async () => {
    const { ref } = elementRef()
    const { loader } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, "https://cdn/episode.mp4", { loader }))
    expect(result.current.pipeline).toBe("native")
    expect(loader).not.toHaveBeenCalled()
  })

  it("leaves the playlist to the browser where there are no Media Source Extensions", () => {
    // Safari's own native HLS is the player there; everywhere else this is the
    // error card, which is what shipped before.
    ;(window as unknown as { MediaSource?: unknown }).MediaSource = undefined
    expect(streamingPlayerAvailable()).toBe(false)
    const { ref } = elementRef()
    const { loader } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    expect(result.current.pipeline).toBe("native")
    expect(loader).not.toHaveBeenCalled()
  })
})

describe("how large a picture it is willing to decode", () => {
  it("caps the player below the first rendition taller than the ceiling", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    instances[0]!.emit("hlsManifestParsed")
    // Index 3 is 1080p, so the ceiling is index 2 — everything under it is
    // 720p or smaller.
    expect(instances[0]!.autoLevelCapping).toBe(2)
  })

  it("also asks the player to respect the size it is drawn at", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]!.config.capLevelToPlayerSize).toBe(true)
  })

  // AQU-2253: the film track's frame grabber is only ever seeked. Left alone
  // the player fills 30 s ahead of every seek, several segments per picture.
  it("a frame grabber buffers only around each seek, from the smallest rendition", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader, maxHeight: 240, bufferSec: 1 }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]!.config).toMatchObject({ maxBufferLength: 1, maxMaxBufferLength: 1, backBufferLength: 0, startLevel: 0 })
  })

  it("the Film panel's player keeps the library's own buffering while it plays", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    act(() => void video.play())
    expect(instances[0]!.config).toMatchObject({ maxBufferLength: 30, maxMaxBufferLength: 600, backBufferLength: 30 })
  })

  it("keeps the playlist's own subtitles off the picture", async () => {
    // We draw captions from the file being translated; the CDN's renditions
    // would be a second set of words over the same frame.
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]!.subtitleDisplay).toBe(false)
  })

  it("deselects a subtitle track the manifest turned on by itself", async () => {
    // Not rendering is not enough: a selected track still fetches its cue
    // playlists, and the selection is what a DEFAULT flag buys itself.
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]!.subtitleTrack).toBe(0)
    instances[0]!.emit("hlsSubtitleTracksUpdated")
    expect(instances[0]!.subtitleTrack).toBe(-1)
  })
})

// ── The film's own captions (Matt's QA, 2026-08-21) ─────────────────────────
//
// A freshly linked film came up with the CDN's captions over ours. The
// streaming player was already told not to render them — the native path
// (Safari's own HLS, and every film the stall ladder hands back) had no such
// switch, and Safari honours a manifest's DEFAULT flag.

describe("silencing the film's own captions", () => {
  /** A stand-in for `video.textTracks`, with the events the clamp listens on. */
  function fakeTextTracks(video: HTMLVideoElement, modes: string[]) {
    const handlers: Record<string, (() => void)[]> = {}
    const tracks = modes.map((mode) => ({ mode }))
    const list = Object.assign(tracks, {
      addEventListener: (type: string, fn: () => void) => {
        ;(handlers[type] ??= []).push(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        handlers[type] = (handlers[type] ?? []).filter((f) => f !== fn)
      },
    })
    Object.defineProperty(video, "textTracks", { configurable: true, value: list })
    const emit = (type: string) => {
      for (const fn of handlers[type] ?? []) fn()
    }
    return { tracks, emit }
  }

  it("disables every embedded track on the native path", async () => {
    const { video, ref } = elementRef()
    const { tracks } = fakeTextTracks(video, ["showing", "hidden"])
    const { loader } = makeFakeHls({ supported: false })
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
    expect(tracks.map((t) => t.mode)).toEqual(["disabled", "disabled"])
  })

  it("disables a track that arrives late, and one the player turns back on", async () => {
    // Subtitle renditions can land after metadata, and Safari can flip a mode
    // on its own — the clamp is a standing rule, not a one-time write.
    const { video, ref } = elementRef()
    const { tracks, emit } = fakeTextTracks(video, ["disabled"])
    const { loader } = makeFakeHls({ supported: false })
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
    tracks.push({ mode: "showing" })
    emit("addtrack")
    expect(tracks[1]!.mode).toBe("disabled")
    tracks[0]!.mode = "showing"
    emit("change")
    expect(tracks[0]!.mode).toBe("disabled")
  })

  it("disables the tracks the streaming player creates too", async () => {
    // Belt and braces on the hls path: the library renders subtitles through
    // native TextTracks, so the same clamp holds there.
    const { video, ref } = elementRef()
    const { tracks } = fakeTextTracks(video, ["hidden"])
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(tracks[0]!.mode).toBe("disabled")
  })
})

describe("giving up on the streaming player", () => {
  it("falls back to the browser when the library will not run here", async () => {
    const { ref } = elementRef()
    const { loader } = makeFakeHls({ supported: false })
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
  })

  it("falls back when the library's chunk cannot be fetched at all", async () => {
    const { ref } = elementRef()
    const loader = vi.fn(async () => { throw new Error("offline") })
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
  })

  it("uses the library's own remedies before abandoning it", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    const hls = instances[0]!

    hls.emit("hlsError", { fatal: true, type: "networkError" })
    expect(hls.startLoadCalls).toBe(1)
    hls.emit("hlsError", { fatal: true, type: "mediaError" })
    expect(hls.recoverCalls).toBe(1)
    expect(result.current.pipeline).toBe("hls")

    // Past its own recovery, the browser gets a turn.
    hls.emit("hlsError", { fatal: true, type: "mediaError" })
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
  })

  it("ignores the errors it recovers from itself", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    for (let i = 0; i < 10; i += 1) {
      instances[0]!.emit("hlsError", { fatal: false, type: "networkError" })
    }
    expect(result.current.pipeline).toBe("hls")
  })

  it("hands the source to the browser on request", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    result.current.fallbackToNative()
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
    expect(instances[0]!.destroyed).toBe(true)
  })

  it("gives a DIFFERENT film a fresh chance", async () => {
    // Abandonment is keyed to the address, so one bad stream does not condemn
    // the next project the user opens.
    const { ref } = elementRef()
    const { loader } = makeFakeHls()
    const { result, rerender } = renderHook(
      ({ src }: { src: string }) => useHlsVideo(ref, src, { loader }),
      { initialProps: { src: HLS_SRC } },
    )
    result.current.fallbackToNative()
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
    rerender({ src: "https://cdn.thechosen.media/videos/other/master.m3u8" })
    expect(result.current.pipeline).toBe("hls")
  })
})

describe("lifetime", () => {
  it("tears the player down when the film changes", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { rerender } = renderHook(
      ({ src }: { src: string }) => useHlsVideo(ref, src, { loader }),
      { initialProps: { src: HLS_SRC } },
    )
    await waitFor(() => expect(instances).toHaveLength(1))
    rerender({ src: "https://cdn.thechosen.media/videos/other/master.m3u8" })
    await waitFor(() => expect(instances).toHaveLength(2))
    expect(instances[0]!.destroyed).toBe(true)
    expect(instances[1]!.loaded).toBe("https://cdn.thechosen.media/videos/other/master.m3u8")
  })

  it("rebuilds around a replaced element", async () => {
    // The pane remounts the element as a recovery rung; a player still holding
    // the old, detached one would drive nothing.
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { rerender } = renderHook(
      ({ attachKey }: { attachKey: number }) => useHlsVideo(ref, HLS_SRC, { loader, attachKey }),
      { initialProps: { attachKey: 0 } },
    )
    await waitFor(() => expect(instances).toHaveLength(1))
    rerender({ attachKey: 1 })
    await waitFor(() => expect(instances).toHaveLength(2))
    expect(instances[0]!.destroyed).toBe(true)
  })

  it("destroys the player on unmount", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { unmount } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    unmount()
    expect(instances[0]!.destroyed).toBe(true)
  })
})

describe("the snapshot the console seam reads", () => {
  it("reports the pipeline, the ceiling and the renditions on offer", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    instances[0]!.emit("hlsManifestParsed")
    const snap = result.current.snapshot()
    expect(snap.pipeline).toBe("hls")
    expect(snap.autoLevelCapping).toBe(2)
    expect(snap.levels).toHaveLength(LEVELS.length)
    expect(snap.levels[5]).toEqual({ height: 2160, codec: "avc1.4D4033", bitrate: 92507195 })
  })
})

// ── What the film speaks (Sam, 2026-08-18) ────────────────────────────────
//
// "It seems though that the video's language randomly changed." It did, and
// this is why: the masters flag no default track, so a player left to choose
// takes the top of an alphabetical list.

describe("the language the film speaks", () => {
  it("asks for English before it fetches anything", () => {
    // Correcting it after the manifest lands works, but you hear the wrong
    // language first — so the preference goes in at construction.
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    return waitFor(() => {
      expect(instances).toHaveLength(1)
      expect(instances[0]!.config.audioPreference).toEqual({ lang: "en" })
    })
  })

  it("asks for the film's chosen language instead, when there is one", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader, audioLanguage: "es-419" }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]!.config.audioPreference).toEqual({ lang: "es-419" })
  })

  it("offers every language except the narration track for blind viewers", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    instances[0]!.emit("hlsAudioTracksUpdated")
    await waitFor(() => expect(result.current.audioTracks.length).toBeGreaterThan(0))
    const names = result.current.audioTracks.map((t) => t.name)
    expect(names).toEqual(["Amharic", "English", "Spanish (Latin America)"])
  })

  it("switches the player to English rather than the top of the list", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    instances[0]!.emit("hlsAudioTracksUpdated")
    await waitFor(() => expect(instances[0]!.audioTrack).toBe(16))
  })

  it("follows a change of language without rebuilding the player", async () => {
    // Choosing a language mid-film must not tear the picture down and start it
    // again from the beginning.
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { rerender } = renderHook(
      ({ lang }: { lang: string | null }) => useHlsVideo(ref, HLS_SRC, { loader, audioLanguage: lang }),
      { initialProps: { lang: null as string | null } },
    )
    await waitFor(() => expect(instances).toHaveLength(1))
    instances[0]!.emit("hlsAudioTracksUpdated")
    await waitFor(() => expect(instances[0]!.audioTrack).toBe(16))
    rerender({ lang: "es-419" })
    await waitFor(() => expect(instances[0]!.audioTrack).toBe(50))
    expect(instances).toHaveLength(1)
    expect(instances[0]!.destroyed).toBe(false)
  })

  it("reports what is sounding", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader, audioLanguage: "es-419" }))
    await waitFor(() => expect(instances).toHaveLength(1))
    instances[0]!.emit("hlsAudioTracksUpdated")
    await waitFor(() => expect(result.current.activeAudioLang).toBe("es-419"))
    expect(result.current.snapshot().audioLang).toBe("es-419")
  })

  it("falls back to English for a film that lacks the chosen language", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader, audioLanguage: "cy-GB" }))
    await waitFor(() => expect(instances).toHaveLength(1))
    instances[0]!.emit("hlsAudioTracksUpdated")
    await waitFor(() => expect(result.current.activeAudioLang).toBe("en"))
  })

  it("keeps the choice when the browser takes the film back", async () => {
    // The stall ladder's last rung hands the address to the browser's own
    // player. Reverting the language there would be the original bug again.
    const { video, ref } = elementRef()
    const tracks = [
      { id: "1", label: "Amharic", language: "am-ET", enabled: true },
      { id: "2", label: "English", language: "en", enabled: false },
    ]
    Object.defineProperty(video, "audioTracks", {
      configurable: true,
      value: Object.assign(tracks, {
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    })
    const { loader } = makeFakeHls({ supported: false })
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(result.current.pipeline).toBe("native"))
    await waitFor(() => expect(tracks[1]!.enabled).toBe(true))
    expect(tracks[0]!.enabled).toBe(false)
  })
})

// ── AQU-2273: a paused film loads a few seconds, not 35–50 MB ──────────────

describe("how far ahead the Film panel loads", () => {
  type Conn = EventTarget & { saveData?: boolean; effectiveType?: string }
  let conn: Conn | null = null

  beforeEach(() => {
    localStorage.clear()
    resetSaveDataForTests()
    conn = null
    Object.defineProperty(navigator, "connection", { configurable: true, get: () => conn ?? undefined })
  })
  afterEach(() => {
    delete (navigator as unknown as { connection?: unknown }).connection
    resetSaveDataForTests()
  })

  const ahead = (hls: { config: Record<string, unknown> }) => [hls.config.maxBufferLength, hls.config.maxMaxBufferLength]

  it("loads only a few seconds ahead of a film opened and left paused, from the very first fetch", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]!.bufferAtLoad).toEqual({ maxBufferLength: 8, maxMaxBufferLength: 8 })
  })

  it("goes back to the library's buffering on play and narrows again on pause, on the same player", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    const hls = instances[0]!
    act(() => void video.play())
    expect(ahead(hls)).toEqual([30, 600])
    act(() => video.pause())
    expect(ahead(hls)).toEqual([8, 8])
    act(() => void video.play())
    expect(ahead(hls)).toEqual([30, 600])
    expect(instances).toHaveLength(1)
    expect(hls.destroyed).toBe(false)
  })

  it("keeps a cut the library made itself after a full buffer", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    const hls = instances[0]!
    act(() => void video.play())
    hls.config.maxMaxBufferLength = 300
    act(() => video.pause())
    act(() => void video.play())
    expect(ahead(hls)).toEqual([30, 300])
  })

  it("keeps the library's buffering while playing on a slow link, which needs more in hand, not less", async () => {
    conn = Object.assign(new EventTarget(), { effectiveType: "3g" })
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    act(() => void video.play())
    expect(ahead(instances[0]!)).toEqual([30, 600])
  })

  it("follows the browser's Save data hint as it changes, without rebuilding the player", async () => {
    conn = Object.assign(new EventTarget(), { effectiveType: "4g" })
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    act(() => void video.play())
    expect(ahead(instances[0]!)).toEqual([30, 600])
    act(() => {
      conn!.saveData = true
      conn!.dispatchEvent(new Event("change"))
    })
    expect(ahead(instances[0]!)).toEqual([30, 30])
    act(() => {
      conn!.saveData = false
      conn!.dispatchEvent(new Event("change"))
    })
    expect(ahead(instances[0]!)).toEqual([30, 600])
    expect(instances).toHaveLength(1)
  })

  it("follows the app's Save data switch (Safari says nothing itself)", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    act(() => void video.play())
    expect(ahead(instances[0]!)).toEqual([30, 600])
    act(() => setSaveData(true))
    expect(ahead(instances[0]!)).toEqual([30, 30])
  })

  it("leaves a frame grabber's own buffer alone through play and pause", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader, bufferSec: 0.25 }))
    await waitFor(() => expect(instances).toHaveLength(1))
    act(() => void video.play())
    act(() => video.pause())
    expect(ahead(instances[0]!)).toEqual([0.25, 0.25])
  })

  it("sets the window before the first segment is asked for", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    const calls = instances[0]!.calls
    expect(calls.indexOf("set maxMaxBufferLength=8")).toBeGreaterThanOrEqual(0)
    expect(calls.indexOf("set maxMaxBufferLength=8")).toBeLessThan(calls.indexOf("loadSource"))
  })

  it("holds a whole segment plus two seconds once the playlist says how long they are", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    act(() => instances[0]!.emit("hlsLevelLoaded", { details: { targetduration: 10 } }))
    expect(ahead(instances[0]!)).toEqual([12, 12])
    act(() => instances[0]!.emit("hlsLevelLoaded", { details: { targetduration: 4 } }))
    expect(ahead(instances[0]!)).toEqual([8, 8])
  })

  const fire = (video: HTMLVideoElement, ...types: string[]) =>
    act(() => { for (const t of types) video.dispatchEvent(new Event(t)) })

  it("lets a film that ran dry load ahead while paused, so a weak link can build a head start", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    const now = vi.spyOn(performance, "now").mockReturnValue(0)
    act(() => void video.play())
    // Two waits of 0.6 s: short ones, as on a link just under the film's rate.
    fire(video, "playing", "waiting")
    now.mockReturnValue(600)
    fire(video, "playing", "waiting")
    now.mockReturnValue(1200)
    act(() => video.pause())
    expect(ahead(instances[0]!)).toEqual([30, 600])
  })

  it("does not take a wait of a few hundredths for running dry", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    const now = vi.spyOn(performance, "now").mockReturnValue(0)
    act(() => void video.play())
    fire(video, "playing", "waiting")
    now.mockReturnValue(70)
    fire(video, "playing")
    act(() => video.pause())
    expect(ahead(instances[0]!)).toEqual([8, 8])
  })

  it("keeps counting a wait while the film is jumped forward to catch up with a recording", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    const now = vi.spyOn(performance, "now").mockReturnValue(0)
    act(() => void video.play())
    fire(video, "playing", "waiting")
    now.mockReturnValue(900)
    fire(video, "seeking", "waiting")
    now.mockReturnValue(3000)
    act(() => video.pause())
    expect(ahead(instances[0]!)).toEqual([30, 600])
  })

  it("counts a wait after a jump Safari never says \"playing\" for, and keeps it over a rebuild", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { rerender } = renderHook(({ k }) => useHlsVideo(ref, HLS_SRC, { loader, attachKey: k }), { initialProps: { k: 0 } })
    await waitFor(() => expect(instances).toHaveLength(1))
    const now = vi.spyOn(performance, "now").mockReturnValue(0)
    act(() => void video.play())
    fire(video, "seeking", "seeked", "timeupdate", "waiting")
    now.mockReturnValue(3000)
    act(() => video.pause())
    expect(ahead(instances[0]!)).toEqual([30, 600])
    rerender({ k: 1 })
    await waitFor(() => expect(instances).toHaveLength(2))
    expect(ahead(instances[1]!)).toEqual([30, 600])
  })

  it("does not take the wait after Play, or after a jump, for running dry", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    // The order a browser sends them in; happy-dom's play() says "playing" at once.
    const paused = vi.spyOn(video, "paused", "get").mockReturnValue(false)
    const now = vi.spyOn(performance, "now").mockReturnValue(0)
    fire(video, "play", "waiting")
    now.mockReturnValue(5000)
    fire(video, "playing", "seeking", "waiting")
    now.mockReturnValue(10_000)
    fire(video, "playing")
    expect(ahead(instances[0]!)).toEqual([30, 600])
    paused.mockReturnValue(true)
    fire(video, "pause")
    expect(ahead(instances[0]!)).toEqual([8, 8])
  })

  it("narrows when a decoder rebuild leaves the film paused without saying so", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    act(() => void video.play())
    expect(ahead(instances[0]!)).toEqual([30, 600])
    vi.spyOn(video, "paused", "get").mockReturnValue(true)
    fire(video, "emptied")
    expect(ahead(instances[0]!)).toEqual([8, 8])
  })

  it("stops listening when the player goes: on unmount and when the film changes", async () => {
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { rerender, unmount } = renderHook(({ src }) => useHlsVideo(ref, src, { loader }), {
      initialProps: { src: HLS_SRC },
    })
    await waitFor(() => expect(instances).toHaveLength(1))
    rerender({ src: "https://cdn.thechosen.media/videos/other/master.m3u8" })
    await waitFor(() => expect(instances).toHaveLength(2))
    const first = instances[0]!.calls.length
    act(() => void video.play())
    expect(instances[0]!.calls.length).toBe(first)
    expect(ahead(instances[1]!)).toEqual([30, 600])
    act(() => video.pause())
    unmount()
    const second = instances[1]!.calls.length
    act(() => void video.play())
    expect(instances[1]!.calls.length).toBe(second)
    expect(instances[0]!.calls.length).toBe(first)
  })

  it("the recording screen keeps the library's buffering, paused or with Save data on", async () => {
    conn = Object.assign(new EventTarget(), { saveData: true })
    const { ref, video } = elementRef()
    const { loader, instances } = makeFakeHls()
    renderHook(() => useHlsVideo(ref, HLS_SRC, { loader, narrowBuffer: false }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0]!.bufferAtLoad).toEqual({ maxBufferLength: 30, maxMaxBufferLength: 600 })
    act(() => void video.play())
    expect(ahead(instances[0]!)).toEqual([30, 600])
  })

  it("reports how far ahead it is loading", async () => {
    const { ref } = elementRef()
    const { loader, instances } = makeFakeHls()
    const { result } = renderHook(() => useHlsVideo(ref, HLS_SRC, { loader }))
    await waitFor(() => expect(instances).toHaveLength(1))
    expect(result.current.snapshot().forwardBufferSec).toBe(8)
  })
})
