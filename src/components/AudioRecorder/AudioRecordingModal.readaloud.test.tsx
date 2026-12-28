// AQU-646 stage 4: the line the performer reads is not always the cell being
// recorded.
//
// Once an episode's audio VTT is imported, `cells` are the AUDIO CUES — the
// units the picture wants recorded — and a cue carries only a transcript of the
// English soundtrack, never a translation. The words to perform live on the
// SUBTITLE cells it is linked to. `readAloudFor` is how the modal stops
// assuming those are the same row.
//
// The fallback matters as much as the feature: every arrangement WITHOUT audio
// cues passes no resolver at all and must keep showing the cell's own
// translation, unchanged.

import { describe, it, expect, vi, beforeEach } from "vitest"
import type { ComponentProps } from "react"
import { fireEvent, render, screen } from "@testing-library/react"
import { expectTooltip, renderWithTooltips } from "@/test-utils/tooltip"
import type { CellData } from "@/hooks/useCells"
import type { ProjectRecord } from "@/lib/parsers/types"

vi.mock("@/hooks/useOnline", () => ({ useOnline: () => true }))
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "tok", username: "sam" }, loading: false }),
}))
vi.mock("@/hooks/useAudioRecorder", () => ({
  useAudioRecorder: () => ({
    state: { kind: "idle" },
    start: vi.fn(),
    stop: vi.fn(),
    reset: vi.fn(),
    prewarm: vi.fn(),
  }),
}))
vi.mock("./probeMicPermission", () => ({ probeMicPermission: vi.fn(async () => "granted" as const) }))
vi.mock("@/hooks/useFileAudioAttachments", () => ({
  useFileAudioAttachments: () => ({ byCellId: new Map(), isLoading: false, revalidate: vi.fn() }),
  mergeCellsWithAudio: (cells: unknown[]) => cells,
}))
vi.mock("@/lib/import", () => ({ probeDurationMsSafe: vi.fn(async () => 1000) }))
vi.mock("@/lib/audio/audio-attachments-bus", () => ({
  notifyAudioAttachmentsChanged: vi.fn(),
  injectOptimisticAudioAttachment: vi.fn(),
  injectOptimisticAudioRemove: vi.fn(),
}))
vi.mock("@/lib/sync/events-emit", () => ({
  emitCellAudioPlace: vi.fn(async () => "evt"),
  emitCellAudioAttach: vi.fn(async () => "evt"),
  emitCellAudioSelect: vi.fn(async () => "evt"),
  emitCellAudioValidate: vi.fn(async () => "evt"),
  emitCellAudioRemove: vi.fn(async () => "evt"),
  emitCellAudioRename: vi.fn(async () => "evt"),
}))
vi.mock("@/lib/audio/sync-token-fetcher", () => ({
  audioSyncTokenFetcherForSession: () => async () => "sync-tok",
}))
vi.mock("@/lib/audio/upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async () => new ArrayBuffer(8)),
  uploadCellAudio: vi.fn(async () => ({ audioId: "a", ext: "webm", url: "frontier-audio://a.webm" })),
  deleteCellAudio: vi.fn(async () => {}),
}))
vi.mock("@/lib/audio/bytes-cache", async () => ({
  ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub,
  audioCacheGet: vi.fn(async () => null), audioCachePutBlob: vi.fn(async () => {}) }))
vi.mock("@/lib/audio/project-audio-state", () => ({ markProjectHasAudioDataSoon: vi.fn() }))
vi.mock("@/lib/audio/transcribe-status", () => ({ setTranscribeStatus: vi.fn(), waitAtTranscribeLimit: () => async () => {} }))
vi.mock("@/lib/audio/transcribe", () => ({ transcribeCell: vi.fn(async () => {}) }))
vi.mock("@/lib/audio/audio-coordinator", () => ({
  pushAudioShortcutOverride: () => () => {},
  setActiveAudio: () => {},
  clearActiveAudioIf: () => {},
  claimActiveAudio: () => {},
  getActiveAudio: () => null,
}))
// AQU-1217: the ready screen's selected-take waveform has its own suite
// (AudioRecordingModal.ready.test.tsx); here it is inert.
vi.mock("@/hooks/useCellAudio", () => ({
  useCellAudio: () => ({
    state: "idle", error: null, isPlaying: false, currentTime: 0, duration: 0,
    peaks: null, peaksState: "idle",
    play: async () => {}, pause: () => {}, seek: () => {}, setVolume: () => {},
    setTrim: () => {}, requestPeaks: async () => {}, ensureBytes: async () => new Uint8Array(),
  }),
}))

