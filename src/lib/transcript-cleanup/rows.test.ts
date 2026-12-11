import { describe, expect, it, vi } from "vitest"
import type { CellData } from "@/hooks/useCells"
import type { Concept } from "@/lib/terminology/types"
import type { CorrectionRule } from "@/lib/audio/transcript-corrections"
import {
  cleanupTerms,
  isHumanCorrected,
  mayRetranscribeTake,
  neighbourTranscripts,
  pickCleanupPairs,
  pickCorrectedOnly,
  NO_TRANSCRIPT_ROWS,
  pickWritingSamples,
  sectionsToTranscribe,
  stableTranscriptRows,
  takeTranscriptHumanCorrected,
  transcriptRowOf,
  type TranscriptRow,
} from "./rows"

const timings = (text: string) =>
  text.split(" ").map((word, i) => ({ word, t0: i, t1: i + 1, start: 0, end: 0 }))

/** A target take: audio id seeded with the cell id (see audioIdSeededWith). */
function take(id: string, opts: { heard?: string; transcript?: string; ai?: boolean; validated?: boolean } = {}): CellData {
  const audioId = `${id}-take1`
  return {
    id,
    fileId: "f1",
    selectedAudioId: audioId,
    attachments: {
      [audioId]: {
        url: `frontier-audio://${audioId}`,
        type: "audio",
        isDeleted: false,
        createdAt: 0,
        updatedAt: 0,
        ...(opts.heard ? { asrText: opts.heard } : {}),
        ...(opts.ai ? { transcriptAi: { model: "m", at: 1, changes: 1 } } : {}),
        ...(opts.validated ? { validatorCount: 1 } : {}),
      },
    },
    audioTimings: opts.transcript ? { [audioId]: timings(opts.transcript) } : {},
  } as unknown as CellData
}

/** A line voiced only by TTS (AQU-2146): the recording slot is empty and the
 *  generated voice is selected in its own slot, as withProjections reads it. */
function voice(id: string, opts: { deleted?: boolean } = {}): CellData {
  const audioId = `${id}-voice1`
  return {
    id,
    fileId: "f1",
    selectedGeneratedVoiceAudioId: audioId,
    attachments: {
      [audioId]: {
        url: `frontier-audio://${audioId}`,
        type: "audio",
        slot: "generatedVoice",
        voiceId: "v1",
        isDeleted: Boolean(opts.deleted),
        createdAt: 0,
        updatedAt: 0,
      },
    },
    audioTimings: {},
  } as unknown as CellData
}

const row = (c: CellData): TranscriptRow => transcriptRowOf(c)!

describe("transcriptRowOf", () => {
  it("reads a take's transcript from its timings and keeps what ASR heard apart from it", () => {
    const r = row(take("c1", { heard: "eema akasema", transcript: "Yesu akasema" }))
    expect(r.transcript).toBe("Yesu akasema")
    expect(r.heard).toBe("eema akasema")
    expect(r.isSourceSegment).toBe(false)
  })

  it("skips a cell with no clip — there is nothing to transcribe", () => {
    expect(transcriptRowOf({ id: "c1", fileId: "f1" } as unknown as CellData)).toBeNull()
  })

  it("falls back to the selected generated voice when the recording slot is empty (AQU-2146)", () => {
    const r = row(voice("c1"))
    expect(r.audioId).toBe("c1-voice1")
    expect(r.isSourceSegment).toBe(false)
    expect(r.transcript).toBe("")
    expect(r.heard).toBeNull()
  })

  it("prefers the recorded take over a generated voice, as playback does", () => {
    const recorded = take("c1", { transcript: "Yesu akasema" })
    const both = {
      ...recorded,
      selectedGeneratedVoiceAudioId: "c1-voice1",
      attachments: { ...recorded.attachments, ...voice("c1").attachments },
    } as CellData
    expect(row(both).audioId).toBe("c1-take1")
  })

  it("skips a line whose only generated voice was deleted", () => {
    expect(transcriptRowOf(voice("c1", { deleted: true }))).toBeNull()
  })

  it("keeps a media line on its source segment, whatever voice sits beside it", () => {
    // The imported clip is seeded with the FILE id and holds the recording slot.
    const clip = "audio-f1-1-src"
    const c = {
      ...voice("c1"),
      medium: "media",
      selectedAudioId: clip,
      transcription: "In the beginning",
      attachments: {
        ...voice("c1").attachments,
        [clip]: { url: `frontier-audio://${clip}`, type: "audio", slot: "recording", isDeleted: false, createdAt: 0, updatedAt: 0 },
      },
    } as unknown as CellData
    const r = row(c)
    expect(r.audioId).toBe(clip)
    expect(r.isSourceSegment).toBe(true)
    expect(r.transcript).toBe("In the beginning")
  })
})

