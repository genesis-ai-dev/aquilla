import { describe, it, expect } from "vitest"
import {
  segmentUsfmForDisplay,
  usfmDisplayText,
  clipRangesToSegment,
  hasUsfmMarkers,
  type UsfmNoteSegment,
  type UsfmTextSegment,
} from "./usfm-display"

// Real Suvali cell (1 John 2:1) from the imported corpus that surfaced the
// bug: footnote + word-level marker rendered as raw tags in the editor.
const SUVALI_1JN_2_1 =
  "میڈے بالو! مَیں تُہاکُوں ایہ گالھیں اِیں واسطے لِکھدا پِیاں ہاں جو تُساں گُناہ نہ کرو۔ پر جے کوئی گُناہ کرے تاں خُدا باپ دے حضُور ءچ ساڈی سفارش کرݨ آلا\\f + \\fr 2‏:1 \\ft یعنی ساڈے حق ءچ بُولیندے جو ساڈے گُناہاں دا کفارہ تھی گِیا ہے اِیں واسطے اساں خُدا دے حضُور ءچ آ سگدے ہیں۔\\f* ہِک موجود ہے یعنی یسُوع \\w مسیح\\w* جیہڑا راستباز ہے۔"

describe("segmentUsfmForDisplay", () => {
  it("returns null for marker-free text (zero-cost fast path)", () => {
    expect(segmentUsfmForDisplay("In the beginning God created")).toBeNull()
    expect(hasUsfmMarkers("plain text")).toBe(false)
  })

  it("hides footnote + \\w markers in the real Suvali cell — WHY: a translator must never read raw markup mid-verse", () => {
    const segments = segmentUsfmForDisplay(SUVALI_1JN_2_1)!
    const display = segments.filter((s) => s.kind === "text").map((s) => (s as UsfmTextSegment).text).join("")
    expect(display).not.toContain("\\")
    expect(display).toContain("یسُوع مسیح جیہڑا") // \w unwrapped, word kept
    expect(display).not.toContain("یعنی ساڈے حق") // footnote body NOT inline

    const notes = segments.filter((s) => s.kind === "note") as UsfmNoteSegment[]
    expect(notes).toHaveLength(1)
    expect(notes[0].noteKind).toBe("footnote")
    expect(notes[0].caller).toBe("+")
    expect(notes[0].ref).toBe("2‏:1") // RTL mark preserved
    expect(notes[0].text).toContain("کفارہ")
    expect(notes[0].text).not.toContain("\\")
  })

  it("parses crossrefs \\x…\\x* as xref note segments", () => {
    const raw = "He went up\\x - \\xo 3:4 \\xt Gen 14:14; Heb 2:3\\x* to the city"
    const segments = segmentUsfmForDisplay(raw)!
    const notes = segments.filter((s) => s.kind === "note") as UsfmNoteSegment[]
    expect(notes).toHaveLength(1)
    expect(notes[0].noteKind).toBe("xref")
    expect(notes[0].ref).toBe("3:4")
    expect(notes[0].text).toBe("Gen 14:14; Heb 2:3")
    expect(usfmDisplayText(raw)).toBe("He went up to the city")
  })

  it("drops USFM 3 attribute payloads but keeps the wrapped word", () => {
    expect(usfmDisplayText('grace\\w favor|lemma="khen" strong="H2580"\\w* upon')).toBe(
      "gracefavor upon", // raw had no space before \w — display mirrors the raw spacing
    )
    expect(usfmDisplayText('the \\w gift|grace\\w* given')).toBe("the gift given")
  })

  it("unwraps nested character markers (\\+nd inside \\add)", () => {
    expect(usfmDisplayText("\\add the \\+nd Lord\\+nd* spoke\\add*")).toBe("the Lord spoke")
  })

  it("renders structural markers as breaks with poetry indent levels", () => {
    const raw = "start \\q1 line one \\q2 line two \\b \\p resumed"
    const segments = segmentUsfmForDisplay(raw)!
    const breaks = segments.filter((s) => s.kind === "break")
    expect(breaks.map((b) => (b.kind === "break" ? b.indent : -1))).toEqual([1, 2, 0, 0])
    expect(breaks.some((b) => b.kind === "break" && b.blank)).toBe(true)
    expect(usfmDisplayText(raw)).toBe("start \nline one \nline two \n\nresumed")
  })

  it("drops the bare milestone terminator and unknown markers but keeps their content", () => {
    expect(usfmDisplayText('\\qt-s |who="Pilate"\\*You are the king\\qt-e\\*')).toBe(
      "You are the king",
    )
    expect(usfmDisplayText("kept \\zunknown content stays")).toBe("kept content stays")
  })

  it("degrades safely on an unterminated footnote (drops opener, keeps text)", () => {
    const out = usfmDisplayText("before \\f + \\ft dangling note")
    expect(out).not.toContain("\\f")
    expect(out).toContain("before")
  })

  it("text segments are verbatim raw slices (round-trip invariant)", () => {
    const segments = segmentUsfmForDisplay(SUVALI_1JN_2_1)!
    for (const seg of segments) {
      if (seg.kind === "text") {
        expect(SUVALI_1JN_2_1.slice(seg.rawStart, seg.rawEnd)).toBe(seg.text)
      }
    }
  })
})

