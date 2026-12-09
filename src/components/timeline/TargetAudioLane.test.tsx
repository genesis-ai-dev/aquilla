// Rounds 6-7 (SUB-36 + DAW pass): honest, movable, TRIMMABLE dub chips —
// clip-zero anchored geometry, overlap-over-next rendering, z-order,
// resize-as-trim commits.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { renderWithTooltips } from "@/test-utils/tooltip"
const pauseAllTransports = vi.hoisted(() => vi.fn())
vi.mock("@/lib/audio/transport-pause", () => ({ pauseAllTransports }))
const toastAdd = vi.hoisted(() => vi.fn())
vi.mock("@/components/ui/toast", async (importActual) => {
  const actual = await importActual<typeof import("@/components/ui/toast")>()
  return { ...actual, toast: { ...actual.toast, add: toastAdd } }
})
const queueState = vi.hoisted(() => ({ current: { kind: "idle" } as import("@/lib/audio/play-queue").QueueState }))
vi.mock("@/lib/audio/play-queue", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/audio/play-queue")>()
  return {
    ...actual,
    useQueueStateValue: <T,>(select: (state: import("@/lib/audio/play-queue").QueueState) => T) => select(queueState.current),
  }
})

import { TargetAudioLane, type TargetAudioItem } from "./TargetAudioLane"
import { chipRadiusPx } from "@/lib/timeline/scale"
import { RowMetricsContext } from "./useRowMetrics"
import { chipHeightPx, chipPadPx } from "@/lib/timeline/row-metrics"
import type { CellData } from "@/hooks/useCells"
import { missingTakeKey } from "@/lib/audio/track-audio"
import { audio as audioStrings } from "@/lib/i18n/namespaces/audio"

const SOURCE_ID = "audio-f1-1690000000-shared.mp3"

function item(
  over: Partial<CellData> = {},
  durationMs?: number,
  id = "c1",
  trims: { trimStartMs?: number; trimEndMs?: number } = {},
): TargetAudioItem {
  const takeId = `audio-${id}-1700000000-take.webm`
  const cell = {
    id, fileId: "f1", original: "", translated: "",
    medium: "media", startTime: 10, endTime: 20,
    selectedAudioId: takeId,
    attachments: {
      [takeId]: { type: "audio", url: "frontier-audio://take", ...(durationMs != null ? { durationMs } : {}), ...trims },
      // The source clip stays attached (the normal dubbed-section shape) —
      // resize handles require it (take-only sections play via the master).
      [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
    },
    ...over,
  } as unknown as CellData
  return { cell, kind: "take", audioId: takeId }
}

/** The play button primes before it plays (2026-08-28) — it asks the engine
 *  whether the clip CAN be previewed and reports why when it cannot — so a
 *  click settles a microtask later. Every assertion after one has to wait. */
const pressPlay = async () => {
  fireEvent.click(screen.getByTestId("tl-target-c1-play"))
  await act(async () => { await Promise.resolve() })
}


/** AQU-2260 (Sam, Oct 29, third pass): a take's details are at the top of its
 *  right-click menu, as plain lines. Hovering the chip shows nothing. */
async function expectTakeDetails(key: string, text: RegExp) {
  const chip = screen.getByTestId(`tl-target-${key}`)
  await userEvent.setup().hover(chip)
  expect(screen.queryByRole("tooltip")).toBeNull()
  fireEvent.contextMenu(chip, { button: 2 })
  const details = await screen.findByTestId(`tl-take-details-${key}`)
  expect(details.textContent).toMatch(text)
  return details
}

/** AQU-2495: the missing mark is asked by take — `item()`'s take of c1. */
const C1_TAKE_MISSING = new Set([missingTakeKey("c1", "audio-c1-1700000000-take.webm")])

const base = {
  // AQU-490: required on the lane so no call site can silently fall back to a
  // threshold of one, which is the bug that made this tick lie in the product.
  validationRequirementAudio: 1,
  pxPerSec: 40,
  viewStartSec: 0,
  viewEndSec: 100,
  selectedId: null,
  editable: true,
  snapEnabled: false,
  onSelect: () => {},
}

describe("TargetAudioLane — geometry", () => {
  it("chip width = the recording's duration; left = the section start by default", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    const chip = screen.getByTestId("tl-target-c1")
    expect(parseFloat(chip.style.left)).toBeCloseTo(10 * 40)
    expect(parseFloat(chip.style.width)).toBeCloseTo(4 * 40)
  })

  it("unknown duration falls back to the section width", () => {
    render(<TargetAudioLane {...base} items={[item()]} />)
    expect(parseFloat(screen.getByTestId("tl-target-c1").style.width)).toBeCloseTo(10 * 40)
  })

  it("a moved chip (target_start_ms) renders at its own start", () => {
    render(<TargetAudioLane {...base} items={[item({ metadata: { target_start_ms: 14000 } }, 4000)]} />)
    expect(parseFloat(screen.getByTestId("tl-target-c1").style.left)).toBeCloseTo(14 * 40)
  })
})

describe("TargetAudioLane — overflow warnings", () => {
  it("no overflow → data-overflow=none", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-overflow", "none")
  })

  it("a long dub past the section end → soft (amber)", () => {
    render(<TargetAudioLane {...base} items={[item({}, 12000)]} />)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-overflow", "soft")
  })

  it("a dub reaching the NEXT section's chip → overlap (red, both will sound)", () => {
    const first = item({}, 12500) // [10, 22.5]
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2") // chip at 20
    render(<TargetAudioLane {...base} items={[first, second]} />)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-overflow", "overlap")
    expect(screen.getByTestId("tl-target-c2")).toHaveAttribute("data-overflow", "none")
  })

  // ── AQU-646 stage 6H rev 2 ─────────────────────────────────────────────────
  //
  // A PICKED COLOUR MUST NEVER SILENCE A WARNING. Arbitrary colours cannot be
  // Tailwind classes, so they arrive as an inline style — and an inline style
  // beats every class, including the state layers whose entire design is that
  // they win by sitting later in the same `cn()`. Applied unconditionally, a
  // picked colour would switch off this lane's alarm vocabulary for whoever
  // chose one.
  it("paints a picked colour at rest", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} color="0d9488" />)
    const chip = screen.getByTestId("tl-target-c1")
    expect(chip).toHaveAttribute("data-overflow", "none")
    // AQU-2235: the take look's 12% ground.
    expect(chip.className).toContain("bg-[color:var(--tl-track-ground)]")
    expect(screen.getByTestId("tl-target-lane").style.getPropertyValue("--tl-track-hue")).toBe("#0d9488")
  })

  // AQU-646 stage 7 replaced rev 2's inline fill — which beat every class and
  // therefore needed a gate withholding it in every warning state — with a
  // custom property plus a literal class. The warning now wins the ordinary
  // way, by sitting later in the same `cn()`, so there is no gate to get wrong.
  it("still lets a warning repaint a coloured chip", () => {
    const first = item({}, 12500) // [10, 22.5] — overruns into the next section
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2")
    render(<TargetAudioLane {...base} items={[first, second]} color="0d9488" />)
    const offender = screen.getByTestId("tl-target-c1")
    expect(offender).toHaveAttribute("data-overflow", "overlap")
    expect(offender.className).toContain("bg-red-100/80")
    // …and no inline fill anywhere to have overridden it.
    expect(offender.style.backgroundColor).toBe("")
    // A chip on the same track that is behaving keeps its identity class.
    expect(screen.getByTestId("tl-target-c2").className).toContain("bg-[color:var(--tl-track-ground)]")
  })

  // AQU-2235 (Sam, Oct 25): "make the only distinction between AI and non-AI
  // the little star in the corner" — a generated voice wears the same ground.
  it("draws a generated voice on the same ground as a recorded take", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[{ ...item({}, 4000), kind: "generated" as const }]}
        color="0d9488"
      />,
    )
    expect(screen.getByTestId("tl-target-c1").className).toContain("bg-[color:var(--tl-track-ground)]")
  })

  it("draws a preset id and a picked hex through the same one mechanism", () => {
    const { unmount } = render(<TargetAudioLane {...base} items={[item({}, 4000)]} color="green" />)
    const preset = screen.getByTestId("tl-target-c1").className
    unmount()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} color="40c06e" />)
    // Same classes, and the hue arrives the same way — stage 7 collapsed the
    // two rendering paths rev 2 left behind into one.
    expect(screen.getByTestId("tl-target-c1").className).toBe(preset)
    expect(screen.getByTestId("tl-target-lane").style.getPropertyValue("--tl-track-hue")).toBe("#40c06e")
  })

  it("BLAME THE TRESPASSER: a chip slid back under the previous dub carries the warning; the in-bounds previous chip stays clean", () => {
    const first = item({}, 8000) // [10, 18] — inside its own section (10–20)
    // c2's section is 20–30; slid back to 16, its head under c1's tail.
    const second = item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 16000 } } as Partial<CellData>,
      6000,
      "c2",
    )
    render(<TargetAudioLane {...base} items={[first, second]} />)
    expect(screen.getByTestId("tl-target-c2")).toHaveAttribute("data-overflow", "overlap")
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-overflow", "none")
  })

  it("a backward slide into EMPTY slack (short previous dub) warns nobody", () => {
    const first = item({}, 4000) // [10, 14]
    const second = item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 16000 } } as Partial<CellData>,
      6000,
      "c2",
    ) // [16, 22] — the space between 14 and 20 was free
    render(<TargetAudioLane {...base} items={[first, second]} />)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-overflow", "none")
    expect(screen.getByTestId("tl-target-c2")).toHaveAttribute("data-overflow", "none")
  })

  it("the mover's hover shows its own overlap as a red negative number", async () => {
    const first = item({}, 8000) // tail at 18
    const second = item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 16000 } } as Partial<CellData>,
      6000,
      "c2",
    ) // head at 16 → 2.0s under c1's tail
    renderWithTooltips(<TargetAudioLane {...base} items={[first, second]} />)
    await expectTakeDetails("c2", /−2\.0s.*previous dub/)
    // The red paints the whole warning line (the number span inherits it).
    expect(
      screen.getByTestId("tl-target-c2-tip-overlap-head").parentElement?.className,
    ).toContain("text-red")
  })

  it("the head-overlap NUMBER is masked when the previous chip's width is a guess (SUB-48)", async () => {
    const first = item() // no duration → fallback width, guessed tail at 20
    const second = item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 16000 } } as Partial<CellData>,
      6000,
      "c2",
    ) // head at 16, under c1's GUESSED tail
    renderWithTooltips(<TargetAudioLane {...base} items={[first, second]} />)
    // The warning prose still fires — but no number derived from a guess.
    await expectTakeDetails("c2", /Overlaps the previous dub/)
    expect(screen.queryByTestId("tl-target-c2-tip-overlap-head")).toBeNull()
  })

  it("the overlong chip's hover states the tail overlap as a red negative number", async () => {
    const first = item({}, 12500) // [10, 22.5] over c2's chip at 20 → −2.5s
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2")
    renderWithTooltips(<TargetAudioLane {...base} items={[first, second]} />)
    await expectTakeDetails("c1", /−2\.5s.*next dub/)
    expect(
      screen.getByTestId("tl-target-c1-tip-overlap").parentElement?.className,
    ).toContain("text-red")
  })

  it("round 7: the earlier (overlong) chip paints OVER the following chip", () => {
    const first = item({}, 12500)
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2")
    render(<TargetAudioLane {...base} items={[first, second]} />)
    const z1 = Number(screen.getByTestId("tl-target-c1").style.zIndex)
    const z2 = Number(screen.getByTestId("tl-target-c2").style.zIndex)
    expect(z1).toBeGreaterThan(z2)
  })

  it("round 7: a selected chip is topmost regardless of order", () => {
    const first = item({}, 12500)
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2")
    render(<TargetAudioLane {...base} selectedId="c2" items={[first, second]} />)
    const z1 = Number(screen.getByTestId("tl-target-c1").style.zIndex)
    const z2 = Number(screen.getByTestId("tl-target-c2").style.zIndex)
    expect(z2).toBeGreaterThan(z1)
  })
})

describe("TargetAudioLane — the drag readout (Matt's QA, 2026-08-21)", () => {
  // A dub-take drag used to show nothing at all: the tooltip is disabled
  // mid-drag and the lane never had the timeline cards' readout bubble.

  it("shows nothing at rest", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={vi.fn()} />)
    expect(screen.queryByTestId("tl-drag-chip")).not.toBeInTheDocument()
  })

  it("a move reads out the live span and the distance travelled, then goes away", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={vi.fn()} />)
    const chipEl = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chipEl, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 320 }) // −2s → span [8, 12]
    const readout = screen.getByTestId("tl-drag-chip")
    expect(readout.textContent).toContain("00:08.000")
    expect(readout.textContent).toContain("00:12.000")
    expect(readout.textContent).toContain("(−2.00s)")
    fireEvent.pointerUp(window, { clientX: 320 })
    expect(screen.queryByTestId("tl-drag-chip")).not.toBeInTheDocument()
  })

  it("a trim reads out only the edge being pulled", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onTrimTarget={vi.fn()} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 440 }) // +1s → start 11, end still 14
    const readout = screen.getByTestId("tl-drag-chip")
    expect(readout.textContent).toContain("00:11.000")
    expect(readout.textContent).toContain("(+1.00s)")
    // The still edge is noise on a trim — only the moving one is read out.
    expect(readout.textContent).not.toContain("00:14.000")
    fireEvent.pointerUp(window, { clientX: 440 })
  })

  // ── AQU-646 stage 6F ───────────────────────────────────────────────────────
  //
  // Sam, 2026-08-27: the readout "should be at a higher up layer than it is,
  // because currently it's partly hidden by the audio chips in a track above
  // it." The lane's `isolate` — which is what keeps chips under the playhead —
  // also caps this readout, while the rows that DON'T isolate leak their cards'
  // positive z-index into the shared stacking context and paint over it. So the
  // whole lane lifts for the duration of the gesture, driven by a flag on the
  // chip itself so no drag state has to leave this component.
  it("lifts the lane while a chip is being dragged, and puts it back after", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onTrimTarget={vi.fn()} />)
    const lane = screen.getByTestId("tl-target-lane")
    // The rule that does the lifting is on the lane at rest…
    expect(lane.className).toContain("has-[[data-tl-drag]]:z-40")
    // …and nothing satisfies it until a drag is live.
    expect(lane.querySelector("[data-tl-drag]")).toBeNull()

    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 440 })
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-tl-drag")
    expect(lane.querySelector("[data-tl-drag]")).not.toBeNull()

    fireEvent.pointerUp(window, { clientX: 440 })
    expect(screen.getByTestId("tl-target-c1")).not.toHaveAttribute("data-tl-drag")
  })

  // The same release path a cancelled gesture takes — a lane left permanently
  // lifted would sit over the playhead for the rest of the session.
  it("puts the lane back when the pointer is taken away mid-drag", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onTrimTarget={vi.fn()} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 440 })
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-tl-drag")
    fireEvent.pointerCancel(window, { clientX: 440, pointerId: 1 })
    expect(screen.getByTestId("tl-target-c1")).not.toHaveAttribute("data-tl-drag")
  })
})

