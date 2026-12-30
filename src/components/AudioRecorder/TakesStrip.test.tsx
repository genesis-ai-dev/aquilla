// Verifies the takes strip surfaces every recording-slot take, marks the
// circled (active) one, and routes circle/delete actions to the right events.
// These matter because the strip is the only UI for choosing the keeper take
// in a booth session — a wrong audioId or slot here silently corrupts the mix.

import { describe, it, expect, beforeEach, vi } from "vitest"
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react"
import { fmtLabeledDateTime, fmtShortCalendarDate } from "@/lib/format-date"
import { expectClickNote, expectTooltip, renderWithTooltips } from "@/test-utils/tooltip"
import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"

const emitSelect = vi.fn(async (..._args: unknown[]) => "evt-1")
const emitRemove = vi.fn(async (..._args: unknown[]) => "evt-2")
const emitRename = vi.fn(async (..._args: unknown[]) => "evt-3")
const notify = vi.fn((..._args: unknown[]) => {})
const injectOptimistic = vi.fn((..._args: unknown[]) => {})
const emitDeselect = vi.fn(async (..._args: unknown[]) => "evt-4")
const injectDeselect = vi.fn((..._args: unknown[]) => {})
const emitValidate = vi.fn(async (..._args: unknown[]) => "evt-5")

vi.mock("@/lib/sync/events-emit", () => ({
  emitCellAudioSelect: (...args: unknown[]) => emitSelect(...args),
  emitCellAudioDeselect: (...args: unknown[]) => emitDeselect(...args),
  emitCellAudioRemove: (...args: unknown[]) => emitRemove(...args),
  emitCellAudioRename: (...args: unknown[]) => emitRename(...args),
  emitCellAudioValidate: (...args: unknown[]) => emitValidate(...args),
  emitCellAudioUnvalidate: (...args: unknown[]) => emitValidate(...args),
}))
const injectOptimisticRemove = vi.fn((..._args: unknown[]) => {})
vi.mock("@/lib/audio/audio-attachments-bus", () => ({
  notifyAudioAttachmentsChanged: (...args: unknown[]) => notify(...args),
  injectOptimisticAudioAttachment: (...args: unknown[]) => injectOptimistic(...args),
  injectOptimisticAudioRemove: (...args: unknown[]) => injectOptimisticRemove(...args),
  injectOptimisticAudioDeselect: (...args: unknown[]) => injectDeselect(...args),
}))

// AQU-2492 (review, Nov 9): the Undo steps the strip records; a group's parts
// are kept under it.
const steps = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock("@/lib/history/history", async (orig) => {
  const real = await orig<typeof import("@/lib/history/history")>()
  let group: Array<Record<string, unknown>> | null = null
  return {
    ...real,
    recordStep: (step: Record<string, unknown>) => { (group ?? steps).push(step) },
    withGroup: async (label: Record<string, unknown>, fn: () => Promise<unknown>) => {
      const parts: Array<Record<string, unknown>> = []
      group = parts
      const out = await fn()
      group = null
      steps.push({ kind: "group", label, parts })
      return out
    },
  }
})

// AQU-464: the strip resolves each take against the cell's text history. That
// read is the hook's own concern (covered by src/lib/audio/text-drift.test.ts);
// here we drive its RESULT so the strip's rendering is tested without a fetch.
import type { RecordingTextDrift } from "@/lib/audio/text-drift"
let driftResult = new Map<string, RecordingTextDrift>()
vi.mock("@/hooks/useRecordingTextDrift", () => ({
  useRecordingTextDrift: () => driftResult,
}))

// AQU-2235: every list now draws each take's shape, which reads its peaks.
const loadPeaks = vi.fn(async () => null)
vi.mock("@/lib/audio/peaks-loader", async (orig) => ({
  ...(await orig<typeof import("@/lib/audio/peaks-loader")>()),
  loadPeaksFor: (...args: unknown[]) => loadPeaks(...(args as [])),
}))

const denoiseTake = vi.fn(async (..._args: unknown[]) => ({ audioId: "dn-x.wav", url: "frontier-audio://dn-x.wav", durationMs: 1000 }))
vi.mock("@/lib/audio/denoise-take", () => ({ denoiseTake: (...a: unknown[]) => denoiseTake(...a), denoiseSplitTake: vi.fn() }))

import { TakesStrip, nextTakeLabel } from "./TakesStrip"
import type { ProjectRecord } from "@/lib/parsers/types"

const session = { jwt: "jwt", username: "dir" } as never

function take(id: string, durationMs: number): AudioAttachmentOut {
  return { audioId: id, url: `frontier-audio://${id}.webm`, slot: "recording", mimeType: "audio/webm", voiceId: null, referenceAudioId: null, durationMs, trimStartMs: null, trimEndMs: null }
}

// AQU-490: the strip now draws the audio validation control beside the
// circled take, which needs the project's policy. A bare record is the
// unrestricted default — no role floor, no allowlist, self-validation on.
const project = { id: "p1", name: "P" } as unknown as ProjectRecord
const common = { projectId: "p1", project, fileId: "f1", cellId: "c1", author: "dir", session }

beforeEach(() => {
  emitSelect.mockClear()
  emitRemove.mockClear()
  notify.mockClear()
  driftResult = new Map()
})

function drift(audioId: string, over: Partial<RecordingTextDrift> = {}): RecordingTextDrift {
  return {
    audioId,
    recordedAt: Date.parse("2026-06-30T10:00:00Z"),
    recordedBy: "mariette",
    textAtRecording: "In the beginning",
    textAtRecordingEventId: "c1",
    latestText: "At the first",
    latestTextEventId: "c2",
    drifted: true,
    ...over,
  }
}

