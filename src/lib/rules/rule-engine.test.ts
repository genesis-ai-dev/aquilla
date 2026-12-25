import { describe, it, expect } from "vitest"
import { checkRules, checkRulesForCell, rulesForLane, ruleLaneScope, ruleAppliesToCell } from "./rule-engine"
import type { TranslationRule } from "@/lib/parsers/types"
import type { CellData } from "@/hooks/useCells"
import { RULE_LINT_PARITY_CASES } from "./__fixtures__/rule-lint-parity"
import { resolveBuiltinRules, withBuiltinOverrides } from "@/lib/lqa/builtin-resolver"
import { resolvePunctuation, type PunctuationConventions } from "../../../db/shared/punctuation-conventions"

function makeCell(overrides: Partial<CellData> & { id: string }): CellData {
  return {
    original: "test", translated: "", fileId: "test-file", context: "", group: "", type: "text",
    originalHtml: undefined, status: "empty", validationStatus: "none", activeValidators: [],
    validationHistory: [],
    history: [], threads: [],
    ...overrides,
  }
}

function makeRule(overrides: Partial<TranslationRule> & { id: string; check: TranslationRule["check"] }): TranslationRule {
  return {
    name: "Test Rule", description: "", severity: "major", source: "user",
    scope: "project", enabled: true, createdAt: new Date().toISOString(),
    ...overrides,
  }
}

describe("checkRules", () => {
  it("returns empty map for no rules", () => {
    const cells = new Map([["f1", [makeCell({ id: "c1", translated: "hello", status: "validated" })]]])
    const result = checkRules(cells, [])
    expect(result.size).toBe(0)
  })

  it("returns empty map for no cells", () => {
    const rules = [makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "bad" } })]
    const result = checkRules(new Map(), rules)
    expect(result.size).toBe(0)
  })

  it("detects target-forbids infraction", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", translated: "this is bad text", status: "validated", original: "source" }),
    ]]])
    const rules = [makeRule({ id: "r1", name: "No bad", check: { type: "target-forbids", targetPattern: "bad" } })]
    const result = checkRules(cells, rules)
    expect(result.get("c1")).toHaveLength(1)
    expect(result.get("c1")![0].ruleId).toBe("r1")
  })

  it("passes target-forbids when pattern not found", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", translated: "this is good text", status: "validated", original: "source" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "bad" } })]
    const result = checkRules(cells, rules)
    expect(result.has("c1")).toBe(false)
  })

  // AQU-1712: a forbidden rendering is wrong only as a rendering of its
  // concept, so the compiled `term:` rule carries a source condition.
  it.each([
    { name: "flags when the source bears the term", original: "to baptize them", flagged: true },
    { name: "does not flag when the source lacks the term", original: "to lower the net", flagged: false },
  ])("target-forbids with a sourcePattern: $name", ({ original, flagged }) => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original, translated: "para sumergir", status: "validated" }),
    ]]])
    const rules = [makeRule({
      id: "term:baptize:forbidden:sumergir",
      check: { type: "target-forbids", targetPattern: "sumergir", sourcePattern: "baptiz" },
    })]
    const result = checkRules(cells, rules)
    expect(result.has("c1")).toBe(flagged)
  })

  it("target-forbids without a sourcePattern stays unconditional", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "to lower the net", translated: "para sumergir", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "sumergir" } })]
    expect(checkRules(cells, rules).has("c1")).toBe(true)
  })

  it("detects source-requires-target infraction", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Chapter 5 is here", translated: "Chapitre est ici", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", name: "Preserve numbers", check: { type: "source-requires-target", sourcePattern: "\\d+", targetPattern: "\\d+" } })]
    const result = checkRules(cells, rules)
    expect(result.get("c1")).toHaveLength(1) // source has "5" but target has no number
  })

  it("passes source-requires-target when both match", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Chapter 5", translated: "Chapitre 5", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "source-requires-target", sourcePattern: "\\d+", targetPattern: "\\d+" } })]
    const result = checkRules(cells, rules)
    expect(result.has("c1")).toBe(false)
  })

  it("skips source-requires-target when source doesn't match", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "No numbers here", translated: "Pas de nombres", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "source-requires-target", sourcePattern: "\\d+", targetPattern: "\\d+" } })]
    const result = checkRules(cells, rules)
    expect(result.has("c1")).toBe(false) // source doesn't match, rule doesn't apply
  })

  it("detects source-target-match infraction", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Visit https://example.com today", translated: "Visitez aujourd'hui", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", name: "Preserve URLs", check: { type: "source-target-match", pattern: "https?://\\S+" } })]
    const result = checkRules(cells, rules)
    expect(result.get("c1")).toHaveLength(1) // URL in source but not target
  })

  it("passes source-target-match when both contain pattern", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Visit https://example.com", translated: "Visitez https://example.com", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "source-target-match", pattern: "https?://\\S+" } })]
    const result = checkRules(cells, rules)
    expect(result.has("c1")).toBe(false)
  })

  it("skips disabled rules", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", translated: "bad text", status: "validated", original: "source" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "bad" }, enabled: false })]
    const result = checkRules(cells, rules)
    expect(result.size).toBe(0)
  })

  it("skips empty cells", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1" }), // empty
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "bad" } })]
    const result = checkRules(cells, rules)
    expect(result.size).toBe(0)
  })

  it("accumulates multiple infractions per cell", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Test 42", translated: "bad text no number", status: "validated" }),
    ]]])
    const rules = [
      makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "bad" } }),
      makeRule({ id: "r2", check: { type: "source-requires-target", sourcePattern: "\\d+", targetPattern: "\\d+" } }),
    ]
    const result = checkRules(cells, rules)
    expect(result.get("c1")).toHaveLength(2)
  })

  it("handles invalid regex gracefully", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", translated: "text", status: "validated", original: "source" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "[invalid" } })]
    const result = checkRules(cells, rules)
    // Should not throw, just skip the rule
    expect(result.size).toBe(0)
  })
})