describe("clipRangesToSegment", () => {
  it("shifts raw-offset violation ranges into segment-local coordinates — WHY: check spans are computed against stored text, display must not misplace them", () => {
    const raw = "abc \\w def\\w* ghi"
    const segments = segmentUsfmForDisplay(raw)!
    const textSegs = segments.filter((s): s is UsfmTextSegment => s.kind === "text")
    // Range over "def" in RAW coordinates (after "abc \\w " = index 7..10).
    const ranges = [{ start: 7, end: 10, ruleId: "r1" }]
    const all = textSegs.flatMap((seg) => clipRangesToSegment(ranges, seg))
    expect(all).toHaveLength(1)
    const seg = textSegs.find((s) => s.text === "def")!
    expect(seg.text.slice(all[0].start, all[0].end)).toBe("def")
  })
})

// AQU-578 — Biblica/BSB styling preservation. Unwrapping a character marker
// must not silently discard the styling it carried: `\bd word\bd*` rendered
// as plain text, so the source column never showed the bold a translator was
// supposed to mirror, and nothing downstream could enforce it.
describe("segmentUsfmForDisplay — inline character-marker formatting", () => {
  const marksFor = (raw: string, needle: string): readonly string[] => {
    const seg = segmentUsfmForDisplay(raw)!
      .filter((s): s is UsfmTextSegment => s.kind === "text")
      .find((s) => s.text.includes(needle))
    return seg?.marks ?? []
  }

  it("reports bold for \\bd and italic for \\it, and leaves surrounding text unmarked", () => {
    const raw = "plain \\bd strong\\bd* middle \\it slanted\\it* tail"
    expect(marksFor(raw, "strong")).toEqual(["bold"])
    expect(marksFor(raw, "slanted")).toEqual(["italic"])
    expect(marksFor(raw, "plain")).toEqual([])
    expect(marksFor(raw, "tail")).toEqual([])
  })

  it("maps the remaining visual roles: \\bdit, \\em, \\add, \\sc, \\nd, \\sup", () => {
    expect(marksFor("\\bdit both\\bdit*", "both")).toEqual(["bold", "italic"])
    expect(marksFor("\\em stressed\\em*", "stressed")).toEqual(["italic"])
    expect(marksFor("\\add supplied\\add*", "supplied")).toEqual(["italic"])
    expect(marksFor("\\sc caps\\sc*", "caps")).toEqual(["small-caps"])
    expect(marksFor("\\nd Lord\\nd*", "Lord")).toEqual(["small-caps"])
    expect(marksFor("\\sup 1\\sup*", "1")).toEqual(["superscript"])
  })

  it("carries no marks for semantic-only character markers (\\w, \\wj, \\pn)", () => {
    expect(marksFor("\\w word|strong=\"H1\"\\w*", "word")).toEqual([])
    expect(marksFor("\\wj said\\wj*", "said")).toEqual([])
    expect(marksFor("\\pn Moses\\pn*", "Moses")).toEqual([])
  })

  // AQU-2184: `marks` is the VISUAL reduction, so a role that carries no
  // styling of its own vanishes from it — and words of Jesus is exactly such a
  // role, while the HTML export has to style it. `roles` is the same window,
  // unreduced, so a consumer that needs one of those can still find it.
  it("reports the open roles beside the marks, including ones that carry no mark", () => {
    const rolesFor = (raw: string, needle: string): readonly string[] => {
      const seg = segmentUsfmForDisplay(raw)!
        .filter((s): s is UsfmTextSegment => s.kind === "text")
        .find((s) => s.text.includes(needle))
      return seg?.roles ?? []
    }

    expect(rolesFor("\\wj said\\wj*", "said")).toEqual(["words-of-jesus"])
    expect(rolesFor("plain \\nd Lord\\nd* tail", "Lord")).toEqual(["divine-name"])
    expect(rolesFor("plain \\nd Lord\\nd* tail", "plain")).toEqual([])
    // Nested markers report outermost first, both of them.
    expect(rolesFor("\\wj \\+nd Lord\\+nd*\\wj*", "Lord")).toEqual(["words-of-jesus", "divine-name"])
    // `\no` cancels what is outside it, for roles as for marks.
    expect(rolesFor("\\bd \\+no plain\\+no*\\bd*", "plain")).toEqual([])
  })

  it("unions nested markers and emits them in a stable order regardless of nesting", () => {
    expect(marksFor("\\bd \\+it deep\\+it*\\bd*", "deep")).toEqual(["bold", "italic"])
    expect(marksFor("\\it \\+bd deep\\+bd*\\it*", "deep")).toEqual(["bold", "italic"])
  })

  it("closes the mark at the end marker — WHY: an unclosed run would bold the rest of the verse", () => {
    const raw = "\\bd one\\bd* two"
    expect(marksFor(raw, "one")).toEqual(["bold"])
    expect(marksFor(raw, "two")).toEqual([])
  })

  it("\\no cancels the enclosing styling for its own run only", () => {
    const raw = "\\bd bolded \\+no reset\\+no* again\\bd*"
    expect(marksFor(raw, "bolded")).toEqual(["bold"])
    expect(marksFor(raw, "reset")).toEqual([])
    expect(marksFor(raw, "again")).toEqual(["bold"])
  })

  it("keeps text, raw spans and plain display text untouched — WHY: marks are additive, the round-trip must not move", () => {
    const raw = "a \\bd bold\\bd* b \\it it\\it* c"
    expect(usfmDisplayText(raw)).toBe("a bold b it c")
    for (const seg of segmentUsfmForDisplay(raw)!) {
      if (seg.kind === "text") expect(raw.slice(seg.rawStart, seg.rawEnd)).toBe(seg.text)
    }
  })
})

