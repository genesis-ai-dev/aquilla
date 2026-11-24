import { describe, expect, it } from "vitest"
import { looseWords, selectedTakeCheck, takeApproved, transcriptVerdict, verdictNeedsAttention, wordDifferences } from "./transcript-verdict"

// Word timings as the transcriber stores them: `end` is a char offset into the
// cell text when the heard words line up with it.
function timed(words: string[], text: string) {
  let at = 0
  return words.map((word) => {
    const start = text.indexOf(word, at)
    at = start < 0 ? at : start + word.length
    return { word, start: Math.max(0, start), end: start < 0 ? at : start + word.length, t0: 0, t1: 0 }
  })
}

describe("transcriptVerdict", () => {
  it("says none when the take was never transcribed", () => {
    expect(transcriptVerdict({ timings: undefined, cellText: "Hola" })).toEqual({ kind: "none" })
    expect(transcriptVerdict({ timings: [], cellText: "Hola" })).toEqual({ kind: "none" })
  })

  it("matches regardless of case and punctuation, as the transcript card always has", () => {
    const text = "¿Te vuelve a doler la cabeza?"
    const timings = timed(["te", "vuelve", "a", "doler", "la", "cabeza"], text.toLowerCase())
    expect(transcriptVerdict({ timings, cellText: text })).toEqual({ kind: "match" })
  })

  it("counts the words added, dropped or changed", () => {
    const text = "Te he llamado por tu nombre"
    // one changed ("llamé"), one dropped ("he")
    const timings = [{ word: "Te", end: 2 }, { word: "llamé", end: 8 }, { word: "por", end: 12 }, { word: "tu", end: 15 }, { word: "nombre", end: 22 }]
    expect(transcriptVerdict({ timings, cellText: text, alignedToCellText: false })).toEqual({ kind: "differs", words: 2 })
  })

  it("is stale when the text was shortened after transcribing", () => {
    const timings = [{ word: "uno", end: 3 }, { word: "dos", end: 7 }, { word: "tres", end: 12 }]
    expect(transcriptVerdict({ timings, cellText: "uno dos", alignedToCellText: true })).toEqual({ kind: "stale" })
  })
})

describe("wordDifferences", () => {
  it("is an edit distance over words", () => {
    expect(wordDifferences([], [])).toBe(0)
    expect(wordDifferences(["a", "b"], ["a", "b"])).toBe(0)
    expect(wordDifferences(["a", "b", "c"], ["a", "c"])).toBe(1)
    expect(wordDifferences(["a"], ["b", "c"])).toBe(2)
  })

  it("normalises the way the transcript card does", () => {
    expect(looseWords("  ¡Hola,   Mundo! ")).toEqual(["hola", "mundo"])
    expect(looseWords("…")).toEqual([])
  })
})

// Sam, 2026-09-30: "2 words differ" against a line with no translation said
// the take was wrong when it was the text that was missing; and a part of a
// split line has no text that says what it should say.
describe("transcriptVerdict — nothing to compare with", () => {
  const timings = [{ word: "some", end: 4 }, { word: "test", end: 9 }]
  it("says so when the line has no text yet", () => {
    expect(transcriptVerdict({ timings, cellText: "" })).toEqual({ kind: "noText" })
    expect(transcriptVerdict({ timings, cellText: " … " })).toEqual({ kind: "noText" })
  })
  it("leaves it unchecked when nothing says what the take should say", () => {
    expect(transcriptVerdict({ timings, cellText: null })).toEqual({ kind: "unchecked" })
  })
  it("still says an untranscribed take is not transcribed", () => {
    expect(transcriptVerdict({ timings: [], cellText: null })).toEqual({ kind: "none" })
  })
})