describe("infraction spans", () => {
  it("target-forbids records a span on target for each match", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", translated: "this is bad and also bad twice", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "target-forbids", targetPattern: "bad" } })]
    const result = checkRules(cells, rules)
    const inf = result.get("c1")![0]
    expect(inf.spans).toHaveLength(2)
    expect(inf.spans[0]).toEqual({ side: "target", start: 8, end: 11, matchedText: "bad" })
    expect(inf.spans[1]).toEqual({ side: "target", start: 21, end: 24, matchedText: "bad" })
  })

  it("source-target-match records source spans when source has trigger but target doesn't", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Chapter 5 and verse 7", translated: "Chapitre et verset", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "source-target-match", pattern: "\\d+" } })]
    const result = checkRules(cells, rules)
    const inf = result.get("c1")![0]
    expect(inf.spans).toHaveLength(2)
    expect(inf.spans[0].side).toBe("source")
    expect(inf.spans[0].matchedText).toBe("5")
    expect(inf.spans[1].matchedText).toBe("7")
  })

  it("source-requires-target records source trigger spans when target lacks required match", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Chapter 5 is here", translated: "Chapitre est ici", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "source-requires-target", sourcePattern: "\\d+", targetPattern: "\\d+" } })]
    const result = checkRules(cells, rules)
    const inf = result.get("c1")![0]
    expect(inf.spans).toHaveLength(1)
    expect(inf.spans[0]).toEqual({ side: "source", start: 8, end: 9, matchedText: "5" })
  })

  it("source-requires-target flags when source has more instances than the translation", () => {
    const cells = new Map([["f1", [
      makeCell({
        id: "c1",
        original: "the light and then the light again",
        translated: "la luz and then something else",
        status: "validated",
      }),
    ]]])
    const rules = [makeRule({
      id: "term:c1:approved",
      check: { type: "source-requires-target", sourcePattern: "light", targetPattern: "luz" },
    })]
    const inf = checkRules(cells, rules).get("c1")![0]
    expect(inf.reason).toBe("source-requires-target")
    expect(inf.reasonParams).toEqual({ sourceCount: "2", targetCount: "1" })
    // Blot the unmatched source instance — the extra one that has no counterpart.
    expect(inf.spans).toHaveLength(1)
    expect(inf.spans[0]).toMatchObject({ side: "source", matchedText: "light" })
    expect(inf.spans[0].start).toBeGreaterThan(10)
  })

  it("source-requires-target passes when instance counts add up", () => {
    const cells = new Map([["f1", [
      makeCell({
        id: "c1",
        original: "the light and then the light again",
        translated: "la luz and then la luz again",
        status: "validated",
      }),
    ]]])
    const rules = [makeRule({
      id: "term:c1:approved",
      check: { type: "source-requires-target", sourcePattern: "light", targetPattern: "luz" },
    })]
    expect(checkRules(cells, rules).has("c1")).toBe(false)
  })

  it("source-requires-target flags extra instances in the translation", () => {
    const cells = new Map([["f1", [
      makeCell({
        id: "c1",
        original: "the light once",
        translated: "la luz and also luz",
        status: "validated",
      }),
    ]]])
    const rules = [makeRule({
      id: "term:c1:approved",
      check: { type: "source-requires-target", sourcePattern: "light", targetPattern: "luz" },
    })]
    const inf = checkRules(cells, rules).get("c1")![0]
    expect(inf.reason).toBe("source-requires-target")
    expect(inf.reasonParams).toEqual({ sourceCount: "1", targetCount: "2" })
    expect(inf.spans).toHaveLength(1)
    expect(inf.spans[0]).toMatchObject({ side: "target", matchedText: "luz" })
    expect(inf.spans[0].start).toBeGreaterThan(6)
  })
})