import { AudioRecordingModal } from "./AudioRecordingModal"

const project = { id: "p1", name: "P", ttsSettings: {} } as unknown as ProjectRecord

const FILM = "https://cdn.example.com/ep.mp4"
/** The film hangs on the TEXT file. The cue sibling is not in `files` at all —
 *  the workspace filters audio-cue siblings out of every file list. */
const projectWithFilm = {
  id: "p1",
  name: "P",
  ttsSettings: {},
  files: [{ id: "f-text", name: "ep.vtt", coreMediaUrl: FILM }],
} as unknown as ProjectRecord

/** An audio cue: source transcript only, never a translation of its own. */
const cue = {
  id: "cue-1",
  fileId: "f-cues",
  original: "Pay me, pay me",
  translated: "",
  medium: "text",
  startTime: 4,
  endTime: 9,
} as unknown as CellData

type ReadAloudFor = ComponentProps<typeof AudioRecordingModal>["readAloudFor"]

function renderModal(readAloudFor?: ReadAloudFor, onGenerate?: ComponentProps<typeof AudioRecordingModal>["onGenerate"]) {
  renderWithTooltips(
    <AudioRecordingModal
      open
      project={project}
      cells={[cue]}
      activeCellId="cue-1"
      username="sam"
      onActiveCellChange={() => {}}
      readAloudFor={readAloudFor}
      onGenerate={onGenerate}
      onClose={() => {}}
    />,
  )
}

describe("what the performer reads", () => {
  beforeEach(() => localStorage.clear())

  it("falls back to the cell's own translation when no resolver is given", () => {
    // Every project without an audio VTT. Unchanged behaviour.
    const plain = { ...cue, translated: "Paie-moi" } as CellData
    render(
      <AudioRecordingModal
        open
        project={project}
        cells={[plain]}
        activeCellId="cue-1"
        username="sam"
        onActiveCellChange={() => {}}
        onClose={() => {}}
      />,
    )
    expect(screen.getByTestId("rec-read-aloud")).toHaveTextContent("Paie-moi")
    expect(screen.queryByTestId("rec-cue-reference")).not.toBeInTheDocument()
  })

  it("shows the LINKED subtitle's translation, not the cue's empty one", () => {
    renderModal(() => ({ text: "Paie-moi, paie-moi, on y va." }))
    expect(screen.getByTestId("rec-read-aloud")).toHaveTextContent("Paie-moi, paie-moi, on y va.")
  })

  it("adds the cue's own transcript when one subtitle spans several cues", () => {
    // The performer is handed the whole subtitle and has to know which part of
    // it is this take's. The transcript is the only thing that can say so —
    // splitting the translation automatically would be guesswork across
    // languages that do not share word order.
    renderModal(() => ({ text: "Paie-moi, paie-moi, on y va.", reference: "Pay me, pay me" }))
    expect(screen.getByTestId("rec-cue-reference")).toHaveTextContent("Pay me, pay me")
  })

  it("omits the transcript when the cue owns its subtitle outright", () => {
    // Nothing to disambiguate, so the second line would just be clutter.
    renderModal(() => ({ text: "Je le vois.", reference: null }))
    expect(screen.queryByTestId("rec-cue-reference")).not.toBeInTheDocument()
  })

  it("says 'not translated' for an unlinked cue, and still offers the transcript", () => {
    // The ~10 genuinely unsubtitled utterances per episode — "Whoa!", "Nah."
    // There is nothing to read, so the transcript is offered as reference
    // rather than as words to say.
    renderModal(() => ({ text: "", reference: "Whoa!" }))
    expect(screen.getByTestId("rec-read-aloud")).toHaveTextContent("not translated")
    expect(screen.getByTestId("rec-cue-reference")).toHaveTextContent("Whoa!")
  })

  // THE REGRESSION (Sam, 2026-08-14: "video in the recording modal has been
  // lost… no expand video button anymore"). Recording moved onto the audio
  // cues, so `activeCell.fileId` became the hidden cue sibling — which carries
  // no coreMediaUrl AND is filtered out of `project.files` entirely. The film
  // lookup therefore missed twice over and the picture vanished with no error
  // anywhere. The cell being RECORDED and the file that owns the FILM are two
  // different things now, and this is what says so.
  describe("the film survives takes moving to the cue sibling", () => {
    it("finds the picture on the TEXT file while recording a cue", () => {
      render(
        <AudioRecordingModal
          open
          project={projectWithFilm}
          cells={[cue]}
          activeCellId="cue-1"
          username="sam"
          onActiveCellChange={() => {}}
          filmFileId="f-text"
          onClose={() => {}}
        />,
      )
      expect(screen.getByTestId("rec-video")).toBeInTheDocument()
    })

    it("goes dark again when the cue's own file is trusted for it", () => {
      // Without `filmFileId` the lookup falls back to the cue's file (f-cues),
      // which owns no picture — i.e. exactly the broken behaviour. Pinning it
      // keeps the fallback honest rather than accidentally finding some film.
      render(
        <AudioRecordingModal
          open
          project={projectWithFilm}
          cells={[cue]}
          activeCellId="cue-1"
          username="sam"
          onActiveCellChange={() => {}}
          onClose={() => {}}
        />,
      )
      expect(screen.queryByTestId("rec-video")).not.toBeInTheDocument()
    })
  })

  it("still shows the cue's transcript as the Source line", () => {
    // Unchanged: the source pane is the cue's own words either way, which is
    // what makes the read-aloud line's provenance readable at a glance.
    renderModal(() => ({ text: "Paie-moi" }))
    expect(screen.getByText("Pay me, pay me")).toBeInTheDocument()
  })
})

