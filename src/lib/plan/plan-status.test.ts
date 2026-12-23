import { describe, it, expect } from "vitest"
import {
  planUnitIsNearlyComplete,
  planUnitShowsWayToWork,
  planUnitStatus,
  planUnitLabel,
  planUnitId,
  planUnitHasContent,
  sortUnitsInGroup,
  groupPlanUnits,
  planSummary,
  planHasAudio,
  PLAN_GROUP_ORDER,
  PLAN_STATUS_LABEL_KEY,
  type PlanUnit,
  type PlanUnitStatus,
  planUnitNote,
  filterPlanUnits,
  planNearlyCompleteThreshold,
  planUnitShortfall,
  planShortfallParts,
  sortNearlyComplete,
  audioFileIds,
  planOpenKind,
  planAudioTotal,
  planUnitExpectsAudio,
  planUnitExpectsText,
  planHasText,
  textFileIds,
  AUDIO_JUDGED_ON_RECORDED,
  planPct,
  planDoneCheck,
} from "./plan-status"

function unit(over: Partial<PlanUnit> = {}): PlanUnit {
  return {
    fileId: "f1",
    fileName: "Gospels",
    sectionKey: "",
    totalCount: 100,
    filledCount: 0,
    validatedCount: 0,
    audioCount: 0,
    audioValidatedCount: 0,
    lastEditAt: null,
    targetDate: null,
    doneAt: null,
    doneBy: null,
    ...over,
  }
}

/**
 * A unit stated as the five counts the projection produces, in its own order:
 * cells, filled, validated, audio, audio-validated. Every input the AQU-1278
 * rule reads is one of those five, so a test that states all five has stated
 * its whole input and a reader never has to go looking for the sixth.
 */
function counts(
  cells: number,
  filled: number,
  validated: number,
  audio = 0,
  audioValidated = 0,
  over: Partial<PlanUnit> = {},
): PlanUnit {
  return unit({
    totalCount: cells,
    filledCount: filled,
    validatedCount: validated,
    audioCount: audio,
    audioValidatedCount: audioValidated,
    ...over,
  })
}

/**
 * A fully translated text unit that is exactly `short` cells from finished.
 *
 * The threshold is a claim about HOW MUCH IS LEFT, so these tests say how much
 * is left. Spelling the same unit as a validated count instead — 1,441 of
 * 1,533 — would make every reader checking the 92-versus-93 boundary do the
 * subtraction first, and that arithmetic is exactly what a threshold test must
 * not bury.
 */
function shortBy(cells: number, short: number, over: Partial<PlanUnit> = {}): PlanUnit {
  return counts(cells, cells, cells - short, 0, 0, over)
}

// 2026-09-02T09:00Z. Deadlines are UTC-midnight parses, so the AoE boundary
// for a date D is D + 36h.
const NOW = Date.parse("2026-09-02T09:00:00Z")

describe("planUnitStatus", () => {
  it("marks an untouched unit not started", () => {
    expect(planUnitStatus(unit(), NOW)).toBe("not_started")
  })

  it("counts audio as content, not just text", () => {
    expect(planUnitStatus(unit({ audioCount: 3 }), NOW)).toBe("in_progress")
    expect(planUnitStatus(unit({ filledCount: 3 }), NOW)).toBe("in_progress")
  })

  it("lets the Done mark outrank the numbers", () => {
    // The whole point of an explicit mark: Done at 12% validated is a
    // judgment, not a bug, and the bars stay visible beside it.
    const u = unit({ filledCount: 94, validatedCount: 12, doneAt: NOW, doneBy: "randall" })
    expect(planUnitStatus(u, NOW)).toBe("done")
  })

  it("lets Done outrank an overdue target too", () => {
    const u = unit({ targetDate: "2026-01-01", doneAt: NOW, doneBy: "randall" })
    expect(planUnitStatus(u, NOW)).toBe("done")
  })

  it("is not overdue on the target day anywhere on Earth", () => {
    // Due today: still the 2nd in UTC-12, so not late.
    expect(planUnitStatus(unit({ targetDate: "2026-09-02", filledCount: 1 }), NOW)).toBe("soon")
  })

  it("holds off until the AoE grace has fully elapsed", () => {
    const due = Date.parse("2026-09-02T00:00:00Z")
    const AOE = (24 + 12) * 60 * 60 * 1000
    const u = unit({ targetDate: "2026-09-02", filledCount: 1 })
    expect(planUnitStatus(u, due + AOE - 1)).toBe("soon")
    expect(planUnitStatus(u, due + AOE)).toBe("overdue")
  })

  it("marks a past target overdue even with no content", () => {
    expect(planUnitStatus(unit({ targetDate: "2026-08-01" }), NOW)).toBe("overdue")
  })

  it("calls a target inside the seven-day window due soon", () => {
    expect(planUnitStatus(unit({ targetDate: "2026-09-06", filledCount: 1 }), NOW)).toBe("soon")
  })

  it("leaves a distant target as ordinary progress", () => {
    expect(planUnitStatus(unit({ targetDate: "2026-12-01", filledCount: 1 }), NOW)).toBe("in_progress")
  })

  it("does not promote an untouched unit to in progress just because it has a date", () => {
    expect(planUnitStatus(unit({ targetDate: "2026-12-01" }), NOW)).toBe("not_started")
  })

  it("ignores an unparseable target rather than throwing", () => {
    expect(planUnitStatus(unit({ targetDate: "not-a-date", filledCount: 1 }), NOW)).toBe("in_progress")
  })
})