describe("rule engine — builtin variant", () => {
  it("dispatches to BUILTIN_CHECKS for type='builtin' (empty-target fires on empty cell)", () => {
    const rule = makeRule({
      id: "builtin-empty-target",
      name: "Empty target",
      source: "algorithmic",
      check: { type: "builtin", checkId: "empty-target" },
    })
    const cell = makeCell({ id: "c1", original: "Hello", translated: "", status: "empty" })
    const out = checkRulesForCell(cell, "f1", [rule])
    expect(out).toHaveLength(1)
    expect(out[0].ruleId).toBe("builtin-empty-target")
  })

  // AQU-646: a line added into a silence and dubbed has no text ON PURPOSE.
  // Flagging it as a MAJOR infraction told the user their finished work was
  // broken. The check functions take (source, target) strings and structurally
  // cannot see audio, so the engine makes the distinction for them.
  it("empty-target does NOT fire on a line whose deliverable is a recording", () => {
    const rule = makeRule({
      id: "builtin-empty-target",
      name: "Empty target",
      source: "algorithmic",
      check: { type: "builtin", checkId: "empty-target" },
    })
    const dubbed = makeCell({ id: "c1", original: "Hello", translated: "", status: "unvalidated", hasOwnTake: true })
    expect(checkRulesForCell(dubbed, "f1", [rule])).toHaveLength(0)

    // ...and still fires on the same cell without the take, so the carve-out
    // is the take and nothing else.
    const silent = makeCell({ id: "c1", original: "Hello", translated: "", status: "empty" })
    expect(checkRulesForCell(silent, "f1", [rule])).toHaveLength(1)
  })

  it("non-empty-aware builtins skip empty cells", () => {
    const rule = makeRule({
      id: "builtin-tes",
      name: "Target eq source",
      source: "algorithmic",
      check: { type: "builtin", checkId: "target-equals-source" },
    })
    const cell = makeCell({ id: "c1", original: "Hello", translated: "", status: "empty" })
    expect(checkRulesForCell(cell, "f1", [rule])).toEqual([])
  })

  it("target-equals-source fires when target verbatim matches source", () => {
    const rule = makeRule({
      id: "builtin-tes",
      name: "Target eq source",
      source: "algorithmic",
      check: { type: "builtin", checkId: "target-equals-source" },
    })
    const cell = makeCell({ id: "c1", original: "Hello world", translated: "Hello world", status: "validated" })
    const out = checkRulesForCell(cell, "f1", [rule])
    expect(out).toHaveLength(1)
  })

  // AQU-1736: the registry's own default rule set, through the engine, over the
  // canonical plain `value` a cell stores (footnote nodes expanded back to raw
  // `\f…\f*` — see src/lib/richtext/usfm-plain-text.ts). Composition, not the
  // check function in isolation: a check that is not registered, not enabled by
  // default, or not dispatched would pass its own unit test and still never
  // reach a translator.
  it("footnote-quote-mismatch reaches a cell through the default builtin rules", () => {
    const rules = resolveBuiltinRules(undefined)
    const note = "\\f + \\fr 5:11 \\fq persecute you \\ft Or: harass.\\f*"
    const source = "Blessed are you when they persecute you."

    const edited = makeCell({
      id: "c1",
      original: source,
      translated: `Blessed are you when they harass you ${note}`,
      status: "unvalidated",
    })
    const flagged = checkRulesForCell(edited, "f1", rules)
      .filter((i) => i.ruleId === "builtin:footnote-quote-mismatch")
    expect(flagged).toHaveLength(1)
    expect(flagged[0].reason).toBe("builtin:footnote-quote-mismatch")
    expect(flagged[0].spans[0]).toMatchObject({ side: "target", matchedText: "persecute you" })

    const intact = makeCell({
      id: "c1",
      original: source,
      translated: `Blessed are you when they persecute you ${note}`,
      status: "unvalidated",
    })
    expect(
      checkRulesForCell(intact, "f1", rules)
        .filter((i) => i.ruleId === "builtin:footnote-quote-mismatch"),
    ).toEqual([])
  })
})

