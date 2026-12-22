// What the audio card says when a file has tracks beyond the four it starts
// with. (AQU-646 stage 4, 2026-08-26)
//
// Sam set the conditions precisely: per line is the multi-track deliverable and
// the ONLY one; by character stays the default row's; and wherever a file
// carries added tracks, by character must say so — "a small subtle warning
// about those tracks not being exported with this selection".
//
// The gating half matters just as much and is easier to miss: the audio card
// decided a file had "nothing to export" by reading only the default track's
// two slots, so a file whose recordings live entirely on an added track offered
// no audio export at all — and "per line carries the new tracks" would have
// been a promise you could not reach from the dialog.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react"

import { ExportDialog } from "./ExportDialog"
import type { CellData } from "@/hooks/useCells"
import type { TimelineTrack } from "@/lib/timeline/tracks"

vi.mock("@/lib/export/export-service", () => ({ downloadBlob: vi.fn() }))
vi.mock("@/hooks/useProjectCells", () => ({ useProjectCells: vi.fn() }))

import { useProjectCells } from "@/hooks/useProjectCells"

const mockProjectCells = vi.mocked(useProjectCells)

function plain(id: string): CellData {
  return {
    id, fileId: "f1", original: "source", translated: "translated",
    context: "", group: "", startTime: 1, endTime: 2,
  } as CellData
}

/** A take on the DEFAULT dub row. */
const recorded = (id: string, startTime: number): CellData =>
  ({
    ...plain(id), startTime, endTime: startTime + 1,
    selectedAudioId: `take-${id}`,
    attachments: { [`take-${id}`]: { url: `frontier-audio://take-${id}.wav`, type: "audio" } },
  }) as CellData

/** A take on an ADDED track — its slot is the track's id. */
const onTrack = (id: string, startTime: number, trackId: string): CellData =>
  ({
    ...plain(id), startTime, endTime: startTime + 1,
    selectedBySlot: { [trackId]: `t-${id}` },
    attachments: { [`t-${id}`]: { url: `frontier-audio://t-${id}.wav`, type: "audio" } },
  }) as CellData

const track = (id: string, name: string, kind: TimelineTrack["kind"]) =>
  ({ id, kind, name, order: 0 }) as unknown as TimelineTrack

const DERIVED = [
  track("source-subtitles", "Source text", "source-subtitles"),
  track("target-subtitles", "Target text", "target-subtitles"),
  track("source-audio", "Source audio", "source-audio"),
  track("target-audio", "Target audio", "target-audio"),
]

const BASE_PROPS = {
  open: true,
  onOpenChange: vi.fn(),
  projectId: "p1",
  projectName: "Demo project",
  activeFileId: "f1",
  activeFileName: "episode.vtt",
  // THE AUDIO CARD ONLY EXISTS ON A DUBBING FILE, and that is keyed on the
  // import type alone. Left as null, the whole card — the mode radios, the
  // notice, the Export button beside them — never renders, and every assertion
  // below would pass or fail for reasons that have nothing to do with tracks.
  activeFileType: "vtt",
  projectFiles: [{ id: "f1", name: "episode.vtt", type: "vtt" }],
  targetLanguage: "es",
  getToken: async () => null,
}

beforeEach(() => {
  vi.clearAllMocks()
  // THE DIALOG REMEMBERS ITS MODE PER USER AND PROJECT, in localStorage, and
  // these tests all share one project id — so without this each case inherits
  // whatever the previous one left selected, and a test asserting the DEFAULT
  // mode passes or fails on test order (2026-08-27).
  try {
    localStorage.removeItem("aq.exportdlg.v1")
  } catch {
    /* private mode — nothing was persisted either */
  }
  mockProjectCells.mockReturnValue({
    files: [], isLoading: false, isTruncated: false,
    revalidate: vi.fn(), applyOptimisticTargetEdit: vi.fn(),
  } as ReturnType<typeof useProjectCells>)
})

const openAudioCard = () => {
  const card = screen.getByTestId("export-audio-card") as HTMLDetailsElement
  if (!card.open) fireEvent.click(card.querySelector("summary")!)
}
const note = () => screen.queryByTestId("export-audio-added-tracks-note")
/** THE AUDIO CARD'S OWN BUTTON, which is "Export audio".
 *
 *  Not `/^Export$/` — that matches the dialog's generic bottom button, which
 *  lives outside this card and is enabled for reasons having nothing to do with
 *  audio. Asserting on it made three of these tests pass while the thing they
 *  described was broken, and kept passing when the fix was reverted. */
const exportAudioButton = () => screen.getByRole("button", { name: /Export audio/i })

// AQU-2488 (Sam, Nov 9): EVERY AUDIO EXPORT CARRIES EVERY TRACK THAT HOLDS
// SOUND. By character used to read the main Target audio track only, and said
// so in a small amber notice wherever a file had added tracks. An export is
// what Play plays, so the notice is gone because what it warned about is gone:
// a second voice goes to its line's character, a layer is a stem of its own.

describe("added tracks and the by-character export", () => {
  it("shows no notice about tracks being left out, with or without added tracks", () => {
    const { unmount } = render(<ExportDialog {...BASE_PROPS} cells={[recorded("s1", 5)]} timelineTracks={DERIVED} />)
    openAudioCard()
    expect(note()).toBeNull()
    unmount()
    render(
      <ExportDialog
        {...BASE_PROPS} cells={[recorded("s1", 5)]}
        timelineTracks={[...DERIVED, track("trk-es", "Spanish", "audio")]}
      />,
    )
    openAudioCard()
    expect(note()).toBeNull()
    expect(exportAudioButton()).toBeEnabled()
  })
})

describe("a file whose recordings are ONLY on an added track", () => {
  const props = {
    ...BASE_PROPS,
    cells: [onTrack("s1", 5, "trk-es")],
    timelineTracks: [...DERIVED, track("trk-es", "Spanish", "audio")],
  }

  it("offers the audio export", () => {
    render(<ExportDialog {...props} />)
    openAudioCard()
    expect(exportAudioButton()).toBeEnabled()
  })

  // …and the same file with the takes removed must NOT offer it, or the test
  // above proves only that the button is always on.
  it("refuses when there is genuinely nothing anywhere", () => {
    render(<ExportDialog {...props} cells={[plain("s1")]} />)
    openAudioCard()
    expect(exportAudioButton()).toBeDisabled()
  })

  // The preview says who is recorded, and a line recorded on an added voice
  // track is recorded: its take is in a stem of its own, named for the
  // character and the track (AQU-2488, review, Nov 9).
  it("counts the line as recorded in the by-character preview", () => {
    render(<ExportDialog {...props} />)
    openAudioCard()
    const preview = within(screen.getByTestId("export-character-preview"))
    expect(preview.getByText(/1 line/)).toBeInTheDocument()
    expect(screen.queryByText(/Nothing is recorded yet/)).toBeNull()
    expect(screen.queryByText(/is on an added track/)).toBeNull()
  })

  // By character can write these takes now, so the window no longer moves the
  // choice to By line.
  it("stays on By character, which now exports them", async () => {
    render(<ExportDialog {...props} />)
    openAudioCard()
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: /By character/ })).toBeChecked()
    })
  })
})