describe("nearly complete (AQU-1278)", () => {
  it("scales with the book: 1,533 cells qualifies 92 short and is refused at 93", () => {
    // Six percent, rounded up. 1,533 × 0.06 is 91.98, so the boundary sits at
    // 92 and one more cell puts the book back in In progress.
    expect(planNearlyCompleteThreshold(1533)).toBe(92)
    expect(planUnitStatus(shortBy(1533, 92), NOW)).toBe("nearly_complete")
    expect(planUnitStatus(shortBy(1533, 93), NOW)).toBe("in_progress")
  })

  it("falls back to a seven-cell floor, which is the only thing that admits a short book", () => {
    // Six percent of Philemon's twenty-five cells is one and a half. A
    // percentage alone would mean the shortest books in the Bible could never
    // be nearly anything, so the floor — not the percentage — is what decides
    // this one, and eight short is still too many.
    expect(Math.ceil(25 * 0.06)).toBe(2)
    expect(planNearlyCompleteThreshold(25)).toBe(7)
    expect(planUnitStatus(shortBy(25, 7), NOW)).toBe("nearly_complete")
    expect(planUnitStatus(shortBy(25, 8), NOW)).toBe("in_progress")
  })

  it("keeps a unit with no cells out, however complete zero of zero looks", () => {
    // A unit whose cell count is zero has a zero shortfall, and zero clears
    // every threshold there is. Without the `totalCount > 0` guard it would be
    // promoted ABOVE In progress and its row would read "Nothing left" — about
    // a file with nothing in it.
    const empty = counts(0, 1, 1)
    expect(planUnitShortfall(empty, false).worst).toBe(0)
    expect(planUnitStatus(empty, NOW)).toBe("in_progress")
  })

  it("keeps a unit nobody has started out, even when the whole book fits under the floor", () => {
    // Five cells, none of them written. The shortfall is the ENTIRE book, and
    // five is under the seven-cell floor, so without the content guard an
    // untouched short file would be announced as nearly finished.
    const untouched = counts(5, 0, 0)
    expect(planUnitShortfall(untouched, false).worst).toBe(5)
    expect(planUnitStatus(untouched, NOW)).toBe("not_started")
  })

  it("stays Overdue when it is also past its target — a blown date outranks a small shortfall", () => {
    const onTime = shortBy(1000, 0)
    const late = shortBy(1000, 0, { targetDate: "2026-08-01" })
    expect(planUnitStatus(onTime, NOW)).toBe("nearly_complete")
    expect(planUnitStatus(late, NOW)).toBe("overdue")
    // It stays findable: there is nothing to list on the second line, which is
    // what renders as "Nothing left" beside the Overdue pill.
    expect(planShortfallParts(planUnitShortfall(late, false))).toEqual([])
  })

  it("still reports an overdue unit as nearly complete, so its row can say so", () => {
    // The status and the question are deliberately different. A unit filed
    // under Overdue because its date blew is often the ONE a manager could
    // close today, and its row has to say "3 cells to validate" rather than go
    // quiet — "23 days late, nothing left" and "23 days late, 300 cells to go"
    // are the same row today and two very different phone calls.
    //
    // This predicate is the single place that asks it. The row and the
    // inspector both call it; before it existed they each stripped the date and
    // re-asked the vocabulary themselves, which is how two surfaces come to
    // disagree about one unit.
    const late = shortBy(1000, 3, { targetDate: "2026-08-01" })
    expect(planUnitStatus(late, NOW)).toBe("overdue")
    expect(planUnitIsNearlyComplete(late, NOW)).toBe(true)

    // A unit someone has MARKED DONE is finished, not nearly finished: it keeps
    // its "marked on" note and must never grow a shortfall line.
    const done = shortBy(1000, 3, { doneAt: Date.parse("2026-08-20T00:00:00Z") })
    expect(planUnitIsNearlyComplete(done, NOW)).toBe(false)

    // And it carries the same audio grain as the status, so a text-only book in
    // a dubbed file answers the same here as it does in the group.
    const inDubbedFile = counts(100, 100, 100, 0, 0)
    const audioFiles = new Set([inDubbedFile.fileId])
    expect(planUnitIsNearlyComplete(inDubbedFile, NOW, audioFiles)).toBe(false)
    expect(planUnitIsNearlyComplete(inDubbedFile, NOW, new Set<string>())).toBe(true)
  })

  // AQU-490 shipped the client half, so the constant is false and the board
  // measures audio on what has been VALIDATED. The tripwire stays, pointing
  // the other way: flipping BACK would silently make every recorded take
  // count as finished work again.
  it("pins AUDIO_JUDGED_ON_RECORDED false — audio is judged on validation now", () => {
    expect(AUDIO_JUDGED_ON_RECORDED).toBe(false)
  })

  it("judges audio on recorded, so a fully recorded book with no reviewed takes qualifies", () => {
    // No client emits `cell.audio.validate`, so audioValidatedCount is zero on
    // every project alive; measuring it would put every audio book permanently
    // out of reach of this group. Each expectation below carries BOTH arms, so
    // when AQU-490 flips the constant these lines state what the validated
    // reading produces instead — a thousand unreviewed takes, far outside a
    // threshold of sixty — and the tripwire above is what tells you to look.
    const recorded = counts(1000, 1000, 1000, 1000, 0)
    const audioFiles = new Set(["f1"])
    const s = planUnitShortfall(recorded, true)
    expect(planNearlyCompleteThreshold(1000)).toBe(60)
    expect(s.toAudioValidate).toBe(AUDIO_JUDGED_ON_RECORDED ? 0 : 1000)
    expect(s.worst).toBe(AUDIO_JUDGED_ON_RECORDED ? 0 : 1000)
    expect(planUnitStatus(recorded, NOW, audioFiles)).toBe(
      AUDIO_JUDGED_ON_RECORDED ? "nearly_complete" : "in_progress",
    )
  })
})

describe("the audio gate is per FILE, not per project", () => {
  // The regression that would make this whole feature do nothing. A project
  // holding one dubbed episode alongside sixty-five text books answers YES to
  // `planHasAudio`. Judged project-wide, every text book's audio shortfall is
  // its entire cell count, audio is always the worse medium, and not one unit
  // on any mixed project would ever be nearly complete.
  const episode = counts(500, 500, 500, 500, 0, { fileId: "ep1", fileName: "Episode 1" })
  const books = Array.from({ length: 65 }, (_, i) =>
    shortBy(1000, 3, { fileId: "bible", fileName: "Whole Bible.usfm", sectionKey: `B${i}` }),
  )
  const rows = [episode, ...books]

  it("names only the files that carry recordings", () => {
    expect([...audioFileIds(rows)]).toEqual(["ep1"])
    // And the project-wide question answers yes, which is precisely the trap:
    // `planHasAudio` is the right function for "show the audio bars" and the
    // wrong one for "is audio expected of THIS unit".
    expect(planHasAudio(rows)).toBe(true)
  })

  it("judges the text books on text alone, so all sixty-five can be nearly complete", () => {
    const audioFiles = audioFileIds(rows)
    for (const b of books) expect(planUnitStatus(b, NOW, audioFiles)).toBe("nearly_complete")
    // 65, not 66: since AQU-490 the episode is judged on VALIDATED takes, and
    // this fixture's episode has none, so it drops out of the bucket the text
    // books remain in. That is the flip working — the sixty-five text books
    // are still judged on text alone, which is what this test is about.
    expect(planSummary(rows, NOW).nearlyComplete).toBe(65)
  })

  it("would sink every one of them if audio were read project-wide", () => {
    const projectWide = new Set(["ep1", "bible"])
    for (const b of books) expect(planUnitStatus(b, NOW, projectWide)).toBe("in_progress")
  })
})

describe("AQU-1954: a project that says it records audio", () => {
  // Sam's report (2026-10-14): Numbers at 100% text and 0% audio sat under
  // Nearly complete with "Nothing left", because nobody had recorded anything
  // in its file yet, so the file was judged a text file.
  const recorded = counts(220, 220, 220, 196, 196, { fileId: "audio", fileName: "Audio.usfm", sectionKey: "EXO" })
  const numbers = counts(396, 396, 396, 0, 0, { fileId: "text", fileName: "Text.usfm", sectionKey: "NUM" })
  const rows = [recorded, numbers]

  it("off: the unrecorded file is a text file, so the finished text reads Nearly complete", () => {
    expect([...audioFileIds(rows)]).toEqual(["audio"])
    expect(planUnitStatus(numbers, NOW, audioFileIds(rows), textFileIds(rows))).toBe("nearly_complete")
  })

  it("on: every file owes its audio, so the same book is In progress", () => {
    const audioFiles = audioFileIds(rows, true)
    expect([...audioFiles].sort()).toEqual(["audio", "text"])
    expect(planUnitStatus(numbers, NOW, audioFiles, textFileIds(rows))).toBe("in_progress")
    expect(planUnitShortfall(numbers, true, true).toRecord).toBe(396)
  })

  it("on: the summary strip counts the same groups the board draws", () => {
    expect(planSummary(rows, NOW)).toMatchObject({ nearlyComplete: 1, inFlight: 1 })
    expect(planSummary(rows, NOW, true)).toMatchObject({ nearlyComplete: 0, inFlight: 2 })
  })

  it("on: draws the audio bars before the first take exists", () => {
    const untouched = [unit({ fileId: "a" }), unit({ fileId: "b", filledCount: 9 })]
    expect(planHasAudio(untouched)).toBe(false)
    expect(planHasAudio(untouched, true)).toBe(true)
    expect(planHasAudio([], true)).toBe(false)
  })

  it("never makes a file audio-only: text expectation still asks the evidence", () => {
    // A file nobody has written or recorded in yet is still a text file. Were
    // the switch passed into textFileIds, every untouched book of a project
    // that records audio would lose its text bar.
    const untouched = unit({ fileId: "new" })
    expect(textFileIds([recorded, untouched]).has("new")).toBe(true)
  })
})