describe("TargetAudioLane — trimmed geometry (round 7)", () => {
  it("a head-trimmed chip draws from anchor + trimStart at the trimmed length", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000, "c1", { trimStartMs: 1000 })]} />)
    const chip = screen.getByTestId("tl-target-c1")
    expect(parseFloat(chip.style.left)).toBeCloseTo(11 * 40) // 10 + 1
    expect(parseFloat(chip.style.width)).toBeCloseTo(3 * 40) // 4 - 1
  })

  // AQU-646 stage 2, and a REGRESSION TEST FOR A LIVE BUG: before the guard, a
  // right-press started a real move, so a right-drag across a take chip
  // re-anchored it. See the twin in TimelineCard.test.tsx.
  it("does not begin a drag on the secondary button", () => {
    const onRetimeTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1, button: 2 })
    fireEvent.pointerMove(window, { clientX: 320 })
    fireEvent.pointerUp(window, { clientX: 320 })
    expect(onRetimeTarget).not.toHaveBeenCalled()
  })

  it("does not begin a drag on a macOS ctrl+click, which is button 0", () => {
    const onRetimeTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1, button: 0, ctrlKey: true })
    fireEvent.pointerMove(window, { clientX: 320 })
    fireEvent.pointerUp(window, { clientX: 320 })
    expect(onRetimeTarget).not.toHaveBeenCalled()
  })

  it("END-based bounds: a chip can slide back into the previous section's space", () => {
    const onRetimeTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 320 }) // −2s → start 8, before section start 10
    fireEvent.pointerUp(window, { clientX: 320 })
    const [, anchor] = onRetimeTarget.mock.calls[0] as [string, number]
    expect(anchor).toBeCloseTo(8)
  })

  it("END-based bounds: the chip's END may not move before its section's start", () => {
    const onRetimeTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 0 }) // −10s → way past the bound
    fireEvent.pointerUp(window, { clientX: 0 })
    const [, anchor] = onRetimeTarget.mock.calls[0] as [string, number]
    // len 4, section 10–20, ε 0.05 → floor = 10 + 0.05 − 4: a sliver of the
    // chip's tail stays in-section.
    expect(anchor).toBeCloseTo(6.05)
  })

  it("the drag stops at the PREVIOUS chip's start — no leapfrogging another chip (2026-08-06)", () => {
    const onRetimeTarget = vi.fn()
    const first = item({}, 4000) // chip [10, 14] in section 10–20
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 8000, "c2") // [20, 28]
    render(<TargetAudioLane {...base} items={[first, second]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c2")
    fireEvent.pointerDown(chip, { clientX: 800, pointerId: 1 }) // start 20s
    fireEvent.pointerMove(window, { clientX: 0 }) // −20s → way past everything
    fireEvent.pointerUp(window, { clientX: 0 })
    const [, anchor] = onRetimeTarget.mock.calls[0] as [string, number]
    // End-based floor would allow 12.05 (20.05 − 8), but the previous chip
    // starts at 10... the binding bound here is the section floor. Use a
    // longer chip to make the PREV bound the binding one:
    expect(anchor).toBeCloseTo(12.05)
  })

  it("…and with a chip long enough to reach it, the previous chip's start IS the floor", () => {
    const onRetimeTarget = vi.fn()
    const first = item({}, 4000) // chip [10, 14]
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 15000, "c2") // 15s long
    render(<TargetAudioLane {...base} items={[first, second]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c2")
    fireEvent.pointerDown(chip, { clientX: 800, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 0 })
    fireEvent.pointerUp(window, { clientX: 0 })
    const [, anchor] = onRetimeTarget.mock.calls[0] as [string, number]
    // End-based floor would be 20.05 − 15 = 5.05 — but the previous chip
    // starts at 10, and that wins: never leapfrog a neighbour.
    expect(anchor).toBeCloseTo(10)
  })

  it("…and the FORWARD drag stops at the NEXT chip's start — the rule is symmetric (2026-08-06)", () => {
    const onRetimeTarget = vi.fn()
    const first = item({}, 4000) // chip [10, 14] in section 10–20
    // c2 slid back into c1's section: starts at 16.
    const second = item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 16000 } } as Partial<CellData>,
      6000,
      "c2",
    )
    render(<TargetAudioLane {...base} items={[first, second]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 }) // start 10s
    fireEvent.pointerMove(window, { clientX: 800 }) // +10s → would start at 20
    fireEvent.pointerUp(window, { clientX: 800 })
    const [, anchor] = onRetimeTarget.mock.calls[0] as [string, number]
    // The section ceiling alone would allow 19.95 — past c2's start at 16,
    // leapfrogging it. The next chip's start is the binding ceiling.
    expect(anchor).toBeCloseTo(16)
  })

  it("the LEFT trim handle also stops at the previous chip's start (2026-08-06)", () => {
    const onTrimTarget = vi.fn()
    const first = item({ metadata: { target_start_ms: 14000 } } as Partial<CellData>, 4000) // [14, 18]
    // c2: anchor 13, head-trimmed 2s → audible [15, 19], legally after c1's start.
    const second = item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 13000 } } as Partial<CellData>,
      6000,
      "c2",
      { trimStartMs: 2000 },
    )
    render(<TargetAudioLane {...base} items={[first, second]} onTrimTarget={onTrimTarget} />)
    const handle = screen.getByTestId("tl-target-c2-handle-l")
    fireEvent.pointerDown(handle, { clientX: 600, pointerId: 1 }) // audible start 15s
    fireEvent.pointerMove(window, { clientX: 400 }) // −5s → would un-trim to 10
    fireEvent.pointerUp(window, { clientX: 400 })
    const [, , trims] = onTrimTarget.mock.calls[0] as [string, string, { trimStartMs?: number }]
    // The clip could un-trim to its anchor at 13 — but that would put its
    // audible start before c1's start at 14. The neighbour's start wins.
    expect(trims.trimStartMs).toBe(1000)
  })

  // AQU-2495 (review, Nov 9): it was the clip's start that could not go below
  // file zero, which kept a head-trimmed take's sound a head trim into the file.
  it("END-based bounds: the take's sound can never start below file zero; its trimmed-off head may", () => {
    const onRetimeTarget = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[item({}, 12000, "c1", { trimStartMs: 1000 })]}
        onRetimeTarget={onRetimeTarget}
      />,
    )
    // Visual [11, 22] (anchor 10, trimmed head). End-bound would allow start
    // −0.95, but audible start ≥ 0: the clip's start goes its 1 s head trim
    // before the file's, and no further.
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 440, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: -200 }) // −16s
    fireEvent.pointerUp(window, { clientX: -200 })
    const [, anchor] = onRetimeTarget.mock.calls[0] as [string, number]
    expect(anchor).toBeCloseTo(-1)
  })

  it("the left trim handle brings a trimmed head back only as far as the start of the file (AQU-2495)", () => {
    const onTrimTarget = vi.fn()
    // A line at 2–12 s; the take's clip starts 3 s BEFORE the file (its place
    // is 5 s before its line), its first 4 s trimmed off: it sounds from 1 s.
    const head = item(
      { startTime: 2, endTime: 12 } as Partial<CellData>,
      10000,
      "c1",
      { trimStartMs: 4000, targetOffsetMs: -5000 } as { trimStartMs: number },
    )
    render(<TargetAudioLane {...base} items={[head]} onTrimTarget={onTrimTarget} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 40, pointerId: 1 }) // audible start 1 s
    fireEvent.pointerMove(window, { clientX: -200 }) // −6 s → would un-trim past the file's start
    fireEvent.pointerUp(window, { clientX: -200 })
    const [, , trims] = onTrimTarget.mock.calls[0] as [string, string, { trimStartMs?: number }]
    // 3 s of the clip sit before the file's start and stay trimmed off.
    expect(trims.trimStartMs).toBe(3000)
  })

  it("the left trim handle follows a chip that begins before its section", () => {
    const onTrimTarget = vi.fn()
    // c1's section is 20–30; the chip slid back: anchor 16, head-trimmed to 17.
    render(
      <TargetAudioLane
        {...base}
        items={[
          item(
            { startTime: 20, endTime: 30, metadata: { target_start_ms: 16000 } } as Partial<CellData>,
            6000,
            "c1",
            { trimStartMs: 1000 },
          ),
        ]}
        onTrimTarget={onTrimTarget}
      />,
    )
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 680, pointerId: 1 }) // visual start 17s
    fireEvent.pointerMove(window, { clientX: 600 }) // toward 15s → clamps at the ANCHOR (16), not section start (20)
    fireEvent.pointerUp(window, { clientX: 600 })
    const [, , trims] = onTrimTarget.mock.calls[0] as [string, string, { trimStartMs?: number }]
    expect(trims.trimStartMs).toBeUndefined() // back at the clip edge = cleared
  })

  it("a chip persisted entirely before its verse still meets its neighbour inside the audio", () => {
    // 2026-08-08: c2's whole clip sits inside c1's verse, so c2 is the
    // trespasser and the one drawn short; before the at-fault rule the sliver
    // landed on c1, which had merely been arrived at.
    //
    // 2026-08-27: and until today c2 was drawn as a 10px stub parked at 20s —
    // FOUR SECONDS PAST THE END OF ITS OWN AUDIO, which stops at 16. The cut
    // came from the sections' facing borders, and nothing kept that answer
    // inside the chips it was cutting. Note the sections here merely TOUCH:
    // this needs no overlapping cues at all, only a next chip that ends before
    // the previous section does. The pair now meets at 13, the midpoint of the
    // audio they actually share, so both boxes hold real audio and stay
    // disjoint — and c2 is more reachable than the sliver ever was.
    const first = item({}, 12000) // verse [10,20], clip [10,22] — runs long
    const second = item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 10000 } } as Partial<CellData>,
      6000,
      "c2",
    ) // verse [20,30] but the clip is [10,16] — entirely in c1's territory
    render(<TargetAudioLane {...base} items={[first, second]} />)
    const c2 = screen.getByTestId("tl-target-c2")
    expect(c2).toHaveAttribute("data-truncated", "start")
    expect(parseFloat(c2.style.left)).toBeCloseTo(13 * 40)
    expect(parseFloat(c2.style.width)).toBeCloseTo(3 * 40)
    // c1 is drawn short at the same point, so the two are back to back.
    const c1 = screen.getByTestId("tl-target-c1")
    expect(c1).toHaveAttribute("data-truncated", "end")
    expect(parseFloat(c1.style.left) + parseFloat(c1.style.width)).toBeCloseTo(13 * 40)
    // NEITHER box may sit outside the audio it represents — the whole point.
    expect(parseFloat(c2.style.left)).toBeLessThan(16 * 40)
  })

  it("moving a head-trimmed chip commits the ANCHOR, not the visual left", () => {
    const onRetimeTarget = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[item({}, 4000, "c1", { trimStartMs: 1000 })]}
        onRetimeTarget={onRetimeTarget}
      />,
    )
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 260 }) // +4s → visual left 15
    fireEvent.pointerUp(window, { clientX: 260 })
    const [, anchor] = onRetimeTarget.mock.calls[0] as [string, number]
    expect(anchor).toBeCloseTo(14) // left 15 − trimStart 1
  })
})

describe("TargetAudioLane — resize-as-trim (round 7)", () => {
  it("dragging the RIGHT handle commits a tail trim (complete trim state)", () => {
    const onTrimTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onTrimTarget={onTrimTarget} />)
    const handle = screen.getByTestId("tl-target-c1-handle-r")
    fireEvent.pointerDown(handle, { clientX: 560, pointerId: 1 }) // chip end at 14s = 560px
    fireEvent.pointerMove(window, { clientX: 520 }) // −1s → end 13
    fireEvent.pointerUp(window, { clientX: 520 })
    expect(onTrimTarget).toHaveBeenCalledTimes(1)
    const [cellId, audioId, trims] = onTrimTarget.mock.calls[0] as [string, string, { trimStartMs?: number; trimEndMs?: number }]
    expect(cellId).toBe("c1")
    expect(audioId).toContain("audio-c1-")
    expect(trims.trimEndMs).toBe(3000) // end 13 − anchor 10
    expect(trims.trimStartMs).toBeUndefined()
  })

  it("dragging the LEFT handle commits a head trim; the right edge stays put", () => {
    const onTrimTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onTrimTarget={onTrimTarget} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 400, pointerId: 1 }) // chip start 10s = 400px
    fireEvent.pointerMove(window, { clientX: 440 }) // +1s → start 11
    fireEvent.pointerUp(window, { clientX: 440 })
    const [, , trims] = onTrimTarget.mock.calls[0] as [string, string, { trimStartMs?: number; trimEndMs?: number }]
    expect(trims.trimStartMs).toBe(1000)
    expect(trims.trimEndMs).toBeUndefined() // untouched tail stays cleared
  })

  it("resizing back to the clip edge CLEARS the trim key", () => {
    const onTrimTarget = vi.fn()
    render(
      <TargetAudioLane {...base} items={[item({}, 4000, "c1", { trimEndMs: 3000 })]} onTrimTarget={onTrimTarget} />,
    )
    const handle = screen.getByTestId("tl-target-c1-handle-r")
    fireEvent.pointerDown(handle, { clientX: 520, pointerId: 1 }) // end at 13s
    fireEvent.pointerMove(window, { clientX: 560 }) // back out to 14 = full duration
    fireEvent.pointerUp(window, { clientX: 560 })
    const [, , trims] = onTrimTarget.mock.calls[0] as [string, string, { trimStartMs?: number; trimEndMs?: number }]
    expect(trims.trimEndMs).toBeUndefined()
  })

  it("no handles on fallback-width (unknown-duration) chips", () => {
    render(<TargetAudioLane {...base} items={[item()]} onTrimTarget={() => {}} />)
    expect(screen.queryByTestId("tl-target-c1-handle-r")).toBeNull()
  })

  it("no handles on take-only sections (the master plays the take)", () => {
    const takeOnly = item({}, 4000)
    delete (takeOnly.cell.attachments as Record<string, unknown>)[SOURCE_ID]
    render(<TargetAudioLane {...base} items={[takeOnly]} onTrimTarget={() => {}} />)
    expect(screen.queryByTestId("tl-target-c1-handle-r")).toBeNull()
  })
})

describe("TargetAudioLane — interaction", () => {
  // AQU-1767 (Sam, 2026-10-14): a click selects the take and leaves the
  // playhead alone, so S can split it there; a double-click jumps to the line.
  it("clean click selects the line and the take, and does not seek", () => {
    const onSelect = vi.fn()
    const onSelectTake = vi.fn()
    const onSeek = vi.fn()
    render(
      <TargetAudioLane {...base} items={[item({}, 4000)]} onSelect={onSelect} onSelectTake={onSelectTake} onSeek={onSeek} />,
    )
    fireEvent.click(screen.getByTestId("tl-target-c1"))
    expect(onSelect).toHaveBeenCalledWith("c1")
    // AQU-2327: with the take's own id, so the Station can follow the click.
    expect(onSelectTake).toHaveBeenCalledWith("c1", "audio-c1-1700000000-take.webm")
    expect(onSeek).not.toHaveBeenCalled()
  })

  it("double-click jumps to the line", () => {
    const onSeek = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onSeek={onSeek} />)
    fireEvent.doubleClick(screen.getByTestId("tl-target-c1"))
    expect(onSeek).toHaveBeenCalledWith("c1")
  })

  it("rings the selected take strongly, and a merely selected line's take quietly", () => {
    const { unmount } = render(
      <TargetAudioLane {...base} selectedId="c1" selectedTakeCellId="c1" items={[item({}, 4000)]} />,
    )
    expect(screen.getByTestId("tl-target-c1").className).toContain("ring-2 ring-sky-500")
    unmount()
    render(<TargetAudioLane {...base} selectedId="c1" items={[item({}, 4000)]} />)
    const cls = screen.getByTestId("tl-target-c1").className
    expect(cls).toContain("ring-1 ring-sky-500/50")
    expect(cls).not.toContain("ring-2")
  })

  it("dragging commits the new start (clamped into the section) and suppresses the seek", () => {
    const onRetimeTarget = vi.fn()
    const onSeek = vi.fn()
    render(
      <TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} onSeek={onSeek} />,
    )
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 260 }) // +160px = +4s → start 14
    fireEvent.pointerUp(window, { clientX: 260 })
    fireEvent.click(chip)
    expect(onRetimeTarget).toHaveBeenCalledTimes(1)
    const [, start] = onRetimeTarget.mock.calls[0] as [string, number]
    expect(start).toBeCloseTo(14)
    expect(onSeek).not.toHaveBeenCalled()
  })

  it("a drag past the section end clamps the start inside the section", () => {
    const onRetimeTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 1100 }) // +25s → way past section end 20
    fireEvent.pointerUp(window, { clientX: 1100 })
    const [, start] = onRetimeTarget.mock.calls[0] as [string, number]
    expect(start).toBeCloseTo(20 - 0.05)
  })

  it("snap ON: a near-neighbor edge magnets the chip flush", () => {
    const onRetimeTarget = vi.fn()
    const first = item({}, 4000) // section [10,20], chip [10,14]
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2")
    render(
      <TargetAudioLane {...base} snapEnabled items={[first, second]} onRetimeTarget={onRetimeTarget} />,
    )
    const chip = screen.getByTestId("tl-target-c1")
    // +236px = +5.9s → chip [15.9, 19.9]; end 19.9 is within 0.2s of c2's
    // chip start (20) → snaps to end=20 → start 16.
    fireEvent.pointerDown(chip, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 336 })
    fireEvent.pointerUp(window, { clientX: 336 })
    const [, start] = onRetimeTarget.mock.calls[0] as [string, number]
    expect(start).toBeCloseTo(16)
  })

  it("not editable → no drag commit", () => {
    const onRetimeTarget = vi.fn()
    render(
      <TargetAudioLane {...base} editable={false} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />,
    )
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 260 })
    fireEvent.pointerUp(window, { clientX: 260 })
    expect(onRetimeTarget).not.toHaveBeenCalled()
  })
})

describe("TargetAudioLane — windowing", () => {
  it("windows by the CHIP span, not the section", () => {
    // Section [10,20] but chip moved to [18,22] — with a view of [21,40] the
    // chip still renders (its tail is inside the window).
    render(
      <TargetAudioLane
        {...base}
        viewStartSec={21}
        viewEndSec={40}
        items={[item({ metadata: { target_start_ms: 18000 } }, 4000)]}
      />,
    )
    expect(screen.getByTestId("tl-target-c1")).toBeInTheDocument()
  })
})

// Keep the round-5 basics honest too.
describe("TargetAudioLane — kinds", () => {
  it("take vs generated icons via data-kind", () => {
    const gen: TargetAudioItem = {
      ...item({ selectedAudioId: undefined, selectedGeneratedVoiceAudioId: "audio-c1-1700000001-gen.wav", attachments: { "audio-c1-1700000001-gen.wav": { type: "audio", url: "frontier-audio://gen", durationMs: 2000 } } } as Partial<CellData>),
      kind: "generated",
      audioId: "audio-c1-1700000001-gen.wav",
    }
    render(<TargetAudioLane {...base} items={[gen]} />)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-kind", "generated")
  })
})

