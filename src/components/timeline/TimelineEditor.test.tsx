import { useState } from "react"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { expectClickNote, expectDisabledNote, expectTooltip, renderWithTooltips } from "@/test-utils/tooltip"
import { toast } from "@/components/ui/toast"
import { TimelineEditor } from "./TimelineEditor"
import * as history from "@/lib/history/history"
import { MediaTopBar } from "./MediaTopBar"
import type { CellData } from "@/hooks/useCells"
import type { QueueState, QueueProgress } from "@/lib/audio/play-queue"
import { selectQueueForFile, selectQueueStateForFile } from "@/lib/audio/queue-scope"
import { sourceClipAudioForCell } from "@/lib/audio/track-audio"
import { resetVideoDurationsForTests, setVideoDurationSec } from "@/lib/timeline/video-duration"
import { deriveTracksForFile } from "@/lib/timeline/tracks"
import { applyFilmSoundDb, getFilmSoundDb } from "@/lib/audio/track-volume"
import { slotAudible, sourceHeard } from "@/lib/timeline/track-slots"
import { buildCueLinkIndex } from "@/lib/sync/cell-links-read"
import { ZOOM_DEFAULT, ZOOM_MAX } from "@/lib/timeline/scale"
import { getSkipSilentLinesPref, resetSkipSilentLinesPrefCacheForTests } from "@/lib/store/skip-silent-lines-pref"
import { resetPersonPrefCachesForTests } from "@/lib/prefs/person-prefs"
import { timelineFollowPlayheadPref, timelineSnapPref } from "@/lib/prefs/person-pref-list"
import {
  FOLDER_ENTER_DWELL_MS,
  FOLDER_EXIT_DWELL_MS,
  TRACK_DRAG_ACTIVATION_DISTANCE,
  TRACK_ORDER_SAVE_QUIET_MS,
  TRACK_RELEASE_SETTLE_MS,
} from "@/components/timeline/track-gutter-dnd"

/**
 * Media redesign, layout: the timeline's settings (snap, follow, original
 * quality, track names, zoom, row height) live in its corner ⋯, directly
 * (Sam, Oct 27: no submenu). Finds the control, opening the menu if need be.
 */
function trackBox(top: number, height: number, left = 0, width = 240): DOMRect {
  return {
    x: left, y: top, top, left, width, height,
    right: left + width, bottom: top + height,
    toJSON() { return {} },
  } as DOMRect
}

/** happy-dom reports every rect as empty, and the sidebar's collision decides the drop from those rects. */
function layoutTrackSlots() {
  const slots = [...document.querySelectorAll<HTMLElement>("[data-reorderable]")]
  const topLevel = slots.filter((slot) => !slot.parentElement?.closest("[data-reorderable]"))
  let top = 0
  for (const slot of topLevel) {
    const nested = [...slot.querySelectorAll<HTMLElement>("[data-reorderable]")]
    let inner = top + 40
    for (const child of nested) {
      const childTop = inner
      child.getBoundingClientRect = () => trackBox(childTop, 40)
      inner += 40
    }
    const slotTop = top
    const height = inner - top
    slot.getBoundingClientRect = () => trackBox(slotTop, height)
    top = inner
  }
  for (const frame of document.querySelectorAll<HTMLElement>("[data-reorder-group]")) {
    const nested = [...frame.querySelectorAll<HTMLElement>("[data-reorderable]")]
    if (nested.length === 0) continue
    const first = nested[0].getBoundingClientRect()
    const last = nested[nested.length - 1].getBoundingClientRect()
    frame.getBoundingClientRect = () => trackBox(first.top, last.bottom - first.top, first.left, first.width)
  }
}

function trackPointer(x: number, y: number, buttons = 1) {
  return {
    clientX: x,
    clientY: y,
    button: 0,
    buttons,
    isPrimary: true,
    pointerId: 1,
    pointerType: "mouse" as const,
  }
}

function trackRowNamed(name: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>("[data-tl-track-row]")].find((el) => el.textContent?.includes(name))
  if (!row) throw new Error(`no track row named ${name}`)
  return row
}

function trackSlot(name: string): HTMLElement {
  const slot = trackRowNamed(name).closest("[data-reorderable]")
  if (!(slot instanceof HTMLElement)) throw new Error(`no reorder slot for ${name}`)
  return slot
}

/** A press off the track rows saves every held drop at once. */
function saveHeldDrops() {
  fireEvent.pointerDown(document.body)
}

function translatedY(transform: string): number {
  const match = /translate3d\([^,]+,\s*(-?\d+(?:\.\d+)?)px/.exec(transform)
    ?? /translateY\((-?\d+(?:\.\d+)?)px\)/.exec(transform)
  return match ? Number(match[1]) : 0
}

/** Let go, and wait out the settle and the quiet a same-list drop saves after. */
function releaseTrackDrag(x: number, y: number) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  try {
    fireEvent.pointerUp(document, trackPointer(x, y, 0))
    act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS + TRACK_ORDER_SAVE_QUIET_MS) })
  } finally {
    vi.useRealTimers()
  }
}

/** Drag `from` onto `to` from the row itself, the way a pointer does. */
function dragTrackOnto(from: string, to: string) {
  layoutTrackSlots()
  const row = trackRowNamed(from)
  const host = trackSlot(from).getBoundingClientRect()
  const start = { x: host.left + host.width / 2, y: host.top + 12 }
  fireEvent.pointerDown(row, trackPointer(start.x, start.y))
  const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
  fireEvent.pointerMove(document, nudged)
  fireEvent.pointerMove(document, nudged)
  const dest = trackSlot(to).getBoundingClientRect()
  const point = trackPointer(dest.left + dest.width / 2, dest.top + 8)
  fireEvent.pointerMove(document, point)
  releaseTrackDrag(point.clientX, point.clientY)
}

// dnd-kit swallows the click that follows a drag by stopping it on `document`
// for 50ms (a setTimeout cleared on pointerup). The listener outlives the
// component, and the next test's clicks run before that timer. Only wait when
// a probe click is actually swallowed.
afterEach(async () => {
  const probe = document.createElement("button")
  document.body.appendChild(probe)
  let reached = false
  probe.addEventListener("click", () => { reached = true })
  probe.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
  probe.remove()
  if (reached) return
  await act(async () => { await new Promise((r) => setTimeout(r, 60)) })
})

function inTimelineSettings<T>(find: () => T): T {
  try {
    return find()
  } catch {
    fireEvent.click(screen.getByTestId("dock-more-tl"))
    return find()
  }
}

// AQU-646: the editor subscribes to the play-queue (read-only) for playhead
// tracking. Mock the two hooks with mutable stubs so tests can simulate
// playback without any Audio element.
// AQU-646: the output latency the editor sees. Zero by default, so every test
// in this file behaves exactly as it did before compensation existed; the
// compensation block below dials it up to prove the shift actually applies.
let mockOutputLatencySec = 0
vi.mock("./useOutputLatency", () => ({ useOutputLatency: () => mockOutputLatencySec }))

/** How many times a subtitle/text lane has drawn: the cost a reorder must not pay. */
const laneDraws = vi.hoisted(() => ({ count: 0 }))
vi.mock("./TimelineLane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./TimelineLane")>()
  const { createElement } = await import("react")
  return {
    ...actual,
    TimelineLane: (props: Parameters<typeof actual.TimelineLane>[0]) => {
      laneDraws.count += 1
      return createElement(actual.TimelineLane, props)
    },
  }
})

const progressTicks = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    version: 0,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    publish() {
      progressTicks.version += 1
      for (const listener of listeners) listener()
    },
  }
})
let mockQueueState: QueueState = { kind: "idle" }
let mockProgress: QueueProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
// Round 5: the speaker buttons push audibility straight into the queue.
let lastAudibility: { source: boolean; target: boolean; bySlot?: Record<string, boolean>; solo?: string[]; drawn?: string[] } | null = null
// Stage 2: audibility is a STORE now — lib/audio/audibility merges every toggle
// against `getQueueAudibility()` rather than against component state, precisely
// so the editor's button and the video pane's cannot clobber each other. So the
// stub has to BE a store (value + getter + subscription), not just a recorder;
// a stub that only remembered the last write would let the editor's button read
// a stale value and the clobbering bug back in through the test suite.
// It carries `bySlot` THROUGH, which is not incidental: an added track's
// speaker addresses its own slot in that map, so a store that flattened it away
// would make every per-track mute read back as "audible" inside this suite —
// the same blindness that let stage 6A's bug reach Sam.
const audibilityStore = vi.hoisted(() => {
  let value: { source: boolean; target: boolean; bySlot?: Record<string, boolean>; solo?: string[]; drawn?: string[] } = {
    source: true,
    target: true,
  }
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next: { source: boolean; target: boolean; bySlot?: Record<string, boolean>; solo?: string[]; drawn?: string[] }) => {
      value = {
        source: next.source,
        target: next.target,
        ...(next.bySlot ? { bySlot: { ...next.bySlot } } : {}),
        // AQU-2664: solo rides the same store, as in the real one.
        ...(next.solo && next.solo.length > 0 ? { solo: [...next.solo] } : {}),
        ...(next.drawn ? { drawn: [...next.drawn] } : {}),
      }
      for (const l of listeners) l()
    },
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => void listeners.delete(l)
    },
  }
})
// Decision 2026-08-05: chips badge definitively-missing dubs.
const mockMissingCells: ReadonlySet<string> = new Set()
vi.mock("@/lib/audio/play-queue", async () => {
  // Subscribed with React's own hook, exactly as the real one is.
  const { useSyncExternalStore } = await import("react")
  return {
    useQueueState: () => mockQueueState,
    useQueueProgress: () => mockProgress,
    // Uses the REAL scoping rule (a side-effect-free module) so this stub cannot
    // drift from the guard that keeps one file's queue out of another's timeline.
    // Subscribed to `progressTicks`, so a test can publish a tick the way the
    // real queue does — to its subscribers alone, not by re-rendering the editor.
    useQueueForFile: (cellIds: ReadonlySet<string>) => {
      useSyncExternalStore(progressTicks.subscribe, () => progressTicks.version)
      return selectQueueForFile(mockQueueState, mockProgress, cellIds)
    },
    useQueueStateForFile: (cellIds: ReadonlySet<string>) =>
      selectQueueStateForFile(mockQueueState, cellIds),
    useQueueStateValue: <T,>(select: (state: QueueState) => T) =>
      useSyncExternalStore(progressTicks.subscribe, () => select(mockQueueState)),
    useMissingClipTakes: () => mockMissingCells,
    MISSING_AUDIO_MESSAGE: "This clip's audio is missing.",
    // 2026-08-11: the editor gates its clock write on this. Built over the REAL
    // sourceClipAudioForCell (side-effect-free) for the same reason as
    // selectQueueForFile above — the part that decides whether a position is a
    // file position cannot be allowed to drift from the real rule.
    queueClockIsFileTime: (cell: CellData | undefined | null) =>
      cell?.medium === "media" && sourceClipAudioForCell(cell) != null,
    setQueueAudibility: (a: { source: boolean; target: boolean; bySlot?: Record<string, boolean>; solo?: string[]; drawn?: string[] }) => {
      lastAudibility = a
      audibilityStore.set(a)
    },
    getQueueAudibility: () => audibilityStore.get(),
    useQueueAudibility: () =>
      useSyncExternalStore(audibilityStore.subscribe, audibilityStore.get, audibilityStore.get),
  }
})
// Round 7: the editor claims the app-wide audio shortcut while mounted.
const pushOverride = vi.fn()
const releaseOverride = vi.fn()
// SUB-52: the override is an ownership STACK now — the timeline stands down
// whenever something (the recording modal) has claimed on top of it. The mock
// mirrors that so the transport tests exercise the real guard.
const topOwner = vi.hoisted(() => ({ value: 1 as number | null }))
vi.mock("@/lib/audio/audio-coordinator", () => ({
  pushAudioShortcutOverride: () => {
    pushOverride()
    return Object.assign(releaseOverride, { owner: 1 })
  },
  isTopAudioShortcutOwner: (owner: number) => topOwner.value === owner,
  isInEditableContext: (target: EventTarget | null) => {
    const el = target as HTMLElement | null
    return Boolean(el && typeof el.tagName === "string" && (el.tagName === "INPUT" || el.tagName === "TEXTAREA"))
  },
}))
const cell = (o: Partial<CellData>): CellData =>
  ({ fileId: "f1", original: "", translated: "", ...o }) as unknown as CellData

/** Arm linking mode. It used to be its own toolbar button; since 2026-08-18 it
 *  is an item in the Check menu, which importing and reviewing no longer share. */
function armLinking() {
  fireEvent.click(screen.getByTestId("tl-check-menu"))
  fireEvent.click(screen.getByText("Check links"))
}

describe("TimelineEditor", () => {
  // The timeline is the innermost shortcut claimant unless a test says otherwise.
  beforeEach(() => { topOwner.value = 1 })

  it("renders subtitle + dialogue lanes and an untimed chip; selecting a card fills the chip strip", () => {
    render(
      <TimelineEditor
        fileId="f1"
        coreMediaUrl={null}
        editable
        cells={[
          cell({ id: "s1", original: "Sub line", medium: "text", startTime: 0, endTime: 2 }),
          cell({ id: "d1", original: "Dia line", medium: "media", startTime: 1, endTime: 4 }),
          cell({ id: "u1", original: "Untimed line", medium: "text" }), // no timing
        ]}
        onRetimeSubtitle={() => {}}
       
      />,
    )
    expect(document.querySelector('[data-variant="subtitle"]')).toBeTruthy()
    expect(document.querySelector('[data-variant="dialogue"]')).toBeTruthy()
    expect(screen.getByTestId("tl-untimed-u1")).toBeInTheDocument()

    // The chip strip is empty until something is selected.
    expect(screen.getByTestId("tl-detail-empty")).toBeInTheDocument()
    fireEvent.click(screen.getByTestId("tl-card-d1"))
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "d1")
  })

  it("zoom-in widens the cards", () => {
    // Hermetic: zoom persists per file — under a persistent localStorage
    // (NODE_OPTIONS --localstorage-file) each run would ratchet 1.3× until
    // ZOOM_MAX and the assertion goes flat.
    localStorage.removeItem("aquilla:timelineZoom:zoomfile")
    render(
      <TimelineEditor
        fileId="zoomfile"
        coreMediaUrl={null}
        editable
        cells={[cell({ id: "d1", original: "x", medium: "media", startTime: 0, endTime: 2 })]}
        onRetimeSubtitle={() => {}}
       
      />,
    )
    const before = parseFloat(screen.getByTestId("tl-card-d1").style.width)
    fireEvent.click(inTimelineSettings(() => screen.getByLabelText("Zoom in")))
    const after = parseFloat(screen.getByTestId("tl-card-d1").style.width)
    expect(after).toBeGreaterThan(before)
  })

  // ── SUB-12: ⌘/ctrl-wheel zoom on the scroll container ─────────────────────

  it("ctrl+wheel zooms in/out and clamps; plain wheel does not zoom", async () => {
    render(
      <TimelineEditor
        fileId="wheelfile"
        coreMediaUrl={null}
        editable
        cells={[cell({ id: "d1", original: "x", medium: "media", startTime: 0, endTime: 2 })]}
        onRetimeSubtitle={() => {}}
       
      />,
    )
    const scroll = screen.getByTestId("tl-scroll")
    const width = () => parseFloat(screen.getByTestId("tl-card-d1").style.width)
    // happy-dom's synthesized WheelEvent doesn't carry modifier keys, so build
    // the event by hand — same shape the native listener sees in a browser.
    const sendWheel = (init: { deltaY: number; ctrlKey?: boolean; metaKey?: boolean }) => {
      const ev = new Event("wheel", { bubbles: true, cancelable: true })
      Object.assign(ev, { clientX: 0, ...init })
      fireEvent(scroll, ev)
    }

    const before = width()
    // Plain wheel: scroll, not zoom.
    sendWheel({ deltaY: -100 })
    expect(width()).toBe(before)

    // ctrl+wheel up = zoom in (cards widen). The zoom eases toward its target
    // over rAF frames, so assertions wait for the glide to make progress.
    sendWheel({ deltaY: -100, ctrlKey: true })
    const zoomedIn = width()
    expect(zoomedIn).toBeGreaterThan(before)

    // ctrl+wheel down = zoom out (applied by the glide loop).
    sendWheel({ deltaY: 100, ctrlKey: true })
    await waitFor(() => expect(width()).toBeLessThan(zoomedIn))

    // Clamp: hammering zoom-out bottoms out at ZOOM_MIN instead of vanishing.
    for (let i = 0; i < 40; i++) sendWheel({ deltaY: 100, ctrlKey: true })
    await waitFor(() => expect(width()).toBeGreaterThan(0))
  })

  it("⌘ + scroll zooms the rows, and leaves the seconds alone", async () => {
    // 2026-08-13. A SCROLL, not a pinch: macOS synthesizes a pinch as a
    // ctrlKey wheel and drops every other modifier, so ⌘ + pinch is
    // indistinguishable from a bare pinch and no modifier+pinch binding is
    // implementable at all. A real two-finger scroll reports its modifiers.
    // Its own render because the horizontal zoom eases over rAF frames, so a
    // width read taken while the test above is still gliding is a race.
    localStorage.removeItem("aquilla:timelineRowHeight:metafile")
    render(
      <TimelineEditor
        fileId="metafile"
        coreMediaUrl={null}
        editable
        cells={[cell({ id: "d1", original: "x", medium: "media", startTime: 0, endTime: 2 })]}
        onRetimeSubtitle={() => {}}
      />,
    )
    const scroll = screen.getByTestId("tl-scroll")
    const rowH = () => screen.getByTestId("tl-editor").style.getPropertyValue("--tl-row-h")
    const width = () => parseFloat(screen.getByTestId("tl-card-d1").style.width)
    const sendWheel = (init: { deltaY: number; ctrlKey?: boolean; metaKey?: boolean }) => {
      const ev = new Event("wheel", { bubbles: true, cancelable: true })
      Object.assign(ev, { clientX: 0, ...init })
      fireEvent(scroll, ev)
    }

    const rowsBefore = rowH()
    const widthBefore = width()
    // metaKey WITHOUT ctrlKey — the shape a real ⌘ + two-finger scroll has.
    sendWheel({ deltaY: 100, metaKey: true })
    await waitFor(() => expect(rowH()).not.toBe(rowsBefore))
    expect(width()).toBe(widthBefore)
  })

  it("no longer renders the video itself — the pane beside the table owns it", () => {
    // AQU-646: the old preview band lived here, wrote the same clock the queue
    // wrote, and played its own soundtrack over the dub. It is now MediaVideoPane,
    // mounted next to the text table. A linked url must add nothing here.
    render(
      <TimelineEditor
        fileId="f2"
        coreMediaUrl="https://cdn/v.mp4"
        editable
        cells={[]}
        onRetimeSubtitle={() => {}}
      />,
    )
    expect(screen.queryByTestId("tl-video")).toBeNull()
    // AQU-2253: the one <video> left is the film track's frame grabber — muted,
    // hidden, only ever seeked, so it plays nothing and drives no clock.
    const videos = Array.from(document.querySelectorAll("video"))
    expect(videos.every((v) => v.getAttribute("data-testid") === "tl-film-grabber" && v.muted)).toBe(true)
  })

  it("offers the film row in Sources, with its state, and disables it below contributor", () => {
    const onRequestLinkVideo = vi.fn()
    const { rerender } = render(
      <TimelineEditor
        fileId="f2"
        coreMediaUrl={null}
        editable
        cells={[]}
        onRetimeSubtitle={() => {}}
        onRequestLinkVideo={onRequestLinkVideo}
      />,
    )
    // REWRITTEN 2026-08-15: the standalone Link-video button folded into the
    // Sources menu, along with the audio-VTT and character imports — all three
    // attach material to the file already open, as distinct from Import, which
    // mints a new one. The row carries the file's STATE, which is the gain: a
    // button label had to choose between "Link" and "Change" and told you
    // nothing about audio cues or characters at all.
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    const film = screen.getByRole("menuitem", { name: /Film/ })
    expect(film).toHaveTextContent("not linked")
    fireEvent.click(film)
    expect(onRequestLinkVideo).toHaveBeenCalledTimes(1)

    rerender(
      <TimelineEditor
        fileId="f2"
        coreMediaUrl="https://cdn/v.mp4"
        editable
        cells={[]}
        onRetimeSubtitle={() => {}}
        onRequestLinkVideo={onRequestLinkVideo}
        canLinkVideo={false}
        // A second, usable row keeps the menu on screen — without one it now
        // hides entirely (see "the Sources menu disappears when nothing in it
        // is yours" below). Permission is still per ROW, not per button.
        onRequestImportCharacters={() => {}}
        canImportCharacters
      />,
    )
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    const gated = screen.getByRole("menuitem", { name: /Film/ })
    expect(gated).toHaveTextContent("linked")
    expect(gated).toHaveAttribute("data-disabled")
    // …and the row they CAN use is not greyed out beside it.
    expect(screen.getByRole("menuitem", { name: /Characters/ })).not.toHaveAttribute("data-disabled")
  })

  // 2026-12-03: people could not find the Film row behind the icon-only
  // Sources button, so a file with no film says "Link film" in the bar.
  it("shows a labelled Link film button only while the file has no film and the user may link one", () => {
    const onRequestLinkVideo = vi.fn()
    const props = { fileId: "f2", editable: true, cells: [], onRetimeSubtitle: () => {}, onRequestLinkVideo }
    const { rerender } = render(<TimelineEditor {...props} coreMediaUrl={null} />)
    const button = screen.getByTestId("tl-link-film")
    expect(button).toHaveTextContent("Link film")
    fireEvent.click(button)
    expect(onRequestLinkVideo).toHaveBeenCalledTimes(1)

    // Already linked: Change lives in Sources, the bar stays lean.
    rerender(<TimelineEditor {...props} coreMediaUrl="https://cdn/v.mp4" />)
    expect(screen.queryByTestId("tl-link-film")).toBeNull()
    // Not theirs to link: no button that cannot do anything.
    rerender(<TimelineEditor {...props} coreMediaUrl={null} canLinkVideo={false} />)
    expect(screen.queryByTestId("tl-link-film")).toBeNull()
    // The project hides film and sources (a book project): neither shows.
    rerender(<TimelineEditor {...props} coreMediaUrl={null} showSources={false} />)
    expect(screen.queryByTestId("tl-link-film")).toBeNull()
  })

  // ── AQU-646: playhead follows the audio queue; clicks navigate playback ──

  // The shared imported clip, seeded with the FILE id — that seeding is what
  // makes the queue's progress a FILE position (sourceClipAudioForCell). Real
  // imported media always carries it; without it these cells were a media file
  // that had somehow lost its audio, and the playhead assertions below were
  // passing on a case that cannot occur.
  const SOURCE_CLIP = "audio-f1-1690000000-shared.mp3"
  const withClip = (o: Partial<CellData>): CellData =>
    cell({ ...o, attachments: { [SOURCE_CLIP]: { type: "audio", url: "frontier-audio://src" } } } as Partial<CellData>)

  const mediaCells = [
    withClip({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 }),
    withClip({ id: "m2", original: "Two", medium: "media", startTime: 10, endTime: 20 }),
  ]

  // AQU-646. The playhead is drawn where the SOUND is, not where the clock is:
  // a media element's currentTime is what has been handed to the audio
  // pipeline, and on Bluetooth the speaker is up to ~200ms behind that. These
  // pin the rule that decides WHEN that shift applies, which is the part that
  // went wrong in the first design.
  describe("output-latency compensation", () => {
    const playheadPx = () => parseFloat(screen.getByTestId("tl-playhead").style.left)

    function playing(at: number) {
      mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
      mockProgress = { currentTime: at, duration: 20, rate: 1, volume: 1, programmeClock: false }
    }
    function coldGate(at: number) {
      // A verse whose audio has not arrived yet. `transportPlaying` goes FALSE
      // here even though the transport has not stopped — which is exactly the
      // trap: gating compensation on that flag would switch it off mid-run.
      mockQueueState = { kind: "loading", cellIndex: 1, cellId: "m2" }
      mockProgress = { currentTime: at, duration: 20, rate: 1, volume: 1, programmeClock: false }
    }
    const reset = () => {
      mockQueueState = { kind: "idle" }
      mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
      mockOutputLatencySec = 0
    }

    it("does not flicker across a cold verse gate", () => {
      // THE REGRESSION TEST FOR THE FLAW THE PLAN HAD. Compensation is a latch
      // armed when playback starts, not a gate on the sounding flag, so a gate
      // must not move the head at all. If someone re-gates it on
      // `transportPlaying`, the head jumps forward into the gate and this fails.
      mockOutputLatencySec = 0.178 // a Bluetooth-sized delay
      playing(12)
      try {
        const { rerender } = render(
          <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
        )
        const before = playheadPx()

        coldGate(12)
        rerender(
          <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
        )
        const during = playheadPx()

        playing(12)
        rerender(
          <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
        )
        const after = playheadPx()

        // The shift really is applied — otherwise this test would pass on a
        // build that compensates by nothing at all, and prove nothing.
        expect(before).toBeCloseTo((12 - 0.178) * 38, 0)
        expect(during).toBeCloseTo(before, 1)
        expect(after).toBeCloseTo(before, 1)
      } finally {
        reset()
      }
    })

    it("compensates by nothing when the platform cannot measure the latency", () => {
      // happy-dom has no AudioContext, so the store reads 0 and the head sits
      // exactly on the clock. This is also WHY the exact-pixel test below can
      // assert 12 * 38 while playing — see output-latency.test.ts, which pins
      // the same invariant from the other side.
      playing(12)
      try {
        render(
          <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
        )
        expect(playheadPx()).toBeCloseTo(12 * 38, 0)
      } finally {
        reset()
      }
    })
  })

  // The queue publishes ~4×/sec while it plays. When the editor read those
  // seconds itself, every tick redrew every lane, and playback stuttered.
  it("moves the playhead on a progress tick, and on to the next line, without redrawing the lanes", () => {
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "m1" }
    mockProgress = { currentTime: 6, duration: 20, rate: 1, volume: 1, programmeClock: false }
    try {
      render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      const drawsBefore = laneDraws.count
      expect(drawsBefore).toBeGreaterThan(0)
      act(() => {
        mockProgress = { ...mockProgress, currentTime: 8 }
        progressTicks.publish()
      })
      expect(parseFloat(screen.getByTestId("tl-playhead").style.left)).toBeCloseTo(8 * 38, 0)
      // Playback crosses into the next line: the readout follows it, and the
      // lanes are not drawn again for it.
      act(() => {
        mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
        mockProgress = { ...mockProgress, currentTime: 12 }
        progressTicks.publish()
      })
      expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
      expect(laneDraws.count).toBe(drawsBefore)
    } finally {
      mockQueueState = { kind: "idle" }
      mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
    }
  })

  it("the playhead tracks queue progress for THIS file's cells", () => {
    mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
    mockProgress = { currentTime: 12, duration: 20, rate: 1, volume: 1, programmeClock: false }
    try {
      render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      const playhead = screen.getByTestId("tl-playhead")
      // 12s at the default 38 px/s zoom.
      expect(parseFloat(playhead.style.left)).toBeCloseTo(12 * 38, 0)
    } finally {
      mockQueueState = { kind: "idle" }
      mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
    }
  })

  // 2026-08-11 regression guard. A take's clock restarts at 0 and means
  // nothing on the file timeline (play-queue says so outright). Writing it into
  // the timeline clock yanked the playhead to the far left the moment anyone
  // played a take from a row's rail — on a file whose cells sit at 10-20s, the
  // playhead jumped to 0 and stayed there.
  it("a take's own clock does NOT move the playhead", () => {
    const takeOnly = [
      cell({
        id: "t1", original: "Take only", medium: "media", startTime: 10, endTime: 20,
        selectedAudioId: "audio-t1-1700000000-take.webm",
        attachments: { "audio-t1-1700000000-take.webm": { type: "audio", url: "frontier-audio://take" } },
      } as Partial<CellData>),
    ]
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "t1" }
    // 3s INTO THE TAKE — not 3s into the file.
    mockProgress = { currentTime: 3, duration: 8, rate: 1, volume: 1, programmeClock: false }
    try {
      render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={takeOnly} onRetimeSubtitle={() => {}} />,
      )
      expect(parseFloat(screen.getByTestId("tl-playhead").style.left)).toBe(0)
    } finally {
      mockQueueState = { kind: "idle" }
      mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
    }
  })

  it("a queue playing ANOTHER file's cells does not move this playhead", () => {
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "other-file-cell" }
    mockProgress = { currentTime: 12, duration: 20, rate: 1, volume: 1, programmeClock: false }
    try {
      render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      expect(parseFloat(screen.getByTestId("tl-playhead").style.left)).toBe(0)
      // …and the strip never fills from a foreign file's queue either.
      expect(screen.getByTestId("tl-detail-empty")).toBeInTheDocument()
    } finally {
      mockQueueState = { kind: "idle" }
      mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
    }
  })

  it("a clean card click seeks playback to the clip start AND fills the chip strip", () => {
    const onSeekToTime = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-card-m2"))
    expect(onSeekToTime).toHaveBeenCalledWith(10)
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
  })

  it("an untimed chip selects but never seeks", () => {
    const onSeekToTime = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[...mediaCells, cell({ id: "u1", original: "Untimed", medium: "text" })]}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-untimed-u1"))
    expect(onSeekToTime).not.toHaveBeenCalled()
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "u1")
  })

  // ── Round 7 (SUB-44): transport keys ──

  it("Space toggles queue playback; typing is never hijacked", () => {
    const onTogglePlay = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onTogglePlay={onTogglePlay}
      />,
    )
    fireEvent.keyDown(document.body, { key: " " })
    expect(onTogglePlay).toHaveBeenCalledTimes(1)
    const input = document.createElement("input")
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: " " })
    expect(onTogglePlay).toHaveBeenCalledTimes(1)
    input.remove()
  })

  it("Space stops toggling playback while something claims it on top (SUB-52)", () => {
    // The recording modal opens ON TOP of the timeline without unmounting it,
    // so one Space press was both starting the recording and starting queue
    // playback underneath. The timeline now stands down while it isn't the
    // innermost claimant.
    const onTogglePlay = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onTogglePlay={onTogglePlay}
      />,
    )
    fireEvent.keyDown(document.body, { key: " " })
    expect(onTogglePlay).toHaveBeenCalledTimes(1)

    topOwner.value = 2 // the modal claims on top
    fireEvent.keyDown(document.body, { key: " " })
    expect(onTogglePlay).toHaveBeenCalledTimes(1) // silence underneath

    topOwner.value = 1 // modal closes, the claim comes back
    fireEvent.keyDown(document.body, { key: " " })
    expect(onTogglePlay).toHaveBeenCalledTimes(2)
  })

  it("Cmd/Ctrl+Enter returns playback to the very beginning", () => {
    const onSeekToTime = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
      />,
    )
    fireEvent.keyDown(document.body, { key: "Enter", metaKey: true })
    expect(onSeekToTime).toHaveBeenCalledWith(0)
  })

  it("claims the app-wide audio shortcut for its lifetime", () => {
    pushOverride.mockClear()
    releaseOverride.mockClear()
    const { unmount } = render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    expect(pushOverride).toHaveBeenCalled()
    unmount()
    expect(releaseOverride).toHaveBeenCalled()
  })

  it("round 6: the snap magnet is on by default, toggles, and persists globally", () => {
    localStorage.removeItem("aquilla:timelineSnap")
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    const item = () => inTimelineSettings(() => screen.getByTestId("tl-snap-toggle"))
    expect(item()).toHaveAttribute("aria-checked", "true")
    fireEvent.click(item())
    expect(item()).toHaveAttribute("aria-checked", "false")
    expect(localStorage.getItem("aquilla:timelineSnap")).toBe("off")
    localStorage.removeItem("aquilla:timelineSnap")
  })

  // AQU-2251 (Sam, Oct 28): a playback setting, on by default.
  it("Skip lines with nothing to play is on by default, toggles, and is remembered on this device", () => {
    localStorage.removeItem("aq.skip-silent-lines.v1")
    resetSkipSilentLinesPrefCacheForTests()
    try {
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}}
          skipSilentLinesApplies={() => true}
        />,
      )
      const item = () => inTimelineSettings(() => screen.getByTestId("tl-skip-silent-toggle"))
      expect(item()).toHaveTextContent("Skip lines with nothing to play")
      expect(item()).toHaveAttribute("aria-checked", "true")
      fireEvent.click(item())
      expect(item()).toHaveAttribute("aria-checked", "false")
      expect(localStorage.getItem("aq.skip-silent-lines.v1")).toBe("off")
      expect(getSkipSilentLinesPref()).toBe(false)
    } finally {
      localStorage.removeItem("aq.skip-silent-lines.v1")
      resetSkipSilentLinesPrefCacheForTests()
    }
  })

  // AQU-2251 (Sam, Oct 29): the row is shown only where it can change
  // something — the workspace works that out from the whole file, under its
  // timing (lib/timeline/silent-lines `skipSilentLinesCanChange`).
  it("Skip lines with nothing to play is shown only where the file has a line with nothing to play", () => {
    const { rerender } = render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    // The ⋯ is open (its quality row is there), and the row is not in it.
    expect(inTimelineSettings(() => screen.getByTestId("tl-quality-toggle"))).toBeInTheDocument()
    expect(screen.queryByTestId("tl-skip-silent-toggle")).toBeNull()
    expect(screen.queryByText("Skip lines with nothing to play")).toBeNull()

    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}}
        skipSilentLinesApplies={() => true}
      />,
    )
    expect(inTimelineSettings(() => screen.getByTestId("tl-skip-silent-toggle"))).toHaveTextContent(
      "Skip lines with nothing to play",
    )
  })

  // Review finding (Oct 29): the answer lays out every chapter of a book, so
  // the workspace worked it out again on every edit. It is asked only when the
  // ⋯ opens.
  it("asks whether Skip lines with nothing to play applies only when the ⋯ opens", () => {
    const applies = vi.fn(() => true)
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}}
        skipSilentLinesApplies={applies}
      />,
    )
    expect(applies).not.toHaveBeenCalled()
    expect(inTimelineSettings(() => screen.getByTestId("tl-skip-silent-toggle"))).toBeInTheDocument()
    expect(applies).toHaveBeenCalled()
  })

  it("Skip lines with nothing to play reads back off after a reload", () => {
    localStorage.setItem("aq.skip-silent-lines.v1", "off")
    resetSkipSilentLinesPrefCacheForTests()
    try {
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}}
          skipSilentLinesApplies={() => true}
        />,
      )
      const item = () => inTimelineSettings(() => screen.getByTestId("tl-skip-silent-toggle"))
      expect(item()).toHaveAttribute("aria-checked", "false")
      fireEvent.click(item())
      expect(item()).toHaveAttribute("aria-checked", "true")
      expect(localStorage.getItem("aq.skip-silent-lines.v1")).toBeNull()
    } finally {
      localStorage.removeItem("aq.skip-silent-lines.v1")
      resetSkipSilentLinesPrefCacheForTests()
    }
  })

  it("renders the follow toggle, pressed by default, and it toggles", () => {
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    const item = () => inTimelineSettings(() => screen.getByTestId("tl-follow-toggle"))
    expect(item()).toHaveTextContent("Follow playhead")
    expect(item()).toHaveAttribute("aria-checked", "true")
    fireEvent.click(item())
    expect(item()).toHaveAttribute("aria-checked", "false")
  })

  // AQU-2264: Follow playhead was a plain useState(true): back on after every
  // reload, and turned back on by every press of play. It is a remembered
  // preference now (it follows the person), and play keeps to it.
  const forgetTimelinePrefs = () => {
    localStorage.removeItem("aq.timeline-follow-playhead.v1")
    localStorage.removeItem("aquilla:timelineSnap")
    resetPersonPrefCachesForTests()
  }
  afterEach(forgetTimelinePrefs)
  // Media redesign, layout: Follow playhead and Snap are checkbox rows in the
  // timeline's corner ⋯ (aria-checked), so each read opens the menu if need be.
  const followItem = () => inTimelineSettings(() => screen.getByTestId("tl-follow-toggle"))
  const snapItem = () => inTimelineSettings(() => screen.getByTestId("tl-snap-toggle"))

  it("remembers Follow playhead turned off, through a reload", () => {
    const { unmount } = render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    fireEvent.click(followItem())
    expect(followItem()).toHaveAttribute("aria-checked", "false")
    unmount()
    resetPersonPrefCachesForTests() // a reload
    render(
      <TimelineEditor fileId="f2" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    expect(followItem()).toHaveAttribute("aria-checked", "false")
  })

  it("keeps Follow playhead off when playback starts, and on again once turned on", () => {
    const view = render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    fireEvent.click(followItem())
    mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
    try {
      view.rerender(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      expect(followItem()).toHaveAttribute("aria-checked", "false")
      fireEvent.click(followItem())
      expect(followItem()).toHaveAttribute("aria-checked", "true")
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })

  it("shows a snap or follow change made elsewhere (Preferences) at once", () => {
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    expect(snapItem()).toHaveAttribute("aria-checked", "true")
    act(() => {
      timelineSnapPref.set(false)
      timelineFollowPlayheadPref.set(false)
    })
    expect(snapItem()).toHaveAttribute("aria-checked", "false")
    expect(followItem()).toHaveAttribute("aria-checked", "false")
  })

  // ── AQU-646 round 3: text→media trace seed + media→text selection mirror ──

  it("initialSelectedCellId fills the chip strip and cues playback at the clip start", () => {
    const onSeekToTime = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}}
        onSeekToTime={onSeekToTime} initialSelectedCellId="m2"
      />,
    )
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
    expect(onSeekToTime).toHaveBeenCalledWith(10)
  })

  it("onSelectedCellChange mirrors the seed on mount and card clicks after", () => {
    const onSelectedCellChange = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}}
        initialSelectedCellId="m1" onSelectedCellChange={onSelectedCellChange}
      />,
    )
    expect(onSelectedCellChange).toHaveBeenCalledWith("m1")
    fireEvent.click(screen.getByTestId("tl-card-m2"))
    expect(onSelectedCellChange).toHaveBeenLastCalledWith("m2")
  })

  // ── Round 5: Source/Target audio tracks + per-track speaker buttons ──

  const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
  const dubbedCells = [
    cell({
      id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10,
      selectedAudioId: SOURCE_ID,
      attachments: { [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" } },
    }),
    cell({
      id: "m2", original: "Two", medium: "media", startTime: 10, endTime: 20,
      selectedAudioId: "audio-m2-1700000000-take.webm",
      attachments: {
        "audio-m2-1700000000-take.webm": { type: "audio", url: "frontier-audio://take" },
        [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
      },
    }),
    cell({
      id: "m3", original: "Three", medium: "media", startTime: 20, endTime: 30,
      selectedAudioId: SOURCE_ID,
      selectedGeneratedVoiceAudioId: "audio-m3-1700000001-gen.wav",
      attachments: {
        [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
        "audio-m3-1700000001-gen.wav": { type: "audio", url: "frontier-audio://gen" },
      },
    }),
  ]

  it("SUB-37: the Untimed row exists only when something is untimed", () => {
    const { rerender } = render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.queryByText("Untimed")).toBeNull()
    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[...mediaCells, cell({ id: "u9", original: "Loose line", medium: "text" })]}
        onRetimeSubtitle={() => {}}
      />,
    )
    expect(screen.getByText("Untimed")).toBeInTheDocument()
    expect(screen.getByTestId("tl-untimed-u9")).toBeInTheDocument()
  })

  it("renames the lane headers to Source text / Source audio / Target audio", () => {
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.getByText("Source text")).toBeInTheDocument()
    expect(screen.getByText("Source audio")).toBeInTheDocument()
    expect(screen.getByText("Target audio")).toBeInTheDocument()
  })

  it("shows a Target-track chip only for sections with dub audio, kinded and positioned at the section", () => {
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={dubbedCells} onRetimeSubtitle={() => {}} />,
    )
    // m1 has only the source clip — no chip.
    expect(screen.queryByTestId("tl-target-m1")).toBeNull()
    // m2 has a recorded take.
    const take = screen.getByTestId("tl-target-m2")
    expect(take).toHaveAttribute("data-kind", "take")
    expect(parseFloat(take.style.left)).toBeCloseTo(10 * 38, 0)
    expect(parseFloat(take.style.width)).toBeCloseTo(10 * 38, 0)
    // m3 has a generated voice.
    expect(screen.getByTestId("tl-target-m3")).toHaveAttribute("data-kind", "generated")
  })

  // AQU-1767 (Sam, 2026-10-14): a click selects the take and leaves the
  // playhead alone; a double-click jumps to the line.
  it("clicking a Target-track chip selects the section; double-clicking seeks playback to it", () => {
    const onSeekToTime = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={dubbedCells}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-target-m2"))
    expect(onSeekToTime).not.toHaveBeenCalled()
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
    fireEvent.doubleClick(screen.getByTestId("tl-target-m2"))
    expect(onSeekToTime).toHaveBeenCalledWith(10)
  })

  it("speaker buttons start audible, push audibility into the queue, toggle, and persist per file", () => {
    localStorage.removeItem("aquilla:timelineAudibility:spkfile")
    lastAudibility = null
    // AQU-1682: the Target audio row only has a speaker once it holds a take.
    const TAKE = "audio-m1-1700000000-take.webm"
    const withTake = [
      cell({
        id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10, selectedAudioId: TAKE,
        attachments: {
          [SOURCE_CLIP]: { type: "audio", url: "frontier-audio://src" },
          [TAKE]: { type: "audio", url: "frontier-audio://take" },
        },
      } as Partial<CellData>),
      mediaCells[1],
    ]
    render(
      <TimelineEditor fileId="spkfile" coreMediaUrl={null} editable cells={withTake} onRetimeSubtitle={() => {}} />,
    )
    // Mount pushes the default (both audible).
    expect(lastAudibility).toMatchObject({ source: true, target: true })
    const src = screen.getByTestId("tl-mute-source")
    const tgt = screen.getByTestId("tl-mute-target")
    expect(src).toHaveAttribute("aria-pressed", "false")
    expect(tgt).toHaveAttribute("aria-pressed", "false")

    fireEvent.click(src)
    expect(src).toHaveAttribute("aria-pressed", "true")
    expect(lastAudibility).toMatchObject({ source: false, target: true })
    expect(JSON.parse(localStorage.getItem("aquilla:timelineAudibility:spkfile")!)).toEqual({ source: false, target: true })

    fireEvent.click(tgt)
    expect(lastAudibility).toMatchObject({ source: false, target: false })
    // STAGE 6A — THE ASSERTION THIS TEST WAS MISSING. It checked that the click
    // reached the store and never that the button reported it back, so a reader
    // that classified `"target"` differently from the writer passed here and
    // shipped: the row really did mute while the icon stayed on, and the second
    // click people naturally gave it turned the sound back on (Sam, 2026-08-27).
    expect(tgt).toHaveAttribute("aria-pressed", "true")

    fireEvent.click(tgt)
    expect(tgt).toHaveAttribute("aria-pressed", "false")
    expect(lastAudibility).toMatchObject({ source: false, target: true })
  })

  // AQU-2664 (board 74): the Logic-style header — M | S, the fader and ≈ in one
  // line on the target track; the source row keeps M | S alone.
  describe("the track header like Logic (AQU-2664, board 74)", () => {
    const TAKE = "audio-m1-1700000000-take.webm"
    const withTake = () => [
      cell({
        id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10, selectedAudioId: TAKE,
        attachments: {
          [SOURCE_CLIP]: { type: "audio", url: "frontier-audio://src" },
          [TAKE]: { type: "audio", url: "frontier-audio://take" },
        },
      } as Partial<CellData>),
      mediaCells[1],
    ]
    beforeEach(() => {
      localStorage.removeItem("aquilla:timelineAudibility:hdr")
    })

    it("puts M | S, the fader and ≈ in that order after the target track's name", () => {
      render(
        <TimelineEditor
          fileId="hdr" coreMediaUrl={null} editable cells={withTake()} onRetimeSubtitle={() => {}}
          onSetTrackVolume={() => {}}
          evenOut={{ states: new Map([["target-audio", "none" as const]]), open: () => {} }}
        />,
      )
      const m = screen.getByTestId("tl-mute-target")
      const fader = screen.getByTestId("tl-fader-target-audio")
      const ev = screen.getByTestId("tl-even-target-audio")
      expect(m.compareDocumentPosition(fader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(fader.compareDocumentPosition(ev) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(screen.getByTestId("tl-solo-target")).toBeInTheDocument()
      // The source row: M | S, never a fader or ≈.
      expect(screen.getByTestId("tl-mute-source")).toBeInTheDocument()
      expect(screen.queryByTestId("tl-fader-source-audio")).toBeNull()
      expect(screen.queryByTestId("tl-even-source-audio")).toBeNull()
    })

    it("solo plays one track alone: the others' M stays as it was, and it persists", () => {
      render(<TimelineEditor fileId="hdr" coreMediaUrl={null} editable cells={withTake()} onRetimeSubtitle={() => {}} />)
      fireEvent.click(screen.getByTestId("tl-solo-target"))
      expect(screen.getByTestId("tl-solo-target")).toHaveAttribute("aria-pressed", "true")
      expect(lastAudibility).toMatchObject({ source: true, target: true, solo: ["target"] })
      expect(screen.getByTestId("tl-mute-source")).toHaveAttribute("aria-pressed", "false")
      expect(JSON.parse(localStorage.getItem("aquilla:timelineAudibility:hdr")!)).toMatchObject({ solo: ["target"] })
      fireEvent.click(screen.getByTestId("tl-solo-target"))
      expect(lastAudibility?.solo).toBeUndefined()
    })

    // Review M4: a soloed track that goes away must not silence the rest.
    it("tells the play queue which rows are drawn, so a deleted or hidden soloed track is ignored", () => {
      const withMusic = deriveTracksForFile({ trackOverrides: { music: { kind: "audio", name: "Music" } } })
      const { rerender } = render(<TimelineEditor fileId="hdr" coreMediaUrl={null} editable cells={withTake()} tracks={withMusic} onRetimeSubtitle={() => {}} />)
      expect(lastAudibility?.drawn).toEqual(expect.arrayContaining(["source", "target", "music"]))
      rerender(<TimelineEditor fileId="hdr" coreMediaUrl={null} editable cells={withTake()} tracks={deriveTracksForFile(null)} onRetimeSubtitle={() => {}} />)
      expect(lastAudibility?.drawn).not.toContain("music")
      expect(lastAudibility?.drawn).toContain("target")
    })

    // The film bundle's browser pass (Nov 27): on a subtitle file with a linked
    // film and no Source audio row, the film's own row carries the "source"
    // switch. Its S lit but nothing went quiet: "source" was not among the
    // drawn rows, so the solo was ignored. The film's row is a drawn row.
    it("counts the film's row among the drawn rows, so soloing it is heard", () => {
      localStorage.removeItem("aquilla:timelineAudibility:filmsolo")
      setVideoDurationSec("https://cdn/linked.webm", 60)
      render(
        <TimelineEditor
          fileId="filmsolo" coreMediaUrl="https://cdn/linked.webm" editable
          cells={[cell({ id: "s1", original: "One", translated: "Uno", medium: "text", startTime: 0, endTime: 4 })]}
          tracks={deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: false })}
          timingMode="audioFirst" onRetimeSubtitle={() => {}}
        />,
      )
      const filmRow = screen.getByTestId("tl-film-track-label")
      fireEvent.click(within(filmRow).getByTestId("tl-solo-source"))
      expect(lastAudibility?.solo).toEqual(["source"])
      expect(lastAudibility?.drawn).toContain("source")
      // dev's one solo rule (track-slots): the film is heard, the takes are not.
      expect(sourceHeard(lastAudibility!)).toBe(true)
      expect(slotAudible(lastAudibility!, "recording")).toBe(false)
    })

    // Sam, Nov 27: the film's row has a volume slider beside its M | S, like
    // every track's. It is the film's own sound: stored on the Source audio
    // row's id, and live on the film while it is dragged.
    describe("the film's row has a volume slider", () => {
      const linked = (over: Partial<React.ComponentProps<typeof TimelineEditor>> = {}) => (
        <TimelineEditor
          fileId="filmvol" coreMediaUrl="https://cdn/linked.webm" editable
          cells={[cell({ id: "s1", original: "One", translated: "Uno", medium: "text", startTime: 0, endTime: 4 })]}
          tracks={deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: false })}
          timingMode="audioFirst" onRetimeSubtitle={() => {}}
          {...over}
        />
      )
      afterEach(() => applyFilmSoundDb(0))

      it("sits after the film's M | S and shows the film's stored level", () => {
        setVideoDurationSec("https://cdn/linked.webm", 60)
        render(linked({ filmVolumeDb: -9, onSetTrackVolume: () => {} }))
        const filmRow = screen.getByTestId("tl-film-track-label")
        const fader = within(filmRow).getByTestId("tl-fader-film")
        expect(fader).toHaveAttribute("aria-valuenow", "-9")
        const s = within(filmRow).getByTestId("tl-solo-source")
        expect(s.compareDocumentPosition(fader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(fader).not.toHaveAttribute("aria-disabled")
      })

      it("saves on the Source audio row's id, once, and moves the film's sound", () => {
        setVideoDurationSec("https://cdn/linked.webm", 60)
        const onSetTrackVolume = vi.fn()
        render(linked({ filmVolumeDb: -9, onSetTrackVolume }))
        fireEvent.pointerDown(screen.getByTestId("tl-fader-film"), { clientX: 10, pointerId: 1, button: 0, altKey: true })
        expect(onSetTrackVolume).toHaveBeenCalledExactlyOnceWith("source-audio", 0)
        expect(getFilmSoundDb()).toBe(0)
      })

      it("is drawn but never moved for someone who may not change it", () => {
        setVideoDurationSec("https://cdn/linked.webm", 60)
        render(linked())
        expect(screen.getByTestId("tl-fader-film")).toHaveAttribute("aria-disabled", "true")
      })
    })

    // Sam, Nov 27: with Split into milestones on, the timeline is a window
    // onto the film's clock: opening a milestone brings the playhead (and so
    // the film) to where it starts, and the timeline scrolls over the
    // milestone's stretch of film only, with real film times on its ruler.
    describe("a milestone's window onto the film", () => {
      const PX = 38
      const film = (over: Partial<React.ComponentProps<typeof TimelineEditor>> = {}) => (
        <TimelineEditor
          fileId="filmwin" coreMediaUrl="https://cdn/linked.webm" editable
          cells={[
            cell({ id: "s3", original: "Three", translated: "Tres", medium: "text", startTime: 750, endTime: 754 }),
            cell({ id: "s4", original: "Four", translated: "Cuatro", medium: "text", startTime: 760, endTime: 770 }),
          ]}
          tracks={deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: false })}
          onRetimeSubtitle={() => {}}
          {...over}
        />
      )
      it("seeks to the window's start when a milestone opens, in either timing", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        for (const timingMode of ["audioFirst", "dubbing"] as const) {
          const onSeekToTime = vi.fn()
          const view = render(film({ timingMode, milestoneWindow: { key: "f:m2", startSec: 750 }, onSeekToTime }))
          expect(onSeekToTime).toHaveBeenCalledWith(750)
          view.unmount()
        }
      })
      it("seeks once per milestone opened: its start moving under an edit does not move the playhead", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        const onSeekToTime = vi.fn()
        const view = render(film({ timingMode: "dubbing", milestoneWindow: { key: "f:m2", startSec: 750 }, onSeekToTime }))
        expect(onSeekToTime).toHaveBeenCalledTimes(1)
        view.rerender(film({ timingMode: "dubbing", milestoneWindow: { key: "f:m2", startSec: 740 }, onSeekToTime }))
        expect(onSeekToTime).toHaveBeenCalledTimes(1)
        // Another milestone whose stretch already holds the playhead (a jump to
        // a line in it put it there): left where it is.
        view.rerender(film({ timingMode: "dubbing", milestoneWindow: { key: "f:m3", startSec: 745 }, onSeekToTime }))
        expect(onSeekToTime).toHaveBeenCalledTimes(1)
        // One that does not: to its start.
        view.rerender(film({ timingMode: "dubbing", milestoneWindow: { key: "f:m4", startSec: 762 }, onSeekToTime }))
        expect(onSeekToTime).toHaveBeenCalledTimes(2)
        expect(onSeekToTime).toHaveBeenLastCalledWith(762)
      })
      // Evidence pass, Nov 27: a file opens with the queue paused on its first
      // line (nobody pressed Play). Opening chapter 2 of a book left the
      // playhead and the film at 0:00, left of the window, because a paused
      // queue counted as "something plays".
      it("seeks to the window's start with the queue paused (not playing) on a line before it", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        const onSeekToTime = vi.fn()
        mockQueueState = { kind: "paused", cellIndex: 0, cellId: "s3" }
        try {
          render(film({ timingMode: "audioFirst", milestoneWindow: { key: "f:m2", startSec: 750 }, onSeekToTime }))
          expect(onSeekToTime).toHaveBeenCalledWith(750)
        } finally {
          mockQueueState = { kind: "idle" }
        }
      })
      it("leaves the playhead to a queue that is playing", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        const onSeekToTime = vi.fn()
        mockQueueState = { kind: "playing", cellIndex: 0, cellId: "s3" }
        try {
          render(film({ timingMode: "audioFirst", milestoneWindow: { key: "f:m2", startSec: 750 }, onSeekToTime }))
          expect(onSeekToTime).not.toHaveBeenCalled()
        } finally {
          mockQueueState = { kind: "idle" }
        }
      })
      it("the whole file (no window) leaves the playhead alone and runs to the film's end", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        const onSeekToTime = vi.fn()
        render(film({ timingMode: "dubbing", onSeekToTime }))
        expect(onSeekToTime).not.toHaveBeenCalled()
        expect(Number(screen.getByTestId("tl-canvas").dataset.filePx)).toBeGreaterThanOrEqual(1200 * PX)
      })
      it("following the source, it scrolls over the milestone's stretch only, ruler in film time", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        const onSeekToTime = vi.fn()
        render(film({ timingMode: "dubbing", milestoneWindow: { key: "f:m2", startSec: 750 }, onSeekToTime }))
        const px = Number(screen.getByTestId("tl-canvas").dataset.filePx)
        // From 12:30 to the milestone's last line (12:50) and the track's pad.
        expect(px).toBeGreaterThanOrEqual(20 * PX)
        expect(px).toBeLessThan(30 * PX)
        const ruler = screen.getByTestId("tl-ruler")
        expect(ruler.textContent).toContain("12:30")
        expect(ruler.textContent).not.toContain("0:00")
        // The ruler's left edge is 12:30.
        onSeekToTime.mockClear()
        fireEvent.click(ruler, { clientX: 2 * PX })
        expect(onSeekToTime).toHaveBeenLastCalledWith(752)
      })
      it("with an audio cue file, only the milestone's heard lines reach its end, not the whole cue file", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        const cue = (id: string, startTime: number, endTime: number) =>
          cell({ id, original: id, translated: "", medium: "text", startTime, endTime })
        const heard = [cue("h3", 750, 755), cue("h4", 761, 769)]
        render(film({
          timingMode: "dubbing", milestoneWindow: { key: "f:m2", startSec: 750 },
          audioCues: [cue("h1", 0, 4), ...heard, cue("h9", 1150, 1190)], targetCells: heard,
        }))
        expect(Number(screen.getByTestId("tl-canvas").dataset.filePx)).toBeLessThan(30 * PX)
      })
            it("following the recordings, the same: its lines laid out from 12:30", () => {
        setVideoDurationSec("https://cdn/linked.webm", 1200)
        render(film({ timingMode: "audioFirst", milestoneWindow: { key: "f:m2", startSec: 750 } }))
        const px = Number(screen.getByTestId("tl-canvas").dataset.filePx)
        expect(px).toBeLessThan(120 * PX)
        expect(screen.getByTestId("tl-ruler").textContent).toContain("12:30")
      })
    })

    it("saves the fader once, on Option-click, and only when it changed", () => {
      const onSetTrackVolume = vi.fn()
      const tracks = deriveTracksForFile({ trackOverrides: { "target-audio": { volumeDb: -9 } } })
      render(
        <TimelineEditor fileId="hdr" coreMediaUrl={null} editable cells={withTake()} tracks={tracks} onRetimeSubtitle={() => {}} onSetTrackVolume={onSetTrackVolume} />,
      )
      const fader = screen.getByTestId("tl-fader-target-audio")
      expect(fader).toHaveAttribute("aria-valuenow", "-9")
      fireEvent.pointerDown(fader, { clientX: 10, pointerId: 1, button: 0, altKey: true })
      expect(onSetTrackVolume).toHaveBeenCalledExactlyOnceWith("target-audio", 0)
    })

    it("draws the fader but never moves it for someone who may not change it", () => {
      render(<TimelineEditor fileId="hdr" coreMediaUrl={null} editable cells={withTake()} onRetimeSubtitle={() => {}} />)
      expect(screen.getByTestId("tl-fader-target-audio")).toHaveAttribute("aria-disabled", "true")
    })

    it("opens the Even out window on the track from its ≈, lit when evened", () => {
      const open = vi.fn()
      render(
        <TimelineEditor
          fileId="hdr" coreMediaUrl={null} editable cells={withTake()} onRetimeSubtitle={() => {}}
          evenOut={{ states: new Map([["target-audio", "part" as const]]), open }}
        />,
      )
      const ev = screen.getByTestId("tl-even-target-audio")
      expect(ev).toHaveAttribute("data-even", "part")
      fireEvent.click(ev)
      expect(open).toHaveBeenCalledExactlyOnceWith(["target-audio"], "target-audio")
    })

    it("has no ≈ without the clearance, or on a track with no takes", () => {
      const { rerender } = render(<TimelineEditor fileId="hdr" coreMediaUrl={null} editable cells={withTake()} onRetimeSubtitle={() => {}} />)
      expect(screen.queryByTestId("tl-even-target-audio")).toBeNull()
      rerender(<TimelineEditor fileId="hdr" coreMediaUrl={null} editable cells={withTake()} onRetimeSubtitle={() => {}} evenOut={{ states: new Map(), open: () => {} }} />)
      expect(screen.queryByTestId("tl-even-target-audio")).toBeNull()
    })
  })

  // Sam, Oct 5: the playback-sound menu sits on the Source audio lane too, on
  // the sublabel's line so the lane's name keeps its full width.
  it("puts the playback-sound pill on the Source audio lane when offered", async () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <TimelineEditor fileId="sndfile" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.queryByTestId("tl-sound-source-picker")).toBeNull()
    rerender(
      <TimelineEditor
        fileId="sndfile" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}}
        soundSource={{ value: "video", recordingName: "episode.wav", onChange }}
      />,
    )
    const pill = screen.getByTestId("tl-sound-source-picker")
    expect(pill).toHaveTextContent(/^Sound: Film$/)
    // In the SOURCE row, with its speaker, not the target's...
    let row: HTMLElement | null = pill.parentElement
    while (row && !row.contains(screen.getByTestId("tl-mute-source"))) row = row.parentElement
    expect(row).not.toBeNull()
    // (Target audio has no takes here, so since AQU-1682 it shows no speaker;
    // tell the rows apart by name.)
    expect(row).not.toHaveTextContent("Target audio")
    // ...in place of the sublabel, so the name is untouched.
    expect(row).toHaveTextContent("Source audio")
    expect(row).not.toHaveTextContent("original speech")
    fireEvent.click(pill)
    fireEvent.click(await screen.findByTestId("video-sound-source-recording"))
    expect(onChange).toHaveBeenCalledExactlyOnceWith("recording")
  })

  it("keeps the playback-sound pill out of the collapsed gutter strip", () => {
    localStorage.setItem("aquilla:tlGutterCollapsed:sndstrip", "1")
    try {
      render(
        <TimelineEditor
          fileId="sndstrip" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}}
          soundSource={{ value: "video", recordingName: null, onChange: () => {} }}
        />,
      )
      expect(screen.getByTestId("tl-mute-source")).toBeInTheDocument()
      expect(screen.queryByTestId("tl-sound-source-picker")).toBeNull()
    } finally {
      localStorage.removeItem("aquilla:tlGutterCollapsed:sndstrip")
    }
  })

  it("a muted-source preference persists across mounts", () => {
    localStorage.setItem("aquilla:timelineAudibility:persistfile", JSON.stringify({ source: false, target: true }))
    lastAudibility = null
    render(
      <TimelineEditor fileId="persistfile" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.getByTestId("tl-mute-source")).toHaveAttribute("aria-pressed", "true")
    expect(lastAudibility).toMatchObject({ source: false, target: true })
  })

  // ── 2026-08-07: the chip strip follows the CURRENT chip, not just clicks ──

  it("with nothing selected, the strip follows the cell the queue is sounding", () => {
    mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
    try {
      render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })

  it("an explicit selection beats the sounding cell", () => {
    mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
    try {
      render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      fireEvent.click(screen.getByTestId("tl-card-m1"))
      expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m1")
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })

  it("after the queue goes idle the strip keeps the last cell it showed", () => {
    mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
    try {
      const { rerender } = render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
      mockQueueState = { kind: "idle" }
      rerender(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={mediaCells} onRetimeSubtitle={() => {}} />,
      )
      expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })
  // ── 2026-08-08: duration Diff + split overlap, end to end through the memo ──

  it("a dub spilling at BOTH ends reports its full length difference and two overlaps", () => {
    // Verse 10–20 (10.0s) whose dub is anchored at 9.0 and runs 12.0s, so it
    // starts 1.0s inside the previous verse's dub and ends 1.0s inside the
    // next one's — the case the old end-only Diff was blind to.
    const dub = (id: string, start: number, end: number, durationMs: number, anchorMs?: number): CellData => {
      const takeId = `audio-${id}-1700000000-take.webm`
      return cell({
        id, medium: "media", startTime: start, endTime: end, original: id,
        selectedAudioId: takeId,
        ...(anchorMs != null ? { metadata: { target_start_ms: anchorMs } } : {}),
        attachments: {
          [takeId]: { type: "audio", url: "frontier-audio://take", durationMs },
          [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
        },
      } as unknown as Partial<CellData>)
    }
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[dub("v1", 0, 10, 10_000), dub("v2", 10, 20, 12_000, 9_000), dub("v3", 20, 30, 10_000)]}
        onRetimeSubtitle={() => {}} initialSelectedCellId="v2"
      />,
    )
    // Source 10.0s − target 12.0s = −2.0s (start −1.0 + end −1.0).
    expect(screen.getByTestId("tl-detail-diff")).toHaveTextContent("Diff: −2.0s")
    expect(screen.getByTestId("tl-detail-overlap-start")).toHaveTextContent("Start overlap: −1.0s")
    expect(screen.getByTestId("tl-detail-overlap-end")).toHaveTextContent("End overlap: −1.0s")
    expect(screen.queryByTestId("tl-detail-overlap")).toBeNull()
  })

  // AQU-1767 (Sam, 2026-10-19): a split take's pills read the whole take.
  it("a take cut into three pieces reads from its first piece to its last, with the sound it keeps", () => {
    // Verse 10–20. A 4s take cut into 0–1.5s, 2.5–3.7s and 3.8–4.0s of the
    // recording, so on the timeline 10.0–11.5, 12.5–13.7 and 13.8–14.0.
    const TAKE = "audio-v2-1700000000-take.webm"
    const piece = (n: number) => `audio-v2-170000000${n}-piece.webm`
    const recording = { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000 }
    const plain = (id: string, start: number, end: number): CellData => {
      const takeId = `audio-${id}-1700000000-take.webm`
      return cell({
        id, medium: "media", startTime: start, endTime: end, original: id, selectedAudioId: takeId,
        attachments: { [takeId]: { ...recording, durationMs: 3000 }, [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" } },
      } as unknown as Partial<CellData>)
    }
    const split = cell({
      id: "v2", medium: "media", startTime: 10, endTime: 20, original: "v2", selectedAudioId: TAKE,
      attachments: {
        [TAKE]: { ...recording, trimEndMs: 1500 },
        [piece(1)]: { ...recording, trimStartMs: 2500, trimEndMs: 3700, pieceOf: TAKE },
        [piece(2)]: { ...recording, trimStartMs: 3800, pieceOf: TAKE },
        [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
      },
    } as unknown as Partial<CellData>)
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[plain("v1", 0, 10), split, plain("v3", 20, 30)]}
        onRetimeSubtitle={() => {}} initialSelectedCellId="v2"
      />,
    )
    expect(screen.getByTestId("tl-detail-dub-range")).toHaveTextContent("Target: 0:10.0–0:14.0")
    expect(screen.getByTestId("tl-detail-pieces")).toHaveTextContent("3 pieces")
    // 1.5 + 1.2 + 0.2 seconds of sound.
    expect(screen.getByTestId("tl-detail-duration")).toHaveTextContent("2.9s")
    // Source 10.0s − the take's 4.0s span.
    expect(screen.getByTestId("tl-detail-diff")).toHaveTextContent("Diff: +6.0s")
    // Its own pieces never count as overlapping each other.
    expect(screen.queryByTestId("tl-detail-overlap")).toBeNull()
    expect(screen.queryByTestId("tl-detail-overlap-start")).toBeNull()
  })

  // ── 2026-08-08: an automatic playback advance clears the selection ──

  const editorAt = (onSelectCell: (id: string | null) => void) => (
    <TimelineEditor
      fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
      onRetimeSubtitle={() => {}} onSelectCell={onSelectCell}
    />
  )

  it("playback walking past the selected cell drops the selection", () => {
    const onSelectCell = vi.fn()
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "m1" }
    try {
      const { rerender } = render(editorAt(onSelectCell))
      fireEvent.click(screen.getByTestId("tl-card-m1"))
      expect(onSelectCell).toHaveBeenLastCalledWith("m1")
      mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
      rerender(editorAt(onSelectCell))
      expect(onSelectCell).toHaveBeenLastCalledWith(null)
      // The strip falls back to the sounding cell — follows playback.
      expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })

  it("a selection made DURING playback survives its own seek landing", () => {
    const onSelectCell = vi.fn()
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "m1" }
    try {
      const { rerender } = render(editorAt(onSelectCell))
      fireEvent.click(screen.getByTestId("tl-card-m2")) // click-then-jump
      expect(onSelectCell).toHaveBeenLastCalledWith("m2")
      // The queue lands on the clicked cell — m1→m2 departs m1, not m2.
      mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
      rerender(editorAt(onSelectCell))
      expect(onSelectCell).toHaveBeenLastCalledWith("m2")
      // Only the NEXT automatic advance clears.
      mockQueueState = { kind: "playing", cellIndex: 0, cellId: "m1" }
      rerender(editorAt(onSelectCell))
      expect(onSelectCell).toHaveBeenLastCalledWith(null)
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })

  it("an untimed selection survives playback advances", () => {
    const onSelectCell = vi.fn()
    const cells = [...mediaCells, cell({ id: "u1", original: "Untimed", medium: "text" })]
    const ui = () => (
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={cells}
        onRetimeSubtitle={() => {}} onSelectCell={onSelectCell}
      />
    )
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "m1" }
    try {
      const { rerender } = render(ui())
      fireEvent.click(screen.getByTestId("tl-untimed-u1"))
      expect(onSelectCell).toHaveBeenLastCalledWith("u1")
      mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
      rerender(ui())
      expect(onSelectCell).toHaveBeenLastCalledWith("u1")
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })

  it("pausing or stopping never clears the selection", () => {
    const onSelectCell = vi.fn()
    mockQueueState = { kind: "playing", cellIndex: 1, cellId: "m2" }
    try {
      const { rerender } = render(editorAt(onSelectCell))
      fireEvent.click(screen.getByTestId("tl-card-m2"))
      expect(onSelectCell).toHaveBeenLastCalledWith("m2")
      mockQueueState = { kind: "paused", cellIndex: 1, cellId: "m2" }
      rerender(editorAt(onSelectCell))
      expect(onSelectCell).toHaveBeenLastCalledWith("m2")
      mockQueueState = { kind: "idle" }
      rerender(editorAt(onSelectCell))
      expect(onSelectCell).toHaveBeenLastCalledWith("m2")
    } finally {
      mockQueueState = { kind: "idle" }
    }
  })

  // ── 2026-08-07: chip↔row sync wires ──

  it("wire a: a USER chip click fires onChipActivated with the cell id", () => {
    const onChipActivated = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onChipActivated={onChipActivated}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-card-m2"))
    expect(onChipActivated).toHaveBeenCalledWith("m2")
  })

  it("a chapter pick eases the timeline so the chapter starts at the left edge", () => {
    localStorage.removeItem("aquilla:timelineZoom:f1")
    const onSeekToTime = vi.fn()
    const viewPx = 200
    const isColumn = (el: Element) => el.getAttribute("data-testid") === "tl-scroll"
    const lefts = new WeakMap<Element, number>()
    const trackPx = (el: Element) => parseFloat((el.firstElementChild as HTMLElement | null)?.style.width ?? "") || 0
    const rangeOf = (el: Element) => Math.max(viewPx, trackPx(el)) - viewPx
    const patches: Array<[object, string, PropertyDescriptor]> = []
    const patch = (proto: object, key: string, make: (orig: PropertyDescriptor) => PropertyDescriptor) => {
      const orig = Object.getOwnPropertyDescriptor(proto, key)!
      patches.push([proto, key, orig])
      Object.defineProperty(proto, key, { configurable: true, enumerable: orig.enumerable, ...make(orig) })
    }
    patch(HTMLElement.prototype, "clientWidth", (orig) => ({
      get(this: HTMLElement) { return isColumn(this) ? viewPx : orig.get!.call(this) },
    }))
    patch(Element.prototype, "scrollWidth", (orig) => ({
      get(this: Element) { return isColumn(this) ? viewPx + rangeOf(this) : orig.get!.call(this) },
    }))
    patch(Element.prototype, "scrollLeft", (orig) => ({
      get(this: Element) { return isColumn(this) ? (lefts.get(this) ?? 0) : orig.get!.call(this) },
      set(this: Element, v: number) {
        if (isColumn(this)) lefts.set(this, Math.max(0, Math.min(v, rangeOf(this))))
        else orig.set!.call(this, v)
      },
    }))
    const scrollTo = vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (this: HTMLElement, arg: unknown) {
      const opts = typeof arg === "object" && arg ? arg as ScrollToOptions : null
      if (isColumn(this) && typeof opts?.left === "number") this.scrollLeft = opts.left
    })
    try {
      const { rerender } = render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
          onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime} activateRequest={null}
        />,
      )
      rerender(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
          onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
          activateRequest={{ cellId: "m2", nonce: 1, smooth: true, align: "start" }}
        />,
      )
      // The text navigator puts the chapter's first row at the top and eases
      // there. Here the line's start (10s) sits at the left edge, eased.
      expect(scrollTo).toHaveBeenCalledWith({ left: 10 * ZOOM_DEFAULT, behavior: "smooth" })
      expect(onSeekToTime).toHaveBeenCalledWith(10)
    } finally {
      scrollTo.mockRestore()
      for (const [proto, key, orig] of patches.reverse()) Object.defineProperty(proto, key, orig)
    }
  })

  it("wire b: an activateRequest selects + cues WITHOUT echoing onChipActivated", () => {
    const onChipActivated = vi.fn()
    const onSeekToTime = vi.fn()
    const { rerender } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onChipActivated={onChipActivated}
        onSeekToTime={onSeekToTime} activateRequest={null}
      />,
    )
    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onChipActivated={onChipActivated}
        onSeekToTime={onSeekToTime} activateRequest={{ cellId: "m2", nonce: 1 }}
      />,
    )
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
    expect(onSeekToTime).toHaveBeenCalledWith(10)
    expect(onChipActivated).not.toHaveBeenCalled()
  })

  it("wire b: the same cell re-requested (new nonce) re-cues", () => {
    const onSeekToTime = vi.fn()
    const { rerender } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
        activateRequest={{ cellId: "m2", nonce: 1 }}
      />,
    )
    onSeekToTime.mockClear()
    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
        activateRequest={{ cellId: "m2", nonce: 2 }}
      />,
    )
    expect(onSeekToTime).toHaveBeenCalledWith(10)
  })

  // ── AQU-1117: "Play from this cue" is a different command from a cue ──
  //
  // The button was wired onto the row-click path, so it inherited the
  // "cue, paused" contract and the press read as dead: the frame moved, the
  // film did not. The two now leave here as two callbacks, which is what keeps
  // one from silently acquiring the other's behaviour again.

  it("a play request sends the cue's second as PLAY, not as a bare cue", () => {
    const onSeekToTime = vi.fn()
    const onPlayFromTime = vi.fn()
    const { rerender } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}}
        onSeekToTime={onSeekToTime} onPlayFromTime={onPlayFromTime}
        activateRequest={null}
      />,
    )
    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}}
        onSeekToTime={onSeekToTime} onPlayFromTime={onPlayFromTime}
        activateRequest={{ cellId: "m2", nonce: 1, play: true }}
      />,
    )
    // Same destination as a cue — the button's whole job is that second.
    expect(onPlayFromTime).toHaveBeenCalledWith(10)
    expect(onSeekToTime).not.toHaveBeenCalled()
    // And it still centres and selects, exactly like a row click.
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "m2")
  })

  it("a row click carries no play intent — it still only cues", () => {
    const onSeekToTime = vi.fn()
    const onPlayFromTime = vi.fn()
    const { rerender } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}}
        onSeekToTime={onSeekToTime} onPlayFromTime={onPlayFromTime}
        activateRequest={null}
      />,
    )
    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}}
        onSeekToTime={onSeekToTime} onPlayFromTime={onPlayFromTime}
        activateRequest={{ cellId: "m2", nonce: 1 }}
      />,
    )
    expect(onSeekToTime).toHaveBeenCalledWith(10)
    expect(onPlayFromTime).not.toHaveBeenCalled()
  })

  it("a clean chip click only cues, play command or none", () => {
    const onSeekToTime = vi.fn()
    const onPlayFromTime = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}}
        onSeekToTime={onSeekToTime} onPlayFromTime={onPlayFromTime}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-card-m2"))
    expect(onSeekToTime).toHaveBeenCalledWith(10)
    expect(onPlayFromTime).not.toHaveBeenCalled()
  })

  it("falls back to cueing when no play command is wired", () => {
    // The film-less arrangements leave onPlayFromTime unwired (AQU-1118), and
    // there the press must still land on the line rather than doing nothing.
    const onSeekToTime = vi.fn()
    const { rerender } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime} activateRequest={null}
      />,
    )
    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={mediaCells}
        onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
        activateRequest={{ cellId: "m2", nonce: 1, play: true }}
      />,
    )
    expect(onSeekToTime).toHaveBeenCalledWith(10)
  })
})

// ── AQU-1747: the playhead in FREE TIMING ───────────────────────────
//
// Free timing draws the PROGRAMME — the verses laid end to end — so the only
// position the playhead may paint there is a programme second. A video-less
// subtitle file has no imported recording, so the file-clock test the dubbing
// path uses is false for it and the playhead sat on 0:00 through a whole run of
// Play all while the bar's clock ran correctly.

describe("TimelineEditor — playhead clock in Free timing", () => {
  beforeEach(() => { topOwner.value = 1 })

  /** A text cue (SRT/VTT line) with a take of its own and NO source clip — what
   *  a subtitle import with no video linked actually looks like. */
  const cue = (id: string, startTime: number, endTime: number, takeMs: number): CellData => {
    const takeId = `audio-${id}-1700000000-take.webm`
    return cell({
      id, original: id, medium: "text", startTime, endTime,
      selectedAudioId: takeId,
      attachments: { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: takeMs } },
    } as unknown as Partial<CellData>)
  }
  // Cues 0-3, 3-6, 6-9 s; takes 1 s, 5 s, 2 s — so the programme runs
  // 0-1 (c1), 1-6 (c2), 6-8 (c3), as the reported walk did.
  const cues = [cue("c1", 0, 3, 1_000), cue("c2", 3, 6, 5_000), cue("c3", 6, 9, 2_000)]

  const renderFree = () =>
    renderWithTooltips(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={cues}
        timingMode="audioFirst" onRetimeSubtitle={() => {}}
        onRetimeTarget={() => {}} onTrimTarget={() => {}}
      />,
    )
  const playheadPx = () => parseFloat(screen.getByTestId("tl-playhead").style.left)
  const reset = () => {
    mockQueueState = { kind: "idle" }
    mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
  }

  it("follows the programme clock while Play all runs", () => {
    // 6 s on the programme == the start of c3's take, the third chip.
    mockQueueState = { kind: "playing", cellIndex: 2, cellId: "c3" }
    mockProgress = { currentTime: 6, duration: 8, rate: 1, volume: 1, programmeClock: true }
    try {
      renderFree()
      // 38 px/s at the default zoom. Before the fix this was 0 for the whole run.
      expect(playheadPx()).toBeCloseTo(6 * 38, 0)
    } finally {
      reset()
    }
  })

  it("a take played from a row's rail still does NOT move the playhead", () => {
    // THE GUARD THE GATE EXISTS FOR (2026-08-11, carried forward): the same
    // cells, the same mode, a take sounding on its own clock — 3 s into the
    // TAKE, which is not 3 s into anything the timeline draws. The transport
    // says so by publishing `programmeClock: false`, and the head must not move.
    mockQueueState = { kind: "playing", cellIndex: 2, cellId: "c3" }
    mockProgress = { currentTime: 3, duration: 8, rate: 1, volume: 1, programmeClock: false }
    try {
      renderFree()
      expect(playheadPx()).toBe(0)
    } finally {
      reset()
    }
  })

  it("in dubbing mode the FILE clock still drives it, programme flag or not", () => {
    // The other half of the mode split: dubbing draws file seconds, so it reads
    // `queueClockIsFileTime` exactly as before and ignores the new flag.
    const SOURCE_CLIP = "audio-f1-1690000000-shared.mp3"
    const media = [
      cell({
        id: "m1", original: "One", medium: "media", startTime: 0, endTime: 20,
        attachments: { [SOURCE_CLIP]: { type: "audio", url: "frontier-audio://src" } },
      } as unknown as Partial<CellData>),
    ]
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "m1" }
    mockProgress = { currentTime: 12, duration: 20, rate: 1, volume: 1, programmeClock: false }
    try {
      renderWithTooltips(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={media}
          timingMode="dubbing" onRetimeSubtitle={() => {}}
        />,
      )
      expect(playheadPx()).toBeCloseTo(12 * 38, 0)
    } finally {
      reset()
    }
  })
})

// ── SUB-53: audio-first ─────────────────────────────────────────────────────
// A translated verse routinely runs much longer than its original. Drawn
// against the imported file's clock the error accumulates, so by the fourth
// verse the translation sits under a completely different one. Audio-first
// gives every verse as much room as its longer side, laid end to end.

describe("TimelineEditor — audio-first mode", () => {
  beforeEach(() => { topOwner.value = 1 })

  const SOURCE_ID = "audio-f1-1690000000-shared.mp3"
  const dubbed = (id: string, start: number, end: number, takeMs?: number): CellData => {
    const takeId = `audio-${id}-1700000000-take.webm`
    return cell({
      id, medium: "media", startTime: start, endTime: end, original: id,
      ...(takeMs != null ? { selectedAudioId: takeId } : {}),
      attachments: {
        ...(takeMs != null
          ? { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: takeMs } }
          : {}),
        [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
      },
    } as unknown as Partial<CellData>)
  }
  // v1: original 6s, translation 11s. v2: original 10s, translation 4s.
  const verses = [dubbed("v1", 0, 6, 11_000), dubbed("v2", 6, 16, 4_000)]

  const px = (el: Element, key: "left" | "width") => parseFloat((el as HTMLElement).style[key])

  // Tooltip provider included: chip hover text lives on AppTooltip now.
  const renderAt = (mode: "dubbing" | "audioFirst", extra: Record<string, unknown> = {}) =>
    renderWithTooltips(
      <TimelineEditor
        fileId="af1" coreMediaUrl={null} editable cells={verses}
        timingMode={mode}
        onRetimeSubtitle={() => {}}
        onRetimeTarget={() => {}} onTrimTarget={() => {}}
        {...extra}
      />,
    )

  it("spaces the originals out so a verse begins only after the last one has finished", () => {
    const { container } = renderAt("audioFirst")
    const lane = container.querySelector('[data-variant="dialogue"]')!
    const v1 = lane.querySelector('[data-testid="tl-card-v1"]')!
    const v2 = lane.querySelector('[data-testid="tl-card-v2"]')!
    const chip1 = screen.getByTestId("tl-target-v1")
    // v2's original waits for v1's TRANSLATION, not v1's original.
    expect(px(v2, "left")).toBeGreaterThanOrEqual(px(chip1, "left") + px(chip1, "width") - 0.5)
    // …and each original is drawn as long as it sounds: v1's whole 6 s, v2's
    // 10 s cut at its 4 s take (AQU-2204: only the recordings set a line's length).
    expect(px(v1, "width") / px(v2, "width")).toBeCloseTo(6 / 4, 5)
  })

  it("a verse's two sides share a left edge", () => {
    const { container } = renderAt("audioFirst")
    for (const id of ["v1", "v2"]) {
      const card = container.querySelector(`[data-variant="dialogue"] [data-testid="tl-card-${id}"]`)!
      expect(px(screen.getByTestId(`tl-target-${id}`), "left")).toBeCloseTo(px(card, "left"), 5)
    }
  })

  it("following the recordings, the readout shows the recording's length and no source timing (AQU-2204)", () => {
    renderAt("audioFirst", { initialSelectedCellId: "v1" })
    // v1: original 6s, translation 11s. The original's 6s is a SOURCE timing,
    // which a file following its recordings shows nowhere (Sam, Oct 26).
    expect(screen.queryByTestId("tl-detail-src-duration")).toBeNull()
    expect(screen.getByTestId("tl-detail-tgt-duration")).toHaveTextContent("Target: 11.0s")
    expect(screen.queryByTestId("tl-detail-dub-range")).toBeNull()
  })

  it("following the recordings, the source rows' cards show no time range; following the source they do (AQU-2204)", () => {
    const { container, unmount } = renderAt("audioFirst")
    const sourceCard = container.querySelector('[data-variant="dialogue"] [data-testid="tl-card-v1"]')!
    expect(sourceCard.textContent).not.toMatch(/\d:\d\d/)
    unmount()
    const dub = renderAt("dubbing")
    const dubCard = dub.container.querySelector('[data-variant="dialogue"] [data-testid="tl-card-v1"]')!
    expect(dubCard.textContent).toMatch(/0:00\.0–0:06\.0/)
  })

  it("running long stops being a warning, and says how it compares instead", async () => {
    renderAt("audioFirst")
    const chip = screen.getByTestId("tl-target-v1")
    expect(chip).toHaveAttribute("data-overflow", "none")
    expect(chip).toHaveAttribute("data-ratio", (11 / 6).toFixed(2))
    // AQU-2260: the take's details are at the top of its right-click menu.
    fireEvent.contextMenu(chip, { button: 2 })
    expect((await screen.findByTestId("tl-take-details-v1")).textContent).toMatch(/11\.0s — 1\.8× the original/)
    // The same take in dubbing mode is still flagged for running past its verse.
    renderAt("dubbing")
    expect(screen.getAllByTestId("tl-target-v1")[1]).toHaveAttribute("data-overflow", "overlap")
  })

  it("chips can still be trimmed but no longer dragged sideways", () => {
    renderAt("audioFirst")
    expect(screen.getByTestId("tl-target-v1-handle-l")).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByTestId("tl-target-v1"), { clientX: 10 })
    fireEvent.pointerMove(window, { clientX: 200 })
    fireEvent.pointerUp(window, { clientX: 200 })
    // Nothing to retime to — position is computed, so the drag is inert.
    expect(px(screen.getByTestId("tl-target-v1"), "left")).toBe(0)
  })

  it("hides the snap toggle, and below project lead shows the timing as plain text, who can change it on a click (AQU-2204, board 55, AQU-2260)", async () => {
    // Without `onChangeTimingMode` (below the project-lead floor) the choice
    // renders as plain text — same testids, so browser passes read the mode
    // identically either way — and a click on it says who can change it
    // (AQU-2260: never on hover).
    renderAt("audioFirst")
    expect(inTimelineSettings(() => screen.getByTestId("tl-follow-toggle"))).toBeInTheDocument()
    expect(screen.queryByTestId("tl-snap-toggle")).toBeNull()
    expect(screen.getByTestId("tl-timing-mode")).toHaveAttribute("data-mode", "audioFirst")
    expect(screen.getByTestId("tl-timing-mode")).toHaveAttribute("data-locked", "role")
    const label = screen.getByTestId("tl-timing-mode-audioFirst")
    expect(label.tagName).toBe("SPAN")
    // Board 55, option E: no "Timing:" label, and no (i) in the bar.
    expect(label).toHaveTextContent(/^Follows recordings$/)
    expect(screen.queryByTestId("tl-timing-mode-trigger")).toBeNull()
    expect(screen.queryByTestId("tl-timing-mode-info")).toBeNull()
    // The other choice renders nothing at all below the floor.
    expect(screen.queryByTestId("tl-timing-mode-dubbing")).toBeNull()
    await expectClickNote(screen.getByTestId("tl-timing-mode-reason"), /Only a project lead or above can change/)
  })

  it("from project lead up, Timing is a dropdown of two choices that changes THIS file (AQU-2204)", async () => {
    const onChange = vi.fn()
    renderAt("audioFirst", { onChangeTimingMode: onChange })
    const trigger = screen.getByTestId("tl-timing-mode-trigger")
    // Board 55, option E: the choice and a chevron; "Timing" is its hover text.
    expect(trigger).toHaveTextContent(/^Follows recordings$/)
    await expectTooltip(trigger, /^Timing$/)
    fireEvent.click(trigger)
    const active = await screen.findByTestId("tl-timing-mode-audioFirst")
    const other = screen.getByTestId("tl-timing-mode-dubbing")
    // Each choice carries its one line.
    expect(active).toHaveTextContent(/Lines play back to back, each as long as its recording/)
    expect(other).toHaveTextContent(/Lines keep their times from the source, and its pauses stay\./)
    expect(active).toHaveAttribute("aria-checked", "true")
    expect(other).toHaveAttribute("aria-checked", "false")
    // Picking the other choice requests it, for THIS file.
    fireEvent.click(other)
    expect(onChange).toHaveBeenCalledWith("dubbing")
  })

  it("picking the choice the file already has changes nothing (AQU-2204)", async () => {
    const onChange = vi.fn()
    renderAt("audioFirst", { onChangeTimingMode: onChange })
    fireEvent.click(screen.getByTestId("tl-timing-mode-trigger"))
    fireEvent.click(await screen.findByTestId("tl-timing-mode-audioFirst"))
    expect(onChange).not.toHaveBeenCalled()
  })

  it("the menu as drawn on board 22: a heading, each choice's file length and the muting line (AQU-2204)", async () => {
    renderAt("dubbing", { onChangeTimingMode: vi.fn() })
    // Board 55: no length in the bar — the menu gives each choice's.
    expect(screen.queryByTestId("tl-timing-length")).toBeNull()
    fireEvent.click(screen.getByTestId("tl-timing-mode-trigger"))
    const heading = await screen.findByTestId("tl-timing-menu-heading")
    expect(heading).toHaveTextContent("What decides how long each line is")
    // What the bar's (i) said is beside the heading now. It opens in place,
    // under the heading, on a click, and shuts on a second one; hovering opens
    // nothing (Sam, Oct 28: an (i) is a click, never a hover).
    const info = within(heading).getByTestId("tl-timing-mode-info")
    const infoText = screen.getByTestId("tl-timing-mode-info-text")
    expect(infoText).toHaveAttribute("data-open", "false")
    expect(infoText).toHaveTextContent(/Switching changes no recordings and no times/)
    await userEvent.setup().hover(info)
    expect(screen.queryByRole("tooltip")).toBeNull()
    fireEvent.click(info)
    expect(infoText).toHaveAttribute("data-open", "true")
    expect(screen.getByTestId("tl-timing-menu-heading")).toBeInTheDocument()
    fireEvent.click(info)
    expect(infoText).toHaveAttribute("data-open", "false")
    expect(screen.getByTestId("tl-timing-mode-dubbing-length")).toHaveTextContent("16.0 s")
    // Following the recordings each verse is as long as its take: 11 + 4.
    expect(screen.getByTestId("tl-timing-mode-audioFirst-length")).toHaveTextContent("15.0 s")
    expect(screen.getByTestId("tl-timing-menu-mute-note")).toHaveTextContent(
      "Muting a track only changes what you hear. It never moves anything.",
    )
  })

  it("with nothing to follow, Follows source is greyed out with why (AQU-2204, board 24)", async () => {
    const onChange = vi.fn()
    renderAt("audioFirst", { onChangeTimingMode: onChange, timingSourceUnavailable: true })
    expect(screen.getByTestId("tl-timing-mode")).toHaveAttribute("data-mode", "audioFirst")
    fireEvent.click(screen.getByTestId("tl-timing-mode-trigger"))
    const source = await screen.findByTestId("tl-timing-mode-dubbing")
    expect(source).toHaveAttribute("data-disabled")
    expect(source).toHaveTextContent("This file has no times and no source recording to follow.")
    expect(screen.queryByTestId("tl-timing-mode-dubbing-length")).toBeNull()
    fireEvent.click(source)
    expect(onChange).not.toHaveBeenCalled()
  })

  it("following the recordings, a pause someone left before a take is plain timeline, and the line keeps it (AQU-2204)", () => {
    const takeId = "audio-p1-1700000000-take.webm"
    const placed = cell({
      id: "p1", medium: "media", startTime: 0, endTime: 4, original: "p1", selectedAudioId: takeId,
      attachments: {
        [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: 2_000, targetOffsetMs: 500 },
        [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
      },
    } as unknown as Partial<CellData>)
    renderWithTooltips(
      <TimelineEditor
        fileId="pz" coreMediaUrl={null} editable cells={[placed]} timingMode="audioFirst"
        onRetimeSubtitle={() => {}} onRetimeTarget={() => {}} onTrimTarget={() => {}}
      />,
    )
    // Sam, Oct 28: the silence is drawn as nothing — no band, no words.
    expect(screen.queryByTestId("tl-target-lead-p1")).toBeNull()
    expect(screen.queryByRole("img", { name: /pause/i })).toBeNull()
    // …but it is still the line's: the 2 s take starts half a second in, and
    // the line is 2.5 s long (its text card spans pause and take).
    const take = screen.getByTestId("tl-target-p1")
    const perSec = px(take, "width") / 2
    expect(px(take, "left")).toBeCloseTo(0.5 * perSec, 0)
    expect(px(screen.getByTestId("tl-card-p1"), "width")).toBeCloseTo(2.5 * perSec, 0)
  })

  // AQU-2215 (Sam, Oct 27, ETEN demo): "it should still be possible for me to
  // move a recorded take around in the timeline." Following the recordings a
  // take is NOT locked to the front of its line — dragging it right leaves a
  // pause before it, dragging it left shortens that pause back to none. What
  // is stored is the pause, measured from the line's own start, never the
  // programme second the chip was dropped on.
  describe("following the recordings, a take still moves inside its line (AQU-2215)", () => {
    const takeId = "audio-p1-1700000000-take.webm"
    const placedCell = (offsetMs?: number) =>
      cell({
        id: "p1", medium: "media", startTime: 0, endTime: 4, original: "p1", selectedAudioId: takeId,
        attachments: {
          [takeId]: {
            type: "audio", url: "frontier-audio://take", durationMs: 2_000,
            ...(offsetMs != null ? { targetOffsetMs: offsetMs } : {}),
          },
          [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
        },
      } as unknown as Partial<CellData>)

    const renderOne = (offsetMs: number | undefined, onRetimeTarget: () => void) =>
      renderWithTooltips(
        <TimelineEditor
          fileId="pz" coreMediaUrl={null} editable cells={[placedCell(offsetMs)]} timingMode="audioFirst"
          onRetimeSubtitle={() => {}} onRetimeTarget={onRetimeTarget} onTrimTarget={() => {}}
        />,
      )

    /** The chip's own px/s, so the drag does not depend on the default zoom. */
    const chipPxPerSec = (chip: Element) => px(chip, "width") / 2

    it("dragging the take right stores the pause it leaves before its line", () => {
      const onRetimeTarget = vi.fn()
      renderOne(undefined, onRetimeTarget)
      const chip = screen.getByTestId("tl-target-p1")
      const perSec = chipPxPerSec(chip)
      fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 400 + perSec })
      fireEvent.pointerUp(window, { clientX: 400 + perSec })
      // Dragged 1 s right on a line starting at file second 0 → a 1 s pause,
      // so the anchor stored is 1. Before this, the handler was withheld
      // entirely in this mode and the chip could not be dragged at all.
      expect(onRetimeTarget).toHaveBeenCalledTimes(1)
      const [cellId, anchorSec] = onRetimeTarget.mock.calls[0] as [string, number]
      expect(cellId).toBe("p1")
      expect(anchorSec).toBeCloseTo(1, 2)
    })

    it("dragging it back past the line's start shortens the pause to none, never below", () => {
      const onRetimeTarget = vi.fn()
      // Starts with a 1.5 s pause already.
      renderOne(1_500, onRetimeTarget)
      const chip = screen.getByTestId("tl-target-p1")
      const perSec = chipPxPerSec(chip)
      fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 400 - perSec * 5 })
      fireEvent.pointerUp(window, { clientX: 400 - perSec * 5 })
      const [, anchorSec] = onRetimeTarget.mock.calls[0] as [string, number]
      // The line's own start — a take never begins before the line it performs.
      expect(anchorSec).toBeCloseTo(0, 2)
    })

    it("a take of unknown length stays locked — there is no pause it could hold", () => {
      const onRetimeTarget = vi.fn()
      const vague = cell({
        id: "p1", medium: "media", startTime: 0, endTime: 4, original: "p1", selectedAudioId: takeId,
        attachments: {
          [takeId]: { type: "audio", url: "frontier-audio://take" },
          [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
        },
      } as unknown as Partial<CellData>)
      renderWithTooltips(
        <TimelineEditor
          fileId="pz" coreMediaUrl={null} editable cells={[vague]} timingMode="audioFirst"
          onRetimeSubtitle={() => {}} onRetimeTarget={onRetimeTarget} onTrimTarget={() => {}}
        />,
      )
      const chip = screen.getByTestId("tl-target-p1")
      fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 500 })
      fireEvent.pointerUp(window, { clientX: 500 })
      // A placement the programme would not read back must not be stored: the
      // chip would simply spring straight back to the front of its line.
      expect(onRetimeTarget).not.toHaveBeenCalled()
    })
  })

  // AQU-2267 (Sam, Oct 29: "B makes the most sense"): a move moves a take by
  // the same distance in both timings. The LOTE sermon's line 2 take sits
  // 1.0 s before its line following the source; following the recordings it
  // starts on its line. Dragged 0.2 s right there, it must be stored at −0.8 s
  // following the source and +0.2 s following the recordings — before, the
  // one place it had became "line start + 0.2" in both.
  describe("a move carries across both timings (AQU-2267)", () => {
    const sermonTake = (id: string) => `audio-${id}-1700000000-take.webm`
    const sermonLine = (id: string, startTime: number, endTime: number, take: Record<string, number>) =>
      cell({
        id, medium: "media", startTime, endTime, original: id, selectedAudioId: sermonTake(id),
        attachments: {
          [sermonTake(id)]: { type: "audio", url: "frontier-audio://take", slot: "recording", ...take },
          [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
        },
      } as unknown as Partial<CellData>)
    const sermon = () => [
      sermonLine("l1", 0, 3.2, { durationMs: 2_600 }),
      sermonLine("l2", 3.4, 7, { durationMs: 4_600, targetOffsetMs: -1_000 }),
      sermonLine("l3", 7.3, 8.4, { durationMs: 1_700, targetOffsetMs: 203 }),
    ]
    const renderSermon = (mode: "dubbing" | "audioFirst", onRetimeTarget: () => void) =>
      renderWithTooltips(
        <TimelineEditor
          fileId="lote" coreMediaUrl={null} editable cells={sermon()} timingMode={mode}
          onRetimeSubtitle={() => {}} onRetimeTarget={onRetimeTarget} onTrimTarget={() => {}}
        />,
      )
    const dragBy = (chip: Element, sec: number) => {
      // Measured off line 1's take (2.6 s, drawn whole): line 2's leads into
      // it following the source, so it is drawn short at rest.
      const perSec = px(screen.getByTestId("tl-target-l1"), "width") / 2.6
      fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 400 + perSec * sec })
      fireEvent.pointerUp(window, { clientX: 400 + perSec * sec })
    }

    it("0.2 s right following the recordings: −0.8 s following the source, +0.2 s following the recordings", () => {
      const onRetimeTarget = vi.fn()
      renderSermon("audioFirst", onRetimeTarget)
      dragBy(screen.getByTestId("tl-target-l2"), 0.2)
      expect(onRetimeTarget).toHaveBeenCalledTimes(1)
      const [cellId, , audioId, place] = onRetimeTarget.mock.calls[0] as [string, number, string, unknown]
      expect([cellId, audioId]).toEqual(["l2", sermonTake("l2")])
      expect(place).toEqual({ targetOffsetMs: -800, recordingsOffsetMs: 200 })
    })

    it("0.5 s left following the source: −1.5 s there, and the same 0.5 s back over line 1's take following the recordings (AQU-2432)", () => {
      // Before AQU-2432 it stopped on its line's start following the recordings.
      const onRetimeTarget = vi.fn()
      renderSermon("dubbing", onRetimeTarget)
      dragBy(screen.getByTestId("tl-target-l2"), -0.5)
      const [, , , place] = onRetimeTarget.mock.calls[0] as [string, number, string, unknown]
      expect(place).toEqual({ targetOffsetMs: -1_500, recordingsOffsetMs: -500 })
    })
  })

  it("picking a choice closes the menu (AQU-2204)", async () => {
    renderAt("dubbing", { onChangeTimingMode: vi.fn() })
    fireEvent.click(screen.getByTestId("tl-timing-mode-trigger"))
    fireEvent.click(await screen.findByTestId("tl-timing-mode-audioFirst"))
    await waitFor(() => expect(screen.queryByTestId("tl-timing-mode-audioFirst")).toBeNull())
  })

  it("following the recordings, a file with no times lays its lines out at stand-in lengths, dashed and with no times (AQU-2204)", async () => {
    const book = [
      cell({ id: "b1", medium: "text", original: "In the days when the judges ruled, there was a famine in the land." }),
      cell({ id: "b2", medium: "text", original: "Short." }),
    ]
    const { container } = renderWithTooltips(
      <TimelineEditor fileId="bk" coreMediaUrl={null} editable cells={book} timingMode="audioFirst" onRetimeSubtitle={() => {}} />,
    )
    const c1 = container.querySelector('[data-testid="tl-card-b1"]')!
    const c2 = container.querySelector('[data-testid="tl-card-b2"]')!
    for (const card of [c1, c2]) {
      expect(card).toHaveAttribute("data-stand-in")
      expect(card.textContent).not.toMatch(/\d:\d\d/)
    }
    // The longer verse takes longer to read, so it takes more room; the short
    // one is held at the 1.5 s floor.
    expect(px(c1, "width")).toBeGreaterThan(px(c2, "width") * 2)
    // ONE explanation of the dashed lines — with the Timing control since
    // board 55 (a click on its text here, below project lead; the menu's foot
    // for a lead), not an (i) in the bar, and never on hover (AQU-2260).
    // Nothing is parked in the Untimed strip.
    expect(screen.queryByTestId("tl-stand-in-info")).toBeNull()
    await expectClickNote(screen.getByTestId("tl-timing-mode-reason"), /at a stand-in length worked out from its text/)
    expect(screen.queryByTestId("tl-untimed-b1")).toBeNull()
  })

  it("following the recordings, a recorded verse with no times draws its take in its slot (AQU-2204)", () => {
    const take = "audio-b1-1700000000-take.webm"
    const book = [
      cell({
        id: "b1", medium: "text", original: "In the days when the judges ruled.",
        selectedAudioId: take,
        attachments: { [take]: { type: "audio", url: "frontier-audio://take", durationMs: 4_000 } },
      } as Partial<CellData>),
      cell({ id: "b2", medium: "text", original: "There was a famine in the land." }),
    ]
    const { container } = renderWithTooltips(
      <TimelineEditor fileId="bk" coreMediaUrl={null} editable cells={book} timingMode="audioFirst" onRetimeSubtitle={() => {}} />,
    )
    // The recorded verse is a real slot, not a stand-in, and its take is on the
    // Target audio row; the unrecorded one is the stand-in.
    expect(container.querySelector('[data-testid="tl-card-b1"]')).not.toHaveAttribute("data-stand-in")
    expect(container.querySelector('[data-testid="tl-card-b2"]')).toHaveAttribute("data-stand-in")
    expect(container.querySelectorAll('[data-testid="tl-target-lane"] [data-testid^="tl-target-"]').length).toBeGreaterThan(0)
  })

  it("following the source, a file with no times keeps its lines in the Untimed strip, as before (AQU-2204)", () => {
    const book = [cell({ id: "b1", medium: "text", original: "In the beginning." })]
    renderWithTooltips(
      <TimelineEditor fileId="bk" coreMediaUrl={null} editable cells={book} timingMode="dubbing" onRetimeSubtitle={() => {}} />,
    )
    expect(screen.getByTestId("tl-untimed-b1")).toBeInTheDocument()
    expect(screen.queryByTestId("tl-stand-in-info")).toBeNull()
  })

  it("a file with a film can still be switched by a lead — nothing ever locks (Oct 27–28)", async () => {
    const onChange = vi.fn()
    renderAt("dubbing", { onChangeTimingMode: onChange, coreMediaUrl: "https://cdn.test/ep1/master.m3u8" })
    const control = screen.getByTestId("tl-timing-mode")
    expect(control).not.toHaveAttribute("data-locked")
    fireEvent.click(screen.getByTestId("tl-timing-mode-trigger"))
    fireEvent.click(await screen.findByTestId("tl-timing-mode-audioFirst"))
    expect(onChange).toHaveBeenCalledWith("audioFirst")
  })

  // Sam, 2026-10-15: the Bluetooth note sits beside the timing switch, its
  // explanation behind an info button — not a full line. AQU-2260 (Oct 29):
  // plain amber text, not a pill (no border, no fill), the (i) a click note.
  it("says Bluetooth in plain amber text after the timing switch, the full message behind its (i)", async () => {
    mockOutputLatencySec = 0.178
    try {
      renderAt("dubbing", { onChangeTimingMode: vi.fn() })
      const pill = screen.getByTestId("tl-output-latency-note")
      expect(pill).toHaveTextContent(/^Bluetooth$/)
      expect(pill.className).not.toMatch(/\bborder\b|\bbg-|rounded-md|px-1\.5/)
      expect(pill.className).toMatch(/text-amber-700/)
      const switchEl = screen.getByTestId("tl-timing-mode")
      expect(switchEl.compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(switchEl.parentElement).toBe(pill.parentElement)
      expect(screen.queryByText(/arrives a moment after the app sends it/)).toBeNull()
      fireEvent.click(screen.getByRole("button", { name: "About playing through Bluetooth" }))
      expect(await screen.findByText(/arrives a moment after the app sends it/)).toBeInTheDocument()
    } finally {
      mockOutputLatencySec = 0
    }
  })

  it("shows no Bluetooth note on a wired or measured output", () => {
    renderAt("dubbing", { onChangeTimingMode: vi.fn() })
    expect(screen.queryByTestId("tl-output-latency-note")).toBeNull()
  })

  it("following the recordings, a linked film is never hidden and no note says it is (AQU-2253)", () => {
    render(
      <TimelineEditor
        fileId="af2" coreMediaUrl="http://v.test/a.mp4" editable cells={verses}
        timingMode="audioFirst" onRetimeSubtitle={() => {}}
      />,
    )
    expect(screen.queryByTestId("tl-video-hidden-note")).toBeNull()
    expect(screen.queryByText(/linked video is hidden/i)).toBeNull()
  })

  it("clicking a verse seeks to it on the ASSEMBLED clock, not the file's", () => {
    const onSeekToTime = vi.fn()
    const { container } = renderAt("audioFirst", { onSeekToTime })
    fireEvent.click(container.querySelector('[data-variant="dialogue"] [data-testid="tl-card-v2"]')!)
    // v2 sits at 11s in the assembled passage; in the file it starts at 6s.
    expect(onSeekToTime).toHaveBeenCalledWith(11)
  })

  it("dubbing mode is untouched — cards stay where they are in the file", () => {
    const { container } = renderAt("dubbing")
    const v2 = container.querySelector('[data-variant="dialogue"] [data-testid="tl-card-v2"]')!
    expect(px(v2, "left")).toBeCloseTo(px(container.querySelector('[data-variant="dialogue"] [data-testid="tl-card-v1"]')!, "width"), 5)
    expect(inTimelineSettings(() => screen.getByTestId("tl-snap-toggle"))).toBeInTheDocument()
  })
})

// AQU-928: transcribing a section used to mean finding a Transcribe button
// inside one clip's expanded audio panel in the table below — so the only
// discoverable action was "transcribe everything". The timeline now carries a
// visible, selection-scoped transcribe row, and a chip click can build that
// selection with a modifier.
describe("TimelineEditor — section-scoped transcription (AQU-928)", () => {
  beforeEach(() => { topOwner.value = 1 })

  // Three media sections, each with its own source clip, plus one section with
  // no recording at all (nothing to transcribe).
  const sections = () => [
    cell({ id: "d1", original: "one", medium: "media", startTime: 0, endTime: 2, selectedAudioId: "f1-a1" }),
    cell({ id: "d2", original: "two", medium: "media", startTime: 2, endTime: 4, selectedAudioId: "f1-a2" }),
    cell({ id: "d3", original: "three", medium: "media", startTime: 4, endTime: 6, selectedAudioId: "f1-a3" }),
    cell({ id: "d4", original: "four", medium: "media", startTime: 6, endTime: 8 }),
  ]

  const renderBar = (over: Partial<React.ComponentProps<typeof TimelineEditor>> = {}) => {
    const onTranscribeSections = vi.fn()
    const view = render(
      <TimelineEditor
        fileId="f1"
        coreMediaUrl={null}
        editable
        cells={sections()}
        onRetimeSubtitle={() => {}}
        onTranscribeSections={onTranscribeSections}
        {...over}
      />,
    )
    return { ...view, onTranscribeSections }
  }

  const dialogueCard = (container: HTMLElement, id: string) =>
    container.querySelector(`[data-variant="dialogue"] [data-testid="tl-card-${id}"]`)! as HTMLElement

  // STAGE 3e: THERE IS NO PERMANENT ROW ANY MORE. It used to sit under the
  // lanes whether or not anything was selected, saying "No section selected"
  // beside a greyed-out button — Sam, 2026-08-25: "a whole separate vertical
  // section of the screen dedicated to one little button." The controls live in
  // the text header now and appear only when there is something to act on.
  it("shows nothing until a section is selected", () => {
    const { container } = renderBar()
    expect(screen.queryByTestId("tl-transcribe-controls")).toBeNull()
    expect(screen.queryByTestId("tl-transcribe-count")).toBeNull()
    // …and the moment one is, they are there — inside the text header, not in a
    // row of their own.
    fireEvent.click(dialogueCard(container, "d2"))
    const controls = screen.getByTestId("tl-transcribe-controls")
    expect(controls).toBeInTheDocument()
    expect(controls.closest('[data-testid="tl-dialogue-header"]')).not.toBeNull()
  })

  // The gate is "don't pass the callback" — a read-only user is not offered a
  // run whose events the server would reject.
  it("omits the controls entirely when transcription is not offered", () => {
    const { container } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={sections()} onRetimeSubtitle={() => {}}
      />,
    )
    fireEvent.click(dialogueCard(container, "d2"))
    expect(screen.queryByTestId("tl-transcribe-controls")).toBeNull()
  })

  it("a plain chip click arms the row for exactly that one section", () => {
    const { container, onTranscribeSections } = renderBar()
    fireEvent.click(dialogueCard(container, "d2"))
    expect(screen.getByTestId("tl-transcribe-count")).toHaveTextContent("1 section selected")
    expect(screen.getByTestId("tl-transcribe-selection")).toHaveTextContent("Transcribe section")
    fireEvent.click(screen.getByTestId("tl-transcribe-selection"))
    expect(onTranscribeSections).toHaveBeenCalledWith(["d2"])
  })

  it("⌘-click adds sections, and transcribes exactly those — not the whole file", () => {
    const { container, onTranscribeSections } = renderBar()
    fireEvent.click(dialogueCard(container, "d1"))
    fireEvent.click(dialogueCard(container, "d3"), { metaKey: true })
    expect(screen.getByTestId("tl-transcribe-count")).toHaveTextContent("2 sections selected")
    expect(screen.getByTestId("tl-transcribe-selection")).toHaveTextContent("Transcribe 2 sections")
    fireEvent.click(screen.getByTestId("tl-transcribe-selection"))
    expect(onTranscribeSections).toHaveBeenCalledWith(["d1", "d3"])
  })

  it("Shift-click selects the range between the anchor and the clicked chip", () => {
    const { container, onTranscribeSections } = renderBar()
    fireEvent.click(dialogueCard(container, "d1"))
    fireEvent.click(dialogueCard(container, "d3"), { shiftKey: true })
    fireEvent.click(screen.getByTestId("tl-transcribe-selection"))
    expect(onTranscribeSections).toHaveBeenCalledWith(["d1", "d2", "d3"])
  })

  it("a ⌘-click builds the selection WITHOUT yanking playback or the text table", () => {
    const onSeekToTime = vi.fn()
    const onChipActivated = vi.fn()
    const { container } = renderBar({ onSeekToTime, onChipActivated })
    fireEvent.click(dialogueCard(container, "d1"))
    expect(onChipActivated).toHaveBeenCalledTimes(1)
    onSeekToTime.mockClear()
    onChipActivated.mockClear()
    fireEvent.click(dialogueCard(container, "d3"), { metaKey: true })
    expect(onChipActivated).not.toHaveBeenCalled()
    expect(onSeekToTime).not.toHaveBeenCalled()
  })

  it("rings the extra sections distinctly from the primary chip", () => {
    const { container } = renderBar()
    fireEvent.click(dialogueCard(container, "d1"))
    fireEvent.click(dialogueCard(container, "d3"), { metaKey: true })
    expect(dialogueCard(container, "d1")).not.toHaveAttribute("data-multi-selected")
    expect(dialogueCard(container, "d3")).toHaveAttribute("data-multi-selected")
  })

  it("counts a section with no recording as selected but not transcribable", () => {
    const { container, onTranscribeSections } = renderBar()
    fireEvent.click(dialogueCard(container, "d1"))
    fireEvent.click(dialogueCard(container, "d4"), { metaKey: true })
    expect(screen.getByTestId("tl-transcribe-count")).toHaveTextContent("2 sections selected")
    // The button promises only the work that can actually run.
    expect(screen.getByTestId("tl-transcribe-selection")).toHaveTextContent("Transcribe section")
    fireEvent.click(screen.getByTestId("tl-transcribe-selection"))
    expect(onTranscribeSections).toHaveBeenCalledWith(["d1"])
  })

  it("⌘-clicking the primary chip hands the strip to the next selected section", () => {
    const { container } = renderBar()
    fireEvent.click(dialogueCard(container, "d1"))
    fireEvent.click(dialogueCard(container, "d3"), { metaKey: true })
    fireEvent.click(dialogueCard(container, "d1"), { metaKey: true })
    expect(screen.getByTestId("tl-transcribe-count")).toHaveTextContent("1 section selected")
    expect(screen.getByTestId("tl-detail")).toHaveAttribute("data-cell-id", "d3")
  })

  // Clearing now takes the whole group off screen with it, rather than leaving
  // a disabled button behind — which is the same change read from the other end.
  it("Clear selection empties the scope and takes the controls with it", () => {
    const { container } = renderBar()
    fireEvent.click(dialogueCard(container, "d1"))
    expect(screen.getByTestId("tl-transcribe-count")).toHaveTextContent("1 section selected")
    fireEvent.click(screen.getByTestId("tl-transcribe-clear"))
    expect(screen.queryByTestId("tl-transcribe-controls")).toBeNull()
  })
})

// AQU-646 stage 2: the Source-audio row has two possible tenants, and the CELLS
// decide which. An imported recording gets its dialogue lane, as always. A
// subtitle file — no media cells at all — gets the AUDIO VTT's cues: a hidden
// sibling file transcribing the film's own speech, drawn as chips with a dashed
// empty chip over each stretch where nobody talks. The stage-1 "band" (the
// film's audio, notionally split at the SUBTITLE timestamps) is gone; the film's
// soundtrack gets no row, ever.
describe("TimelineEditor — the Source-audio row (the audio VTT's cues)", () => {
  const VIDEO = "https://cdn/episode.m3u8"
  const subtitleCells = [
    cell({ id: "s1", original: "One", medium: "text", startTime: 41.792, endTime: 43.043 }),
    cell({ id: "s2", original: "Two", medium: "text", startTime: 50, endTime: 52 }),
  ]
  // The sibling's cells: transcript in `original`, seconds, and NO medium —
  // they are neither this file's text nor anybody's media.
  const audioCues = [
    cell({ id: "c1", original: "Whoa there", startTime: 10, endTime: 20 }),
    cell({ id: "c2", original: "Easy now", startTime: 30, endTime: 40 }),
  ]
  // An imported recording: media cells backed by the shared file-seeded clip.
  const importedMedia = [
    cell({
      id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10,
      attachments: { "audio-f1-1690000000-shared.mp3": { type: "audio", url: "frontier-audio://src" } },
    } as Partial<CellData>),
  ]

  // The rows a subtitle file derives, with and without an audio VTT imported.
  const subtitleTracks = (hasAudioCues: boolean) =>
    deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues })

  beforeEach(() => resetVideoDurationsForTests())

  it("draws each audio cue as the SAME card an mp3 import's source row uses", () => {
    setVideoDurationSec(VIDEO, 120)
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={subtitleCells}
        tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
      />,
    )
    const lane = screen.getByTestId("tl-source-regions")
    expect(within(lane).getAllByTestId(/^tl-card-/)).toHaveLength(2)
    expect(within(lane).getByText("Whoa there")).toBeInTheDocument()
  })

  it("the row's trailing silence runs to the end of the footage", () => {
    setVideoDurationSec(VIDEO, 120)
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={subtitleCells}
        tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
      />,
    )
    // The last cue ends at 40s; 40→120 is a real, reachable chip.
    const gaps = screen.getAllByTestId("tl-source-gap")
    const last = gaps[gaps.length - 1]
    expect(Number(last.getAttribute("data-region-end"))).toBe(120)
  })

  it("still draws the row before the footage's length is known", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={subtitleCells}
        tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
      />,
    )
    // Spans the cues, exactly as the row did before — no crash, no empty row.
    const lane = screen.getByTestId("tl-source-regions")
    expect(within(lane).getAllByTestId(/^tl-card-/)).toHaveLength(2)
  })

  // THE LAYOUT-FLOOR GUARD, and the reason this test does not go anywhere near a
  // row. `subtitleFileWithFootage` also feeds the layout's duration floor, which
  // is the only thing that makes the track longer than its last cue. Couple that
  // floor to "has audio cues" by accident and the final minutes of a 70-minute
  // episode become unreachable on EVERY row at once, with nothing on screen to
  // suggest they exist. The band that used to demonstrate this is gone, and the
  // floor was never about the band.
  it("reaches the end of the footage with no audio VTT imported at all", () => {
    localStorage.removeItem("aquilla:timelineZoom:floorfile")
    setVideoDurationSec(VIDEO, 120)
    render(
      <TimelineEditor
        fileId="floorfile" coreMediaUrl={VIDEO} editable cells={subtitleCells}
        tracks={subtitleTracks(false)} onRetimeSubtitle={() => {}}
      />,
    )
    // The last cue ends at 52s; the scrolling track runs to the footage's 120.
    const track = screen.getByTestId("tl-scroll").firstElementChild as HTMLElement
    expect(parseFloat(track.style.width) / ZOOM_DEFAULT).toBeGreaterThanOrEqual(120)
    // …and there is no Source-audio row to have done it for us.
    expect(screen.queryByTestId("tl-source-regions")).not.toBeInTheDocument()
  })

  // Stage 2 withheld this button here and gave the film's mute to the video
  // pane, reasoning that it could only reach the play queue's own elements and a
  // subtitle file has none. That was already untrue by the end of that stage:
  // MediaVideoPane reads the audibility flag directly and mutes its element from
  // it. So the button works, and 2026-08-14 it came back — this row IS the
  // source audio, the way the row below is the target audio, and the pair
  // carries the same control. (The picture itself has none; the only other copy
  // is the playback bar's, on the same flag.)
  it("gives the Source-audio row its speaker on a subtitle file, naming the film", () => {
    setVideoDurationSec(VIDEO, 120)
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={subtitleCells}
        tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
      />,
    )
    const speaker = screen.getByTestId("tl-mute-source")
    // Named for what actually goes quiet. On this file the row's cues are
    // timings over the FILM's soundtrack, and "source audio" would be true but
    // useless at the moment of clicking.
    expect(speaker).toHaveAttribute("aria-label", "Mute the film's own sound")
  })

  it("leaves the target row's speaker button alone", () => {
    setVideoDurationSec(VIDEO, 120)
    // AQU-1682: the Target audio row has a speaker once it holds a take.
    const TAKE = "audio-s1-1700000000-take.webm"
    const withTake = [
      cell({
        ...subtitleCells[0], selectedAudioId: TAKE,
        attachments: { [TAKE]: { type: "audio", url: "frontier-audio://take" } },
      } as Partial<CellData>),
      subtitleCells[1],
    ]
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={withTake}
        tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
      />,
    )
    expect(screen.getByTestId("tl-mute-target")).toHaveAttribute("aria-pressed", "false")
  })

  // AQU-1682: a lane's mute button only where the lane has something to play.
  describe("a mute button only on a lane with something to play (AQU-1682)", () => {
    beforeEach(() => {
      localStorage.removeItem("aquilla:timelineAudibility:f1682")
    })

    it("gives an empty Target audio row no speaker", () => {
      setVideoDurationSec(VIDEO, 120)
      render(
        <TimelineEditor
          fileId="f1682" coreMediaUrl={VIDEO} editable cells={subtitleCells}
          tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
        />,
      )
      expect(screen.queryByTestId("tl-mute-target")).toBeNull()
      // The film still sounds, so the Source audio row keeps its speaker.
      expect(screen.getByTestId("tl-mute-source")).toBeInTheDocument()
    })

    it("gives the Source audio row no speaker when nothing on it plays (cues, no video, no recording)", () => {
      render(
        <TimelineEditor
          fileId="f1682" coreMediaUrl={null} editable cells={subtitleCells}
          tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
        />,
      )
      expect(screen.queryByTestId("tl-mute-source")).toBeNull()
    })

    it("keeps the Source audio row's speaker following the recordings: the film still sounds there (AQU-2253)", () => {
      setVideoDurationSec(VIDEO, 120)
      render(
        <TimelineEditor
          fileId="f1682" coreMediaUrl={VIDEO} editable cells={subtitleCells} timingMode="audioFirst"
          tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
        />,
      )
      expect(screen.getByTestId("tl-mute-source")).toBeInTheDocument()
    })

    it("keeps the Source audio row's speaker for an imported recording", () => {
      render(
        <TimelineEditor fileId="f1682" coreMediaUrl={null} editable cells={importedMedia} onRetimeSubtitle={() => {}} />,
      )
      expect(screen.getByTestId("tl-mute-source")).toBeInTheDocument()
    })

    it("keeps the button on a muted lane even when it has nothing to play, so it can be unmuted", () => {
      localStorage.setItem("aquilla:timelineAudibility:f1682", JSON.stringify({ source: true, target: false }))
      setVideoDurationSec(VIDEO, 120)
      render(
        <TimelineEditor
          fileId="f1682" coreMediaUrl={VIDEO} editable cells={subtitleCells}
          tracks={subtitleTracks(true)} audioCues={audioCues} onRetimeSubtitle={() => {}}
        />,
      )
      const target = screen.getByTestId("tl-mute-target")
      expect(target).toHaveAttribute("aria-pressed", "true")
      fireEvent.click(target)
      // Unmuted and still empty: now it goes.
      expect(screen.queryByTestId("tl-mute-target")).toBeNull()
    })
  })

  it("an imported recording keeps its gutter source speaker, and it still publishes", () => {
    localStorage.removeItem("aquilla:timelineAudibility:spk2")
    setVideoDurationSec(VIDEO, 120)
    render(
      <TimelineEditor fileId="spk2" coreMediaUrl={VIDEO} editable cells={importedMedia} onRetimeSubtitle={() => {}} />,
    )
    // The dialogue lane, not the cue row — media cells own this track.
    expect(screen.queryByTestId("tl-source-regions")).not.toBeInTheDocument()
    expect(screen.getAllByTestId("tl-lane")).toHaveLength(2)
    const speaker = screen.getByTestId("tl-mute-source")
    expect(speaker).toHaveAttribute("aria-pressed", "false")
    fireEvent.click(speaker)
    expect(screen.getByTestId("tl-mute-source")).toHaveAttribute("aria-pressed", "true")
    expect(lastAudibility).toMatchObject({ source: false, target: true })
    // Sam, Oct 29: a film file that already has a Source audio recording keeps
    // it as it was, mute and all; the film's row adds no second switch.
    expect(within(screen.getByTestId("tl-film-track-label")).queryByRole("button")).toBeNull()
  })

  // Round 8: the VTT's own timing is not ours to nudge, but a line added into
  // a silence still moves. Both cards live in the SAME lane, so this is the
  // test that would catch a lane-wide freeze pretending to be a per-cell one.
  //
  // 2026-08-20: the freeze now comes from the project TIMING LOCK rather than
  // from a film being linked. The old condition made unlocking a no-op on every
  // episode in the dubbing workflow, since they all have a film; the lock does
  // the same job without depending on that, and defaults to on. So this suite
  // states the lock explicitly — its subject is the per-cell exemption, not
  // where the freeze comes from.
  describe("imported cues are frozen, added lines are not", () => {
    // Scoped to the Subtitles track on purpose: it is the only row that may
    // retime anything, and other rows draw these same cells, so an unscoped
    // query could quietly start asserting against the wrong one.
    const gripsInSubtitleLane = (cardId: string) =>
      within(screen.getByTestId("tl-lane")).getByTestId(`tl-card-${cardId}`)
        .querySelectorAll(".cursor-ew-resize")

    it("no grips on an imported cue, grips on a line someone added", () => {
      setVideoDurationSec(VIDEO, 120)
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={VIDEO} editable
          timingLocked
          cells={[
            cell({ id: "imported", original: "One", medium: "text", startTime: 10, endTime: 20 }),
            cell({
              id: "added", original: "", medium: "text", startTime: 25, endTime: 28,
              metadata: { aquillaOrigin: { kind: "user-insert" } },
            } as Partial<CellData>),
          ]}
          onRetimeSubtitle={() => {}}
        />,
      )
      expect(gripsInSubtitleLane("imported")).toHaveLength(0)
      expect(gripsInSubtitleLane("added")).toHaveLength(2)
    })

    it("a linked film no longer freezes anything on its own", () => {
      // The regression this pair exists for: with the film as a second freeze
      // condition, unlocking could not thaw the one workflow that has films.
      setVideoDurationSec(VIDEO, 120)
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={VIDEO} editable
          timingLocked={false}
          cells={[cell({ id: "imported", original: "One", medium: "text", startTime: 10, endTime: 20 })]}
          onRetimeSubtitle={() => {}}
        />,
      )
      expect(gripsInSubtitleLane("imported")).toHaveLength(2)
    })

    it("SUB-36's subtitle mirror keeps its grips", () => {
      // The mirror cannot collide with the freeze — it exists only when there
      // ARE dialogue cells, and the freeze predicate needs there to be none —
      // but the predicate is scoped rather than trusted, so assert the other
      // side of it. deriveLanes only mirrors a media cell with a transcript.
      setVideoDurationSec(VIDEO, 120)
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={VIDEO} editable
          cells={[cell({
            id: "m1", original: "One", transcription: "One", medium: "media",
            startTime: 0, endTime: 10,
          } as Partial<CellData>)]}
          onRetimeSubtitle={() => {}}
        />,
      )
      // Band off (there are dialogue cells), so both lanes render. Pick the
      // subtitle one by variant — the dialogue row is frozen by design, so an
      // index would silently assert the wrong lane.
      const lanes = screen.getAllByTestId("tl-lane")
      expect(lanes).toHaveLength(2)
      const subtitleLane = lanes.find((l) => l.getAttribute("data-variant") === "subtitle")!
      expect(within(subtitleLane).getByTestId("tl-card-m1").querySelectorAll(".cursor-ew-resize"))
        .toHaveLength(2)
    })
  })

  // Round 8 sent a gap click to the table as well, to scroll to the lines either
  // side and pulse them. Stage 2 drops that half deliberately: these gaps are
  // silences in the AUDIO cues, and the reveal matched their start second
  // against the TEXT region map, whose boundaries do not coincide — so it would
  // usually find nothing, and when it did find something it would be flashing
  // subtitle rows around a stretch where nobody SPOKE.
  it("clicking a silence in the audio row seeks its start, and does nothing else", () => {
    setVideoDurationSec(VIDEO, 120)
    const onSeekToTime = vi.fn()
    const onChipActivated = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={subtitleCells}
        tracks={subtitleTracks(true)} audioCues={audioCues}
        onSeekToTime={onSeekToTime}
        onChipActivated={onChipActivated}
        onRetimeSubtitle={() => {}}
      />,
    )
    const gaps = screen.getAllByTestId("tl-source-gap")
    const middle = gaps.find((g) => g.getAttribute("data-region-start") === "20")!
    fireEvent.click(middle, { clientX: 400 })
    expect(onSeekToTime).toHaveBeenCalledWith(20)
    expect(onChipActivated).not.toHaveBeenCalled()
    expect(screen.getByTestId("tl-detail-empty")).toBeInTheDocument()
  })

  // The one deliberate UX choice of this round. Selection means "this is the
  // current chip", and everything it drives — the detail readout, the media
  // cursor, the row the text table scrolls to — is a TEXT-cell surface. An audio
  // cue has no row in any of them.
  // REWRITTEN 2026-08-14. Stage 2 asserted that an audio chip never selects,
  // because selection drove three text-cell surfaces at once and a cue has a
  // row in none of them. Stage 4 separates them instead: the chip selects and
  // fills the readout, and the dialogue table is reached through the cue's
  // LINKS. The seek half of the original is unchanged and still pinned here.
  it("an audio chip seeks the film AND selects, without touching the table", () => {
    setVideoDurationSec(VIDEO, 120)
    const onSeekToTime = vi.fn()
    const onChipActivated = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={subtitleCells}
        tracks={subtitleTracks(true)} audioCues={audioCues}
        onSeekToTime={onSeekToTime}
        onChipActivated={onChipActivated}
        onRetimeSubtitle={() => {}}
      />,
    )
    // Resolved against the CUES: laneProps.onSeek looks ids up in the file's
    // own cells, where "c2" does not exist, and the chip would be a dead click.
    fireEvent.click(within(screen.getByTestId("tl-source-regions")).getByTestId("tl-card-c2"))
    expect(onSeekToTime).toHaveBeenCalledWith(30)
    // Still never onChipActivated: that scrolls the table BY CELL ID and a cue
    // has no row, so it would scroll to nothing.
    expect(onChipActivated).not.toHaveBeenCalled()
    // ...but the readout is no longer blank — the cue IS the current chip.
    expect(screen.queryByTestId("tl-detail-empty")).not.toBeInTheDocument()
    expect(screen.getByTestId("tl-detail")).toBeInTheDocument()
  })

  // Round 8, "no room, no add". These run ZOOMED IN ON PURPOSE: the buttons
  // also have a pixel floor (MIN_BUTTON_PX), and at the default 38px/s that
  // floor alone hides anything under ~0.63s — which would make these pass
  // without the length rule existing at all. At 240px/s the pixel floor clears
  // at 0.1s, so the only thing that can still hide a 0.15s gap is the new rule.
  describe("no room, no add", () => {
    const zoomedIn = (cells: CellData[]) => {
      localStorage.setItem("aquilla:timelineZoom:fzoom", String(ZOOM_MAX))
      return render(
        <TimelineEditor
          fileId="fzoom" coreMediaUrl={VIDEO} editable cells={cells}
          canAddLine onAddLine={async () => null} onRetimeSubtitle={() => {}}
        />,
      )
    }

    it("offers no way in over a silence too short to hold a line", () => {
      setVideoDurationSec(VIDEO, 120)
      // 10.00–20.00, a 0.15s breath, 20.15–30.00.
      zoomedIn([
        cell({ id: "a", original: "A", medium: "text", startTime: 10, endTime: 20 }),
        cell({ id: "b", original: "B", medium: "text", startTime: 20.15, endTime: 30 }),
      ])
      expect(screen.queryByTestId("tl-add-line-20")).not.toBeInTheDocument()
      expect(screen.queryByTestId(/^tl-target-add-20/)).not.toBeInTheDocument()
      // Stage 2 dropped this test's third assertion — that the Source row also
      // declined to draw a chip over the same 0.15s. That row draws the AUDIO
      // cues now, a different set of boundaries entirely, so the two answers are
      // no longer about the same stretch. Both surfaces still share the number.
    })

    it("offers both ways in over a silence with room", () => {
      setVideoDurationSec(VIDEO, 120)
      zoomedIn([
        cell({ id: "a", original: "A", medium: "text", startTime: 10, endTime: 20 }),
        cell({ id: "b", original: "B", medium: "text", startTime: 20.3, endTime: 30 }),
      ])
      expect(screen.getByTestId("tl-add-line-20")).toBeInTheDocument()
    })

    // AQU-1068: `canAddLine` IS the project's answer now, not merely a
    // clearance sitting beside one. It arrives already folded — the tier AND
    // the caller's rank — so false here is the off state, whatever rank the
    // viewer holds. (It used to be two props; the mic over an empty stretch
    // could mint a subtitle line and record a take matching no audio cue, so
    // clearance alone was never allowed to surface it. One authority now keeps
    // that true without the two being able to drift apart.)
    it("offers nothing when the project has not admitted this user", () => {
      setVideoDurationSec(VIDEO, 120)
      localStorage.setItem("aquilla:timelineZoom:fzoom", String(ZOOM_MAX))
      render(
        <TimelineEditor
          fileId="fzoom" coreMediaUrl={VIDEO} editable
          cells={[
            cell({ id: "a", original: "A", medium: "text", startTime: 10, endTime: 20 }),
            cell({ id: "b", original: "B", medium: "text", startTime: 20.3, endTime: 30 }),
          ]}
          canAddLine={false} onAddLine={async () => null} onRetimeSubtitle={() => {}}
        />,
      )
      expect(screen.queryByTestId("tl-add-line-20")).not.toBeInTheDocument()
      expect(screen.queryByTestId(/^tl-target-add-20/)).not.toBeInTheDocument()
    })

    // AQU-1068: FREE timing has no gaps to insert into — buildProgramme lays
    // takes end to end on their own clock, so a "silence" on the file clock is
    // not a place a cell can go. Gap inserts on a Free-mode cue sheet still
    // exist; they live on the text table, against the SOURCE clock, which is
    // the one that stays real whichever mode the timeline is showing.
    it("offers nothing in Free timing, however much clearance you have", () => {
      setVideoDurationSec(VIDEO, 120)
      localStorage.setItem("aquilla:timelineZoom:fzoom", String(ZOOM_MAX))
      render(
        <TimelineEditor
          fileId="fzoom" coreMediaUrl={VIDEO} editable
          cells={[
            cell({ id: "a", original: "A", medium: "text", startTime: 10, endTime: 20 }),
            cell({ id: "b", original: "B", medium: "text", startTime: 20.3, endTime: 30 }),
          ]}
          canAddLine timingMode="audioFirst"
          onAddLine={async () => null} onRetimeSubtitle={() => {}}
        />,
      )
      expect(screen.queryByTestId("tl-add-line-20")).not.toBeInTheDocument()
      expect(screen.queryByTestId(/^tl-target-add-20/)).not.toBeInTheDocument()
    })

    it("still offers them in Original timing — the default", () => {
      // The guard above must not have taken the affordance away wholesale.
      setVideoDurationSec(VIDEO, 120)
      localStorage.setItem("aquilla:timelineZoom:fzoom", String(ZOOM_MAX))
      render(
        <TimelineEditor
          fileId="fzoom" coreMediaUrl={VIDEO} editable
          cells={[
            cell({ id: "a", original: "A", medium: "text", startTime: 10, endTime: 20 }),
            cell({ id: "b", original: "B", medium: "text", startTime: 20.3, endTime: 30 }),
          ]}
          canAddLine timingMode="dubbing"
          onAddLine={async () => null} onRetimeSubtitle={() => {}}
        />,
      )
      expect(screen.getByTestId("tl-add-line-20")).toBeInTheDocument()
    })

    // AQU-1068 round 4: the pencils do not depend on a film being linked. A
    // timed VTT with no video has the same silences, and the text table
    // already offers inserts into them, so gating the region derivation on
    // `coreMediaUrl` made the two surfaces disagree about the same file. With
    // no footage the regions span the cells' own extent — the gaps between
    // cues still surface, and no tail is invented past the last cue.
    it("offers the ways in on a timed file with no footage linked", () => {
      localStorage.setItem("aquilla:timelineZoom:fzoom", String(ZOOM_MAX))
      render(
        <TimelineEditor
          fileId="fzoom" coreMediaUrl={null} editable
          cells={[
            cell({ id: "a", original: "A", medium: "text", startTime: 10, endTime: 20 }),
            cell({ id: "b", original: "B", medium: "text", startTime: 20.3, endTime: 30 }),
          ]}
          canAddLine onAddLine={async () => null} onRetimeSubtitle={() => {}}
        />,
      )
      // The same silence every test above uses, and the head gap before 10s.
      expect(screen.getByTestId("tl-add-line-20")).toBeInTheDocument()
      expect(screen.getByTestId("tl-add-line-0")).toBeInTheDocument()
      // No footage length → no region past the last cue to draw a slot in.
      expect(screen.queryByTestId("tl-add-line-30")).not.toBeInTheDocument()
    })

    // THE SETTING IS THE SINGLE AUTHORITY (Sam, 2026-08-21). Stage 4 used to
    // withdraw both ways in the moment an audio-cue track existed, which made
    // the project setting a visible no-op on every dubbing episode — Matt's
    // QA found the toggle dead. The stage-4 protection lives in the default
    // being OFF; an explicit ON means on, cue track or no cue track.
    it("keeps offering the ways in on a file with an audio-cue track — the setting decides", () => {
      setVideoDurationSec(VIDEO, 120)
      localStorage.setItem("aquilla:timelineZoom:fzoom", String(ZOOM_MAX))
      render(
        <TimelineEditor
          fileId="fzoom" coreMediaUrl={VIDEO} editable
          cells={[
            cell({ id: "a", original: "A", medium: "text", startTime: 10, endTime: 20 }),
            cell({ id: "b", original: "B", medium: "text", startTime: 20.3, endTime: 30 }),
          ]}
          canAddLine onAddLine={async () => null} onRetimeSubtitle={() => {}}
          hasAudioCueTrack
        />,
      )
      // The same silence the test above offers both over.
      expect(screen.getByTestId("tl-add-line-20")).toBeInTheDocument()
    })
  })
})

// AQU-646 stage 1: the label gutter and the lanes beside it are ONE list now,
// not two hand-mirrored blocks of JSX. Every other test in this file is the
// parity net for that refactor (they all pass untouched); these two are the
// insurance for what it was for — stages 2 and 3 rename, reorder and add
// tracks by changing the list and nothing else.
describe("TimelineEditor — rows come from the track model", () => {
  beforeEach(() => { topOwner.value = 1 })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]

  it("renders each caption track's own cells and seeks using their timings", () => {
    const seek = vi.fn()
    const tracks = deriveTracksForFile({ trackOverrides: {
      captions: { kind: "source-subtitles", name: "New captions", contentFileId: "cue-file" },
      other: { kind: "source-subtitles", name: "Other captions", contentFileId: "other-file" },
    } })
    render(<TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells}
      tracks={tracks} onRetimeSubtitle={() => {}} onSeekToTime={seek}
      textTrackCells={{
        "cue-file": [cell({ id: "new-cue", original: "Attached wording", startTime: 2, endTime: 5 })],
        "other-file": [cell({ id: "other-cue", original: "Other wording", startTime: 6, endTime: 8 })],
      }} />)
    expect(screen.getByTestId("tl-card-new-cue")).toHaveTextContent("Attached wording")
    expect(screen.getByTestId("tl-card-other-cue")).toHaveTextContent("Other wording")
    fireEvent.click(screen.getByTestId("tl-card-new-cue"))
    expect(seek).toHaveBeenLastCalledWith(2)
  })

  it("opens caption attachment from Sources", () => {
    const attach = vi.fn()
    render(<TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells}
      onRetimeSubtitle={() => {}} onRequestImportCaptions={attach} />)
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Attach captions" }))
    expect(attach).toHaveBeenCalledOnce()
  })

  // D#7 (import map, Nov 2): a greyed Sources row says why, behind its (i).
  it("says why each greyed Sources row is greyed", () => {
    render(<TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells}
      onRetimeSubtitle={() => {}}
      onRequestLinkVideo={vi.fn()} canLinkVideo={false}
      onRequestImportAudioVtt={vi.fn()} canImportAudioVtt={false}
      onRequestExtractSubtitles={vi.fn()} canExtractSubtitles={false}
      onRequestImportCharacters={vi.fn()} canImportCharacters={false}
      // Sources shows only while one of its rows can be used.
      onRequestImportCaptions={vi.fn()} canImportCaptions />)
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    const why = (name: RegExp) => screen.getByRole("menuitem", { name })
    expect(why(/^Film/)).toHaveAccessibleDescription("Only a Project Lead or above can link or change the film.")
    expect(why(/^Source cues/)).toHaveAccessibleDescription("Only a Maintainer or above can import Source cues.")
    expect(why(/^Subtitle/)).toHaveAccessibleDescription("Only a Maintainer or above can extract subtitles.")
    expect(why(/^Characters/)).toHaveAccessibleDescription("Only a Maintainer or above can import characters.")
  })

  it("says a file's subtitles are already in when that is why Subtitles is greyed", () => {
    render(<TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells}
      onRetimeSubtitle={() => {}}
      onRequestExtractSubtitles={vi.fn()} canExtractSubtitles subtitleCueCount={12}
      onRequestImportCaptions={vi.fn()} canImportCaptions />)
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    expect(screen.getByRole("menuitem", { name: /^Subtitle/ }))
      .toHaveAccessibleDescription("This file's subtitles are already imported.")
  })

  it("opens script alignment from Sources with track-editing permission", () => {
    const align = vi.fn()
    render(<TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells}
      onRetimeSubtitle={() => {}} onRequestAlignScript={align} canAlignScript />)
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Align script" }))
    expect(align).toHaveBeenCalledOnce()
  })

  it("never fills a loading caption track with the parent file's wording", () => {
    const tracks = deriveTracksForFile({ trackOverrides: {
      "source-subtitles": { contentFileId: "cue-file" },
    } })
    render(<TimelineEditor fileId="f1" coreMediaUrl={null} editable
      cells={[cell({ id: "old-cue", original: "Old wording", startTime: 0, endTime: 5 })]}
      tracks={tracks} onRetimeSubtitle={() => {}} textTrackCells={{}} />)
    expect(screen.queryByTestId("tl-card-old-cue")).not.toBeInTheDocument()
  })

  it("shows a failed caption read and retries the exact content file", () => {
    const retry = vi.fn()
    const tracks = deriveTracksForFile({ trackOverrides: {
      captions: { kind: "source-subtitles", name: "Captions", contentFileId: "cue-file" },
    } })
    render(<TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells}
      tracks={tracks} onRetimeSubtitle={() => {}} textTrackCells={{}}
      textTrackErrors={{ "cue-file": new Error("Captions could not load") }}
      onRetryTextTrack={retry} />)
    expect(screen.getByRole("alert")).toHaveTextContent("Captions could not load")
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Retry" }))
    expect(retry).toHaveBeenCalledWith("cue-file")
  })

  // The gutter carries no testid of its own, and must not grow one: this
  // refactor's whole contract is that it renders exactly the DOM the hardcoded
  // rows did. It is the grid column before the scrolling track.
  const gutterNames = () =>
    Array.from(
      screen.getByTestId("tl-scroll").previousElementSibling!.querySelectorAll("span.font-semibold"),
    ).map((el) => el.textContent)

  // AQU-646 stage 2: THE PREFIX SELECTORS ARE LOAD-BEARING, NOT TIDINESS. A
  // folder row and an added audio track each render a lane whose testid carries
  // the track's id, so an exact-match list would not see them — and this is the
  // one assertion that catches the gutter and the lanes falling out of step,
  // which is precisely the failure a new kind of row causes. Miss them here and
  // the guard goes blind at the exact moment the thing it guards becomes
  // possible.
  const laneRows = () =>
    Array.from(
      screen
        .getByTestId("tl-scroll")
        .querySelectorAll(
          '[data-testid="tl-lane"],[data-testid^="tl-target-lane"],[data-testid="tl-source-regions"],[data-testid^="tl-folder-lane-"]',
        ),
    ).map((el) => {
      const variant = el.getAttribute("data-variant")
      if (variant) return variant
      const id = el.getAttribute("data-testid") ?? ""
      // Collapse the namespaced ids back to a kind, so a case can assert the
      // SHAPE of the column without hard-coding generated track ids.
      if (id.startsWith("tl-folder-lane-")) return "folder"
      if (id.startsWith("tl-target-lane-")) return "added-audio"
      return id
    })

  // THE DUBBING GUARD. Stage 2 renamed every track kind and made derivation
  // file-aware; a project that imports mp3s must see none of it. This case is
  // deliberately unchanged from stage 1, down to the strings.
  it("draws the gutter and the lanes from the same list, in its order", () => {
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}} />,
    )
    expect(gutterNames()).toEqual(["Source text", "Source audio", "Target audio"])
    expect(laneRows()).toEqual(["subtitle", "dialogue", "tl-target-lane"])
  })

  it("a renamed, reordered track moves its label AND its lane", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        // Through the real merge, from the deltas a file would carry: the
        // Target row named and lifted to the top.
        tracks={deriveTracksForFile({
          trackOverrides: { "target-audio": { name: "Armenian dub", order: -1 } },
        })}
      />,
    )
    expect(gutterNames()).toEqual(["Armenian dub", "Source text", "Source audio"])
    expect(laneRows()).toEqual(["tl-target-lane", "subtitle", "dialogue"])
  })

  // ── Stage 2: the same one list, drawing a subtitle file's rows ──

  const cueCells = [cell({ id: "s1", original: "One", translated: "Uno", medium: "text", startTime: 0, endTime: 4 })]
  const subtitleTracks = (hasAudioCues: boolean) =>
    deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues })

  it("a subtitle file with no audio VTT has no Source-audio row at all", () => {
    // Not an empty row: an empty "Source audio" reads as "this episode has no
    // speech", which is the opposite of true until someone imports the cues.
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={cueCells}
        tracks={subtitleTracks(false)} onRetimeSubtitle={() => {}}
      />,
    )
    expect(gutterNames()).toEqual(["Source text", "Target text", "Target audio"])
    expect(laneRows()).toEqual(["subtitle", "target-subtitle", "tl-target-lane"])
  })

  // Stage 3 reseated Target text from 2 to 1 (Sam: the translation belongs
  // directly under the cue it translates), so the imported audio row now lands
  // BELOW both text rows rather than between them.
  it("importing an audio VTT drops the Source-audio row into its own seat", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={cueCells}
        tracks={subtitleTracks(true)}
        audioCues={[cell({ id: "c1", original: "Whoa there", startTime: 1, endTime: 2 })]}
        onRetimeSubtitle={() => {}}
      />,
    )
    // Sam, Oct 30: a row of cues is "Source cues", not "Source audio".
    expect(gutterNames()).toEqual(["Source text", "Target text", "Source cues", "Target audio"])
    expect(laneRows()).toEqual(["subtitle", "target-subtitle", "source-audio-cues", "tl-target-lane"])
    // Nov 8: its sub-line says what it holds, as in an imported film's folder.
    expect(screen.getByText("heard lines")).toBeInTheDocument()
    expect(screen.queryByText("original speech")).toBeNull()
  })

  it("the Target-subtitles row shows the translation, not the source text", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={cueCells}
        tracks={subtitleTracks(false)} onRetimeSubtitle={() => {}}
      />,
    )
    const rows = screen.getAllByTestId("tl-lane")
    const target = rows.find((l) => l.getAttribute("data-variant") === "target-subtitle")!
    expect(within(target).getByTestId("tl-card-s1")).toHaveTextContent("Uno")
    expect(within(target).queryByText("One")).toBeNull()
  })

  // ── Stage 3: dragging a track's name up or down ──
  //
  // The KEYBOARD path, and it is here rather than a pointer drag on purpose: it
  // runs the identical wiring (a gutter label → proposeDropIndex's sibling
  // orderForDrop → onReorderTrack) with no geometry at all, and happy-dom gives
  // every element a 0x0 rect at the origin, so a pointer test would be
  // measuring the mock rather than the code. What it pins is the part that can
  // silently be wrong: which track moved, and what sort key it moved to.
  it("Alt+ArrowDown on a focused label moves it one place", () => {
    const onReorderTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={onReorderTrack}
      />,
    )
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    const labels = gutter.querySelectorAll<HTMLElement>("[data-tl-track-row]")
    expect(labels).toHaveLength(3)
    labels[0].focus()
    fireEvent.keyDown(labels[0], { key: "ArrowDown", altKey: true })
    // The dubbing shape's seats are 0 / 2 / 3, so Subtitles landing below
    // Source audio is the midpoint of its two NEW neighbours — one event, one
    // track, nothing else renumbered.
    expect(onReorderTrack).toHaveBeenCalledTimes(1)
    expect(onReorderTrack).toHaveBeenCalledWith("source-subtitles", 2.5)
    // And the editor does not move the row itself: the order is project-wide
    // data, so the optimistic overlay belongs to the workspace that persists it.
    expect(gutterNames()).toEqual(["Source text", "Source audio", "Target audio"])
  })

  // ── Stage 2: folders, and the two things they can silently break ──

  // Collapse state is PERSONAL and persisted per file, so it survives a
  // re-render — and would survive from one test into the next, since they all
  // mount the same fileId. Clearing it here is what keeps a case that collapses
  // a folder from silently deciding what the next case starts from.
  beforeEach(() => {
    try {
      localStorage.removeItem("aquilla:tlFoldersClosed:f1")
    } catch {
      /* private mode in some environment — nothing was persisted either */
    }
  })

  /** A file whose Target-audio row has been folded into a group, with one added
   *  audio track beside it. Built through the real merge, from the deltas a
   *  file would actually carry. */
  const foldedTracks = () =>
    deriveTracksForFile({
      trackOverrides: {
        grp: { kind: "folder", name: "Dubs", order: 4 },
        "target-audio": { groupId: "grp", order: 0 },
        "trk-es": { kind: "audio", name: "Spanish", groupId: "grp", order: 1, sourceTrackId: "source-subtitles" },
      },
    })

  // THE PARITY GUARD, WITH A FOLDER IN IT. The gutter and the lanes are two
  // `.map`s over one array, and this is the assertion that says so. A row kind
  // that renders a label and no lane — which is what a missing `laneForTrack`
  // case does, silently, because `undefined` is a valid ReactNode — shifts
  // every row below it out of line with its own label and takes the drag's
  // hit-testing with it.
  it("draws a folder and its members in both columns, in the same order", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}}
      />,
    )
    expect(gutterNames()).toEqual(["Source text", "Source audio", "Dubs", "Target audio", "Spanish"])
    expect(laneRows()).toEqual(["subtitle", "dialogue", "folder", "tl-target-lane", "added-audio"])
    expect(gutterNames()).toHaveLength(laneRows().length)
  })

  it("collapsing a folder takes its members out of BOTH columns together", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-folder-toggle-grp"))
    expect(gutterNames()).toEqual(["Source text", "Source audio", "Dubs"])
    expect(laneRows()).toEqual(["subtitle", "dialogue", "folder"])
    // …and the folder's own lane says it is standing in for them.
    expect(screen.getByTestId("tl-folder-lane-grp")).toHaveAttribute("data-collapsed")
  })

  // THE OTHER SILENT KILL SWITCH. `beginTrackDrag` bails when the rendered row
  // count disagrees with what it expects, and a collapsed folder makes that
  // true against `tracks.length`. It fails with no error and no partial
  // behaviour — the handle simply stops working — so nothing else would catch
  // it. The keyboard path shares the wiring, which is what makes it testable
  // here at all (happy-dom gives every element a 0x0 rect).
  // 2026-08-27 (Sam, second reading — the first greyed the MEMBERS, wrongly):
  // the FOLDER ROW ITSELF is the grey — one opaque band across both columns,
  // with no break at the gutter/lane edge. The break was the gutter column's
  // own `border-r`, which no row could paint over (a border sits outside the
  // content box), so the divider is now an overlay rule the opaque z-30
  // folder row covers on its own stretch.
  // ── Selecting a second track must not remount the lanes (2026-08-28) ──────
  //
  // The lane used to be returned bare when its menu was empty, and the menu
  // EMPTIES DURING INTERACTION: with rename-only clearance (a maintainer, the
  // track-editing setting off) picking a second track makes the single-track
  // rename verb inapplicable, so every selected row's menu goes empty at once.
  // Swapping between `lane` and `ContextMenu` at the same key is a remount, and
  // a remount of TargetAudioLane runs the chip's cleanup — which STOPS A
  // PLAYING PREVIEW — empties the session peaks cache so every waveform
  // refetches, and drops any in-flight drag. The identity assertion is the
  // point; the tint is the symptom that got reported.
  it("keeps the very same lane element when a second track joins the selection", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}}
        // Rename clearance WITHOUT the track-editing setting — the default
        // configuration for a maintainer, and the one that empties the menu.
        onRenameTrack={() => {}}
        // Without this the rows carry no `data-tl-track-row` at all and the
        // query below finds nothing — the selector is the reorder affordance's.
        onReorderTrack={() => {}}
      />,
    )
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    const rows = [...gutter.querySelectorAll<HTMLElement>("[data-tl-track-row]")]
    const laneBefore = screen.getByTestId("tl-target-lane")

    fireEvent.click(rows[3])
    const laneAfterOne = screen.getByTestId("tl-target-lane")
    fireEvent.click(rows[4], { metaKey: true })
    const laneAfterTwo = screen.getByTestId("tl-target-lane")

    // Not "looks the same" — the SAME NODE. A remount would give a new one.
    expect(laneAfterOne).toBe(laneBefore)
    expect(laneAfterTwo).toBe(laneBefore)
  })

  it("draws the folder row as one grey band across both columns, over the divider", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    const rows = [...gutter.querySelectorAll<HTMLElement>("[data-tl-track-row]")]
    // Source text, Source audio, Dubs, Target audio, Spanish — ONLY the
    // folder wears the band; the members keep their ordinary rows (the first
    // reading of this request, reverted).
    const BAND = "bg-[color:var(--tl-folder-band)]"
    expect(rows.map((r) => r.className.includes(BAND))).toEqual([
      false, false, true, false, false,
    ])
    // Opaque and above the divider rule, which is what closes the seam…
    expect(rows[2].className).toContain("z-30")
    // …and the divider is an overlay INSIDE the gutter now, not a border on
    // it, full height as before.
    const rule = screen.getByTestId("tl-gutter-rule")
    expect(gutter.contains(rule)).toBe(true)
    expect(rule.className).toContain("inset-y-0")
    expect(gutter.className).not.toContain("border-r")
    // The lane half of the band wears the same token, so the strip is one
    // colour edge to edge.
    expect(screen.getByTestId("tl-folder-lane-grp").className).toContain(BAND)
  })

  it("keeps reordering working while a folder is collapsed", () => {
    const onReorderTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-folder-toggle-grp"))
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    const labels = gutter.querySelectorAll<HTMLElement>("[data-tl-track-row]")
    expect(labels).toHaveLength(3)
    labels[0].focus()
    fireEvent.keyDown(labels[0], { key: "ArrowDown", altKey: true })
    expect(onReorderTrack).toHaveBeenCalledTimes(1)
  })

  // A DRAG REORDERS WITHIN ONE SCOPE AND NEVER ACROSS. Crossing a folder
  // boundary means writing `groupId`, which is a gated operation and a menu
  // command — and it is what keeps the ungated bare-`{order}` write from being
  // able to restructure the tree with track editing switched off.
  it("moves a folder member among its siblings, not out of the folder", () => {
    const onReorderTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
      />,
    )
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    const labels = gutter.querySelectorAll<HTMLElement>("[data-tl-track-row]")
    // Row 3 is Target audio, the first member of "Dubs".
    labels[3].focus()
    fireEvent.keyDown(labels[3], { key: "ArrowDown", altKey: true })
    // Past "Spanish" (order 1) inside the folder — NOT out of it, and the patch
    // carries an order alone, so it stays ungated.
    expect(onReorderTrack).toHaveBeenCalledWith("target-audio", 2)
  })

  it("Alt+ArrowUp on a folder's FIRST member does nothing, rather than ejecting it", () => {
    const onReorderTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
      />,
    )
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    const labels = gutter.querySelectorAll<HTMLElement>("[data-tl-track-row]")
    labels[3].focus()
    fireEvent.keyDown(labels[3], { key: "ArrowUp", altKey: true })
    expect(onReorderTrack).not.toHaveBeenCalled()
  })

  // A folder's colour would say nothing, and its open/closed state says
  // everything — so its disclosure control stands where every other row's
  // colour dot stands, and the column of glyphs stays a column.
  // ── Stage 2: the two gates, seen from the UI ──
  //
  // The setting is the SECOND gate, on top of the maintainer floor, and what it
  // controls is whether a project's timelines can be RESTRUCTURED. What it must
  // never control is rename and drag-to-reorder, which already ship: a new
  // setting defaulting to off must not silently take an existing capability
  // away from every project that has one.

  const editingActions = () => ({
    onAdd: vi.fn((_spec: { kind: string; name: string }) => "new-track-id"),
    onLeaveFolder: vi.fn(),
    onMoveToScope: vi.fn(),
    onMoveToFolder: vi.fn(),
    onSaveMoves: vi.fn(),
    onCreateFolderFrom: vi.fn((_ids: readonly string[]) => "new-folder-id"),
    onDelete: vi.fn(),
  })

  it("with the setting off, the Add-track button does not exist", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()}
      />,
    )
    // ABSENT, not disabled (Sam, 2026-08-22). A greyed-out control advertises a
    // capability the project has switched off and invites a hunt for why it
    // will not click.
    expect(screen.queryByTestId("tl-add-track")).toBeNull()
  })

  it("with the setting on, the Add-track button is there", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editingActions()}
      />,
    )
    expect(screen.getByTestId("tl-add-track")).toBeTruthy()
  })

  it("opens the add-track choices below the +, aligned to its leading edge", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editingActions()}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-add-track"))
    const positioner = screen.getByRole("menu").parentElement
    expect(positioner).toHaveAttribute("data-side", "bottom")
    expect(positioner).toHaveAttribute("data-align", "start")
  })

  it("offers rename only with the setting off, and the full menu with it on", () => {
    const { unmount } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()}
      />,
    )
    // A pointer's own ctrl-click → `contextmenu` synthesis is the BROWSER's, so
    // happy-dom will not produce one either; the event is dispatched directly.
    fireEvent.contextMenu(screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")[0])
    expect(screen.getByText("Rename")).toBeTruthy()
    expect(screen.queryByText("Color")).toBeNull()
    expect(screen.queryByTestId("tl-track-move-to")).toBeNull()
    unmount()

    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editingActions()}
      />,
    )
    fireEvent.contextMenu(screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")[0])
    expect(screen.getByText("Rename")).toBeTruthy()
    expect(screen.getByTestId("tl-track-move-to")).toBeTruthy()
  })

  // The maintainers' machinery is withheld from someone who can do neither.
  // AQU-1684 (Sam): anyone may hide a track on their own screen, so the row's
  // menu is theirs too — holding Hide alone.
  it("gives a person who can do neither a menu with Hide alone", () => {
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.queryByTestId("tl-add-track")).toBeNull()
    // Right-click the row (the event reaches it from the `⋯` inside it).
    fireEvent.contextMenu(screen.getByTestId("tl-track-menu-target-audio"))
    expect(screen.getByText("Hide track")).toBeTruthy()
    expect(screen.queryByText("Rename")).toBeNull()
    expect(screen.queryByTestId("tl-track-move-to")).toBeNull()
  })

  // Evidence 71C: the track menu is the board's 236 px, and "Even out
  // loudness (3 tracks)…" stays on one line.
  it("draws the track menu at the board's width, its Even out item on one line", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        evenOut={{ states: new Map([["target-audio", "none" as const]]), open: () => {} }}
      />,
    )
    fireEvent.contextMenu(screen.getByTestId("tl-track-menu-target-audio"))
    const item = screen.getByTestId("tl-track-even-out")
    expect(item.className).toContain("whitespace-nowrap")
    expect(item.closest("[data-slot=context-menu-content], [role=menu]")?.className).toContain("w-[236px]")
  })

  // Deleting really deletes, so it asks — and it asks with the NUMBER, which is
  // the fact the person is being asked to accept.
  it("asks before deleting, naming the track", () => {
    const editing = editingActions()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        tracks={deriveTracksForFile({
          trackOverrides: { "trk-es": { kind: "audio", name: "Spanish", order: 5 } },
        })}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editing}
      />,
    )
    const rows = screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")
    fireEvent.contextMenu(rows[rows.length - 1])
    fireEvent.click(screen.getByText("Delete track"))
    // The menu opens the QUESTION; nothing is deleted until it is answered.
    expect(editing.onDelete).not.toHaveBeenCalled()
    expect(screen.getByTestId("tl-delete-track-dialog")).toHaveTextContent("Spanish")
    fireEvent.click(screen.getByTestId("tl-delete-track-confirm"))
    expect(editing.onDelete).toHaveBeenCalledWith(["trk-es"])
  })

  // ── AQU-2252 (Sam, Oct 29): a track can be made a layer ─────────────────
  describe("Sets line lengths (AQU-2252)", () => {
    const voiced = (music: { setsLineLengths?: false } = {}) => deriveTracksForFile({
      trackOverrides: {
        boaz: { kind: "audio", name: "Boaz", order: 5 },
        music: { kind: "audio", name: "Music", order: 6, ...music },
      },
    })
    const rowOf = (name: string) => [...screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")].find((r) => r.textContent?.includes(name))!

    it("is a checkable item on an added track's menu, following the recordings, and switching it says which way", () => {
      const editing = { ...editingActions(), onSetLineLengths: vi.fn() }
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
          timingMode="audioFirst" tracks={voiced({ setsLineLengths: false })}
          onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editing}
        />,
      )
      fireEvent.contextMenu(rowOf("Boaz"))
      const item = screen.getByRole("menuitemcheckbox", { name: "Sets line lengths" })
      expect(item.getAttribute("aria-checked")).toBe("true")
      fireEvent.click(item)
      expect(editing.onSetLineLengths).toHaveBeenCalledWith(["boaz"], false)
    })

    it("is unticked on a track made a layer, and ticking it makes the track set lengths again", () => {
      const editing = { ...editingActions(), onSetLineLengths: vi.fn() }
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
          timingMode="audioFirst" tracks={voiced({ setsLineLengths: false })}
          onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editing}
        />,
      )
      fireEvent.contextMenu(rowOf("Music"))
      const item = screen.getByRole("menuitemcheckbox", { name: "Sets line lengths" })
      expect(item.getAttribute("aria-checked")).toBe("false")
      fireEvent.click(item)
      expect(editing.onSetLineLengths).toHaveBeenCalledWith(["music"], true)
    })

    it("a layer track's subtitle says so in words, following the recordings", () => {
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
          timingMode="audioFirst" tracks={voiced({ setsLineLengths: false })} onReorderTrack={vi.fn()}
        />,
      )
      expect(rowOf("Music")).toHaveTextContent("layer · doesn't set line lengths")
      expect(rowOf("Boaz")).toHaveTextContent("takes · generated")
    })

    it("following the source, neither the item nor the words are there: nothing sets a line's length", () => {
      const editing = { ...editingActions(), onSetLineLengths: vi.fn() }
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
          timingMode="dubbing" tracks={voiced({ setsLineLengths: false })}
          onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editing}
        />,
      )
      expect(rowOf("Music")).toHaveTextContent("takes · generated")
      fireEvent.contextMenu(rowOf("Music"))
      expect(screen.getByText("Rename")).toBeTruthy()
      expect(screen.queryByRole("menuitemcheckbox", { name: "Sets line lengths" })).toBeNull()
    })

    it("is not offered without track editing", () => {
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
          timingMode="audioFirst" tracks={voiced()} onReorderTrack={vi.fn()} onRenameTrack={vi.fn()}
        />,
      )
      fireEvent.contextMenu(rowOf("Boaz"))
      expect(screen.getByText("Rename")).toBeTruthy()
      expect(screen.queryByRole("menuitemcheckbox", { name: "Sets line lengths" })).toBeNull()
    })
  })

  // ── AQU-646 stage 6D ───────────────────────────────────────────────────────
  //
  // …AND THE NUMBER HAS TO BE TRUE, which is what nothing checked. The count
  // scanned only the ACTIVE file's audio, so on a file whose takes live on its
  // audio-cue sibling the dialog said "This track has no recordings on it" and
  // then orphaned them — Sam lost two tracks' takes that way on 2026-08-27.
  it("counts takes that live on the cue sibling, not just this file's", () => {
    const editing = editingActions()
    const cueWithTake = [
      cell({
        id: "cue1", fileId: "f1-cues", original: "One", medium: "media", startTime: 0, endTime: 4,
        selectedBySlot: { "trk-es": "aud-es" },
        attachments: {
          "aud-es": { audioId: "aud-es", slot: "trk-es", url: "frontier-audio://aud-es" },
        },
      } as unknown as Partial<CellData>),
    ]
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        audioCues={cueWithTake}
        targetCells={cueWithTake}
        tracks={deriveTracksForFile({
          trackOverrides: { "trk-es": { kind: "audio", name: "Spanish", order: 5 } },
        })}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editing}
      />,
    )
    const rows = screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")
    fireEvent.contextMenu(rows[rows.length - 1])
    fireEvent.click(screen.getByText("Delete track"))
    const dialog = screen.getByTestId("tl-delete-track-dialog")
    // The take is counted and named…
    expect(dialog).toHaveTextContent("1 recording on this track will be deleted with it.")
    // …and the sentence that would have been a lie is nowhere on screen.
    expect(dialog).not.toHaveTextContent("no recordings")
  })

  // Only a track someone MADE. A derived row is a fact about the file — its
  // subtitles, its source audio, its dub — so "delete" could only mean "hide
  // it", which there is no state for.
  it("does not offer to delete a derived row", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={editingActions()}
      />,
    )
    fireEvent.contextMenu(screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")[0])
    expect(screen.queryByText("Delete track")).toBeNull()
  })

  it("renames in place, and commits only a changed, non-empty name", () => {
    const onRenameTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={onRenameTrack}
      />,
    )
    fireEvent.contextMenu(screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")[0])
    fireEvent.click(screen.getByText("Rename"))
    const input = screen.getByTestId("tl-track-rename-source-subtitles") as HTMLInputElement
    fireEvent.change(input, { target: { value: "  " } })
    fireEvent.keyDown(input, { key: "Enter" })
    // An empty name is not a name — it would store an invisible label with no
    // way to tell it from a bug.
    expect(onRenameTrack).not.toHaveBeenCalled()

    fireEvent.contextMenu(screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")[0])
    fireEvent.click(screen.getByText("Rename"))
    const again = screen.getByTestId("tl-track-rename-source-subtitles") as HTMLInputElement
    fireEvent.change(again, { target: { value: "Captions" } })
    fireEvent.keyDown(again, { key: "Enter" })
    expect(onRenameTrack).toHaveBeenCalledWith("source-subtitles", "Captions")
  })

  // A REGRESSION TEST FOR A BUG THIS ROUND SHIPPED AND FIXED. The rename starts
  // from a menu item, and Base UI hands focus back to the menu's trigger when
  // the menu closes — which lands after the input has mounted. With `autoFocus`
  // and an unguarded `onBlur`, the field focused, immediately blurred as the
  // row took focus back, and committed the untouched name: the editor vanished
  // the instant it appeared, with nothing on screen to say why.
  it("keeps the rename field open when the menu hands focus back", () => {
    const onRenameTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={onRenameTrack}
      />,
    )
    const row = screen.getByTestId("tl-scroll").previousElementSibling!
      .querySelectorAll<HTMLElement>("[data-tl-track-row]")[0]
    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByText("Rename"))
    // The field is still there…
    const input = screen.getByTestId("tl-track-rename-source-subtitles")
    // …and a blur it never actually held focus for commits nothing.
    fireEvent.blur(input)
    expect(screen.getByTestId("tl-track-rename-source-subtitles")).toBeTruthy()
    expect(onRenameTrack).not.toHaveBeenCalled()
  })

  // ── Stage 2b: a track is something you select ──

  const gutter = () => screen.getByTestId("tl-scroll").previousElementSibling!
  const rows = () => gutter().querySelectorAll<HTMLElement>("[data-tl-track-row]")
  const selectedRows = () =>
    Array.from(gutter().querySelectorAll<HTMLElement>("[data-selected]")).map(
      (el) => el.querySelector("span.truncate")?.textContent,
    )

  const selectable = (extra: Record<string, unknown> = {}) => (
    <TimelineEditor
      fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
      onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} {...extra}
    />
  )

  it("selects one track on a plain click, and replaces the selection on the next", () => {
    render(selectable())
    fireEvent.click(rows()[0])
    expect(selectedRows()).toEqual(["Source text"])
    fireEvent.click(rows()[2])
    expect(selectedRows()).toEqual(["Target audio"])
  })

  it("adds and removes with ⌘, and takes the run with shift", () => {
    render(selectable())
    fireEvent.click(rows()[0])
    fireEvent.click(rows()[2], { metaKey: true })
    expect(selectedRows()).toEqual(["Source text", "Target audio"])
    // ⌘ on one already in the selection takes it back out.
    fireEvent.click(rows()[2], { metaKey: true })
    expect(selectedRows()).toEqual(["Source text"])
    fireEvent.click(rows()[2], { shiftKey: true })
    expect(selectedRows()).toEqual(["Source text", "Source audio", "Target audio"])
  })

  // FOLDERS ARE NOT TRACKS (Sam, 2026-08-24). Clicking one opens and closes it;
  // it never joins a selection, so no bulk operation can ever be handed one.
  it("toggles a folder open and closed instead of selecting it", () => {
    render(selectable({ tracks: foldedTracks() }))
    const folderRow = Array.from(rows()).find((r) => r.textContent?.includes("Dubs"))!
    expect(gutterNames()).toContain("Spanish")
    fireEvent.click(folderRow)
    expect(gutterNames()).not.toContain("Spanish")
    expect(selectedRows()).toEqual([])
    fireEvent.click(folderRow)
    expect(gutterNames()).toContain("Spanish")
  })

  it("steps a shift-range over a folder rather than swallowing it", () => {
    render(selectable({ tracks: foldedTracks() }))
    // Subtitles … then shift to the last real track, across the "Dubs" row.
    fireEvent.click(rows()[0])
    const spanish = Array.from(rows()).find((r) => r.textContent?.includes("Spanish"))!
    fireEvent.click(spanish, { shiftKey: true })
    expect(selectedRows()).not.toContain("Dubs")
    expect(selectedRows()).toContain("Spanish")
  })

  it("does not select on a click that was really a drag", () => {
    render(selectable())
    layoutTrackSlots()
    const row = rows()[0]
    const start = trackPointer(40, 12)
    fireEvent.pointerDown(row, start)
    const moved = trackPointer(40, 12 + TRACK_DRAG_ACTIVATION_DISTANCE + 20)
    fireEvent.pointerMove(document, moved)
    fireEvent.pointerMove(document, moved)
    fireEvent.pointerUp(document, trackPointer(moved.clientX, moved.clientY, 0))
    fireEvent.click(row)
    expect(selectedRows()).toEqual([])
  })

  it("leaves the speaker button's own click alone", () => {
    render(selectable())
    // The Source-audio row carries the speaker; pressing it must mute, not select.
    fireEvent.click(screen.getByTestId("tl-mute-source"))
    expect(selectedRows()).toEqual([])
  })

  // ── Stage 2b: the menu acts on the selection ──

  it("right-clicking outside the selection makes that row the selection", () => {
    render(selectable({ trackEditing: editingActions() }))
    fireEvent.click(rows()[0])
    fireEvent.contextMenu(rows()[2])
    expect(selectedRows()).toEqual(["Target audio"])
  })

  // AQU-646 stage 7: EVERY row carries a hue and an identity bar, derived rows
  // included — their fixed colours went through the same hue-plus-alpha
  // vocabulary as the pickable ones, so the gutter reads as one system rather
  // than as two. A folder is the exception: it is a heading, not a track.
  it("gives every track row an accent bar and a hue, and a folder neither", () => {
    render(selectable({ trackEditing: editingActions(), tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!

    // THE BAR IS A CLASS ON THE ROW, never a new element: an accent span would
    // become the row's firstElementChild, which the drop-indent test reads.
    const audio = named("Target audio") as HTMLElement
    expect(audio.className).toContain("border-l-4")
    // AQU-2235: in the strip colour — the waveform's chroma at the track's own
    // lightness — and the green is the new one (#23c179 since Oct 28; was #0cc187, and #40c06e before that).
    expect(audio.className).toContain("border-l-[color:var(--tl-track-strip)]")
    expect(audio.style.getPropertyValue("--tl-track-hue")).toBe("#23c179")
    expect(audio.style.getPropertyValue("--tl-track-strip")).toBe("oklch(0.717 0.140 156.9)")

    // A source row is not PICKABLE, but it still has a colour of its own and
    // is now drawn the same way — that is the whole of this change.
    const source = named("Source text") as HTMLElement
    expect(source.className).toContain("border-l-4")
    expect(source.style.getPropertyValue("--tl-track-hue")).toBe("#8b93a3")
    // …and keeps its own grey as its strip: a derived row's colour never moves.
    expect(source.style.getPropertyValue("--tl-track-strip")).toBe("#8b93a3")

    // …and every row's hue is its own, not one shared default.
    const dubs = named("Dubs") as HTMLElement // the folder
    expect(dubs.className).not.toContain("border-l-4")
    expect(dubs.style.getPropertyValue("--tl-track-hue")).toBe("")
  })

  // AQU-646 stage 7: SIX SWATCHES IN A SUBMENU, one click each (Sam,
  // 2026-08-27: "all the user needs to see is the six colors to pick from").
  // The picker dialog that briefly stood between the menu and the colour went
  // with the custom colours that needed it.
  it("recolours every selected track in one call, one value each", () => {
    const onSetTrackColor = vi.fn()
    render(selectable({ trackEditing: editingActions(), onSetTrackColor, tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!
    fireEvent.click(named("Target audio"))
    fireEvent.click(named("Spanish"), { metaKey: true })
    fireEvent.contextMenu(named("Spanish"))
    fireEvent.click(screen.getByText("Color 2 tracks"))
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Magenta" }))

    expect(onSetTrackColor).toHaveBeenCalledTimes(1)
    // ONE CALL, ONE VALUE PER TRACK — the payload's shape never depended on
    // where the colour came from. The value is the preset's ID, not its hex:
    // what an id LOOKS like is this build's business, not the project's.
    const [updates] = onSetTrackColor.mock.calls[0] as [{ trackId: string; color: string }[]]
    expect([...updates].sort((a, b) => a.trackId.localeCompare(b.trackId))).toEqual([
      { trackId: "target-audio", color: "magenta" },
      { trackId: "trk-es", color: "magenta" },
    ])
  })

  // Sam, 2026-09-26: colour rides the maintainer clearance ALONE, like rename —
  // the Audio view offers it on projects that never turn track editing on, so
  // the timeline must not hide it behind the setting either.
  it("offers a colour with track editing OFF, and nothing that restructures", () => {
    const onSetTrackColor = vi.fn()
    render(selectable({ onSetTrackColor, tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!
    fireEvent.contextMenu(named("Target audio"))
    fireEvent.click(screen.getByText("Color"))
    // Swatches only, three across (Sam, 2026-09-28): no names on screen, each
    // swatch named for screen readers.
    expect(screen.getByTestId("track-color-swatches").className).toContain("grid-cols-3")
    expect(screen.queryByText("Cyan")).toBeNull()
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Cyan" }))
    expect(onSetTrackColor).toHaveBeenCalledWith([{ trackId: "target-audio", color: "cyan" }])
    fireEvent.contextMenu(named("Spanish"))
    expect(screen.queryByText(/^Delete/)).toBeNull()
    expect(screen.queryByText(/folder/i)).toBeNull()
  })

  // AQU-2235: a track shows its colour as the strip at its far left (and the
  // dot, and the name bar): chroma 0.14 at the colour's own lightness. The
  // swatch you pick must be that colour, not the raw palette hex beside it.
  it("paints each swatch in the colour its track will then show", () => {
    render(selectable({ onSetTrackColor: vi.fn(), tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!
    fireEvent.contextMenu(named("Target audio"))
    fireEvent.click(screen.getByText("Color"))
    for (const [name, strip] of [["Cyan", "oklch(0.744 0.140 201.3)"], ["Magenta", "oklch(0.596 0.140 350.5)"]] as const) {
      const swatch = screen.getByRole("menuitemradio", { name }).querySelector("span")!
      expect(swatch.style.getPropertyValue("--tl-track-strip"), name).toBe(strip)
      expect(swatch.className, name).toContain("bg-[color:var(--tl-track-strip)]")
      expect(swatch.style.backgroundColor, name).toBe("")
    }
  })

  it("offers no colour without the clearance", () => {
    render(selectable({ onRenameTrack: undefined, tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!
    fireEvent.contextMenu(named("Target audio"))
    expect(screen.queryByText(/^Color/)).toBeNull()
  })

  // Stage 3c, Sam's revision: ALL of them or none. Colouring "the two of these
  // five that can take one" is a partial success the menu cannot describe.
  it("offers a colour only when EVERY selected track can take one", () => {
    render(selectable({ trackEditing: editingActions(), onSetTrackColor: vi.fn(), tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!
    // Two colourable rows on their own: offered.
    fireEvent.click(named("Target audio"))
    fireEvent.click(named("Spanish"), { metaKey: true })
    fireEvent.contextMenu(named("Spanish"))
    expect(screen.getByText("Color 2 tracks")).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: "Escape" })

    // Add the Source text row, which is not colourable — grey is deliberate
    // (Sam) — and the whole item goes rather than silently acting on two.
    fireEvent.click(named("Source text"), { metaKey: true })
    fireEvent.contextMenu(named("Source text"))
    expect(screen.queryByText(/^Color/)).toBeNull()
  })

  it("offers no colour on a single row that cannot take one", () => {
    render(selectable({ trackEditing: editingActions() }))
    fireEvent.contextMenu(rows()[0])
    expect(screen.queryByText("Color")).toBeNull()
  })

  // "Move to" is where a track changes folder: a new one, none, or one of the
  // file's folders by name — never the folder the whole selection is already in.
  it("moves the selection through Move to: a folder by name, or No folder", () => {
    const editing = editingActions()
    render(selectable({ trackEditing: editing, tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!

    // Both inside Dubs → New folder and No folder, and Dubs is not listed.
    fireEvent.click(named("Target audio"))
    fireEvent.click(named("Spanish"), { metaKey: true })
    fireEvent.contextMenu(named("Spanish"))
    fireEvent.click(screen.getByText("Move 2 tracks to"))
    expect(screen.getByRole("menuitem", { name: "New folder" })).toBeInTheDocument()
    expect(screen.queryByRole("menuitem", { name: "Dubs" })).toBeNull()
    fireEvent.click(screen.getByRole("menuitem", { name: "No folder" }))
    expect((editing.onLeaveFolder.mock.calls[0][0] as string[]).sort()).toEqual(["target-audio", "trk-es"])

    // Outside → Dubs is listed, and there is no folder to leave.
    fireEvent.click(named("Source audio"))
    fireEvent.contextMenu(named("Source audio"))
    fireEvent.click(screen.getByText("Move to"))
    expect(screen.queryByRole("menuitem", { name: "No folder" })).toBeNull()
    fireEvent.click(screen.getByRole("menuitem", { name: "Dubs" }))
    expect(editing.onMoveToFolder).toHaveBeenCalledWith(["source-audio"], "grp")
  })

  // Like drops, "Move to" moves are held until the track list settles: several
  // made in a row are saved together, once, after the last of them.
  it("saves Move to moves once the list has been left alone, not per move", () => {
    const editing = editingActions()
    render(selectable({ trackEditing: editing, tracks: foldedTracks() }))
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!
    const moveSourceAudio = (choice: string) => {
      fireEvent.click(named("Source audio"))
      fireEvent.contextMenu(named("Source audio"))
      fireEvent.click(screen.getByText("Move to"))
      const item = screen.getByRole("menuitem", { name: choice })
      fireEvent.pointerDown(item)
      fireEvent.click(item)
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      moveSourceAudio("Dubs")
      act(() => { vi.advanceTimersByTime(TRACK_ORDER_SAVE_QUIET_MS - 100) })
      moveSourceAudio("New folder")
      act(() => { vi.advanceTimersByTime(TRACK_ORDER_SAVE_QUIET_MS - 1) })
      expect(editing.onSaveMoves).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(editing.onSaveMoves).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it("makes a folder FROM the selection through Move to → New folder", () => {
    const editing = editingActions()
    render(selectable({ trackEditing: editing }))
    fireEvent.click(rows()[1])
    fireEvent.click(rows()[2], { metaKey: true })
    fireEvent.contextMenu(rows()[2])
    fireEvent.click(screen.getByText("Move 2 tracks to"))
    fireEvent.click(screen.getByRole("menuitem", { name: "New folder" }))
    expect(editing.onCreateFolderFrom).toHaveBeenCalledTimes(1)
    expect((editing.onCreateFolderFrom.mock.calls[0][0] as string[]).sort()).toEqual([
      "source-audio",
      "target-audio",
    ])
  })

  it("deletes a whole selection behind one confirmation", () => {
    const editing = editingActions()
    render(
      selectable({
        trackEditing: editing,
        tracks: deriveTracksForFile({
          trackOverrides: {
            "trk-a": { kind: "audio", name: "One", order: 5 },
            "trk-b": { kind: "audio", name: "Two", order: 6 },
          },
        }),
      }),
    )
    const named = (name: string) => Array.from(rows()).find((r) => r.textContent?.includes(name))!
    fireEvent.click(named("One"))
    fireEvent.click(named("Two"), { metaKey: true })
    fireEvent.contextMenu(named("Two"))
    fireEvent.click(screen.getByText("Delete 2 tracks"))
    expect(editing.onDelete).not.toHaveBeenCalled()
    expect(screen.getByTestId("tl-delete-track-dialog")).toHaveTextContent("Delete 2 tracks?")
    fireEvent.click(screen.getByTestId("tl-delete-track-confirm"))
    expect((editing.onDelete.mock.calls[0][0] as string[]).sort()).toEqual(["trk-a", "trk-b"])
  })

  it("gives a folder a disclosure control instead of a colour dot", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}}
      />,
    )
    const toggle = screen.getByTestId("tl-folder-toggle-grp")
    expect(toggle).toHaveAttribute("aria-expanded", "true")
    fireEvent.click(toggle)
    expect(screen.getByTestId("tl-folder-toggle-grp")).toHaveAttribute("aria-expanded", "false")
  })
})

// AQU-646 stage 1: Free timing does not exist for a subtitle import — its cues
// are already timed to a video — so such a file has exactly one mode, and the
// workspace withholds the control entirely rather than showing an
// unchangeable label. A choice nobody can make is only a question.
describe("TimelineEditor — withholding the timing-mode control", () => {
  beforeEach(() => { topOwner.value = 1 })

  const editor = (extra: Record<string, unknown>) => (
    <TimelineEditor
      fileId="hidemode" coreMediaUrl={null} editable cells={[]} onRetimeSubtitle={() => {}} {...extra}
    />
  )

  it("hideTimingMode removes it above the maintainer floor and below it alike", () => {
    const { rerender } = render(editor({ hideTimingMode: true, onChangeTimingMode: vi.fn() }))
    expect(screen.queryByTestId("tl-timing-mode")).toBeNull()
    expect(screen.queryByTestId("tl-timing-mode-dubbing")).toBeNull()
    // Below the floor the same prop must not leave the read-only label behind.
    rerender(editor({ hideTimingMode: true }))
    expect(screen.queryByTestId("tl-timing-mode")).toBeNull()
    expect(screen.queryByTestId("tl-timing-mode-dubbing")).toBeNull()
  })

  it("is shown by default — an imported recording still chooses its mode", () => {
    render(editor({ onChangeTimingMode: vi.fn() }))
    expect(screen.getByTestId("tl-timing-mode")).toHaveAttribute("data-mode", "dubbing")
    expect(screen.getByTestId("tl-timing-mode-trigger")).toHaveTextContent("Follows source")
  })
})

// ── Stage 4: what linking mode says when it KNOWS nothing ──
//
// 2026-08-14: a dead cell_links table (read failing) plus a matcher that had
// never run rendered as every one of 548 cues confidently amber — "unlinked" —
// which reads as a fact nobody has. The amber mark exists to surface a handful
// of genuine orphans among hundreds of pairings; in both know-nothing states it
// is suppressed and a sentence says the true thing instead.
describe("TimelineEditor — linking mode's know-nothing states", () => {
  beforeEach(() => { topOwner.value = 1; resetVideoDurationsForTests() })

  const VIDEO = "https://cdn/episode.m3u8"

  const subs = [
    cell({ id: "s1", original: "One", medium: "text", startTime: 10, endTime: 20 }),
    cell({ id: "s2", original: "Two", medium: "text", startTime: 30, endTime: 40 }),
  ]
  const cues = [
    cell({ id: "c1", original: "One", startTime: 10, endTime: 20 }),
    cell({ id: "c2", original: "Whoa!", startTime: 25, endTime: 26 }),
  ]
  const tracks = deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true })

  const renderLinking = (over: Record<string, unknown> = {}) => {
    setVideoDurationSec(VIDEO, 120)
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={VIDEO} editable cells={subs}
        tracks={tracks} audioCues={cues} onRetimeSubtitle={() => {}}
        onToggleCueLink={() => {}}
        {...over}
      />,
    )
    armLinking()
  }

  const amberCount = () =>
    screen.getAllByTestId("tl-link-target").filter((el) => el.dataset.linkState === "unlinked").length

  it("suppresses every amber mark and explains, when nothing has ever been paired", () => {
    renderLinking({ cueLinks: buildCueLinkIndex([]) })
    expect(amberCount()).toBe(0)
    expect(screen.getByTestId("tl-linking-notice")).toHaveTextContent(/never been paired/)
  })

  it("suppresses amber and says so in red when the links READ failed", () => {
    // Failed ≠ empty: we could not ask, so we do not know. Even links we DO
    // hold locally may be stale, hence the notice rather than silence.
    renderLinking({
      cueLinks: buildCueLinkIndex([{
        kind: "text-audio", fromFileId: "f1", fromCellId: "s1",
        toFileId: "f-cues", toCellId: "c1", origin: "auto", confidence: 1,
      }]),
      cueLinksFailed: true,
    })
    expect(amberCount()).toBe(0)
    expect(screen.getByTestId("tl-linking-notice")).toHaveTextContent(/couldn't be loaded/)
  })

  it("marks ONLY the genuine orphans once real pairings exist", () => {
    // c1 is paired; c2 ("Whoa!") is a real orphan and keeps its mark. s2 is an
    // unpaired subtitle and keeps its mark on the text row.
    renderLinking({
      cueLinks: buildCueLinkIndex([{
        kind: "text-audio", fromFileId: "f1", fromCellId: "s1",
        toFileId: "f-cues", toCellId: "c1", origin: "auto", confidence: 1,
      }]),
    })
    const amber = screen.getAllByTestId("tl-link-target").filter((el) => el.dataset.linkState === "unlinked")
    expect(amber.map((el) => el.dataset.cellId).sort()).toEqual(["c2", "s2"])
    expect(screen.queryByTestId("tl-linking-notice")).not.toBeInTheDocument()
  })
})

// ── The Target audio row is about the file's UNITS, not about a video ──
//
// Sam, 2026-08-14: "the target audio recording buttons aligned with existing
// cells should always be there and should not be gated by anything." The row
// used to resolve `subtitleFileWithFootage ? subtitle : dialogue`, so a
// subtitle file with no video linked fell through to `dialogue` — which a VTT
// import never fills — and came up completely empty: no chips, no per-line
// record buttons, no way in from the timeline at all.
describe("TimelineEditor — the Target audio row's units", () => {
  beforeEach(() => { topOwner.value = 1; resetVideoDurationsForTests() })

  const subs = [
    cell({ id: "s1", original: "One", medium: "text", startTime: 0, endTime: 4 }),
    cell({ id: "s2", original: "Two", medium: "text", startTime: 5, endTime: 9 }),
  ]
  const tracks = (hasAudioCues: boolean) =>
    deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues })

  const recordButtons = () => screen.queryAllByTestId(/^tl-target-empty-.*-record$/)

  it("offers a record button per subtitle line with NO video linked", () => {
    // The case that was broken outright.
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={subs}
        tracks={tracks(false)} onRetimeSubtitle={() => {}} onOpenRecording={() => {}}
      />,
    )
    expect(recordButtons()).toHaveLength(2)
  })

  it("still offers one per line WITH a video linked", () => {
    // Unchanged: a subtitle-with-footage file has an empty dialogue lane and
    // still lands on the subtitle cells.
    setVideoDurationSec("https://cdn/e.m3u8", 60)
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl="https://cdn/e.m3u8" editable cells={subs}
        tracks={tracks(false)} onRetimeSubtitle={() => {}} onOpenRecording={() => {}}
      />,
    )
    expect(recordButtons()).toHaveLength(2)
  })

  it("realigns onto the audio cues once an audio VTT is imported", () => {
    // Same row, different units — three cues, so three buttons, regardless of
    // there being two subtitle lines.
    const cues = [
      cell({ id: "c1", original: "One", startTime: 0, endTime: 2 }),
      cell({ id: "c2", original: "and a half", startTime: 2, endTime: 4 }),
      cell({ id: "c3", original: "Two", startTime: 5, endTime: 9 }),
    ]
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={subs}
        tracks={tracks(true)} audioCues={cues} targetCells={cues}
        onRetimeSubtitle={() => {}} onOpenRecording={() => {}}
      />,
    )
    expect(recordButtons().map((b) => b.getAttribute("data-testid")).sort()).toEqual([
      "tl-target-empty-c1-record",
      "tl-target-empty-c2-record",
      "tl-target-empty-c3-record",
    ])
  })
})

// While the matcher is writing pairings (Sam, 2026-08-14: "a little loading
// circle... just to indicate the links are working themselves out and it's not
// just broken"). It is several hundred events and a few round trips, and until
// it lands the row is indistinguishable from a matcher that found nothing.
describe("TimelineEditor — pairing in progress", () => {
  beforeEach(() => { topOwner.value = 1; resetVideoDurationsForTests() })

  const subs = [cell({ id: "s1", original: "One", medium: "text", startTime: 10, endTime: 20 })]
  const cues = [cell({ id: "c1", original: "One", startTime: 10, endTime: 20 })]
  const tracks = deriveTracksForFile(null, {
    isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true,
  })

  const renderPairing = (over: Record<string, unknown> = {}) =>
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={subs}
        tracks={tracks} audioCues={cues} onRetimeSubtitle={() => {}}
        onToggleCueLink={() => {}} {...over}
      />,
    )

  it("says it is pairing rather than offering to", () => {
    // The Check square carries a spinner while pairing runs (its name is in
    // its tooltip since the media redesign put it in the 40 px top bar).
    renderPairing({ cueLinksPending: true })
    expect(within(screen.getByTestId("tl-check-menu")).getByRole("status")).toBeInTheDocument()
  })

  it("goes back to offering once the pairings have landed", () => {
    renderPairing({ cueLinksPending: false })
    fireEvent.click(screen.getByTestId("tl-check-menu"))
    expect(screen.getByText("Check links")).toBeInTheDocument()
  })

  it("does not claim 'never been paired' while pairing is still running", () => {
    // The notice is for a standing state. Mid-write it is a state actively
    // being left, and saying so would send you off to fix what is fixing itself.
    renderPairing({ cueLinksPending: true })
    armLinking()
    expect(screen.queryByTestId("tl-linking-notice")).not.toBeInTheDocument()
  })

  it("still says it once pairing has finished and found nothing", () => {
    renderPairing({ cueLinksPending: false })
    armLinking()
    expect(screen.getByTestId("tl-linking-notice")).toHaveTextContent(/never been paired/)
  })
})

// ── An audio cue is a real selection (Sam, 2026-08-14) ──
//
// Stage 2 made cue chips seek-only, because selection drove three text-cell
// surfaces and a cue has a row in none of them. That was the wrong repair: the
// chip should select and draw as selected and fill the timing readout, and the
// one surface that genuinely needs a text row — the dialogue table — should be
// reached through the cue's LINKS, which stage 4 finally makes possible.
describe("TimelineEditor — selecting an audio cue", () => {
  beforeEach(() => { topOwner.value = 1; resetVideoDurationsForTests() })

  const subs = [cell({ id: "s1", original: "One", medium: "text", startTime: 0, endTime: 4 })]
  const cues = [
    cell({ id: "c1", original: "Whoa there", startTime: 10, endTime: 20 }),
    cell({ id: "c2", original: "Easy now", startTime: 30, endTime: 40 }),
  ]
  const tracks = deriveTracksForFile(null, {
    isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true,
  })

  const CUE_VIDEO = "https://cdn/episode.m3u8"
  const renderCues = (over: Record<string, unknown> = {}) => {
    setVideoDurationSec(CUE_VIDEO, 120)
    return render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={CUE_VIDEO} editable cells={subs}
        tracks={tracks} audioCues={cues} onRetimeSubtitle={() => {}} {...over}
      />,
    )
  }

  const cueCard = (id: string) =>
    within(screen.getByTestId("tl-source-regions")).getByTestId(`tl-card-${id}`)

  it("marks the chip as selected when it is clicked", () => {
    renderCues()
    expect(cueCard("c1").className).not.toContain("ring-sky-500")
    fireEvent.click(cueCard("c1"))
    expect(cueCard("c1").className).toContain("ring-sky-500")
  })

  it("fills the timing readout, which used to come up blank for cues", () => {
    // `currentCell` searched only this file's cells, and a cue lives in the
    // hidden sibling — so every chip on this row read as nothing selected.
    renderCues()
    expect(screen.getByTestId("tl-detail-empty")).toBeInTheDocument()
    fireEvent.click(cueCard("c1"))
    expect(screen.getByTestId("tl-detail")).toBeInTheDocument()
  })

  it("reports the cue so the workspace can follow its links to the table", () => {
    const onCueActivated = vi.fn()
    renderCues({ onCueActivated })
    fireEvent.click(cueCard("c2"))
    expect(onCueActivated).toHaveBeenCalledWith("c2")
  })

  it("never routes a cue through onChipActivated", () => {
    // That one scrolls the dialogue table BY CELL ID, and a cue has no row —
    // it would scroll to nothing and silently disengage follow.
    const onChipActivated = vi.fn()
    renderCues({ onChipActivated, onCueActivated: vi.fn() })
    fireEvent.click(cueCard("c1"))
    expect(onChipActivated).not.toHaveBeenCalled()
  })
})

// ── The checks are setup work, not contributor work ──────────────────────
//
// Reviewing pairings and settling character disagreements happens BEFORE a file
// reaches translators and dubbers — and they are exactly the contributors who
// should not be re-deciding it afterwards. The client's producer sets projects
// up, so she clears the bar; a contributor does not. (Sam, 2026-08-18.)
//
// The IMPORT was already gated; these two surfaces were not — ProjectWorkspace
// always passed the handler, so anyone could open the drawer and write
// resolutions.

describe("who may use the Check tools", () => {
  const checkProps = {
    cells: [
      { id: "s1", fileId: "f1", original: "One", translated: "", startTime: 0, endTime: 2 },
      { id: "s2", fileId: "f1", original: "Two", translated: "", startTime: 3, endTime: 5 },
    ] as unknown as React.ComponentProps<typeof TimelineEditor>["cells"],
    coreMediaUrl: null,
    fileId: "f1",
    onRetimeSubtitle: () => {},
    audioCues: [
      { id: "q1", fileId: "f2", original: "One", startTime: 0, endTime: 2 },
    ] as unknown as React.ComponentProps<typeof TimelineEditor>["audioCues"],
    onToggleCueLink: () => {},
    onReviewCharacterDisagreements: () => {},
    editable: true,
  } satisfies Partial<React.ComponentProps<typeof TimelineEditor>>

  it("offers both checks when the bar is cleared", () => {
    render(<TimelineEditor {...checkProps} canCheck />)
    fireEvent.click(screen.getByTestId("tl-check-menu"))
    expect(screen.getByText("Check links")).toBeInTheDocument()
    expect(screen.getByText("Check characters")).toBeInTheDocument()
    expect(screen.getByText("Check characters").closest("[data-align]")).toHaveAttribute("data-align", "start")
  })

  it("hides the whole menu below it", () => {
    render(<TimelineEditor {...checkProps} canCheck={false} />)
    expect(screen.queryByTestId("tl-check-menu")).not.toBeInTheDocument()
  })

  it("leaves Sources alone — importing has its own floor", () => {
    render(
      <TimelineEditor
        {...checkProps}
        canCheck={false}
        onRequestImportCharacters={() => {}}
        canImportCharacters
      />,
    )
    expect(screen.getByTestId("tl-sources-menu")).toBeInTheDocument()
  })

})

// AQU-1758 (Sam's decision 7): Sources sits behind the project's "film and
// sources" setting, off by default for a project of books and documents.
describe("the Sources menu follows the project's film and sources setting", () => {
  const props = {
    cells: [{ id: "s1", fileId: "f1", original: "One", translated: "", startTime: 0, endTime: 2 }] as unknown as CellData[],
    fileId: "f1", coreMediaUrl: null, editable: true, onRetimeSubtitle: () => {},
    onRequestImportCharacters: () => {}, canImportCharacters: true,
  }

  it("shows it when the setting is on", () => {
    render(<TimelineEditor {...props} showSources />)
    expect(screen.getByTestId("tl-sources-menu")).toBeInTheDocument()
  })

  it("hides it when the setting is off", () => {
    render(<TimelineEditor {...props} showSources={false} />)
    expect(screen.queryByTestId("tl-sources-menu")).not.toBeInTheDocument()
  })
})

// ── Sources is project setup (Sam, 2026-08-18) ───────────────────────────
//
// The film, the audio cues and the character sheets are all attached before
// the file is handed to translators and dubbers, and all three are gated at
// project lead. A button that opens onto three greyed-out rows reads as "you
// are missing something" rather than "this is not yours to change".

describe("the Sources menu disappears when nothing in it is yours", () => {
  const sourceProps = {
    cells: [
      { id: "s1", fileId: "f1", original: "One", translated: "", startTime: 0, endTime: 2 },
    ] as unknown as React.ComponentProps<typeof TimelineEditor>["cells"],
    coreMediaUrl: null,
    fileId: "f1",
    onRetimeSubtitle: () => {},
    editable: true,
    onRequestLinkVideo: () => {},
    onRequestImportAudioVtt: () => {},
    onRequestImportCharacters: () => {},
  } satisfies Partial<React.ComponentProps<typeof TimelineEditor>>

  it("is gone entirely for someone who can attach none of it", () => {
    render(
      <TimelineEditor
        {...sourceProps}
        canLinkVideo={false}
        canImportAudioVtt={false}
        canImportCharacters={false}
      />,
    )
    expect(screen.queryByTestId("tl-sources-menu")).not.toBeInTheDocument()
  })

  it("stays for someone who can attach even one of them", () => {
    // A lead missing one specific permission keeps the menu — and the badges
    // that say what is already attached.
    render(
      <TimelineEditor
        {...sourceProps}
        canLinkVideo={false}
        canImportAudioVtt={false}
        canImportCharacters
      />,
    )
    expect(screen.getByTestId("tl-sources-menu")).toBeInTheDocument()
  })
})

// ── What the text column under the timeline is called (Sam, 2026-08-20) ─────
//
// It said "Dialogue" — a word of the app's own invention sitting between two
// labels it kept being confused with: the track gutter directly above already
// says "Source text" for the same cells, and the heard lines from the audio
// sibling are "Audio cues" a few inches away. These cells are the subtitles,
// so they say so.

describe("the text panel's row has no heading of its own", () => {
  // Media redesign, layout: the Text panel's strip names it ("Text") and
  // carries its controls, so the context row under it says only what the
  // current line says about itself — and nothing at all for no selection.
  it("names nothing, with or without a video", () => {
    const { rerender } = render(
      <TimelineEditor fileId="heading" coreMediaUrl={null} editable cells={[]} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.getByTestId("tl-dialogue-header")).not.toHaveTextContent("Text")
    rerender(
      <TimelineEditor fileId="heading" coreMediaUrl="https://example.test/master.m3u8" editable cells={[]} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.getByTestId("tl-dialogue-header")).not.toHaveTextContent("Text")
    expect(screen.getByTestId("tl-dialogue-header")).not.toHaveTextContent("Source text")
  })
})

// ── The project timing lock (AQU-646, Sam 2026-08-20) ────────────────────
//
// "When a subtitle VTT gets imported and nothing else has been added yet, I can
// technically go into the timeline and the chips have handlebars and I can
// totally mess up the timings."
//
// He was right, and the reason was precise: the guard that freezes imported
// rows was `subtitleFileWithFootage ? isUserAddedLine : undefined`, and
// `subtitleFileWithFootage` requires a LINKED FILM. With no film it was
// `undefined` and every imported row was draggable. So the first test here is
// his exact arrangement — a subtitle file, nothing else, no film.

describe("the project timing lock", () => {
  const imported = () =>
    cell({ id: "s1", original: "Imported line", medium: "text", startTime: 0, endTime: 8 })
  const added = () =>
    cell({
      id: "s2",
      original: "Added line",
      medium: "text",
      startTime: 12,
      endTime: 20,
      metadata: { aquillaOrigin: { version: 1, kind: "user-insert" } },
    })

  /** The resize grips — the "handlebars" Sam saw. They carry no testid of
   *  their own, so they are found the way the card renders them. */
  const grips = (id: string) =>
    screen.getByTestId(`tl-card-${id}`).querySelectorAll(".cursor-ew-resize")

  it("leaves the handles on an imported row when the project is unlocked", () => {
    // The control. Without this the next test would pass against a card that
    // never had grips for some unrelated reason (too narrow, too short).
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[imported()]} onRetimeSubtitle={() => {}}
        timingLocked={false}
      />,
    )
    expect(grips("s1").length).toBeGreaterThan(0)
  })

  it("never draws them on a book or document's text, unlocked or not (AQU-1758)", () => {
    // A book opens on the timeline since the Audio view went. Dragging a verse
    // would give it a time, and quietly start timing the book.
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[imported()]} onRetimeSubtitle={() => {}}
        timingLocked={false}
        sequenceOrdered
      />,
    )
    expect(grips("s1")).toHaveLength(0)
  })

  it("takes them away when it is locked — with no film linked, Sam's case", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[imported()]} onRetimeSubtitle={() => {}}
        timingLocked
      />,
    )
    expect(grips("s1")).toHaveLength(0)
  })

  it("unlocking THAWS a file with a film linked — the case that made it a no-op", () => {
    // Sam, 2026-08-20: "when timing is unlocked AND an audio vtt is present,
    // timing is still locked." The real correlate was the LINKED FILM: the old
    // footage guard froze the rows on its own, so the `||` meant unlocking
    // could never defeat it — on every episode in the dubbing workflow, which
    // all have a film. The lock is now the only gate.
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl="https://cdn/ep101.m3u8" editable
        cells={[imported()]} onRetimeSubtitle={() => {}}
        timingLocked={false}
      />,
    )
    expect(grips("s1").length).toBeGreaterThan(0)
  })

  it("still freezes a film-linked file while it is LOCKED", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl="https://cdn/ep101.m3u8" editable
        cells={[imported()]} onRetimeSubtitle={() => {}}
        timingLocked
      />,
    )
    expect(grips("s1")).toHaveLength(0)
  })

  it("still lets someone move a line they added themselves", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[imported(), added()]} onRetimeSubtitle={() => {}}
        timingLocked
      />,
    )
    expect(grips("s1")).toHaveLength(0)
    expect(grips("s2").length).toBeGreaterThan(0)
  })

  it("says so, and keeps saying so, while the project is unlocked", () => {
    // Sam: "the app should remind you when you're unlocked." A toast would go
    // away; the risk is a project left unlocked for a week without anyone
    // noticing, so the reminder is part of the toolbar.
    const { unmount } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[imported()]} onRetimeSubtitle={() => {}}
        timingLocked={false}
      />,
    )
    expect(screen.getByTestId("tl-timing-unlocked")).toBeInTheDocument()
    unmount()

    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[imported()]} onRetimeSubtitle={() => {}}
        timingLocked
      />,
    )
    expect(screen.queryByTestId("tl-timing-unlocked")).not.toBeInTheDocument()
  })
})

// ── Pairing asks first (AQU-646, Sam 2026-08-20) ─────────────────────────
//
// "When a link is broken or made, there should be a modal pop-up that asks are
// you sure? I know that sounds super annoying, but for now better safe than
// sorry."
//
// It is affordable because the bulk pairing happens at import — this mode
// corrects the tail — and it earns its keep because a pairing decides which
// recording is attributed to which line, and a mis-click says so silently.

describe("confirming a pairing", () => {
  const subs = [cell({ id: "s1", original: "Andrew, look.", medium: "text", startTime: 10, endTime: 20 })]
  const cues = [cell({ id: "c1", original: "Andrew, look.", startTime: 10, endTime: 20 })]
  const tracks = deriveTracksForFile(null, {
    isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true,
  })

  const renderLinking = (over: Record<string, unknown> = {}) => {
    const onToggleCueLink = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={subs}
        tracks={tracks} audioCues={cues} onRetimeSubtitle={() => {}}
        onToggleCueLink={onToggleCueLink} {...over}
      />,
    )
    armLinking()
    return onToggleCueLink
  }

  /** Pick one side's chip, then click the other's — the click that pairs. */
  const clickBothSides = () => {
    const targets = screen.getAllByTestId("tl-link-target")
    const s1 = targets.find((el) => el.getAttribute("data-cell-id") === "s1")!
    const c1 = targets.find((el) => el.getAttribute("data-cell-id") === "c1")!
    fireEvent.click(s1)
    fireEvent.click(c1)
  }

  it("asks before pairing, and does not pair until you say yes", () => {
    const onToggleCueLink = renderLinking()
    clickBothSides()
    expect(onToggleCueLink).not.toHaveBeenCalled()
    expect(screen.getByTestId("cue-link-confirm")).toBeInTheDocument()

    fireEvent.click(screen.getByTestId("cue-link-confirm-go"))
    expect(onToggleCueLink).toHaveBeenCalledWith("s1", "c1", true)
  })

  it("backing out leaves the pairing alone", () => {
    const onToggleCueLink = renderLinking()
    clickBothSides()
    fireEvent.click(screen.getByTestId("cue-link-confirm-cancel"))
    expect(onToggleCueLink).not.toHaveBeenCalled()
    expect(screen.queryByTestId("cue-link-confirm")).not.toBeInTheDocument()
  })

  it("asks before BREAKING one too, and says which way it is going", () => {
    // Sam: "both directions deserve it." The pair already exists here, so the
    // same click is an unpair — and the dialog has to say so, since the two
    // acts are opposites reached by an identical gesture.
    const onToggleCueLink = renderLinking({
      cueLinks: {
        cuesForText: new Map([["s1", ["c1"]]]),
        textForCue: new Map([["c1", ["s1"]]]),
      },
    })
    clickBothSides()
    const dialog = screen.getByTestId("cue-link-confirm")
    expect(dialog).toHaveTextContent(/Break this pairing\?/)
    fireEvent.click(screen.getByTestId("cue-link-confirm-go"))
    expect(onToggleCueLink).toHaveBeenCalledWith("s1", "c1", false)
  })

  it("names both lines, because the risk is that you clicked the wrong chip", () => {
    renderLinking()
    clickBothSides()
    const dialog = screen.getByTestId("cue-link-confirm")
    // Its time and the opening of its words, for each side.
    expect(dialog).toHaveTextContent("Andrew, look.")
    expect(dialog).toHaveTextContent("Heard")
    expect(dialog).toHaveTextContent("Subtitle")
  })
})

// ── AQU-646 stage 3b: the gutter collapses ───────────────────────────────────
//
// Sam, 2026-08-24: "make the gutter collapsible, and when it's expanded it
// should be fully expanded so that you can see the full name and all the
// information… they would all do so at once."
//
// The last clause is the requirement these cases exist for. A per-row version
// of this would look almost identical in a screenshot and be the wrong feature,
// so "every row together" is asserted directly rather than inferred from one.
describe("TimelineEditor — the track gutter collapses and expands", () => {
  beforeEach(() => {
    topOwner.value = 1
    localStorage.clear()
  })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]

  const gutter = () => screen.getByTestId("tl-scroll").previousElementSibling as HTMLElement
  const names = () =>
    Array.from(gutter().querySelectorAll("span.font-semibold")).map((el) => el.textContent)
  // Media redesign, layout: the « » in the corner became "Show the track
  // names" in the timeline's settings (no chevrons in the layout any more).
  const toggle = () => inTimelineSettings(() => screen.getByTestId("tl-gutter-toggle"))

  // `onReorderTrack` throughout, because that is the gate on `data-tl-track-row`
  // — a viewer's rows carry no attribute at all, and asserting over them would
  // pass by finding nothing.
  const editor = (props: Record<string, unknown> = {}) => (
    <TimelineEditor
      fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}}
      onReorderTrack={() => {}} {...props}
    />
  )

  it("hides EVERY track's name at once, and brings them all back at once", () => {
    render(editor())
    expect(names()).toEqual(["Source text", "Source audio", "Target audio"])

    fireEvent.click(toggle())
    // Three rows, three blanks — not "fewer names", and not fewer ROWS either.
    // One row keeping its label would be the per-row feature Sam explicitly did
    // not ask for; a row disappearing would desync the gutter from the lanes.
    expect(names()).toEqual(["", "", ""])

    fireEvent.click(toggle())
    expect(names()).toEqual(["Source text", "Source audio", "Target audio"])
  })

  it("narrows the column itself, not just its contents", () => {
    render(editor())
    const grid = gutter().parentElement as HTMLElement
    expect(grid.style.gridTemplateColumns).toBe("240px minmax(0, 1fr)")
    fireEvent.click(toggle())
    expect(grid.style.gridTemplateColumns).toBe("56px minmax(0, 1fr)")
  })

  it("leaves every collapsed row still able to say which track it is", () => {
    // The names are the only thing a collapsed row loses, and losing them
    // outright would make the strip unusable — there would be no way to tell
    // track 2 from track 3 without expanding. The tooltip is that recovery,
    // and it is also the accessible name of a row that would otherwise
    // announce as its speaker button alone.
    render(editor())
    fireEvent.click(toggle())
    const rows = Array.from(gutter().querySelectorAll("[data-tl-track-row]"))
    expect(rows.map((r) => r.getAttribute("title"))).toEqual([
      "Source text",
      "Source audio",
      "Target audio",
    ])
    expect(rows.map((r) => r.getAttribute("aria-label"))).toEqual([
      "Source text",
      "Source audio",
      "Target audio",
    ])
  })

  it("says nothing extra while the names are on screen", () => {
    // A tooltip that repeats visible text is noise, and an aria-label there
    // would override the row's real content for a screen reader.
    render(editor())
    const rows = Array.from(gutter().querySelectorAll("[data-tl-track-row]"))
    expect(rows.every((r) => !r.hasAttribute("title"))).toBe(true)
    expect(rows.every((r) => !r.hasAttribute("aria-label"))).toBe(true)
  })

  it("keeps the rows countable, so dragging still works collapsed", () => {
    // `beginTrackDrag` bails outright when the `[data-tl-track-row]` count
    // disagrees with the rendered tracks — no error, no partial behaviour, just
    // a dead drag. Collapsing hides the name, but the whole row is the handle,
    // so the count must not move with it.
    render(editor())
    const before = gutter().querySelectorAll("[data-tl-track-row]").length
    expect(before).toBe(3)
    fireEvent.click(toggle())
    expect(gutter().querySelectorAll("[data-tl-track-row]").length).toBe(before)
  })

  it("puts the corner's controls outside the layout, where the ruler's height is set", () => {
    // The gutter's header and the ruler beside it are both h-7, and that shared
    // height IS the vertical coordinate frame every drop line and lift offset
    // is measured in. Controls in the normal flow would grow the header and put
    // all of them out by their height.
    render(editor())
    const corner = screen.getByTestId("tl-corner")
    expect(corner.className).toContain("absolute")
    expect((corner.parentElement as HTMLElement).className).toContain("h-7")
    expect(corner).toHaveTextContent("Tracks")
  })

  it("is a setting, ticked while the names show", () => {
    render(editor())
    expect(toggle()).toHaveAttribute("aria-checked", "true")
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute("aria-checked", "false")
  })

  it("remembers the choice against the file it was made on", () => {
    const { rerender } = render(editor())
    fireEvent.click(toggle())
    expect(names()).toEqual(["", "", ""])

    // A different file: this component is NOT remounted on a file switch, so a
    // preference that only lived in state would follow the user across — which
    // is the bug the zoom carried for months before stage 3 caught it.
    rerender(editor({ fileId: "f2" }))
    expect(names()).toEqual(["Source text", "Source audio", "Target audio"])

    rerender(editor({ fileId: "f1" }))
    expect(names()).toEqual(["", "", ""])
  })

  it("stores nothing for a file nobody toggled, so it keeps following the window's width (q331)", () => {
    render(editor())
    expect(localStorage.getItem("aquilla:tlGutterCollapsed:f1")).toBeNull()
  })

  it("remembers an expand the person chose, so a narrow window does not collapse it again (q331)", () => {
    render(editor())
    fireEvent.click(toggle())
    fireEvent.click(toggle())
    expect(localStorage.getItem("aquilla:tlGutterCollapsed:f1")).toBe("0")
  })
})

// Track reorder is a dnd-kit drag of the whole row. A press that has not
// moved far enough is still a click. The row keeps its height, and no drop
// line is drawn.
describe("TimelineEditor — dragging a track row reorders it", () => {
  beforeEach(() => { topOwner.value = 1 })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]

  it("reorders when the row is dropped on another track, and a short press does not", () => {
    const onReorderTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
      />,
    )
    layoutTrackSlots()
    const row = trackRowNamed("Source text")
    const host = trackSlot("Source text").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    fireEvent.pointerMove(document, trackPointer(start.x, start.y + 2))
    fireEvent.pointerUp(document, trackPointer(start.x, start.y + 2, 0))
    expect(onReorderTrack).not.toHaveBeenCalled()

    dragTrackOnto("Source text", "Source audio")
    expect(onReorderTrack).toHaveBeenCalledTimes(1)
    expect(onReorderTrack).toHaveBeenCalledWith("source-subtitles", 2.5)
  })

  it("paints a drop once it settles and saves it once the tracks are quiet, sooner if the user moves on", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      const onReorderTrack = vi.fn()
      const { rerender } = render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
        />,
      )
      const textBelowAudio = () => {
        const names = [...document.querySelectorAll("[data-tl-track-row]")].map((el) => el.textContent ?? "")
        return names.findIndex((n) => n.includes("Source text")) > names.findIndex((n) => n.includes("Source audio"))
      }
      const drop = () => {
        layoutTrackSlots()
        const host = trackSlot("Source text").getBoundingClientRect()
        const start = { x: host.left + host.width / 2, y: host.top + 12 }
        fireEvent.pointerDown(trackRowNamed("Source text"), trackPointer(start.x, start.y))
        const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
        fireEvent.pointerMove(document, nudged)
        fireEvent.pointerMove(document, nudged)
        const dest = trackSlot("Source audio").getBoundingClientRect()
        const point = trackPointer(dest.left + dest.width / 2, dest.top + 8)
        fireEvent.pointerMove(document, point)
        fireEvent.pointerUp(document, trackPointer(point.clientX, point.clientY, 0))
      }
      // The order paints once the row has landed; the save, which re-renders
      // the whole workspace, waits until the tracks have been left alone.
      // Until the paint the lanes are not redrawn at all — not on the lift,
      // not on the drop — which on a long file is the whole cost of a drag.
      // The paint moves the lanes it already drew rather than drawing them again.
      const laneEpoch = () => screen.getByTestId("tl-editor").getAttribute("data-tl-lane-epoch")
      const beforeDrag = laneEpoch()
      drop()
      act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS - 1) })
      expect(textBelowAudio()).toBe(false)
      expect(laneEpoch()).toBe(beforeDrag)
      const drawsBeforePaint = laneDraws.count
      act(() => { vi.advanceTimersByTime(1) })
      expect(textBelowAudio()).toBe(true)
      expect(laneDraws.count).toBe(drawsBeforePaint)
      act(() => { vi.advanceTimersByTime(TRACK_ORDER_SAVE_QUIET_MS - 1) })
      expect(onReorderTrack).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(onReorderTrack).toHaveBeenCalledTimes(1)
      expect(onReorderTrack).toHaveBeenLastCalledWith("source-subtitles", 2.5)
      expect(laneDraws.count).toBeGreaterThan(drawsBeforePaint)

      // Another drag holds the save off until it, too, is over.
      drop()
      act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS + TRACK_ORDER_SAVE_QUIET_MS - 100) })
      layoutTrackSlots()
      const host = trackSlot("Source audio").getBoundingClientRect()
      const start = { x: host.left + host.width / 2, y: host.top + 12 }
      fireEvent.pointerDown(trackRowNamed("Source audio"), trackPointer(start.x, start.y))
      const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
      act(() => { vi.advanceTimersByTime(TRACK_ORDER_SAVE_QUIET_MS) })
      expect(onReorderTrack).toHaveBeenCalledTimes(1)
      fireEvent.pointerUp(document, trackPointer(start.x, start.y, 0))
      act(() => { vi.advanceTimersByTime(TRACK_ORDER_SAVE_QUIET_MS) })
      expect(onReorderTrack).toHaveBeenCalledTimes(2)

      // Doing anything else saves at once: a click off the rows, a shortcut
      // (even before the row has landed), or switching to another file.
      const moveOn = [
        () => fireEvent.pointerDown(document.body),
        () => fireEvent.keyDown(document.body, { key: "z", metaKey: true }),
        () => rerender(
          <TimelineEditor
            fileId="f2" coreMediaUrl={null} editable cells={rowCells}
            onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
          />,
        ),
      ]
      for (const [i, moveOnNow] of moveOn.entries()) {
        drop()
        if (i !== 1) act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS) })
        moveOnNow()
        expect(onReorderTrack).toHaveBeenCalledTimes(3 + i)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps the dragged row at its own height and draws no drop line", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    layoutTrackSlots()
    const row = trackRowNamed("Source audio")
    const slot = trackSlot("Source audio")
    const host = slot.getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    expect(slot.className).not.toContain("opacity-0")
    // The moving row carries a solid surface, so the name it crosses does not
    // show through it. A row still sitting in its slot stays transparent.
    expect(slot.className).toContain("bg-background")
    expect(trackSlot("Source text").className).not.toContain("bg-background")
    expect(slot.style.height).toBe("")
    expect(row).toBeInTheDocument()
    expect(screen.queryByTestId("tl-track-drop-line")).toBeNull()
    expect(screen.queryByTestId("tl-track-drag-preview")).toBeNull()
    fireEvent.pointerUp(document, trackPointer(start.x, start.y, 0))
  })

  it("eases a row back into place with the same slide it used on the way out", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}} onRenameTrack={() => {}}
      />,
    )
    layoutTrackSlots()
    const from = trackRowNamed("Source text")
    const host = trackSlot("Source text").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(from, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    const audio = trackSlot("Source audio")
    const dest = audio.getBoundingClientRect()
    fireEvent.pointerMove(document, trackPointer(dest.left + dest.width / 2, dest.top + 8))
    expect(audio.style.transition).toContain("180ms")
    expect(audio.style.transform).toContain("translate3d")
    expect(audio.style.transform).not.toContain("0px, 0px, 0")
    const lane = document.querySelector<HTMLElement>('[data-tl-track-lane="source-audio"]')
    expect(lane).not.toBeNull()
    expect(lane?.style.transition).toContain("180ms")
    expect(lane?.style.transform).toMatch(/translateY\(-?\d/)
    expect(lane?.style.transform).not.toBe("translateY(0px)")
    // The slide is painted onto the lanes. Easing back changes the transform
    // and must not render the editor — that re-rendered every time column.
    const epoch = screen.getByTestId("tl-editor").getAttribute("data-tl-lane-epoch")

    fireEvent.pointerMove(document, trackPointer(start.x, start.y))
    expect(audio.style.transition).toContain("180ms")
    expect(audio.style.transform).toContain("translate3d(0px, 0px, 0)")
    expect(lane?.style.transition).toContain("180ms")
    expect(lane?.style.transform).toBe("translateY(0px)")
    expect(screen.getByTestId("tl-editor").getAttribute("data-tl-lane-epoch")).toBe(epoch)
    fireEvent.pointerUp(document, trackPointer(start.x, start.y, 0))
  })

  it("eases a row home when it is let go far below its slot", async () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}} onRenameTrack={() => {}}
      />,
    )
    layoutTrackSlots()
    const row = trackRowNamed("Source text")
    const slot = trackSlot("Source text")
    const host = slot.getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    const dropped = trackPointer(start.x, start.y + 640)
    fireEvent.pointerMove(document, dropped)
    const held = slot.style.transform
    expect(held).toContain("translate3d")
    expect(held).not.toContain("0px, 0px, 0")
    const lane = document.querySelector<HTMLElement>('[data-tl-track-lane="source-subtitles"]')
    expect(lane?.style.transform).toMatch(/translateY\(-?\d/)
    expect(lane?.style.transform).not.toBe("translateY(0px)")
    // Drawn over the lanes it crosses, a folder's band included.
    expect(lane).toHaveAttribute("data-tl-lifted")
    expect(document.querySelector('[data-tl-track-lane="source-audio"]')).not.toHaveAttribute("data-tl-lifted")

    fireEvent.pointerUp(document, trackPointer(dropped.clientX, dropped.clientY, 0))
    // Still at the release offset for this frame, so the return can ease.
    expect(slot.style.transform).toBe(held)
    expect(slot.style.transition).toContain("0ms")
    expect(lane?.style.transform).not.toBe("")
    expect(lane?.style.transform).not.toBe("translateY(0px)")

    // A transition starts from the last RESOLVED style, and the drop's frame
    // callback can run before the hold is ever painted. Layout must be read
    // while the hold is on the row, or the glide has no start to ease from.
    const readPoses: string[] = []
    const measure = slot.getBoundingClientRect
    slot.getBoundingClientRect = () => {
      readPoses.push(slot.style.transform)
      return measure()
    }
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    })
    expect(readPoses).toContain(held)
    expect(slot.style.transition).toMatch(/transform \d+ms cubic-bezier\(0\.2, 0, 0, 1\)/)
    expect(slot.style.transform).toBe("translate3d(0px, 0px, 0)")
    expect(lane?.style.transition).toBe(slot.style.transition)
    expect(lane?.style.transform).toBe("translateY(0px)")
    expect(lane).toHaveAttribute("data-tl-lifted")
    await waitFor(() => expect(lane).not.toHaveAttribute("data-tl-lifted"))
  })

  it("settles a swap by the leftover offset, not the whole drag", async () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}} onRenameTrack={() => {}}
      />,
    )
    layoutTrackSlots()
    const row = trackRowNamed("Source text")
    const slot = trackSlot("Source text")
    const host = slot.getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    const audio = trackSlot("Source audio")
    const dest = audio.getBoundingClientRect()
    const point = trackPointer(dest.left + dest.width / 2, dest.top + dest.height / 2)
    fireEvent.pointerMove(document, point)
    const held = translatedY(slot.style.transform)
    const neighborHeld = audio.style.transform
    expect(Math.abs(held)).toBeGreaterThan(20)
    expect(neighborHeld).not.toContain("0px, 0px, 0")

    fireEvent.pointerUp(document, trackPointer(point.clientX, point.clientY, 0))
    expect(translatedY(slot.style.transform)).toBe(held)

    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)))
    })
    const settled = translatedY(slot.style.transform)
    // The row eases from where the pointer left it onto the slot, a few pixels.
    expect(Math.abs(settled - held)).toBeLessThan(24)
    expect(settled).not.toBe(0)
    expect(audio.style.transform).toBe(neighborHeld)
    const lane = document.querySelector<HTMLElement>('[data-tl-track-lane="source-subtitles"]')
    expect(Math.abs(translatedY(lane?.style.transform ?? "") - settled)).toBeLessThan(1)
  })

  it("stops a row at the column's top edge, and lands it in the first slot when let go above it", () => {
    function Harness() {
      const [overrides, setOverrides] = useState<Record<string, { order: number }>>({})
      return (
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={deriveTracksForFile({ trackOverrides: overrides })}
          onRetimeSubtitle={() => {}}
          onReorderTrack={(trackId, order) => setOverrides((prev) => ({ ...prev, [trackId]: { order } }))}
          onRenameTrack={() => {}}
        />
      )
    }
    render(<Harness />)
    for (const slot of document.querySelectorAll<HTMLElement>("[data-reorderable]")) {
      slot.getBoundingClientRect = () => {
        const siblings = [...(slot.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-reorderable]") ?? [])]
        return trackBox(Math.max(0, siblings.indexOf(slot)) * 40, 40)
      }
    }
    const slots = () => [...document.querySelectorAll<HTMLElement>("[data-reorderable]")]
    const last = slots().at(-1)
    if (!last) throw new Error("no rows")
    const host = last.getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    const above = -30
    fireEvent.pointerDown(last.querySelector("[data-tl-track-row]") ?? last, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, trackPointer(start.x, above))
    fireEvent.pointerMove(document, trackPointer(start.x, above))
    expect(translatedY(last.style.transform)).toBe(-host.top)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      fireEvent.pointerUp(document, trackPointer(start.x, above, 0))
      // It never slides back toward the bottom on the way in.
      expect(host.top + translatedY(last.style.transform)).toBe(0)
      act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS) })
      expect(slots()[0]).toBe(last)
      expect(translatedY(last.style.transform)).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not replay a neighbour's finished slide when the new order paints", () => {
    // A stateful harness: the reorder writes straight back into the tracks
    // prop, so the new order paints the moment it is written — the geometry
    // the release animation actually meets in the app.
    function Harness() {
      const [overrides, setOverrides] = useState<Record<string, { order: number }>>({})
      return (
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={deriveTracksForFile({ trackOverrides: overrides })}
          onRetimeSubtitle={() => {}}
          onReorderTrack={(trackId, order) => setOverrides((prev) => ({ ...prev, [trackId]: { order } }))}
          onRenameTrack={() => {}}
        />
      )
    }
    render(<Harness />)
    // Live rects: a row's top follows its place in the DOM, so when the new
    // order paints, measurement sees the new layout — as a browser does.
    for (const slot of document.querySelectorAll<HTMLElement>("[data-reorderable]")) {
      slot.getBoundingClientRect = () => {
        const siblings = [...(slot.parentElement?.querySelectorAll<HTMLElement>(":scope > [data-reorderable]") ?? [])]
        return trackBox(Math.max(0, siblings.indexOf(slot)) * 40, 40)
      }
    }
    const row = trackRowNamed("Source text")
    const host = trackSlot("Source text").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    const audio = trackSlot("Source audio")
    const dest = audio.getBoundingClientRect()
    fireEvent.pointerMove(document, trackPointer(dest.left + dest.width / 2, dest.top + dest.height / 2))
    // The neighbour has already slid into the dragged row's slot.
    expect(translatedY(audio.style.transform)).toBe(-40)
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      fireEvent.pointerUp(document, trackPointer(dest.left + dest.width / 2, dest.top + dest.height / 2, 0))
      // Parked where the drag left it while the dropped row settles…
      expect(translatedY(audio.style.transform)).toBe(-40)
      act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS) })
    } finally {
      vi.useRealTimers()
    }
    // …then the new order paints and the neighbour is already home: no
    // transform, and no second glide over ground it already covered. (With
    // the release measured off a mid-slide rect, it snapped back a full
    // row and slid the same 40px again.)
    expect(trackSlot("Source audio")).toBe(audio)
    expect(audio.style.transform).toBe("")
  })

  // AQU-2492 (review of the dev merge, Nov 14): a drop is held for seconds
  // before it saves. Undo chosen with no ⌘ and no pointer (Enter on the
  // timeline menu's Undo, Space on a focused Undo button) skipped it and took
  // the step before. Any Undo or Redo saves what is held first.
  it("an Undo with no key or pointer saves the held drop first, so the drop is the step it undoes", async () => {
    const { undoLast } = await import("@/lib/history/history")
    const onReorderTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
      />,
    )
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      layoutTrackSlots()
      const host = trackSlot("Source text").getBoundingClientRect()
      const start = { x: host.left + host.width / 2, y: host.top + 12 }
      fireEvent.pointerDown(trackRowNamed("Source text"), trackPointer(start.x, start.y))
      const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
      const dest = trackSlot("Source audio").getBoundingClientRect()
      const point = trackPointer(dest.left + dest.width / 2, dest.top + 8)
      fireEvent.pointerMove(document, point)
      fireEvent.pointerUp(document, trackPointer(point.clientX, point.clientY, 0))
      act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS) })
      expect(onReorderTrack).not.toHaveBeenCalled()
      act(() => { void undoLast() })
      expect(onReorderTrack).toHaveBeenCalledWith("source-subtitles", 2.5)
    } finally {
      vi.useRealTimers()
    }
  })

  // AQU-2491 (review, Nov 9): a fingertip's tap often wanders 8–10 px, so on
  // a phone or an iPad the 3px threshold read a tap on a track's row as a
  // drag: the row lifted, and the tap's click was swallowed, so the track was
  // never selected. A finger or a pen needs to travel further.
  //
  // The rows drag through dnd-kit now, whose own distance is 8px for every
  // pointer; a finger or a pen still has to travel the app's touch slop.
  it("a finger's tap on a row that wanders 10px is still a tap: it selects the track; a mouse's 10px is a drag", () => {
    const onReorderTrack = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
      />,
    )
    const selected = (name: string) => trackRowNamed(name).hasAttribute("data-selected")
    const press = (name: string, pointerType: "touch" | "mouse") => {
      layoutTrackSlots()
      const row = trackRowNamed(name)
      const host = trackSlot(name).getBoundingClientRect()
      const at = (dy: number, buttons = 1) => ({ ...trackPointer(host.left + 40, host.top + 12 + dy, buttons), pointerType })
      fireEvent.pointerDown(row, at(0))
      fireEvent.pointerMove(document, at(10))
      fireEvent.pointerMove(document, at(10))
      // How far the row lifted off its place with the pointer.
      const lift = translatedY(trackSlot(name).style.transform)
      fireEvent.pointerUp(document, at(10, 0))
      fireEvent.click(row)
      return lift
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      expect(press("Source audio", "touch")).toBe(0)
      expect(selected("Source audio")).toBe(true)
      // Past the hold a drop waits out before it saves: nothing was dropped.
      act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS + TRACK_ORDER_SAVE_QUIET_MS) })
      expect(onReorderTrack).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
    expect(press("Source text", "mouse")).toBe(10)
    expect(selected("Source text")).toBe(false)
  })
})

// ── AQU-646 stage 3c ─────────────────────────────────────────────────────────
describe("TimelineEditor — an added track finds its takes where they actually live", () => {
  beforeEach(() => { topOwner.value = 1 })

  // THE BLOCKER (Sam, 2026-08-24): "I could record it… but then when I saved
  // it, it just would disappear."
  //
  // On a file with an audio-cue sibling a take NEVER lands on a subtitle cell —
  // `openRecordingTarget` redirects the mic to the cue that performs the line
  // and the take is written against that cue. An added track aligned to a
  // subtitle row was drawing over the subtitle cells, so its chips could never
  // appear however much audio it held. The data was on disk and correct; two
  // surfaces simply disagreed about where to look.
  const subtitleCells = [
    cell({ id: "s1", original: "One", translated: "Uno", medium: "text", startTime: 0, endTime: 4 }),
  ]
  /** The heard lines that perform them, in the sibling file. The first carries
   *  a take on the added track; the second is bare, so the mic belongs on it. */
  const cueCells = [
    cell({
      id: "cue1", fileId: "f1-cues", original: "One", medium: "media", startTime: 0, endTime: 4,
      selectedBySlot: { "trk-extra": "aud-extra" },
      attachments: {
        "aud-extra": { audioId: "aud-extra", slot: "trk-extra", url: "frontier-audio://aud-extra" },
      },
    } as unknown as Partial<CellData>),
    cell({ id: "cue2", fileId: "f1-cues", original: "Two", medium: "media", startTime: 5, endTime: 9 }),
  ]
  const withAddedTrack = deriveTracksForFile(
    {
      trackOverrides: {
        "trk-extra": { kind: "audio", name: "Extra", order: 9, sourceTrackId: "source-subtitles" },
      },
    },
    { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true },
  )

  it("draws a subtitle-aligned track's chip from the CUE that carries it", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={subtitleCells}
        audioCues={cueCells}
        targetCells={cueCells}
        tracks={withAddedTrack}
        onRetimeSubtitle={() => {}}
      />,
    )
    const lane = screen.getByTestId("tl-target-lane-trk-extra")
    // Before the fix this lane resolved over `subtitleCells`, which hold no
    // attachment at this slot, and rendered no chip at all.
    expect(within(lane).getByTestId("tl-target-cue1")).toBeInTheDocument()
  })

  // The other half of the same rule, and the one that silently breaks if only
  // `items` is fixed: the hover mic is drawn over the cells with NO take, so if
  // `empty` still came from the subtitle list the mic would offer to record a
  // line that already has audio.
  it("offers the mic over the cue cells too, not the subtitle cells", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={subtitleCells}
        audioCues={cueCells}
        targetCells={cueCells}
        tracks={withAddedTrack}
        onRetimeSubtitle={() => {}}
        onOpenRecording={() => {}}
      />,
    )
    const lane = screen.getByTestId("tl-target-lane-trk-extra")
    // The bare CUE gets the mic…
    expect(within(lane).getByTestId("tl-target-empty-cue2")).toBeInTheDocument()
    // …the one that already has a take does not…
    expect(within(lane).queryByTestId("tl-target-empty-cue1")).toBeNull()
    // …and the subtitle cell gets nothing at all, because recording there is
    // redirected to a cue and a slot over it would be an offer the app cannot
    // keep.
    expect(within(lane).queryByTestId("tl-target-empty-s1")).toBeNull()
  })

  // Group D (Nov 5, 2253 + 2227): a project lead can switch a file with an
  // audio cue file to Follows recordings. Its takes live on the cue sheet's
  // heard lines, so following the recordings it is THEIR lines that are laid
  // end to end. Laid out from the subtitle lines, which hold no take, the
  // Target audio row came up empty and Play all had nothing to play.
  describe("an audio cue file following the recordings (group D)", () => {
    const take = (id: string, ms: number) => ({
      selectedAudioId: `audio-${id}-take.webm`,
      attachments: { [`audio-${id}-take.webm`]: { type: "audio", url: "frontier-audio://t", durationMs: ms } },
    })
    const heard = [
      cell({ id: "cue1", fileId: "f1-cues", original: "Line one.", startTime: 1, endTime: 4, ...take("cue1", 6_000) } as Partial<CellData>),
      cell({ id: "cue2", fileId: "f1-cues", original: "Line two.", startTime: 5, endTime: 8, ...take("cue2", 2_000) } as Partial<CellData>),
    ]
    const raw = heard.map(({ attachments: _a, selectedAudioId: _s, ...c }) => c as CellData)
    const renderAt = (timingMode: "audioFirst" | "dubbing") =>
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable
          cells={subtitleCells}
          audioCues={raw}
          targetCells={heard}
          timingMode={timingMode}
          onRetimeSubtitle={() => {}}
        />,
      )

    it("lays the heard lines' dubs end to end", () => {
      renderAt("audioFirst")
      const one = screen.getByTestId("tl-target-cue1")
      const two = screen.getByTestId("tl-target-cue2")
      expect(parseFloat(one.style.left)).toBeCloseTo(0, 0)
      expect(parseFloat(one.style.width)).toBeCloseTo(6 * 38, 0)
      expect(parseFloat(two.style.left)).toBeCloseTo(6 * 38, 0)
    })

    it("following the source, the same dubs stay on their heard lines' own times", () => {
      renderAt("dubbing")
      expect(parseFloat(screen.getByTestId("tl-target-cue1").style.left)).toBeCloseTo(1 * 38, 0)
      expect(parseFloat(screen.getByTestId("tl-target-cue2").style.left)).toBeCloseTo(5 * 38, 0)
    })

    // AQU-2253 (browser pass, Nov 9): Play on such a file plays its heard
    // lines (the workspace's `playbackCells`), and the playhead has to follow
    // them. Scoped to the subtitle lines, the queue on a heard line read as
    // another file's: the playhead stood where the timeline was clicked while
    // the film and the bottom strip's time ran on.
    it("the playhead follows the queue while it plays the heard lines", () => {
      mockQueueState = { kind: "playing", cellIndex: 1, cellId: "cue2" }
      mockProgress = { currentTime: 7, duration: 8, rate: 1, volume: 1, programmeClock: true }
      try {
        renderAt("audioFirst")
        expect(parseFloat(screen.getByTestId("tl-playhead").style.left)).toBeCloseTo(7 * 38, 0)
      } finally {
        mockQueueState = { kind: "idle" }
        mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
      }
    })

    // AQU-2227 (review, Nov 9): the same file with recording lines of its own
    // (an uploaded recording cut into lines beside a linked film, or an
    // imported film whose heard lines already hold takes). Laid out from the
    // recording's lines, no heard line had a place: every take vanished from
    // the Target audio row and the file looked unrecorded.
    it("keeps the heard lines' dubs on the timeline when the file has recording lines of its own", () => {
      const clip = { "audio-f1-1690000000-shared.mp3": { type: "audio", url: "frontier-audio://src" } }
      const recordingLines = [
        cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10, attachments: clip } as Partial<CellData>),
        cell({ id: "m2", original: "Two", medium: "media", startTime: 10, endTime: 20, attachments: clip } as Partial<CellData>),
      ]
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl="https://cdn/episode.m3u8" editable
          cells={recordingLines}
          audioCues={raw}
          targetCells={heard}
          timingMode="audioFirst"
          onRetimeSubtitle={() => {}}
        />,
      )
      const one = screen.getByTestId("tl-target-cue1")
      const two = screen.getByTestId("tl-target-cue2")
      expect(parseFloat(one.style.left)).toBeCloseTo(0, 0)
      expect(parseFloat(one.style.width)).toBeCloseTo(6 * 38, 0)
      expect(parseFloat(two.style.left)).toBeCloseTo(6 * 38, 0)
    })

    // AQU-2253 (Nov 13): following the recordings only the heard lines play,
    // so a subtitle row has no place in what plays and its own Play did
    // nothing. It plays from the first heard line that performs it, or with
    // none, from the heard line sounding at the row's start, or the next one.
    describe("a subtitle row's own Play", () => {
      const heard3 = [...heard, cell({ id: "cue3", fileId: "f1-cues", original: "Line three.", startTime: 9, endTime: 10, ...take("cue3", 1_000) } as Partial<CellData>)]
      const raw3 = heard3.map(({ attachments: _a, selectedAudioId: _s, ...c }) => c as CellData)
      const rows = [
        cell({ id: "sA", original: "Performed", medium: "text", startTime: 50, endTime: 52 }),
        cell({ id: "sB", original: "Unperformed", medium: "text", startTime: 8.5, endTime: 9.5 }),
      ]
      const links = buildCueLinkIndex([{
        kind: "text-audio", fromFileId: "f1", fromCellId: "sA",
        toFileId: "f1-cues", toCellId: "cue2", origin: "auto", confidence: 1,
      }])
      const playRow = (cellId: string, timingMode: "audioFirst" | "dubbing") => {
        const onPlayFromTime = vi.fn()
        const props = {
          fileId: "f1", coreMediaUrl: null, editable: true, cells: rows,
          audioCues: raw3, targetCells: heard3, cueLinks: links, timingMode,
          onRetimeSubtitle: () => {}, onSeekToTime: vi.fn(), onPlayFromTime,
        }
        const { rerender } = render(<TimelineEditor {...props} activateRequest={null} />)
        rerender(<TimelineEditor {...props} activateRequest={{ cellId, nonce: 1, play: true }} />)
        return onPlayFromTime
      }

      it("plays from the heard line that performs it", () => {
        // cue1's 6 s take, then cue2: cue2 starts at 6 s.
        expect(playRow("sA", "audioFirst")).toHaveBeenCalledWith(6)
      })

      it("with no heard line performing it, plays from the first heard line at or after its start", () => {
        // cue3 (film 9 s) is the first at or after 8.5 s; laid out it starts at 6 + 2 = 8 s.
        expect(playRow("sB", "audioFirst")).toHaveBeenCalledWith(8)
      })

      it("following the source, plays from the row's own time", () => {
        expect(playRow("sA", "dubbing")).toHaveBeenCalledWith(50)
      })

      // AQU-2253 (review, Nov 13): a clean click on the row's card in the
      // Subtitles row seeks where a click on the row in the table does. It
      // looked the subtitle up among the heard lines, found nothing and
      // stayed put. sC sits on the film where cue2, which performs it, does,
      // so its card is drawn following the recordings too.
      const carded = [cell({ id: "sC", original: "Performed", medium: "text", startTime: 5.5, endTime: 7.5 })]
      const cardLinks = buildCueLinkIndex([{
        kind: "text-audio", fromFileId: "f1", fromCellId: "sC",
        toFileId: "f1-cues", toCellId: "cue2", origin: "auto", confidence: 1,
      }])
      const clickCard = (cellId: string, timingMode: "audioFirst" | "dubbing") => {
        const onSeekToTime = vi.fn()
        render(
          <TimelineEditor
            fileId="f1" coreMediaUrl={null} editable cells={carded}
            audioCues={raw3} targetCells={heard3} cueLinks={cardLinks} timingMode={timingMode}
            onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
          />,
        )
        fireEvent.click(screen.getByTestId(`tl-card-${cellId}`))
        return onSeekToTime
      }

      it("a click on its card seeks to the heard line that performs it", () => {
        // cue1's 6 s take, then cue2: cue2 starts at 6 s.
        expect(clickCard("sC", "audioFirst")).toHaveBeenCalledWith(6)
      })

      it("following the source, a click on its card seeks to the row's own time", () => {
        expect(clickCard("sC", "dubbing")).toHaveBeenCalledWith(5.5)
      })

      // AQU-2253 (review, Nov 13): a take on a heard line is found among the
      // heard lines, so double-clicking it jumps to its line. It was looked
      // for among the subtitle lines only, and did nothing.
      const doubleClickTake = (cellId: string, timingMode: "audioFirst" | "dubbing") => {
        const onSeekToTime = vi.fn()
        render(
          <TimelineEditor
            fileId="f1" coreMediaUrl={null} editable cells={carded}
            audioCues={raw3} targetCells={heard3} cueLinks={cardLinks} timingMode={timingMode}
            onRetimeSubtitle={() => {}} onSeekToTime={onSeekToTime}
          />,
        )
        fireEvent.doubleClick(screen.getByTestId(`tl-target-${cellId}`))
        return onSeekToTime
      }

      it("double-clicking a heard line's take seeks to that heard line", () => {
        // cue1's 6 s take, then cue2: cue2 starts at 6 s.
        expect(doubleClickTake("cue2", "audioFirst")).toHaveBeenCalledWith(6)
      })

      it("following the source, double-clicking a heard line's take seeks to its film time", () => {
        expect(doubleClickTake("cue2", "dubbing")).toHaveBeenCalledWith(5)
      })
    })
  })

  // ── AQU-646 stage 6C ───────────────────────────────────────────────────────
  //
  // Sam, 2026-08-27: "the first new track I added didn't let me add any audio
  // into it, or at least didn't display any of the takes that were recorded
  // into it." His track was aligned to SOURCE AUDIO, and that arm of
  // `cellsForSourceTrack` answered with the RAW `audioCues` prop rather than
  // the audio-merged `targetCells`. Stage 3c-1 above fixed the two subtitle
  // arms and never touched this one.
  //
  // THE FIXTURE IS DELIBERATELY DIFFERENT FROM THE ONE ABOVE, and that is the
  // whole point: those cases pass ONE array as both `audioCues` and
  // `targetCells`, which makes the raw and merged lists indistinguishable and
  // would let this bug pass unnoticed. Here they are genuinely two lists — the
  // raw cues carry no attachments at all, exactly as the real prop doesn't.
  const rawCues = [
    cell({ id: "cue1", fileId: "f1-cues", original: "One", medium: "media", startTime: 0, endTime: 4 }),
    cell({ id: "cue2", fileId: "f1-cues", original: "Two", medium: "media", startTime: 5, endTime: 9 }),
  ]
  const audioAlignedTrack = deriveTracksForFile(
    {
      trackOverrides: {
        "trk-audio": { kind: "audio", name: "Track", order: 9, sourceTrackId: "source-audio" },
      },
    },
    { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true },
  )

  it("draws a SOURCE-AUDIO-aligned track's take, which lives only on the merged cells", () => {
    const mergedCues = [
      cell({
        id: "cue1", fileId: "f1-cues", original: "One", medium: "media", startTime: 0, endTime: 4,
        selectedBySlot: { "trk-audio": "aud-audio" },
        attachments: {
          "aud-audio": { audioId: "aud-audio", slot: "trk-audio", url: "frontier-audio://aud-audio" },
        },
      } as unknown as Partial<CellData>),
      rawCues[1],
    ]
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={subtitleCells}
        audioCues={rawCues}
        targetCells={mergedCues}
        tracks={audioAlignedTrack}
        onRetimeSubtitle={() => {}}
      />,
    )
    const lane = screen.getByTestId("tl-target-lane-trk-audio")
    expect(within(lane).getByTestId("tl-target-cue1")).toBeInTheDocument()
  })

  // ── AQU-646 stage 6B ───────────────────────────────────────────────────────
  //
  // Sam, 2026-08-27: "trimming just doesn't work under any circumstances… in
  // the target audio track", on a file with NO FILM. The handles are withheld
  // when the master would ignore a dub's trims — but the virtual transport
  // (stage 3h) fires takes through the overlay pool, which honours them, and
  // this gate had never been told about it. Cue cells carry no source clip of
  // their own, so every clause was false and the row lost its handles.
  const takeOnCue = [
    cell({
      id: "cue1", fileId: "f1-cues", original: "One", medium: "media", startTime: 0, endTime: 4,
      // CELL-SEEDED, deliberately: the derived row refuses a recording-slot
      // clip that is not seeded with the cell id, because that is how the
      // shared imported SOURCE clip is told apart from a dub.
      selectedAudioId: "take-cue1-1",
      attachments: {
        "take-cue1-1": {
          audioId: "take-cue1-1", slot: "recording", url: "frontier-audio://take-cue1-1",
          durationMs: 4000,
        },
      },
    } as unknown as Partial<CellData>),
  ]

  function renderFilmless(virtualIsTransport: boolean) {
    return render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        virtualIsTransport={virtualIsTransport}
        cells={subtitleCells}
        audioCues={takeOnCue}
        targetCells={takeOnCue}
        tracks={deriveTracksForFile({}, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true })}
        onRetimeSubtitle={() => {}}
        onTrimTarget={() => {}}
      />,
    )
  }

  it("gives a film-less file its trim handles once the virtual clock drives it", () => {
    renderFilmless(true)
    expect(screen.getByTestId("tl-target-cue1-handle-l")).toBeInTheDocument()
    expect(screen.getByTestId("tl-target-cue1-handle-r")).toBeInTheDocument()
  })

  // ── AQU-646 stage 6J ───────────────────────────────────────────────────────
  //
  // Sam, 2026-08-27: "target text should not be an option there because it's
  // not a source. And as far as source text and source audio go, in BTT
  // products where source audio is linked to source text the new tracks align
  // with the source audio regardless of which you select."
  it("offers one honest alignment on a cue-linked file, named for the cues", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={subtitleCells}
        audioCues={rawCues}
        targetCells={rawCues}
        tracks={deriveTracksForFile({}, {
          isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true,
        })}
        onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={{
          onAdd: vi.fn(), onLeaveFolder: vi.fn(),
          onMoveToScope: vi.fn(), onCreateFolderFrom: vi.fn(), onDelete: vi.fn(),
        }}
      />,
    )
    // The toolbar control is a MENU — "Audio track" or "Folder" — so opening
    // the dialog takes both clicks.
    fireEvent.click(screen.getByTestId("tl-add-track"))
    fireEvent.click(screen.getByText("Audio track"))
    // One option, stated rather than asked, under the row's own name (Sam,
    // Oct 30: the cues row is "Source cues")…
    expect(screen.getByTestId("tl-add-track-align-fixed")).toHaveTextContent("Source cues")
    expect(screen.queryByTestId("tl-add-track-align")).toBeNull()
    // …and the boring automatic name.
    expect(screen.getByTestId("tl-add-track-name")).toHaveValue("Track")
  })

  it("never offers Target text, which is not a source", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={subtitleCells}
        tracks={deriveTracksForFile({}, {
          isSubtitleImport: true, hasMediaCells: false, hasAudioCues: false,
        })}
        onRetimeSubtitle={() => {}}
        onReorderTrack={vi.fn()} onRenameTrack={vi.fn()} trackEditing={{
          onAdd: vi.fn(), onLeaveFolder: vi.fn(),
          onMoveToScope: vi.fn(), onCreateFolderFrom: vi.fn(), onDelete: vi.fn(),
        }}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-add-track"))
    fireEvent.click(screen.getByText("Audio track"))
    const shown = screen.queryByTestId("tl-add-track-align")
      ?? screen.getByTestId("tl-add-track-align-fixed")
    expect(shown.textContent).not.toContain("Target")
  })

  it("still withholds them when nothing that honours trims is driving", () => {
    // The honest remaining case: the queue sounding a take-only section through
    // an imported source recording, a master that ignores dub trims.
    renderFilmless(false)
    expect(screen.queryByTestId("tl-target-cue1-handle-l")).toBeNull()
  })
})

describe("TimelineEditor — a menu with nothing in it does not open", () => {
  beforeEach(() => { topOwner.value = 1 })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]
  const gutterRows = () =>
    Array.from(
      (screen.getByTestId("tl-scroll").previousElementSibling as HTMLElement)
        .querySelectorAll("[data-tl-track-row]"),
    )

  // Sam, 2026-08-24: "right clicking only opens up an empty drop down thing…
  // technically we shouldn't even have a drop down thingy show up in the first
  // place." With several derived tracks selected there is genuinely nothing to
  // offer — Rename is single-track only and none of them can be coloured,
  // foldered from, or deleted with the setting off.
  // AQU-1684: since anyone may hide tracks, such a selection is no longer
  // empty — it offers to hide them all, and nothing it cannot do.
  it("offers only Hide on a multi-selection of derived tracks with editing off", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}} onRenameTrack={() => {}}
      />,
    )
    const rows = gutterRows()
    fireEvent.click(rows[0])
    fireEvent.click(rows[1], { metaKey: true })
    fireEvent.contextMenu(rows[1])
    expect(screen.getByText("Hide 2 tracks")).toBeTruthy()
    expect(screen.queryByText("Rename")).toBeNull()
  })

  it("still opens on ONE of them, where Rename applies", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}} onRenameTrack={() => {}}
      />,
    )
    fireEvent.contextMenu(gutterRows()[0])
    expect(screen.getByText("Rename")).toBeInTheDocument()
  })
})

describe("TimelineEditor — the gutter's trailing controls sit in one column", () => {
  beforeEach(() => { topOwner.value = 1 })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]

  // Sam, 2026-08-24: "the mute button icons seem to be left justified with some
  // sort of a gap from the text… differently named tracks are leading to
  // differently aligned mute/unmute buttons."
  //
  // `trailing` is a FRAGMENT — the speaker and the `⋯` — and a fragment spreads
  // into the parent's flex as separate children. With `justify-between` the free
  // space then landed BETWEEN them, so the speaker sat wherever the track's name
  // happened to end. Wrapping the pair makes it one child pinned to the right
  // wall, which is what puts every row's speaker in the same column.
  it("wraps the speaker and the menu button as a single flex child", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}} onRenameTrack={() => {}}
      />,
    )
    const speaker = screen.getByTestId("tl-mute-source")
    const row = speaker.closest("[data-tl-track-row]")!
    // Exactly two: the name block, and the controls. Three is the bug.
    expect(row.children).toHaveLength(2)
    const controls = row.children[1]
    expect(controls).toContainElement(speaker as HTMLElement)
    expect(controls).toContainElement(screen.getByTestId("tl-track-menu-source-audio"))
    // Pinned right, and not allowed to be squeezed by a long name.
    expect(controls.className).toContain("shrink-0")
  })
})

// Dropping a track on a folder's member is the file list's cross-group drop:
// it joins that folder. With track editing off, the same gesture writes nothing.
describe("TimelineEditor — dropping a track on a folder member moves it into the folder", () => {
  beforeEach(() => {
    topOwner.value = 1
    // Collapse is personal and sticky. A folder closed by an earlier test
    // would hide the member this drop aims at.
    localStorage.removeItem("aquilla:tlFoldersClosed:f1")
    localStorage.removeItem("aquilla:tlTracksHidden:f1")
  })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]
  const folded = () =>
    deriveTracksForFile({
      trackOverrides: {
        grp: { kind: "folder", name: "Dubs", order: 4 },
        "target-audio": { groupId: "grp", order: 0 },
      },
    })

  it("moves into the folder when track editing is on, and only reorders when it is off", () => {
    const onReorderTrack = vi.fn()
    const onMoveToScope = vi.fn()
    const { rerender } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={folded()}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />,
    )
    dragTrackOnto("Source text", "Target audio")
    expect(onMoveToScope).toHaveBeenCalledWith("source-subtitles", "grp", -1)
    expect(onReorderTrack).not.toHaveBeenCalled()

    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={folded()}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
      />,
    )
    dragTrackOnto("Source text", "Target audio")
    expect(onMoveToScope).toHaveBeenCalledTimes(1)
    expect(onReorderTrack).not.toHaveBeenCalled()
  })

  // An open heading takes the track in. A closed folder does not: a drop on
  // it, or above it, is a reorder beside the heading.
  it("moves into a folder from its heading, and out onto the heading or a root row", () => {
    const onReorderTrack = vi.fn()
    const onMoveToScope = vi.fn()
    const view = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={folded()}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />,
    )
    dragTrackOnto("Source text", "Dubs")
    expect(onMoveToScope).toHaveBeenCalledWith("source-subtitles", "grp", -1)
    expect(onReorderTrack).not.toHaveBeenCalled()

    dragTrackOnto("Target audio", "Dubs")
    expect(onMoveToScope).toHaveBeenCalledWith("target-audio", null, 3)

    // Out onto a root row: where that row's gap was, not beside the folder.
    dragTrackOnto("Target audio", "Source text")
    expect(onMoveToScope).toHaveBeenLastCalledWith("target-audio", null, -1)
    view.unmount()

    // A drag swallows the next click, so the closed folder is a fresh render
    // that reads the collapse from storage instead of from a toggle press.
    localStorage.setItem("aquilla:tlFoldersClosed:f1", JSON.stringify(["grp"]))
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={folded()}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />,
    )
    const scopeCalls = onMoveToScope.mock.calls.length
    dragTrackOnto("Source text", "Dubs")
    expect(onMoveToScope).toHaveBeenCalledTimes(scopeCalls)
    expect(onReorderTrack).toHaveBeenCalledWith("source-subtitles", 5)
  })

  it("steps a member out after it rests under the folder, and above the folder at once", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const names = () => [...document.querySelectorAll<HTMLElement>("[data-tl-track-row]")].map((el) => {
      const text = el.textContent ?? ""
      if (text.includes("Target audio")) return "Target audio"
      if (text.includes("Source audio")) return "Source audio"
      if (text.includes("Source text")) return "Source text"
      if (text.includes("Dubs")) return "Dubs"
      return text
    })
    const indented = () => trackRowNamed("Target audio").querySelector(":scope > div")?.className.includes("pl-6") === true
    try {
      const onMoveToScope = vi.fn()
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={folded()}
          onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
          trackEditing={{
            onAdd: () => "x", onLeaveFolder: () => {},
            onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
          }}
        />,
      )
      const pull = (pointerY: number) => {
        layoutTrackSlots()
        const row = trackRowNamed("Target audio")
        const host = trackSlot("Target audio").getBoundingClientRect()
        const start = { x: host.left + host.width / 2, y: host.top + 12 }
        fireEvent.pointerDown(row, trackPointer(start.x, start.y))
        const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
        fireEvent.pointerMove(document, nudged)
        fireEvent.pointerMove(document, nudged)
        fireEvent.pointerMove(document, trackPointer(start.x, pointerY))
      }

      const bottom = trackSlot("Dubs").getBoundingClientRect().bottom
      pull(bottom + 400)
      act(() => { vi.advanceTimersByTime(1100) })
      expect(indented()).toBe(true)
      expect(onMoveToScope).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(100) })
      expect(indented()).toBe(false)
      expect(names()).toEqual(["Source text", "Source audio", "Dubs", "Target audio"])
      fireEvent.pointerUp(document, trackPointer(20, bottom + 400, 0))
      saveHeldDrops()
      expect(onMoveToScope).toHaveBeenCalledWith("target-audio", null, 5)
    } finally {
      vi.useRealTimers()
    }
  })

  it("moves a member above its folder as soon as the pointer is above it", () => {
    const onMoveToScope = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={folded()}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />,
    )
    layoutTrackSlots()
    const top = trackSlot("Dubs").getBoundingClientRect().top
    const row = trackRowNamed("Target audio")
    const host = trackSlot("Target audio").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, trackPointer(start.x, top - 30))
    const names = [...document.querySelectorAll<HTMLElement>("[data-tl-track-row]")].map((el) => {
      const text = el.textContent ?? ""
      if (text.includes("Target audio")) return "Target audio"
      if (text.includes("Dubs")) return "Dubs"
      return ""
    }).filter(Boolean)
    expect(trackRowNamed("Target audio").querySelector(":scope > div")?.className.includes("pl-6")).toBe(false)
    expect(names.slice(-2)).toEqual(["Dubs", "Target audio"])
    expect(onMoveToScope).not.toHaveBeenCalled()
    // The pointer is on the upper half of the row above the folder, so the
    // gap opens above that row too — and that is where the release lands,
    // not merely beside the folder it came out of.
    expect(translatedY(trackSlot("Source audio").style.transform)).toBe(40)
    expect(translatedY(trackSlot("Source text").style.transform)).toBe(0)
    fireEvent.pointerUp(document, trackPointer(start.x, top - 30, 0))
    saveHeldDrops()
    expect(onMoveToScope).toHaveBeenCalledWith("target-audio", null, 1)
  })

  it("slides the folder down while a member is held above it, and opens a gap inside the folder for a track held over its members", () => {
    const onMoveToScope = vi.fn()
    const editor = () => (
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={folded()}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />
    )
    const view = render(editor())
    const hold = (from: string, point: { x: number; y: number }) => {
      layoutTrackSlots()
      const row = trackRowNamed(from)
      const host = trackSlot(from).getBoundingClientRect()
      const start = { x: host.left + host.width / 2, y: host.top + 12 }
      fireEvent.pointerDown(row, trackPointer(start.x, start.y))
      const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, trackPointer(point.x, point.y))
    }

    // Held above the folder, the folder block itself makes room: it slides
    // down by the dragged member's height instead of the member sliding
    // underneath its band.
    const folderTop = trackSlot("Dubs").getBoundingClientRect().top
    hold("Target audio", { x: 120, y: folderTop - 30 })
    expect(translatedY(trackSlot("Dubs").style.transform)).toBe(40)
    expect(translatedY(trackSlot("Source text").style.transform)).toBe(40)
    fireEvent.pointerUp(document, trackPointer(120, folderTop - 30, 0))
    saveHeldDrops()
    // The gap is at the top of the column, so that is where it lands.
    expect(onMoveToScope).toHaveBeenCalledWith("target-audio", null, -1)
    view.unmount()

    // A fresh render for the second hold: the first drop's release hold is
    // still parked on the member row, as it would be until the new scope
    // paints, and its transform is not the gap's to read.
    render(editor())
    // Held over the folder's member, the member makes room: the heading
    // slides up into the dragged track's vacated slot while the member
    // stays, opening the gap between them.
    layoutTrackSlots()
    const member = trackSlot("Target audio").getBoundingClientRect()
    // Only the gutter rows move for it: the editor does not render, so no
    // lane beside them is redrawn.
    const laneEpoch = () => screen.getByTestId("tl-editor").getAttribute("data-tl-lane-epoch")
    const epochBefore = laneEpoch()
    const drawsBefore = laneDraws.count
    hold("Source text", { x: member.left + member.width / 2, y: member.top + 8 })
    expect(translatedY(trackSlot("Dubs").style.transform)).toBe(-40)
    expect(translatedY(trackSlot("Target audio").style.transform)).toBe(40)
    expect(laneEpoch()).toBe(epochBefore)
    expect(laneDraws.count).toBe(drawsBefore)
    // Sliding into the member's lower half re-aims the same drag past it —
    // the member settles back and the gap moves below it, with no new row
    // ever hovered — and the release lands where the gap was.
    fireEvent.pointerMove(document, trackPointer(member.left + member.width / 2, member.top + 32))
    expect(translatedY(trackSlot("Dubs").style.transform)).toBe(-40)
    expect(translatedY(trackSlot("Target audio").style.transform)).toBe(0)
    fireEvent.pointerUp(document, trackPointer(member.left + member.width / 2, member.top + 32, 0))
    saveHeldDrops()
    expect(onMoveToScope).toHaveBeenCalledWith("source-subtitles", "grp", 1)
  })

  it("keeps a member on the pointer while its folder makes room, and lands it without the folder sliding again", () => {
    // Stateful: the scope move paints in the same commit as the drop, as the
    // workspace's optimistic overlay does.
    function Harness() {
      const [moved, setMoved] = useState<Record<string, { groupId: string | null; order: number }>>({})
      return (
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={deriveTracksForFile({
            trackOverrides: {
              grp: { kind: "folder", name: "Dubs", order: 4 },
              "target-audio": { groupId: "grp", order: 0 },
              ...moved,
            },
          })}
          onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
          trackEditing={{
            onAdd: () => "x", onLeaveFolder: () => {},
            onMoveToScope: (trackId, groupId, order) => setMoved((prev) => ({ ...prev, [trackId]: { groupId, order } })),
            onCreateFolderFrom: () => "y", onDelete: () => {},
          }}
        />
      )
    }
    render(<Harness />)
    layoutTrackSlots()
    const folder = trackSlot("Dubs")
    const above = folder.getBoundingClientRect().top - 30
    const host = trackSlot("Target audio").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(trackRowNamed("Target audio"), trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, trackPointer(start.x, above))
    expect(translatedY(folder.style.transform)).toBe(40)
    // The folder eases down, so the member's counter to it eases on the same
    // curve — on `translate`, apart from the pointer's untransitioned share.
    // Instant, it threw the row a slide's height off the pointer.
    const member = trackSlot("Target audio")
    expect(member.style.translate).toBe("0px -40px")
    expect(member.style.transition).toBe("translate 180ms cubic-bezier(0.2, 0, 0, 1)")
    expect(translatedY(member.style.transform)).toBe(above - start.y)

    fireEvent.pointerUp(document, trackPointer(start.x, above, 0))
    // The new scope puts the folder where its gap was already drawing it, so
    // the gap goes at once. Easing it closed over the moved layout threw the
    // folder back a row and slid it down again.
    expect(trackSlot("Dubs")).toBe(folder)
    expect(folder.style.transform).toBe("")
  })

  it("glides a member back when the gap closes, and drops below the folder from the empty space under it", () => {
    const onReorderTrack = vi.fn()
    const onMoveToScope = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={folded()}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />,
    )
    layoutTrackSlots()
    const member = trackSlot("Target audio").getBoundingClientRect()
    const row = trackRowNamed("Source text")
    const host = trackSlot("Source text").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    // Over the member: it slides away to open the gap…
    fireEvent.pointerMove(document, trackPointer(member.left + member.width / 2, member.top + 8))
    expect(translatedY(trackSlot("Target audio").style.transform)).toBe(40)
    // …and past it, into the empty space under the folder, the gap closes
    // around a top-level landing instead: the member glides home on the
    // slide curve rather than snapping, and the drop stays out.
    const below = member.bottom + 30
    fireEvent.pointerMove(document, trackPointer(member.left + member.width / 2, below))
    expect(translatedY(trackSlot("Target audio").style.transform)).toBe(0)
    expect(trackSlot("Target audio").style.transition).toContain("transform 180ms")
    releaseTrackDrag(member.left + member.width / 2, below)
    expect(onMoveToScope).not.toHaveBeenCalled()
    expect(onReorderTrack).toHaveBeenCalledWith("source-subtitles", 5)
  })

  it("keeps the top folder's room open while the pointer rides above the whole column", () => {
    const onMoveToScope = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={deriveTracksForFile({
          trackOverrides: {
            grp: { kind: "folder", name: "Dubs", order: -1 },
            "target-audio": { groupId: "grp", order: 0 },
          },
        })}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />,
    )
    layoutTrackSlots()
    const folderTop = trackSlot("Dubs").getBoundingClientRect().top
    const row = trackRowNamed("Target audio")
    const host = trackSlot("Target audio").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    // Just above the folder: it slides down to make the member's room.
    fireEvent.pointerMove(document, trackPointer(start.x, folderTop - 10))
    expect(translatedY(trackSlot("Dubs").style.transform)).toBe(40)
    // Far above the whole column, past every row's rect, the room stays —
    // and the release there still lands the member above the folder.
    fireEvent.pointerMove(document, trackPointer(start.x, folderTop - 200))
    expect(translatedY(trackSlot("Dubs").style.transform)).toBe(40)
    // The member stops at the column's top, as a top-level track does. Out of
    // its own list it follows the pointer, and that travel ran off the top.
    expect(host.top + translatedY(trackSlot("Target audio").style.transform)).toBe(folderTop)
    fireEvent.pointerUp(document, trackPointer(start.x, folderTop - 200, 0))
    saveHeldDrops()
    expect(onMoveToScope).toHaveBeenCalledWith("target-audio", null, -2)
  })

  it("draws a track in the air over every folder heading it crosses", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={deriveTracksForFile({ trackOverrides: {
          grp: { kind: "folder", name: "Dubs", order: 1 },
          "target-audio": { groupId: "grp", order: 0 },
        } })}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
        trackEditing={{ onAdd: () => "x", onLeaveFolder: () => {}, onMoveToScope: () => {}, onCreateFolderFrom: () => "y", onDelete: () => {} }}
      />,
    )
    layoutTrackSlots()
    const z = (el: HTMLElement) => Number(/(?:^|\s)z-(\d+)(?:\s|$)/.exec(el.className)?.[1] ?? 0)
    // The heading's band is lifted to cover the gutter rule. A row in the air
    // under it vanished beneath any folder that was not sliding at the time.
    const heading = z(trackRowNamed("Dubs"))
    const lift = (name: string) => {
      const host = trackSlot(name).getBoundingClientRect()
      const x = host.left + host.width / 2
      fireEvent.pointerDown(trackRowNamed(name), trackPointer(x, host.top + 12))
      const nudged = trackPointer(x, host.top + 12 + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
    }
    lift("Source text")
    expect(z(trackSlot("Source text"))).toBeGreaterThan(heading)
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" })
    // A member ranks only inside its folder's block once the block slides, so
    // the block itself has to clear the headings that come after it.
    lift("Target audio")
    expect(z(trackSlot("Dubs"))).toBeGreaterThan(heading)
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" })
  })

  it("keeps the folder below a second member dragged above the column, and eases the first one home under it", () => {
    const rects = measureTracksPainted()
    try {
      const onMoveToScope = vi.fn()
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={deriveTracksForFile({ trackOverrides: {
            grp: { kind: "folder", name: "Dubs", order: -1 },
            "target-audio": { groupId: "grp", order: 0 },
            "trk-es": { kind: "audio", name: "Spanish", groupId: "grp", order: 1, sourceTrackId: "source-subtitles" },
          } })}
          onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
          trackEditing={{ onAdd: () => "x", onLeaveFolder: () => {}, onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {} }}
        />,
      )
      const folderTop = trackSlot("Dubs").getBoundingClientRect().top
      const first = trackSlot("Target audio").getBoundingClientRect()
      const host = trackSlot("Spanish").getBoundingClientRect()
      const x = host.left + host.width / 2
      const move = (y: number) => { fireEvent.pointerMove(document, trackPointer(x, y)); rects.settle() }
      fireEvent.pointerDown(trackRowNamed("Spanish"), trackPointer(x, host.top + 12))
      move(host.top + 30)
      move(host.top + 30)
      for (let y = host.top + 30; y >= first.top + 8; y -= 10) move(y)
      expect(translatedY(trackSlot("Target audio").style.transform)).toBe(40)
      for (let y = first.top; y >= folderTop - 200; y -= 10) move(y)
      // Capped at the column's top, the row's centre sits over the folder's
      // first member, and the nearest centre took the drop back into the
      // folder: the folder closed its room over the dragged row.
      expect(translatedY(trackSlot("Dubs").style.transform)).toBe(40)
      // Out of the folder's list, the member's slide goes as the folder's
      // starts. Snapped, it jumped a row up and rode back down with the folder.
      const member = trackSlot("Target audio")
      expect(translatedY(member.style.transform)).toBe(0)
      expect(member.style.transition).toContain("transform 180ms")
      fireEvent.pointerUp(document, trackPointer(x, folderTop - 200, 0))
      saveHeldDrops()
      expect(onMoveToScope).toHaveBeenCalledWith("trk-es", null, -2)
    } finally {
      rects.restore()
    }
  })

  it("glides a member into its new home when the scope paints, instead of teleporting it there", () => {
    const onMoveToScope = vi.fn()
    const editor = (tracks: ReturnType<typeof deriveTracksForFile>) => (
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={tracks}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />
    )
    const view = render(editor(folded()))
    layoutTrackSlots()
    const laneDrawsBeforeDrop = laneDraws.count
    const top = trackSlot("Dubs").getBoundingClientRect().top
    const row = trackRowNamed("Target audio")
    const host = trackSlot("Target audio").getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, trackPointer(start.x, top - 30))
    fireEvent.pointerUp(document, trackPointer(start.x, top - 30, 0))

    // The new scope paints with the release, held unsaved: the member is a
    // root row now, which is a new node in a new list. It must start where
    // the pointer left it — offset from its new home, on the slide curve —
    // not appear there instantly. The lanes it already drew move with it.
    expect(onMoveToScope).not.toHaveBeenCalled()
    const landed = trackSlot("Target audio")
    expect(landed.parentElement?.closest("[data-reorderable]")).toBeNull()
    expect(translatedY(landed.style.transform)).not.toBe(0)
    expect(landed.style.transition).toContain("transform")
    expect(laneDraws.count).toBe(laneDrawsBeforeDrop)

    // The save, and the parent's read of it, do not move it again.
    saveHeldDrops()
    expect(onMoveToScope).toHaveBeenCalledWith("target-audio", null, 1)
    view.rerender(editor(deriveTracksForFile({
      trackOverrides: {
        grp: { kind: "folder", name: "Dubs", order: 4 },
        "target-audio": { order: 1 },
      },
    })))
    expect(trackSlot("Target audio").parentElement?.closest("[data-reorderable]")).toBeNull()
  })

  it("indents a track that rests on an empty folder, and opens it when let go", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    localStorage.setItem("aquilla:tlFoldersClosed:f1", JSON.stringify(["grp"]))
    const indented = () => trackRowNamed("Source text").querySelector(":scope > div")?.className.includes("pl-6") === true
    try {
      const onMoveToScope = vi.fn()
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={deriveTracksForFile({ trackOverrides: { grp: { kind: "folder", name: "Dubs", order: 4 } } })}
          onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
          trackEditing={{
            onAdd: () => "x", onLeaveFolder: () => {},
            onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
          }}
        />,
      )
      layoutTrackSlots()
      const folder = trackSlot("Dubs").getBoundingClientRect()
      const row = trackRowNamed("Source text")
      const host = trackSlot("Source text").getBoundingClientRect()
      const start = { x: host.left + host.width / 2, y: host.top + 12 }
      fireEvent.pointerDown(row, trackPointer(start.x, start.y))
      const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, trackPointer(start.x, folder.top + folder.height / 2))
      act(() => { vi.advanceTimersByTime(900) })
      expect(indented()).toBe(false)
      expect(onMoveToScope).not.toHaveBeenCalled()
      expect(screen.getByTestId("tl-folder-toggle-grp")).toHaveAttribute("aria-expanded", "false")
      act(() => { vi.advanceTimersByTime(100) })
      expect(indented()).toBe(true)
      expect(onMoveToScope).not.toHaveBeenCalled()
      fireEvent.pointerUp(document, trackPointer(start.x, folder.top + folder.height / 2, 0))
      saveHeldDrops()
      expect(onMoveToScope).toHaveBeenCalledWith("source-subtitles", "grp", 0)
      expect(screen.getByTestId("tl-folder-toggle-grp")).toHaveAttribute("aria-expanded", "true")
    } finally {
      vi.useRealTimers()
    }
  })

  /** Rects worked out from the tree as it stands whenever one is read, for
   *  drags that mount rows or move them between lists mid-drag. */
  const measureTracksLive = () => measureTracks(() => 0)

  /** Live rects with the translates a browser paints: the row's own, and a
   *  member's folder block's. A transform changed under a transform
   *  transition still reads where it was until `settle()` lets time pass. */
  const measureTracksPainted = () => {
    const seen = new WeakMap<HTMLElement, { inline: string; painted: number }>()
    const shift = (node: HTMLElement) => {
      const inline = node.style.transform
      const last = seen.get(node)
      if (last?.inline === inline) return last.painted
      const easing = /\btransform \d*[1-9]\d*ms/.test(node.style.transition)
      const painted = last && easing ? last.painted : translatedY(inline)
      seen.set(node, { inline, painted })
      return painted
    }
    const spy = measureTracks(shift)
    return {
      restore: () => spy.mockRestore(),
      settle: () => {
        for (const node of document.querySelectorAll<HTMLElement>("[data-reorderable]")) {
          seen.set(node, { inline: node.style.transform, painted: translatedY(node.style.transform) })
        }
      },
    }
  }

  const measureTracks = (shift: (node: HTMLElement) => number) => {
    const measure = HTMLElement.prototype.getBoundingClientRect
    return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (!this.matches("[data-reorderable]")) return measure.call(this)
      let top = 0
      for (const slot of document.querySelectorAll<HTMLElement>("[data-reorderable]")) {
        if (slot.parentElement?.closest("[data-reorderable]")) continue
        const members = [...slot.querySelectorAll<HTMLElement>("[data-reorderable]")]
        const memberIndex = members.indexOf(this)
        if (memberIndex >= 0) return trackBox(top + 40 + memberIndex * 40 + shift(slot) + shift(this), 40)
        const height = 40 + members.length * 40
        if (slot === this) return trackBox(top + shift(this), height)
        top += height
      }
      return trackBox(0, 0)
    })
  }

  it("lands a track dropped into a folder that slid to make room from where it was let go", async () => {
    const rects = measureTracksPainted()
    try {
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={folded()}
          onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
          trackEditing={{
            onAdd: () => "x", onLeaveFolder: () => {},
            onMoveToScope: () => {}, onCreateFolderFrom: () => "y", onDelete: () => {},
          }}
        />,
      )
      const member = trackSlot("Target audio").getBoundingClientRect()
      const host = trackSlot("Source text").getBoundingClientRect()
      const start = { x: host.left + host.width / 2, y: host.top + 12 }
      fireEvent.pointerDown(trackRowNamed("Source text"), trackPointer(start.x, start.y))
      const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
      // Past the folder's last member: the folder slides up into the dragged
      // track's vacated row to open the gap under its member.
      const at = { x: member.left + member.width / 2, y: member.top + 32 }
      fireEvent.pointerMove(document, trackPointer(at.x, at.y))
      expect(translatedY(trackSlot("Dubs").style.transform)).toBe(-40)
      rects.settle()
      const heldTop = trackSlot("Source text").getBoundingClientRect().top
      fireEvent.pointerUp(document, trackPointer(at.x, at.y, 0))

      // The new row starts where the held one was. The folder's slide eases
      // closed as the row mounts, so a measure that kept it saw the folder
      // still a row up, and started the row a whole row below the pointer.
      const landed = trackSlot("Source text")
      expect(landed.parentElement?.closest("[data-reorderable]")).toBe(trackSlot("Dubs"))
      expect(trackSlot("Dubs").style.transform).toBe("")
      expect(landed.getBoundingClientRect().top).toBe(heldTop)
      expect(translatedY(landed.style.transform)).not.toBe(0)

      // Closing and opening the folder mounts the member again. That is not
      // a drop, so it must not fly in from where the old drop let go.
      saveHeldDrops()
      // The sensor swallows clicks for 50 ms after a drop.
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)) })
      fireEvent.click(screen.getByTestId("tl-folder-toggle-grp"))
      expect(screen.getByTestId("tl-folder-toggle-grp")).toHaveAttribute("aria-expanded", "false")
      fireEvent.click(screen.getByTestId("tl-folder-toggle-grp"))
      expect(trackSlot("Source text")).not.toBe(landed)
      expect(trackSlot("Source text").style.transform).toBe("")
    } finally {
      rects.restore()
    }
  })

  // Dragged out of its folder and back in without letting go, the member
  // below it came back into the list mid-slide and measured its rest by
  // stripping its transform. In a browser that restarts the slide from 0: the
  // row dropped a whole row and climbed back.
  it("keeps a member's slide when the dragged track comes back into the folder", () => {
    const rects = measureTracksPainted()
    try {
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={deriveTracksForFile({ trackOverrides: {
            grp: { kind: "folder", name: "Dubs", order: 1 },
            "target-audio": { groupId: "grp", order: 0 },
            "trk-es": { kind: "audio", name: "Spanish", groupId: "grp", order: 1, sourceTrackId: "source-subtitles" },
          } })}
          onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
          trackEditing={{ onAdd: () => "x", onLeaveFolder: () => {}, onMoveToScope: () => {}, onCreateFolderFrom: () => "y", onDelete: () => {} }}
        />,
      )
      const folder = trackSlot("Dubs").getBoundingClientRect()
      const host = trackSlot("Target audio").getBoundingClientRect()
      const x = host.left + host.width / 2
      const move = (y: number) => { fireEvent.pointerMove(document, trackPointer(x, y)); rects.settle() }
      fireEvent.pointerDown(trackRowNamed("Target audio"), trackPointer(x, host.top + 12))
      move(host.top + 30)
      move(host.top + 30)
      for (let y = host.top + 30; y <= folder.bottom + 30; y += 10) move(y)
      expect(translatedY(trackSlot("Spanish").style.transform)).toBe(-40)

      const spanish = trackSlot("Spanish")
      const writes = new MutationObserver(() => {})
      writes.observe(spanish, { attributes: true, attributeFilter: ["style"], attributeOldValue: true })
      for (let y = folder.bottom + 30; y >= host.top + 30; y -= 10) move(y)
      const stripped = writes.takeRecords().map((r) => r.oldValue ?? "").filter((style) => /transition: none/.test(style))
      writes.disconnect()
      expect(stripped).toEqual([])
      fireEvent.keyDown(document, { key: "Escape", code: "Escape" })
    } finally {
      rects.restore()
    }
  })

  it("opens a closed folder a track rests on, and lets it go in among the members", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    localStorage.setItem("aquilla:tlFoldersClosed:f1", JSON.stringify(["grp"]))
    const rects = measureTracksLive()
    try {
      const onMoveToScope = vi.fn()
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={folded()}
          onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
          trackEditing={{
            onAdd: () => "x", onLeaveFolder: () => {},
            onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
          }}
        />,
      )
      const toggle = () => screen.getByTestId("tl-folder-toggle-grp")
      const folder = trackSlot("Dubs").getBoundingClientRect()
      const host = trackSlot("Source text").getBoundingClientRect()
      const start = { x: host.left + host.width / 2, y: host.top + 12 }
      fireEvent.pointerDown(trackRowNamed("Source text"), trackPointer(start.x, start.y))
      const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, trackPointer(start.x, folder.top + folder.height / 2))
      act(() => { vi.advanceTimersByTime(FOLDER_ENTER_DWELL_MS - 1) })
      expect(toggle()).toHaveAttribute("aria-expanded", "false")
      act(() => { vi.advanceTimersByTime(1) })
      expect(toggle()).toHaveAttribute("aria-expanded", "true")

      const member = trackSlot("Target audio").getBoundingClientRect()
      const below = trackPointer(member.left + member.width / 2, member.top + 32)
      fireEvent.pointerMove(document, below)
      fireEvent.pointerMove(document, below)
      fireEvent.pointerUp(document, trackPointer(below.clientX, below.clientY, 0))
      saveHeldDrops()
      expect(onMoveToScope).toHaveBeenCalledWith("source-subtitles", "grp", 1)
    } finally {
      rects.mockRestore()
      vi.useRealTimers()
    }
  })

  it("moves a member straight into the open folder below its own", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const rects = measureTracksLive()
    try {
      const onMoveToScope = vi.fn()
      const onReorderTrack = vi.fn()
      render(
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={rowCells}
          tracks={deriveTracksForFile({
            trackOverrides: {
              grp: { kind: "folder", name: "Dubs", order: 4 },
              "target-audio": { groupId: "grp", order: 0 },
              grp2: { kind: "folder", name: "Takes", order: 5 },
              "trk-extra": { kind: "audio", name: "Extra", groupId: "grp2", order: 0, sourceTrackId: "source-subtitles" },
            },
          })}
          onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
          trackEditing={{
            onAdd: () => "x", onLeaveFolder: () => {},
            onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
          }}
        />,
      )
      const host = trackSlot("Target audio").getBoundingClientRect()
      const start = { x: host.left + host.width / 2, y: host.top + 12 }
      fireEvent.pointerDown(trackRowNamed("Target audio"), trackPointer(start.x, start.y))
      const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
      fireEvent.pointerMove(document, nudged)
      fireEvent.pointerMove(document, nudged)
      const member = trackSlot("Extra").getBoundingClientRect()
      const below = trackPointer(member.left + member.width / 2, member.top + 32)
      fireEvent.pointerMove(document, below)
      fireEvent.pointerMove(document, below)
      act(() => { vi.advanceTimersByTime(FOLDER_EXIT_DWELL_MS + 100) })
      fireEvent.pointerUp(document, trackPointer(below.clientX, below.clientY, 0))
      // In the other folder at once, and saved, like a reorder, once the
      // tracks are left alone: the save re-renders the whole workspace.
      const takes = trackSlot("Takes")
      expect(takes.contains(trackSlot("Target audio"))).toBe(true)
      act(() => { vi.advanceTimersByTime(TRACK_ORDER_SAVE_QUIET_MS - 1) })
      expect(onMoveToScope).not.toHaveBeenCalled()

      // Rearranged inside its new folder before that save: still one move,
      // carrying the newer order. A reorder alone would leave it out of the
      // folder on the server.
      const moved = trackSlot("Target audio").getBoundingClientRect()
      const from = { x: moved.left + moved.width / 2, y: moved.top + 12 }
      fireEvent.pointerDown(trackRowNamed("Target audio"), trackPointer(from.x, from.y))
      const lifted = trackPointer(from.x, from.y - TRACK_DRAG_ACTIVATION_DISTANCE - 8)
      fireEvent.pointerMove(document, lifted)
      fireEvent.pointerMove(document, lifted)
      const extra = trackSlot("Extra").getBoundingClientRect()
      const above = trackPointer(extra.left + extra.width / 2, extra.top + 8)
      fireEvent.pointerMove(document, above)
      fireEvent.pointerUp(document, trackPointer(above.clientX, above.clientY, 0))
      act(() => { vi.advanceTimersByTime(TRACK_RELEASE_SETTLE_MS + TRACK_ORDER_SAVE_QUIET_MS) })
      expect(onReorderTrack).not.toHaveBeenCalled()
      expect(onMoveToScope).toHaveBeenCalledTimes(1)
      expect(onMoveToScope).toHaveBeenCalledWith("target-audio", "grp2", -1)
    } finally {
      rects.mockRestore()
      vi.useRealTimers()
    }
  })

  it("reorders above a closed folder instead of putting the track inside", () => {
    localStorage.setItem("aquilla:tlFoldersClosed:f1", JSON.stringify(["grp"]))
    const onReorderTrack = vi.fn()
    const onMoveToScope = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={deriveTracksForFile({
          trackOverrides: {
            grp: { kind: "folder", name: "Dubs", order: 4 },
            "target-audio": { groupId: "grp", order: 0 },
            "trk-extra": { kind: "audio", name: "Extra", order: 6, sourceTrackId: "source-subtitles" },
          },
        })}
        onRetimeSubtitle={() => {}} onReorderTrack={onReorderTrack}
        trackEditing={{
          onAdd: () => "x", onLeaveFolder: () => {},
          onMoveToScope, onCreateFolderFrom: () => "y", onDelete: () => {},
        }}
      />,
    )
    dragTrackOnto("Extra", "Dubs")
    expect(onMoveToScope).not.toHaveBeenCalled()
    expect(onReorderTrack).toHaveBeenCalledWith("trk-extra", 3)
  })
})

// AQU-646 stage 3f — Transcribe asks where the audio ACTUALLY is.
//
// `canTranscribeCell` is `Boolean(cell.selectedAudioId)`, and on a file with an
// audio-cue sibling a subtitle cell never carries a take — the take hangs off
// the heard line performing it, in the other file. So the button was greyed out
// over lines that plainly had recordings, saying nothing about why.
//
// The rule that matters most here is that ELIGIBILITY and the RUN read the same
// function. A lit button that runs over nothing is worse than a dark one.
describe("TimelineEditor — transcribing a section whose audio lives elsewhere", () => {
  beforeEach(() => { topOwner.value = 1 })

  const sub = (id: string, start: number) =>
    cell({ id, original: `line ${id}`, medium: "text", startTime: start, endTime: start + 2 })
  /** The heard line that performs it — another file, and the take is on it. */
  const cueWithTake = (id: string) =>
    cell({
      id, fileId: "f1-cues", original: "heard", medium: "media", startTime: 0, endTime: 2,
      selectedAudioId: `audio-${id}-1700-take.webm`,
    } as Partial<CellData>)

  const render1 = (takeCellsFor?: (id: string) => readonly CellData[]) => {
    const onTranscribeSections = vi.fn()
    const view = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={[sub("s1", 0), sub("s2", 4)]}
        onRetimeSubtitle={() => {}}
        onTranscribeSections={onTranscribeSections}
        takeCellsFor={takeCellsFor}
      />,
    )
    return { ...view, onTranscribeSections }
  }

  it("stays disabled when the subtitle really has no audio anywhere", () => {
    const { container } = render1()
    fireEvent.click(container.querySelector('[data-testid="tl-card-s1"]')!)
    expect(screen.getByTestId("tl-transcribe-selection")).toBeDisabled()
  })

  // THE BUG. The subtitle carries no take and never will; its heard line does.
  it("enables once the linked heard line's take is what gets asked about", () => {
    const { container } = render1((id) => (id === "s1" ? [cueWithTake("cue-1")] : []))
    fireEvent.click(container.querySelector('[data-testid="tl-card-s1"]')!)
    expect(screen.getByTestId("tl-transcribe-selection")).toBeEnabled()
  })

  // The run is handed the SELECTED sections; the workspace resolves them to the
  // cells holding the audio with the same function the button was lit from.
  it("passes the selected sections through, for the workspace to resolve", () => {
    const { container, onTranscribeSections } = render1((id) =>
      id === "s1" ? [cueWithTake("cue-1")] : [],
    )
    fireEvent.click(container.querySelector('[data-testid="tl-card-s1"]')!)
    fireEvent.click(screen.getByTestId("tl-transcribe-selection"))
    expect(onTranscribeSections).toHaveBeenCalledWith(["s1"])
  })

  // A section whose heard line has no recording yet must not be counted, or the
  // button promises work that cannot happen.
  it("counts only the sections whose audio exists", () => {
    const { container } = render1((id) => (id === "s1" ? [cueWithTake("cue-1")] : []))
    fireEvent.click(container.querySelector('[data-testid="tl-card-s1"]')!)
    fireEvent.click(container.querySelector('[data-testid="tl-card-s2"]')!, { metaKey: true })
    expect(screen.getByTestId("tl-transcribe-count")).toHaveTextContent("2 sections selected")
    expect(screen.getByTestId("tl-transcribe-selection")).toHaveTextContent("Transcribe section")
  })
})

// ── AQU-646 stage 4b ─────────────────────────────────────────────────────────
describe("TimelineEditor — folders look like folders", () => {
  beforeEach(() => {
    topOwner.value = 1
    // Both are personal state persisted per fileId, and every case here mounts
    // f1 — without the clears, one case's collapse or dial value silently
    // decides what the next one starts from.
    try {
      localStorage.removeItem("aquilla:tlFoldersClosed:f1")
      localStorage.removeItem("aquilla:timelineRowHeight:f1")
      // The pixel assertion below is in px-per-second, so the zoom another
      // case persisted for f1 must not leak into it.
      localStorage.setItem("aquilla:timelineZoom:f1", String(ZOOM_DEFAULT))
    } catch {
      /* private mode — nothing was persisted either */
    }
  })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]
  const foldedTracks = () =>
    deriveTracksForFile({
      trackOverrides: {
        grp: { kind: "folder", name: "Dubs", order: 4 },
        "target-audio": { groupId: "grp", order: 0 },
        "trk-es": { kind: "audio", name: "Spanish", groupId: "grp", order: 1, sourceTrackId: "source-subtitles" },
      },
    })

  /** The folder's GUTTER row — the element the height contract is on. Found
   *  through the toggle because the gutter deliberately has no testid. */
  const folderGutterRow = () =>
    screen.getByTestId("tl-folder-toggle-grp").closest<HTMLElement>("[data-tl-track-row]")!

  // ── Slim fixed headings ──

  // FOLDERS ARE NOT TRACKS (Sam, 2026-08-24), and stage 4b makes it visible: a
  // folder is a 28px heading, not a 66px lane-height row, so collapsing a
  // stack actually reclaims vertical space instead of trading three tall rows
  // for one tall row. BOTH columns, byte for byte — the gutter and the lanes
  // are matched row for row, and a folder tall in one column would shift every
  // row beneath it out of line with its own label and take `beginTrackDrag`'s
  // hit-testing with it.
  it("draws a folder as a 28px heading in BOTH columns, off the dial", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    expect(folderGutterRow().style.height).toBe("28px")
    expect(screen.getByTestId("tl-folder-lane-grp").style.height).toBe("28px")
    // …and it stopped riding the dial's CSS variable: a folder at 160px is
    // exactly the "heading pretending to be a track" this stage retires.
    expect(folderGutterRow().className).not.toContain("--tl-row-h")
    expect(screen.getByTestId("tl-folder-lane-grp").className).not.toContain("--tl-row-h")
  })

  it("the tracks around it keep the dial's height class", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    const trackRows = Array.from(gutter.querySelectorAll<HTMLElement>("[data-tl-track-row]")).filter(
      (row) => row !== folderGutterRow(),
    )
    expect(trackRows.length).toBeGreaterThan(0)
    for (const row of trackRows) {
      expect(row.className).toContain("--tl-row-h")
      expect(row.style.height).toBe("")
    }
  })

  // Sam's clamp ruling: the dial floor is 24px, and at that compression a fixed
  // 28px heading would stand TALLER than the tracks it is meant to be less
  // than. Everything gets uniformly small instead.
  it("never stands taller than the tracks — at the 24px dial floor it is 24px too", () => {
    localStorage.setItem("aquilla:timelineRowHeight:f1", "24")
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    expect(folderGutterRow().style.height).toBe("24px")
    expect(screen.getByTestId("tl-folder-lane-grp").style.height).toBe("24px")
  })

  // The "N tracks" sub-line retired with the height: two stacked lines need
  // ~30px of type and the 28px heading's content box holds 27. Its gate reads
  // the row's OWN height now — on the global dial value it would render the
  // second line into the clip and cut it mid-glyph.
  it("carries no 'N tracks' sub-line any more", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    expect(screen.queryByText("2 tracks")).toBeNull()
    // The kind-table fallback must not leak into its place either.
    expect(within(folderGutterRow()).queryByText("group")).toBeNull()
  })

  // ── The collapsed summary sees every kind of member ──

  // THE STALE HALF OF STAGE 3 (Sam, 2026-08-26: "the visualization of chips in
  // the timeline does not work for added tracks"). `summarySpansForTrack` sent
  // added tracks to a default arm returning nothing, from a comment written
  // before stage 3 gave them slots — so a folder of recorded added tracks
  // collapsed to a BLANK strip, and collapsing read as data loss. The arm now
  // resolves through `targetItemsForTrack`, the same resolver the open lane
  // uses, cue-link redirect and `selectedBySlot` included.
  const subtitleCells = [
    cell({ id: "s1", original: "One", translated: "Uno", medium: "text", startTime: 0, endTime: 4 }),
  ]
  const cueCells = [
    cell({
      id: "cue1", fileId: "f1-cues", original: "One", medium: "media", startTime: 0, endTime: 4,
      selectedBySlot: { "trk-extra": "aud-extra" },
      attachments: {
        "aud-extra": { audioId: "aud-extra", slot: "trk-extra", url: "frontier-audio://aud-extra" },
      },
    } as unknown as Partial<CellData>),
  ]
  const foldedAddedTrack = deriveTracksForFile(
    {
      trackOverrides: {
        grp: { kind: "folder", name: "Dubs", order: 9 },
        "trk-extra": { kind: "audio", name: "Extra", groupId: "grp", order: 0, sourceTrackId: "source-subtitles" },
      },
    },
    { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: true },
  )

  const summaryBlocksOf = (lane: HTMLElement) =>
    Array.from(lane.querySelectorAll<HTMLElement>("div[aria-hidden]"))

  it("a collapsed folder summarises an added track's takes — from the cue file they live on", () => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable
        cells={subtitleCells}
        audioCues={cueCells}
        targetCells={cueCells}
        tracks={foldedAddedTrack}
        onRetimeSubtitle={() => {}}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-folder-toggle-grp"))
    const lane = screen.getByTestId("tl-folder-lane-grp")
    expect(lane).toHaveAttribute("data-collapsed")
    // Before the fix this was [] however much audio the track held.
    expect(summaryBlocksOf(lane).length).toBeGreaterThan(0)
  })

  // CHIP RESOLUTION, NOT CELL RESOLUTION. The old cell-span shortcut predates
  // per-take placement: a chip dragged away from its line still summarised at
  // its old spot, so the closed folder contradicted the open lane it stands in
  // for. The summary reads `layout.targetGeom` now — the block sits where the
  // CHIP sits, not where the cell is.
  it("summarises a dragged take where the chip actually sits", () => {
    const dragged = [
      cell({
        id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10,
        selectedAudioId: "audio-m1-1700000000-take.webm",
        attachments: {
          "audio-m1-1700000000-take.webm": {
            type: "audio", url: "frontier-audio://take",
            // Placed at 15s — inside the FILE's span (the second cell carries
            // the view out to 20s; the summary culls to the visible window,
            // and a take parked beyond every cell would be culled with it),
            // but nowhere near its own cell's 0–10.
            durationMs: 2000, targetOffsetMs: 15000,
          },
        },
      } as unknown as Partial<CellData>),
      cell({ id: "m2", original: "Two", medium: "media", startTime: 10, endTime: 20 }),
    ]
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={dragged}
        tracks={foldedTracks()} onRetimeSubtitle={() => {}}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-folder-toggle-grp"))
    const blocks = summaryBlocksOf(screen.getByTestId("tl-folder-lane-grp"))
    expect(blocks.length).toBeGreaterThan(0)
    // The take was placed at 15s; its cell sits at 0s. Cell resolution drew
    // this block at left 0 — the wrong answer this case exists to refuse.
    const lefts = blocks.map((b) => parseFloat(b.style.left))
    expect(lefts).toContain(15 * ZOOM_DEFAULT)
    expect(lefts).not.toContain(0)
  })
})

// ── AQU-646 stage 5 ─────────────────────────────────────────────────────────
//
// Sam, 2026-08-26: dragging the playhead scrubs the picture. happy-dom gives
// every element a 0-origin rect, which is what lets a clientX map straight to a
// track offset here with no stubbing — the same thing TimelineRuler.test.tsx
// already relies on.
describe("TimelineEditor — dragging the playhead (stage 5)", () => {
  beforeEach(() => { topOwner.value = 1 })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]

  function renderScrub() {
    const onSeekToTime = vi.fn()
    const onScrubStart = vi.fn()
    const onScrubEnd = vi.fn()
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}}
        onSeekToTime={onSeekToTime}
        onScrubStart={onScrubStart}
        onScrubEnd={onScrubEnd}
      />,
    )
    return { onSeekToTime, onScrubStart, onScrubEnd, ruler: screen.getByTestId("tl-ruler") }
  }

  // THE EXISTING GESTURE MUST SURVIVE UNTOUCHED. A click on this band has
  // always seeked, and has never stopped playback — so the transport is taken
  // at the intent threshold, not at pointerdown.
  it("a plain click still seeks, and is not a scrub", () => {
    const { onSeekToTime, onScrubStart, onScrubEnd, ruler } = renderScrub()
    fireEvent.click(ruler, { clientX: 152 })
    expect(onSeekToTime).toHaveBeenCalledTimes(1)
    expect(onSeekToTime.mock.calls[0][0]).toBeCloseTo(4, 1) // 152 / 38
    expect(onScrubStart).not.toHaveBeenCalled()
    expect(onScrubEnd).not.toHaveBeenCalled()
  })

  it("a press that never travels 3px does not take the transport", () => {
    const { onScrubStart, ruler } = renderScrub()
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 1, clientX: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 102 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 102 })
    expect(onScrubStart).not.toHaveBeenCalled()
  })

  it("takes the transport once, at the threshold, however far the drag goes", () => {
    const { onScrubStart, ruler } = renderScrub()
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 1, clientX: 100 })
    for (const x of [140, 180, 220, 260]) fireEvent.pointerMove(window, { pointerId: 1, clientX: x })
    expect(onScrubStart).toHaveBeenCalledTimes(1)
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 260 })
  })

  it("hands the transport back on release, and lands the final position", async () => {
    const { onSeekToTime, onScrubEnd, ruler } = renderScrub()
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 1, clientX: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 300 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 380 })
    expect(onScrubEnd).toHaveBeenCalledTimes(1)
    // The landing seek goes through the ordinary funnel, which is what cues the
    // queue where the hand stopped.
    await waitFor(() => expect(onSeekToTime).toHaveBeenCalled())
    const landed = onSeekToTime.mock.calls[onSeekToTime.mock.calls.length - 1][0]
    expect(landed).toBeCloseTo(10, 1) // 380 / 38
  })

  // A CANCELLED DRAG COMMITS NOTHING — but the transport still has to come
  // back, or it stays suppressed for the rest of the session.
  it("hands the transport back when the pointer is taken away", () => {
    const { onScrubEnd, ruler } = renderScrub()
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 1, clientX: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 300 })
    fireEvent.pointerCancel(window, { pointerId: 1, clientX: 300 })
    expect(onScrubEnd).toHaveBeenCalledTimes(1)
  })

  /**
   * Frames, on demand. The gesture coalesces its work into a rAF, so without
   * driving one nothing it does is observable inside a test body at all —
   * which is how two of these first passed while asserting nothing.
   *
   * QUEUE AND FLUSH, never run-inline. A stub that invokes the callback
   * synchronously makes the coalescing guard latch forever: the callback clears
   * the pending-frame id BEFORE the assignment that stores it, so the id stays
   * set and every later move returns early. That is an artifact of the stub,
   * not of the code — and it silently reduced a ten-move drag to one.
   */
  function withFrames(run: (flush: () => void) => void) {
    const queued: FrameRequestCallback[] = []
    const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      queued.push(cb as FrameRequestCallback)
      return queued.length
    })
    // Inside `act`: the frame callback is what calls setState, and outside act
    // that update never reaches the DOM before the assertion reads it.
    const flush = () => { act(() => { for (const cb of queued.splice(0)) cb(0) }) }
    try { run(flush) } finally { raf.mockRestore() }
  }

  // THE JUDDER THIS EXISTS TO PREVENT. The three effects that write the
  // timeline's clock are each fired by a transport publishing where it actually
  // LANDED — always behind the pointer, because the picture is seeked on a
  // throttle. Leave them running during a drag and every seek yanks the head
  // back to where the throttle last sampled.
  //
  // This pins the OUTCOME, not one mechanism: the head is held on the hand
  // twice over — the effects stand down for the duration, and the head is drawn
  // from the scrub position rather than the clock — and removing either alone
  // leaves the other covering it. Removing both fails this.
  it("keeps the head on the hand when a transport publishes an older position", () => {
    mockQueueState = { kind: "playing", cellIndex: 0, cellId: "m1" }
    mockProgress = { currentTime: 2, duration: 20, rate: 1, volume: 1, programmeClock: false }
    const clipped = [
      cell({
        id: "m1", original: "One", medium: "media", startTime: 0, endTime: 20,
        attachments: { "audio-f1-1690000000-shared.mp3": { type: "audio", url: "frontier-audio://src" } },
      } as Partial<CellData>),
    ]
    const { rerender } = render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={clipped}
        onRetimeSubtitle={() => {}} onSeekToTime={() => {}}
        onScrubStart={() => {}} onScrubEnd={() => {}}
      />,
    )
    const head = () => parseFloat(screen.getByTestId("tl-playhead").style.left)
    const ruler = screen.getByTestId("tl-ruler")
    withFrames((flush) => {
      fireEvent.pointerDown(ruler, { button: 0, pointerId: 1, clientX: 100 })
      fireEvent.pointerMove(window, { pointerId: 1, clientX: 38 * 12 })
      flush()
    })
    expect(head()).toBeCloseTo(38 * 12, 0)

    // The transport now reports where it got to. Mid-scrub, that is stale news.
    mockProgress = { currentTime: 4, duration: 20, rate: 1, volume: 1, programmeClock: false }
    rerender(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={clipped}
        onRetimeSubtitle={() => {}} onSeekToTime={() => {}}
        onScrubStart={() => {}} onScrubEnd={() => {}}
      />,
    )
    expect(head()).toBeCloseTo(38 * 12, 0)
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 38 * 12 })
    mockQueueState = { kind: "idle" }
    mockProgress = { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false }
  })

  // A drag's trailing `click` must not seek a second time and fight the
  // landing seek the release already issued.
  it("does not seek twice for one gesture", async () => {
    const { onSeekToTime, ruler } = renderScrub()
    fireEvent.pointerDown(ruler, { button: 0, pointerId: 1, clientX: 100 })
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 300 })
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 300 })
    const afterRelease = onSeekToTime.mock.calls.length
    fireEvent.click(ruler, { clientX: 300 })
    expect(onSeekToTime).toHaveBeenCalledTimes(afterRelease)
  })

  // The workspace crossing is the expensive part of a seek — it re-renders the
  // whole project view — so it is throttled on top of the per-frame coalescing.
  it("does not cross into the workspace once per frame", () => {
    const { onSeekToTime, ruler } = renderScrub()
    withFrames((flush) => {
      fireEvent.pointerDown(ruler, { button: 0, pointerId: 1, clientX: 100 })
      for (let i = 0; i < 10; i += 1) {
        fireEvent.pointerMove(window, { pointerId: 1, clientX: 140 + i * 10 })
        flush()
      }
    })
    // Ten frames' worth of movement, and the leading edge is the only one that
    // gets through inside the throttle window.
    expect(onSeekToTime.mock.calls.length).toBeGreaterThan(0)
    expect(onSeekToTime.mock.calls.length).toBeLessThan(10)
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 240 })
  })
})

// ── AQU-1632: the gutter is a scrollport the browser can move on its own ────
//
// The header column clips with `overflow-hidden`, which still makes it a
// scrollport — so tabbing onto a track's ⋯ button below the fold made the
// browser scroll the HEADERS and nothing else, and the names stopped lining up
// with their lanes for the rest of the session. The fix refuses to hold an
// offset of its own: whatever the browser does here is handed to the track
// column, which is the one thing that owns the vertical position.
//
// happy-dom supplies no layout, so it never scrolls anything to reveal a
// focused element. The test therefore does what the browser would have done —
// set the gutter's scrollTop and fire the scroll — and asserts on where that
// offset ends up, which is the whole of the fix.
describe("TimelineEditor — a focus-driven gutter scroll keeps the columns in step", () => {
  beforeEach(() => {
    topOwner.value = 1
    localStorage.clear()
  })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]

  it("hands the browser's gutter scroll to the track column and re-zeroes itself", () => {
    render(
      <TimelineEditor
        fileId="gutterfocus" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    const scroll = screen.getByTestId("tl-scroll") as HTMLElement
    const gutter = scroll.previousElementSibling as HTMLElement
    // `role="list"` is on the inner div that carries the offset — the one
    // `handleTrackScroll` transforms.
    const inner = gutter.querySelector('[role="list"]') as HTMLElement

    // Baseline: the track column owns y, and the headers follow it.
    scroll.scrollTop = 60
    fireEvent.scroll(scroll)
    expect(inner.style.transform).toBe("translateY(-60px)")

    // Now the browser reveals a focused ⋯ button by scrolling the GUTTER.
    gutter.scrollTop = 45
    fireEvent.scroll(gutter)

    // The gutter holds no offset of its own…
    expect(gutter.scrollTop).toBe(0)
    // …the track column absorbed it…
    expect(scroll.scrollTop).toBe(105)
    // …and once that scroll lands, the headers are back beside their lanes.
    fireEvent.scroll(scroll)
    expect(inner.style.transform).toBe("translateY(-105px)")
  })

  it("leaves everything alone when the gutter is already at the origin", () => {
    render(
      <TimelineEditor
        fileId="gutterfocus2" coreMediaUrl={null} editable cells={rowCells}
        onRetimeSubtitle={() => {}} onReorderTrack={() => {}}
      />,
    )
    const scroll = screen.getByTestId("tl-scroll") as HTMLElement
    const gutter = scroll.previousElementSibling as HTMLElement

    scroll.scrollTop = 30
    fireEvent.scroll(scroll)
    // A scroll event on a gutter sitting at 0 — the echo of our own re-zeroing
    // — must not nudge the track column a second time.
    fireEvent.scroll(gutter)
    expect(scroll.scrollTop).toBe(30)
  })
})

// ── AQU-2236: the track names pass UNDER the Tracks header ──────────────────
//
// The header sits over the names now (z-40 over their z-30), as the ruler sits
// over the chips. These pin what that must not cost: the header's layers stay
// inside the column, the divider sits on the edge the lanes are on in either
// direction, a drag still shows where it lands, and a focused row never stays
// hidden under the strip. Paint order and geometry are the browser's, so what
// is pinned here is the markup that decides them and the scroll the editor
// writes; happy-dom has no layout, so the rects are stubbed.
describe("TimelineEditor — the track names pass under the Tracks header (AQU-2236)", () => {
  beforeEach(() => {
    topOwner.value = 1
    localStorage.clear()
  })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]
  const props = {
    fileId: "f1", coreMediaUrl: null, editable: true, cells: rowCells,
    onRetimeSubtitle: () => {},
  }
  const gutter = () => screen.getByTestId("tl-scroll").previousElementSibling as HTMLElement
  /** Found through its corner cell: the gutter deliberately carries no testids.
   *  (The layout took the « » toggle out of the header; it is a setting now.) */
  const header = () => screen.getByTestId("tl-corner").parentElement as HTMLElement
  /** The div `handleTrackScroll` transforms; `role="list"` while rows can move. */
  const inner = () => gutter().querySelector('[role="list"]') as HTMLElement
  const rows = () => Array.from(gutter().querySelectorAll<HTMLElement>("[data-tl-track-row]"))
  const stubRect = (el: Element, top: number, height: number) =>
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
      top, bottom: top + height, left: 0, right: 240, width: 240, height, x: 0, y: top,
      toJSON: () => ({}),
    } as DOMRect)

  // Without `isolate` the column's numbers ranked in the workspace's own
  // stacking context, where 40 is the menus' tier (AppShell's z-scale): the
  // header and the names drew over the expanded search results (z-20) that are
  // meant to cover the editor.
  it("keeps the header, the names and the divider ranked inside the column", () => {
    render(<TimelineEditor {...props} onReorderTrack={() => {}} />)
    expect(gutter().classList).toContain("isolate")
    expect(header().classList).toContain("z-40")
    expect(inner().classList).toContain("z-30")
    expect(screen.getByTestId("tl-gutter-rule").classList).toContain("z-20")
  })

  // Logical sides name the edge the column shares with the lanes. The grid is
  // pinned left to right (AQU-2340), so that edge is the right one in every
  // language; the logical names keep it true if that ever changes.
  it("puts the divider and the rule on the lanes' edge in either direction", () => {
    render(<TimelineEditor {...props} onReorderTrack={() => {}} />)
    expect(header().classList).toContain("border-e")
    expect(header().classList).not.toContain("border-r")
    const rule = screen.getByTestId("tl-gutter-rule")
    expect(rule.classList).toContain("end-0")
    expect(rule.classList).not.toContain("right-0")
  })

  // The dragged row stays in the gutter at its own height. A press that has
  // not moved far enough is not a drag, and nothing draws a drop line.
  it("moves the row itself once the drag has started, and draws no drop line", () => {
    render(<TimelineEditor {...props} onReorderTrack={() => {}} />)
    expect(inner().classList).toContain("z-30")
    expect(inner().classList).not.toContain("z-50")
    layoutTrackSlots()
    const row = trackRowNamed("Source audio")
    const slot = trackSlot("Source audio")
    const host = slot.getBoundingClientRect()
    const start = { x: host.left + host.width / 2, y: host.top + 12 }
    fireEvent.pointerDown(row, trackPointer(start.x, start.y))
    fireEvent.pointerMove(document, trackPointer(start.x, start.y + 2))
    expect(screen.queryByTestId("tl-track-drop-line")).toBeNull()
    const nudged = trackPointer(start.x, start.y + TRACK_DRAG_ACTIVATION_DISTANCE + 8)
    fireEvent.pointerMove(document, nudged)
    fireEvent.pointerMove(document, nudged)
    expect(slot.className).not.toContain("opacity-0")
    expect(slot.style.height).toBe("")
    expect(gutter().contains(row)).toBe(true)
    expect(screen.queryByTestId("tl-track-drop-line")).toBeNull()
    expect(screen.queryByTestId("tl-track-drag-preview")).toBeNull()
    fireEvent.pointerUp(document, trackPointer(start.x, start.y, 0))
  })


  // The browser counts the strip under the header as on screen, so focusing a
  // row there scrolls nothing — and it could not scroll the gutter up anyway,
  // which is held at 0. The track column, which owns the offset, has to.
  it("scrolls a row that takes focus under the header back out from under it", () => {
    render(<TimelineEditor {...props} onReorderTrack={() => {}} />)
    const scroll = screen.getByTestId("tl-scroll")
    scroll.scrollTop = 60
    fireEvent.scroll(scroll)
    stubRect(header(), 0, 28)
    const row = rows()[1]
    stubRect(row, 10, 40) // 18px of it under the header

    act(() => row.focus())
    expect(scroll.scrollTop).toBe(42)
    // The names follow at once, so a second look in the same frame (the
    // browser's own, or the next reveal) sees where the row really is.
    expect(inner().style.transform).toBe("translateY(-42px)")
  })

  it("reveals the whole row when a control inside it takes focus", () => {
    render(<TimelineEditor {...props} onReorderTrack={() => {}} onRenameTrack={() => {}} />)
    const scroll = screen.getByTestId("tl-scroll")
    scroll.scrollTop = 60
    stubRect(header(), 0, 28)
    const row = rows()[1]
    stubRect(row, -4, 40)
    const menu = within(row).getByTestId("tl-track-menu-source-audio")
    // The ⋯ itself would be clear of the header; the row's top edge is not.
    stubRect(menu, 8, 20)

    act(() => menu.focus())
    expect(scroll.scrollTop).toBe(28)
  })

  // The menu hands focus back to the row, and then the rename field takes it:
  // two reveals in a row. The row's rect here moves as the column scrolls,
  // the way the real one does, so the second must find nothing left to do.
  it("brings the rename field out from under the header, scrolling once", async () => {
    render(<TimelineEditor {...props} onReorderTrack={() => {}} onRenameTrack={() => {}} />)
    const scroll = screen.getByTestId("tl-scroll")
    scroll.scrollTop = 60
    fireEvent.scroll(scroll)
    stubRect(header(), 0, 28)
    const row = rows()[1]
    const top = () => 10 + (60 - scroll.scrollTop)
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => ({
      top: top(), bottom: top() + 40, left: 0, right: 240, width: 240, height: 40, x: 0, y: top(),
      toJSON: () => ({}),
    } as DOMRect))

    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByText("Rename"))
    const input = await screen.findByTestId("tl-track-rename-source-audio")
    await waitFor(() => expect(document.activeElement).toBe(input))
    expect(scroll.scrollTop).toBe(42)
  })

  it("leaves a focused row alone when the header covers none of it", () => {
    render(<TimelineEditor {...props} onReorderTrack={() => {}} />)
    const scroll = screen.getByTestId("tl-scroll")
    scroll.scrollTop = 60
    stubRect(header(), 0, 28)
    const row = rows()[1]
    stubRect(row, 28, 40)

    act(() => row.focus())
    expect(scroll.scrollTop).toBe(60)
  })

  // A keyboard move keeps the row's focus (React moves the DOM node, or its
  // neighbour), so no focus event comes to reveal it where it lands.
  it("brings a row moved up with Alt+ArrowUp back out from under the header", () => {
    const onReorderTrack = vi.fn()
    const { rerender } = render(
      <TimelineEditor {...props} tracks={deriveTracksForFile(null)} onReorderTrack={onReorderTrack} />,
    )
    const scroll = screen.getByTestId("tl-scroll")
    scroll.scrollTop = 60
    stubRect(header(), 0, 28)
    const row = rows()[1]
    stubRect(row, 30, 40)
    act(() => row.focus())
    expect(scroll.scrollTop).toBe(60)

    fireEvent.keyDown(row, { key: "ArrowUp", altKey: true })
    expect(onReorderTrack).toHaveBeenCalledTimes(1)
    const [trackId, order] = onReorderTrack.mock.calls[0]
    expect(trackId).toBe("source-audio")
    // The workspace lands the move; the row is one place up, partly under the header.
    stubRect(row, -10, 40)
    rerender(
      <TimelineEditor
        {...props} onReorderTrack={onReorderTrack}
        tracks={deriveTracksForFile({ trackOverrides: { [trackId]: { order } } })}
      />,
    )
    expect(rows()[0]).toBe(row)
    expect(document.activeElement).toBe(row)
    expect(scroll.scrollTop).toBe(22)
  })

  it("brings a row moved down with Alt+ArrowDown back up from below the fold", () => {
    const onReorderTrack = vi.fn()
    const { rerender } = render(
      <TimelineEditor {...props} tracks={deriveTracksForFile(null)} onReorderTrack={onReorderTrack} />,
    )
    const scroll = screen.getByTestId("tl-scroll")
    scroll.scrollTop = 60
    stubRect(header(), 0, 28)
    stubRect(gutter(), 0, 120)
    const row = rows()[1]
    stubRect(row, 60, 40)
    act(() => row.focus())

    fireEvent.keyDown(row, { key: "ArrowDown", altKey: true })
    const [trackId, order] = onReorderTrack.mock.calls[0]
    stubRect(row, 100, 40) // 20px of it past the column's bottom edge
    rerender(
      <TimelineEditor
        {...props} onReorderTrack={onReorderTrack}
        tracks={deriveTracksForFile({ trackOverrides: { [trackId]: { order } } })}
      />,
    )
    expect(rows()[2]).toBe(row)
    expect(scroll.scrollTop).toBe(80)
  })
})

// ── AQU-1566 (Sam's option b): a linked video with no rows ──────────────────
//
// The workspace decides WHEN these are on offer (a maintainer, a linked video,
// rows loaded and none there); these pin what the timeline does with that
// answer: the caption track's menu, Attach captions without the track-editing
// switch, and a viewer seeing nothing that writes.
describe("TimelineEditor — captions becoming a linked video's rows (AQU-1566)", () => {
  beforeEach(() => { topOwner.value = 1 })

  const tracks = deriveTracksForFile({ trackOverrides: {
    "ep-captions": { kind: "source-subtitles", name: "Episode captions", contentFileId: "cue-file" },
    "fr-captions": { kind: "target-subtitles", name: "French captions", contentFileId: "fr-file" },
  } })
  const base = {
    fileId: "f1", coreMediaUrl: null, editable: true, cells: [] as CellData[],
    onRetimeSubtitle: () => {}, tracks, textTrackCells: {},
  }
  // A maintainer can reorder, which is what marks the rows.
  const menuBase = { ...base, onReorderTrack: vi.fn() }
  const gutterRow = (name: string) => [...screen.getByTestId("tl-scroll").previousElementSibling!
    .querySelectorAll<HTMLElement>("[data-tl-track-row]")]
    .find(row => row.textContent?.includes(name))!

  it("offers Use as this file's rows on a source caption track with content, and nothing writes until confirmed upstream", () => {
    const onPromote = vi.fn()
    render(<TimelineEditor {...menuBase} onRenameTrack={vi.fn()} onPromoteTrackToRows={onPromote} />)
    fireEvent.contextMenu(gutterRow("Episode captions"))
    // First item, above Rename.
    const items = screen.getAllByRole("menuitem")
    expect(items[0]).toHaveTextContent("Use as this file's rows")
    expect(screen.getByText("Rename")).toBeTruthy()
    fireEvent.click(items[0])
    expect(onPromote).toHaveBeenCalledWith("ep-captions")
  })

  it("never offers it on a target-text track or on a row with no captions of its own", () => {
    render(<TimelineEditor {...menuBase} onRenameTrack={vi.fn()} onPromoteTrackToRows={vi.fn()} />)
    fireEvent.contextMenu(gutterRow("French captions"))
    expect(screen.getByText("Rename")).toBeTruthy()
    expect(screen.queryByText("Use as this file's rows")).toBeNull()
  })

  it("is absent without the callback (a file with rows, or below maintainer)", () => {
    render(<TimelineEditor {...menuBase} onRenameTrack={vi.fn()} />)
    fireEvent.contextMenu(gutterRow("Episode captions"))
    expect(screen.getByText("Rename")).toBeTruthy()
    expect(screen.queryByText("Use as this file's rows")).toBeNull()
  })

  it("is enough on its own to give the caption track a menu, and only that track", () => {
    const onPromote = vi.fn()
    render(<TimelineEditor {...menuBase} onPromoteTrackToRows={onPromote} />)
    fireEvent.contextMenu(gutterRow("Episode captions"))
    fireEvent.click(screen.getByRole("menuitem", { name: "Use as this file's rows" }))
    expect(onPromote).toHaveBeenCalledWith("ep-captions")
  })

  it("enables Attach captions without the track-editing switch when the workspace says so", () => {
    const attach = vi.fn()
    render(<TimelineEditor {...base} onRequestImportCaptions={attach} canImportCaptions />)
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    const item = screen.getByRole("menuitem", { name: "Attach captions" })
    expect(item).not.toHaveAttribute("data-disabled")
    expect(screen.queryByText("Enable track editing in Project Settings")).toBeNull()
    fireEvent.click(item)
    expect(attach).toHaveBeenCalledOnce()
  })

  it("still asks for the switch for a timeline-only track (a file with rows)", () => {
    render(<TimelineEditor {...base} onRequestImportCaptions={vi.fn()} canImportCaptions={false}
      onRequestImportCharacters={() => {}} canImportCharacters />)
    fireEvent.click(screen.getByTestId("tl-sources-menu"))
    const item = screen.getByRole("menuitem", { name: "Attach captions" })
    expect(item).toHaveAttribute("data-disabled")
    // Just greyed out, with nothing beside the label (Sam, Oct 5); the reason
    // is behind the row's (i) — a click opens it in place (AQU-2260) — and is
    // its accessible description.
    expect(within(item).queryByText("track editing off")).toBeNull()
    expect(item).toHaveAccessibleDescription("Track editing is off. Turn it on in Project settings.")
    const info = within(item).getByRole("button", { name: "About Attach captions" })
    // The row is disabled, so its (i) has to take the pointer back itself.
    expect(info.parentElement!.className).toMatch(/pointer-events-auto/)
    const reason = document.getElementById(info.getAttribute("aria-controls")!)!
    expect(reason).toHaveAttribute("data-open", "false")
    fireEvent.click(info)
    expect(reason).toHaveAttribute("data-open", "true")
    expect(reason).toHaveTextContent("Track editing is off. Turn it on in Project settings.")
  })

  // The viewer decision: a Viewer keeps "Open Media view" and may watch. What
  // the workspace hands a viewer is exactly this (every setup row present but
  // not theirs, no track callbacks), and none of it may surface.
  // AQU-1684: …and a track menu holding only Hide, which is theirs too.
  it("gives a viewer no Sources menu, no Add track and a track menu with Hide alone", () => {
    render(<TimelineEditor {...base}
      onRequestLinkVideo={() => {}} canLinkVideo={false}
      onRequestImportAudioVtt={() => {}} canImportAudioVtt={false}
      onRequestImportCharacters={() => {}} canImportCharacters={false} />)
    expect(screen.queryByTestId("tl-sources-menu")).toBeNull()
    expect(screen.queryByTestId("tl-add-track")).toBeNull()
    const menus = document.querySelectorAll<HTMLElement>('[data-testid^="tl-track-menu-"]')
    expect(menus.length).toBeGreaterThan(0)
    fireEvent.contextMenu(menus[0])
    expect(screen.getByText("Hide track")).toBeTruthy()
    expect(screen.queryByText("Use as this file's rows")).toBeNull()
    expect(screen.queryByText("Rename")).toBeNull()
  })
})

// Sam's D3 (2026-10-05): on a linked video with no rows each prompt is said
// once, where it belongs — on the timeline, not repeated in the Text pane.
describe("TimelineEditor — an empty linked video (Sam's D3)", () => {
  const LINKED = "https://www.youtube.com/watch?v=aqbHRKZ1bVs"
  const linkedTracks = () =>
    deriveTracksForFile(null, { isSubtitleImport: false, hasMediaCells: false, hasAudioCues: false })
  beforeEach(() => resetVideoDurationsForTests())

  it("the Source text lane says there are no captions, with Attach captions inline", () => {
    setVideoDurationSec(LINKED, 635)
    const attach = vi.fn()
    render(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
        onRequestImportCaptions={attach} canImportCaptions linkedVideoEmpty={{ captionTrackCount: 0 }} />,
    )
    const prompt = screen.getByTestId("tl-linked-video-lane-prompt")
    expect(prompt.closest('[data-variant="subtitle"]')).toBeTruthy()
    expect(prompt).toHaveTextContent(/^No captions yet\s*·\s*Attach captions$/)
    fireEvent.click(within(prompt).getByRole("button", { name: "Attach captions" }))
    expect(attach).toHaveBeenCalledOnce()
  })

  // ── Walk r3 (2026-10-05): the prompt on a short Free timing lane, and zoom ──
  //
  // happy-dom has no layout: every width is 0 and scrollLeft keeps whatever is
  // written to it. These give the timeline's scroll column what a browser
  // gives it — a view of `viewPx`, a scroll range set by the track inside it,
  // and the browser's clamp on scrollLeft, which fires no scroll event when it
  // leaves the column where it already was. Every other element is untouched.
  function withScrollColumn(viewPx: number, run: () => void) {
    const isColumn = (el: Element) => el.getAttribute("data-testid") === "tl-scroll"
    const trackPx = (el: Element) => parseFloat((el.firstElementChild as HTMLElement | null)?.style.width ?? "") || 0
    const rangeOf = (el: Element) => Math.max(viewPx, trackPx(el)) - viewPx
    const left = new WeakMap<Element, number>()
    const patches: Array<[object, string, PropertyDescriptor]> = []
    const patch = (proto: object, key: string, make: (orig: PropertyDescriptor) => PropertyDescriptor) => {
      const orig = Object.getOwnPropertyDescriptor(proto, key)!
      patches.push([proto, key, orig])
      Object.defineProperty(proto, key, { configurable: true, enumerable: orig.enumerable, ...make(orig) })
    }
    patch(HTMLElement.prototype, "clientWidth", (orig) => ({
      get(this: HTMLElement) { return isColumn(this) ? viewPx : orig.get!.call(this) },
    }))
    patch(Element.prototype, "scrollWidth", (orig) => ({
      get(this: Element) { return isColumn(this) ? viewPx + rangeOf(this) : orig.get!.call(this) },
    }))
    patch(Element.prototype, "scrollLeft", (orig) => ({
      get(this: Element) { return isColumn(this) ? (left.get(this) ?? 0) : orig.get!.call(this) },
      set(this: Element, v: number) {
        if (isColumn(this)) left.set(this, Math.max(0, Math.min(v, rangeOf(this))))
        else orig.set!.call(this, v)
      },
    }))
    try { run() } finally {
      for (const [proto, key, orig] of patches.reverse()) Object.defineProperty(proto, key, orig)
    }
  }

  // The zoom buttons land their re-anchoring scroll in a rAF; queue and flush.
  function withQueuedFrames(run: (flush: () => void) => void) {
    const queued: FrameRequestCallback[] = []
    const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      queued.push(cb as FrameRequestCallback)
      return queued.length
    })
    const flush = () => { act(() => { for (const cb of queued.splice(0)) cb(0) }) }
    try { run(flush) } finally { raf.mockRestore() }
  }

  it("on a short Free timing lane, is one readable line at the view's left edge, at every zoom, and the ruler keeps its labels", () => {
    // No film length known: since AQU-2253 a film's strip carries the timeline
    // to the film's end in Follows recordings too, and this walk is about a
    // timeline shorter than the view.
    localStorage.removeItem("aquilla:timelineZoom:lv-ft-zoom")
    const attach = vi.fn()
    withScrollColumn(900, () => withQueuedFrames((flush) => {
      render(
        <TimelineEditor fileId="lv-ft-zoom" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
          timingMode="audioFirst" onRequestImportCaptions={attach} canImportCaptions
          linkedVideoEmpty={{ captionTrackCount: 0 }} />,
      )
      const column = screen.getByTestId("tl-scroll")
      const canvas = screen.getByTestId("tl-canvas")
      const laneWidthPx = () => parseFloat(canvas.dataset.filePx ?? "")
      // The walk's file: an empty Free timing timeline is about two seconds,
      // far shorter than the view, so the column cannot scroll at all — and
      // its ground still runs to the view's edge (Sam, Oct 28).
      expect(laneWidthPx()).toBeLessThan(200)
      expect(canvas.style.width).toBe("900px")

      const check = (zoomStep: number) => {
        const where = `after ${zoomStep} zoom-in(s)`
        const prompt = screen.getByTestId("tl-linked-video-lane-prompt")
        const css = getComputedStyle(prompt)
        // Placed against the view's left edge by the browser, not from a
        // remembered scroll offset: the same 10 px inset at every zoom.
        expect(css.position, where).toBe("sticky")
        expect(css.left, where).toBe("10px")
        // As wide as its words on one line — never clipped to the short lane.
        expect(css.width, where).toBe("max-content")
        expect(css.overflow, where).not.toBe("hidden")
        expect(prompt, where).toHaveTextContent(/^No captions yet\s*·\s*Attach captions$/)
        // The column never scrolled, and neither did the ruler's window: its
        // labels start at 0:00 (they windowed out past the timeline's end).
        expect(column.scrollLeft, where).toBe(0)
        expect(screen.getByTestId("tl-ruler").textContent, where).toContain("0:00")
      }

      check(0)
      for (let i = 1; i <= 3; i++) {
        const before = laneWidthPx()
        fireEvent.click(inTimelineSettings(() => screen.getByLabelText("Zoom in")))
        flush()
        expect(laneWidthPx()).toBeGreaterThan(before)
        expect(canvas.style.width).toBe(`${Math.max(900, laneWidthPx())}px`)
        check(i)
      }
      fireEvent.click(within(screen.getByTestId("tl-linked-video-lane-prompt")).getByRole("button", { name: "Attach captions" }))
      expect(attach).toHaveBeenCalledOnce()
    }))
  })

  it("in a long lane, sits in the lane itself with a margin at each end, so scrolling never carries it past the lane's end", () => {
    setVideoDurationSec(LINKED, 635)
    render(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
        onRequestImportCaptions={() => {}} canImportCaptions linkedVideoEmpty={{ captionTrackCount: 0 }} />,
    )
    const prompt = screen.getByTestId("tl-linked-video-lane-prompt")
    // A sticky box stays within its containing block: the lane it is a direct
    // child of, which in Original's timing is the whole film.
    expect(prompt.parentElement).toHaveAttribute("data-testid", "tl-lane")
    const css = getComputedStyle(prompt)
    expect(css.position).toBe("sticky")
    expect(css.marginLeft).toBe("10px")
    expect(css.marginRight).toBe("10px")
  })

  it("is the statement alone for someone who cannot attach, and absent once captions are on the timeline", () => {
    setVideoDurationSec(LINKED, 635)
    const { rerender } = render(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
        canImportCaptions={false} linkedVideoEmpty={{ captionTrackCount: 0 }} />,
    )
    expect(screen.getByTestId("tl-linked-video-lane-prompt")).toHaveTextContent("No captions yet")
    expect(within(screen.getByTestId("tl-linked-video-lane-prompt")).queryByRole("button")).toBeNull()
    rerender(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
        canImportCaptions={false} linkedVideoEmpty={{ captionTrackCount: 1 }} />,
    )
    expect(screen.queryByTestId("tl-linked-video-lane-prompt")).toBeNull()
  })

  it("the dashed Source audio placeholder is the film's own sound, with no raw time range", () => {
    setVideoDurationSec(LINKED, 635)
    render(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
        linkedVideoEmpty={{ captionTrackCount: 0 }} />,
    )
    const lane = screen.getByTestId("tl-source-regions")
    expect(within(lane).getByTestId("tl-source-gap-label")).toHaveTextContent("The film's own sound")
    expect(lane.textContent).not.toContain("10:35.0")
  })

  // AQU-2253 (Sam, Oct 29): the film's own sound plays straight through with
  // its picture in both timings, so following the recordings the row still
  // stands for it: one band from 0:00 to the film's end, on the film's clock,
  // with the speaker that mutes it.
  it("following the recordings, the band is still the video's own sound, to the film's end, with its mute", () => {
    setVideoDurationSec(LINKED, 635)
    renderWithTooltips(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
        timingMode="audioFirst" linkedVideoEmpty={{ captionTrackCount: 0 }} />,
    )
    const gap = screen.getByTestId("tl-source-gap")
    expect(gap.getAttribute("data-region-start")).toBe("0")
    expect(gap.getAttribute("data-region-end")).toBe("635")
    expect(screen.getByTestId("tl-source-gap-label")).toHaveTextContent("The film's own sound")
    expect(screen.getByTestId("tl-mute-source")).toHaveAttribute("aria-label", expect.stringMatching(/film's own sound/))
  })

  // Sam, Oct 5: once a linked video's captions are its rows, its Source audio
  // row stays (tracks.ts), and with no audio cues on it the band is still the
  // video's own sound. Only an empty linked video gets the lane prompt.
  it("labels the band the film's own sound on any linked video with no audio cues", () => {
    setVideoDurationSec(LINKED, 635)
    render(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}} />,
    )
    expect(screen.queryByTestId("tl-linked-video-lane-prompt")).toBeNull()
    expect(screen.getByTestId("tl-source-gap-label")).toHaveTextContent("The film's own sound")
    expect(screen.getByTestId("tl-source-regions").textContent).not.toContain("0:00.0–10:35.0")
  })

  it("leaves the gaps between audio cues unlabelled", () => {
    setVideoDurationSec(LINKED, 635)
    render(
      <TimelineEditor fileId="lv" coreMediaUrl={LINKED} editable cells={[]} tracks={linkedTracks()} onRetimeSubtitle={() => {}}
        audioCues={[cell({ id: "c1", original: "Whoa there", startTime: 1, endTime: 2 })]} />,
    )
    expect(screen.queryByTestId("tl-source-gap-label")).toBeNull()
  })
})

// AQU-1767 (Sam, 2026-10-14): the blade stays on B, S splits the selected take
// at the playhead, and the "cut at the playhead" button is gone.
describe("TimelineEditor — splitting takes (AQU-1767)", () => {
  beforeEach(() => { topOwner.value = 1 })
  const TAKE_ID = "audio-m2-1700000000-take.wav"
  const takeCell = () =>
    cell({
      id: "m2", original: "Two", medium: "media", startTime: 10, endTime: 20,
      selectedAudioId: TAKE_ID,
      attachments: { [TAKE_ID]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000 } },
    })

  it("keeps the blade toggle and has no cut-at-the-playhead button", () => {
    render(
      <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={[takeCell()]} onRetimeSubtitle={() => {}} onCutTargets={vi.fn()} />,
    )
    expect(screen.getByTestId("tl-blade-toggle")).toBeInTheDocument()
    expect(screen.queryByTestId("tl-cut-at-playhead")).toBeNull()
  })

  // Sam (2026-10-14): "S should only split AT PLAYHEAD and only ON A SELECTED
  // TAKE." 38 px/s at the default zoom; the take sits at 10-14 s.
  const renderSplit = (onCutTargets = vi.fn(), onSeekToTime = vi.fn()) => {
    render(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={[takeCell()]}
        onRetimeSubtitle={() => {}} onCutTargets={onCutTargets} onSeekToTime={onSeekToTime}
      />,
    )
    const playheadTo = (sec: number) => fireEvent.click(screen.getByTestId("tl-ruler"), { clientX: sec * 38 })
    return { onCutTargets, onSeekToTime, playheadTo, chip: () => screen.getByTestId("tl-target-m2") }
  }

  it("S splits the selected take at the playhead", () => {
    const { onCutTargets, playheadTo, chip } = renderSplit()
    playheadTo(12)
    fireEvent.click(chip())
    expect(chip().className).toContain("ring-2 ring-sky-500")
    fireEvent.keyDown(window, { key: "s" })
    expect(onCutTargets).toHaveBeenCalledTimes(1)
    const [cuts] = onCutTargets.mock.calls[0]
    expect(cuts).toHaveLength(1)
    expect(cuts[0]).toMatchObject({ cellId: "m2", audioId: TAKE_ID })
    expect(cuts[0].atMs).toBeGreaterThan(1900)
    expect(cuts[0].atMs).toBeLessThan(2100)
  })

  // AQU-2703: one key changed the file with nothing on screen to say so.
  it("S says the take was split, and its Undo undoes the step", async () => {
    const add = vi.spyOn(toast, "add")
    const { playheadTo, chip } = renderSplit()
    playheadTo(12)
    fireEvent.click(chip())
    fireEvent.keyDown(window, { key: "s" })
    expect(add).toHaveBeenCalledWith(expect.objectContaining({
      id: "shortcut-cue:timeline-split",
      title: "Take split at the playhead",
      description: expect.stringMatching(/^(⌘Z|Ctrl\+Z) to undo$/),
    }))
    const undo = vi.spyOn(history, "undoLast").mockResolvedValue(null)
    const action = add.mock.calls[0][0].actionProps as { children: string; onClick: () => void }
    expect(action.children).toBe("Undo")
    action.onClick()
    expect(undo).toHaveBeenCalledTimes(1)
    add.mockRestore()
    undo.mockRestore()
  })

  // AQU-2703: B turned the Blade on with only a small toolbar button to show it.
  it("while the Blade is on a chip over the timeline says so, and turns it off", () => {
    vi.useFakeTimers()
    try {
      render(
        <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={[takeCell()]} onRetimeSubtitle={() => {}} onCutTargets={vi.fn()} />,
      )
      expect(screen.queryByTestId("tl-blade-cue")).toBeNull()

      // From the key.
      fireEvent.keyDown(window, { key: "b" })
      const cue = screen.getByTestId("tl-blade-cue")
      expect(cue).toHaveAttribute("data-state", "on")
      expect(cue).toHaveTextContent("Blade on — click a take to cut it")
      expect(cue).toHaveTextContent("B or Esc")

      // Off from the chip's own button: a moment of "Blade off", then gone.
      fireEvent.click(screen.getByRole("button", { name: "Turn the Blade off" }))
      expect(screen.getByTestId("tl-blade-toggle")).toHaveAttribute("aria-pressed", "false")
      expect(screen.getByTestId("tl-blade-cue")).toHaveAttribute("data-state", "off")
      expect(screen.getByTestId("tl-blade-cue")).toHaveTextContent("Blade off")
      act(() => { vi.advanceTimersByTime(2000) })
      expect(screen.queryByTestId("tl-blade-cue")).toBeNull()

      // From the toolbar button: the same chip. Esc turns it off.
      fireEvent.click(screen.getByTestId("tl-blade-toggle"))
      expect(screen.getByTestId("tl-blade-cue")).toHaveAttribute("data-state", "on")
      fireEvent.keyDown(window, { key: "Escape" })
      expect(screen.getByTestId("tl-blade-cue")).toHaveAttribute("data-state", "off")
    } finally {
      vi.useRealTimers()
    }
  })

  it("clicking a take leaves the playhead where it is; double-clicking jumps to the line", () => {
    const { onSeekToTime, playheadTo, chip } = renderSplit()
    playheadTo(12)
    expect(onSeekToTime).toHaveBeenCalledTimes(1)
    fireEvent.click(chip())
    expect(onSeekToTime).toHaveBeenCalledTimes(1)
    fireEvent.doubleClick(chip())
    expect(onSeekToTime).toHaveBeenCalledTimes(2)
    expect(onSeekToTime.mock.calls[1][0]).toBeCloseTo(10)
  })

  it("S never splits at the mouse: with no take selected it does nothing", () => {
    const { onCutTargets, playheadTo, chip } = renderSplit()
    playheadTo(12)
    // 2 s into the take (the test DOM lays the chip at x = 0).
    fireEvent.pointerMove(chip(), { clientX: 2 * 38 })
    fireEvent.keyDown(window, { key: "s" })
    expect(onCutTargets).not.toHaveBeenCalled()
  })

  it("S does nothing while the playhead is off the selected take", () => {
    const { onCutTargets, playheadTo, chip } = renderSplit()
    playheadTo(2)
    fireEvent.click(chip())
    fireEvent.keyDown(window, { key: "s" })
    expect(onCutTargets).not.toHaveBeenCalled()
  })

  it("a click on the line's card drops the selected take", () => {
    const { onCutTargets, playheadTo, chip } = renderSplit()
    fireEvent.click(chip())
    fireEvent.click(screen.getByTestId("tl-card-m2"))
    playheadTo(12)
    expect(chip().className).not.toContain("ring-2")
    fireEvent.keyDown(window, { key: "s" })
    expect(onCutTargets).not.toHaveBeenCalled()
  })

  // AQU-2213: an audio Bible book has no times of its own, so it can only
  // follow its recordings — and the blade was held back in that mode, which
  // left a whole class of file unable to split a take at all. Splitting is
  // offered on every file, whichever clock it follows.
  it("offers the blade, and splits, on a file following its recordings (AQU-2213)", () => {
    const BOOK_TAKE = "audio-b1-1700000000-take.webm"
    const onCutTargets = vi.fn()
    renderWithTooltips(
      <TimelineEditor
        fileId="bk" coreMediaUrl={null} editable onRetimeSubtitle={() => {}} timingMode="audioFirst"
        onCutTargets={onCutTargets}
        cells={[
          cell({
            id: "b1", medium: "text", original: "In the days when the judges ruled.",
            selectedAudioId: BOOK_TAKE,
            attachments: { [BOOK_TAKE]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000 } },
          }),
          cell({ id: "b2", medium: "text", original: "There was a famine in the land." }),
        ]}
      />,
    )
    expect(screen.getByTestId("tl-blade-toggle")).not.toBeDisabled()
    // The verse's take fills its slot from 0 s; the playhead lands 2 s in.
    fireEvent.click(screen.getByTestId("tl-ruler"), { clientX: 2 * 38 })
    fireEvent.click(screen.getByTestId("tl-target-b1"))
    fireEvent.keyDown(window, { key: "s" })
    expect(onCutTargets).toHaveBeenCalledTimes(1)
    const [cuts] = onCutTargets.mock.calls[0]
    expect(cuts).toHaveLength(1)
    expect(cuts[0]).toMatchObject({ cellId: "b1", audioId: BOOK_TAKE })
    expect(cuts[0].atMs).toBeGreaterThan(1900)
    expect(cuts[0].atMs).toBeLessThan(2100)
  })
})

// AQU-2585: below Contributor a take cannot be split (cell.audio.cut), and
// the S key and the blade say so the way the take menu does, instead of
// cutting a take that springs back with an error only in the browser log.
// S and B show the reason in the app's error toast; the blade button is
// greyed with the reason behind a click; the corner ⋯'s blade item keeps its
// name with the reason behind its (i).
describe("TimelineEditor — splitting refused below Contributor (AQU-2585)", () => {
  beforeEach(() => { topOwner.value = 1 })
  afterEach(() => { vi.restoreAllMocks() })
  const REASON = "Viewers cannot perform this action — you need at least Contributor access."
  const TAKE_ID = "audio-m2-1700000000-take.wav"
  const takeCell = () =>
    cell({
      id: "m2", original: "Two", medium: "media", startTime: 10, endTime: 20,
      selectedAudioId: TAKE_ID,
      attachments: { [TAKE_ID]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000 } },
    })
  const renderRefused = (refusals: { split?: string } = { split: REASON }) => {
    const onCutTargets = vi.fn()
    renderWithTooltips(
      <TimelineEditor
        fileId="f1" coreMediaUrl={null} editable cells={[takeCell()]}
        onRetimeSubtitle={() => {}} onCutTargets={onCutTargets} takeMenuRefusals={refusals}
      />,
    )
    const playheadTo = (sec: number) => fireEvent.click(screen.getByTestId("tl-ruler"), { clientX: sec * 38 })
    return { onCutTargets, playheadTo, chip: () => screen.getByTestId("tl-target-m2") }
  }

  it("S does not split a selected take under the playhead, and says why in the error toast", () => {
    const added = vi.spyOn(toast, "add")
    const { onCutTargets, playheadTo, chip } = renderRefused()
    playheadTo(12)
    fireEvent.click(chip())
    fireEvent.keyDown(window, { key: "s" })
    expect(onCutTargets).not.toHaveBeenCalled()
    expect(added).toHaveBeenCalledWith({ type: "error", title: REASON })
  })

  it("S with nothing to split stays silent, as it is for everyone", () => {
    const added = vi.spyOn(toast, "add")
    const { onCutTargets } = renderRefused()
    fireEvent.keyDown(window, { key: "s" })
    expect(onCutTargets).not.toHaveBeenCalled()
    expect(added).not.toHaveBeenCalled()
  })

  it("B does not turn the blade on, and says why in the error toast", () => {
    const added = vi.spyOn(toast, "add")
    renderRefused()
    fireEvent.keyDown(window, { key: "b" })
    expect(screen.getByTestId("tl-blade-toggle")).toHaveAttribute("aria-pressed", "false")
    expect(added).toHaveBeenCalledWith({ type: "error", title: REASON })
  })

  it("greys the blade button, with the reason behind a click", async () => {
    renderRefused()
    const blade = screen.getByTestId("tl-blade-toggle")
    expect(blade).toBeDisabled()
    await expectDisabledNote(blade, REASON)
  })

  it("still offers Split here in the take's menu, greyed, with the reason behind its (i)", async () => {
    const { chip } = renderRefused()
    fireEvent.pointerDown(chip(), { button: 2, clientX: 80, pointerId: 1 })
    fireEvent.contextMenu(chip(), { button: 2, clientX: 80 })
    const split = await screen.findByTestId("tl-take-menu-split")
    expect(split.getAttribute("aria-disabled") === "true" || split.hasAttribute("data-disabled")).toBe(true)
    expect(split).toHaveAccessibleDescription(REASON)
    expect(screen.getByTestId("tl-take-menu-split-info")).toBeInTheDocument()
  })

  it("in the media view, the corner ⋯'s blade keeps its name, greyed, with the reason behind its (i)", async () => {
    renderWithTooltips(
      <>
        <MediaTopBar afterTools={<span />} trailing={<span />} />
        <TimelineEditor
          fileId="f1" coreMediaUrl={null} editable cells={[takeCell()]}
          onRetimeSubtitle={() => {}} onHistoryResult={vi.fn()} onCutTargets={vi.fn()}
          takeMenuRefusals={{ split: REASON }}
        />
      </>,
    )
    const item = inTimelineSettings(() => screen.getByTestId("tl-menu-blade"))
    expect(item).toHaveAttribute("aria-disabled", "true")
    expect(item).toHaveAccessibleName("Blade: cut a take where you click")
    expect(item).toHaveAccessibleDescription(REASON)
    const text = screen.getByTestId("tl-menu-blade-reason")
    expect(text).toHaveAttribute("data-open", "false")
    await userEvent.click(within(screen.getByTestId("tl-menu-blade-info")).getByRole("button"))
    expect(text).toHaveAttribute("data-open", "true")
    expect(text).toHaveTextContent(REASON)
  })

  it("someone who may split sees no change: B turns the blade on and nothing is said", () => {
    const added = vi.spyOn(toast, "add")
    renderRefused({})
    const blade = screen.getByTestId("tl-blade-toggle")
    expect(blade).not.toBeDisabled()
    fireEvent.keyDown(window, { key: "b" })
    expect(blade).toHaveAttribute("aria-pressed", "true")
    expect(added).not.toHaveBeenCalled()
  })
})

// AQU-2341 (review, Nov 9): the expanded search results are drawn over the
// whole media view, and the timeline stays mounted underneath. Its keys are
// heard on the window, so they kept working out of sight: Space on a blank
// spot in the results started playback, and S cut the selected take unseen.
describe("TimelineEditor — under the expanded search results (AQU-2341)", () => {
  beforeEach(() => { topOwner.value = 1 })
  const TAKE_ID = "audio-m2-1700000000-take.wav"
  const takeCell = () =>
    cell({
      id: "m2", original: "Two", medium: "media", startTime: 10, endTime: 20,
      selectedAudioId: TAKE_ID,
      attachments: { [TAKE_ID]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4000 } },
    })
  const view = (covered: boolean, on: { onTogglePlay: () => void; onSeekToTime: () => void; onCutTargets: () => void }) => (
    <TimelineEditor
      fileId="f1" coreMediaUrl={null} editable cells={[takeCell()]} covered={covered}
      onRetimeSubtitle={() => {}} {...on}
    />
  )
  /** The playhead 2 s into the take, and the take selected: S would cut it. */
  const readyToCut = () => {
    fireEvent.click(screen.getByTestId("tl-ruler"), { clientX: 12 * 38 })
    fireEvent.click(screen.getByTestId("tl-target-m2"))
  }

  it("Space and ⌘Enter do not reach the covered timeline, and do again once it is back in view", () => {
    const on = { onTogglePlay: vi.fn(), onSeekToTime: vi.fn(), onCutTargets: vi.fn() }
    const { rerender } = render(view(true, on))
    fireEvent.keyDown(document.body, { key: " " })
    expect(on.onTogglePlay).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: "Enter", metaKey: true })
    expect(on.onSeekToTime).not.toHaveBeenCalled()

    rerender(view(false, on))
    fireEvent.keyDown(document.body, { key: " " })
    expect(on.onTogglePlay).toHaveBeenCalledTimes(1)
  })

  it("S does not cut the selected take, and B does not arm the blade, while covered", () => {
    const on = { onTogglePlay: vi.fn(), onSeekToTime: vi.fn(), onCutTargets: vi.fn() }
    const { rerender } = render(view(false, on))
    readyToCut()

    rerender(view(true, on))
    fireEvent.keyDown(window, { key: "s" })
    expect(on.onCutTargets).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: "b" })
    expect(screen.getByTestId("tl-blade-toggle")).toHaveAttribute("aria-pressed", "false")

    rerender(view(false, on))
    fireEvent.keyDown(window, { key: "s" })
    expect(on.onCutTargets).toHaveBeenCalledTimes(1)
  })
})

// AQU-2499 (review, Nov 9): once the take menu named the take right-clicked,
// Change voice on a music or effects layer's clip would have sent the music
// through the voice converter. A layer's clips are not a line's voice.
describe("TimelineEditor — Change voice and a layer's clips (AQU-2499)", () => {
  beforeEach(() => { topOwner.value = 1 })
  const VOICE = "audio-l1-1700000000-boaz.wav"
  const MUSIC = "audio-l1-1700000001-music.wav"
  const tracks = deriveTracksForFile({
    trackOverrides: {
      boaz: { kind: "audio", name: "Boaz", order: 5 },
      music: { kind: "audio", name: "Music", order: 6, setsLineLengths: false },
    },
  })
  const line = cell({
    id: "l1", original: "One", translated: "Uno", startTime: 0, endTime: 5,
    selectedBySlot: { boaz: VOICE, music: MUSIC },
    attachments: {
      [VOICE]: { type: "audio", url: `frontier-audio://${VOICE}`, slot: "boaz", durationMs: 3000 },
      [MUSIC]: { type: "audio", url: `frontier-audio://${MUSIC}`, slot: "music", durationMs: 3000 },
    },
  } as unknown as Partial<CellData>)
  const renderBoth = () => render(
    <TimelineEditor
      fileId="f1" coreMediaUrl={null} editable cells={[line]} onRetimeSubtitle={() => {}}
      tracks={tracks} onRemoveTake={vi.fn()}
      onChangeVoice={vi.fn()} changeVoiceStateFor={() => ({ voiceName: "Narrator", blocker: null })}
    />,
  )
  const rightClickOn = (trackId: string) => {
    const chip = within(screen.getByTestId(`tl-target-lane-${trackId}`)).getByTestId("tl-target-l1")
    fireEvent.pointerDown(chip, { button: 2, clientX: 20, pointerId: 1 })
    fireEvent.contextMenu(chip, { button: 2, clientX: 20 })
  }

  it("leaves Change voice out of a layer clip's menu", async () => {
    renderBoth()
    rightClickOn("music")
    await screen.findByTestId("tl-take-menu-delete")
    expect(screen.queryByTestId("tl-take-menu-change-voice")).toBeNull()
  })

  it("still offers it on an added voice track's take", async () => {
    renderBoth()
    rightClickOn("boaz")
    expect(await screen.findByTestId("tl-take-menu-change-voice")).toBeInTheDocument()
  })
})

// AQU-1684 (Sam's decision): each person hides lanes on their own screen, per
// file, stored on the device like folder collapse. A lane never vanishes
// without trace — "Hidden tracks (N)" lists it to show again — and one that is
// recording or being dragged may not be hidden.
describe("TimelineEditor — hiding tracks (AQU-1684)", () => {
  beforeEach(() => {
    topOwner.value = 1
    localStorage.clear()
  })

  const rowCells = [cell({ id: "m1", original: "One", medium: "media", startTime: 0, endTime: 10 })]
  const gutter = () => screen.getByTestId("tl-scroll").previousElementSibling as HTMLElement
  const names = () =>
    Array.from(gutter().querySelectorAll("span.font-semibold")).map((el) => el.textContent)
  const lanes = () =>
    screen.getByTestId("tl-scroll").querySelectorAll('[data-testid="tl-lane"],[data-testid^="tl-target-lane"],[data-testid="tl-source-regions"]').length
  const editor = (props: Record<string, unknown> = {}) => (
    <TimelineEditor fileId="f1" coreMediaUrl={null} editable cells={rowCells} onRetimeSubtitle={() => {}} {...props} />
  )
  /** Right-click a track's row and pick Hide. */
  const hide = (trackId: string) => {
    fireEvent.contextMenu(screen.getByTestId(`tl-track-menu-${trackId}`))
    fireEvent.click(screen.getByText("Hide track"))
  }

  it("hides a lane from the gutter and the lanes, and lists it to show again", async () => {
    render(editor())
    const before = lanes()
    expect(screen.queryByTestId("tl-hidden-tracks")).toBeNull()
    hide("source-audio")
    expect(names()).toEqual(["Source text", "Target audio"])
    expect(lanes()).toBe(before - 1)
    const menu = screen.getByTestId("tl-hidden-tracks")
    expect(menu).toHaveTextContent("Hidden tracks (1)")
    fireEvent.click(menu)
    fireEvent.click(await screen.findByTestId("tl-show-track-source-audio"))
    expect(names()).toEqual(["Source text", "Source audio", "Target audio"])
    expect(lanes()).toBe(before)
    expect(screen.queryByTestId("tl-hidden-tracks")).toBeNull()
  })

  it("is this person's, per file, kept on this device", () => {
    const { unmount } = render(editor())
    hide("target-audio")
    expect(localStorage.getItem("aquilla:tlTracksHidden:f1")).toBe(JSON.stringify(["target-audio"]))
    unmount()
    const again = render(editor())
    expect(names()).toEqual(["Source text", "Source audio"])
    again.unmount()
    render(editor({ fileId: "f2" }))
    expect(names()).toEqual(["Source text", "Source audio", "Target audio"])
  })

  it("shows them all again at once", async () => {
    render(editor())
    hide("source-audio")
    hide("target-audio")
    fireEvent.click(screen.getByTestId("tl-hidden-tracks"))
    expect(screen.getByTestId("tl-hidden-tracks")).toHaveTextContent("Hidden tracks (2)")
    fireEvent.click(await screen.findByTestId("tl-show-all-tracks"))
    expect(names()).toEqual(["Source text", "Source audio", "Target audio"])
  })

  it("will not hide the track the recorder is taking into", () => {
    render(editor({ recordingSlot: "recording" }))
    fireEvent.contextMenu(screen.getByTestId("tl-track-menu-target-audio"))
    const item = screen.getByTestId("tl-track-hide")
    expect(item).toHaveAttribute("data-disabled")
    fireEvent.click(item)
    expect(names()).toEqual(["Source text", "Source audio", "Target audio"])
  })

  it("will not hide a lane while a drag is under way in it", () => {
    render(editor())
    const lane = screen.getByTestId("tl-scroll").querySelector('[data-testid^="tl-target-lane"]') as HTMLElement
    fireEvent.pointerDown(lane, { button: 0 })
    fireEvent.contextMenu(screen.getByTestId("tl-track-menu-target-audio"))
    expect(screen.getByTestId("tl-track-hide")).toHaveAttribute("data-disabled")
    fireEvent.pointerUp(window)
  })
})

// Canvas board 55, option E (Sam, Oct 28): the media view's top bar in two
// groups. Left: Sources (an icon, the film first in it), Timing (no label, no
// length, no (i)), a thin divider, Check, then History. Add track is the + in
// the timeline's corner; undo, redo and the blade live in the corner's ⋯.
describe("TimelineEditor — the media view's top bar (board 55, option E)", () => {
  beforeEach(() => { topOwner.value = 1 })
  const drawBar = (over: Record<string, unknown> = {}) => {
    const film = { name: "a.mp4", showing: true, onHide: vi.fn(), onShow: vi.fn() }
    const onLink = vi.fn()
    renderWithTooltips(
      <>
        <MediaTopBar afterTools={<span data-testid="history-stub" />} trailing={<span data-testid="trailing-stub" />} />
        <TimelineEditor
          fileId="f1" coreMediaUrl="https://cdn.test/a.mp4" editable timingMode="dubbing"
          cells={[cell({ id: "d1", medium: "media", startTime: 0, endTime: 2, original: "Hello" })]}
          onRetimeSubtitle={() => {}} onChangeTimingMode={vi.fn()}
          onRequestLinkVideo={onLink} canLinkVideo film={film}
          onRequestImportAudioVtt={vi.fn()} canImportAudioVtt
          onReorderTrack={vi.fn()} onRenameTrack={vi.fn()}
          trackEditing={{ onAdd: vi.fn(() => "t"), onLeaveFolder: vi.fn(), onMoveToScope: vi.fn(), onCreateFolderFrom: vi.fn(() => "f"), onDelete: vi.fn() }}
          onHistoryResult={vi.fn()} onCutTargets={vi.fn()}
          {...over}
        />
      </>,
    )
    return { film, onLink }
  }

  it("lays the left side out as Sources, Timing, a divider, then History — nothing else", async () => {
    drawBar()
    const bar = screen.getByTestId("media-top-bar")
    await waitFor(() => expect(within(bar).getByTestId("tl-sources-menu")).toBeInTheDocument())
    const ids = [...bar.querySelectorAll("[data-testid]")].map((el) => el.getAttribute("data-testid"))
    const at = (id: string) => ids.indexOf(id)
    for (const id of ["tl-sources-menu", "tl-timing-mode", "tl-tools-divider", "history-stub", "trailing-stub"]) {
      expect(at(id), id).toBeGreaterThanOrEqual(0)
    }
    expect(at("tl-sources-menu")).toBeLessThan(at("tl-timing-mode"))
    expect(at("tl-timing-mode")).toBeLessThan(at("tl-tools-divider"))
    expect(at("tl-tools-divider")).toBeLessThan(at("history-stub"))
    // Timing has no label, no length and no (i) in the bar.
    expect(bar.textContent).not.toMatch(/Timing:|long/)
    expect(within(bar).queryByTestId("tl-timing-length")).toBeNull()
    expect(within(bar).queryByTestId("tl-timing-mode-info")).toBeNull()
    // Add track and the editing tools are not in the bar…
    for (const id of ["tl-add-track", "tl-undo", "tl-redo", "tl-blade-toggle", "top-film"]) {
      expect(within(bar).queryByTestId(id), id).toBeNull()
    }
    // …Add track is the + in the timeline's corner, undo in its ⋯.
    expect(within(screen.getByTestId("tl-corner")).getByTestId("tl-add-track")).toBeInTheDocument()
    expect(inTimelineSettings(() => screen.getByTestId("tl-menu-undo"))).toBeInTheDocument()
  })

  it("draws Sources as its icon alone, called 'Sources' on hover and to screen readers, the film first in its menu", async () => {
    const { film, onLink } = drawBar()
    const sources = await screen.findByTestId("tl-sources-menu")
    expect(sources.textContent).toBe("")
    expect(sources.querySelectorAll("svg")).toHaveLength(1)
    // D#24: one name everywhere, the same as the menu's own heading.
    expect(sources).toHaveAccessibleName("Sources")
    await expectTooltip(sources, /^Sources$/)
    fireEvent.click(sources)
    const menu = await screen.findByRole("menu")
    const text = menu.textContent ?? ""
    // The film (its name, Change, Hide), then the other sources.
    const order = ["a.mp4", "Change", "Hide film", "Sources", "Source cues"].map((word) => text.indexOf(word))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    fireEvent.click(within(menu).getByTestId("top-film-hide"))
    expect(film.onHide).toHaveBeenCalled()
    fireEvent.click(sources)
    fireEvent.click(within(await screen.findByRole("menu")).getByTestId("top-film-change"))
    expect(onLink).toHaveBeenCalled()
  })

  // AQU-1758 (Sam, Oct 29): with "Show the film and sources tools" off, a file
  // that already has a film keeps it within reach: Sources still shows on it,
  // holding its film and nothing else.
  it("with the film and sources setting off, a file with a film keeps Sources, with its film in it and nothing else", async () => {
    const { film, onLink } = drawBar({ showSources: false })
    const sources = await screen.findByTestId("tl-sources-menu")
    fireEvent.click(sources)
    const menu = await screen.findByRole("menu")
    const text = menu.textContent ?? ""
    expect(text).toContain("a.mp4")
    expect(within(menu).getByTestId("top-film-change")).toBeInTheDocument()
    expect(within(menu).getByTestId("top-film-hide")).toBeInTheDocument()
    // The other sources, and their heading, stay behind the setting.
    expect(text).not.toMatch(/Source cues/)
    expect(text).not.toMatch(/^Sources|Sources$/m)
    fireEvent.click(within(menu).getByTestId("top-film-hide"))
    expect(film.onHide).toHaveBeenCalled()
    fireEvent.click(sources)
    fireEvent.click(within(await screen.findByRole("menu")).getByTestId("top-film-change"))
    expect(onLink).toHaveBeenCalled()
  })

  // AQU-2575: a hidden film comes back with "Show film", the twin of "Hide film".
  it("offers Show film while the film is hidden", async () => {
    const film = { name: "a.mp4", hiddenByTiming: false, showing: false, onHide: vi.fn(), onShow: vi.fn() }
    drawBar({ film })
    fireEvent.click(await screen.findByTestId("tl-sources-menu"))
    const menu = await screen.findByRole("menu")
    const show = within(menu).getByTestId("top-film-show")
    expect(show).toHaveTextContent(/^Show film$/)
    expect(menu.textContent ?? "").not.toMatch(/\b(un)?fold(s|ed|ing)?\b/i)
    fireEvent.click(show)
    expect(film.onShow).toHaveBeenCalled()
  })

  it("with the setting off, a file without a film has no Sources at all, as before", async () => {
    drawBar({ showSources: false, coreMediaUrl: null, film: undefined })
    await waitFor(() => expect(screen.getByTestId("tl-timing-mode")).toBeInTheDocument())
    expect(screen.queryByTestId("tl-sources-menu")).toBeNull()
  })

  it("puts the note about stand-in lines at the foot of the Timing menu", async () => {
    renderWithTooltips(
      <TimelineEditor
        fileId="bk" coreMediaUrl={null} editable timingMode="audioFirst" onChangeTimingMode={vi.fn()}
        cells={[cell({ id: "b1", medium: "text", original: "In the days when the judges ruled." })]}
        onRetimeSubtitle={() => {}}
      />,
    )
    expect(screen.queryByTestId("tl-stand-in-info")).toBeNull()
    fireEvent.click(screen.getByTestId("tl-timing-mode-trigger"))
    // It opens in place, under its line, on a click, not on a hover.
    const standIn = await screen.findByTestId("tl-stand-in-info")
    const standInText = screen.getByTestId("tl-stand-in-info-text")
    expect(standInText).toHaveAttribute("data-open", "false")
    await userEvent.setup().hover(standIn)
    expect(screen.queryByRole("tooltip")).toBeNull()
    fireEvent.click(standIn)
    expect(standInText).toHaveAttribute("data-open", "true")
    expect(standInText).toHaveTextContent(/at a stand-in length worked out from its text/)
  })
})

// AQU-2253 (board 56): the film is a row pinned at the very top of the tracks,
// in both timings, whenever a film is linked — one strip from 0:00 to its end
// on its own clock.
describe("TimelineEditor — the film track", () => {
  const FILM = "http://127.0.0.1:5540/showcase-film.webm"
  const film = { name: "showcase-film.webm", showing: true, onHide: vi.fn(), onShow: vi.fn() }
  // Episode 1.vtt's first two cues; the first has a 3.1 s take.
  const takeId = "audio-e1-1700000000-take.webm"
  const cues = [
    cell({
      id: "e1", medium: "text", startTime: 0.5, endTime: 4, original: "Simon, where are you going?",
      selectedAudioId: takeId,
      attachments: { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: 3_100 } },
    } as unknown as Partial<CellData>),
    cell({ id: "e2", medium: "text", startTime: 4.6, endTime: 8.8, original: "To the shore." }),
  ]
  const draw = (mode: "dubbing" | "audioFirst", over: Record<string, unknown> = {}) =>
    renderWithTooltips(
      <TimelineEditor
        fileId="ep1" coreMediaUrl={FILM} film={film} editable cells={cues} timingMode={mode}
        tracks={deriveTracksForFile(null, { isSubtitleImport: true, hasMediaCells: false, hasAudioCues: false })}
        onRetimeSubtitle={() => {}}
        {...over}
      />,
    )
  const gutter = () => screen.getByTestId("tl-scroll").previousElementSibling!

  beforeEach(() => {
    topOwner.value = 1
    resetVideoDurationsForTests()
    setVideoDurationSec(FILM, 27.08)
  })

  it.each(["dubbing", "audioFirst"] as const)("is the first row in %s, headed Film and the film's name", (mode) => {
    draw(mode)
    const names = Array.from(gutter().querySelectorAll("span.font-semibold")).map((el) => el.textContent)
    expect(names[0]).toBe("Film")
    expect(screen.getByTestId("tl-film-track-label")).toHaveTextContent("showcase-film.webm")
    // …and its lane is the first under the ruler, holding one strip from 0:00.
    const lanes = screen.getByTestId("tl-scroll").firstElementChild!
    const firstLane = Array.from(lanes.children).find((el) => el.getAttribute("data-testid") !== "tl-ruler")
    expect(firstLane).toBe(screen.getByTestId("tl-film-lane"))
    expect(screen.getByTestId("tl-film-strip").style.left).toBe("0px")
  })

  // Merged onto dev's horizontal list (Nov 14): once the column is measured the
  // lanes are drawn in 2048 px columns, each placed from its own start. The
  // film's lane is drawn in every column, so its strip must be too: a strip at
  // `left: 0` in every column repeats the film's opening at each column's
  // edge. And the frames are fetched once, not once per column.
  it("in the measured timeline, each column's copy of the strip sits on 0:00, and there is one frame grabber", async () => {
    setVideoDurationSec(FILM, 600)
    const isColumn = (el: Element) => el.getAttribute("data-testid") === "tl-scroll"
    const orig = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth")!
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get(this: HTMLElement) { return isColumn(this) ? 900 : orig.get!.call(this) },
    })
    try {
      draw("dubbing")
      await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
      const columns = [...document.querySelectorAll<HTMLElement>("[data-tl-slice]")]
      expect(columns.length).toBeGreaterThan(1)
      for (const column of columns) {
        const startPx = Number(column.getAttribute("data-tl-slice")) * 2048
        const strip = column.querySelector<HTMLElement>("[data-testid='tl-film-strip']")!
        expect(column.firstElementChild).toBe(strip.closest("[data-testid='tl-film-lane']"))
        expect(startPx + parseFloat(strip.style.left)).toBe(0)
      }
      expect(screen.getAllByTestId("tl-film-grabber")).toHaveLength(1)
    } finally {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", orig)
    }
  })

  it("following the recordings it does not adjust to the lines: the same strip in both timings", () => {
    const { unmount } = draw("dubbing")
    const width = screen.getByTestId("tl-film-strip").style.width
    unmount()
    draw("audioFirst")
    expect(screen.getByTestId("tl-film-strip").style.width).toBe(width)
  })

  it("the timeline reaches the film's end even when the lines end sooner", () => {
    draw("audioFirst")
    const content = screen.getByTestId("tl-scroll").firstElementChild as HTMLElement
    const strip = screen.getByTestId("tl-film-strip")
    expect(parseFloat(content.style.width)).toBeGreaterThanOrEqual(parseFloat(strip.style.width))
  })

  // Since AQU-2664 the film's sound switch is the M | S pair every audio row has.
  it("is never a track you can drag, rename or open a menu on; its only buttons mute and solo the film", () => {
    draw("dubbing", { onReorderTrack: vi.fn(), onRenameTrack: vi.fn() })
    const label = screen.getByTestId("tl-film-track-label")
    expect(label).not.toHaveAttribute("data-tl-track-row")
    expect(label).not.toHaveAttribute("role", "listitem")
    const buttons = within(label).queryAllByRole("button")
    expect(buttons).toHaveLength(2)
    expect(buttons[0]).toHaveAccessibleName(/mute the film's own sound/i)
    expect(buttons[1]).toHaveAccessibleName(/solo the film's own sound/i)
  })

  // Sam, Oct 29: the film's own sound lives with the film. Its mute is on the
  // film's row, and no Source audio row stands in for it.
  it("has no Source audio row standing in for the film's sound", () => {
    draw("dubbing", {
      tracks: deriveTracksForFile(null, {
        isSubtitleImport: true, hasMediaCells: false, hasAudioCues: false, hasLinkedFilm: true,
      }),
    })
    const names = Array.from(gutter().querySelectorAll("span.font-semibold")).map((el) => el.textContent)
    expect(names).not.toContain("Source audio")
  })

  it("no film, no film row", () => {
    draw("dubbing", { coreMediaUrl: null, film: undefined })
    expect(screen.queryByTestId("tl-film-track-label")).toBeNull()
    expect(screen.queryByTestId("tl-film-lane")).toBeNull()
  })
})

// AQU-2253 (Sam, Oct 30): a film IMPORTED through the importer is stored once,
// as the film and as every line's recording. Its sound is its Source audio
// row, cut into source cues as on dev, and its picture is cut along the same
// cues: end to end following the source, each line's piece in its line's slot
// following the recordings.
describe("TimelineEditor — an imported film is cut along its source cues", () => {
  const UPLOAD = "frontier-audio://ep9/audio-ep9-1690000000-film.webm"
  const SOURCE_ID = "audio-ep9-1690000000-film.webm"
  const film = { name: "Imported film.webm", showing: true, onHide: vi.fn(), onShow: vi.fn() }
  const line = (id: string, start: number, end: number, takeSec?: number) => {
    const takeId = `audio-${id}-1700000000-take.webm`
    return cell({
      id, fileId: "ep9", medium: "media", startTime: start, endTime: end, original: `Line ${id}`,
      ...(takeSec != null ? { selectedAudioId: takeId } : {}),
      attachments: {
        [SOURCE_ID]: { type: "audio", url: UPLOAD, trimStartMs: start * 1000, trimEndMs: end * 1000, durationMs: 27_080 },
        ...(takeSec != null ? { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: takeSec * 1000 } } : {}),
      },
    } as unknown as Partial<CellData>)
  }
  // An exact fit, a dub 1.8 s longer than its line, and one 2.3 s shorter.
  const lines = [line("a", 0.5, 4.0, 3.5), line("b", 4.6, 8.8, 6.0), line("c", 9.2, 13.5, 2.0)]
  const draw = (mode: "dubbing" | "audioFirst", over: Record<string, unknown> = {}) =>
    renderWithTooltips(
      <TimelineEditor
        fileId="ep9" coreMediaUrl={UPLOAD} film={film} editable cells={lines} timingMode={mode}
        tracks={deriveTracksForFile(null, { isSubtitleImport: false, hasMediaCells: true, hasAudioCues: false, hasSourceAudio: true })}
        onRetimeSubtitle={() => {}}
        {...over}
      />,
    )
  const gutterNames = () =>
    Array.from(screen.getByTestId("tl-scroll").previousElementSibling!.querySelectorAll("span.font-semibold")).map((el) => el.textContent)

  beforeEach(() => {
    topOwner.value = 1
    resetVideoDurationsForTests()
    setVideoDurationSec(UPLOAD, 27.08)
  })

  it.each(["dubbing", "audioFirst"] as const)("keeps its Source audio row, cut into its lines, in %s; the film's row has no mute of its own", (mode) => {
    draw(mode)
    // Nov 8: inside the film's folder, named after the file.
    expect(gutterNames().slice(0, 2)).toEqual(["Imported film.webm", "Film"])
    expect(gutterNames()).toContain("Source audio")
    expect(gutterNames()).not.toContain("Source cues")
    expect(within(screen.getByTestId("tl-film-track-label")).queryByRole("button")).toBeNull()
    expect(screen.getByTestId("tl-mute-source")).toBeInTheDocument()
  })

  it("following the source, its pieces sit end to end: the one strip on the film's clock", () => {
    draw("dubbing")
    expect(screen.getByTestId("tl-film-lane")).toHaveAttribute("data-film-kind", "one-strip")
    expect(screen.queryAllByTestId("tl-film-piece")).toHaveLength(0)
  })

  it("following the recordings, each line's piece of film sits at its line, from its own stretch", () => {
    draw("audioFirst")
    expect(screen.getByTestId("tl-film-lane")).toHaveAttribute("data-film-kind", "imported-pieces")
    const pieces = screen.getAllByTestId("tl-film-piece")
    expect(pieces.map((p) => [p.getAttribute("data-cell-id"), p.getAttribute("data-film-start"), p.getAttribute("data-film-end")])).toEqual([
      ["a", "0.5", "4"],
      ["b", "4.6", "8.8"],
      // Cut where its line ends, exactly where the Source audio is cut.
      ["c", "9.2", "11.2"],
    ])
    // Each piece starts where its line's Source audio card starts.
    const dialogue = screen.getAllByTestId("tl-lane").find((lane) => lane.getAttribute("data-variant") === "dialogue")!
    lines.forEach((l, i) => {
      const card = within(dialogue).getByTestId(`tl-card-${l.id}`)
      expect(parseFloat(pieces[i].style.left)).toBeCloseTo(parseFloat(card.style.left), 0)
    })
  })

  it("a dub longer than its line: its piece holds the last frame until the line ends", () => {
    draw("audioFirst")
    const [a, b, c] = screen.getAllByTestId("tl-film-piece")
    expect(a.querySelector("[data-testid='tl-film-held']")).toBeNull()
    expect(b.querySelector("[data-testid='tl-film-held']")).not.toBeNull()
    expect(c.querySelector("[data-testid='tl-film-held']")).toBeNull()
  })

  it("following the recordings, the timeline ends with its lines, not at the film's own end", () => {
    draw("audioFirst")
    // 3.5 + 6 + 2 = 11.5 s of lines, against a 27 s film.
    const b = screen.getAllByTestId("tl-film-piece")[1]
    const pxPerSec = parseFloat(b.style.left) / 3.5
    const filePx = Number(screen.getByTestId("tl-canvas").getAttribute("data-file-px"))
    expect(filePx / pxPerSec).toBeLessThan(20)
    expect(filePx / pxPerSec).toBeGreaterThanOrEqual(11.5)
  })

  it("a linked film on the same lines stays one strip on its own clock following the recordings", () => {
    draw("audioFirst", { coreMediaUrl: "https://www.youtube.com/watch?v=aqbHRKZ1bVs" })
    expect(screen.getByTestId("tl-film-lane")).toHaveAttribute("data-film-kind", "one-strip")
    expect(screen.queryAllByTestId("tl-film-piece")).toHaveLength(0)
  })
})

// Nov 8 (the film bundle): an imported film's picture, sound and heard lines
// are one folder at the top, named after the file (lib/timeline/film-folder).
// Derived every time, never stored: pinned, nothing to rename or drag.
describe("TimelineEditor — an imported film's folder", () => {
  const UPLOAD = "frontier-audio://ep9/audio-ep9-1690000000-film.webm"
  const SOURCE_ID = "audio-ep9-1690000000-film.webm"
  const film = { name: "Imported film", fileName: "Imported film.webm", showing: true, onHide: vi.fn(), onShow: vi.fn() }
  const line = (id: string, start: number, end: number, takeSec?: number) => {
    const takeId = `audio-${id}-1700000000-take.webm`
    return cell({
      id, fileId: "ep9", medium: "media", startTime: start, endTime: end, original: "Imported film.webm",
      ...(takeSec != null ? { selectedAudioId: takeId } : {}),
      attachments: {
        [SOURCE_ID]: { type: "audio", url: UPLOAD, trimStartMs: start * 1000, trimEndMs: end * 1000, durationMs: 27_080 },
        ...(takeSec != null ? { [takeId]: { type: "audio", url: "frontier-audio://take", durationMs: takeSec * 1000 } } : {}),
      },
    } as unknown as Partial<CellData>)
  }
  const lines = [line("a", 0.5, 4.0, 3.5), line("b", 4.6, 8.8, 6.0), line("c", 9.2, 13.5, 2.0)]
  // The heard lines of its audio cue file, on the film's own clock.
  const heard = [
    cell({ id: "h1", original: "Whoa there", startTime: 1.0, endTime: 2.0 }),
    cell({ id: "h2", original: "Easy now", startTime: 5.0, endTime: 6.0 }),
  ]
  const draw = (mode: "dubbing" | "audioFirst", over: Record<string, unknown> = {}) =>
    renderWithTooltips(
      <TimelineEditor
        fileId="ep9folder" coreMediaUrl={UPLOAD} film={film} editable cells={lines} timingMode={mode}
        tracks={deriveTracksForFile(null, { isSubtitleImport: false, hasMediaCells: true, hasAudioCues: false, hasSourceAudio: true })}
        onRetimeSubtitle={() => {}}
        onReorderTrack={() => {}}
        onRenameTrack={() => {}}
        {...over}
      />,
    )
  const gutterNames = () =>
    Array.from(screen.getByTestId("tl-scroll").previousElementSibling!.querySelectorAll("span.font-semibold")).map((el) => el.textContent)

  beforeEach(() => {
    topOwner.value = 1
    resetVideoDurationsForTests()
    setVideoDurationSec(UPLOAD, 27.08)
    localStorage.removeItem("aquilla:tlFoldersClosed:ep9folder")
  })

  it("holds the film and its Source audio, under the file's name, with Source text outside it", () => {
    draw("dubbing")
    expect(gutterNames()).toEqual(["Imported film.webm", "Film", "Source audio", "Source text", "Target audio"])
    expect(screen.getByTestId("tl-folder-toggle-film-folder")).toHaveAttribute("aria-expanded", "true")
  })

  it("with an audio cue file, the heard lines get their own row inside it, beside the Source audio", () => {
    draw("dubbing", { audioCues: heard })
    expect(gutterNames()).toEqual(["Imported film.webm", "Film", "Source audio", "Source cues", "Source text", "Target audio"])
    // Both rows draw: the film's sound, cut into its lines, and the heard lines.
    expect(screen.getAllByTestId("tl-lane").some((lane) => lane.getAttribute("data-variant") === "dialogue")).toBe(true)
    expect(within(screen.getByTestId("tl-source-regions")).getAllByTestId(/^tl-card-h/)).toHaveLength(2)
    // One switch for the one sound: on the Source audio row, not on the heard lines.
    expect(within(screen.getByTestId("tl-film-folder-source-audio-label")).getByTestId("tl-mute-source")).toBeInTheDocument()
    expect(within(screen.getByTestId("tl-film-folder-cues-label")).queryByRole("button")).toBeNull()
  })

  it("is pinned: no grip, no menu, and its rows are not among the rows a drag moves", () => {
    draw("dubbing", { audioCues: heard })
    for (const id of ["tl-film-folder-label", "tl-film-track-label", "tl-film-folder-source-audio-label", "tl-film-folder-cues-label"]) {
      const row = screen.getByTestId(id)
      expect(row).not.toHaveAttribute("data-tl-track-row")
      expect(within(row).queryByTestId(/^tl-track-grip-/)).toBeNull()
      expect(within(row).queryByTestId(/^tl-track-menu-/)).toBeNull()
    }
    // The rows a drag measures are the tracks below it, Source audio not among them.
    const gutter = screen.getByTestId("tl-scroll").previousElementSibling!
    expect(gutter.querySelectorAll("[data-tl-track-row]")).toHaveLength(2)
  })

  it("folds to one slim row showing the film, and its speaker moves to the heading", () => {
    draw("audioFirst", { audioCues: heard })
    fireEvent.click(screen.getByTestId("tl-folder-toggle-film-folder"))
    expect(gutterNames()).toEqual(["Imported film.webm", "Source text", "Target audio"])
    const band = screen.getByTestId("tl-folder-lane-film-folder")
    expect(band).toHaveAttribute("data-collapsed")
    // The film strip is the summary: its pieces, cut at the lines.
    expect(within(band).getByTestId("tl-film-lane")).toHaveAttribute("data-summary")
    expect(within(band).getAllByTestId("tl-film-piece")).toHaveLength(3)
    expect(screen.queryByTestId("tl-source-regions")).toBeNull()
    expect(within(screen.getByTestId("tl-film-folder-label")).getByTestId("tl-mute-source")).toBeInTheDocument()
    expect(screen.getAllByTestId("tl-mute-source")).toHaveLength(1)
    // Folding is personal, kept for this file.
    expect(localStorage.getItem("aquilla:tlFoldersClosed:ep9folder")).toContain("film-folder")
    fireEvent.click(screen.getByTestId("tl-folder-toggle-film-folder"))
    expect(gutterNames()).toContain("Source cues")
  })

  it("following the recordings, the heard lines move with the film's pieces", () => {
    draw("audioFirst", { audioCues: heard })
    const [a, b] = screen.getAllByTestId("tl-film-piece")
    const lane = screen.getByTestId("tl-source-regions")
    // h1 is the film's 1.0 s, 0.5 s into line a's stretch; h2 is 5.0 s, 0.4 s into line b's.
    const pxPerSec = (parseFloat(b.style.left) - parseFloat(a.style.left)) / 3.5
    const h1 = within(lane).getByTestId("tl-card-h1")
    const h2 = within(lane).getByTestId("tl-card-h2")
    expect(parseFloat(h1.style.left)).toBeCloseTo(parseFloat(a.style.left) + 0.5 * pxPerSec, 0)
    expect(parseFloat(h2.style.left)).toBeCloseTo(parseFloat(b.style.left) + 0.4 * pxPerSec, 0)
  })

  it("a linked film gets no folder", () => {
    draw("dubbing", { coreMediaUrl: "https://www.youtube.com/watch?v=aqbHRKZ1bVs" })
    expect(screen.queryByTestId("tl-film-folder-label")).toBeNull()
    expect(gutterNames()[0]).toBe("Film")
  })

  it("following the recordings, a line nobody has recorded shows its whole stretch of film, never \"cut\"", () => {
    const unrecorded = [line("a", 0.5, 4.0), { ...line("b", 4.6, 8.8), transcription: "Hi." } as CellData]
    draw("audioFirst", { cells: unrecorded })
    expect(screen.getAllByTestId("tl-film-piece")).toHaveLength(2)
    expect(screen.queryAllByTestId("tl-film-cut")).toHaveLength(0)
  })
})

// AQU-2253: with the film pinned as the first row, a timeline scrolled down
// slid "Film" up OVER the corner's "Tracks" — the track names sat one layer
// above the corner they are meant to slide under (the ruler's opposite
// number). The corner is opaque and on top; it draws its own piece of the
// gutter's edge rule, which it now covers.
describe("TimelineEditor — the corner stays above the scrolled track names", () => {
  const z = (el: Element) => Number(/(?:^|\s)z-(\d+)(?:\s|$)/.exec(el.className)?.[1] ?? 0)
  it("paints the corner above the gutter's rows, with its own piece of the edge rule", () => {
    render(
      <TimelineEditor fileId="zc" coreMediaUrl={null} editable onRetimeSubtitle={() => {}}
        cells={[cell({ id: "d1", medium: "media", startTime: 0, endTime: 2, original: "Hello" })]} />,
    )
    const corner = screen.getByTestId("tl-corner").parentElement!
    const rows = corner.nextElementSibling!
    expect(z(corner)).toBeGreaterThan(z(rows))
    // Its piece of the edge rule is AQU-2236's `border-e` on the header, so
    // the corner has one 1px divider, not two.
    expect(corner.classList).toContain("border-e")
  })
})

// AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button.
describe("TimelineEditor — the toolbar's hovers only name its icons", () => {
  // Media redesign, layout: the quality toggle is a row of the timeline's
  // corner ⋯, so its words name it and nothing explains it on hover (no title).
  it("the quality row's words name it, with no explaining hover", () => {
    render(
      <TimelineEditor fileId="q1" coreMediaUrl={null} editable cells={[cell({ id: "c1", startTime: 0, endTime: 2 })]} onRetimeSubtitle={() => {}} />,
    )
    const item = inTimelineSettings(() => screen.getByTestId("tl-quality-toggle"))
    expect(item).toHaveTextContent("Play generated voices at original quality")
    expect(item).not.toHaveAttribute("title")
    expect(item.textContent).not.toMatch(/Toggle for|larger downloads/)
  })

  it("Measure now has no hover; what it does is behind its (i)", async () => {
    renderWithTooltips(
      <TimelineEditor
        fileId="m1" coreMediaUrl={null} editable cells={[cell({ id: "c1", startTime: 0, endTime: 2 })]}
        onRetimeSubtitle={() => {}} legacyMeasure={{ count: 2, onMeasure: vi.fn() }}
      />,
    )
    await userEvent.setup().hover(screen.getByTestId("tl-measure-run"))
    await act(() => new Promise((r) => setTimeout(r, 30)))
    expect(screen.queryByRole("tooltip")).toBeNull()
    await expectClickNote(screen.getByRole("button", { name: "About Measure now" }), "Nothing else about the takes changes")
  })
})