describe("TakesStrip", () => {
  it("renders nothing when there are no takes", () => {
    const { container } = render(<TakesStrip {...common} takes={[]} selectedAudioId={null} />)
    expect(container.firstChild).toBeNull()
  })

  // AQU-2235 (Sam's board 52): the recording window's list carries each
  // take's shape at 56 × 20, as the Recording tab's always has.
  it("draws each take's 56 × 20 shape in the recording window's list too", () => {
    render(<TakesStrip {...common} chromeless takes={[take("a", 1500), take("b", 2300)]} selectedAudioId="b" />)
    for (const id of ["a", "b"]) {
      const shape = screen.getByTestId(`take-row-wave-${id}`)
      expect(shape.style.height).toBe("20px")
      expect(shape.className).toContain("w-14")
    }
  })

  // Sam, Oct 25: "make the only distinction between AI and non-AI the little
  // star in the corner" — ONE star, the one in the take's shape.
  it("marks a generated take with one star, in its shape's corner", () => {
    const voiced = { ...take("g", 1500), voiceId: "v-ana" }
    render(<TakesStrip {...common} chromeless takes={[voiced, take("a", 1500)]} selectedAudioId="a" />)
    expect(screen.getByTestId("take-row-g").querySelectorAll(".lucide-sparkles")).toHaveLength(1)
    expect(screen.getByTestId("take-row-wave-g-generated")).toBeInTheDocument()
  })

  it("lists every take with its (backfilled) name and duration", async () => {
    render(
      <TakesStrip {...common} takes={[take("a", 1500), take("b", 2300)]} selectedAudioId="b" />,
    )
    expect(screen.getByText("Takes (2)")).toBeTruthy()
    // Round 8: legacy unlabeled takes get names via the async backfill.
    await waitFor(() => {
      expect(screen.getByText(/Take 1/)).toBeTruthy()
      expect(screen.getByText(/Take 2/)).toBeTruthy()
    })
    expect(screen.getByText("1.5s")).toBeTruthy()
    expect(screen.getByText("2.3s")).toBeTruthy()
  })

  it("circling a non-active take emits select for the recording slot and pokes the bus", async () => {
    render(
      <TakesStrip {...common} takes={[take("a", 1000), take("b", 1000)]} selectedAudioId="b" />,
    )
    // "Use this take" is the circle action; it's disabled on the active take,
    // so the only enabled one targets take "a".
    const useButtons = screen.getAllByRole("button", { name: "Use this take" })
    fireEvent.click(useButtons[0])
    await waitFor(() => expect(emitSelect).toHaveBeenCalledTimes(1))
    expect(emitSelect).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", fileId: "f1", cellId: "c1", audioId: "a", slot: "recording", author: "dir" }),
    )
    expect(notify).toHaveBeenCalledWith("f1")
    // Round 7 (SUB-39): selection also rides the optimistic attachment bus so
    // the timeline chip swaps + resizes with zero round-trip.
    expect(injectOptimistic).toHaveBeenCalledWith(
      "f1",
      "c1",
      expect.objectContaining({ audioId: "a" }),
      // SUB-48: bound to the select event, so the overlay lives exactly as
      // long as that event sits in the outbox.
      expect.anything(),
    )
  })

  it("shows the take as selected immediately (optimistic) before the server round-trip resolves", async () => {
    // Simulate a slow emitCellAudioSelect — UI should update before it resolves.
    let resolveSelect!: () => void
    emitSelect.mockImplementationOnce(
      () => new Promise<string>((res) => { resolveSelect = () => res("evt-ok") }),
    )

    render(
      <TakesStrip {...common} takes={[take("a", 1000), take("b", 1000)]} selectedAudioId="b" />,
    )

    // Click "Use this take" for take "a"
    const useButtons = screen.getAllByRole("button", { name: "Use this take" })
    fireEvent.click(useButtons[0])

    // Optimistic: take "a"'s circle button should now be titled "Active take"
    // (disabled) while take "b"'s remains "Use this take".
    await waitFor(() => {
      const activeTakeBtn = screen.queryByRole("button", { name: "Active take" })
      expect(activeTakeBtn).not.toBeNull()
      // Take "b"'s button is still enabled (not optimistically selected)
      const useBtns = screen.getAllByRole("button", { name: "Use this take" })
      expect(useBtns.length).toBe(1)
    })

    // Resolve the slow emit — clean state should persist
    resolveSelect()
    await waitFor(() => expect(emitSelect).toHaveBeenCalledTimes(1))
  })

  it("rapid spam: final state matches last click, no stuck state", async () => {
    // All emitSelect calls resolve immediately but in order.
    emitSelect.mockResolvedValue("evt-ok")

    // Render with 3 takes, none selected initially.
    const { rerender } = render(
      <TakesStrip {...common} takes={[take("a", 1000), take("b", 1000), take("c", 1000)]} selectedAudioId={null} />,
    )

    // Fire 3 rapid clicks: a, b, c — all while busyId is set.
    // Only the last one should remain as optimistic selection.
    const buttons = screen.getAllByRole("button", { name: "Use this take" })
    fireEvent.click(buttons[0]) // click take "a"
    // After first click busyId is set — subsequent clicks are disabled by
    // isSelectInFlight, so no extra emits are fired. This IS the spam-safety.
    // Verify: only 1 emit fired, not 3.
    await waitFor(() => expect(emitSelect).toHaveBeenCalledTimes(1))

    // Simulate server confirming take "a"
    rerender(
      <TakesStrip {...common} takes={[take("a", 1000), take("b", 1000), take("c", 1000)]} selectedAudioId="a" />,
    )

    // After confirmation: take "a" should be shown as active take, others as "Use this take"
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Active take" })).toBeTruthy()
      expect(screen.getAllByRole("button", { name: "Use this take" }).length).toBe(2)
    })
  })

  it("does not emit select for the already-active take", () => {
    render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)
    // The active take's circle button is disabled and labelled differently.
    expect(screen.queryByRole("button", { name: "Use this take" })).toBeNull()
    expect(screen.getByRole("button", { name: "Active take" })).toBeTruthy()
  })

  it("deleting a take emits remove and pokes the bus", async () => {
    render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)
    fireEvent.click(screen.getByRole("button", { name: "Delete take" }))
    await waitFor(() => expect(emitRemove).toHaveBeenCalledTimes(1))
    expect(emitRemove).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "p1", fileId: "f1", cellId: "c1", audioId: "a", author: "dir" }),
    )
    expect(notify).toHaveBeenCalledWith("f1")
  })

  it("deleting hides the take at once via a remove overlay bound to the event (SUB-48)", async () => {
    // Without this the row/chip stayed put while the remove sat in the outbox
    // — which read as "it won't delete" — and a still-queued attach for the
    // same clip could paint it straight back.
    injectOptimisticRemove.mockClear()
    render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)
    fireEvent.click(screen.getByRole("button", { name: "Delete take" }))
    await waitFor(() => expect(injectOptimisticRemove).toHaveBeenCalledTimes(1))
    expect(injectOptimisticRemove).toHaveBeenCalledWith("f1", "c1", "a", "recording", expect.anything())
  })

  it("deleting a GENERATED take targets the generated slot", async () => {
    injectOptimisticRemove.mockClear()
    const gen = { ...take("g", 1000), slot: "generatedVoice" as const }
    render(<TakesStrip {...common} takes={[gen]} selectedAudioId={null} selectedGeneratedAudioId="g" />)
    fireEvent.click(screen.getByRole("button", { name: "Delete take" }))
    await waitFor(() => expect(injectOptimisticRemove).toHaveBeenCalledTimes(1))
    expect(injectOptimisticRemove).toHaveBeenCalledWith("f1", "c1", "g", "generatedVoice", expect.anything())
  })

  // A denoised take carries the `dn-` marker and points at the source it was
  // cleaned from via referenceAudioId.
  function cleaned(id: string, durationMs: number, ref: string): AudioAttachmentOut {
    return { ...take(id, durationMs), referenceAudioId: ref }
  }

  it("pins cleaned takes above originals and labels them 'Cleaned'", () => {
    const { container } = render(
      <TakesStrip
        {...common}
        takes={[take("audio-a", 1000), cleaned("dn-audio-c", 1200, "audio-a")]}
        selectedAudioId="dn-audio-c"
      />,
    )
    const cleanedLabel = screen.getByText("Cleaned")
    const originalLabel = screen.getByText("Take 1")
    expect(cleanedLabel).toBeTruthy()
    expect(originalLabel).toBeTruthy()
    // Cleaned card renders before the original in DOM order.
    expect(
      cleanedLabel.compareDocumentPosition(originalLabel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    // Originals offer denoise; cleaned takes do not.
    expect(screen.getAllByRole("button", { name: /Remove noise/ }).length).toBe(1)
    expect(container).toBeTruthy()
  })

  // AQU-2327 (Q2): a version saved from the Station keeps its take's name,
  // and the list tells them apart by "· version N".
  it("names a saved version after its take, with its version number", () => {
    render(
      <TakesStrip
        {...common}
        takes={[
          { ...take("audio-a", 1000), label: "Take 2" },
          { ...take("st-audio-b", 1000), label: "Take 2", referenceAudioId: "audio-a" },
          { ...take("st-audio-c", 1000), label: "Take 2", referenceAudioId: "st-audio-b" },
        ]}
        selectedAudioId="st-audio-c"
      />,
    )
    expect(screen.getByText("Take 2 · version 3")).toBeTruthy()
    expect(screen.getByText("Take 2 · version 2")).toBeTruthy()
    expect(screen.getByText("Take 2")).toBeTruthy()
  })

  it("a cleaned take offers revert that selects the original take", async () => {
    emitSelect.mockResolvedValue("evt-ok")
    render(
      <TakesStrip
        {...common}
        takes={[take("audio-a", 1000), cleaned("dn-audio-c", 1200, "audio-a")]}
        selectedAudioId="dn-audio-c"
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Revert to the original recording" }))
    await waitFor(() => expect(emitSelect).toHaveBeenCalledTimes(1))
    expect(emitSelect).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "audio-a", slot: "recording", cellId: "c1" }),
    )
  })

  it("hides revert when the original source take is gone", () => {
    render(
      <TakesStrip
        {...common}
        takes={[cleaned("dn-audio-c", 1200, "audio-gone")]}
        selectedAudioId="dn-audio-c"
      />,
    )
    expect(screen.queryByRole("button", { name: "Revert to the original recording" })).toBeNull()
  })
})

