import { describe, expect, it } from "vitest"
import { looseWords, takeApproved, transcriptVerdict, verdictNeedsAttention, wordDifferences } from "./transcript-verdict"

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