// Media redesign slice 1: the board reads what the language DELIVERS instead
// of guessing from what a file holds, once the language says. Audio and Text
// and audio write "Records audio" on, so the audio half needs nothing new.
describe("the language says what it delivers", () => {
  const ruth = counts(45, 0, 0, 0, 0, { fileId: "ruth", fileName: "Ruth", sectionKey: "RUT" })

  it("Audio: no text anywhere, an AUD bar only, and \"45 to record\", never \"45 to translate\" (P1.2)", () => {
    const rows = [ruth]
    expect(textFileIds(rows, "audio").size).toBe(0)
    expect(planHasText(rows, "audio")).toBe(false)
    expect(planHasAudio(rows, true)).toBe(true)
    const shortfall = planUnitShortfall(ruth, audioFileIds(rows, true).has("ruth"), textFileIds(rows, "audio").has("ruth"))
    expect(shortfall).toMatchObject({ toTranslate: 0, toValidate: 0, toRecord: 45 })
    expect(planShortfallParts(shortfall)).toEqual([{ kind: "record", count: 45 }])
  })

  it("Audio: an untouched book reads Not started, the first take moves it to In progress (P1.3)", () => {
    const rows = [ruth]
    const audioFiles = audioFileIds(rows, true)
    expect(planUnitStatus(ruth, NOW, audioFiles, textFileIds(rows, "audio"))).toBe("not_started")
    const recordedOne = { ...ruth, audioCount: 1 }
    expect(planUnitStatus(recordedOne, NOW, audioFiles, textFileIds([recordedOne], "audio"))).toBe("in_progress")
  })

  it("Text and audio: text is owed on every file, even one that holds only recordings (P1.6)", () => {
    const recordingsOnly = counts(10, 0, 0, 6, 6, { fileId: "takes" })
    expect(textFileIds([recordingsOnly]).has("takes")).toBe(false)
    expect(textFileIds([recordingsOnly], "text_and_audio").has("takes")).toBe(true)
    const shortfall = planUnitShortfall(recordingsOnly, true, true)
    expect(planShortfallParts(shortfall).map((p) => p.kind)).toEqual(["translate", "record"])
  })

  it("Text, and a language nobody has chosen for, keep the board's evidence exactly as before", () => {
    const recordingsOnly = counts(10, 0, 0, 6, 6, { fileId: "takes" })
    const written = counts(10, 4, 2, 0, 0, { fileId: "text" })
    const rows = [recordingsOnly, written]
    for (const delivers of ["text", null, undefined] as const) {
      expect([...textFileIds(rows, delivers)]).toEqual([...textFileIds(rows)])
      expect(planSummary(rows, NOW, false, delivers)).toEqual(planSummary(rows, NOW))
    }
  })

  it("the summary strip follows the choice like the rows do", () => {
    const rows = [counts(22, 0, 0, 22, 22, { fileId: "a" }), counts(23, 0, 0, 0, 0, { fileId: "b" })]
    expect(planSummary(rows, NOW, true, "audio")).toMatchObject({ total: 2, nearlyComplete: 1 })
  })
})

describe("a dubbing project's audio is counted against its CUE SHEET", () => {
  // The real shape, from The Chosen: 646 subtitle cells, a hidden cue sheet of
  // 548 cues, and every take hanging off a cue. The two counts are not meant
  // to match — a cue is a line of speech and a subtitle is a line of reading —
  // so a take count measured against the subtitles can never reach the end.
  const SUBTITLES = 646
  const CUES = 548
  const episode = (audio: number, over: Partial<PlanUnit> = {}): PlanUnit =>
    counts(SUBTITLES, SUBTITLES, SUBTITLES, audio, 0, { audioTotalCount: CUES, ...over })

  it("measures the takes against the cues, so a finished dub finishes", () => {
    expect(planAudioTotal(episode(CUES))).toBe(CUES)
    expect(planUnitShortfall(episode(CUES), true).toRecord).toBe(0)
  })

  it("would leave that same episode 98 takes short against its subtitles", () => {
    // The bug this fixes, stated as the number a reader would have seen. 98 is
    // well past the 39-cell threshold, so a fully dubbed, fully validated
    // episode sat in In progress with no way to leave it.
    const { audioTotalCount: _drop, ...noSheet } = episode(CUES)
    expect(planUnitShortfall(noSheet, true).toRecord).toBe(SUBTITLES - CUES)
    expect(planUnitStatus(noSheet, NOW, new Set(["f1"]))).toBe("in_progress")
    // AQU-490: the sheet fixes the DENOMINATOR, which is what this test is
    // about, but the episode's takes are unvalidated — so it is in progress on
    // that count rather than nearly complete. The bug being guarded here is
    // still guarded: toRecord above is the number that used to be wrong.
    expect(planUnitStatus(episode(CUES), NOW, new Set(["f1"]))).toBe("in_progress")
  })

  it("treats an empty cue sheet as audio EXPECTED, not as a text-only file", () => {
    // The sheet is the declaration: somebody imported cues for this episode, so
    // the dubbing is planned before a single take exists. Without this the
    // board calls the episode finished right up until recording starts, then
    // moves it backwards on the first take.
    const untouched = episode(0)
    expect(planUnitExpectsAudio(untouched)).toBe(true)
    expect([...audioFileIds([untouched])]).toEqual(["f1"])
    expect(planUnitShortfall(untouched, true).toRecord).toBe(CUES)
    expect(planUnitStatus(untouched, NOW, audioFileIds([untouched]))).toBe("in_progress")
  })

  it("draws the audio bars for a project that is planning to dub but has not started", () => {
    // `planHasAudio` decides whether a bar is drawn and `audioFileIds` whether
    // a unit is judged on takes. They ask the same question on purpose: split
    // them and a project whose sheets arrived before its recordings would have
    // every row short by its whole cue count with no bar anywhere to say why.
    const untouched = [episode(0, { fileId: "ep1" })]
    expect(planHasAudio(untouched)).toBe(true)
    expect(audioFileIds(untouched).has("ep1")).toBe(true)
  })

  it("leaves every unit without a sheet exactly as it was", () => {
    // Null from this worker, absent from one that predates AQU-1278. Both mean
    // "audio shares the text denominator", which is what the board always did.
    const textOnly = counts(100, 100, 100, 0, 0)
    expect(planAudioTotal(textOnly)).toBe(100)
    expect(planAudioTotal({ ...textOnly, audioTotalCount: null })).toBe(100)
    expect(planUnitExpectsAudio(textOnly)).toBe(false)
    expect(audioFileIds([textOnly]).size).toBe(0)
    // And a book recorded in its own file still announces itself by its takes.
    expect(planUnitExpectsAudio(counts(100, 100, 100, 3, 0))).toBe(true)
  })
})