// Pen test, input validation (2026-12-02). Cell text is whatever a contributor
// or an imported file holds, and this segmenter runs on it in the sync-worker
// (Agent API import parse) and in every collaborator's editor. Three shapes
// used to cost the square of the cell's length; 60 KB of the second took four
// seconds. Each case here is 2 MB, which the old code could not finish.
describe("segmentUsfmForDisplay — cost stays linear on hostile text", () => {
  const SIZE = 2_000_000
  const BUDGET_MS = 5_000
  const timed = (raw: string): number => {
    const started = performance.now()
    segmentUsfmForDisplay(raw)
    return performance.now() - started
  }

  it("unterminated note openers do not each rescan the rest of the cell", () => {
    for (const opener of ["\\f + ", "\\x - ", "\\fe + ", "\\ef + "]) {
      expect(timed(opener.repeat(SIZE / opener.length))).toBeLessThan(BUDGET_MS)
    }
  })

  it("note openers that each name a different end marker cost no more", () => {
    let raw = ""
    for (let i = 0; raw.length < SIZE; i++) raw += `\\f${i} + a `
    expect(timed(raw)).toBeLessThan(BUDGET_MS)
  })

  it("unclosed character markers do not make every later run read a longer stack", () => {
    expect(timed("\\w a".repeat(SIZE / 4))).toBeLessThan(BUDGET_MS)
    expect(timed("\\bd a|".repeat(SIZE / 6))).toBeLessThan(BUDGET_MS)
  })

  it("still closes a note on the first end marker after its opener, not an earlier one", () => {
    const raw = "x\\f* a \\f + \\ft one\\f* b \\f + \\ft two\\f* c \\f + never closed"
    const notes = segmentUsfmForDisplay(raw)!.filter((s): s is UsfmNoteSegment => s.kind === "note")
    expect(notes.map((n) => n.text)).toEqual(["one", "two"])
    expect(notes.map((n) => raw.slice(n.rawStart, n.rawEnd))).toEqual([
      "\\f + \\ft one\\f*",
      "\\f + \\ft two\\f*",
    ])
    expect(usfmDisplayText(raw)).toBe("x a  b  c + never closed")
  })

  it("keeps a nested note's own end marker apart from the plain one", () => {
    const raw = "a \\+f + \\ft in\\f* still\\+f* b"
    const notes = segmentUsfmForDisplay(raw)!.filter((s): s is UsfmNoteSegment => s.kind === "note")
    expect(notes).toHaveLength(1)
    expect(notes[0].raw).toBe("\\+f + \\ft in\\f* still\\+f*")
  })

  it("pairs end markers with their openers past the nesting bound", () => {
    // 40 nested bold openers, then 40 end markers: the text after them is plain,
    // and the text inside is bold, as it was before the bound existed.
    const raw = "\\bd ".repeat(40) + "in" + "\\bd*".repeat(40) + " out"
    const text = segmentUsfmForDisplay(raw)!.filter((s): s is UsfmTextSegment => s.kind === "text")
    expect(text.map((s) => [s.text, s.marks])).toEqual([
      ["in", ["bold"]],
      [" out", []],
    ])
  })
})