describe("builtin infractions name the offending content via reasonParams (FRO-345 / AQU-832)", () => {
  it("placeholder-integrity names the missing placeholder via reasonParams.tokens", () => {
    const rule = makeRule({
      id: "builtin-ph",
      name: "Placeholder integrity",
      source: "algorithmic",
      check: { type: "builtin", checkId: "placeholder-integrity" },
    })
    const cell = makeCell({
      id: "c1", original: "Hello {name}, age {age}", translated: "Bonjour {name}", status: "validated",
    })
    const out = checkRulesForCell(cell, "f1", [rule])
    expect(out).toHaveLength(1)
    expect(out[0].reason).toBe("builtin:placeholder-integrity")
    expect(out[0].reasonParams?.tokens).toContain("{age}")
    expect(out[0].reasonParams?.tokens).not.toContain("{name}")
    expect(out[0].reasonParams?.count).toBe("1")
  })

  it("static-reason builtins carry no reasonParams", () => {
    const rule = makeRule({
      id: "builtin-tes2",
      name: "Target eq source",
      source: "algorithmic",
      check: { type: "builtin", checkId: "target-equals-source" },
    })
    const cell = makeCell({ id: "c1", original: "Hello", translated: "Hello", status: "validated" })
    const out = checkRulesForCell(cell, "f1", [rule])
    expect(out).toHaveLength(1)
    expect(out[0].reason).toBe("builtin:target-equals-source")
    expect(out[0].reasonParams).toBeUndefined()
  })
})

describe("non-builtin infractions carry a reason code, not a rule-name-embedded message", () => {
  it("target-forbids", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", translated: "this is bad text", status: "validated", original: "source" }),
    ]]])
    const rules = [makeRule({ id: "r1", name: "No bad", check: { type: "target-forbids", targetPattern: "bad" } })]
    const inf = checkRules(cells, rules).get("c1")![0]
    expect(inf.reason).toBe("target-forbids")
  })

  it("source-requires-target", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Chapter 5 is here", translated: "Chapitre est ici", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "source-requires-target", sourcePattern: "\\d+", targetPattern: "\\d+" } })]
    const inf = checkRules(cells, rules).get("c1")![0]
    expect(inf.reason).toBe("source-requires-target")
  })

  it("source-target-match", () => {
    const cells = new Map([["f1", [
      makeCell({ id: "c1", original: "Visit https://example.com today", translated: "Visitez aujourd'hui", status: "validated" }),
    ]]])
    const rules = [makeRule({ id: "r1", check: { type: "source-target-match", pattern: "https?://\\S+" } })]
    const inf = checkRules(cells, rules).get("c1")![0]
    expect(inf.reason).toBe("source-target-match")
  })
})