describe("planUnitShortfall", () => {
  it("counts text's outstanding set once — untranslated cells are a subset of unvalidated ones", () => {
    // Six to translate and thirty-four to validate is not forty cells of work
    // plus another six. It is forty cells that are not yet validated, six of
    // which are not yet written, so `worst` says 40 and never 46.
    expect(planUnitShortfall(counts(100, 94, 60), false)).toEqual({
      toTranslate: 6,
      toValidate: 34,
      toRecord: 0,
      toAudioValidate: 0,
      worst: 40,
    })
  })

  it("clamps every term, so takes that outrun the denominator never go negative", () => {
    // Real data, not a hypothetical: the projection counts takes on structural
    // cells, and the AQU-1083 policy subtracts those cells from totalCount with
    // no structural_audio_count to subtract from audioCount. A book whose
    // headings were voiced comes back with MORE audio than cells. Unclamped,
    // total − audio is negative, the row reads "-12 takes to record", and the
    // unit sails under any threshold because someone recorded its headings.
    const overRecorded = counts(100, 100, 10, 112, 0)
    const s = planUnitShortfall(overRecorded, true)
    expect(s.toRecord).toBe(0)
    for (const term of [s.toTranslate, s.toValidate, s.toRecord, s.toAudioValidate, s.worst]) {
      expect(term).toBeGreaterThanOrEqual(0)
    }
    // And it is still judged on what it really has outstanding. Since AQU-490
    // that is the hundred unvalidated TAKES rather than the ninety unvalidated
    // cells — the worse of the two mediums, which is the whole point of
    // `worst`.
    expect(s.worst).toBe(100)
    expect(planUnitStatus(overRecorded, NOW, new Set(["f1"]))).toBe("in_progress")
  })
})

describe("planPct — rounding never hides work (AQU-1493)", () => {
  it("never reads 100% while a cell is outstanding", () => {
    // Genesis-sized: six cells short is 99.5%, which rounds to 100 — beside a
    // row that says "6 cells to translate".
    expect(planPct(1194, 1200)).toBe(99)
    expect(planPct(1199, 1200)).toBe(99)
    expect(planPct(199, 200)).toBe(99)
  })

  it("reads 100% only when the part is the whole", () => {
    expect(planPct(1200, 1200)).toBe(100)
    // Takes can outrun a denominator (see the clamp test above); that is
    // still complete, not "101%".
    expect(planPct(112, 100)).toBe(100)
  })

  it("rounds everywhere else as before", () => {
    expect(planPct(72, 100)).toBe(72)
    expect(planPct(2, 3)).toBe(67)
    expect(planPct(0, 40)).toBe(0)
    expect(planPct(0, 0)).toBe(0)
  })
})

describe("planShortfallParts", () => {
  it("leads with translation, because the validation queue is blocked on it", () => {
    expect(planShortfallParts(planUnitShortfall(counts(100, 94, 60), false))).toEqual([
      { kind: "translate", count: 6 },
      { kind: "validate", count: 34 },
    ])
  })

  it("drops a zero term rather than saying '0 cells to translate'", () => {
    expect(planShortfallParts(planUnitShortfall(counts(100, 100, 66), false))).toEqual([
      { kind: "validate", count: 34 },
    ])
  })

  it("stops at two parts, so a row can never grow a third clause", () => {
    // Text and audio debt at once: the recording term is real and is still cut,
    // because the row has room for "6 to translate · 34 to validate" and no more.
    const s = planUnitShortfall(counts(100, 94, 60, 88, 0), true)
    expect(s.toRecord).toBe(12)
    expect(planShortfallParts(s).map((p) => p.kind)).toEqual(["translate", "validate"])
  })

  it("never drops the worse medium, even when two text terms would fill the line", () => {
    // Six cells to translate, four to validate, and two hundred takes to
    // record. Medium order alone would name the two small text numbers and say
    // nothing about the two hundred — the largest number on the row, and the
    // one that decided which group the row is in.
    const s = planUnitShortfall(counts(300, 294, 290, 100, 0), true)
    expect(s.toTranslate).toBe(6)
    expect(s.toValidate).toBe(4)
    expect(s.toRecord).toBe(200)
    // AQU-490: "validate" here is the AUDIO term — 100 takes recorded, none
    // signed off — which outranks the 200 still to record only because the
    // parts list names the worse medium's blocking step first.
    expect(planShortfallParts(s).map((p) => p.kind)).toEqual(["translate", "validate"])
  })

  it("names recording on its own when the text is finished and the takes are not", () => {
    // AQU-490 adds the second audio term: 40 takes exist and none are signed
    // off, so the row names both the 60 still to record and the 40 waiting on
    // a listener. Before the flip the second was unreachable.
    expect(planShortfallParts(planUnitShortfall(counts(100, 100, 100, 40, 0), true))).toEqual([
      { kind: "record", count: 60 },
      { kind: "audio_validate", count: 40 },
    ])
  })

  it("is empty when there is nothing left — this is what renders as 'Nothing left'", () => {
    expect(planShortfallParts(planUnitShortfall(shortBy(100, 0), false))).toEqual([])
  })
})

describe("sortNearlyComplete", () => {
  // Least left first. The ordinary comparator cannot produce this order: it
  // sorts by target date, so the book with nothing left but a date in December
  // would sit BELOW one still ninety cells short but due next week. The dates
  // here are deliberately in the opposite order to the shortfalls.
  const none = shortBy(1500, 0, { fileId: "none", fileName: "None left", targetDate: "2026-12-01" })
  const three = shortBy(1500, 3, { fileId: "three", fileName: "Three left", targetDate: "2026-11-01" })
  const ninety = shortBy(1500, 90, { fileId: "ninety", fileName: "Ninety left", targetDate: "2026-09-10" })

  it("has all three in the group at all — ninety is exactly six percent of 1,500", () => {
    expect(planNearlyCompleteThreshold(1500)).toBe(90)
    for (const u of [none, three, ninety]) expect(planUnitStatus(u, NOW)).toBe("nearly_complete")
  })

  it("puts the least-left first regardless of target date", () => {
    expect(sortNearlyComplete([ninety, none, three], new Set<string>()).map((u) => u.fileId))
      .toEqual(["none", "three", "ninety"])
  })

  it("is the comparator groupPlanUnits actually reaches for on this group", () => {
    const groups = groupPlanUnits([ninety, none, three], NOW)
    expect(groups.map((g) => g.status)).toEqual(["nearly_complete"])
    expect(groups[0].units.map((u) => u.fileId)).toEqual(["none", "three", "ninety"])
  })
})

describe("the status vocabulary", () => {
  /**
   * The one place the union can be enumerated at runtime, and tsc DOES check
   * this literal: a status added to PlanUnitStatus and forgotten here fails to
   * compile. That is what lets the assertions below speak for the whole union.
   * PLAN_GROUP_ORDER is a plain array and gets no such check.
   */
  const EVERY_STATUS: Record<PlanUnitStatus, true> = {
    done: true,
    overdue: true,
    soon: true,
    nearly_complete: true,
    in_progress: true,
    not_started: true,
  }

  it("lists every status in PLAN_GROUP_ORDER exactly once", () => {
    // A status missing from the array never renders at all, and plan-view's
    // isPlanUnitStatus derives fold persistence from the same array, so the
    // folds silently stop restoring too. Listed twice, its units render twice.
    expect([...PLAN_GROUP_ORDER].sort()).toEqual(Object.keys(EVERY_STATUS).sort())
    expect(new Set(PLAN_GROUP_ORDER).size).toBe(PLAN_GROUP_ORDER.length)
  })

  it("puts Nearly complete under the two date-driven groups and above the rest", () => {
    expect([...PLAN_GROUP_ORDER]).toEqual([
      "overdue",
      "soon",
      "nearly_complete",
      "in_progress",
      "not_started",
      "done",
    ])
  })

  it("gives every status a label key, under the namespace every plan surface reads", () => {
    for (const s of PLAN_GROUP_ORDER) {
      expect(PLAN_STATUS_LABEL_KEY[s]).toMatch(/^org\.projectOverview\.plan\./)
    }
    // Named exactly, because the row, the inspector and the summary pills all
    // reach for this one key and a rename here silently blanks three surfaces.
    expect(PLAN_STATUS_LABEL_KEY.nearly_complete).toBe("org.projectOverview.plan.statusNearlyComplete")
  })
})