describe("isHumanCorrected", () => {
  const learned: CorrectionRule[] = [{ heard: "eema", corrected: "Yesu", count: 2, updatedAt: 0 }]

  it("does not count a transcript that only carries the learned word fixes — no person changed it", () => {
    expect(isHumanCorrected(row(take("c1", { heard: "eema akasema", transcript: "Yesu akasema" })), learned)).toBe(false)
  })

  it("counts a transcript a person changed beyond the learned fixes", () => {
    expect(isHumanCorrected(row(take("c1", { heard: "eema akasema", transcript: "Yesu alisema" })), learned)).toBe(true)
  })

  // Capital letters and punctuation are orthography. A person who added them
  // has taught the cleanup how this language is written; reading that as "no
  // correction" left the next cleanup with nothing to copy.
  it("counts capital letters and punctuation a person added", () => {
    expect(isHumanCorrected(row(take("c1", { heard: "yesu akasema", transcript: "Yesu akasema." })), [])).toBe(true)
  })

  it("does not count a difference that is only where the spaces fall around punctuation", () => {
    expect(isHumanCorrected(row(take("c1", { heard: "Yesu, akasema", transcript: "Yesu , akasema" })), [])).toBe(false)
  })

  it("never counts an AI cleanup awaiting review — the model must not learn from itself", () => {
    expect(isHumanCorrected(row(take("c1", { heard: "eema", transcript: "Yesu alisema", ai: true })), [])).toBe(false)
  })
})

describe("pickCleanupPairs", () => {
  it("offers the corrections most like this recording first, one per distinct correction", () => {
    const target = row(take("t", { heard: "eema akaenda mji" }))
    const rows = [
      row(take("a", { heard: "kitu kingine", transcript: "kitu kingine sana" })),
      row(take("b", { heard: "eema akasema", transcript: "Yesu akasema" })),
      row(take("c", { heard: "eema akasema", transcript: "Yesu akasema" })),
      target,
    ]
    const pairs = pickCleanupPairs(rows, target, target.heard!, [])
    expect(pairs).toEqual([
      { heard: "eema akasema", corrected: "Yesu akasema" },
      { heard: "kitu kingine", corrected: "kitu kingine sana" },
    ])
  })

  it("never uses an AI cleanup or an untouched transcript as an example", () => {
    const target = row(take("t", { heard: "x" }))
    const rows = [
      row(take("a", { heard: "eema", transcript: "Yesu", ai: true })),
      row(take("b", { heard: "same words", transcript: "same words" })),
      target,
    ]
    expect(pickCleanupPairs(rows, target, "x", [])).toEqual([])
  })
})

describe("pickCorrectedOnly", () => {
  it("uses validated transcripts that have no saved ASR text as spelling examples", () => {
    const target = row(take("t", { heard: "x" }))
    const rows = [row(take("a", { transcript: "Yesu akasema", validated: true })), row(take("b", { transcript: "not validated" })), target]
    expect(pickCorrectedOnly(rows, target)).toEqual(["Yesu akasema"])
  })
})

describe("cleanupTerms", () => {
  const concepts = [
    { id: "1", sourceTerm: "Jesus", status: "active", createdAt: "", renderings: [
      { rendering: "Yesu", status: "preferred" },
      { rendering: "Isa", status: "forbidden" },
    ] },
    { id: "2", sourceTerm: "Old", status: "deprecated", createdAt: "", renderings: [{ rendering: "Zamani", status: "preferred" }] },
  ] as unknown as Concept[]

  it("gives a take the lane's renderings, never a forbidden one", () => {
    expect(cleanupTerms(concepts, false)).toEqual([{ term: "Yesu" }])
  })

  it("gives source speech the headwords", () => {
    expect(cleanupTerms(concepts, true)).toEqual([{ term: "Jesus" }])
  })
})

describe("neighbourTranscripts", () => {
  it("is empty for a take: a take's context would be the written line, which must not reach the model", () => {
    const target = row(take("t", { transcript: "a" }))
    expect(neighbourTranscripts([row(take("a", { transcript: "b" })), target], target)).toEqual([])
  })
})