// AQU-646 stage 6. The character spreadsheet imported 637 names and 637 camera
// states correctly and there was nowhere to see them — the recorder had no
// reference to cast anywhere in it. These are the two things a performer
// settles before the first word, so they sit above the line.
describe("who is speaking, and whether the camera is on them", () => {
  beforeEach(() => localStorage.clear())

  it("names the character above the line", () => {
    renderModal(() => ({ text: "Paie-moi", castName: "Mary", cameraState: "on" }))
    expect(screen.getByTestId("rec-read-aloud-cast")).toHaveTextContent("Mary")
  })

  it("says on camera, which is the fact that changes the take", () => {
    // Lip-sync. This is the whole reason the sheet's Camera column was worth
    // importing, so it must not read as a bare "on".
    renderModal(() => ({ text: "Paie-moi", castName: "Mary", cameraState: "on" }))
    expect(screen.getByTestId("rec-read-aloud-camera")).toHaveTextContent("on camera")
  })

  it("says off camera when it is", () => {
    renderModal(() => ({ text: "Paie-moi", castName: "Mary", cameraState: "off" }))
    expect(screen.getByTestId("rec-read-aloud-camera")).toHaveTextContent("off camera")
  })

  it("shows both speakers when one heard line covers two", () => {
    renderModal(() => ({ text: "Paie-moi", castName: "Jesus / Mary", cameraState: "mixed" }))
    expect(screen.getByTestId("rec-read-aloud-cast")).toHaveTextContent("Jesus / Mary")
    expect(screen.getByTestId("rec-read-aloud-camera")).toHaveTextContent("mixed")
  })

  it("shows nothing for an unlinked cue rather than 'unknown'", () => {
    // The ~10 unsubtitled utterances an episode. Same honesty as the
    // read-aloud line itself, which says nothing rather than inventing words.
    renderModal(() => ({ text: "", reference: "Whoa!" }))
    expect(screen.queryByTestId("rec-read-aloud-cast")).not.toBeInTheDocument()
    expect(screen.queryByTestId("rec-read-aloud-camera")).not.toBeInTheDocument()
  })

  it("keeps the camera pill out when the character is unknown", () => {
    // A camera state with nobody to attach it to is a floating fact.
    renderModal(() => ({ text: "Paie-moi", castName: null, cameraState: "on" }))
    expect(screen.queryByTestId("rec-read-aloud-camera")).not.toBeInTheDocument()
  })

  // THE REGRESSION THIS COULD HAVE CAUSED. The read-aloud box is a measured
  // five-line fit whose font size is binary-searched against a pixel budget —
  // put the character line INSIDE it and the performer's type silently shrinks
  // to make room. It shares the label's row instead, outside the box.
  it("does not shrink the line the performer reads", () => {
    const size = () => screen.getByTestId("rec-read-aloud").style.fontSize
    const { unmount } = render(
      <AudioRecordingModal
        open project={project} cells={[cue]} activeCellId="cue-1" username="sam"
        onActiveCellChange={() => {}} onClose={() => {}}
        readAloudFor={() => ({ text: "Paie-moi, paie-moi, on y va." })}
      />,
    )
    const withoutCast = size()
    unmount()
    renderModal(() => ({
      text: "Paie-moi, paie-moi, on y va.",
      castName: "Mary",
      cameraState: "on",
    }))
    expect(size()).toBe(withoutCast)
    // And the header is genuinely outside the measured element, not merely
    // equal-sized by luck in jsdom.
    expect(screen.getByTestId("rec-read-aloud")).not.toContainElement(
      screen.getByTestId("rec-read-aloud-cast"),
    )
  })
})

