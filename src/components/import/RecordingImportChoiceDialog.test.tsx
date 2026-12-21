// AQU-2837: a film too long to transcribe on import on this device: Import
// and transcribe… is refused, and its (i) says what to do instead.
import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { estimateTranscriptionCost } from "@/lib/audio/transcription-cost"
import { RecordingImportChoiceDialog, type RecordingChoiceFile } from "./RecordingImportChoiceDialog"

const cost = estimateTranscriptionCost({ durationsMs: [60 * 60_000], chosenModel: "auto" as never, onDevice: false })
const draw = (file: Partial<RecordingChoiceFile>) => render(
  <RecordingImportChoiceDialog
    files={[{ name: "Episode 1.mp4", sizeBytes: 1200 * 1024 * 1024, durationMs: 60 * 60_000, isVideo: true, ...file }]}
    block={null} cost={cost} onWhole={() => {}} onTranscribe={() => {}} onCancel={() => {}}
  />,
)

describe("RecordingImportChoiceDialog: a film too long to transcribe here", () => {
  it("refuses Import and transcribe…, and the (i) says to import it whole, then split it", async () => {
    draw({ tooLongToTranscribe: true })
    expect(screen.getByTestId("recording-import-transcribe")).toBeDisabled()
    expect(screen.getByTestId("recording-import-whole")).toBeEnabled()
    await userEvent.click(screen.getByTestId("recording-import-why"))
    expect(screen.getByText("This film is too long to transcribe on import. Import it whole, then Split into lines.")).toBeVisible()
  })

  it("a film that fits keeps the choice", () => {
    draw({})
    expect(screen.getByTestId("recording-import-transcribe")).toBeEnabled()
    expect(screen.queryByTestId("recording-import-why")).toBeNull()
  })
})