describe("pickWritingSamples", () => {
  const line = (id: string, translated: string) => ({ ...take(id, { heard: "h", transcript: "h" }), translated }) as CellData
  const cells = [line("c0", "Mstari sifuri."), line("c1", "Mstari mmoja."), line("c2", "Mstari mbili."), line("c3", ""), line("c4", "Mstari mmoja.")]

  // A take's transcript is compared with the line it reads to catch
  // misreadings, so the cleanup must never be shown that line.
  it("offers the nearest written lines, never the line the take reads, each once", () => {
    expect(pickWritingSamples(cells, row(cells[2]))).toEqual(["Mstari mmoja.", "Mstari sifuri."])
  })

  it("offers none for a source segment: its lane's writing is its own transcripts", () => {
    expect(pickWritingSamples(cells, { ...row(cells[2]), isSourceSegment: true })).toEqual([])
  })
})

// AQU-2654: the list of cells is rebuilt, a new object per cell, whenever any
// cell of the file changes or its audio is read again. A row made afresh from
// it every time is a new prop for every row of the list.
describe("stableTranscriptRows", () => {
  const file = () => [
    take("c0", { heard: "eema akasema", transcript: "eema akasema" }),
    { id: "c1", fileId: "f1" } as CellData, // no audio: not a row
    take("c2", { heard: "amina", transcript: "amina" }),
  ]

  it("lists the same rows a fresh build would, labelled by the line's place among the cells", () => {
    const cells = file()
    const { rows, labels } = stableTranscriptRows(cells, NO_TRANSCRIPT_ROWS)
    expect(rows).toEqual([transcriptRowOf(cells[0]), transcriptRowOf(cells[2])])
    expect([...labels]).toEqual([["c0", "1"], ["c2", "3"]])
    const named = stableTranscriptRows([{ ...cells[0], cellLabel: "GEN 1:1" } as CellData], NO_TRANSCRIPT_ROWS)
    expect(named.labels.get("c0")).toBe("GEN 1:1")
  })

  it("hands back the very same rows when new cell objects say the same", () => {
    const first = stableTranscriptRows(file(), NO_TRANSCRIPT_ROWS)
    expect(stableTranscriptRows(file(), first)).toBe(first)
  })

  it("replaces only the row whose line changed, whatever the change", () => {
    const first = stableTranscriptRows(file(), NO_TRANSCRIPT_ROWS)
    const cases: Array<(cell: CellData) => CellData> = [
      // the transcript
      () => take("c2", { heard: "amina", transcript: "Amina" }),
      // what ASR heard
      () => take("c2", { heard: "amin", transcript: "amina" }),
      // the AI mark
      () => take("c2", { heard: "amina", transcript: "amina", ai: true }),
      // a validation vote
      () => take("c2", { heard: "amina", transcript: "amina", validated: true }),
      // the line's own text, which a take's timings are aligned to
      (cell) => ({ ...cell, translated: "Amina." }) as CellData,
      // a word's timing, with the words unchanged
      (cell) => ({ ...cell, audioTimings: { "c2-take1": [{ word: "amina", t0: 0.5, t1: 1, start: 0, end: 0 }] } }) as CellData,
      // another take appearing on the line
      (cell) => ({ ...cell, attachments: { ...cell.attachments, extra: { url: "frontier-audio://extra", type: "audio" } } }) as CellData,
    ]
    for (const change of cases) {
      const cells = file()
      cells[2] = change(cells[2])
      const next = stableTranscriptRows(cells, first)
      expect(next.rows[0]).toBe(first.rows[0])
      expect(next.rows[1]).not.toBe(first.rows[1])
      expect(next.rows[1]).toEqual(transcriptRowOf(cells[2]))
    }
  })

  it("follows rows that come, go and move", () => {
    const first = stableTranscriptRows(file(), NO_TRANSCRIPT_ROWS)
    const grown = [...file(), take("c3")]
    const more = stableTranscriptRows(grown, first)
    expect(more.rows.map((r) => r.cell.id)).toEqual(["c0", "c2", "c3"])
    expect(more.rows.slice(0, 2)).toEqual([first.rows[0], first.rows[1]])
    expect(more.rows[0]).toBe(first.rows[0])

    const fewer = stableTranscriptRows(file().slice(1), more)
    expect(fewer.rows).toEqual([first.rows[1]])
    // c2 is now the second cell of the file, and is labelled so.
    expect(fewer.labels.get("c2")).toBe("2")

    const swapped = stableTranscriptRows([file()[2], file()[0]], first)
    expect(swapped).not.toBe(first)
    expect(swapped.rows).toEqual([first.rows[1], first.rows[0]])
  })
})