// The first line opened used to keep its full size: the dialog's content mounts
// after `open` turns true, so the fit ran with nothing to measure and never
// ran again, and the end of a long verse was cut off with no sign of it.
describe("a line too long for five lines at full size", () => {
  beforeEach(() => localStorage.clear())

  it("is made smaller until it fits as soon as the recorder opens", () => {
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
      // Six lines at 26px, five from 22px down.
      return this.dataset.testid === "rec-read-aloud"
        ? parseFloat(this.style.lineHeight) * (parseFloat(this.style.fontSize) > 22 ? 6 : 5)
        : 0
    })
    // A tall window: the room is the full five lines from the start, as on a
    // laptop, so nothing else sets off a second fit.
    const room = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800)
    try {
      renderModal(() => ({ text: "Come! Let us cast lots to find out who is responsible for this calamity." }))
      expect(screen.getByTestId("rec-read-aloud").style.fontSize).toBe("22px")
    } finally {
      height.mockRestore()
      room.mockRestore()
    }
  })
})

// Media redesign slice 2 (gap 8, P2.3): an Audio language has no translation,
// so the performer reads the source and the recorder never says "not translated".
describe("what the performer reads in an Audio language", () => {
  beforeEach(() => localStorage.clear())

  function renderAudioOnly(cell: CellData, readAloudFor?: ReadAloudFor) {
    renderWithTooltips(
      <AudioRecordingModal
        open
        project={project}
        cells={[cell]}
        activeCellId={cell.id}
        username="sam"
        onActiveCellChange={() => {}}
        readAloudFor={readAloudFor}
        onClose={() => {}}
        deliversAudioOnly
      />,
    )
  }

  it("reads the line's source text, never \"not translated\"", () => {
    const verse = { ...cue, id: "v-3", original: "In the days when the judges ruled", translated: "" } as CellData
    renderAudioOnly(verse)
    expect(screen.getByTestId("rec-read-aloud").textContent).toBe("In the days when the judges ruled")
    expect(screen.queryByText("not translated")).toBeNull()
  })

  it("reads the heard line's own words on a dubbing file", () => {
    renderAudioOnly(cue, () => ({ text: "", reference: "Pay me, pay me" }))
    expect(screen.getByTestId("rec-read-aloud").textContent).toBe("Pay me, pay me")
    expect(screen.queryByTestId("rec-cue-reference")).toBeNull()
  })
})