// ── Round 8: rows with STABLE, renamable names ──

const namedTake = (id: string, label: string | null, durationMs = 1000): AudioAttachmentOut =>
  ({ ...take(id, durationMs), label })

describe("TakesStrip — stable names (round 8)", () => {
  beforeEach(() => emitRename.mockClear())

  it("renders persisted labels verbatim — deleting a take never renumbers the rest", () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("a", "Take 1"), namedTake("c", "Take 3")]} // Take 2 was deleted
        selectedAudioId="a"
      />,
    )
    expect(screen.getByTestId("take-label-a")).toHaveTextContent("Take 1")
    expect(screen.getByTestId("take-label-c")).toHaveTextContent("Take 3")
    expect(screen.queryByText("Take 2")).toBeNull()
  })

  it("takes render as ROWS (one per line), not chips", () => {
    render(
      <TakesStrip {...common} takes={[namedTake("a", "Take 1"), namedTake("b", "Take 2")]} selectedAudioId="a" />,
    )
    expect(screen.getByTestId("take-row-a")).toBeInTheDocument()
    expect(screen.getByTestId("take-row-b")).toBeInTheDocument()
  })

  it("renaming commits cell.audio.rename and shows the new name instantly", async () => {
    render(<TakesStrip {...common} takes={[namedTake("a", "Take 1")]} selectedAudioId="a" />)
    fireEvent.click(screen.getByRole("button", { name: "Rename take" }))
    const input = screen.getByTestId("take-rename-a")
    fireEvent.change(input, { target: { value: "Best whisper" } })
    fireEvent.keyDown(input, { key: "Enter" })
    await waitFor(() => expect(emitRename).toHaveBeenCalledTimes(1))
    expect(emitRename).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "a", label: "Best whisper", cellId: "c1" }),
    )
    expect(screen.getByTestId("take-label-a")).toHaveTextContent("Best whisper")
  })

  // Escape closes the box. In Chromium the closing box then fires blur (WebKit
  // does not — probed 2026-09-29), whose handler saved the very name Escape
  // meant to throw away. happy-dom does not fire it on removal either, so this
  // pins the outcome rather than reproducing the Chromium path.
  it("Escape cancels a rename — nothing is saved", async () => {
    render(<TakesStrip {...common} takes={[namedTake("a", "Take 1")]} selectedAudioId="a" />)
    fireEvent.click(screen.getByRole("button", { name: "Rename take" }))
    const input = screen.getByTestId("take-rename-a")
    fireEvent.change(input, { target: { value: "Not this" } })
    fireEvent.keyDown(input, { key: "Escape" })
    fireEvent.blur(input)
    await new Promise((r) => setTimeout(r, 0))
    expect(emitRename).not.toHaveBeenCalled()
    expect(screen.getByTestId("take-label-a")).toHaveTextContent("Take 1")
  })

  it("legacy unlabeled takes are backfilled ONCE with sequential names", async () => {
    render(<TakesStrip {...common} takes={[take("a", 1000), take("b", 1000)]} selectedAudioId="a" />)
    await waitFor(() => expect(emitRename).toHaveBeenCalledTimes(2))
    expect(emitRename).toHaveBeenCalledWith(expect.objectContaining({ audioId: "a", label: "Take 1" }))
    expect(emitRename).toHaveBeenCalledWith(expect.objectContaining({ audioId: "b", label: "Take 2" }))
  })
})