// AQU-2733 review: "Transcribe" on selected timeline sections re-runs ASR over
// every one of them. A transcript a person corrected by hand is theirs: one
// confirm naming how many, and declined, those are left out of the run.
describe("sectionsToTranscribe", () => {
  const edited = take("a", { heard: "in the beginnin", transcript: "In the beginning" })
  const untouched = take("b", { heard: "was the word", transcript: "was the word" })
  const empty = take("c")

  it("runs straight through when nothing in the selection was edited by hand", () => {
    const confirm = vi.fn(() => false)
    expect(sectionsToTranscribe([untouched, empty], [], confirm)).toEqual([untouched, empty])
    expect(confirm).not.toHaveBeenCalled()
  })

  it("asks once, naming how many, and replaces them when the person agrees", () => {
    const confirm = vi.fn(() => true)
    expect(sectionsToTranscribe([edited, untouched, empty], [], confirm)).toEqual([edited, untouched, empty])
    expect(confirm).toHaveBeenCalledExactlyOnceWith(1)
  })

  it("leaves the hand-edited ones out when the person declines", () => {
    expect(sectionsToTranscribe([edited, untouched, empty], [], () => false)).toEqual([untouched, empty])
  })
})

// AQU-2733 review 5: every "transcribe this take again" — the Recording tab's
// Transcribe again and the row's Retry after a failed run — asks before
// replacing a transcript a person corrected by hand.
describe("mayRetranscribeTake", () => {
  it("asks first when the transcript was corrected by hand, and goes on only on yes", () => {
    const att = { asrText: "the translated mine" }
    const yes = vi.fn(() => true)
    const no = vi.fn(() => false)
    expect(mayRetranscribeTake(att, timings("the translated lime"), [], no)).toBe(false)
    expect(no).toHaveBeenCalledTimes(1)
    expect(mayRetranscribeTake(att, timings("the translated lime"), [], yes)).toBe(true)
  })
  it("re-runs an untouched transcript without asking", () => {
    const ask = vi.fn(() => false)
    expect(mayRetranscribeTake({ asrText: "the translated lime" }, timings("the translated lime"), [], ask)).toBe(true)
    expect(mayRetranscribeTake(undefined, undefined, [], ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })
})

// AQU-2733 review (Nov 27): the server's word on whose words a transcript is
// beats the comparison, which depends on this device's learned word fixes.
describe("takeTranscriptHumanCorrected reads the server's marker first", () => {
  // A person fixed "elimelek" to "Elimelech"; the edit taught that rule.
  const rule: CorrectionRule = { heard: "elimelek", corrected: "Elimelech", count: 1, updatedAt: 1 }
  const words = timings("namo Elimelech")

  it("a person's one-word correction that taught a rule still reads as theirs", () => {
    expect(takeTranscriptHumanCorrected({ asrText: "namo elimelek" }, words, [rule])).toBe(false) // the old comparison's miss
    expect(takeTranscriptHumanCorrected({ asrText: "namo elimelek", transcriptByPerson: true }, words, [rule])).toBe(true)
  })

  it("the machine's words read as the machine's even when they differ from what was heard", () => {
    // Transcribed after the rule was learned: the fix is the app's, not a person's.
    expect(takeTranscriptHumanCorrected({ asrText: "namo elimelek", transcriptByPerson: false }, words, [])).toBe(false)
  })

  it("Transcribe again asks on a person's words and not on the machine's", () => {
    const ask = vi.fn(() => false)
    expect(mayRetranscribeTake({ asrText: "namo elimelek", transcriptByPerson: true }, words, [rule], ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(mayRetranscribeTake({ asrText: "namo elimelek", transcriptByPerson: false }, words, [], ask)).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it("the selected sections' run counts by the marker too", () => {
    const theirs = take("a", { heard: "namo elimelek", transcript: "namo Elimelech" })
    ;(theirs.attachments as unknown as Record<string, Record<string, unknown>>)["a-take1"].transcriptByPerson = true
    const confirm = vi.fn(() => false)
    expect(sectionsToTranscribe([theirs], [rule], confirm)).toEqual([])
    expect(confirm).toHaveBeenCalledExactlyOnceWith(1)
  })
})

// AQU-2733 review (Nov 28): a take corrected by a person but transcribed before
// the app kept what was heard has no "heard" text. It is no cleanup example
// (there is no heard side), and choosing examples must not stop on it.
describe("pickCleanupPairs with a person's row that has nothing heard", () => {
  it("skips it instead of failing", () => {
    const old = { cell: take("a"), audioId: "a-take1", isSourceSegment: false, heard: null, transcript: "Namo Elimelech", aiCleaned: false, validated: false, byPerson: true } as TranscriptRow
    const target = { cell: take("b"), audioId: "b-take1", isSourceSegment: false, heard: "namo", transcript: "namo", aiCleaned: false, validated: false } as TranscriptRow
    expect(pickCleanupPairs([old, target], target, "namo", [])).toEqual([])
  })
})