describe("labels and identity", () => {
  it("names a book unit by its book name, not its code", () => {
    expect(planUnitLabel({ fileName: "Whole Bible", sectionKey: "GEN" })).toBe("Genesis")
  })

  it("falls back to the file name for a file-grain unit", () => {
    expect(planUnitLabel({ fileName: "Episode 1", sectionKey: "" })).toBe("Episode 1")
  })

  it("shows an unrecognised key verbatim rather than pretending", () => {
    expect(planUnitLabel({ fileName: "Stories", sectionKey: "OBS" })).toBe("OBS")
  })

  it("keys a unit by file and section together", () => {
    expect(planUnitId({ fileId: "f1", sectionKey: "GEN" })).toBe("f1:GEN")
    expect(planUnitId({ fileId: "f1", sectionKey: "" })).toBe("f1:")
  })

  it("treats any content as started", () => {
    expect(planUnitHasContent({ filledCount: 0, audioCount: 0 })).toBe(false)
    expect(planUnitHasContent({ filledCount: 0, audioCount: 1 })).toBe(true)
  })
})

describe("sortUnitsInGroup", () => {
  it("puts the soonest target first and undated units last", () => {
    const rows = [
      unit({ fileId: "c", fileName: "C", targetDate: null }),
      unit({ fileId: "a", fileName: "A", targetDate: "2026-12-01" }),
      unit({ fileId: "b", fileName: "B", targetDate: "2026-09-10" }),
    ]
    expect(sortUnitsInGroup(rows).map((u) => u.fileName)).toEqual(["B", "A", "C"])
  })

  it("breaks a tie between books by canonical order, not alphabet", () => {
    const rows = [
      unit({ fileId: "f", sectionKey: "EXO", targetDate: "2026-09-10" }),
      unit({ fileId: "f", sectionKey: "GEN", targetDate: "2026-09-10" }),
    ]
    // Alphabetically Exodus precedes Genesis; canonically it does not.
    expect(sortUnitsInGroup(rows).map((u) => u.sectionKey)).toEqual(["GEN", "EXO"])
  })

  it("orders undated units by label", () => {
    const rows = [
      unit({ fileId: "b", fileName: "Beta" }),
      unit({ fileId: "a", fileName: "Alpha" }),
    ]
    expect(sortUnitsInGroup(rows).map((u) => u.fileName)).toEqual(["Alpha", "Beta"])
  })

  it("does not mutate its input", () => {
    const rows = [unit({ fileName: "B", targetDate: "2026-12-01" }), unit({ fileName: "A", targetDate: "2026-09-10" })]
    const before = rows.map((u) => u.fileName)
    sortUnitsInGroup(rows)
    expect(rows.map((u) => u.fileName)).toEqual(before)
  })
})

describe("groupPlanUnits", () => {
  it("orders groups by urgency and drops empty ones", () => {
    const rows = [
      unit({ fileId: "1", fileName: "Done", doneAt: NOW, doneBy: "r" }),
      unit({ fileId: "2", fileName: "Late", targetDate: "2026-08-01" }),
      unit({ fileId: "3", fileName: "Fresh" }),
    ]
    const groups = groupPlanUnits(rows, NOW)
    expect(groups.map((g) => g.status)).toEqual(["overdue", "not_started", "done"])
    expect(groups.map((g) => g.units.length)).toEqual([1, 1, 1])
  })

  it("never emits a group outside the declared order", () => {
    const rows = [unit({ filledCount: 1 }), unit({ fileId: "2", targetDate: "2026-08-01" })]
    for (const g of groupPlanUnits(rows, NOW)) {
      expect(PLAN_GROUP_ORDER).toContain(g.status)
    }
  })

  it("returns nothing for an empty plan", () => {
    expect(groupPlanUnits([], NOW)).toEqual([])
  })

  it("emits all six groups in the declared order when a project has one of each", () => {
    // Deliberately handed to it in the reverse of the answer, so the order
    // comes from PLAN_GROUP_ORDER and not from the caller's array.
    const rows = [
      unit({ fileId: "1", doneAt: NOW, doneBy: "r" }),
      unit({ fileId: "2" }),
      unit({ fileId: "3", filledCount: 5 }),
      shortBy(100, 2, { fileId: "4" }),
      unit({ fileId: "5", targetDate: "2026-09-06", filledCount: 1 }),
      unit({ fileId: "6", targetDate: "2026-08-01" }),
    ]
    expect(groupPlanUnits(rows, NOW).map((g) => g.status)).toEqual([...PLAN_GROUP_ORDER])
  })
})

describe("planSummary", () => {
  it("counts done, overdue and in-flight without naming the unit", () => {
    const rows = [
      unit({ fileId: "1", doneAt: NOW, doneBy: "r" }),
      unit({ fileId: "2", doneAt: NOW, doneBy: "r" }),
      unit({ fileId: "3", targetDate: "2026-08-01" }),
      unit({ fileId: "4", filledCount: 5 }),
      unit({ fileId: "5", targetDate: "2026-09-06", filledCount: 2 }),
      unit({ fileId: "6" }),
    ]
    expect(planSummary(rows, NOW)).toEqual({
      total: 6, done: 2, overdue: 1, inFlight: 2, nearlyComplete: 0,
    })
  })

  it("is all zeroes for an empty plan", () => {
    expect(planSummary([], NOW)).toEqual({
      total: 0, done: 0, overdue: 0, inFlight: 0, nearlyComplete: 0,
    })
  })

  it("counts nearly complete apart from in flight, so the two pills never double up", () => {
    const rows = [
      unit({ fileId: "1", filledCount: 5 }),
      shortBy(100, 2, { fileId: "2" }),
    ]
    expect(planSummary(rows, NOW)).toEqual({
      total: 2, done: 0, overdue: 0, inFlight: 1, nearlyComplete: 1,
    })
  })

  it("buckets sum to the unit count — it is an if/else chain, not an exhaustive map", () => {
    // A status added to the union and forgotten in planSummary falls out of
    // every bucket, and the numbers above the board quietly shrink with nothing
    // to say so. Every unit here is STARTED, because not_started is deliberately
    // in no bucket at all — the next test pins that, and it is the reason this
    // sum is a claim about started units rather than about every row.
    const rows = [
      unit({ fileId: "1", doneAt: NOW, doneBy: "r" }),
      unit({ fileId: "2", targetDate: "2026-08-01", filledCount: 1 }),
      unit({ fileId: "3", targetDate: "2026-09-06", filledCount: 1 }),
      unit({ fileId: "4", filledCount: 5 }),
      shortBy(100, 2, { fileId: "5" }),
      counts(1000, 1000, 1000, 1000, 0, { fileId: "6" }),
    ]
    const s = planSummary(rows, NOW)
    // AQU-490: the fully-recorded-but-unvalidated unit moved from
    // nearlyComplete to inFlight, which is the flip doing its job.
    expect(s).toEqual({ total: 6, done: 1, overdue: 1, inFlight: 3, nearlyComplete: 1 })
    expect(s.done + s.overdue + s.inFlight + s.nearlyComplete).toBe(s.total)
  })

  it("counts an untouched unit in the total and in no bucket at all", () => {
    // Not started has no pill by design — "2 of 6 done" already implies it —
    // so the sum above holds for started units and not for the whole board.
    expect(planSummary([unit()], NOW)).toEqual({
      total: 1, done: 0, overdue: 0, inFlight: 0, nearlyComplete: 0,
    })
  })
})

describe("planHasAudio", () => {
  it("is false for a text-only project so audio bars can hide entirely", () => {
    expect(planHasAudio([unit(), unit({ fileId: "2", filledCount: 9 })])).toBe(false)
  })

  it("is true as soon as one unit has a recording", () => {
    expect(planHasAudio([unit(), unit({ fileId: "2", audioCount: 1 })])).toBe(true)
  })
})