// Round 8b (Sam): a corner mic button on every chip — record without the trip
// to the detail pane. It must never trigger the chip's own click (seek) or
// start a drag.
describe("TargetAudioLane — corner record button (round 8b)", () => {
  it("opens the recording modal for THAT cell and selects it, without seeking", () => {
    const onOpenRecording = vi.fn()
    const onSelect = vi.fn()
    const onSeek = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[item({}, 4000)]}
        onSelect={onSelect}
        onSeek={onSeek}
        onOpenRecording={onOpenRecording}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-target-c1-record"))
    expect(onOpenRecording).toHaveBeenCalledWith("c1")
    expect(onSelect).toHaveBeenCalledWith("c1")
    expect(onSeek).not.toHaveBeenCalled()
  })

  it("hidden when the lane is read-only or no handler is wired", () => {
    const { rerender } = render(
      <TargetAudioLane {...base} items={[item({}, 4000)]} editable={false} onOpenRecording={vi.fn()} />,
    )
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
    rerender(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
  })

  it("hidden on chips too narrow to host it", () => {
    // 0.5s at 40 px/s = 20px < the 28px floor.
    render(<TargetAudioLane {...base} items={[item({}, 500)]} onOpenRecording={vi.fn()} />)
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// SUB-48 — honest geometry: nothing is buried, nothing lies about its length,
// and a queued clip says it is still saving.
// ---------------------------------------------------------------------------

describe("TargetAudioLane — buried chips stay reachable (SUB-48)", () => {
  // Sam's exact repro: a long take, then another long take, then a short one.
  // The third chip sat entirely underneath the second and could not be clicked.
  const longLongShort = () => [
    item({ startTime: 10, endTime: 20 }, 20_000, "c1"), // 10 → 30, buries c2
    item({ startTime: 20, endTime: 30 } as Partial<CellData>, 20_000, "c2"), // 20 → 40, buries c3
    item({ startTime: 30, endTime: 40 } as Partial<CellData>, 2_000, "c3"), // 30 → 32
  ]

  it("an overlong chip is PAINTED up to the next chip, not over it", () => {
    render(<TargetAudioLane {...base} items={longLongShort()} />)
    // c1 runs to 30s but c2 starts at 20s → painted 10s wide, not 20s.
    expect(parseFloat(screen.getByTestId("tl-target-c1").style.width)).toBeCloseTo(10 * 40)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-truncated", "end")
  })

  it("every chip in the long/long/short pile has real estate of its own", () => {
    render(<TargetAudioLane {...base} items={longLongShort()} />)
    const left = (id: string) => parseFloat(screen.getByTestId(id).style.left)
    const width = (id: string) => parseFloat(screen.getByTestId(id).style.width)
    // No chip's painted box swallows the next chip's start.
    expect(left("tl-target-c1") + width("tl-target-c1")).toBeLessThanOrEqual(left("tl-target-c2") + 0.5)
    expect(left("tl-target-c2") + width("tl-target-c2")).toBeLessThanOrEqual(left("tl-target-c3") + 0.5)
    // …and the short one that used to be completely hidden has width to click.
    expect(width("tl-target-c3")).toBeGreaterThan(10)
  })

  it("the truncated edge carries a runs-over marker toned by the collision", () => {
    render(<TargetAudioLane {...base} items={longLongShort()} />)
    const marker = screen.getByTestId("tl-target-c1-overflow")
    expect(marker).toBeInTheDocument()
    // c1 overlaps the next dub outright → red, not amber.
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-overflow", "overlap")
    expect(marker.className).toContain("red")
  })

  it("SELECTING an overlong chip must not re-bury the next one (selection is sticky)", () => {
    // Clicking the long chip is the first thing a user does. If selection
    // expanded it, the neighbour would sit underneath it for as long as it
    // stayed selected — reinstating the exact bug this fixes.
    render(<TargetAudioLane {...base} items={longLongShort()} selectedId="c1" />)
    expect(parseFloat(screen.getByTestId("tl-target-c1").style.width)).toBeCloseTo(10 * 40)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-truncated", "end")
  })

  it("hovering restores full length too, then releases it", () => {
    render(<TargetAudioLane {...base} items={longLongShort()} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerEnter(chip)
    expect(parseFloat(chip.style.width)).toBeCloseTo(20 * 40)
    fireEvent.pointerLeave(chip)
    expect(parseFloat(chip.style.width)).toBeCloseTo(10 * 40)
  })

  // ── 2026-08-08 (Sam): the chip AT FAULT is the one drawn short ──────────
  // Before this, the cut was always "the left chip yields at the next chip's
  // start", so a chip dragged BACK into its neighbour shortened the innocent
  // neighbour instead of itself.

  /** L fills its verse [10,20]; R's verse is [20,30] but its clip is dragged
   *  back to start at 17 — R is the trespasser. */
  const backdragged = () => [
    item({ startTime: 10, endTime: 20 }, 10_000, "c1"), // [10,20] — in bounds
    item(
      { startTime: 20, endTime: 30, metadata: { target_start_ms: 17_000 } } as Partial<CellData>,
      10_000,
      "c2",
    ), // [17,27] — head inside c1's verse
  ]

  it("a chip dragged BACK into its neighbour is the one drawn short — the neighbour keeps full width", () => {
    render(<TargetAudioLane {...base} items={backdragged()} />)
    const c2 = screen.getByTestId("tl-target-c2")
    expect(c2).toHaveAttribute("data-truncated", "start")
    // Cut at its own verse border: left 20s, and the tail keeps its full reach.
    expect(parseFloat(c2.style.left)).toBeCloseTo(20 * 40)
    expect(parseFloat(c2.style.width)).toBeCloseTo(7 * 40)
    expect(screen.getByTestId("tl-target-c2-overflow-head")).toBeInTheDocument()
    // The innocent chip is untouched — the whole point.
    const c1 = screen.getByTestId("tl-target-c1")
    expect(c1).not.toHaveAttribute("data-truncated")
    expect(parseFloat(c1.style.width)).toBeCloseTo(10 * 40)
  })

  it("the logical span is still the truth behind a head cut", () => {
    render(<TargetAudioLane {...base} items={backdragged()} />)
    const c2 = screen.getByTestId("tl-target-c2")
    expect(c2).toHaveAttribute("data-span-start", "17.000")
    expect(c2).toHaveAttribute("data-span-end", "27.000")
  })

  it("hovering a head-cut chip restores its true left edge, then releases it", () => {
    render(<TargetAudioLane {...base} items={backdragged()} />)
    const c2 = screen.getByTestId("tl-target-c2")
    fireEvent.pointerEnter(c2)
    expect(parseFloat(c2.style.left)).toBeCloseTo(17 * 40)
    expect(parseFloat(c2.style.width)).toBeCloseTo(10 * 40)
    expect(screen.queryByTestId("tl-target-c2-overflow-head")).toBeNull()
    fireEvent.pointerLeave(c2)
    expect(parseFloat(c2.style.left)).toBeCloseTo(20 * 40)
  })

  it("a single offender yields at the NEIGHBOUR'S edge, not at the verse border", () => {
    // c1 stops early inside its verse, so c2 only has to retreat to c1's end
    // (18s) — retreating all the way to the verse border would hide 2s of c2
    // for no one's benefit.
    render(
      <TargetAudioLane
        {...base}
        items={[
          item({ startTime: 10, endTime: 20 }, 8_000, "c1"), // [10,18] — in bounds
          item(
            { startTime: 20, endTime: 30, metadata: { target_start_ms: 17_000 } } as Partial<CellData>,
            10_000,
            "c2",
          ), // [17,27] — head under c1
        ]}
      />,
    )
    const c2 = screen.getByTestId("tl-target-c2")
    expect(c2).toHaveAttribute("data-truncated", "start")
    expect(parseFloat(c2.style.left)).toBeCloseTo(18 * 40)
    expect(parseFloat(c2.style.width)).toBeCloseTo(9 * 40)
  })

  it("the tail keeps the original rule: cut at the next chip's start, even when it begins late", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[
          item({ startTime: 10, endTime: 20 }, 20_000, "c1"), // [10,30] — runs long
          item(
            { startTime: 20, endTime: 30, metadata: { target_start_ms: 22_000 } } as Partial<CellData>,
            10_000,
            "c2",
          ), // [22,32] — starts late, inside its own verse: innocent
        ]}
      />,
    )
    const c1 = screen.getByTestId("tl-target-c1")
    expect(c1).toHaveAttribute("data-truncated", "end")
    expect(parseFloat(c1.style.width)).toBeCloseTo(12 * 40) // to 22s, not to the 20s border
    expect(screen.getByTestId("tl-target-c2")).not.toHaveAttribute("data-truncated")
  })

  it("two chips intruding on each other are BOTH cut at the border between them", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[
          item({ startTime: 10, endTime: 20 }, 14_000, "c1"), // [10,24] — runs past 20
          item(
            { startTime: 20, endTime: 30, metadata: { target_start_ms: 17_000 } } as Partial<CellData>,
            10_000,
            "c2",
          ), // [17,27] — starts before 20
        ]}
      />,
    )
    const c1 = screen.getByTestId("tl-target-c1")
    const c2 = screen.getByTestId("tl-target-c2")
    expect(c1).toHaveAttribute("data-truncated", "end")
    expect(c2).toHaveAttribute("data-truncated", "start")
    // Back to back at the shared verse border (20s), with outward chevrons.
    const c1End = parseFloat(c1.style.left) + parseFloat(c1.style.width)
    expect(c1End).toBeCloseTo(20 * 40)
    expect(parseFloat(c2.style.left)).toBeCloseTo(20 * 40)
    expect(screen.getByTestId("tl-target-c1-overflow")).toBeInTheDocument()
    expect(screen.getByTestId("tl-target-c2-overflow-head")).toBeInTheDocument()
  })

  it("two chips colliding in a GAP between their verses meet inside the gap — not at their distant borders", () => {
    // 2026-08-27 (Sam's dual-overlap-across-a-gap round): verses [10,19] and
    // [21,30]; c1's clip runs to 20.5, c2 is back-dragged to 19.5 — they truly
    // overlap [19.5, 20.5], entirely inside the gap. The old per-border cuts
    // painted them 2s APART at rest while both warned about an overlap, and no
    // hover could ever show it, because each chip expanded alone against the
    // other's distant cut. Now they meet »|« at 20, the overlap's midpoint.
    render(
      <TargetAudioLane
        {...base}
        items={[
          item({ startTime: 10, endTime: 19 }, 10_500, "c1"), // [10, 20.5]
          item(
            { startTime: 21, endTime: 30, metadata: { target_start_ms: 19_500 } } as Partial<CellData>,
            10_000,
            "c2",
          ), // [19.5, 29.5]
        ]}
      />,
    )
    const c1 = screen.getByTestId("tl-target-c1")
    const c2 = screen.getByTestId("tl-target-c2")
    expect(c1).toHaveAttribute("data-truncated", "end")
    expect(c2).toHaveAttribute("data-truncated", "start")
    expect(parseFloat(c1.style.left) + parseFloat(c1.style.width)).toBeCloseTo(20 * 40)
    expect(parseFloat(c2.style.left)).toBeCloseTo(20 * 40)
    // Hovering the tail offender extends its true edge ACROSS the resting
    // neighbour's cut — the collision the red warns about is finally visible.
    fireEvent.pointerEnter(c1)
    expect(parseFloat(c1.style.left) + parseFloat(c1.style.width)).toBeCloseTo(20.5 * 40)
    expect(parseFloat(c2.style.left)).toBeCloseTo(20 * 40)
  })

  it("starting early with nobody underneath is not truncated", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[
          item({ startTime: 10, endTime: 20 }, 4_000, "c1"), // [10,14] — ends well before
          item(
            { startTime: 20, endTime: 30, metadata: { target_start_ms: 18_000 } } as Partial<CellData>,
            10_000,
            "c2",
          ), // [18,28] — early, but reaches nothing
        ]}
      />,
    )
    const c2 = screen.getByTestId("tl-target-c2")
    expect(c2).not.toHaveAttribute("data-truncated")
    expect(parseFloat(c2.style.left)).toBeCloseTo(18 * 40)
  })

  it("the drawn-short tooltip names the neighbour it is protecting", async () => {
    const { unmount } = renderWithTooltips(<TargetAudioLane {...base} items={backdragged()} />)
    await expectTakeDetails("c2", /previous dub stays reachable/)
    unmount()

    renderWithTooltips(<TargetAudioLane {...base} items={longLongShort()} />)
    await expectTakeDetails("c1", /next dub stays reachable/)
  })

  it("a chip with no chip after it is never truncated", () => {
    render(<TargetAudioLane {...base} items={[item({}, 20_000)]} />)
    expect(screen.getByTestId("tl-target-c1")).not.toHaveAttribute("data-truncated")
    expect(parseFloat(screen.getByTestId("tl-target-c1").style.width)).toBeCloseTo(20 * 40)
  })
})

describe("TargetAudioLane — unknown length is visible (SUB-48)", () => {
  it("a clip with no measured duration is dashed and marked, not silently section-width", () => {
    render(<TargetAudioLane {...base} items={[item()]} />) // no durationMs
    const chip = screen.getByTestId("tl-target-c1")
    expect(chip).toHaveAttribute("data-unknown-length", "true")
    expect(chip.className).toContain("border-dashed")
    expect(screen.getByTestId("tl-target-c1-unknown-length")).toBeInTheDocument()
  })

  it("a measured clip carries none of that", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    const chip = screen.getByTestId("tl-target-c1")
    expect(chip).not.toHaveAttribute("data-unknown-length")
    expect(chip.className).not.toContain("border-dashed")
    expect(screen.queryByTestId("tl-target-c1-unknown-length")).toBeNull()
  })
})

describe("TargetAudioLane — saving indicator (SUB-48)", () => {
  function pendingItem(): TargetAudioItem {
    const it = item({}, 4000)
    const takeId = it.audioId
    const cell = {
      ...it.cell,
      attachments: {
        ...it.cell.attachments,
        [takeId]: { ...it.cell.attachments![takeId], pendingSync: true },
      },
    } as unknown as CellData
    return { ...it, cell }
  }

  it("a clip whose event is still queued shows the saving glyph", () => {
    render(<TargetAudioLane {...base} items={[pendingItem()]} />)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-pending-sync", "true")
    expect(screen.getByTestId("tl-target-c1-saving")).toBeInTheDocument()
  })

  it("a synced clip shows nothing extra", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    expect(screen.getByTestId("tl-target-c1")).not.toHaveAttribute("data-pending-sync")
    expect(screen.queryByTestId("tl-target-c1-saving")).toBeNull()
  })
})