// AQU-2733 (Sam, 2026-11-23): a transcript in another spelling of the same
// words is not a difference, and a person's approval beats the machine's.
describe("transcriptVerdict — people over the machine", () => {
  it("ignores accents and apostrophes", () => {
    expect(looseWords("Kěrana dǐa ka'tu")).toEqual(["kerana", "dia", "katu"])
    expect(looseWords("Ørsted Łódź řeka")).toEqual(["orsted", "lodz", "reka"])
    expect(looseWords("Hawaiʻi kaʼu")).toEqual(["hawaii", "kau"])
    const timings = [{ word: "kerana", end: 6 }, { word: "dia", end: 10 }, { word: "katu", end: 15 }]
    expect(transcriptVerdict({ timings, cellText: "Kěrana dìa ka’tu", alignedToCellText: false })).toEqual({ kind: "match" })
  })

  it("does not flag an approved take whose words differ", () => {
    const timings = [{ word: "one", end: 3 }, { word: "two", end: 7 }]
    const differs = transcriptVerdict({ timings, cellText: "one three", alignedToCellText: false })
    expect(differs).toEqual({ kind: "differs", words: 1 })
    expect(verdictNeedsAttention(differs)).toBe(true)
    const approved = transcriptVerdict({ timings, cellText: "one three", alignedToCellText: false, approved: true })
    expect(approved).toEqual({ kind: "approved", words: 1 })
    expect(verdictNeedsAttention(approved)).toBe(false)
  })

  it("counts a take approved when a person voted for it, and every piece of a split one", () => {
    expect(takeApproved([{ validators: ["ana"] }])).toBe(true)
    expect(takeApproved([{ validatorCount: 1 }])).toBe(true)
    expect(takeApproved([{ validators: [] }])).toBe(false)
    expect(takeApproved([undefined])).toBe(false)
    expect(takeApproved([])).toBe(false)
    expect(takeApproved([{ validators: ["ana"] }, { validators: [] }])).toBe(false)
  })

  // AQU-2733: the vote a fresh recording gets from the app is not a person's.
  it("does not count the recorder's automatic vote, but does count one they give", () => {
    const auto = { validators: ["sam"], validatorCount: 1, autoValidators: ["sam"] }
    expect(takeApproved([auto])).toBe(false)
    // The recorder approving on purpose (the read no longer names it automatic).
    expect(takeApproved([{ validators: ["sam"], validatorCount: 1 }])).toBe(true)
    // Somebody else's vote beside the automatic one.
    expect(takeApproved([{ validators: ["ana", "sam"], validatorCount: 2, autoValidators: ["sam"] }])).toBe(true)
    // A split take: every piece, and an automatic vote is no vote.
    expect(takeApproved([{ validators: ["ana"] }, auto])).toBe(false)
  })
})

// AQU-2733: the row's dot and the panel's first tab read the SELECTED take the
// way its own label does (CellTakeBlock, TakesStrip): a split take is checked
// whole, approved only when every piece is, on whichever piece holds the
// transcript.
describe("selectedTakeCheck — a split take is checked whole", () => {
  const heard = [{ word: "in", start: 0, end: 0.2 }, { word: "the", start: 0.2, end: 0.4 }]
  const split = {
    attachments: {
      a: { slot: "recording", trimStartMs: 0, validators: ["bo"], validatorCount: 1 },
      b: { slot: "recording", pieceOf: "a", trimStartMs: 2_000, validators: [], validatorCount: 0 },
      // Another track's take: not a piece of this one.
      x: { slot: "track-2", pieceOf: "a", trimStartMs: 1_000, validators: [], validatorCount: 0 },
    },
    audioTimings: { a: heard },
  }

  it("is not approved while one piece is not, whichever piece is selected", () => {
    expect(selectedTakeCheck({ ...split, selectedAudioId: "a" }).approved).toBe(false)
    expect(selectedTakeCheck({ ...split, selectedAudioId: "b" }).approved).toBe(false)
  })

  it("is approved once every piece is", () => {
    const both = { ...split, attachments: { ...split.attachments, b: { ...split.attachments.b, validators: ["bo"], validatorCount: 1 } } }
    expect(selectedTakeCheck({ ...both, selectedAudioId: "b" }).approved).toBe(true)
  })

  it("reads the transcript from whichever piece holds it", () => {
    expect(selectedTakeCheck({ ...split, selectedAudioId: "b" }).timings).toBe(heard)
  })

  it("leaves a deleted piece out", () => {
    const gone = { ...split, attachments: { ...split.attachments, b: { ...split.attachments.b, isDeleted: true } } }
    expect(selectedTakeCheck({ ...gone, selectedAudioId: "a" }).approved).toBe(true)
  })

  it("reads an unsplit take on its own, and nothing when none is selected", () => {
    const one = { attachments: { a: { slot: "recording", validators: ["bo"], validatorCount: 1 } }, audioTimings: { a: heard } }
    expect(selectedTakeCheck({ ...one, selectedAudioId: "a" })).toEqual({ approved: true, timings: heard })
    expect(selectedTakeCheck({ ...one, selectedAudioId: null })).toEqual({ approved: false, timings: undefined })
  })

  it("does not count the app's own vote on a piece", () => {
    const auto = { attachments: { a: { slot: "recording", validators: ["ana"], validatorCount: 1, autoValidators: ["ana"] } }, audioTimings: {} }
    expect(selectedTakeCheck({ ...auto, selectedAudioId: "a" }).approved).toBe(false)
  })
})