describe("planUnitNote", () => {
  const base = {
    fileId: "f", fileName: "Mark", sectionKey: "",
    totalCount: 10, filledCount: 0, validatedCount: 0,
    audioCount: 0, audioValidatedCount: 0, lastEditAt: null,
    targetDate: null, doneAt: null, doneBy: null,
  }
  // 2026-09-02T09:00Z. A target of 2026-08-10 expired at 2026-08-11T12:00Z.
  const NOW = Date.parse("2026-09-02T09:00:00Z")

  it("says when a finished unit was marked", () => {
    const at = Date.parse("2026-07-28T00:00:00Z")
    expect(planUnitNote({ ...base, doneAt: at, doneBy: "randall" }, NOW))
      .toEqual({ kind: "marked", at })
  })

  it("counts whole days late from the Anywhere-on-Earth expiry", () => {
    expect(planUnitNote({ ...base, targetDate: "2026-08-10" }, NOW))
      .toEqual({ kind: "days_late", days: 23 })
  })

  it("never reads zero days late — the grace period already carries it past a day", () => {
    // One hour after the Anywhere-on-Earth grace ended, which is 37h past the
    // date itself, so the plain calendar count is already 1.
    const justExpired = Date.parse("2026-08-10T00:00:00Z") + 37 * 3_600_000
    expect(planUnitNote({ ...base, targetDate: "2026-08-10" }, justExpired))
      .toEqual({ kind: "days_late", days: 1 })
  })

  it("counts down for a unit that is due soon", () => {
    expect(planUnitNote({ ...base, targetDate: "2026-09-05", filledCount: 4 }, NOW))
      .toEqual({ kind: "days_until", days: 3 })
  })

  it("flags a started unit that nobody has given a date", () => {
    expect(planUnitNote({ ...base, filledCount: 4 }, NOW)).toEqual({ kind: "no_target" })
  })

  it("has nothing to add about an untouched, undated unit", () => {
    expect(planUnitNote(base, NOW)).toBeNull()
  })

  it("still asks for a date on a nearly-complete unit", () => {
    // AQU-1278. The note previously answered no_target for in_progress only,
    // which blanked the line beside the inspector's pill for exactly the units
    // this feature is about — and a nearly-finished unit with no date is the
    // one a planner most wants to put a date on.
    const almost = { ...base, filledCount: 10, validatedCount: 8 }
    expect(planUnitStatus(almost, NOW)).toBe("nearly_complete")
    expect(planUnitNote(almost, NOW)).toEqual({ kind: "no_target" })
  })

  it("has nothing to add about a nearly-complete unit that already has a date", () => {
    const planned = { ...base, filledCount: 10, validatedCount: 8, targetDate: "2026-12-01" }
    expect(planUnitStatus(planned, NOW)).toBe("nearly_complete")
    expect(planUnitNote(planned, NOW)).toBeNull()
  })
})

describe("filterPlanUnits", () => {
  const u = (over: Partial<PlanUnit>): PlanUnit => ({
    fileId: "f", fileName: "Whole Bible.usfm", sectionKey: "",
    totalCount: 10, filledCount: 0, validatedCount: 0,
    audioCount: 0, audioValidatedCount: 0, lastEditAt: null,
    targetDate: null, doneAt: null, doneBy: null, ...over,
  })
  const GEN = u({ sectionKey: "GEN" })
  const EXO = u({ sectionKey: "EXO", targetDate: "2026-08-10" })
  const EP1 = u({ fileId: "e1", fileName: "Episode 1 — The Wedding" })

  it("passes everything through for an empty or whitespace query", () => {
    expect(filterPlanUnits([GEN, EXO], {})).toHaveLength(2)
    expect(filterPlanUnits([GEN, EXO], { query: "   " })).toHaveLength(2)
  })

  it("matches the display label, not the raw section key alone", () => {
    expect(filterPlanUnits([GEN, EXO], { query: "genes" })).toEqual([GEN])
  })

  it("also matches the book code, so a PM need not spell the name out", () => {
    expect(filterPlanUnits([GEN, EXO], { query: "exo" })).toEqual([EXO])
  })

  it("is case-insensitive in both directions", () => {
    expect(filterPlanUnits([GEN], { query: "GENESIS" })).toEqual([GEN])
    expect(filterPlanUnits([EP1], { query: "wedding" })).toEqual([EP1])
  })

  it("never matches on the file name of a book unit", () => {
    // Every one of a whole-Bible import's 66 units shares one file name, so
    // matching it would select all of them and look like the filter broke.
    expect(filterPlanUnits([GEN, EXO], { query: "Whole Bible" })).toEqual([])
  })

  it("still finds a file-grain unit, whose label IS its file name", () => {
    expect(filterPlanUnits([EP1], { query: "episode" })).toEqual([EP1])
  })

  it("narrows to units nobody has given a date", () => {
    expect(filterPlanUnits([GEN, EXO], { needsDateOnly: true })).toEqual([GEN])
  })

  it("treats a finished unit as needing no date, even with none set", () => {
    const done = u({ sectionKey: "LEV", doneAt: 1 })
    expect(filterPlanUnits([GEN, done], { needsDateOnly: true })).toEqual([GEN])
  })

  it("applies both narrowings together", () => {
    // Each narrowing must exclude something the OTHER would have kept, or the
    // result is decided by one of them alone and the combination is untested.
    // "i" matches Genesis and Leviticus but NOT Exodus; needsDate excludes
    // Leviticus (done) and Exodus (dated). Only Genesis survives both, and
    // each narrowing alone lets something through that the other rejects.
    const done = u({ sectionKey: "LEV", doneAt: 1 })
    expect(filterPlanUnits([GEN, EXO, done], { query: "i" })).toEqual([GEN, done])
    expect(filterPlanUnits([GEN, EXO, done], { needsDateOnly: true })).toEqual([GEN])
    expect(filterPlanUnits([GEN, EXO, done], { query: "i", needsDateOnly: true })).toEqual([GEN])
  })

  it("returns a copy, never the caller's array", () => {
    const input = [GEN]
    expect(filterPlanUnits(input, {})).not.toBe(input)
  })
})

describe("sortUnitsInGroup is a total order", () => {
  const mk = (sectionKey: string, fileName: string): PlanUnit => ({
    fileId: fileName, fileName, sectionKey,
    totalCount: 1, filledCount: 0, validatedCount: 0,
    audioCount: 0, audioValidatedCount: 0, lastEditAt: null,
    targetDate: null, doneAt: null, doneBy: null,
  })

  it("puts books before files rather than cycling between them", () => {
    // The cycle this pins: Genesis < Exodus by canonical ordinal,
    // Exodus < "Fdoc" by label, "Fdoc" < Genesis by label. With that
    // comparator the answer depended on the input order.
    const gen = mk("GEN", "Bible")
    const exo = mk("EXO", "Bible")
    const doc = mk("", "Fdoc")
    const a = sortUnitsInGroup([gen, exo, doc]).map((u) => u.sectionKey || u.fileName)
    const b = sortUnitsInGroup([doc, exo, gen]).map((u) => u.sectionKey || u.fileName)
    const c = sortUnitsInGroup([exo, doc, gen]).map((u) => u.sectionKey || u.fileName)
    expect(a).toEqual(["GEN", "EXO", "Fdoc"])
    expect(b).toEqual(a)
    expect(c).toEqual(a)
  })

  it("still orders books canonically and files by name", () => {
    const out = sortUnitsInGroup([
      mk("", "Zeta"), mk("EXO", "Bible"), mk("", "Alpha"), mk("GEN", "Bible"),
    ]).map((u) => u.sectionKey || u.fileName)
    expect(out).toEqual(["GEN", "EXO", "Alpha", "Zeta"])
  })
})