// AQU-609: lane scoping. WHY: a lane-scoped rule encodes a constraint that is
// only true of ONE target language (e.g. a French typography rule); letting it
// fire on another lane's drafts would flag correct translations as violations,
// and dropping it from its own lane would silently stop enforcing it.
describe("rulesForLane", () => {
  const orgRule = makeRule({ id: "org", scope: "org", check: { type: "target-forbids", targetPattern: "x" } })
  const projectRule = makeRule({ id: "proj", scope: "project", check: { type: "target-forbids", targetPattern: "x" } })
  const frRule = makeRule({ id: "fr", scope: "lane", lane: "fr", check: { type: "target-forbids", targetPattern: "x" } })
  const defaultLaneRule = makeRule({ id: "def", scope: "lane", lane: "", check: { type: "target-forbids", targetPattern: "x" } })

  it("keeps org and project rules in every lane, lane rules only in their own", () => {
    const all = [orgRule, projectRule, frRule, defaultLaneRule]
    expect(rulesForLane(all, "fr").map((r) => r.id)).toEqual(["org", "proj", "fr"])
    expect(rulesForLane(all, "es").map((r) => r.id)).toEqual(["org", "proj"])
    expect(rulesForLane(all, "").map((r) => r.id)).toEqual(["org", "proj", "def"])
  })

  it("treats a lane rule with no lane field as the default lane", () => {
    const bare = makeRule({ id: "bare", scope: "lane", check: { type: "target-forbids", targetPattern: "x" } })
    expect(rulesForLane([bare], "").map((r) => r.id)).toEqual(["bare"])
    expect(rulesForLane([bare], "fr")).toEqual([])
  })

  it("lane-filtered rules compose with checkRules end to end", () => {
    // A real settings-shaped rules array through the real engine: the French
    // lane's forbidden pattern must not flag the Spanish lane's draft.
    const cells = new Map([["f1", [
      makeCell({ id: "c1", translated: "el texto malo", status: "validated", original: "src" }),
    ]]])
    const frForbids = makeRule({ id: "fr-ban", scope: "lane", lane: "fr", check: { type: "target-forbids", targetPattern: "malo" } })
    expect(checkRules(cells, rulesForLane([frForbids], "es")).size).toBe(0)
    expect(checkRules(cells, rulesForLane([frForbids], "fr")).get("c1")).toHaveLength(1)
  })
})


// AQU-1509: every rule card on the Rules surface states its scope relative to
// the lane being viewed. WHY: a lane rule must never read as if it applies in
// another lane (users edit the wrong lane's rules), and the classification
// must agree with evaluation (`rulesForLane`) — "all" / "this" rules are
// exactly the ones the editor enforces in that lane.
describe("ruleLaneScope", () => {
  const proj = makeRule({ id: "p1", scope: "project", check: { type: "target-forbids", targetPattern: "x" } })
  const org = makeRule({ id: "o1", scope: "org", check: { type: "target-forbids", targetPattern: "x" } })
  const fr = makeRule({ id: "fr1", scope: "lane", lane: "fr", check: { type: "target-forbids", targetPattern: "x" } })
  const def = makeRule({ id: "def", scope: "lane", lane: "", check: { type: "target-forbids", targetPattern: "z" } })
  const bare = makeRule({ id: "bare", scope: "lane", check: { type: "target-forbids", targetPattern: "z" } })

  it("non-lane rules apply in every lane", () => {
    expect(ruleLaneScope(proj, "fr")).toBe("all")
    expect(ruleLaneScope(org, "")).toBe("all")
  })

  it("a lane rule is 'this' only in its own lane, including the default lane", () => {
    expect(ruleLaneScope(fr, "fr")).toBe("this")
    expect(ruleLaneScope(fr, "")).toBe("other")
    expect(ruleLaneScope(def, "")).toBe("this")
    expect(ruleLaneScope(def, "fr")).toBe("other")
    // A lane rule with no `lane` field belongs to the default lane.
    expect(ruleLaneScope(bare, "")).toBe("this")
  })

  it("agrees with rulesForLane: 'other' rules are exactly the ones evaluation drops", () => {
    const rules = [proj, org, fr, def, bare]
    for (const lane of ["", "fr", "es"]) {
      const applied = new Set(rulesForLane(rules, lane).map((r) => r.id))
      for (const r of rules) {
        expect(ruleLaneScope(r, lane) !== "other").toBe(applied.has(r.id))
      }
    }
  })
})

