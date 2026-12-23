import { describe, expect, it } from "vitest"
import {
  createScorer as createIsoScorer,
  type ParallelPair,
  type ScoreBreakdown,
  type SpanAnomalyReport,
} from "@frontierrnd/translation-consistency"
import {
  createScorer as createNatScorer,
  type NatSpanReport,
} from "@frontierrnd/translation-naturalness"
import {
  breakdownToHealthScore,
  combineIsoNatHealth,
  extractSurfaceTokenSpans,
  FASTISO_INDEX_CAP,
  formatDualHealthIssueLines,
  mergeDualSpanReports,
  natSpanReportToHealthSpans,
  naturalnessToHealthScore,
  selectRepresentativePairs,
  spanReportToHealthSpans,
  utf8ByteOffsetToUtf16,
} from "./fastiso-mapping"
import { t } from "@/lib/i18n/standalone"
import { selectSpreadFiles } from "./fastiso-corpus"
import type { FileSummary } from "@/lib/sync/cells-read-types"

function syntheticPairs(count: number): ParallelPair[] {
  const templates: ParallelPair[] = [
    { source: "In the beginning God created the heavens and the earth", target: "En el principio Dios creó los cielos y la tierra" },
    { source: "And God said let there be light and there was light", target: "Y dijo Dios sea la luz y fue la luz" },
    { source: "God saw that the light was good and separated the light from the darkness", target: "Y vio Dios que la luz era buena y separó Dios la luz de las tinieblas" },
    { source: "God called the light day and the darkness he called night", target: "Y llamó Dios a la luz día y a las tinieblas llamó noche" },
    { source: "And there was evening and there was morning the first day", target: "Y fue la tarde y la mañana un día" },
    { source: "Then God said let the waters under the heavens be gathered together", target: "Dijo también Dios júntense las aguas que están debajo de los cielos" },
    { source: "Let the earth sprout vegetation plants yielding seed and fruit trees", target: "Produzca la tierra hierba verde hierba que dé semilla árbol de fruto" },
    { source: "And God made the two great lights to rule the day and the night", target: "E hizo Dios las dos grandes lumbreras para señorear en el día y en la noche" },
  ]
  const out: ParallelPair[] = []
  for (let i = 0; i < count; i++) {
    const base = templates[i % templates.length]
    out.push({
      source: `${base.source} chapter ${i + 1}`,
      target: `${base.target} capítulo ${i + 1}`,
    })
  }
  return out
}

