// AQU-2811: WHERE THE VOICES RAIL GOES WHEN A CLIP STOPS BEING SELECTED.
//
// Living on the Edge, 2026-12-01: deselecting a clip left them looking at a
// panel that said the clip was no longer on the line, with its back arrow as
// the only way out of it. The rail has to fall back by itself, and it has to
// fall back to the Make speech overview — the workflow the clip was opened out
// of — rather than to the cast roster.
//
// The panels themselves are stubbed: what is under test is the rail's routing,
// which is the whole of the change.
import { describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import type { CellData } from "@/hooks/useCells"
import type { ProjectRecord, Voice } from "@/lib/parsers/types"

vi.mock("../VoiceLibraryPanel", () => ({
  VoiceLibraryPanel: () => <div data-testid="stub-roster" />,
}))
vi.mock("./inspector/ClipInspector", () => ({
  ClipInspector: ({ onBack }: { onBack: () => void }) => (
    <div data-testid="stub-inspector">
      <button type="button" onClick={onBack}>Back</button>
    </div>
  ),
}))
vi.mock("./inspector/MakeSpeechPanel", () => ({
  MakeSpeechPanel: () => <div data-testid="stub-make-speech" />,
}))
vi.mock("./inspector/AddVoicePanel", () => ({
  AddVoicePanel: () => <div data-testid="stub-add-voice" />,
}))
vi.mock("@/hooks/useCustomVoiceStatus", () => ({ useCustomVoiceStates: () => new Map() }))
vi.mock("@/lib/audio/timeline-selection", () => ({ useTimelineSelection: () => [] }))

const { VoiceSidebar } = await import("./VoiceSidebar")

const voices: Voice[] = [{ id: "v-chip", name: "Chip", provider: "elevenlabs", elevenLabs: { voiceId: "el-chip" } }]

const project = {
  id: "p1", name: "The Journey — Arabic", files: [], lanes: [],
  syncRole: { level: 4 }, projectLeadsManageVoices: true,
} as unknown as ProjectRecord

const tts = {
  settings: { voices }, laneSettings: { voices }, voices, allVoices: voices,
  castStats: {}, saveTts: vi.fn(),
} as unknown as Parameters<typeof VoiceSidebar>[0]["tts"]

/** The line as the client had it: one generated take, selected. */
const cell = (over: Partial<CellData> = {}): CellData => ({
  id: "c1", fileId: "f1", translated: "هذا كان في البدء", selectedAudioId: "tts.mp3",
  attachments: { "tts.mp3": { url: "frontier-audio://tts.mp3", type: "audio", durationMs: 4000 } },
  ...over,
} as unknown as CellData)

function renderRail(over: {
  clip?: Parameters<typeof VoiceSidebar>[0]["clip"]
  makeSpeech?: Parameters<typeof VoiceSidebar>[0]["makeSpeech"]
} = {}) {
  const onClose = vi.fn()
  const clip = over.clip === undefined
    ? {
        cell: cell(), audioId: "tts.mp3", fileId: "f1", busy: false,
        loadTake: vi.fn(), onRegenerate: vi.fn(), onPickVoice: vi.fn(), onClose,
      }
    : over.clip
  // `in`, not `=== undefined`: "no Make speech on this file" IS undefined, and
  // has to be distinguishable from leaving the argument out.
  const makeSpeech = "makeSpeech" in over
    ? over.makeSpeech
    : {
        lines: [], selectedCellIds: [], picked: [],
        actions: {} as Parameters<typeof VoiceSidebar>[0]["makeSpeech"] extends infer M
          ? M extends { actions: infer A } ? A : never : never,
        onClearPicked: vi.fn(), onLineState: vi.fn(),
      }
  const view = render(
    <VoiceSidebar
      cells={[cell()]} project={project} projectId="p1" tts={tts} session={null}
      username="dev" targetLanguage="ar" fileId="f1" laneId="lane-ar"
      clip={clip} makeSpeech={makeSpeech}
    />,
  )
  const rerenderWith = (next: Parameters<typeof VoiceSidebar>[0]["clip"]) =>
    act(() => {
      view.rerender(
        <VoiceSidebar
          cells={[cell()]} project={project} projectId="p1" tts={tts} session={null}
          username="dev" targetLanguage="ar" fileId="f1" laneId="lane-ar"
          clip={next} makeSpeech={makeSpeech}
        />,
      )
    })
  return { onClose, rerenderWith }
}

describe("the Voices rail when a clip is deselected", () => {
  it("shows the inspector while the clip is selected", () => {
    renderRail()
    expect(screen.getByTestId("stub-inspector")).toBeInTheDocument()
    expect(screen.queryByTestId("stub-make-speech")).not.toBeInTheDocument()
  })

  it("returns to the Make speech overview when the clip is deselected", () => {
    const { rerenderWith } = renderRail()
    rerenderWith(null)
    expect(screen.getByTestId("stub-make-speech")).toBeInTheDocument()
    expect(screen.queryByTestId("stub-inspector")).not.toBeInTheDocument()
    expect(screen.queryByTestId("stub-roster")).not.toBeInTheDocument()
  })

  it("keeps the inspector's own back arrow going to the cast roster", () => {
    // The back arrow is a deliberate move out of the whole flow, and the rail
    // has always answered it with the roster. Only deselecting changed.
    const { onClose, rerenderWith } = renderRail()
    act(() => { screen.getByRole("button", { name: "Back" }).click() })
    expect(onClose).toHaveBeenCalledTimes(1)
    rerenderWith(null)
    expect(screen.getByTestId("stub-roster")).toBeInTheDocument()
    expect(screen.queryByTestId("stub-make-speech")).not.toBeInTheDocument()
  })

  it("falls back to the roster when the file has no Make speech to go back to", () => {
    const { rerenderWith } = renderRail({ makeSpeech: undefined })
    rerenderWith(null)
    expect(screen.getByTestId("stub-roster")).toBeInTheDocument()
  })

  it("never shows a clip whose take the line no longer has", () => {
    // The stale panel itself: the workspace holds {cellId, audioId}, which
    // outlives the take it names. The rail drops the selection rather than
    // rendering the inspector's "this clip is no longer on the line" state.
    const onClose = vi.fn()
    const { rerenderWith } = renderRail()
    rerenderWith({
      cell: cell({ attachments: {} }), audioId: "tts.mp3", fileId: "f1", busy: false,
      loadTake: vi.fn(), onRegenerate: vi.fn(), onPickVoice: vi.fn(), onClose,
    })
    expect(screen.queryByTestId("stub-inspector")).not.toBeInTheDocument()
    expect(screen.getByTestId("stub-make-speech")).toBeInTheDocument()
    // …and the timeline is told, so it stops drawing the clip as selected.
    expect(onClose).toHaveBeenCalled()
  })

  it("holds the inspector open while the line is being regenerated", () => {
    // A regenerate replaces the take and follows the line to the new one, so
    // the attachment can be momentarily absent. Closing the panel mid-flight
    // would pull it out from under someone watching it run.
    const { rerenderWith } = renderRail()
    rerenderWith({
      cell: cell({ attachments: {} }), audioId: "tts.mp3", fileId: "f1", busy: true,
      loadTake: vi.fn(), onRegenerate: vi.fn(), onPickVoice: vi.fn(), onClose: vi.fn(),
    })
    expect(screen.getByTestId("stub-inspector")).toBeInTheDocument()
  })
})
