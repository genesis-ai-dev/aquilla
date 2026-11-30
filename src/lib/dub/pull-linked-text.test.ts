// COMEANDSEE slice 1 (board 80, Q95): Pull linked text, on episode 207's real
// shapes (the Arabic is the boards' mock-up text).
import { describe, expect, it } from "vitest"

import { holdsLinkedText, linkedTextFor, planPull, type PullSubtitleLine } from "./pull-linked-text"

const S = (id: string, translated: string, startTime: number): [string, PullSubtitleLine] => [id, { id, translated, startTime }]
const SUBS = new Map<string, PullSubtitleLine>([
  S("682", "إذن علّمنا…", 2315.4),
  S("683", "أن نصلّي مثلك.", 2317.5),
  S("684", "من فضلك.", 2319.5),
  S("697-2", "يا معلّم؟", 2374.2),
  S("698", "آسف لأني أيقظتك يا متّى.", 2375.0),
  S("699", "هل أنت في ورطة؟", 2377.8),
  S("700", "لا أريدك أن توقظ الآخرين. لا شيء خطأ.", 2379.8),
  S("701", "لماذا أيقظتني أنا ولم توقظ الآخرين؟", 2384.5),
  S("650", "", 2200),
])
// textForCue is explicitly unordered; 693's subtitles arrive out of film order.
const LINKS = new Map<string, string[]>([
  ["693", ["684", "682", "683"]],
  ["702", ["697-2"]],
  ["703", ["698"]],
  ["704", ["699"]],
  ["706", ["700"]],
  ["707", ["700"]],
  ["708", ["701"]],
  ["660", ["650"]],
])
const line = (id: string, translated = "") => ({ id, translated })

describe("planPull", () => {
  it("fills only empty lines and leaves a typed one exactly as it was (E: 704 and 708)", () => {
    const plan = planPull({ lines: [line("704"), line("708", "لماذا أيقظتني ولم توقظ غيري؟")], textForCue: LINKS, subtitles: SUBS })
    expect(plan.fills).toEqual([{ cellId: "704", text: "هل أنت في ورطة؟" }])
    expect(plan.keptOwnText).toBe(1)
  })

  it("joins a joined line's subtitles in film order (G: 693 ← 682, 683, 684)", () => {
    const plan = planPull({ lines: [line("693")], textForCue: LINKS, subtitles: SUBS })
    expect(plan.fills[0].text).toBe("إذن علّمنا… أن نصلّي مثلك. من فضلك.")
  })

  it("pulls a split subtitle whole into each heard line, to be trimmed (F: 700 → 706, 707)", () => {
    const plan = planPull({ lines: [line("706"), line("707")], textForCue: LINKS, subtitles: SUBS })
    expect(plan.fills.map((f) => f.text)).toEqual([SUBS.get("700")!.translated, SUBS.get("700")!.translated])
  })

  it("leaves a background line empty (H: cue 34) and counts untranslated links apart", () => {
    const plan = planPull({ lines: [line("34"), line("660")], textForCue: LINKS, subtitles: SUBS })
    expect(plan.fills).toEqual([])
    expect(plan.noLink).toBe(1)
    expect(plan.linkedNotTranslated).toBe(1)
  })

  it("a whole file: the window's counts", () => {
    const plan = planPull({
      lines: ["693", "702", "703", "704", "706", "707", "708", "34", "660"].map((id) => line(id, id === "708" ? "x" : "")),
      textForCue: LINKS,
      subtitles: SUBS,
    })
    expect(plan.fills).toHaveLength(6)
    expect(plan).toMatchObject({ keptOwnText: 1, noLink: 1, linkedNotTranslated: 1 })
  })

  it("treats whitespace-only text as empty", () => {
    expect(planPull({ lines: [line("703", "  ")], textForCue: LINKS, subtitles: SUBS }).fills).toHaveLength(1)
  })
})

describe("the pulled mark", () => {
  it("shows while the line holds exactly its linked text, and goes once it is trimmed", () => {
    const pulled = linkedTextFor("706", LINKS, SUBS)
    expect(holdsLinkedText(line("706", pulled), LINKS, SUBS)).toBe(true)
    expect(holdsLinkedText(line("706", "لا أريدك أن توقظ الآخرين."), LINKS, SUBS)).toBe(false)
    expect(holdsLinkedText(line("706"), LINKS, SUBS)).toBe(false)
    expect(holdsLinkedText(line("34", "x"), LINKS, SUBS)).toBe(false)
  })
})