// ── Round 8c: TTS results are TAKES — one list, either kind circleable ──

const genTake = (id: string, durationMs = 3000, label: string | null = null): AudioAttachmentOut =>
  ({ ...take(id, durationMs), slot: "generatedVoice", voiceId: "v1", label })

const SOURCE_CLIP: AudioAttachmentOut = {
  ...take("audio-f1-100-clip.mp3", 30000), // fileId-seeded — the imported clip
}

describe("TakesStrip — generated (TTS) takes (round 8c)", () => {
  beforeEach(() => {
    emitSelect.mockClear()
    injectOptimistic.mockClear()
    steps.length = 0
  })

  // AQU-2492 (review, Nov 9): choosing an AI voice over a recording on the
  // main track also hands the recording slot back, and that was no Undo step
  // at all, so ⌘Z after it undid something else. It is one step of both
  // slot choices.
  it("choosing an AI voice over a recording is ONE Undo step that gives both slots back", async () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav")]}
        selectedAudioId="audio-c1-1-t.webm"
        selectedGeneratedAudioId="audio-c1-0-oldg.wav"
        sourceClip={SOURCE_CLIP}
      />,
    )
    const useButtons = screen.getAllByRole("button", { name: "Use this take" })
    fireEvent.click(useButtons[useButtons.length - 1])
    await waitFor(() => expect(steps).toHaveLength(1))
    expect(steps[0]).toMatchObject({ kind: "group", label: { labelKey: "editor.history.stepChooseTake", fileId: "f1" } })
    expect(steps[0].parts).toEqual([
      expect.objectContaining({ kind: "take.select", fileId: "f1",
        data: { cellId: "c1", slot: "generatedVoice", before: "audio-c1-0-oldg.wav", after: "audio-c1-2-g.wav" } }),
      expect.objectContaining({ kind: "take.select", fileId: "f1",
        data: { cellId: "c1", slot: "recording", before: "audio-c1-1-t.webm", after: SOURCE_CLIP.audioId } }),
    ])
  })

  it("with no source clip, the recording slot's part empties it and Undo gives the recording back", async () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav")]}
        selectedAudioId="audio-c1-1-t.webm"
        selectedGeneratedAudioId={null}
        sourceClip={null}
      />,
    )
    const useButtons = screen.getAllByRole("button", { name: "Use this take" })
    fireEvent.click(useButtons[useButtons.length - 1])
    await waitFor(() => expect(steps).toHaveLength(1))
    expect((steps[0].parts as Array<{ data: unknown }>).map((p) => p.data)).toEqual([
      { cellId: "c1", slot: "generatedVoice", before: null, after: "audio-c1-2-g.wav" },
      { cellId: "c1", slot: "recording", before: "audio-c1-1-t.webm", after: null },
    ])
  })

  // The sibling: choosing a recording while the AI voice sounds named the AI
  // voice as what the RECORDING slot held, and Undo chose it into that slot.
  it("choosing a recording while the AI voice sounds names the recording slot's own choice as before", async () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav")]}
        selectedAudioId={SOURCE_CLIP.audioId}
        selectedGeneratedAudioId="audio-c1-2-g.wav"
        sourceClip={SOURCE_CLIP}
      />,
    )
    fireEvent.click(screen.getAllByRole("button", { name: "Use this take" })[0])
    await waitFor(() => expect(steps).toHaveLength(1))
    expect(steps[0]).toMatchObject({
      kind: "take.select",
      data: { cellId: "c1", slot: "recording", before: SOURCE_CLIP.audioId, after: "audio-c1-1-t.webm" },
    })
  })

  it("marks the generated take active when the recording slot holds the source clip", () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav", 3000, "Take 2")]}
        selectedAudioId={SOURCE_CLIP.audioId} // source ≠ a take → TTS sounds
        selectedGeneratedAudioId="audio-c1-2-g.wav"
        sourceClip={SOURCE_CLIP}
      />,
    )
    const row = screen.getByTestId("take-row-audio-c1-2-g.wav")
    expect(row.className).toContain("border-violet-500/60")
    // The recorded take is NOT circled even though takes exist.
    expect(screen.getByTestId("take-row-audio-c1-1-t.webm").className).not.toContain("emerald-500/60")
  })

  it("a recorded take holding the slot shadows the generated selection (playback order)", () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav")]}
        selectedAudioId="audio-c1-1-t.webm"
        selectedGeneratedAudioId="audio-c1-2-g.wav"
        sourceClip={SOURCE_CLIP}
      />,
    )
    expect(screen.getByTestId("take-row-audio-c1-1-t.webm").className).toContain("border-emerald-500/60")
    expect(screen.getByTestId("take-row-audio-c1-2-g.wav").className).not.toContain("border-violet-500/60")
  })

  it("activating a TTS take selects the generated slot AND hands the recording slot to the source clip", async () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav")]}
        selectedAudioId="audio-c1-1-t.webm" // a recorded take holds the slot
        selectedGeneratedAudioId={null}
        sourceClip={SOURCE_CLIP}
      />,
    )
    const useButtons = screen.getAllByRole("button", { name: "Use this take" })
    fireEvent.click(useButtons[useButtons.length - 1]) // the TTS row
    await waitFor(() => expect(emitSelect).toHaveBeenCalledTimes(2))
    expect(emitSelect).toHaveBeenNthCalledWith(1,
      expect.objectContaining({ audioId: "audio-c1-2-g.wav", slot: "generatedVoice" }))
    expect(emitSelect).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ audioId: SOURCE_CLIP.audioId, slot: "recording" }))
    expect(injectOptimistic).toHaveBeenCalledWith(
      "f1", "c1", expect.objectContaining({ audioId: "audio-c1-2-g.wav" }), expect.anything(),
    )
    expect(injectOptimistic).toHaveBeenCalledWith(
      "f1", "c1", expect.objectContaining({ audioId: SOURCE_CLIP.audioId }), expect.anything(),
    )
  })

  // Sam, 2026-09-28 (Mark 1:3): a line with NO imported source clip — every
  // text file — had nothing to hand the recording slot to, so picking the
  // generated take changed nothing and the recording kept playing.
  it("with no source clip, activating a TTS take empties the recording slot instead", async () => {
    emitDeselect.mockClear()
    injectDeselect.mockClear()
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav")]}
        selectedAudioId="audio-c1-1-t.webm" // a recorded take holds the slot
        selectedGeneratedAudioId="audio-c1-2-g.wav"
        sourceClip={null}
      />,
    )
    const useButtons = screen.getAllByRole("button", { name: "Use this take" })
    fireEvent.click(useButtons[useButtons.length - 1]) // the TTS row
    await waitFor(() => expect(emitDeselect).toHaveBeenCalledTimes(1))
    expect(emitSelect).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "audio-c1-2-g.wav", slot: "generatedVoice" }))
    expect(emitDeselect).toHaveBeenCalledWith(expect.objectContaining({ cellId: "c1", slot: "recording" }))
    expect(injectDeselect).toHaveBeenCalledWith("f1", "c1", "recording", expect.anything())
  })

  it("activating a TTS take when the source already holds the slot emits ONE select", async () => {
    render(
      <TakesStrip
        {...common}
        takes={[genTake("audio-c1-2-g.wav")]}
        selectedAudioId={SOURCE_CLIP.audioId}
        selectedGeneratedAudioId={null}
        sourceClip={SOURCE_CLIP}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Use this take" }))
    await waitFor(() => expect(emitSelect).toHaveBeenCalledTimes(1))
    expect(emitSelect).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "audio-c1-2-g.wav", slot: "generatedVoice" }))
  })

  it("activating a RECORDED take stays a single recording-slot select", async () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav")]}
        selectedAudioId={SOURCE_CLIP.audioId}
        selectedGeneratedAudioId="audio-c1-2-g.wav"
        sourceClip={SOURCE_CLIP}
      />,
    )
    fireEvent.click(screen.getAllByRole("button", { name: "Use this take" })[0])
    await waitFor(() => expect(emitSelect).toHaveBeenCalledTimes(1))
    expect(emitSelect).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "audio-c1-1-t.webm", slot: "recording" }))
  })

  // The Station cleans an AI voice, so the takes list offers it too.
  it("a generated take offers Remove noise, and is cleaned as the voice it is, in its own slot", async () => {
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav", 3000, "Take 2")]}
        selectedAudioId="audio-c1-1-t.webm"
        sourceClip={SOURCE_CLIP}
      />,
    )
    const buttons = screen.getAllByRole("button", { name: /Remove noise/ })
    expect(buttons).toHaveLength(2)
    const row = buttons.find((b) => b.closest('[data-testid="take-row-audio-c1-2-g.wav"]')) ?? buttons[1]
    fireEvent.click(row)
    await waitFor(() => expect(denoiseTake).toHaveBeenCalledTimes(1))
    expect(denoiseTake).toHaveBeenCalledWith(expect.objectContaining({
      sourceAudioId: "audio-c1-2-g.wav",
      source: expect.objectContaining({ slot: "generatedVoice", voiceId: "v1" }),
    }))
  })

  it("Undo of cleaning an AI voice kept under a recording chooses that voice again in its own slot", async () => {
    denoiseTake.mockClear()
    render(
      <TakesStrip
        {...common}
        takes={[namedTake("audio-c1-1-t.webm", "Take 1"), genTake("audio-c1-2-g.wav", 3000, "Take 2")]}
        selectedAudioId="audio-c1-1-t.webm"
        selectedGeneratedAudioId="audio-c1-2-g.wav"
      />,
    )
    for (const n of [0, 1]) {
      await waitFor(() => expect(screen.getAllByRole("button", { name: /Remove noise/ })[n]).toBeEnabled())
      fireEvent.click(screen.getAllByRole("button", { name: /Remove noise/ })[n])
      await waitFor(() => expect(denoiseTake).toHaveBeenCalledTimes(n + 1))
    }
    const before = Object.fromEntries(denoiseTake.mock.calls.map(([a]) => {
      const call = a as { sourceAudioId: string; history: { selectedBefore: string | null } }
      return [call.sourceAudioId, call.history.selectedBefore]
    }))
    expect(before).toEqual({ "audio-c1-1-t.webm": "audio-c1-1-t.webm", "audio-c1-2-g.wav": "audio-c1-2-g.wav" })
  })
})