describe("TargetAudioLane — missing badge + loading spinner (2026-08-05)", () => {
  it("a definitively missing dub shows the red badge and says so on hover", async () => {
    renderWithTooltips(
      <TargetAudioLane {...base} items={[item({}, 4000)]} missingTakeKeys={C1_TAKE_MISSING} />,
    )
    const chip = screen.getByTestId("tl-target-c1")
    expect(chip).toHaveAttribute("data-missing", "true")
    expect(screen.getByTestId("tl-target-c1-missing")).toBeInTheDocument()
    await expectTakeDetails("c1", /This clip's audio is missing\./)
  })

  // The timeline does not pass `loadingCellId`: each chip reads the queue, so
  // the line being waited on changing does not redraw every lane.
  it.each([
    { by: "the prop", loadingCellId: "c1", queue: { kind: "idle" } as const },
    { by: "the queue", loadingCellId: undefined, queue: { kind: "loading", cellIndex: 0, cellId: "c1" } as const },
  ])("the verse being waited on shows the loading spinner, told by $by", ({ loadingCellId, queue }) => {
    queueState.current = queue
    try {
      render(<TargetAudioLane {...base} items={[item({}, 4000)]} loadingCellId={loadingCellId} />)
      expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-loading", "true")
      expect(screen.getByTestId("tl-target-c1-loading")).toBeInTheDocument()
    } finally {
      queueState.current = { kind: "idle" }
    }
  })

  // AQU-2495 (review, Nov 9): a line's main take whose file is gone marked the
  // line's healthy take on a voice track too, and every piece of a cut take.
  it("marks only the take whose audio is missing: not the line's take on another track, nor another take's pieces", () => {
    const voiceId = "audio-c1-1700000500-voice.webm"
    const main = item({}, 4000)
    const cell = {
      ...main.cell,
      selectedBySlot: { "trk-1": voiceId },
      attachments: {
        ...main.cell.attachments,
        [voiceId]: { type: "audio", url: "frontier-audio://voice", slot: "trk-1", durationMs: 4000 },
      },
    } as unknown as CellData
    // The voice track's lane, while the main track's take is the one marked.
    const { unmount } = render(
      <TargetAudioLane {...base} items={[{ cell, kind: "take", audioId: voiceId }]} missingTakeKeys={C1_TAKE_MISSING} />,
    )
    expect(screen.getByTestId("tl-target-c1")).not.toHaveAttribute("data-missing", "true")
    expect(screen.queryByTestId("tl-target-c1-missing")).toBeNull()
    unmount()
    // …and the main track's lane shows it.
    render(<TargetAudioLane {...base} items={[{ cell, kind: "take", audioId: main.audioId }]} missingTakeKeys={C1_TAKE_MISSING} />)
    expect(screen.getByTestId("tl-target-c1")).toHaveAttribute("data-missing", "true")
  })

  it("the corner is a PRIORITY slot: missing beats loading beats saving — one glyph max", () => {
    const it_ = item({}, 4000)
    const takeId = it_.audioId
    const pendingCell = {
      ...it_.cell,
      attachments: {
        ...it_.cell.attachments,
        [takeId]: { ...it_.cell.attachments![takeId], pendingSync: true },
      },
    } as unknown as CellData
    render(
      <TargetAudioLane
        {...base}
        items={[{ ...it_, cell: pendingCell }]}
        loadingCellId="c1"
        missingTakeKeys={C1_TAKE_MISSING}
      />,
    )
    expect(screen.getByTestId("tl-target-c1-missing")).toBeInTheDocument()
    expect(screen.queryByTestId("tl-target-c1-loading")).toBeNull()
    expect(screen.queryByTestId("tl-target-c1-saving")).toBeNull()
  })

  it("any left glyph pushes the hover mic button to the wider threshold", () => {
    // 1s at 40px/s = 40px wide: enough for the mic alone (28) but not beside
    // a corner glyph (46) — same arbitration the saving glyph pinned.
    render(
      <TargetAudioLane
        {...base}
        items={[item({}, 1000)]}
        missingTakeKeys={C1_TAKE_MISSING}
        onOpenRecording={() => {}}
      />,
    )
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
  })
})

describe("TargetAudioLane — truncation edge cases (SUB-48)", () => {
  it("a chip moved BEFORE its neighbour keeps its full width (no sliver)", () => {
    // c2 is dragged back to 5s, ahead of c1 at 10s. Clamping c2 to "the next
    // chip's start" would collapse it to nothing; it buries no one, so it
    // must draw in full.
    const moved = item({ startTime: 0, endTime: 40, metadata: { target_start_ms: 5000 } } as Partial<CellData>, 4000, "c2")
    render(<TargetAudioLane {...base} items={[moved, item({}, 4000)]} />)
    expect(parseFloat(screen.getByTestId("tl-target-c2").style.width)).toBeCloseTo(4 * 40)
    expect(screen.getByTestId("tl-target-c2")).not.toHaveAttribute("data-truncated")
  })

  it("a chip that ends exactly at the next chip's start is not marked truncated", () => {
    const first = item({ startTime: 10, endTime: 20 }, 10_000, "c1") // 10 → 20
    const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2") // starts at 20
    render(<TargetAudioLane {...base} items={[first, second]} />)
    expect(screen.getByTestId("tl-target-c1")).not.toHaveAttribute("data-truncated")
    expect(parseFloat(screen.getByTestId("tl-target-c1").style.width)).toBeCloseTo(10 * 40)
  })
})

describe("TargetAudioLane — corner affordances never collide (SUB-48)", () => {
  function pendingNarrow(durationMs: number): TargetAudioItem {
    const it = item({ startTime: 10, endTime: 20 }, durationMs)
    const cell = {
      ...it.cell,
      attachments: {
        ...it.cell.attachments,
        [it.audioId]: { ...it.cell.attachments![it.audioId], pendingSync: true },
      },
    } as unknown as CellData
    return { ...it, cell }
  }

  it("a narrow queued chip hides the mic button rather than stacking it on the saving glyph", () => {
    // 1s at 40px/s = 40px: wide enough for the mic button's old threshold,
    // too narrow to hold both it and the saving glyph.
    render(<TargetAudioLane {...base} items={[pendingNarrow(1000)]} onOpenRecording={vi.fn()} />)
    expect(screen.getByTestId("tl-target-c1-saving")).toBeInTheDocument()
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
  })

  it("a wide queued chip shows both", () => {
    render(<TargetAudioLane {...base} items={[pendingNarrow(4000)]} onOpenRecording={vi.fn()} />)
    expect(screen.getByTestId("tl-target-c1-saving")).toBeInTheDocument()
    expect(screen.getByTestId("tl-target-c1-record")).toBeInTheDocument()
  })

  // AQU-2235: the mic lives in the name bar now, from 60px wide (board 54).
  it("a not-yet-queued narrow chip keeps the mic button at its normal threshold", () => {
    const { unmount } = render(<TargetAudioLane {...base} items={[item({ startTime: 10, endTime: 20 }, 1500)]} onOpenRecording={vi.fn()} />)
    expect(screen.getByTestId("tl-target-c1-record")).toBeInTheDocument()
    unmount()
    render(<TargetAudioLane {...base} items={[item({ startTime: 10, endTime: 20 }, 1000)]} onOpenRecording={vi.fn()} />)
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// SUB-51 — a record button waiting in the empty space of an un-dubbed section
// ---------------------------------------------------------------------------

describe("TargetAudioLane — empty-slot record button (SUB-51)", () => {
  const emptyCell = (id: string, startTime = 30, endTime = 36): CellData =>
    ({ id, fileId: "f1", medium: "media", startTime, endTime, attachments: {} }) as unknown as CellData

  it("offers a record button spanning each dub-free section", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[item({}, 4000)]}
        emptyCells={[emptyCell("c9")]}
        onOpenRecording={vi.fn()}
      />,
    )
    const slot = screen.getByTestId("tl-target-empty-c9")
    expect(parseFloat(slot.style.left)).toBeCloseTo(30 * 40)
    expect(parseFloat(slot.style.width)).toBeCloseTo(6 * 40)
    expect(screen.getByTestId("tl-target-empty-c9-record")).toBeInTheDocument()
  })

  it("is left off for a role the take menu refuses Re-record (AQU-2585)", () => {
    render(
      <TargetAudioLane
        {...base}
        items={[]}
        emptyCells={[emptyCell("c9")]}
        onOpenRecording={vi.fn()}
        takeMenu={{ refusals: { reRecord: "Viewers cannot perform this action — you need at least Contributor access." } }}
      />,
    )
    expect(screen.queryByTestId("tl-target-empty-c9-record")).not.toBeInTheDocument()
  })

  it("opens the recorder on that cell and selects it, without seeking", () => {
    const onOpenRecording = vi.fn()
    const onSelect = vi.fn()
    const onSeek = vi.fn()
    render(
      <TargetAudioLane
        {...base}
        items={[]}
        emptyCells={[emptyCell("c9")]}
        onSelect={onSelect}
        onSeek={onSeek}
        onOpenRecording={onOpenRecording}
      />,
    )
    fireEvent.click(screen.getByTestId("tl-target-empty-c9-record"))
    expect(onOpenRecording).toHaveBeenCalledWith("c9")
    expect(onSelect).toHaveBeenCalledWith("c9")
    expect(onSeek).not.toHaveBeenCalled()
  })

  // AQU-2663 (Sam, Nov 19): AQU-2577's "make speech for this line" stays, but
  // as a SIBLING of the record button — the same TimelineSlotButton, same size
  // and class, lit by the same hot slot, side by side — instead of a dashed
  // ghost clip under it. A click picks the line and generates nothing;
  // Shift-click adds to the pick. A line with nothing to say gets no Make
  // speech, and a line being made cannot be picked again.
  describe("Make speech beside the record button (AQU-2663)", () => {
    const worded = (id: string, startTime = 30, endTime = 36) =>
      ({ ...emptyCell(id, startTime, endTime), translated: "هذا كان في البدء عند الله." }) as CellData
    const wired = (over: Record<string, unknown> = {}) => ({
      ...base,
      items: [],
      emptyCells: [worded("c9")],
      onSelect: vi.fn(),
      onOpenRecording: vi.fn(),
      onPickGhost: vi.fn(),
      ...over,
    })
    const rec = () => screen.getByTestId("tl-target-empty-c9-record")
    const speech = () => screen.getByTestId("tl-target-empty-c9-speech")

    // Review S2: the panel's hint names what is on the timeline now — lines —
    // not the old empty clip, and not the colour ✨ emoji.
    it("the Make speech panel's hint points at timeline lines, not an empty clip", () => {
      const text = String(audioStrings.keys["audio.makeSpeech.shiftHint"])
      expect(text).not.toMatch(/clip/i)
      expect(text).not.toContain("✨")
      expect(text).toMatch(/lines on the timeline/)
    })

    // Review N7: in Amharic, the narrow line's button and its Record item use
    // the record button's own verb (ይቅዱ), not a second word for "record".
    it("in Amharic, the narrow line's menu says record with the record button's verb", async () => {
      const { CATALOGS } = await import("@/lib/i18n/messages/all")
      const am = CATALOGS.am as Record<string, string>
      const verb = "ይቅዱ"
      expect(am["workspace.targetAudioLane.recordAudio"]).toContain(verb)
      expect(am["workspace.targetAudioLane.slotMenuRecord"]).toBe(verb)
      expect(am["workspace.targetAudioLane.slotMenu"]).toContain(verb)
      expect(am["workspace.targetAudioLane.slotMenuPicked"]).toContain(verb)
    })

    // AQU-2585, on this slot: a role the take menu refuses Re-record and
    // Regenerate (both save a take) is offered neither the mic nor Make
    // speech: a Commenter's every run would be refused.
    describe("for a role that may not save a take (AQU-2585)", () => {
      const NEED = "Commenters cannot perform this action — you need at least Contributor access."
      const REFUSED = { refusals: { reRecord: NEED, regenerate: NEED } }
      it("offers nothing: no mic, no Make speech, no menu", () => {
        render(<TargetAudioLane {...wired({ takeMenu: REFUSED })} />)
        expect(screen.queryByTestId("tl-target-empty-c9-record")).toBeNull()
        expect(screen.queryByTestId("tl-target-empty-c9-menu")).toBeNull()
        expect(screen.queryByTestId("tl-target-empty-c9")?.querySelectorAll("button") ?? []).toHaveLength(0)
      })

      it("offers nothing on a line with no words", () => {
        render(<TargetAudioLane {...wired({ takeMenu: REFUSED, emptyCells: [emptyCell("c9", 30, 36)] })} />)
        expect(screen.queryByTestId("tl-target-empty-c9")?.querySelectorAll("button") ?? []).toHaveLength(0)
      })
    })

    it("draws no ghost clip", () => {
      render(<TargetAudioLane {...wired()} />)
      expect(screen.queryByTestId("tl-target-ghost-c9")).toBeNull()
      expect(document.querySelector(".border-dashed")).toBeNull()
      expect(screen.getByTestId("tl-target-empty-c9").querySelectorAll("button")).toHaveLength(2)
    })

    it("sits side by side with the record button, never over it", () => {
      render(<TargetAudioLane {...wired()} />)
      const slot = screen.getByTestId("tl-target-empty-c9")
      // Same flex row, in order, record first: neither is taken out of flow.
      const row = rec().parentElement!
      expect(speech().parentElement).toBe(row)
      expect(slot.contains(row)).toBe(true)
      expect(row.className).toMatch(/\bflex\b/)
      expect(row.className).toMatch(/\bgap-1\b/)
      expect(row.className).not.toMatch(/flex-col/)
      expect(rec().compareDocumentPosition(speech()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      for (const b of [rec(), speech()]) {
        expect(b.className).not.toMatch(/\babsolute\b|\binset-0\b/)
        expect(b.className).toMatch(/\bshrink-0\b/)
      }
      // The pair is centred on the line, not pushed into a corner.
      expect(slot.className).toMatch(/\bjustify-center\b/)
      expect(slot.className).not.toMatch(/justify-end/)
    })

    // AQU-2663 spec §3: the PAIR is centred on the line (the slot is
    // justify-center and the row carries no offset), mic then ✨, 4px apart.
    // The drawn buttons' boxes are computed from the rendered slot, row and
    // sizes, so a leading margin or a size change fails it. Covers both
    // buttons (hover), the ✨ alone (a picked line at rest) and the mic alone
    // (a line with no words).
    const drawnBoxes = (id: string) => {
      const slot = screen.getByTestId(`tl-target-empty-${id}`)
      const slotW = parseFloat(slot.style.width)
      const row = screen.getByTestId(`tl-target-empty-${id}-record`).parentElement!
      const buttons = Array.from(row.querySelectorAll("button")).filter((b) => b.getAttribute("data-folded") !== "true")
      const m = parseFloat(row.style.marginInlineStart || "0")
      const widths = buttons.map((b) => parseFloat(b.style.width))
      const rowW = m + widths.reduce((a, b) => a + b, 0) + 4 * (buttons.length - 1)
      let x = (slotW - rowW) / 2 + m // justify-center
      const boxes = buttons.map((b, i) => {
        const box = { id: b.getAttribute("data-testid")!, left: x, right: x + widths[i] }
        x = box.right + 4
        return box
      })
      return { slotW, boxes }
    }
    const centreOf = (boxes: { left: number; right: number }[]) => (boxes[0].left + boxes[boxes.length - 1].right) / 2

    it("centres the pair on the line, on wide lines and the narrowest that holds it", () => {
      // The pair needs 68px: two 28px buttons, the 4px gap, 4px each side.
      // 1.75s at 40px/s = 70px.
      for (const [start, end] of [[30, 36], [30, 31.75]] as const) {
        const { unmount } = render(<TargetAudioLane {...wired({ emptyCells: [worded("c9", start, end)] })} />)
        fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
        const { slotW, boxes } = drawnBoxes("c9")
        expect(boxes.map((b) => b.id)).toEqual(["tl-target-empty-c9-record", "tl-target-empty-c9-speech"])
        expect(centreOf(boxes)).toBeCloseTo(slotW / 2)
        expect(boxes[1].left).toBeGreaterThan(boxes[0].right)
        unmount()
      }
    })

    it("centres the sparkle alone on a picked line at rest, and the pair on hover", () => {
      render(<TargetAudioLane {...wired({ pickedGhostIds: new Set(["c9"]) })} />)
      let { slotW, boxes } = drawnBoxes("c9")
      expect(boxes.map((b) => b.id)).toEqual(["tl-target-empty-c9-speech"])
      expect(centreOf(boxes)).toBeCloseTo(slotW / 2)
      fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
      ;({ slotW, boxes } = drawnBoxes("c9"))
      expect(boxes).toHaveLength(2)
      expect(centreOf(boxes)).toBeCloseTo(slotW / 2)
    })

    it("centres the mic alone on a line with no words", () => {
      render(<TargetAudioLane {...wired({ emptyCells: [emptyCell("c9")] })} />)
      fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
      const { slotW, boxes } = drawnBoxes("c9")
      expect(boxes.map((b) => b.id)).toEqual(["tl-target-empty-c9-record"])
      expect(centreOf(boxes)).toBeCloseTo(slotW / 2)
    })

    // Review S4: while the pointer is on a line, its slot is lifted over the
    // neighbouring clips (even a selected one), so the overhang on a narrow
    // line stays reachable. Not at rest, and not merely for being picked:
    // real clips keep the pointer otherwise.
    it("lifts the slot over the clips only while the pointer is on it", () => {
      render(<TargetAudioLane {...wired({ emptyCells: [worded("c9"), worded("c10", 40, 46)], pickedGhostIds: new Set(["c10"]) })} />)
      const slot = screen.getByTestId("tl-target-empty-c9")
      expect(slot.style.zIndex).toBe("")
      fireEvent.pointerEnter(slot)
      expect(Number(slot.style.zIndex)).toBeGreaterThan(1000)
      expect(Number(slot.style.zIndex)).toBeLessThan(2000)
      expect(screen.getByTestId("tl-target-empty-c10").style.zIndex).toBe("")
      fireEvent.pointerLeave(slot)
      expect(slot.style.zIndex).toBe("")
    })

    it("is the same size, shape and class as the record button", () => {
      render(<TargetAudioLane {...wired()} />)
      expect(speech().style.width).toBe(rec().style.width)
      expect(speech().style.height).toBe(rec().style.height)
      expect(speech().className).toBe(rec().className)
      fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
      expect(speech().className).toBe(rec().className)
      expect(speech().getAttribute("aria-label")).toBe("Pick this line to make its speech. Shift-click to pick several.")
    })

    it("shows and hides together with the record button", () => {
      const { rerender } = render(<TargetAudioLane {...wired()} />)
      const slot = screen.getByTestId("tl-target-empty-c9")
      expect(rec()).not.toHaveAttribute("data-hot")
      expect(speech()).not.toHaveAttribute("data-hot")
      expect(speech().className).toMatch(/\bopacity-0\b/)
      fireEvent.pointerEnter(slot)
      expect(rec()).toHaveAttribute("data-hot", "true")
      expect(speech()).toHaveAttribute("data-hot", "true")
      fireEvent.pointerLeave(slot)
      expect(rec()).not.toHaveAttribute("data-hot")
      expect(speech()).not.toHaveAttribute("data-hot")
      fireEvent.pointerEnter(slot)
      rerender(<TargetAudioLane {...wired()} viewStartSec={12} viewEndSec={112} />)
      expect(speech()).not.toHaveAttribute("data-hot")
    })

    // AQU-2663 (agreed Nov 19, revised after the zoomed-out shots): a picked
    // line, or one being made, keeps its ✨ showing with the pointer away —
    // ALONE, centred on the line, pressed or busy. The mic is not drawn and
    // takes no room until that line is hovered, when the pair comes back with
    // the mic centred. Every other empty line shows its pair only on hover.
    it("keeps only the sparkle showing on a picked or in-progress line at rest; the mic returns on hover", () => {
      const props = wired({
        emptyCells: [worded("c9", 30, 36), worded("c10", 40, 46), worded("c11", 50, 56)],
        pickedGhostIds: new Set(["c9"]),
        makingSpeechCellIds: new Set(["c11"]),
      })
      render(<TargetAudioLane {...props} />)
      const btn = (id: string, kind: "record" | "speech") => screen.getByTestId(`tl-target-empty-${id}-${kind}`)
      // Folded: the mic is still in the DOM (so Tab can reach it) but out of
      // flow, 0×0, taking no room.
      const folded = (id: string) => {
        const b = screen.getByTestId(`tl-target-empty-${id}-record`)
        return b.getAttribute("data-folded") === "true" && b.style.width === "0px" && /(^| )absolute( |$)/.test(b.className)
      }
      const rowOf = (id: string) => btn(id, "speech").parentElement!
      for (const id of ["c9", "c11"]) {
        expect(btn(id, "speech")).toHaveAttribute("data-hot", "true")
        expect(folded(id)).toBe(true)
        expect(rowOf(id).style.marginInlineStart).toBe("")
      }
      expect(btn("c9", "speech")).toHaveAttribute("aria-pressed", "true")
      expect(btn("c11", "speech")).toHaveAttribute("data-busy", "true")
      // An unpicked line: both there, neither lit.
      expect(btn("c10", "record")).not.toHaveAttribute("data-hot")
      expect(btn("c10", "speech")).not.toHaveAttribute("data-hot")
      expect(btn("c10", "speech")).toHaveAttribute("aria-pressed", "false")

      // Hovering the picked line brings the mic back beside it, the pair centred.
      fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
      expect(btn("c9", "record")).toHaveAttribute("data-hot", "true")
      expect(folded("c9")).toBe(false)
      expect(btn("c9", "speech")).toHaveAttribute("data-hot", "true")
      expect(rowOf("c9").style.marginInlineStart).toBe("")
      expect(folded("c11")).toBe(true)
      fireEvent.pointerLeave(screen.getByTestId("tl-target-empty-c9"))
      expect(folded("c9")).toBe(true)
      expect(btn("c9", "speech")).toHaveAttribute("data-hot", "true")

      // Hovering an unpicked line lights its pair and leaves the picked ✨ lit.
      fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c10"))
      expect(btn("c10", "record")).toHaveAttribute("data-hot", "true")
      expect(btn("c10", "speech")).toHaveAttribute("data-hot", "true")
      expect(btn("c9", "speech")).toHaveAttribute("data-hot", "true")
      expect(folded("c9")).toBe(true)
    })

    // Keyboard focus counts as hover: focus on the line (its ✨, or the
    // folded mic Tab lands on first) unfolds the mic beside it, lit, mic
    // centred — so Tab reaches it. Focus leaving the line folds it again.
    it("on a picked line, keyboard focus brings the mic back, and Tab can reach it", () => {
      render(<TargetAudioLane {...wired({ pickedGhostIds: new Set(["c9"]) })} />)
      const row = () => speech().parentElement!
      expect(rec().getAttribute("data-folded")).toBe("true")
      // The folded mic is still a focusable button, first in the line.
      expect(rec().tabIndex).toBe(0)
      expect(rec().compareDocumentPosition(speech()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

      act(() => speech().focus())
      expect(rec()).not.toHaveAttribute("data-folded")
      expect(rec()).toHaveAttribute("data-hot", "true")
      expect(row().style.marginInlineStart).toBe("")
      expect(Number(screen.getByTestId("tl-target-empty-c9").style.zIndex)).toBeGreaterThan(1000)

      // Focus moving within the line keeps it open.
      act(() => rec().focus())
      expect(document.activeElement).toBe(rec())
      expect(rec()).not.toHaveAttribute("data-folded")

      // Focus leaving the line folds the mic again; the ✨ stays lit.
      act(() => rec().blur())
      expect(rec().getAttribute("data-folded")).toBe("true")
      expect(row().style.marginInlineStart).toBe("")
      expect(speech()).toHaveAttribute("data-hot", "true")

      // Tab landing on the folded mic itself unfolds it too.
      act(() => rec().focus())
      expect(document.activeElement).toBe(rec())
      expect(rec()).not.toHaveAttribute("data-folded")
    })

    // Only KEYBOARD focus counts as hover. A mouse click leaves focus on the
    // clicked button, and the browser says that focus is not :focus-visible;
    // happy-dom treats every focus as visible, so the mouse case stubs the
    // platform answer the way Chrome gives it after a click.
    it("after a mouse click on the sparkle, the pair hides when the pointer leaves", async () => {
      const user = userEvent.setup()
      render(<TargetAudioLane {...wired()} />)
      const slot = screen.getByTestId("tl-target-empty-c9")
      const realMatches = Element.prototype.matches
      const spy = vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, sel: string) {
        return sel === ":focus-visible" ? false : realMatches.call(this, sel)
      })
      try {
        fireEvent.pointerEnter(slot)
        await user.click(speech())
        expect(document.activeElement).toBe(speech())
        fireEvent.pointerLeave(slot)
      } finally {
        spy.mockRestore()
      }
      expect(rec()).not.toHaveAttribute("data-hot")
      expect(speech()).not.toHaveAttribute("data-hot")
      expect(slot.style.zIndex).toBe("")
    })

    it("after Tab onto the line, the pair shows and the line is lifted", async () => {
      const user = userEvent.setup()
      render(<TargetAudioLane {...wired()} />)
      await user.tab()
      expect(document.activeElement).toBe(rec())
      expect(rec()).toHaveAttribute("data-hot", "true")
      expect(speech()).toHaveAttribute("data-hot", "true")
      expect(Number(screen.getByTestId("tl-target-empty-c9").style.zIndex)).toBeGreaterThan(1000)
      await user.tab()
      expect(document.activeElement).toBe(speech())
      expect(rec()).toHaveAttribute("data-hot", "true")
    })

    // The zoomed-out case that overlapped (shot 3d): 25px lines 40px apart,
    // three picked. Too narrow for the pair, each line shows ONE button that
    // fits inside it (17px: 25 less 4px each side), lit as picked.
    it("at 25px lines, three picked lines at rest each show one button inside the line", () => {
      const ids = ["c9", "c10", "c11"]
      render(<TargetAudioLane {...wired({
        emptyCells: ids.map((id, i) => worded(id, 30 + i, 30.625 + i)),
        pickedGhostIds: new Set(ids),
      })} />)
      for (const id of ids) {
        const slot = screen.getByTestId(`tl-target-empty-${id}`)
        expect(parseFloat(slot.style.width)).toBeCloseTo(25)
        const one = screen.getByTestId(`tl-target-empty-${id}-menu`)
        expect(one.style.width).toBe("17px")
        expect(one).toHaveAttribute("data-hot", "true")
        expect(one).toHaveAttribute("data-picked", "true")
        expect(slot.querySelectorAll("button")).toHaveLength(1)
        expect(slot.className).toMatch(/\bjustify-center\b/)
      }
    })

    // AQU-2663 (Sam, Nov 19, shot 2: "This won't do for narrow... chips"):
    // what a line offers fits INSIDE it. Too narrow for the pair → ONE button
    // inside the line with a menu (Record, Make speech). Too narrow even for
    // that → nothing at rest; on hover or keyboard focus it is revealed over
    // the line and empty space only, never over a neighbouring clip.
    describe("narrow lines", () => {
      // 1s at 40px/s = 40px: too narrow for the 68px pair, room for one 28px.
      const narrow = (id = "c9") => worded(id, 30, 31)
      // 0.25s = 10px: under the 16px floor plus its margin.
      const tiny = (id = "c9") => worded(id, 30, 30.25)
      const one = () => screen.getByTestId("tl-target-empty-c9-menu")
      const slot = () => screen.getByTestId("tl-target-empty-c9")
      const glyph = (el: HTMLElement) => el.querySelector("svg")?.getAttribute("class") ?? ""

      it("a line too narrow for the pair shows one button, inside the line", () => {
        render(<TargetAudioLane {...wired({ emptyCells: [narrow()] })} />)
        expect(screen.queryByTestId("tl-target-empty-c9-record")).toBeNull()
        expect(screen.queryByTestId("tl-target-empty-c9-speech")).toBeNull()
        expect(slot().querySelectorAll("button")).toHaveLength(1)
        expect(one().style.width).toBe("28px")
        expect(parseFloat(one().style.width) + 8).toBeLessThanOrEqual(parseFloat(slot().style.width))
        expect(one()).toHaveAttribute("aria-haspopup", "menu")
        // At rest its glyph is a small downward caret (Sam, Nov 19): it opens
        // a menu. Not the mic (only one of its two choices), not a plus (reads
        // as "add a line here").
        expect(glyph(one())).toMatch(/lucide-chevron-down\b/)
        expect(glyph(one())).not.toMatch(/lucide-mic\b|plus/)
        expect(one().getAttribute("aria-label")).toBe("Record or make speech for this line")
        // Invisible at rest like the pair, lit with the pointer on the line.
        expect(one()).not.toHaveAttribute("data-hot")
        fireEvent.pointerEnter(slot())
        expect(one()).toHaveAttribute("data-hot", "true")
      })

      it("shrinks to fit inside the line, down to 16px", () => {
        // 0.6s = 24px: 16px plus 4px each side.
        render(<TargetAudioLane {...wired({ emptyCells: [worded("c9", 30, 30.6)] })} />)
        expect(one().style.width).toBe("16px")
        expect(one()).not.toHaveAttribute("data-folded")
      })

      it("its menu records or picks the line, by mouse", async () => {
        const user = userEvent.setup()
        const props = wired({ emptyCells: [narrow()] })
        render(<TargetAudioLane {...props} />)
        await user.click(one())
        const items = await screen.findAllByRole("menuitem")
        expect(items.map((i) => i.textContent)).toEqual(["Record", "Make speech"])
        await user.click(screen.getByRole("menuitem", { name: "Record" }))
        expect(props.onOpenRecording).toHaveBeenCalledWith("c9")
        expect(props.onSelect).toHaveBeenCalledWith("c9")
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

        await user.click(one())
        await user.click(await screen.findByRole("menuitem", { name: "Make speech" }))
        expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: false })
      })

      it("Shift, Ctrl or Cmd on Make speech adds or removes, without selecting", async () => {
        const user = userEvent.setup()
        for (const key of ["Shift", "Control", "Meta"]) {
          const props = wired({ emptyCells: [narrow()] })
          const { unmount } = render(<TargetAudioLane {...props} />)
          await user.click(one())
          const item = await screen.findByRole("menuitem", { name: "Make speech" })
          await user.keyboard(`{${key}>}`)
          await user.click(item)
          await user.keyboard(`{/${key}}`)
          expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: true })
          expect(props.onSelect).not.toHaveBeenCalled()
          unmount()
        }
      })

      it("its menu works from the keyboard: Enter or Space opens, arrows move, Esc closes", async () => {
        const user = userEvent.setup()
        const props = wired({ emptyCells: [narrow()] })
        render(<TargetAudioLane {...props} />)
        await user.tab()
        expect(document.activeElement).toBe(one())
        expect(one()).toHaveAttribute("data-hot", "true")
        await user.keyboard("{Enter}")
        expect(await screen.findByRole("menu")).toBeInTheDocument()
        await user.keyboard("{Escape}")
        await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
        expect(document.activeElement).toBe(one())
        await user.keyboard(" ")
        expect(await screen.findByRole("menu")).toBeInTheDocument()
        // Opened from the keyboard, the first item takes focus.
        await waitFor(() => expect(document.activeElement?.textContent).toBe("Record"))
        await user.keyboard("{ArrowDown}")
        await waitFor(() => expect(document.activeElement?.textContent).toBe("Make speech"))
        await user.keyboard("{ArrowUp}")
        await waitFor(() => expect(document.activeElement?.textContent).toBe("Record"))
        await user.keyboard("{ArrowDown}")
        await waitFor(() => expect(document.activeElement?.textContent).toBe("Make speech"))
        await user.keyboard("{Enter}")
        expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: false })
        expect(props.onOpenRecording).not.toHaveBeenCalled()
      })

      // Review S2: a zoom or scroll forgets the open menu, as it forgets
      // hover — so the line is not left lit, and the menu never reopens itself.
      it("a zoom forgets the open menu: nothing stays lit, and it does not reopen", async () => {
        const user = userEvent.setup()
        const props = wired({ emptyCells: [narrow()] })
        const { rerender } = render(<TargetAudioLane {...props} />)
        await user.click(one())
        expect(await screen.findByRole("menu")).toBeInTheDocument()
        // Zoomed in, the line now holds the pair.
        rerender(<TargetAudioLane {...props} pxPerSec={100} />)
        fireEvent.pointerLeave(slot())
        expect(screen.getByTestId("tl-target-empty-c9-record")).not.toHaveAttribute("data-hot")
        expect(screen.getByTestId("tl-target-empty-c9-speech")).not.toHaveAttribute("data-hot")
        expect(slot().style.zIndex).toBe("")
        rerender(<TargetAudioLane {...props} pxPerSec={40} />)
        await act(async () => { await Promise.resolve() })
        expect(screen.queryByRole("menu")).toBeNull()
        expect(one()).not.toHaveAttribute("data-hot")
      })

      it("a scroll forgets the open menu: scrolled back, it does not reopen", async () => {
        const user = userEvent.setup()
        const props = wired({ emptyCells: [narrow()] })
        const { rerender } = render(<TargetAudioLane {...props} />)
        await user.click(one())
        expect(await screen.findByRole("menu")).toBeInTheDocument()
        rerender(<TargetAudioLane {...props} viewStartSec={50} viewEndSec={150} />)
        expect(screen.queryByTestId("tl-target-empty-c9")).toBeNull()
        rerender(<TargetAudioLane {...props} />)
        await act(async () => { await Promise.resolve() })
        expect(screen.queryByRole("menu")).toBeNull()
        expect(one()).not.toHaveAttribute("data-hot")
      })

      // Review N3: the menu is portalled, but React still bubbles its events
      // up the lane; a right-click or press in it must not reach the track.
      it("right-clicks and presses in its menu do not reach the track", async () => {
        const user = userEvent.setup()
        const onTrackPointerDown = vi.fn()
        const onTrackContextMenu = vi.fn()
        render(
          <div onPointerDown={onTrackPointerDown} onContextMenu={onTrackContextMenu}>
            <TargetAudioLane {...wired({ emptyCells: [narrow()] })} />
          </div>,
        )
        await user.click(one())
        const item = await screen.findByRole("menuitem", { name: "Record" })
        onTrackPointerDown.mockClear()
        fireEvent.pointerDown(item)
        fireEvent.contextMenu(item)
        expect(onTrackPointerDown).not.toHaveBeenCalled()
        expect(onTrackContextMenu).not.toHaveBeenCalled()
      })

      // Sam, Nov 19: "Let's have it open on click or hover. Hovering
      // specifically over the button that shows up." The app's dropdown opens
      // on hovering the BUTTON (not the line) after a 150ms intent delay,
      // stays open while the pointer travels into the menu, and closes 200ms
      // after it leaves both. Mouse only: touch opens it by tapping.
      describe("opens on hovering the button", () => {
        beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: false }) })
        afterEach(() => { vi.useRealTimers() })
        // Plain events: user-event's pointer API stalls under fake timers.
        const hover = (el: Element, pointerType = "mouse") => {
          fireEvent.pointerOver(el, { pointerType })
          fireEvent.pointerEnter(el, { pointerType })
          fireEvent.mouseOver(el)
          fireEvent.mouseEnter(el)
          fireEvent.pointerMove(el, { pointerType })
          fireEvent.mouseMove(el)
        }
        const unhover = (el: Element) => {
          fireEvent.pointerOut(el, { pointerType: "mouse" })
          fireEvent.pointerLeave(el, { pointerType: "mouse" })
          fireEvent.mouseOut(el)
          fireEvent.mouseLeave(el)
        }
        const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
        const menu = () => screen.queryByRole("menu")

        it("after a 150ms intent delay", async () => {
          render(<TargetAudioLane {...wired({ emptyCells: [narrow()] })} />)
          hover(one())
          await wait(100)
          expect(menu()).toBeNull()
          await wait(80)
          expect(menu()).not.toBeNull()
        })

        it("not when the pointer passes over and leaves before the delay", async () => {
          render(<TargetAudioLane {...wired({ emptyCells: [narrow()] })} />)
          hover(one())
          await wait(80)
          unhover(one())
          await wait(500)
          expect(menu()).toBeNull()
        })

        it("not from hovering the line beside the button", async () => {
          render(<TargetAudioLane {...wired({ emptyCells: [narrow()] })} />)
          fireEvent.pointerEnter(slot(), { pointerType: "mouse" })
          fireEvent.mouseEnter(slot())
          fireEvent.mouseMove(slot())
          await wait(500)
          expect(menu()).toBeNull()
          expect(one()).toHaveAttribute("data-hot", "true")
        })

        it("stays open into the menu, closes after a grace once the pointer leaves both, and a return in the grace keeps it", async () => {
          render(<TargetAudioLane {...wired({ emptyCells: [narrow()] })} />)
          hover(one())
          await wait(200)
          const item = screen.getByRole("menuitem", { name: "Record" })
          hover(item)
          await wait(500)
          expect(menu()).not.toBeNull()
          // Out, and back within the grace.
          unhover(item)
          await wait(100)
          hover(one())
          await wait(500)
          expect(menu()).not.toBeNull()
          // Out of both for longer than the grace.
          unhover(one())
          await wait(300)
          expect(menu()).toBeNull()
        })

        it("not on touch: a touch pointer over the button opens nothing until it taps", async () => {
          render(<TargetAudioLane {...wired({ emptyCells: [narrow()] })} />)
          hover(one(), "touch")
          await wait(500)
          expect(menu()).toBeNull()
          fireEvent.click(one())
          await wait(0)
          expect(menu()).not.toBeNull()
        })

        it("a line with one action has no menu to hover open", async () => {
          render(<TargetAudioLane {...wired({ emptyCells: [emptyCell("c9", 30, 31)] })} />)
          hover(screen.getByTestId("tl-target-empty-c9-record"))
          await wait(500)
          expect(menu()).toBeNull()
        })
      })

      it("Shift+Enter on Make speech adds or removes from the keyboard too", async () => {
        const user = userEvent.setup()
        const props = wired({ emptyCells: [narrow()] })
        render(<TargetAudioLane {...props} />)
        await user.tab()
        await user.keyboard("{Enter}")
        await waitFor(() => expect(document.activeElement?.textContent).toBe("Record"))
        await user.keyboard("{ArrowDown}")
        await waitFor(() => expect(document.activeElement?.textContent).toBe("Make speech"))
        await user.keyboard("{Shift>}{Enter}{/Shift}")
        expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: true })
        expect(props.onSelect).not.toHaveBeenCalled()
      })

      it("shows picked and busy on the one button: the primary sparkle, then the spinner", () => {
        const { rerender } = render(<TargetAudioLane {...wired({ emptyCells: [narrow()], pickedGhostIds: new Set(["c9"]) })} />)
        expect(one()).toHaveAttribute("data-hot", "true")
        expect(one()).toHaveAttribute("data-picked", "true")
        expect(one().className).toMatch(/\btext-primary\b/)
        expect(glyph(one())).toMatch(/sparkles/)
        // Review S4: a screen reader hears the pick too, not only the colour.
        expect(one().getAttribute("aria-label")).toBe("Record or make speech for this line (picked)")
        rerender(<TargetAudioLane {...wired({ emptyCells: [narrow()], makingSpeechCellIds: new Set(["c9"]) })} />)
        expect(one()).toHaveAttribute("data-hot", "true")
        expect(one()).toHaveAttribute("data-busy", "true")
        expect(one().getAttribute("aria-label")).toBe("Making this line's speech…")
        expect(one().querySelector("[class*='animate-spin'], [role='status']")).not.toBeNull()
      })

      it("while busy, the menu still records but cannot make the speech again", async () => {
        const user = userEvent.setup()
        const props = wired({ emptyCells: [narrow()], makingSpeechCellIds: new Set(["c9"]) })
        render(<TargetAudioLane {...props} />)
        await user.click(one())
        const make = await screen.findByRole("menuitem", { name: "Make speech" })
        expect(make).toHaveAttribute("aria-disabled", "true")
        await user.click(make)
        expect(props.onPickGhost).not.toHaveBeenCalled()
      })

      it("a narrow line with no words shows the mic alone, with no menu", () => {
        const props = wired({ emptyCells: [emptyCell("c9", 30, 31)] })
        render(<TargetAudioLane {...props} />)
        expect(screen.queryByTestId("tl-target-empty-c9-menu")).toBeNull()
        const mic = screen.getByTestId("tl-target-empty-c9-record")
        expect(mic).not.toHaveAttribute("aria-haspopup")
        expect(mic.style.width).toBe("28px")
        fireEvent.click(mic)
        expect(props.onOpenRecording).toHaveBeenCalledWith("c9")
      })

      it("draws nothing for a line the person cannot edit", () => {
        render(<TargetAudioLane {...wired({ emptyCells: [narrow(), tiny("c10")], editable: false, pickedGhostIds: new Set(["c10"]) })} />)
        expect(screen.queryByTestId("tl-target-empty-c9")).toBeNull()
        expect(screen.queryByTestId("tl-target-empty-c10")).toBeNull()
        expect(screen.queryByTestId("tl-target-empty-c10-mark")).toBeNull()
      })

      describe("too narrow even for one button", () => {
        // Clips tight against both sides: 20..30s and 30.25..40s.
        const tight = [item({ startTime: 20, endTime: 30 }, 10000, "c1"), item({ startTime: 30.25, endTime: 40 }, 9750, "c2")]
        const box = () => screen.getByTestId("tl-target-empty-c9-box")
        const boxSpan = () => {
          const l = parseFloat(slot().style.left) + parseFloat(box().style.left)
          return { left: l, right: l + parseFloat(box().style.width) }
        }

        it("shows nothing at rest, and still lets Tab reach it", async () => {
          const user = userEvent.setup()
          render(<TargetAudioLane {...wired({ emptyCells: [tiny()] })} />)
          expect(one()).toHaveAttribute("data-folded", "true")
          expect(one()).not.toHaveAttribute("data-hot")
          expect(screen.queryByTestId("tl-target-empty-c9-mark")).toBeNull()
          await user.tab()
          expect(document.activeElement).toBe(one())
          expect(one()).not.toHaveAttribute("data-folded")
          expect(one()).toHaveAttribute("data-hot", "true")
        })

        // Review N2: hidden, the box catches no pointer (the line itself is
        // the hover zone), so it cannot light or block what is beside it.
        it("at rest its box catches no pointer; revealed, it does", () => {
          render(<TargetAudioLane {...wired({ emptyCells: [tiny()], items: [tight[0]] })} />)
          expect(box().className.split(" ")).toContain("pointer-events-none")
          expect(slot().className).not.toMatch(/pointer-events-none/)
          fireEvent.pointerEnter(slot())
          expect(box().className.split(" ")).not.toContain("pointer-events-none")
        })

        it("on hover, appears over the line and empty space at 16px, unclipped when there is room", () => {
          render(<TargetAudioLane {...wired({ emptyCells: [tiny()], items: [tight[0]] })} />)
          fireEvent.pointerEnter(slot())
          expect(one()).not.toHaveAttribute("data-folded")
          expect(one().style.width).toBe("16px")
          // The clip on the left ends at the line's start (1200px): the box
          // starts there and runs into the empty space on the right.
          expect(boxSpan()).toEqual({ left: 1200, right: 1216 })
          expect(box().className).not.toMatch(/overflow-hidden/)
        })

        it("with clips tight on both sides, is clipped to the line and never covers either", () => {
          render(<TargetAudioLane {...wired({ emptyCells: [tiny()], items: tight })} />)
          fireEvent.pointerEnter(slot())
          const c1 = screen.getByTestId("tl-target-c1")
          const c2 = screen.getByTestId("tl-target-c2")
          const c1Right = parseFloat(c1.style.left) + parseFloat(c1.style.width)
          expect(boxSpan().left).toBeGreaterThanOrEqual(c1Right)
          expect(boxSpan().right).toBeLessThanOrEqual(parseFloat(c2.style.left))
          expect(boxSpan()).toEqual({ left: 1200, right: 1210 })
          expect(box().className).toMatch(/\boverflow-hidden\b/)
        })

        it("never covers a tiny take drawn wider than its audio (its 10px minimum)", () => {
          // A 0.1s take (4px of audio) at 29.9..30s is drawn 10px wide, out to
          // 1206px, over the start of the empty line at 1200..1210px.
          const short = item({ startTime: 29.9, endTime: 30 }, 100, "c1")
          render(<TargetAudioLane {...wired({ emptyCells: [tiny()], items: [short] })} />)
          fireEvent.pointerEnter(slot())
          const c1 = screen.getByTestId("tl-target-c1")
          const c1Right = parseFloat(c1.style.left) + parseFloat(c1.style.width)
          expect(c1Right).toBeCloseTo(1206)
          expect(boxSpan().left).toBeGreaterThanOrEqual(c1Right - 0.001)
        })

        it("a picked line at rest shows a thin primary mark inside the line, not the sparkle", () => {
          render(<TargetAudioLane {...wired({ emptyCells: [tiny()], items: tight, pickedGhostIds: new Set(["c9"]) })} />)
          const mark = screen.getByTestId("tl-target-empty-c9-mark")
          expect(slot().contains(mark)).toBe(true)
          expect(mark.className).toMatch(/\bbg-primary\b/)
          expect(mark.className).toMatch(/\bpointer-events-none\b/)
          expect(one()).toHaveAttribute("data-folded", "true")
          // On hover the button replaces the mark, showing the pick.
          fireEvent.pointerEnter(slot())
          expect(screen.queryByTestId("tl-target-empty-c9-mark")).toBeNull()
          expect(one()).toHaveAttribute("data-picked", "true")
          expect(glyph(one())).toMatch(/sparkles/)
          expect(one().getAttribute("aria-label")).toBe("Record or make speech for this line (picked)")
        })

        it("a busy line at rest shows the mark as busy; on hover, the spinner", () => {
          render(<TargetAudioLane {...wired({ emptyCells: [tiny()], makingSpeechCellIds: new Set(["c9"]) })} />)
          const mark = screen.getByTestId("tl-target-empty-c9-mark")
          expect(mark).toHaveAttribute("data-busy", "true")
          // Pulses only where motion is welcome.
          expect(mark.className.split(" ")).toContain("motion-safe:animate-pulse")
          expect(mark.className.split(" ")).not.toContain("animate-pulse")
          fireEvent.pointerEnter(slot())
          expect(one()).toHaveAttribute("data-busy", "true")
        })

        it("is laid out the same in a right-to-left interface", () => {
          const { unmount } = render(<TargetAudioLane {...wired({ emptyCells: [tiny()], items: [tight[0]] })} />)
          fireEvent.pointerEnter(slot())
          const ltr = boxSpan()
          unmount()
          render(<div dir="rtl"><TargetAudioLane {...wired({ emptyCells: [tiny()], items: [tight[0]] })} /></div>)
          fireEvent.pointerEnter(slot())
          expect(boxSpan()).toEqual(ltr)
        })
      })

      it("in a right-to-left interface, the one button stays inside the line and its menu lists Record first", async () => {
        const user = userEvent.setup()
        render(<div dir="rtl"><TargetAudioLane {...wired({ emptyCells: [narrow()] })} /></div>)
        expect(slot().className).toMatch(/\bjustify-center\b/)
        expect(parseFloat(one().style.width) + 8).toBeLessThanOrEqual(parseFloat(slot().style.width))
        await user.click(one())
        const items = await screen.findAllByRole("menuitem")
        expect(items.map((i) => i.textContent)).toEqual(["Record", "Make speech"])
      })
    })

    it("on a short row shrinks with the record button", () => {
      render(
        <RowMetricsContext.Provider value={{ rowH: 30, chipH: 22, chipPad: chipPadPx(30) }}>
          <TargetAudioLane {...wired()} />
        </RowMetricsContext.Provider>,
      )
      expect(rec().style.width).toBe("18px")
      expect(speech().style.width).toBe("18px")
    })

    it("picks the line like dev's ghost did, and Shift-click picks several", () => {
      const props = wired({ emptyCells: [worded("c9"), emptyCell("c10", 40, 46)] })
      const { rerender } = render(<TargetAudioLane {...props} />)
      // A line with nothing to say has only its record button.
      expect(screen.queryByTestId("tl-target-empty-c10-speech")).toBeNull()
      expect(screen.getByTestId("tl-target-empty-c10-record")).toBeInTheDocument()
      fireEvent.click(speech())
      expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: false })
      expect(props.onSelect).toHaveBeenCalledWith("c9")
      props.onSelect.mockClear()
      fireEvent.click(speech(), { shiftKey: true })
      expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: true })
      expect(props.onSelect).not.toHaveBeenCalled()
      // Ctrl and ⌘ add or remove the same way, without selecting.
      fireEvent.click(speech(), { ctrlKey: true })
      expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: true })
      fireEvent.click(speech(), { metaKey: true })
      expect(props.onPickGhost).toHaveBeenLastCalledWith("c9", { additive: true })
      expect(props.onPickGhost).toHaveBeenCalledTimes(4)
      expect(props.onSelect).not.toHaveBeenCalled()
      expect(props.onOpenRecording).not.toHaveBeenCalled()

      rerender(<TargetAudioLane {...props} pickedGhostIds={new Set(["c9"])} />)
      expect(speech()).toHaveAttribute("aria-pressed", "true")
      // Review S1: the pressed state is SEEN, not only announced — primary
      // glyph and outline. The mic is not a toggle and says nothing.
      expect(speech().className).toMatch(/(^| )aria-pressed:text-primary( |$)/)
      expect(speech().className).toMatch(/(^| )aria-pressed:ring-primary\/50( |$)/)
      // At rest a picked line shows its ✨ alone; on hover the mic is back.
      fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
      expect(rec()).not.toHaveAttribute("aria-pressed")
      rerender(<TargetAudioLane {...props} makingSpeechCellIds={new Set(["c9"])} />)
      // Review S3: busy is aria-disabled, NOT natively disabled — a disabled
      // child makes AppTooltip open its "why unavailable" note, with the pick
      // sentence in it. The label says what is happening, the spinner shows
      // it, and a click does nothing.
      expect(speech()).not.toBeDisabled()
      expect(speech()).toHaveAttribute("aria-disabled", "true")
      expect(speech()).toHaveAttribute("data-busy", "true")
      expect(speech()).toHaveAttribute("aria-label", "Making this line's speech…")
      expect(speech().querySelector('[data-slot="spinner"]')).not.toBeNull()
      props.onPickGhost.mockClear()
      props.onSelect.mockClear()
      fireEvent.click(speech())
      expect(props.onPickGhost).not.toHaveBeenCalled()
      expect(props.onSelect).not.toHaveBeenCalled()
    })

    it("follows the record button's permission: neither is drawn when the lane is read-only", () => {
      const { rerender } = render(<TargetAudioLane {...wired({ editable: false })} />)
      expect(screen.queryByTestId("tl-target-empty-c9-record")).toBeNull()
      expect(screen.queryByTestId("tl-target-empty-c9-speech")).toBeNull()
      rerender(<TargetAudioLane {...wired()} />)
      expect(rec()).toBeInTheDocument()
      expect(speech()).toBeInTheDocument()
    })
  })

  it("is absent when read-only, unwired, or the section is a sliver", () => {
    const { rerender } = render(
      <TargetAudioLane {...base} items={[]} emptyCells={[emptyCell("c9")]} editable={false} onOpenRecording={vi.fn()} />,
    )
    expect(screen.queryByTestId("tl-target-empty-c9")).toBeNull()

    rerender(<TargetAudioLane {...base} items={[]} emptyCells={[emptyCell("c9")]} />)
    expect(screen.queryByTestId("tl-target-empty-c9")).toBeNull()

    // 0.1s at 40px/s = 4px, under MIN_SLOT_PX.
    rerender(
      <TargetAudioLane {...base} items={[]} emptyCells={[emptyCell("c9", 30, 30.1)]} onOpenRecording={vi.fn()} />,
    )
    expect(screen.queryByTestId("tl-target-empty-c9")).toBeNull()
  })

  // Round 9: this used to be suppressed. The floor was 24px in three separate
  // copies, which meant that zooming out silently took the record button away
  // from most sections — Sam read it as "the button doesn't show up on shorter
  // sections". The rule is the 0.2-SECOND floor; the pixel gate only exists to
  // stop offering a button over a sliver.
  it("a 20px section still offers its button — the pixel floor is 5px, not 24px", () => {
    // 0.5s at 40px/s.
    render(
      <TargetAudioLane {...base} items={[]} emptyCells={[emptyCell("c9", 30, 30.5)]} onOpenRecording={vi.fn()} />,
    )
    expect(screen.getByTestId("tl-target-empty-c9")).toBeInTheDocument()
  })

  it("uses a testid distinct from a real chip's, so a dub-free cell still has no chip", () => {
    render(<TargetAudioLane {...base} items={[]} emptyCells={[emptyCell("c9")]} onOpenRecording={vi.fn()} />)
    expect(screen.queryByTestId("tl-target-c9")).toBeNull()
    expect(screen.getByTestId("tl-target-empty-c9")).toBeInTheDocument()
  })

  it("skips sections scrolled out of view", () => {
    render(
      <TargetAudioLane
        {...base}
        viewStartSec={0}
        viewEndSec={20}
        items={[]}
        emptyCells={[emptyCell("c9", 40, 46)]}
        onOpenRecording={vi.fn()}
      />,
    )
    expect(screen.queryByTestId("tl-target-empty-c9")).toBeNull()
  })
})