// AQU-2733: an accent on a Latin, Greek or Cyrillic letter is dropped; a
// vowel sign in an abugida (Devanagari, Thai…) is a different word, so it is
// kept.
describe("looseWords — accents only where they are accents", () => {
  it("drops accents on Latin, Greek and Cyrillic letters", () => {
    expect(looseWords("jawá")).toEqual(looseWords("jawa"))
    expect(looseWords("oře")).toEqual(looseWords("ore"))
    expect(looseWords("λόγος")).toEqual(looseWords("λογος"))
    expect(looseWords("йо́д")).toEqual(looseWords("йод"))
  })

  it("keeps Devanagari vowel signs: कम is not काम", () => {
    expect(looseWords("कम")).not.toEqual(looseWords("काम"))
    expect(wordDifferences(looseWords("कम"), looseWords("काम"))).toBe(1)
  })

  it("keeps Thai vowel and tone marks", () => {
    expect(looseWords("กิน")).toEqual(["กิน"])
    expect(looseWords("ไม่")).toEqual(["ไม่"])
    expect(looseWords("มา")).not.toEqual(looseWords("ม้า"))
  })
})

// AQU-2733 review: every combining mark is dropped (as before AQU-2733)
// except on the letters of scripts whose vowel signs are part of the spelling
// (the Brahmic and Southeast Asian abugidas). Arabic harakat, Hebrew niqqud
// and Syriac vowel points are optional pointing: a pointed verse read back
// unpointed is the same words.
describe("looseWords — pointing is not spelling", () => {
  it("Arabic with harakat equals Arabic without", () => {
    expect(looseWords("فِي البَدْءِ كَانَ الكَلِمَةُ")).toEqual(looseWords("في البدء كان الكلمة"))
    expect(transcriptVerdict({
      timings: "في البدء كان الكلمة".split(" ").map((word, i) => ({ word, end: i })),
      cellText: "فِي البَدْءِ كَانَ الكَلِمَةُ",
      alignedToCellText: false,
    })).toEqual({ kind: "match" })
  })

  it("Hebrew with niqqud equals Hebrew without", () => {
    expect(looseWords("בְּרֵאשִׁית בָּרָא")).toEqual(looseWords("בראשית ברא"))
  })

  it("Syriac with vowel points equals Syriac without", () => {
    expect(looseWords("ܒܪܹܫܝܬ݂ ܐܝܬ݂ܘܗܝ ܗܘܵܐ")).toEqual(looseWords("ܒܪܫܝܬ ܐܝܬܘܗܝ ܗܘܐ"))
  })

  it("still keeps abugida vowel signs (Devanagari, Bengali, Tamil, Myanmar, Khmer)", () => {
    expect(looseWords("कम")).not.toEqual(looseWords("काम"))
    expect(looseWords("কম")).not.toEqual(looseWords("কাম"))
    expect(looseWords("கல")).not.toEqual(looseWords("காலை"))
    expect(looseWords("မ")).not.toEqual(looseWords("မာ"))
    expect(looseWords("ក")).not.toEqual(looseWords("កា"))
  })
})