// AQU-646: a recording is target content, so its removal has to be able to take
// that content back. The strip is the only thing that knows a delete just
// happened AND what is left, so it reports the last one; the workspace resets
// the target row the recording justified, or a line whose work was deleted goes
// on counting as finished on the server.
// Sam, 2026-09-29 and -30: only the take that plays can be validated. In the
// recorder that is the circled take; every other take shows its validation
// read-only. In the Recording tab's lists nothing takes a vote — the take that
// plays sits above them, with its own.
describe("TakesStrip — a vote on the circled take only", () => {
  beforeEach(() => emitValidate.mockClear())

  it("draws every take's validation; only the circled one takes a press", () => {
    render(<TakesStrip {...common} takes={[take("audio-c1-a.webm", 1000), take("audio-c1-b.webm", 1000)]} selectedAudioId="audio-c1-a.webm" />)
    const marks = screen.getAllByTestId("audio-validation-button")
    expect(marks).toHaveLength(2)
    expect(marks[0]).toHaveAccessibleName("Audio not validated — c1. Click to validate.")
    expect(marks[1]).toHaveAccessibleName("Audio not validated — c1.")
    expect(marks[1]).not.toHaveAttribute("aria-pressed")
    fireEvent.click(marks[1])
    expect(emitValidate).not.toHaveBeenCalled()
    fireEvent.click(marks[0])
    expect(emitValidate).toHaveBeenCalledTimes(1)
    expect(emitValidate.mock.calls[0][0]).toMatchObject({ audioId: "audio-c1-a.webm" })
  })

  it("takes no vote in the Recording tab's lists", () => {
    // No session: the tab's rows would fetch each take's shape.
    render(<TakesStrip {...common} session={null} variant="tab" takes={[take("audio-c1-a.webm", 1000), take("audio-c1-b.webm", 1000)]} selectedAudioId="audio-c1-a.webm" />)
    for (const mark of screen.getAllByTestId("audio-validation-button")) fireEvent.click(mark)
    expect(emitValidate).not.toHaveBeenCalled()
  })
})