// Round 9: both kinds of record slot share ONE hot key, so an add-and-record
// slot over a silence and an empty-section slot can never both be lit. See
// TimelineSlotButton's header for the bug that forced this off CSS `:hover`.
describe("TargetAudioLane — which record slot is hot", () => {
  const emptyCell = (id: string, startTime = 30, endTime = 36): CellData =>
    ({ id, fileId: "f1", original: "", translated: "", medium: "media", startTime, endTime }) as unknown as CellData
  const both = {
    ...base,
    items: [],
    emptyCells: [emptyCell("c9", 30, 34)],
    emptySpans: [{ startSec: 1, endSec: 5 }],
    onOpenRecording: vi.fn(),
    onAddLineAndRecord: vi.fn(),
  }
  const lit = () => document.querySelectorAll('[data-hot="true"]').length

  it("lights one slot at a time across BOTH kinds", () => {
    render(<TargetAudioLane {...both} />)
    fireEvent.pointerEnter(screen.getByTestId("tl-target-add-1"))
    expect(screen.getByTestId("tl-target-add-1-record")).toHaveAttribute("data-hot", "true")
    expect(lit()).toBe(1)

    fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
    expect(screen.getByTestId("tl-target-empty-c9-record")).toHaveAttribute("data-hot", "true")
    expect(lit()).toBe(1)
  })

  it("scrolling the track forgets which was hot", () => {
    const { rerender } = render(<TargetAudioLane {...both} />)
    fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-c9"))
    expect(lit()).toBe(1)
    rerender(<TargetAudioLane {...both} viewStartSec={12} viewEndSec={112} />)
    expect(lit()).toBe(0)
  })

  it("leaving clears it", () => {
    render(<TargetAudioLane {...both} />)
    fireEvent.pointerEnter(screen.getByTestId("tl-target-add-1"))
    fireEvent.pointerLeave(screen.getByTestId("tl-target-add-1"))
    expect(lit()).toBe(0)
  })
})