describe("planOpenKind — where the link lands", () => {
  // Round 5: one rule for the words and the link. The link goes to the queue
  // the row names FIRST, so the two can never point at different places.
  it("follows the text while any of it is outstanding, translation first", () => {
    expect(planOpenKind(planUnitShortfall(counts(100, 94, 60, 0), false))).toBe("untranslated")
    expect(planOpenKind(planUnitShortfall(counts(100, 100, 60, 0), false))).toBe("unvalidated")
    // Even when audio is the worse medium by far: "6 to translate · 90 to
    // record" still links to the text, because a cell nobody has written is
    // the one that blocks everything else.
    expect(planOpenKind(planUnitShortfall(counts(100, 94, 94, 10), true))).toBe("untranslated")
  })

  it("goes to the takes once the text is finished — Sam's ask", () => {
    expect(planOpenKind(planUnitShortfall(counts(100, 100, 100, 90), true))).toBe("unrecorded")
  })

  it("has nothing to point at when nothing is left", () => {
    // AQU-490: "nothing left" now includes the takes being signed off, so the
    // fixture has to validate them too. Without the last argument this unit
    // has a hundred recorded takes nobody has listened to, and the link
    // correctly points at them.
    expect(planOpenKind(planUnitShortfall(counts(100, 100, 100, 100, 100), true))).toBeNull()
    // …and ignores audio entirely on a file that has none.
    expect(planOpenKind(planUnitShortfall(counts(100, 100, 100, 0), false))).toBeNull()
  })

  it("asks for sign-off once the takes are recorded — the fourth queue, AQU-490", () => {
    // This was the dormant one. Until the client could emit a vote, pointing a
    // reader at "takes to validate" sent them somewhere with no button.
    expect(AUDIO_JUDGED_ON_RECORDED).toBe(false)
    expect(planOpenKind(planUnitShortfall(counts(100, 100, 100, 100, 40), true))).toBe("unsigned")
  })
})


// ── AQU-955: audio-only projects get a real book/chapter rollup ──────────────
//
// An ETEN audio-only project has recordings and no target text at all. Before
// this, every book was charged its whole cell count in text nobody would ever
// write: `worst` never fell, no book ever reached Nearly complete, and the
// row's words led with "N to translate" and never mentioned the takes. A PM
// asking "which books have finished audio" got a board of 0%.
describe("text expectation (AQU-955)", () => {
  /** One book of an audio-only file: takes, no target text. */
  const audioOnly = (over: Partial<PlanUnit> = {}) =>
    counts(100, 0, 0, 100, 100, { fileId: "audio", ...over })

  describe("planUnitExpectsText", () => {
    it("expects text on a project that has no audio at all — including day one", () => {
      // The trap this rule exists to avoid: an untouched TEXT project also has
      // no filled cells, and reading that as "no text expected" would call it
      // finished before anyone opened it.
      expect(planUnitExpectsText(counts(100, 0, 0))).toBe(true)
      expect(planUnitStatus(counts(100, 0, 0), NOW)).toBe("not_started")
    })

    it("stops expecting text once a unit is being recorded and has none", () => {
      expect(planUnitExpectsText(audioOnly())).toBe(false)
    })

    it("expects text again the moment one target cell is written", () => {
      expect(planUnitExpectsText(counts(100, 1, 0, 100, 100))).toBe(true)
    })

    it("treats a cue sheet as an audio expectation, like planUnitExpectsAudio does", () => {
      expect(planUnitExpectsText(counts(100, 0, 0, 0, 0, { audioTotalCount: 90 }))).toBe(false)
    })
  })

  describe("textFileIds", () => {
    it("judges per FILE, so an unrecorded book of an audio-only file is audio-only too", () => {
      // Per unit, MRK answers "expects text" — it has neither text nor takes —
      // and would go on reading 0% beside its finished siblings.
      const mat = audioOnly({ sectionKey: "MAT" })
      const mrk = counts(100, 0, 0, 0, 0, { fileId: "audio", sectionKey: "MRK" })
      expect(planUnitExpectsText(mrk)).toBe(true)
      expect(textFileIds([mat, mrk]).has("audio")).toBe(false)
    })

    it("keeps a file in the set as soon as any of its units carries text", () => {
      const mat = audioOnly({ sectionKey: "MAT" })
      const mrk = counts(100, 40, 0, 100, 100, { fileId: "audio", sectionKey: "MRK" })
      expect(textFileIds([mat, mrk]).has("audio")).toBe(true)
    })

    it("keeps every file of a text-only project, recorded or not", () => {
      const text = counts(100, 0, 0, 0, 0, { fileId: "text" })
      expect(textFileIds([text]).has("text")).toBe(true)
    })

    it("holds a mixed project apart: the dubbed file is audio-only, the text one is not", () => {
      const dubbed = audioOnly({ fileId: "dub" })
      const book = counts(100, 50, 20, 0, 0, { fileId: "text" })
      const ids = textFileIds([dubbed, book])
      expect(ids.has("dub")).toBe(false)
      expect(ids.has("text")).toBe(true)
    })
  })

  describe("planUnitShortfall", () => {
    it("charges no text shortfall to an audio-only unit", () => {
      const s = planUnitShortfall(audioOnly(), true, false)
      expect(s.toTranslate).toBe(0)
      expect(s.toValidate).toBe(0)
      expect(s.worst).toBe(0)
    })

    it("still measures the takes, so a half-recorded book is half short", () => {
      const s = planUnitShortfall(counts(100, 0, 0, 40, 40, { fileId: "audio" }), true, false)
      expect(s.toRecord).toBe(60)
      expect(s.worst).toBe(60)
    })

    it("leads the words with the takes instead of a translation queue that does not exist", () => {
      const s = planUnitShortfall(counts(100, 0, 0, 40, 40, { fileId: "audio" }), true, false)
      expect(planShortfallParts(s).map((p) => p.kind)).toEqual(["record"])
      expect(planOpenKind(s)).toBe("unrecorded")
    })

    it("defaults to measuring text, so every pre-AQU-955 caller is unchanged", () => {
      expect(planUnitShortfall(counts(100, 0, 0), false))
        .toEqual(planUnitShortfall(counts(100, 0, 0), false, true))
      expect(planUnitShortfall(counts(100, 0, 0), false).worst).toBe(100)
    })
  })

  describe("planUnitStatus", () => {
    it("calls a fully recorded, fully signed-off audio-only book nearly complete", () => {
      const units = [audioOnly({ sectionKey: "MAT" })]
      const status = planUnitStatus(units[0], NOW, audioFileIds(units), textFileIds(units))
      expect(status).toBe("nearly_complete")
    })

    it("left to the old rule the same book reads as barely started", () => {
      // The regression this guards. Same unit, text still measured.
      expect(planUnitStatus(audioOnly(), NOW, audioFileIds([audioOnly()]), new Set(["audio"])))
        .toBe("in_progress")
    })

    it("keeps a half-recorded book in progress rather than flattering it", () => {
      const units = [counts(100, 0, 0, 40, 40, { fileId: "audio" })]
      expect(planUnitStatus(units[0], NOW, audioFileIds(units), textFileIds(units)))
        .toBe("in_progress")
    })

    it("does not touch a text project's rows", () => {
      const units = [shortBy(100, 3), shortBy(100, 60)]
      expect(planUnitStatus(units[0], NOW, audioFileIds(units), textFileIds(units)))
        .toBe("nearly_complete")
      expect(planUnitStatus(units[1], NOW, audioFileIds(units), textFileIds(units)))
        .toBe("in_progress")
    })
  })

  describe("groupPlanUnits and planSummary", () => {
    it("answers 'which books have finished audio' on an audio-only project", () => {
      const done = audioOnly({ sectionKey: "MAT" })
      const half = counts(100, 0, 0, 40, 40, { fileId: "audio", sectionKey: "MRK" })
      const groups = groupPlanUnits([done, half], NOW)
      const byStatus = new Map(groups.map((g) => [g.status, g.units.map((u) => u.sectionKey)]))
      expect(byStatus.get("nearly_complete")).toEqual(["MAT"])
      expect(byStatus.get("in_progress")).toEqual(["MRK"])
    })

    it("counts the finished book in the strip above the board", () => {
      const done = audioOnly({ sectionKey: "MAT" })
      const half = counts(100, 0, 0, 40, 40, { fileId: "audio", sectionKey: "MRK" })
      expect(planSummary([done, half], NOW).nearlyComplete).toBe(1)
    })
  })

  describe("planHasText", () => {
    it("is false only when every file is audio-only", () => {
      expect(planHasText([audioOnly()])).toBe(false)
      expect(planHasText([audioOnly(), counts(100, 1, 0, 0, 0, { fileId: "text" })])).toBe(true)
      expect(planHasText([counts(100, 0, 0)])).toBe(true)
    })

    it("stays true on a project that merely has no audio — the common case", () => {
      expect(planHasText([shortBy(100, 3)])).toBe(true)
      expect(planHasAudio([shortBy(100, 3)])).toBe(false)
    })
  })

  describe("sortNearlyComplete", () => {
    it("orders audio-only books by how many takes are left, closest first", () => {
      const units = [
        counts(100, 0, 0, 80, 80, { fileId: "audio", sectionKey: "MRK" }),
        counts(100, 0, 0, 98, 98, { fileId: "audio", sectionKey: "MAT" }),
      ]
      const sorted = sortNearlyComplete(units, audioFileIds(units), textFileIds(units))
      expect(sorted.map((u) => u.sectionKey)).toEqual(["MAT", "MRK"])
    })
  })
})