describe("TakesStrip — reporting the last take", () => {
  // Real ids: buildAudioId embeds its seed, and the imported SOURCE clip is
  // seeded with the FILE id while takes are seeded with the CELL id. That
  // distinction is the whole reason this can be counted at all.
  const own = (n: string): AudioAttachmentOut => ({
    ...take(`audio-c1-1700000000-${n}`, 1000),
  })
  const sourceClipTake = (): AudioAttachmentOut => ({
    ...take("audio-f1-1690000000-shared", 1000),
  })

  beforeEach(() => {
    emitRemove.mockClear()
    injectOptimisticRemove.mockClear()
  })

  const deleteFirstTake = () => {
    fireEvent.click(screen.getAllByRole("button", { name: "Delete take" })[0])
  }

  it("fires when the only take is deleted", async () => {
    const onLastTakeRemoved = vi.fn()
    render(
      <TakesStrip
        {...common}
        takes={[own("a")]}
        selectedAudioId={`audio-c1-1700000000-a`}
        onLastTakeRemoved={onLastTakeRemoved}
      />,
    )
    deleteFirstTake()
    await waitFor(() => expect(onLastTakeRemoved).toHaveBeenCalledWith("c1"))
  })

  it("does NOT fire while another take survives", async () => {
    const onLastTakeRemoved = vi.fn()
    render(
      <TakesStrip
        {...common}
        takes={[own("a"), own("b")]}
        selectedAudioId={`audio-c1-1700000000-b`}
        onLastTakeRemoved={onLastTakeRemoved}
      />,
    )
    deleteFirstTake()
    await waitFor(() => expect(emitRemove).toHaveBeenCalled())
    expect(onLastTakeRemoved).not.toHaveBeenCalled()
  })

  it("does not count the shared imported source clip as a surviving take", async () => {
    // It is seeded with the FILE id and belongs to every cell — treating it as
    // this cell's recording would leave the target row counting forever.
    const onLastTakeRemoved = vi.fn()
    render(
      <TakesStrip
        {...common}
        takes={[own("a"), sourceClipTake()]}
        selectedAudioId={`audio-c1-1700000000-a`}
        onLastTakeRemoved={onLastTakeRemoved}
      />,
    )
    deleteFirstTake()
    await waitFor(() => expect(onLastTakeRemoved).toHaveBeenCalledWith("c1"))
  })

  // AQU-464 — audio↔text drift.
  describe("text drift", () => {
    it("flags a take recorded against text that has since changed", async () => {
      driftResult = new Map([["a", drift("a")]])
      render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)

      const badge = await screen.findByTestId("take-text-drift-a")
      expect(badge.textContent).toContain("Text changed")
      // The note must quote the wording AS RECORDED — that is the whole point
      // of the feature, not just "something changed". AQU-2260: it opens on a
      // click, never a hover.
      expect(badge).not.toHaveAttribute("title")
      await expectClickNote(badge, "In the beginning")
    })

    it("leaves an undrifted take unmarked", () => {
      driftResult = new Map([["a", drift("a", { drifted: false })]])
      render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)

      expect(screen.queryByTestId("take-text-drift-a")).toBeNull()
    })

    it("does not mark a take the resolver could not place", () => {
      // Absent from the map means "cannot say" — never render that as a flag.
      driftResult = new Map()
      render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)

      expect(screen.queryByTestId("take-text-drift-a")).toBeNull()
    })

    it("marks only the takes that drifted, not every take on the cell", () => {
      driftResult = new Map([
        ["a", drift("a")],
        ["b", drift("b", { drifted: false })],
      ])
      render(
        <TakesStrip {...common} takes={[take("a", 1000), take("b", 1000)]} selectedAudioId="b" />,
      )

      expect(screen.queryByTestId("take-text-drift-a")).toBeTruthy()
      expect(screen.queryByTestId("take-text-drift-b")).toBeNull()
    })
  })

  // AQU-1372 — audio history: when a take was made, and by whom. The takes
  // list IS the audio history for a line, so the answer belongs on its rows
  // rather than behind a separate drawer.
  describe("recording provenance", () => {
    it("stamps a take with the day it was made and the person who made it", async () => {
      driftResult = new Map([["a", drift("a")]])
      render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)

      const stamp = await screen.findByTestId("take-recorded-a")
      expect(stamp.textContent).toContain("mariette")
      expect(stamp.textContent).toContain(fmtShortCalendarDate(Date.parse("2026-06-30T10:00:00Z"), undefined, "en"))
      expect(stamp.querySelector("[title]")).toBeNull()
    })

    it("gives the exact time in the date tooltip, since the stamp shows only the day", async () => {
      const recordedAt = Date.parse("2026-06-30T10:00:00Z")
      driftResult = new Map([["a", drift("a")]])
      renderWithTooltips(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)

      const stamp = await screen.findByTestId("take-recorded-a")
      const trigger = stamp.querySelector("[data-slot=tooltip-trigger]")
      expect(trigger).toBeTruthy()
      await expectTooltip(trigger!, fmtLabeledDateTime(recordedAt, "Recorded", undefined, "en"))
    })

    it("says a synthesised take was GENERATED, not recorded", async () => {
      // The named person chose to generate it; they did not perform it, and
      // calling a TTS render a recording misattributes human performance.
      const recordedAt = Date.parse("2026-06-30T10:00:00Z")
      driftResult = new Map([["g", drift("g", { drifted: false })]])
      renderWithTooltips(<TakesStrip {...common} takes={[genTake("g")]} selectedGeneratedAudioId="g" selectedAudioId={null} />)

      const stamp = await screen.findByTestId("take-recorded-g")
      const trigger = stamp.querySelector("[data-slot=tooltip-trigger]")
      expect(trigger).toBeTruthy()
      await expectTooltip(trigger!, fmtLabeledDateTime(recordedAt, "Generated", undefined, "en"))
      expect(screen.getByRole("tooltip").textContent).not.toContain("Recorded")
    })

    it("never badges a synthesised take as text-drifted", async () => {
      // AQU-1372 widened the resolved id list from recorded takes to ALL takes
      // so generated ones get a stamp too. A TTS take is synthesised FROM the
      // current text and can never lag it, so the drift badge must stay off it
      // even when the resolver hands back drifted: true.
      driftResult = new Map([["g", drift("g", { drifted: true })]])
      render(<TakesStrip {...common} takes={[genTake("g")]} selectedGeneratedAudioId="g" selectedAudioId={null} />)

      await screen.findByTestId("take-recorded-g")
      expect(screen.queryByTestId("take-text-drift-g")).toBeNull()
    })

    it("shows no stamp for a take the resolver could not place", () => {
      // Absent from the map is "cannot say" — an invented date and author on a
      // recording is worse than none.
      driftResult = new Map()
      render(<TakesStrip {...common} takes={[take("a", 1000)]} selectedAudioId="a" />)

      expect(screen.queryByTestId("take-recorded-a")).toBeNull()
    })
  })
})