// Round 9b: the dub chip follows the same corner rule as every other chip, with
// its own smaller cap (it was rounded-md, not rounded-lg).
describe("TargetAudioLane — chip corners", () => {
  it("a wide dub chip keeps its 6px corner; a narrow one sharpens", () => {
    const { unmount } = render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    // 4s at 40px/s = 160px, well past where the full corner is affordable.
    expect(parseFloat(screen.getByTestId("tl-target-c1").style.borderRadius)).toBe(6)
    unmount()

    // The same take at 4px/s = 16px wide. Same ramp, its own smaller cap.
    render(<TargetAudioLane {...base} pxPerSec={4} items={[item({}, 4000)]} />)
    const narrow = parseFloat(screen.getByTestId("tl-target-c1").style.borderRadius)
    expect(narrow).toBeCloseTo(chipRadiusPx(16, 6), 3)
    expect(narrow).toBeLessThan(6)
  })
})

// ── AQU-646 stage 2: the track's colour, and the sparkle that makes close
// tones safe ──────────────────────────────────────────────────────────────
//
// These two are one design, not two features. The palette's pairs are
// deliberately near neighbours in hue — they say "same track", not "different
// kind of clip" — which only works because the sparkle carries the
// recorded/generated distinction the tones no longer can.

describe("TargetAudioLane — the track's colour", () => {
  const classesOf = (id = "c1") => screen.getByTestId(`tl-target-${id}`).className

  const laneOf = () => screen.getByTestId("tl-target-lane")
  const hueOf = () => laneOf().style.getPropertyValue("--tl-track-hue")

  // AQU-646 stage 7: ONE HUE, THREE ALPHAS (Sam's own spec). The hue is set as
  // inherited custom properties on the LANE, and the chips wear literal classes
  // that read them — which is what keeps the warning states able to win.
  //
  // happy-dom does not resolve `var()`, so these assert the variable and the
  // class, never a computed colour. That is also the honest thing to pin: the
  // computed colour is the browser's job and the wiring is ours.
  it("publishes the hue and its alphas on the lane, for everything inside to read", () => {
    render(<TargetAudioLane {...base} color="cyan" items={[item({}, 4000)]} />)
    const style = laneOf().style
    expect(style.getPropertyValue("--tl-track-hue")).toBe("#00c3cd")
    expect(style.getPropertyValue("--tl-track-take")).toBe("rgba(0, 195, 205, 0.67)")
    expect(style.getPropertyValue("--tl-track-gen")).toBe("rgba(0, 195, 205, 0.33)")
    // THE LANE PAINTS NOTHING (Sam, 2026-08-27). It briefly wore a wash of its own;
    // that value went to the generated-voice chip instead, because a tinted
    // lane competed with the clips sitting on it.
    expect(laneOf().className).not.toContain("bg-[color:var(--tl-track")
  })

  // AQU-2235 (Sam, Oct 25, board 51): a 12% ground in a 26% frame, for a
  // recorded take and a generated voice alike.
  it("draws a take and a generated voice alike: a 12% ground in a 26% frame", () => {
    const { unmount } = render(<TargetAudioLane {...base} color="cyan" items={[item({}, 4000)]} />)
    expect(classesOf()).toContain("bg-[color:var(--tl-track-ground)]")
    expect(classesOf()).toContain("border-[color:var(--tl-track-frame)]")
    expect(laneOf().style.getPropertyValue("--tl-track-ground")).toBe("rgba(0, 195, 205, 0.12)")
    expect(laneOf().style.getPropertyValue("--tl-track-frame")).toBe("rgba(0, 195, 205, 0.26)")
    unmount()

    const generated = { ...item({}, 4000), kind: "generated" as const }
    render(<TargetAudioLane {...base} color="cyan" items={[generated]} />)
    expect(classesOf()).toContain("bg-[color:var(--tl-track-ground)]")
    // BOTH chips are washes now, so both read against the page rather than
    // against the hue — ink chosen for the hue would be wrong at these alphas.
    expect(classesOf()).toContain("text-foreground")
    expect(classesOf()).not.toContain("--tl-track-ink")
  })

  it("defaults to green for a track nobody has coloured", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    // AQU-2235: the new green, the recording bar's hue (was #40c06e).
    expect(hueOf()).toBe("#23c179")
  })

  it("takes a picked hex as readily as a preset id", () => {
    render(<TargetAudioLane {...base} color="123456" items={[item({}, 4000)]} />)
    expect(hueOf()).toBe("#123456")
  })

  // Every value already on disk is a two-part pair from the retired two-axis
  // palette. The first half wins; the second is dropped with the axis.
  it("reads a legacy pair by its first half", () => {
    render(<TargetAudioLane {...base} color="violet-magenta" items={[item({}, 4000)]} />)
    expect(hueOf()).toBe("#865deb")
  })

  // The server validates `color` as a PATTERN, not an enum, so that a newer
  // client's palette entry round-trips through an older one. This is the other
  // half of that bargain: the old client draws the default rather than nothing.
  it("falls back to the default for an id this build cannot name", () => {
    render(<TargetAudioLane {...base} color="ultramarine-2" items={[item({}, 4000)]} />)
    expect(hueOf()).toBe("#23c179")
  })

  // THE ONE THAT MATTERS MOST. `cn` resolves last-wins per utility group, and
  // the warning layers only beat the palette by sitting after it in the class
  // list. A palette applied at the wrong position — or one that introduced a
  // utility group the warnings do not also set — would leave a coloured track's
  // overlaps looking exactly like a track at rest.
  it("lets the at-fault red beat every palette entry", () => {
    for (const color of [undefined, "cyan", "amber", "coral", "123456", "green-teal", "default"]) {
      // c1 runs to 22.5, into c2's chip at 20 — the shape the overflow suite
      // above already pins, so this case is testing the COLOUR and nothing else.
      const first = item({}, 12500)
      const second = item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2")
      const { unmount } = render(<TargetAudioLane {...base} color={color} items={[first, second]} />)
      const atFault = screen.getByTestId("tl-target-c1")
      expect(atFault, `palette ${String(color)}`).toHaveAttribute("data-overflow", "overlap")
      expect(atFault.className, `palette ${String(color)}`).toContain("bg-red-100/80")
      unmount()
    }
  })

  it("lets the selection ring survive every palette entry", () => {
    for (const color of [undefined, "teal", "indigo", "fuchsia", "lime", "slate"]) {
      const { unmount } = render(
        <TargetAudioLane {...base} color={color} selectedId="c1" items={[item({}, 4000)]} />,
      )
      expect(classesOf(), `palette ${String(color)}`).toContain("ring-sky-500")
      unmount()
    }
  })
})