// AQU-1705: the editor's half of the shared verdict table. auth-worker's
// agent-lint.test.ts runs the same rows through the agent's lintDraft, so the
// model is told about exactly the violations the person sees.
describe("checkRulesForCell — verdicts the agent's lint must match", () => {
  it.each(RULE_LINT_PARITY_CASES)("$name", ({ ruleId, check, source, target, flagged }) => {
    const cell = makeCell({ id: "c1", original: source, translated: target, status: "unvalidated" })
    const infractions = checkRulesForCell(cell, "f1", [makeRule({ id: ruleId, check })])
    expect(infractions.map((i) => i.ruleId)).toEqual(flagged ? [ruleId] : [])
  })
})

// AQU-1906: the lane's punctuation conventions reach the check function from
// the rule's own descriptor, so every consumer of a lane-resolved rule set
// agrees — no per-cell context needed.
describe("checkRulesForCell — target-language punctuation (AQU-1906)", () => {
  const cell = (translated: string) =>
    makeCell({ id: "c1", original: "He went home.", translated, status: "unvalidated" })

  const endPunctuationRules = (punctuation: PunctuationConventions | null) =>
    withBuiltinOverrides(resolveBuiltinRules(undefined), undefined, punctuation).filter(
      (rule) => rule.id === "builtin:end-punctuation-mismatch",
    )

  it("flags a bare Thai translation without conventions, and accepts it with them", () => {
    const bare = cell("เขากลับบ้าน")
    expect(checkRulesForCell(bare, "f1", endPunctuationRules(null))).toHaveLength(1)
    const thai = resolvePunctuation({ language: "Thai" }).conventions
    expect(checkRulesForCell(bare, "f1", endPunctuationRules(thai))).toHaveLength(0)
  })

  it("still flags a wrong-class mark in the same lane", () => {
    const thai = resolvePunctuation({ language: "Thai" }).conventions
    expect(checkRulesForCell(cell("เขากลับบ้าน?"), "f1", endPunctuationRules(thai))).toHaveLength(1)
  })
})

