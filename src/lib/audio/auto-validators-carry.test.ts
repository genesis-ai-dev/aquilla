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
import { takeTranscriptHumanCorrected } from "@/lib/transcript-cleanup/rows"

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

// AQU-2733 browser pass (Nov 25): the editor's rows dropped what ASR heard, so
// a transcript a person corrected read as never corrected there, and Transcribe
// again / the row's Retry replaced it without asking.
describe("what ASR heard survives every copy of a take", () => {
  const heard = {
    ...entry,
    attachments: { "take-1": { ...entry.attachments["take-1"], asrText: "namo ore jate tu elimelek", asrModel: "omni", transcriptAi: null } },
    audioTimings: { "take-1": [{ word: "Namo", t0: 0, t1: 1, start: 0, end: 4 }, { word: "ořé", t0: 1, t1: 2, start: 5, end: 8 }, { word: "jaté", t0: 2, t1: 3, start: 9, end: 13 }, { word: "tu", t0: 3, t1: 4, start: 14, end: 16 }, { word: "Élimélékh", t0: 4, t1: 5, start: 17, end: 26 }] },
  } as unknown as CellAudioEntry

  it("applyRowOverlays keeps asrText and asrModel, so the row knows its transcript was corrected", () => {
    const row = applyRowOverlays(cell, { audioEntry: heard })
    expect(row.attachments?.["take-1"]?.asrText).toBe("namo ore jate tu elimelek")
    expect(row.attachments?.["take-1"]?.asrModel).toBe("omni")
    expect(takeTranscriptHumanCorrected(row.attachments?.["take-1"], row.audioTimings?.["take-1"], [])).toBe(true)
  })

  it("applyRowOverlays keeps the AI-cleanup mark", () => {
    const ai = { model: "m", at: 1, changes: 2 }
    const withAi = { ...heard, attachments: { "take-1": { ...heard.attachments["take-1"], transcriptAi: ai } } } as unknown as CellAudioEntry
    expect(applyRowOverlays(cell, { audioEntry: withAi }).attachments?.["take-1"]?.transcriptAi).toEqual(ai)
  })

  it("attachmentOutFrom keeps them while a write is in flight", () => {
    const row = applyRowOverlays(cell, { audioEntry: heard })
    const out = attachmentOutFrom("take-1", row.attachments!["take-1"]!, "recording")
    expect(out.asrText).toBe("namo ore jate tu elimelek")
    expect(out.asrModel).toBe("omni")
    const ai = { model: "m", at: 1, changes: 2 }
    const aiRow = applyRowOverlays(cell, { audioEntry: { ...heard, attachments: { "take-1": { ...heard.attachments["take-1"], transcriptAi: ai } } } as unknown as CellAudioEntry })
    expect(attachmentOutFrom("take-1", aiRow.attachments!["take-1"]!, "recording").transcriptAi).toEqual(ai)
  })
})

// AQU-2733 review (Nov 27): whose words a transcript is rides every copy too.
// A copy that dropped it would fall back to comparing with what ASR heard,
// which reads a one-word correction (it taught a rule) as untouched.
describe("whose words a transcript is survives every copy of a take", () => {
  const mine = {
    ...entry,
    attachments: { "take-1": { ...entry.attachments["take-1"], asrText: "namo ore", asrModel: "omni", transcriptAi: null, transcriptByPerson: true } },
    audioTimings: { "take-1": [{ word: "Namo", t0: 0, t1: 1, start: 0, end: 4 }, { word: "ořé", t0: 1, t1: 2, start: 5, end: 8 }] },
  } as unknown as CellAudioEntry

  it("mergeCellsWithAudio, applyRowOverlays and attachmentOutFrom keep transcriptByPerson", () => {
    const [merged] = mergeCellsWithAudio([cell], new Map([["c1", mine]]))
    expect(merged.attachments?.["take-1"]?.transcriptByPerson).toBe(true)
    const row = applyRowOverlays(cell, { audioEntry: mine })
    expect(row.attachments?.["take-1"]?.transcriptByPerson).toBe(true)
    expect(attachmentOutFrom("take-1", row.attachments!["take-1"]!, "recording").transcriptByPerson).toBe(true)
  })
})