// The pencil beside "Read aloud": a typo spotted mid-session is one click from
// the editor, caret in the line's target text.
describe("the edit-text pencil", () => {
  beforeEach(() => localStorage.clear())

  function renderWithEdit(cell: CellData, opts: { readAloudFor?: ReadAloudFor; deliversAudioOnly?: boolean } = {}) {
    const onEditText = vi.fn()
    renderWithTooltips(
      <AudioRecordingModal
        open
        project={project}
        cells={[cell]}
        activeCellId={cell.id}
        username="sam"
        onActiveCellChange={() => {}}
        readAloudFor={opts.readAloudFor}
        deliversAudioOnly={opts.deliversAudioOnly}
        onEditText={onEditText}
        onClose={() => {}}
      />,
    )
    return onEditText
  }

  it("sits beside the label when the line has text, and hands back the line it is on", () => {
    const onEditText = renderWithEdit({ ...cue, translated: "Paie-moi" } as CellData)
    fireEvent.click(screen.getByTestId("rec-edit-text"))
    expect(onEditText).toHaveBeenCalledWith("cue-1")
  })

  it("is named for what it does", async () => {
    renderWithEdit({ ...cue, translated: "Paie-moi" } as CellData)
    expect(screen.getByRole("button", { name: "Edit this text" })).toBeInTheDocument()
    await expectTooltip(screen.getByTestId("rec-edit-text"), "Edit this text")
  })

  // A cue's words live on its subtitle; the workspace resolves that row, so
  // the modal reports the cue and nothing else.
  it("is offered on a cue whose linked subtitle is translated", () => {
    const onEditText = renderWithEdit(cue, { readAloudFor: () => ({ text: "Paie-moi, paie-moi" }) })
    fireEvent.click(screen.getByTestId("rec-edit-text"))
    expect(onEditText).toHaveBeenCalledWith("cue-1")
  })

  it("is absent on an untranslated line — there is nothing to correct", () => {
    renderWithEdit(cue)
    expect(screen.getByTestId("rec-read-aloud")).toHaveTextContent("not translated")
    expect(screen.queryByTestId("rec-edit-text")).toBeNull()
  })

  it("is absent on whitespace-only text", () => {
    renderWithEdit({ ...cue, translated: "   " } as CellData)
    expect(screen.queryByTestId("rec-edit-text")).toBeNull()
  })

  // An Audio language reads the SOURCE here, which is not the target to edit.
  it("is absent in an Audio language", () => {
    renderWithEdit({ ...cue, translated: "" } as CellData, { deliversAudioOnly: true })
    expect(screen.getByTestId("rec-read-aloud")).toHaveTextContent("Pay me, pay me")
    expect(screen.queryByTestId("rec-edit-text")).toBeNull()
  })

  it("is absent when the workspace offers no way to edit", () => {
    renderModal(() => ({ text: "Paie-moi" }))
    expect(screen.getByTestId("rec-read-aloud")).toHaveTextContent("Paie-moi")
    expect(screen.queryByTestId("rec-edit-text")).toBeNull()
  })
})

// COMEANDSEE batch 2 (board 81 A/B): the window on a line paired with a
// reference — the same on every file.
describe("on a line with a reference", () => {
  beforeEach(() => localStorage.clear())

  it("says when the line's own words were pulled from a reference, then trimmed (M6)", () => {
    renderModal(() => ({ text: "لا أريدك أن توقظ الآخرين.", origin: "trimmed" }))
    expect(screen.getByTestId("rec-text-origin")).toHaveTextContent("pulled from a reference, then trimmed")
  })

  it("adds no note for a paired line's words", () => {
    renderModal(() => ({ text: "يا معلّم؟" }))
    expect(screen.queryByTestId("rec-text-origin")).toBeNull()
  })

  it("offers Generate with the line's voice, reading the words shown (D6)", () => {
    const onGenerate = vi.fn(async () => true)
    renderModal(() => ({ text: "يا معلّم؟", generateVoice: "Hadi" }), onGenerate)
    const button = screen.getByTestId("rec-generate")
    expect(button).toHaveTextContent("Generate with Hadi")
    fireEvent.click(button)
    expect(onGenerate).toHaveBeenCalledWith("cue-1", "يا معلّم؟")
  })

  it("offers no Generate on a line with nothing to read", () => {
    renderModal(() => ({ text: "", generateVoice: "Hadi" }), vi.fn(async () => true))
    expect(screen.queryByTestId("rec-generate")).toBeNull()
  })
})
