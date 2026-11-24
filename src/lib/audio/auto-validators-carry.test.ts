// AQU-2733 review: the automatic-vote mark rides every copy the app makes of
// a take's attachment. Each of these copies rebuilds the attachment field by
// field with every field optional, so a field left off one is dropped with no
// type error — and a dropped mark reads the recorder's automatic vote as a
// person's approval, silencing "words differ" on that take.
import { describe, it, expect } from "vitest"
import type { CellData } from "@/hooks/useCells"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { mergeCellsWithAudio } from "@/hooks/useFileAudioAttachments"
import { applyRowOverlays } from "@/components/editor-row-overlays"
import { attachmentOutFrom } from "@/lib/audio/cut-take"
import { takeApproved } from "@/lib/audio/transcript-verdict"

const cell = { id: "c1", fileId: "f1", original: "", translated: "" } as unknown as CellData
const entry: CellAudioEntry = {
  attachments: {
    "take-1": {
      audioId: "take-1", url: "frontier-audio://take-1", slot: "recording", mimeType: null, voiceId: null,
      referenceAudioId: null, durationMs: 1000, label: null, trimStartMs: null, trimEndMs: null,
      validatorCount: 1, validators: ["ana"], autoValidators: ["ana"],
    },
  },
  selectedBySlot: { recording: "take-1" },
  selectedAudioId: "take-1",
  selectedGeneratedVoiceAudioId: null,
  audioTimings: {},
} as unknown as CellAudioEntry

describe("autoValidators survives every copy of a take", () => {
  it("mergeCellsWithAudio", () => {
    const [merged] = mergeCellsWithAudio([cell], new Map([["c1", entry]]))
    expect(merged.attachments?.["take-1"]?.autoValidators).toEqual(["ana"])
    expect(takeApproved([merged.attachments?.["take-1"]])).toBe(false)
  })

  it("applyRowOverlays (the editor's rows)", () => {
    const row = applyRowOverlays(cell, { audioEntry: entry })
    expect(row.attachments?.["take-1"]?.autoValidators).toEqual(["ana"])
    expect(takeApproved([row.attachments?.["take-1"]])).toBe(false)
  })

  it("attachmentOutFrom (the overlay a write in flight shows)", () => {
    const row = applyRowOverlays(cell, { audioEntry: entry })
    const out = attachmentOutFrom("take-1", row.attachments!["take-1"]!, "recording")
    expect(out.autoValidators).toEqual(["ana"])
  })

  it("and a take with no automatic vote carries none", () => {
    const plain = { ...entry, attachments: { "take-1": { ...entry.attachments["take-1"], autoValidators: undefined } } } as CellAudioEntry
    const [merged] = mergeCellsWithAudio([cell], new Map([["c1", plain]]))
    expect(merged.attachments?.["take-1"]).not.toHaveProperty("autoValidators")
    expect(takeApproved([merged.attachments?.["take-1"]])).toBe(true)
  })
})