describe("TargetAudioLane — the sparkle on generated chips", () => {
  const generated = (over: Partial<CellData> = {}, durationMs = 4000) => ({
    ...item(over, durationMs),
    kind: "generated" as const,
  })

  it("marks a generated voice and leaves a recorded take unmarked", () => {
    const { unmount } = render(<TargetAudioLane {...base} items={[generated()]} />)
    expect(screen.getByTestId("tl-target-c1-generated")).toBeTruthy()
    unmount()
    // Recorded is the default; generated is the exception worth marking.
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    expect(screen.queryByTestId("tl-target-c1-generated")).toBeNull()
  })

  // AQU-2235 (board 54): with a name bar the sparkle LEADS the bar, clear of
  // the waveform and of the trim handles, which start under the bar.
  it("leads the name bar, clear of the trim handles below it", () => {
    render(<TargetAudioLane {...base} items={[generated()]} />)
    const glyph = screen.getByTestId("tl-target-c1-generated")
    const bar = screen.getByTestId("tl-target-c1-bar")
    expect(bar.contains(glyph)).toBe(true)
    expect(bar.firstElementChild?.firstElementChild).toBe(glyph)
  })

  // Sam, 2026-08-22: "we'd just move the sparkles over to the right so that it
  // doesn't collide with the left trim handle." Under 30px there is no bar,
  // and the sparkle keeps the place it had.
  it("on a clip too short for a bar, sits clear of the left trim handle, vertically centred", () => {
    const rowH = 40
    const chipH = chipHeightPx(rowH)
    render(
      <RowMetricsContext.Provider value={{ rowH, chipH, chipPad: chipPadPx(rowH) }}>
        <TargetAudioLane {...base} items={[generated()]} />
      </RowMetricsContext.Provider>,
    )
    expect(chipH).toBeLessThan(30)
    expect(screen.queryByTestId("tl-target-c1-bar")).toBeNull()
    const glyph = screen.getByTestId("tl-target-c1-generated")
    expect(glyph.className).toContain("left-2")
    expect(glyph.className).toContain("top-1/2")
    expect(glyph.className).toContain("-translate-y-1/2")
  })

  // In the bar a state and the sparkle no longer fight for one corner: the
  // sparkle keeps leading the bar and the state glyph sits at its right end,
  // where appearing never moves the name.
  it("keeps leading the bar beside a corner state glyph, which sits at the right end", () => {
    render(
      <TargetAudioLane {...base} items={[generated()]} missingTakeKeys={C1_TAKE_MISSING} />,
    )
    const bar = screen.getByTestId("tl-target-c1-bar")
    const missing = screen.getByTestId("tl-target-c1-missing")
    const glyph = screen.getByTestId("tl-target-c1-generated")
    expect(bar.firstElementChild?.firstElementChild).toBe(glyph)
    expect(missing.parentElement).toBe(bar)
    expect(bar.firstElementChild?.contains(missing)).toBe(false)
  })

  it("is withheld from a chip too narrow to hold it", () => {
    render(<TargetAudioLane {...base} pxPerSec={2} items={[generated()]} />)
    expect(screen.queryByTestId("tl-target-c1-generated")).toBeNull()
  })
})

// ── AQU-646 stage 5 ─────────────────────────────────────────────────────────
//
// Sam, 2026-08-26: "in the top left corner we should have a little play button
// that plays just that clip… as it appears in the timeline line." The engine
// itself is silent here — happy-dom has no AudioContext — which is exactly the
// discipline the engine was built with: it hands back a handle either way, so
// everything about the BUTTON is provable without a browser.
describe("TargetAudioLane — the play button (stage 5)", () => {
  /** The lane only hands a chip a preview when it can actually reach bytes,
   *  which is why the rest of this file gets no play button and needs no
   *  change — the same "absent means the feature isn't there" rule as `peaks`. */
  const wired = {
    ...base,
    projectId: "p1",
    fileId: "f1",
    session: { jwt: "tok", username: "sam" } as never,
  }

  it("is absent on a lane that cannot reach audio at all", () => {
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} />)
    expect(screen.queryByTestId("tl-target-c1-play")).toBeNull()
  })

  it("appears once the lane can reach the clip", () => {
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} />)
    expect(screen.getByTestId("tl-target-c1-play")).toBeInTheDocument()
  })

  // THE RULING THIS FEATURE WOULD OTHERWISE VIOLATE BY DEFAULT. The chip's own
  // onClick seeks, so without `stopPropagation` pressing play would move the
  // playhead — the one thing Sam said it must not do.
  it("does not move the playhead", async () => {
    const onSeek = vi.fn()
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onSeek={onSeek} />)
    await pressPlay()
    expect(onSeek).not.toHaveBeenCalled()
  })

  // …and the other half of the same guard: pressing it must not begin a drag.
  it("does not begin a chip drag", () => {
    const onRetimeTarget = vi.fn()
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />)
    const play = screen.getByTestId("tl-target-c1-play")
    fireEvent.pointerDown(play, { button: 0, clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 300 })
    fireEvent.pointerUp(window, { clientX: 300 })
    expect(onRetimeTarget).not.toHaveBeenCalled()
  })

  // The top-left corner is a single priority slot, and three of its four states
  // mean the clip cannot play anyway.
  it("yields the corner to a state glyph", () => {
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} missingTakeKeys={C1_TAKE_MISSING} />)
    expect(screen.getByTestId("tl-target-c1-missing")).toBeInTheDocument()
    expect(screen.queryByTestId("tl-target-c1-play")).toBeNull()
  })

  it("goes away on a chip too small to hold it", () => {
    render(<TargetAudioLane {...wired} pxPerSec={4} items={[item({}, 4000)]} />)
    expect(screen.queryByTestId("tl-target-c1-play")).toBeNull()
  })

  // Two corners want the width now, so the mic's threshold widens the same way
  // it already does for a state glyph.
  // ── It says why, instead of doing nothing (2026-08-28) ───────────────────
  //
  // A take nobody has measured that is over the byte ceiling is refused deep
  // inside the decode path, so the button made no sound and offered no reason.
  // Sam's ruling: explain it, and never fall through to the streaming engine —
  // an unmeasured clip is exactly the kind whose seek kills playback.
  const refusingPreview = (why: "too-long" | "too-large" | "unavailable") => {
    const play = vi.fn()
    return {
      play,
      factory: () => ({ prime: async () => why, play }),
    }
  }

  it("explains a take it cannot preview, and does not try to play it", async () => {
    const stub = refusingPreview("too-large")
    render(<TargetAudioLane {...base} previewFactory={stub.factory as never} items={[item({}, 4000)]} />)
    await pressPlay()
    expect(stub.play).not.toHaveBeenCalled()
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining("too big to preview") }),
    )
  })

  it("says something different for a take that is merely too long", async () => {
    const stub = refusingPreview("too-long")
    render(<TargetAudioLane {...base} previewFactory={stub.factory as never} items={[item({}, 4000)]} />)
    await pressPlay()
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ title: expect.stringContaining("too long to preview") }),
    )
  })

  // A silent handle fires `onEnded` SYNCHRONOUSLY and reports `isPlaying()`
  // false. Storing it left a dead handle in the ref, after which every press
  // took the stop branch and did nothing — the button wedged itself.
  it("does not wedge itself on an engine that ends instantly", async () => {
    const play = vi.fn(() => ({
      stop: () => {},
      isPlaying: () => false,
      positionSec: () => null,
      audible: false,
    }))
    const factory = () => ({ prime: async () => "ready" as const, play })
    render(<TargetAudioLane {...base} previewFactory={factory as never} items={[item({}, 4000)]} />)
    await pressPlay()
    await pressPlay()
    // The second press must be another attempt to PLAY, not a stop of a
    // handle that was never sounding.
    expect(play).toHaveBeenCalledTimes(2)
  })

  // 2026-09-30: fetching the clip took 14.6s on a slow connection with the
  // button still saying "Play this clip". It says it is loading now, and a
  // second press gives up the wait.
  it("says it is loading while the clip arrives, and a second press gives up", async () => {
    let arrive: (v: "ready") => void = () => {}
    const play = vi.fn(() => ({ stop: () => {}, isPlaying: () => true, positionSec: () => null, audible: true }))
    const factory = () => ({ prime: () => new Promise<"ready">((r) => { arrive = r }), play })
    render(<TargetAudioLane {...base} previewFactory={factory as never} items={[item({}, 4000)]} />)
    const button = screen.getByTestId("tl-target-c1-play")
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute("aria-label", "Loading…"))
    expect(button).toHaveAttribute("aria-busy", "true")
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute("aria-label", "Play this clip"))
    await act(async () => { arrive("ready") })
    expect(play).not.toHaveBeenCalled()
  })

  it("plays once the clip has arrived", async () => {
    let arrive: (v: "ready") => void = () => {}
    const play = vi.fn(() => ({ stop: () => {}, isPlaying: () => true, positionSec: () => null, audible: true }))
    const factory = () => ({ prime: () => new Promise<"ready">((r) => { arrive = r }), play })
    render(<TargetAudioLane {...base} previewFactory={factory as never} items={[item({}, 4000)]} />)
    const button = screen.getByTestId("tl-target-c1-play")
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute("aria-label", "Loading…"))
    await act(async () => { arrive("ready") })
    expect(play).toHaveBeenCalledTimes(1)
    expect(button).toHaveAttribute("aria-label", "Stop")
  })

  it("leaves room for the record button on a chip wide enough for both", () => {
    render(
      <TargetAudioLane {...wired} items={[item({}, 4000)]} onOpenRecording={() => {}} />,
    )
    expect(screen.getByTestId("tl-target-c1-play")).toBeInTheDocument()
    expect(screen.getByTestId("tl-target-c1-record")).toBeInTheDocument()
  })
})

