// AQU-2697: a click on a line's recording opens THAT recording. On a file with
// heard lines (audio cues), the recordings hang on the cues' own file, which
// the Voices rail can't inspect; the click still brought the rail forward, on
// whatever it showed last: Make speech.
//
// Renders the takes row and the rail joined the way the workspace joins them.
import { useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"

vi.mock("@/lib/audio/transport-pause", () => ({ pauseAllTransports: vi.fn() }))
vi.mock("../VoiceLibraryPanel", () => ({ VoiceLibraryPanel: () => <div data-testid="roster" /> }))
vi.mock("./inspector/ClipInspector", () => ({
  ClipInspector: ({ audioId }: { audioId: string }) => <div data-testid="clip-inspector">{audioId}</div>,
}))
vi.mock("./inspector/MakeSpeechPanel", () => ({ MakeSpeechPanel: () => <div data-testid="make-speech-panel" /> }))
vi.mock("@/hooks/useCustomVoiceStatus", () => ({ useCustomVoiceStates: () => new Map() }))

import { VoiceSidebar } from "./VoiceSidebar"
import { openClickedTake } from "./take-click"
import { TargetAudioLane } from "../timeline/TargetAudioLane"
import { buildTimelineLayout } from "@/lib/timeline/layout"
import { __resetStationTargetForTests, getStationTarget, openHiddenPick, openInStation, type StationTarget } from "@/lib/station/target"
import type { CellData } from "@/hooks/useCells"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { ProjectTtsApi } from "@/hooks/useProjectTts"

const OPEN_FILE = "subtitles"
const takeId = (id: string) => `audio-${id}-1700000000-take.wav`
const line = (fileId: string, id: string, startTime: number, recorded: boolean) => ({
  id, fileId, original: "words", translated: "words", medium: "text", startTime, endTime: startTime + 5,
  ...(recorded ? { selectedAudioId: takeId(id) } : {}),
  attachments: recorded ? { [takeId(id)]: { type: "audio", url: "frontier-audio://take", slot: "recording", durationMs: 4_000 } } : {},
}) as unknown as CellData

const openRecorder = vi.fn()

/** `takesFile`: the file the recordings hang on (the cues', or the open file itself). */
function Workspace({ takesFile, stationShowing = true }: { takesFile: string; stationShowing?: boolean }) {
  const [tab, setTab] = useState<string | null>(null)
  const [inspected, setInspected] = useState<StationTarget | null>(null)
  const [picked, setPicked] = useState<readonly string[]>([])
  const cells = [line(takesFile, "a", 0, true), line(takesFile, "b", 10, false)]
  const clip = inspected && inspected.fileId === OPEN_FILE ? cells.find((c) => c.id === inspected.cellId) : null
  return (
    <>
      <div data-testid="tab">{tab ?? "closed"}</div>
      <button type="button" onClick={() => setTab(null)}>close the rail</button>
      <TargetAudioLane
        validationRequirementAudio={1} pxPerSec={40} viewStartSec={0} viewEndSec={100} selectedId={null}
        editable snapEnabled={false} onSelect={() => {}}
        layout={buildTimelineLayout("dubbing", cells, cells, null, { standInLenSec: () => 4 })}
        items={[{ cell: cells[0], kind: "take", audioId: takeId("a") }]}
        emptyCells={[cells[1]]}
        onOpenRecording={openRecorder}
        onPickGhost={(id) => { setPicked([id]); setInspected(null); setTab("voices") }}
        onSelectTake={(cellId, audioId) => openClickedTake(
          { fileId: takesFile, cellId, audioId: audioId! },
          { openFileId: OPEN_FILE, stationShowing },
          { inspect: setInspected, clearPicked: () => setPicked([]), bringForward: () => setTab("voices") },
        )}
      />
      {/* Kept mounted, as the workspace's rail keeps its view. */}
      <VoiceSidebar
        cells={cells} project={{ id: "p1", targetLanguage: "", lanes: [] } as unknown as ProjectRecord} projectId="p1"
        tts={{ settings: {}, laneSettings: {}, voices: [], allVoices: [], saveTts: vi.fn(), castStats: new Map() } as unknown as ProjectTtsApi}
        session={null} username="sam" fileId={OPEN_FILE}
        clip={clip && inspected ? { cell: clip, audioId: inspected.audioId, fileId: inspected.fileId, busy: false, loadTake: vi.fn(), onRegenerate: vi.fn(), onPickVoice: vi.fn(), onClose: () => setInspected(null) } : null}
        makeSpeech={{ lines: [], selectedCellIds: [], actions: {} as never, picked, onClearPicked: () => setPicked([]), onLineState: vi.fn() }}
      />
    </>
  )
}

beforeEach(() => {
  __resetStationTargetForTests()
  openRecorder.mockClear()
})

describe.each([
  ["a film's heard lines", "audio-cues"],
  ["no source audio of its own", OPEN_FILE],
])("a file with %s", (_name, takesFile) => {
  it("a click on a recording opens it in the Station, never Make speech", () => {
    render(<Workspace takesFile={takesFile} />)
    // The rail was last left on Make speech.
    fireEvent.click(screen.getByTestId("make-speech-open"))
    fireEvent.click(screen.getByText("close the rail"))
    act(() => { fireEvent.click(screen.getByTestId("tl-target-a")) })
    expect(getStationTarget()).toEqual({ fileId: takesFile, cellId: "a", audioId: takeId("a") })
    // The rail comes forward only when it can show that recording.
    if (takesFile === OPEN_FILE) {
      expect(screen.getByTestId("tab")).toHaveTextContent("voices")
      expect(screen.getByTestId("clip-inspector")).toHaveTextContent(takeId("a"))
    } else {
      expect(screen.getByTestId("tab")).toHaveTextContent("closed")
    }
  })

  // Sam's choice (Nov 30): a click never brings a hidden Station up.
  it("with the Station hidden, a click only remembers the recording for when it next shows", () => {
    const before = { fileId: takesFile, cellId: "z", audioId: takeId("z") }
    act(() => openInStation(before))
    render(<Workspace takesFile={takesFile} stationShowing={false} />)
    act(() => { fireEvent.click(screen.getByTestId("tl-target-a")) })
    expect(getStationTarget()).toEqual(before)
    act(() => { openHiddenPick() })
    expect(getStationTarget()).toEqual({ fileId: takesFile, cellId: "a", audioId: takeId("a") })
  })

  it("the mic beside Make speech opens the recorder on that line, and nothing else", () => {
    render(<Workspace takesFile={takesFile} />)
    fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-b"))
    fireEvent.click(screen.getByTestId("tl-target-empty-b-record"))
    expect(openRecorder).toHaveBeenCalledWith("b")
    expect(screen.getByTestId("tab")).toHaveTextContent("closed")
  })

  it("Make speech itself still opens the voices on that line", () => {
    render(<Workspace takesFile={takesFile} />)
    fireEvent.pointerEnter(screen.getByTestId("tl-target-empty-b"))
    fireEvent.click(screen.getByTestId("tl-target-empty-b-speech"))
    expect(openRecorder).not.toHaveBeenCalled()
    expect(screen.getByTestId("tab")).toHaveTextContent("voices")
    expect(screen.getByTestId("make-speech-panel")).toBeInTheDocument()
  })
})