// AQU-1974: the ways to a unit's remaining cells (row link, chapter names,
// inspector link, grid badges, prefetch) are a separate question from "nearly
// complete", which keeps deciding grouping and the status pill.
describe("planUnitShowsWayToWork", () => {
  const DONE = Date.parse("2026-08-20T00:00:00Z")
  it("is nearly-complete for a unit nobody marked done", () => {
    expect(planUnitShowsWayToWork(shortBy(1000, 3), NOW)).toBe(true)
    expect(planUnitShowsWayToWork(shortBy(1000, 300), NOW)).toBe(false)
  })

  it("is true for a unit marked done with any work left, however much", () => {
    expect(planUnitShowsWayToWork(shortBy(1000, 3, { doneAt: DONE }), NOW)).toBe(true)
    expect(planUnitShowsWayToWork(shortBy(1000, 400, { doneAt: DONE }), NOW)).toBe(true)
    expect(planUnitIsNearlyComplete(shortBy(1000, 3, { doneAt: DONE }), NOW)).toBe(false)
  })

  it("is false for a unit marked done with nothing left", () => {
    expect(planUnitShowsWayToWork(shortBy(1000, 0, { doneAt: DONE }), NOW)).toBe(false)
  })
})

describe("planDoneCheck — what Mark done pauses on", () => {
  // Each row: the five counts, which mediums the file owes, and the answer.
  // The partner's Leviticus (2026-11-19) is the first: an audio-only book with
  // every take recorded and validated paused on its text, 0 of 856.
  it.each([
    { name: "audio-only, finished", u: counts(856, 0, 0, 856, 856), hasAudio: true, hasText: false, short: false, pct: 100, shortOn: null },
    { name: "audio-only, takes left to validate", u: counts(856, 0, 0, 856, 800), hasAudio: true, hasText: false, short: true, pct: 93, shortOn: "audio" },
    { name: "text-only, finished", u: counts(100, 100, 100), hasAudio: false, hasText: true, short: false, pct: 100, shortOn: null },
    { name: "text-only, a few cells short of a big book", u: counts(1200, 1200, 1194), hasAudio: false, hasText: true, short: true, pct: 99, shortOn: "text" },
    { name: "both, text finished and takes not", u: counts(100, 100, 100, 100, 40), hasAudio: true, hasText: true, short: true, pct: 40, shortOn: "audio" },
    { name: "both, takes finished and text not", u: counts(100, 100, 31, 100, 100), hasAudio: true, hasText: true, short: true, pct: 31, shortOn: "text" },
    { name: "both, both short", u: counts(100, 100, 50, 100, 40), hasAudio: true, hasText: true, short: true, pct: 40, shortOn: "both" },
    { name: "both, finished", u: counts(100, 100, 100, 100, 100), hasAudio: true, hasText: true, short: false, pct: 100, shortOn: null },
    { name: "audio against a cue sheet", u: counts(646, 0, 0, 548, 548, { audioTotalCount: 548 }), hasAudio: true, hasText: false, short: false, pct: 100, shortOn: null },
    // Sam, Nov 27 (q119): the mirror of AQU-2674. The board owes no text in an
    // Audio language (hasText false), but a book holding text is judged on it.
    { name: "Audio language, takes finished and the book's text not", u: counts(40, 40, 24, 40, 40), hasAudio: true, hasText: false, short: true, pct: 60, shortOn: "text" },
    { name: "Audio language, takes finished and the book's text finished", u: counts(40, 40, 40, 40, 40), hasAudio: true, hasText: false, short: false, pct: 100, shortOn: null },
    { name: "Text language, the book's own takes short", u: counts(40, 40, 40, 40, 10), hasAudio: false, hasText: true, short: true, pct: 25, shortOn: "audio" },
    { name: "an empty unit", u: counts(0, 0, 0), hasAudio: false, hasText: true, short: true, pct: 0, shortOn: "text" },
    { name: "an empty audio-only unit", u: counts(0, 0, 0), hasAudio: true, hasText: false, short: true, pct: 0, shortOn: "audio" },
  ])("$name", ({ u, hasAudio, hasText, short, pct, shortOn }) => {
    expect(planDoneCheck(u, hasAudio, hasText)).toMatchObject({ short, validatedPct: pct, shortOn })
  })

  it("gives each medium's own share, for a pause that names both", () => {
    expect(planDoneCheck(counts(100, 100, 50, 100, 40), true, true)).toMatchObject({ textPct: 50, audioPct: 40 })
  })
})

describe("a file's own Delivers over its language's (question 276)", () => {
  // Two files in a Text language: f1 follows it, f2 is set to Audio.
  const rows = [
    unit({ fileId: "f1", filledCount: 50, validatedCount: 50, totalCount: 50 }),
    // Some stray text on f2: the evidence alone would charge it text work.
    unit({ fileId: "f2", fileName: "Episode", totalCount: 20, filledCount: 5, audioCount: 20, audioValidatedCount: 20, delivers: "audio" }),
  ]

  it("owes no text on the Audio file and audio only on it", () => {
    expect([...textFileIds(rows, "text")]).toEqual(["f1"])
    expect([...audioFileIds(rows, false)]).toEqual(["f2"])
    expect(planHasAudio(rows, false)).toBe(true)
  })

  it("the strip judges the Audio file by its recordings alone: both nearly complete", () => {
    expect(planSummary(rows, NOW, false, "text")).toMatchObject({ total: 2, nearlyComplete: 2 })
  })

  it("a file set to Text in an Audio language owes text and no takes", () => {
    const flipped = [unit({ fileId: "f1", delivers: "text" }), unit({ fileId: "f2" })]
    expect([...textFileIds(flipped, "audio")]).toEqual(["f1"])
    expect([...audioFileIds(flipped, true)]).toEqual(["f2"])
  })
})