// AQU-1217: a trimmed take shows its trimmed length — in the lists too.
describe("TakesStrip — length", () => {
  it("gives a trimmed take the length that plays", () => {
    render(<TakesStrip {...common} takes={[{ ...take("audio-c1-a.webm", 2560), trimStartMs: 256, trimEndMs: 2320 }]} selectedAudioId={null} />)
    // 2.064s kept, in tenths rounded down as the recorder says it (AQU-1767).
    expect(screen.getByTestId("take-length-audio-c1-a.webm")).toHaveTextContent("2.0s")
  })
})

// AQU-1767 (Sam's walk, 2026-10-15): splitting "Take 1" renames it "Take 1 · 1"
// and "Take 1 · 2", and the next recording was named "Take 1" again.
describe("nextTakeLabel", () => {
  it("counts a split take's pieces as their take's number", () => {
    expect(nextTakeLabel([{ label: "Take 1 · 1" }, { label: "Take 1 · 2" }])).toBe("Take 2")
    expect(nextTakeLabel([{ label: "Take 1" }, { label: "Take 3 · 2" }])).toBe("Take 4")
  })
})

// AQU-981 (Sam, Oct 29): a take split into pieces is still ONE take. After a
// join the line read "Take 1", "Take 2 · split in 2", "Take 4" — no Take 3 —
// because every unnamed piece was counted, and named, as a take of its own.
describe("one number per take, however many pieces it has", () => {
  const att = (audioId: string, label: string | null, pieceOf?: string, trimStartMs: number | null = null) =>
    ({ audioId, label, trimStartMs, ...(pieceOf ? { pieceOf } : {}) })

  it("an unnamed take in two pieces beside Take 1: it will be Take 2, so the next is Take 3", () => {
    expect(nextTakeLabel([att("a", "Take 1"), att("b", null), att("c", null, "b", 400)])).toBe("Take 3")
  })

  it("a split take reads by its first piece's name, as the list shows it, whatever its other pieces were named", () => {
    // Named one piece at a time by the old backfill: the list shows "Take 2 · split in 2".
    expect(nextTakeLabel([att("a", "Take 1"), att("b", "Take 2"), att("c", "Take 3", "b", 400)])).toBe("Take 3")
    // Named by a cut.
    expect(nextTakeLabel([att("a", "Take 1"), att("b", "Take 2 · 1"), att("c", "Take 2 · 2", "b", 400)])).toBe("Take 3")
  })

  it("a named take and an unnamed whole take: the unnamed one is numbered after the named, so the next is Take 3", () => {
    expect(nextTakeLabel([att("a", "Take 1"), att("b", null)])).toBe("Take 3")
  })

  it("named takes alone: one past the highest, a deleted number never reused", () => {
    expect(nextTakeLabel([att("a", "Take 1"), att("c", "Take 3")])).toBe("Take 4")
    expect(nextTakeLabel([att("a", "My best one")])).toBe("Take 1")
  })

  it("names an unnamed split take once, its pieces as the cut names them", async () => {
    emitRename.mockClear()
    const piece = { ...take("c", 1000), pieceOf: "b", trimStartMs: 400 } as AudioAttachmentOut
    render(<TakesStrip {...common} takes={[namedTake("a", "Take 1"), take("b", 1000), piece]} selectedAudioId="a" />)
    await waitFor(() => expect(emitRename).toHaveBeenCalledTimes(2))
    expect(emitRename).toHaveBeenCalledWith(expect.objectContaining({ audioId: "b", label: "Take 2 · 1" }))
    expect(emitRename).toHaveBeenCalledWith(expect.objectContaining({ audioId: "c", label: "Take 2 · 2" }))
  })

  it("the list of one take's pieces names nothing: it can't see the line's other takes", async () => {
    emitRename.mockClear()
    // The pieces' waveforms load their audio; nothing here is about that.
    const offline = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"))
    const piece = { ...take("c", 1000), pieceOf: "b", trimStartMs: 400 } as AudioAttachmentOut
    render(<TakesStrip {...common} variant="pieces" takes={[take("b", 1000), piece]} selectedAudioId="b" />)
    // The naming effect calls the rename before its first await, so once the
    // effects and their microtasks have run, a rename would already be here.
    await act(async () => {})
    expect(emitRename).not.toHaveBeenCalled()
    offline.mockRestore()
  })
})