describe("fastiso-mapping (FastIso v2.1 + FastNat v1.0)", () => {
  it("runs real FastIso v2.1 and FastNat v1.0 WASM scorers and span localizers end-to-end", async () => {
    const pairs = syntheticPairs(40)

    const isoScorer = await createIsoScorer(pairs, { version: "2.1.0", indexCap: FASTISO_INDEX_CAP })
    const natScorer = await createNatScorer(pairs.map((p) => p.target))
    try {
      expect(isoScorer.engineVersion).toBe("2.1.0")
      expect(natScorer.engineVersion).toBe("1.0.0")

      const src = "And God said let there be light and there was light chapter 5"
      const cleanTgt = "Y dijo Dios sea la luz y fue la luz capítulo 5"
      const brokenTgt = "Y dijo Dios sea la luz luz luz y pircnipio 999999 capítulo 5"

      const isoGood = isoScorer.score(src, cleanTgt)
      const isoBad = isoScorer.score(src, brokenTgt)
      const natGood = natScorer.score(cleanTgt)
      const natBad = natScorer.score(brokenTgt)

      const goodCombined = combineIsoNatHealth({
        isoHealth: breakdownToHealthScore(isoGood),
        natHealth: naturalnessToHealthScore(natGood),
        isoConformalP: isoGood.conformalP,
        natConformalP: natGood.conformalP,
      })!
      const badCombined = combineIsoNatHealth({
        isoHealth: breakdownToHealthScore(isoBad),
        natHealth: naturalnessToHealthScore(natBad),
        isoConformalP: isoBad.conformalP,
        natConformalP: natBad.conformalP,
      })!

      expect(goodCombined).toBeLessThanOrEqual(98)
      expect(badCombined).toBeLessThan(goodCombined)

      const isoSpan = isoScorer.localizeSpans(src, brokenTgt, 2)
      const natSpan = natScorer.localizeSpans(brokenTgt)
      const mergedSpans = mergeDualSpanReports(t, brokenTgt, isoSpan, natSpan)
      expect(mergedSpans.length).toBeGreaterThan(0)
      for (const span of mergedSpans) {
        expect(span.start).toBeGreaterThanOrEqual(0)
        expect(span.end).toBeGreaterThan(span.start)
        expect(span.end).toBeLessThanOrEqual(brokenTgt.length)
      }

      const lines = formatDualHealthIssueLines(t, {
        isoBreakdown: isoBad,
        isoSpanReport: isoSpan,
        natBreakdown: natBad,
        natSpanReport: natSpan,
      })
      expect(lines.some((l) => l.name === "Project consistency")).toBe(true)
      expect(lines.some((l) => l.name === "Project naturalness")).toBe(true)

      const passage = natScorer.scorePassage([cleanTgt, brokenTgt, cleanTgt])
      expect(passage.lineCount).toBe(3)
    } finally {
      isoScorer.dispose()
      natScorer.dispose()
    }
  })

  it("converts UTF-8 byte offsets to exact UTF-16 string indices across scripts", () => {
    const text = "Εν αρχή בְּרֵאשִׁית creó 42 🙌 tierra"
    const encoder = new TextEncoder()
    const targetWord = "tierra"
    const utf16Start = text.indexOf(targetWord)
    const byteStart = encoder.encode(text.slice(0, utf16Start)).length
    const byteEnd = byteStart + encoder.encode(targetWord).length

    expect(utf8ByteOffsetToUtf16(text, byteStart)).toBe(utf16Start)
    expect(utf8ByteOffsetToUtf16(text, byteEnd)).toBe(utf16Start + targetWord.length)

    const report: NatSpanReport = {
      engineVersion: "1.0.0",
      baseScore: -1.8,
      conformalP: 0.04,
      flags: [
        {
          kind: "typo_repair",
          token: targetWord,
          tokenIndex: 4,
          byteStart,
          byteEnd,
          score: 3.1,
          reason: "likely interior typo",
          suggestedFix: "tierra!",
        },
      ],
    }
    const spans = natSpanReportToHealthSpans(t, text, report)
    expect(spans).toHaveLength(1)
    expect(text.slice(spans[0].start, spans[0].end)).toBe(targetWord)
    expect(spans[0].kind).toBe("anomaly")
    expect(spans[0].title).toContain("try “tierra!”")
  })

  it("merges identical FastIso and FastNat span flags without losing typo fix suggestions", () => {
    const text = "En el pircnipio Dios creó la tierra"
    const startUtf16 = text.indexOf("pircnipio")
    const endUtf16 = startUtf16 + "pircnipio".length
    const enc = new TextEncoder()
    const byteStart = enc.encode(text.slice(0, startUtf16)).length
    const byteEnd = enc.encode(text.slice(0, endUtf16)).length

    const isoReport: SpanAnomalyReport = {
      engineVersion: "2.1.0",
      baseScore: -1.9,
      worstSpanIdx: [2, 3],
      worstSpanText: "pircnipio",
      worstSpanGain: 1.1,
      maskedTemplate: "En el [MASK] Dios creó la tierra",
      safeMaskedTemplate: "En el [MASK] Dios creó la tierra",
      missingTerms: [],
      foreignTokens: [{ tokenIndex: 2, token: "pircnipio", score: 0.9, reason: "likely typo" }],
      seamSpikes: [],
    }
    const natReport: NatSpanReport = {
      engineVersion: "1.0.0",
      baseScore: -2.1,
      conformalP: 0.02,
      flags: [
        {
          kind: "typo_repair",
          token: "pircnipio",
          tokenIndex: 2,
          byteStart,
          byteEnd,
          score: 2.8,
          reason: "likely interior typo",
          suggestedFix: "principio",
        },
      ],
    }

    const spans = mergeDualSpanReports(t, text, isoReport, natReport)
    expect(spans).toHaveLength(1)
    expect(text.slice(spans[0].start, spans[0].end)).toBe("pircnipio")
    expect(spans[0].title).toContain("principio")
    expect(spans[0].title).not.toContain("[Iso]")
    expect(spans[0].title).not.toContain("[Nat]")
  })

  it("pulls combined Iso+Nat health down when either axis fires a tail alarm", () => {
    const balanced = combineIsoNatHealth({ isoHealth: 85, natHealth: 82, isoConformalP: 0.6, natConformalP: 0.5 })
    const fluentHallucination = combineIsoNatHealth({ isoHealth: 20, natHealth: 92, isoConformalP: 0.01, natConformalP: 0.7 })
    const awkwardCalque = combineIsoNatHealth({ isoHealth: 88, natHealth: 22, isoConformalP: 0.6, natConformalP: 0.01 })

    expect(balanced).toBeGreaterThan(80)
    expect(fluentHallucination).toBeLessThan(38)
    expect(awkwardCalque).toBeLessThan(44)
  })

  it("extracts Unicode surface spans and preserves v1.2/v2.1 score monotonicity and spread sampling", () => {
    const text = "«Dios» creó 42 árboles, y dijo: ¡amén!"
    const tokens = extractSurfaceTokenSpans(text)
    expect(tokens.map((t) => t.text)).toEqual(["Dios", "creó", "42", "árboles", "y", "dijo", "amén"])

    const makeBd = (residual: number, conformalP?: number): ScoreBreakdown => ({
      engineVersion: conformalP !== undefined ? "2.1.0" : "1.2.0",
      total: residual,
      residual,
      isoProfile: 0,
      bidiEcho: 0,
      lexicalCons: 0,
      entityGuard: 0,
      halfOrder: 0,
      infoMass: 0,
      fluencyFloor: 0,
      clonePenalty: 0,
      repPenalty: 0,
      sourceMaxIdf: 1,
      diagnostics: [],
      ...(conformalP !== undefined ? { conformalP } : {}),
    })
    expect(breakdownToHealthScore(makeBd(1.5, 0.99))).toBeLessThanOrEqual(98)
    expect(breakdownToHealthScore(makeBd(-2.5, 0.02))).toBeLessThan(35)

    const pairs = Array.from({ length: 100 }, (_, i) => ({ source: `s${i}`, target: `t${i}` }))
    expect(selectRepresentativePairs(pairs, 10)).toHaveLength(10)

    const files: FileSummary[] = Array.from({ length: 10 }, (_, i) => ({
      fileId: `f-${i}`,
      projectId: "p1",
      name: `book-${String(i).padStart(2, "0")}.codex`,
      fileType: "codex",
      declaredSourceLanguage: "en",
      declaredTargetLanguage: "es",
      cellCount: 100,
      approvedCount: i % 2 === 0 ? 50 : 0,
      filledCount: 80,
      wordCount: 500,
      lastEditAt: 1000,
    }))
    expect(selectSpreadFiles(files, 3).map((f) => f.fileId)).toEqual(["f-0", "f-2", "f-6"])

    const fallbackSpans = spanReportToHealthSpans(t, "En el principio banana", {
      engineVersion: "2.1.0",
      baseScore: -1.5,
      worstSpanIdx: [3, 4],
      worstSpanText: "banana",
      worstSpanGain: 0.9,
      maskedTemplate: "",
      safeMaskedTemplate: null,
      missingTerms: [],
      foreignTokens: [],
      seamSpikes: [],
    })
    expect(fallbackSpans).toHaveLength(1)
  })
})