// AQU-2350: `checkRulesForCell` is silent both when a cell satisfies a rule and
// when the rule never reached it, so a surface that calls everything-not-broken
// "following this rule" reports vacuous compliance. `ruleAppliesToCell` is the
// missing half of that partition; every row below also asserts that the cell
// raises no infraction, which is what makes the predicate necessary rather than
// derivable from `checkRulesForCell`.
describe("ruleAppliesToCell — does the rule reach this cell at all (AQU-2350)", () => {
  const cases: {
    name: string
    ruleId?: string
    check: TranslationRule["check"]
    source: string
    target: string
    applies: boolean
  }[] = [
    {
      name: "source-requires-target: source carries the term",
      check: { type: "source-requires-target", sourcePattern: "Christian", targetPattern: "Cristão" },
      source: "a Christian family", target: "uma família Cristão", applies: true,
    },
    {
      name: "source-requires-target: source never mentions the term",
      check: { type: "source-requires-target", sourcePattern: "Christian", targetPattern: "Cristão" },
      source: "Advent Season: What Is It", target: "Tempo do Advento: o que é", applies: false,
    },
    {
      name: "source-requires-target: case-insensitive by default",
      check: { type: "source-requires-target", sourcePattern: "Christian", targetPattern: "Cristão" },
      source: "a christian family", target: "uma família Cristão", applies: true,
    },
    {
      name: "source-requires-target: caseSensitive means the case must match",
      check: { type: "source-requires-target", sourcePattern: "Christian", targetPattern: "Cristão", caseSensitive: true },
      source: "a christian family", target: "uma família Cristão", applies: false,
    },
    {
      name: "source-requires-target: a term rule's \\p{L} pattern compiles under `u`",
      ruleId: "term:christian",
      check: { type: "source-requires-target", sourcePattern: "Christian\\p{L}*", targetPattern: "Cristão" },
      source: "Christians everywhere", target: "Cristão em toda parte", applies: true,
    },
    {
      name: "source-requires-target: an uncompilable pattern reaches nothing",
      check: { type: "source-requires-target", sourcePattern: "[unclosed", targetPattern: "x" },
      source: "[unclosed", target: "x", applies: false,
    },
    {
      name: "source-target-match: source carries the pattern",
      check: { type: "source-target-match", pattern: "\\d+" },
      source: "in 1995", target: "em 1995", applies: true,
    },
    {
      name: "source-target-match: source does not",
      check: { type: "source-target-match", pattern: "\\d+" },
      source: "in the spring", target: "na primavera", applies: false,
    },
    {
      name: "target-forbids without a source condition constrains every translated cell",
      check: { type: "target-forbids", targetPattern: "Allah" },
      source: "He went home", target: "Ele foi para casa", applies: true,
    },
    {
      name: "target-forbids with a source condition (AQU-1712) reaches only cells bearing the concept",
      ruleId: "term:god",
      check: { type: "target-forbids", targetPattern: "Allah", sourcePattern: "God" },
      source: "He went home", target: "Ele foi para casa", applies: false,
    },
    {
      name: "target-forbids with a source condition applies where the source bears it",
      ruleId: "term:god",
      check: { type: "target-forbids", targetPattern: "Allah", sourcePattern: "God" },
      source: "God saw", target: "Deus viu", applies: true,
    },
    {
      name: "builtin checks constrain every translated cell",
      check: { type: "builtin", checkId: "end-punctuation-mismatch" },
      source: "He went home.", target: "Ele foi para casa.", applies: true,
    },
  ]

  it.each(cases)("$name", ({ ruleId, check, source, target, applies }) => {
    const rule = makeRule({ id: ruleId ?? "r1", check })
    const cell = makeCell({ id: "c1", original: source, translated: target, status: "unvalidated" })
    expect(ruleAppliesToCell(rule, cell)).toBe(applies)
    // None of these rows is an infraction, which is exactly why the drawer
    // could not tell "satisfied" from "never reached" without this predicate.
    expect(checkRulesForCell(cell, "f1", [rule])).toEqual([])
  })

  it("does not flag an IDML forced line break as extra whitespace", () => {
    const html = `<p data-idml-version="2"><span data-idml-slot="0" data-idml-protected="slot">Hi</span><br data-idml-token="0" data-idml-token-kind="br" data-idml-protected="token" contenteditable="false"></p>`
    const rule = makeRule({ id: "builtin:double-space", check: { type: "builtin", checkId: "double-space" } })
    const cell = makeCell({
      id: "c1",
      original: "Hello",
      originalHtml: html,
      translated: "สวัสดี\n",
      translatedHtml: html.replace("Hi", "สวัสดี"),
      status: "validated",
    })
    expect(checkRulesForCell(cell, "f1", [rule])).toEqual([])
  })

  it("does not leave the cached /g regex advanced between cells", () => {
    const rule = makeRule({
      id: "term:christian",
      check: { type: "source-requires-target", sourcePattern: "Christian", targetPattern: "Cristão" },
    })
    const cell = makeCell({ id: "c1", original: "Christian", translated: "Cristão", status: "unvalidated" })
    expect(ruleAppliesToCell(rule, cell)).toBe(true)
    // A stale lastIndex would make the second scan start past the only match.
    expect(ruleAppliesToCell(rule, cell)).toBe(true)
  })
})