// ── 2026-08-27 (Sam): the preview mini-playhead ─────────────────────────────
//
// "a white vertical line… not interactible, it just appears when the user
// clicks the play button… moves along as the chip plays… disappears when
// stopped or when it reaches the end." It rides the ENGINE's clock
// (`positionSec`), which the real engine never advances under happy-dom — so
// these tests hold the chip open with the lane's `previewFactory` seam and
// script the position themselves.
describe("TargetAudioLane — the preview mini-playhead (2026-08-27)", () => {
  function stubPreview() {
    let pos: number | null = null
    let onEnded: (() => void) | undefined
    const handle = {
      stop: () => onEnded?.(),
      isPlaying: () => true,
      positionSec: () => pos,
      audible: true,
    }
    const factory = () => ({
      prime: async () => "ready" as const,
      play: (_w: { startSec: number; endSec: number | null }, opts?: { onEnded?(): void }) => {
        onEnded = opts?.onEnded
        return handle
      },
    })
    return { factory, setPos: (p: number | null) => { pos = p }, end: () => onEnded?.() }
  }

  let rafQ: FrameRequestCallback[] = []
  beforeEach(() => {
    rafQ = []
    // A QUEUE, flushed by hand — a synchronous stub would recurse forever,
    // since the tick schedules its successor (the stage-5 lesson).
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => (rafQ.push(cb), rafQ.length))
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())
  const frame = () => { const q = rafQ; rafQ = []; q.forEach((cb) => cb(0)) }

  it("appears with the play press, rides the engine's clock, and leaves on stop", async () => {
    const stub = stubPreview()
    render(<TargetAudioLane {...base} previewFactory={stub.factory} items={[item({}, 4000)]} />)
    expect(screen.queryByTestId("tl-target-c1-playline")).toBeNull()

    await pressPlay()
    const line = screen.getByTestId("tl-target-c1-playline")
    // Not interactible, and invisible until the sound actually starts — a
    // decode is in flight and a line stuck at x=0 would be a lie.
    expect(line.className).toContain("pointer-events-none")
    frame()
    expect(line.style.opacity).toBe("0")

    // Sound begins: clip-second 1 on a chip anchored at 10s → 40px in at 40px/s.
    stub.setPos(1)
    frame()
    expect(line.style.opacity).toBe("1")
    expect(line.style.left).toBe("40px")
    stub.setPos(2.5)
    frame()
    expect(line.style.left).toBe("100px")

    // The play button is a toggle; stopping unmounts the line outright.
    await pressPlay()
    expect(screen.queryByTestId("tl-target-c1-playline")).toBeNull()
  })

  it("disappears on its own when the clip reaches the end", async () => {
    const stub = stubPreview()
    render(<TargetAudioLane {...base} previewFactory={stub.factory} items={[item({}, 4000)]} />)
    await pressPlay()
    expect(screen.getByTestId("tl-target-c1-playline")).toBeInTheDocument()
    act(() => stub.end())
    expect(screen.queryByTestId("tl-target-c1-playline")).toBeNull()
  })

  it("maps a trimmed take through the anchor, not the visual left", async () => {
    // trimStart 1s: the chip's box begins at clip-second 1, so position 1 is
    // the LEFT EDGE, not 40px in.
    const stub = stubPreview()
    render(
      <TargetAudioLane {...base} previewFactory={stub.factory} items={[item({}, 4000, "c1", { trimStartMs: 1000 })]} />,
    )
    await pressPlay()
    stub.setPos(1)
    frame()
    expect(screen.getByTestId("tl-target-c1-playline").style.left).toBe("0px")
    stub.setPos(1.5)
    frame()
    expect(screen.getByTestId("tl-target-c1-playline").style.left).toBe("20px")
  })

  // ── The progress fill (Sam, same round): the unplayed side stays on the
  // resting ground and the chip fills one rung up behind the line — AQU-2235
  // (Sam, Oct 25): played 27%, not yet 12%, and the waveform split 90 / 30.
  it("dims the unplayed side on press and re-fills behind the playhead", async () => {
    const stub = stubPreview()
    render(<TargetAudioLane {...base} previewFactory={stub.factory} items={[item({}, 4000)]} />)
    const chip = screen.getByTestId("tl-target-c1")
    expect(chip.className).not.toContain("bg-[image:")

    await pressPlay()
    // The identity fill is muted and the split gradient takes the slot…
    expect(chip.className).toContain("bg-transparent")
    expect(chip.className).toContain("var(--tl-track-played)_var(--tl-play-x")
    expect(chip.className).toContain("var(--tl-track-ground)_var(--tl-play-x")
    // …split at 0 while the decode is still in flight (whole chip = "not yet"),
    frame()
    expect(chip.style.getPropertyValue("--tl-play-x")).toBe("0px")
    // …then at the playhead once sound runs.
    stub.setPos(2)
    frame()
    expect(chip.style.getPropertyValue("--tl-play-x")).toBe("80px")

    await pressPlay()
    expect(chip.className).not.toContain("bg-[image:")
    expect(chip.style.getPropertyValue("--tl-play-x")).toBe("")
  })

  it("a generated voice re-fills exactly as a recorded take does", async () => {
    const stub = stubPreview()
    render(
      <TargetAudioLane
        {...base}
        previewFactory={stub.factory}
        items={[{ ...item({}, 4000), kind: "generated" }]}
      />,
    )
    await pressPlay()
    expect(screen.getByTestId("tl-target-c1").className).toContain("var(--tl-track-played)_var(--tl-play-x")
  })

  it("never repaints a red at-fault chip — the warning still beats playback", async () => {
    const stub = stubPreview()
    render(
      <TargetAudioLane
        {...base}
        previewFactory={stub.factory}
        items={[
          item({}, 12500), // [10, 22.5] — overruns into the next chip
          item({ startTime: 20, endTime: 30 } as Partial<CellData>, 4000, "c2"),
        ]}
      />,
    )
    const offender = screen.getByTestId("tl-target-c1")
    expect(offender).toHaveAttribute("data-overflow", "overlap")
    await pressPlay()
    expect(offender.className).not.toContain("bg-[image:")
    expect(offender.className).toContain("bg-red-100/80")
    // The line itself still rides — it is the warning-safe half of the feature.
    expect(screen.getByTestId("tl-target-c1-playline")).toBeInTheDocument()
  })
})

// The tape noises these once accompanied were removed on 2026-08-28 (Sam:
// "it actually just sounds awful"). What the block pins outlived them: a trim
// drag TAKES THE TRANSPORT, a click does not, and a body drag does not. That
// pause was introduced to keep the grains from fighting the film; it stays on
// its own merit, because starting to edit a take is a reason to stop playing
// it, and removing it would be a behaviour change nobody asked for.
describe("TargetAudioLane — a trim drag takes the transport", () => {
  const wired = {
    ...base,
    projectId: "p1",
    fileId: "f1",
    session: { jwt: "tok", username: "sam" } as never,
  }

  // Sam ruled that dragging a handle pauses the transport and leaves it paused.
  it("takes the transport once the drag is real", () => {
    pauseAllTransports.mockClear()
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onTrimTarget={() => {}} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { button: 0, clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 140 })
    expect(pauseAllTransports).toHaveBeenCalledTimes(1)
    fireEvent.pointerUp(window, { clientX: 140 })
  })

  // ON THE THRESHOLD, NOT ON POINTERDOWN. A press that never becomes a drag
  // stays exactly the click it always was — and a click has never stopped the
  // film.
  it("leaves the transport alone for a press that never becomes a drag", () => {
    pauseAllTransports.mockClear()
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onTrimTarget={() => {}} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { button: 0, clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 102 })
    fireEvent.pointerUp(window, { clientX: 102 })
    expect(pauseAllTransports).not.toHaveBeenCalled()
  })

  // Only the handles: a body drag moves the chip without changing what it
  // contains, so there is nothing to stop the film for.
  it("leaves the transport alone when the chip BODY is dragged", () => {
    pauseAllTransports.mockClear()
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onRetimeTarget={() => {}} />)
    fireEvent.pointerDown(screen.getByTestId("tl-target-c1"), { button: 0, clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 160 })
    fireEvent.pointerUp(window, { clientX: 160 })
    expect(pauseAllTransports).not.toHaveBeenCalled()
  })

  it("a cancelled drag commits nothing", () => {
    const onTrimTarget = vi.fn()
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onTrimTarget={onTrimTarget} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { button: 0, clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 140 })
    fireEvent.pointerCancel(window, { clientX: 140 })
    expect(onTrimTarget).not.toHaveBeenCalled()
  })

  // The drag still has to do its actual job.
  it("still commits the trim on a real release", () => {
    const onTrimTarget = vi.fn()
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onTrimTarget={onTrimTarget} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { button: 0, clientX: 100 })
    fireEvent.pointerMove(window, { clientX: 140 })
    fireEvent.pointerUp(window, { clientX: 140 })
    expect(onTrimTarget).toHaveBeenCalledTimes(1)
  })
})

// ── A take may not be trimmed clear of its own line (2026-08-27) ────────────
//
// Found by Sam. `proposeSpan`'s MOVE arm has enforced end-based bounds since
// 2026-08-05 — a chip may slide back into the previous section's space, but it
// must keep some audible contact with the line it performs. Neither TRIM arm
// enforced any of it, so the clamp was escapable in two moves: drag the chip as
// far as the move clamp allows, then pull the near handle past that limit. The
// result persists, syncs and reaches export; only the next move gesture snaps
// it back, so it is a state you can only stay in by not touching the chip.
//
// Section here is [10,20], so the grip is 0.05s: an audible START may sit at
// 19.95 at the latest, an audible END at 10.05 at the earliest.
describe("TargetAudioLane — the trim handles cannot leave the section", () => {
  const trimsOf = (fn: ReturnType<typeof vi.fn>) =>
    fn.mock.calls[0]![2] as { trimStartMs?: number; trimEndMs?: number }

  it("the LEFT handle stops where the chip still touches its line", () => {
    const onTrimTarget = vi.fn()
    // Anchored at 19 — already at the far end of its section, where the move
    // clamp would have left it. The chip is [19, 23].
    render(
      <TargetAudioLane
        {...base}
        items={[item({ metadata: { target_start_ms: 19_000 } }, 4000)]}
        onTrimTarget={onTrimTarget}
      />,
    )
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 19 * 40, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 21 * 40 }) // +2s → 21, two seconds past the line
    fireEvent.pointerUp(window, { clientX: 21 * 40 })

    const trims = trimsOf(onTrimTarget)
    // 19.95 − 19 = 950ms, not the 2000 the pointer asked for.
    expect(trims.trimStartMs).toBe(950)
    // The property, stated: the audible start still reaches into the section.
    expect(19 + (trims.trimStartMs ?? 0) / 1000).toBeLessThanOrEqual(19.95)
  })

  it("the RIGHT handle stops where the chip still touches its line", () => {
    const onTrimTarget = vi.fn()
    // Anchored at 8 — slid back into the previous section's space, which the
    // move clamp allows. The chip is [8, 12] and only its tail is in-section.
    render(
      <TargetAudioLane
        {...base}
        items={[item({ metadata: { target_start_ms: 8_000 } }, 4000)]}
        onTrimTarget={onTrimTarget}
      />,
    )
    const handle = screen.getByTestId("tl-target-c1-handle-r")
    fireEvent.pointerDown(handle, { clientX: 12 * 40, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 9 * 40 }) // −3s → 9, clear of the line
    fireEvent.pointerUp(window, { clientX: 9 * 40 })

    const trims = trimsOf(onTrimTarget)
    // 10.05 − 8 = 2050ms, not the 1000 the pointer asked for.
    expect(trims.trimEndMs).toBe(2050)
    expect(8 + (trims.trimEndMs ?? 0) / 1000).toBeGreaterThanOrEqual(10.05)
  })

  // The clamp is a bound, not a pin: a trim that stays in contact is untouched.
  it("leaves an ordinary trim alone", () => {
    const onTrimTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onTrimTarget={onTrimTarget} />)
    const handle = screen.getByTestId("tl-target-c1-handle-l")
    fireEvent.pointerDown(handle, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 440 }) // +1s → 11, well inside [10,20]
    fireEvent.pointerUp(window, { clientX: 440 })
    expect(trimsOf(onTrimTarget).trimStartMs).toBe(1000)
  })

  // The move arm was rewritten in terms of the same two helpers the trim arms
  // now use. "Provably identical" is the claim, so it gets an assertion.
  it("the move clamp still stops at exactly the same place", () => {
    const onRetimeTarget = vi.fn()
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} onRetimeTarget={onRetimeTarget} />)
    const chip = screen.getByTestId("tl-target-c1")
    fireEvent.pointerDown(chip, { clientX: 400, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 400 + 20 * 40 }) // shove it 20s right
    fireEvent.pointerUp(window, { clientX: 400 + 20 * 40 })
    const [, anchorSec] = onRetimeTarget.mock.calls[0] as [string, number]
    expect(anchorSec).toBeCloseTo(19.95, 5)
  })
})

// ---------------------------------------------------------------------------
// AQU-490 — the validation tick
// ---------------------------------------------------------------------------

/**
 * Sam, 2026-09-22: with the project asking for two validators, a clip that ONE
 * person had signed off wore a DOUBLE check for everybody — telling the second
 * validator their work was done before they had started. Two faults behind it:
 * `validationRequirementAudio` was never passed by TimelineEditor, so the
 * effective threshold was always 1; and the expression had no viewer term at
 * all, so it could only ever draw the "finished" icon.
 *
 * The rule is now the gutter's: your own vote below the threshold is a single
 * check, a met threshold is a double one, and somebody else's lone vote is
 * nothing at all.
 */
describe("TargetAudioLane — the validation tick", () => {
  const withVotes = (validators: string[], validatorCount = validators.length) => {
    const takeId = "audio-c1-1700000000-take.webm"
    return item({
      attachments: {
        [takeId]: {
          type: "audio", url: "frontier-audio://take",
          role: "dub", validators, validatorCount,
        },
        [SOURCE_ID]: { type: "audio", url: "frontier-audio://src" },
      },
    } as unknown as Partial<CellData>)
  }
  const draw = (validators: string[], requirement: number, me = "ana") =>
    render(
      <TargetAudioLane
        {...base}
        items={[withVotes(validators)]}
        validationRequirementAudio={requirement}
        session={{ username: me } as never}
      />,
    )
  const tick = () => screen.queryByTestId("tl-target-c1-validated")

  it("draws nothing when only someone else has validated below the threshold", () => {
    draw(["bo"], 2)
    expect(tick()).toBeNull()
  })

  it("draws nothing when nobody has validated", () => {
    draw([], 2)
    expect(tick()).toBeNull()
  })

  it("draws a SINGLE check when I have validated but the line has not", () => {
    draw(["ana"], 2)
    const mark = tick()
    expect(mark).not.toBeNull()
    expect(mark!.querySelector("svg")?.getAttribute("class")).toContain("lucide-check")
    expect(mark!.querySelector("svg")?.getAttribute("class")).not.toContain("lucide-check-check")
    expect(mark).toHaveAccessibleName(/you have validated/i)
  })

  it("draws a DOUBLE check once the threshold is met", () => {
    draw(["ana", "bo"], 2)
    const mark = tick()
    expect(mark!.querySelector("svg")?.getAttribute("class")).toContain("lucide-check-check")
    expect(mark).toHaveAccessibleName(/this take is validated/i)
  })

  // The threshold is the whole reason this was wrong in the product: the lane
  // defaults it to 1, so a missing prop turned one vote into "finished".
  it("honours the threshold rather than treating any vote as finished", () => {
    draw(["bo"], 1)
    expect(tick()!.querySelector("svg")?.getAttribute("class")).toContain("lucide-check-check")
  })

  // A signed-out or not-yet-resolved viewer must never read as "mine".
  it("never reads a blank viewer as the validator", () => {
    draw([""], 2, "")
    expect(tick()).toBeNull()
  })

  // The imported programme clip is not a performance and never wears a tick.
  it("ignores a source-role take", () => {
    const takeId = "audio-c1-1700000000-take.webm"
    render(
      <TargetAudioLane
        {...base}
        items={[item({
          attachments: {
            [takeId]: {
              type: "audio", url: "frontier-audio://take",
              role: "source", validators: ["ana", "bo"], validatorCount: 2,
            },
          },
        } as unknown as Partial<CellData>)]}
        validationRequirementAudio={1}
        session={{ username: "ana" } as never}
      />,
    )
    expect(tick()).toBeNull()
  })
})

// Sam's decision (hidden lines on the timeline): a hidden line's takes are
// drawn where they sit, faded, with nothing on them to play or record with.
describe("TargetAudioLane — a hidden line", () => {
  const wired = { ...base, projectId: "p1", fileId: "f1", session: { jwt: "tok", username: "sam" } as never }

  it("is faded and offers neither play nor record", () => {
    render(<TargetAudioLane {...wired} items={[item({ hidden: true } as Partial<CellData>, 4000)]} onOpenRecording={vi.fn()} />)
    const chip = screen.getByTestId("tl-target-c1")
    expect(chip).toHaveAttribute("data-hidden-line")
    expect(chip.className).toContain("opacity-60")
    expect(screen.queryByTestId("tl-target-c1-play")).toBeNull()
    expect(screen.queryByTestId("tl-target-c1-record")).toBeNull()
  })

  it("draws every piece of a split take faded", () => {
    const A = "audio-c1-1700000000-take.webm", B = "audio-c1-1700000500-piece.webm"
    const cut = item({ hidden: true } as Partial<CellData>, 4000, "c1", { trimEndMs: 1500 })
    ;(cut.cell.attachments as Record<string, object>)[B] = { type: "audio", url: "frontier-audio://take", durationMs: 4000, trimStartMs: 2000, pieceOf: A }
    render(
      <TargetAudioLane
        {...base}
        items={[
          { ...cut, pieceIndex: 0, pieceCount: 2 },
          { cell: cut.cell, kind: "take", audioId: B, pieceIndex: 1, pieceCount: 2 },
        ]}
      />,
    )
    const chips = document.querySelectorAll('[data-testid^="tl-target-c1"][data-audio-id]')
    expect(chips).toHaveLength(2)
    for (const chip of chips) expect(chip).toHaveAttribute("data-hidden-line")
  })

  it("leaves its empty slot without a record button", () => {
    const empty = { id: "c9", fileId: "f1", medium: "media", startTime: 30, endTime: 36, attachments: {}, hidden: true } as unknown as CellData
    render(<TargetAudioLane {...base} items={[item({}, 4000)]} emptyCells={[empty]} onOpenRecording={vi.fn()} />)
    expect(screen.queryByTestId("tl-target-empty-c9-record")).toBeNull()
  })

  it("plays and records as before once shown again", () => {
    render(<TargetAudioLane {...wired} items={[item({}, 4000)]} onOpenRecording={vi.fn()} />)
    expect(screen.getByTestId("tl-target-c1")).not.toHaveAttribute("data-hidden-line")
    expect(screen.getByTestId("tl-target-c1-play")).toBeInTheDocument()
    expect(screen.getByTestId("tl-target-c1-record")).toBeInTheDocument()
  })
})