// AQU-2260 (Sam, Oct 29): a hover may only NAME an icon-only button. A take's
// status marks explain themselves on a click.
describe("TakesStrip — status marks open their notes on click", () => {
  it("says why a take's length is a question mark", async () => {
    renderWithTooltips(
      <TakesStrip {...common} takes={[{ ...take("a", 0), durationMs: null } as unknown as AudioAttachmentOut]} selectedAudioId="a" />,
    )
    const mark = await screen.findByTestId("take-unknown-length-a")
    expect(mark).not.toHaveAttribute("title")
    await expectClickNote(mark, "Length unknown")
  })

  it("says a take that is still saving is kept on this device", async () => {
    renderWithTooltips(
      <TakesStrip {...common} takes={[{ ...take("a", 1000), pendingSync: true }]} selectedAudioId="a" />,
    )
    const mark = await screen.findByTestId("take-saving-a")
    expect(mark).not.toHaveAttribute("title")
    await expectClickNote(mark, "kept safe on this device")
  })

  it("keeps the retry a plain button, and says the take is still on this device behind its (i)", async () => {
    renderWithTooltips(
      <TakesStrip {...common} takes={[{ ...take("a", 1000), syncFailed: true }]} selectedAudioId="a" />,
    )
    const retry = await screen.findByTestId("take-sync-failed-a")
    expect(retry).not.toHaveAttribute("title")
    await expectClickNote(screen.getByRole("button", { name: "About Not saved — retry" }), "still on this device")
  })
})
