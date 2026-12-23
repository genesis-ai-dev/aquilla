import type {
  ParallelPair,
  ScoreBreakdown,
  SpanAnomalyReport,
} from "@frontierrnd/translation-consistency"
import type {
  NatSpanFlag,
  NatSpanReport,
  NaturalnessBreakdown,
} from "@frontierrnd/translation-naturalness"
import type { HealthDisplaySpan } from "@/lib/richtext/rule-ranges"
import type { TFunction } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import type { CellIssueLine } from "@/lib/rules/cell-issue-summary"

export type FastIsoEngineVersion = "latest" | "2.1.0" | "1.2.0"

export const FASTISO_INDEX_CAP = 1000
export const FASTISO_MAX_LEXICAL_PAIRS = 12000
export const FASTISO_MIN_CORPUS_PAIRS = 8
export const FASTNAT_INDEX_CAP = 4000
export const FASTNAT_MIN_CORPUS_LINES = 8

/**
 * Per-cell breakdown rendered in the Cell Details -> Health tab and the HealthRibbon popover.
 * All scores are project-based estimates (0..98) derived from this project's own lines.
 */
export interface CellHealthBreakdown {
  overall?: number
  consistency?: number
  naturalness?: number
  signals: readonly CellIssueLine[]
  baseline: "validated" | "drafts"
  corpusCount: number
}

const ISO_LENS_HINT_KEYS = [
  "editor.health.hintOverallMatch",
  "editor.health.hintWordChoices",
  "editor.health.hintMissingOrExtra",
  "editor.health.hintPhraseOrder",
  "editor.health.hintNegation",
  "editor.health.hintRareWords",
  "editor.health.hintSpellingNumbers",
  "editor.health.hintLengthFlow",
  "editor.health.hintCrossCheck",
  "editor.health.hintWordFrequency",
] as const

const NAT_LENS_HINT_KEYS = [
  "editor.health.hintSpellingPatterns",
  "editor.health.hintUnusualWording",
  "editor.health.hintUnusualCombinations",
  "editor.health.hintSentenceStructure",
  "editor.health.hintPhrasingFlow",
  "editor.health.hintWordPairing",
  "editor.health.hintCharacterFlow",
] as const

/** Matches Rust `split_surface_spans` (`is_word_char` = L | M | N). */
const SURFACE_TOKEN_RE = /[\p{L}\p{M}\p{N}]+/gu

export interface SurfaceTokenSpan {
  index: number
  text: string
  start: number
  end: number
}

/** Extract surface token spans matching Rust `fast_iso_core::text::split_surface_spans`. */
export function extractSurfaceTokenSpans(text: string): SurfaceTokenSpan[] {
  const spans: SurfaceTokenSpan[] = []
  let index = 0
  for (const match of text.matchAll(SURFACE_TOKEN_RE)) {
    const start = match.index ?? 0
    const token = match[0]
    spans.push({ index, text: token, start, end: start + token.length })
    index += 1
  }
  return spans
}

/**
 * Convert a UTF-8 byte offset (as returned by Rust `fastnat-core` `byteStart`/`byteEnd`)
 * into an exact JavaScript UTF-16 code-unit index on `text`.
 */
export function utf8ByteOffsetToUtf16(text: string, byteOffset: number): number {
  if (byteOffset <= 0) return 0
  let bytes = 0
  let i = 0
  while (i < text.length && bytes < byteOffset) {
    const cp = text.codePointAt(i)!
    const byteLen = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4
    const utf16Len = cp > 0xffff ? 2 : 1
    if (bytes + byteLen > byteOffset) break
    bytes += byteLen
    i += utf16Len
  }
  return i
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x))
}

/**
 * Map a FastIso `ScoreBreakdown` onto Aquilla's 0..98 automatic health scale.
 * `100` is reserved for human-validated cells.
 */
export function breakdownToHealthScore(breakdown: ScoreBreakdown): number {
  const residual = Number.isFinite(breakdown.residual) ? breakdown.residual : 0

  if (typeof breakdown.conformalP === "number" && Number.isFinite(breakdown.conformalP)) {
    const p = clamp(breakdown.conformalP, 0.001, 1)
    const pScore = 100 * Math.pow(p, 0.35)
    const rScore = 100 * sigmoid((residual + 0.85) * 1.15)
    return Math.round(clamp(0.55 * pScore + 0.45 * rScore, 0, 98))
  }

  const v12Score = 100 * sigmoid((residual + 1.8) * 0.65)
  return Math.round(clamp(v12Score, 0, 98))
}

/**
 * Map a FastNat `NaturalnessBreakdown` onto Aquilla's 0..98 automatic health scale.
 * Combines conformal p-value against held-out natural lines with length-shrunk z-score `total`.
 */
export function naturalnessToHealthScore(breakdown: NaturalnessBreakdown): number {
  const total = Number.isFinite(breakdown.total) ? breakdown.total : 0
  const p = clamp(Number.isFinite(breakdown.conformalP) ? breakdown.conformalP : 0.5, 0.001, 1)
  const pScore = 100 * Math.pow(p, 0.35)
  const zScore = 100 * sigmoid((total + 0.9) * 1.1)
  return Math.round(clamp(0.55 * pScore + 0.45 * zScore, 0, 98))
}

/**
 * Combine vertical consistency (`FastIso v2.1`) and horizontal naturalness (`FastNat v1.0`)
 * into a single 0..98 automatic health score without washing out severe single-axis alarms.
 */
export function combineIsoNatHealth(args: {
  isoHealth?: number
  natHealth?: number
  isoConformalP?: number
  natConformalP?: number
}): number | undefined {
  const { isoHealth, natHealth, isoConformalP, natConformalP } = args
  if (isoHealth === undefined && natHealth === undefined) return undefined
  if (isoHealth === undefined) return natHealth
  if (natHealth === undefined) return isoHealth

  const weighted = 0.6 * isoHealth + 0.4 * natHealth
  const worst = Math.min(isoHealth, natHealth)
  const tailAlarm =
    (typeof isoConformalP === "number" && isoConformalP < 0.05) ||
    (typeof natConformalP === "number" && natConformalP < 0.05) ||
    worst < 40

  const combined = tailAlarm ? 0.55 * worst + 0.45 * weighted : weighted
  return Math.round(clamp(combined, 0, 98))
}

/** Translate internal engine reason strings into plain language for translators. */
function plainSpanReason(t: TFunction, reason: string | undefined): string {
  if (!reason) return t("editor.health.noteStandsOut")
  const lower = reason.toLowerCase()
  if (lower.includes("foreign script") || lower.includes("different script")) {
    return t("editor.health.noteForeignScript")
  }
  if (lower.includes("untranslated source")) {
    return t("editor.health.noteUntranslated")
  }
  if (lower.includes("number mismatch")) {
    return t("editor.health.noteNumberMismatch")
  }
  if (lower.includes("typo")) {
    const nearMatch = reason.match(/near\s+['"“]([^'"”]+)['"”]/i)
    return nearMatch ? t("editor.health.noteTypoFix", { fix: nearMatch[1] }) : t("editor.health.notePossibleTypo")
  }
  if (lower.includes("unsupported term")) {
    return t("editor.health.noteTermMismatch")
  }
  if (lower.includes("repeated phrase") || lower.includes("repeat")) {
    return t("editor.health.noteRepeated")
  }
  if (lower.includes("word sequence") || lower.includes("order") || lower.includes("calque")) {
    return t("editor.health.noteWordOrder")
  }
  if (lower.includes("spelling")) {
    return t("editor.health.noteSpelling")
  }
  return reason
}

interface CandidateSpan {
  start: number
  end: number
  kind: "anomaly" | "guessed"
  priority: number
  title: string
}

function resolveTokenSpan(
  tokens: readonly SurfaceTokenSpan[],
  targetText: string,
  tokenIndex: number,
  expectedToken: string,
): { start: number; end: number } | null {
  const direct = tokens[tokenIndex]
  if (direct) return { start: direct.start, end: direct.end }
  if (!expectedToken) return null
  const idx = targetText.indexOf(expectedToken)
  if (idx >= 0) return { start: idx, end: idx + expectedToken.length }
  return null
}

function resolveCandidateSpans(candidates: CandidateSpan[]): HealthDisplaySpan[] {
  if (candidates.length === 0) return []

  candidates.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.start - b.start ||
      (b.end - b.start) - (a.end - a.start),
  )

  const chosen: CandidateSpan[] = []
  for (const cand of candidates) {
    const exact = chosen.find((c) => c.start === cand.start && c.end === cand.end)
    if (exact) {
      if (!exact.title.toLowerCase().includes(cand.title.toLowerCase())) {
        exact.title = `${exact.title} · ${cand.title}`
      }
      continue
    }
    const overlaps = chosen.some((c) => cand.start < c.end && c.start < cand.end)
    if (!overlaps) {
      chosen.push(cand)
    }
  }

  chosen.sort((a, b) => a.start - b.start)
  return chosen.map(({ start, end, kind, title }) => ({ start, end, kind, title }))
}

function collectIsoCandidateSpans(
  t: TFunction,
  targetText: string,
  report: SpanAnomalyReport,
  opts: { minWorstSpanGain?: number; minSeamZ?: number } = {},
): CandidateSpan[] {
  if (!targetText.trim()) return []
  const minWorstSpanGain = opts.minWorstSpanGain ?? 0.45
  const minSeamZ = opts.minSeamZ ?? 2.8
  const tokens = extractSurfaceTokenSpans(targetText)
  if (tokens.length === 0) return []

  const candidates: CandidateSpan[] = []

  for (const flag of report.foreignTokens) {
    const tok = resolveTokenSpan(tokens, targetText, flag.tokenIndex, flag.token)
    if (!tok) continue
    candidates.push({
      start: tok.start,
      end: tok.end,
      kind: "anomaly",
      priority: 3.5,
      title: t("editor.health.wordNote", { word: flag.token, note: plainSpanReason(t, flag.reason) }),
    })
  }

  if (report.worstSpanIdx && report.worstSpanGain >= minWorstSpanGain) {
    const [a, b] = report.worstSpanIdx
    const first = tokens[a]
    const last = tokens[b - 1]
    if (first && last && last.end > first.start) {
      candidates.push({
        start: first.start,
        end: last.end,
        kind: "anomaly",
        priority: 2.2,
        title: t("editor.health.phraseStandsOut", { phrase: report.worstSpanText }),
      })
    }
  }

  for (const spike of report.seamSpikes) {
    if (spike.score < minSeamZ) continue
    const tok = resolveTokenSpan(tokens, targetText, spike.tokenIndex, spike.token)
    if (!tok) continue
    candidates.push({
      start: tok.start,
      end: tok.end,
      kind: "guessed",
      priority: 1.2,
      title: t("editor.health.wordNote", {
        word: spike.token,
        note: spike.reason ? plainSpanReason(t, spike.reason) : t("editor.health.notePhrasing"),
      }),
    })
  }

  return candidates
}

function natFlagMeta(t: TFunction, flag: NatSpanFlag): { kind: "anomaly" | "guessed"; priority: number; title: string } {
  const fix = flag.suggestedFix?.trim() ? flag.suggestedFix : undefined
  const title = (note: string) => t("editor.health.wordNote", { word: flag.token, note })
  switch (flag.kind) {
    case "typo_repair":
      return {
        kind: "anomaly",
        priority: 4.5,
        title: title(fix ? t("editor.health.noteTypoFix", { fix }) : t("editor.health.notePossibleTypo")),
      }
    case "script_alien":
      return {
        kind: "anomaly",
        priority: 4.0,
        title: title(t("editor.health.noteForeignScript")),
      }
    case "repeat_loop":
      return {
        kind: "anomaly",
        priority: 3.8,
        title: title(t("editor.health.noteRepeatedFix")),
      }
    case "swap_calque":
      return {
        kind: "guessed",
        priority: 2.6,
        title: title(t("editor.health.noteWordOrder")),
      }
    case "char_spike":
    default:
      return {
        kind: "guessed",
        priority: 1.8,
        title: title(t("editor.health.noteSpelling")),
      }
  }
}

function collectNatCandidateSpans(t: TFunction, targetText: string, report: NatSpanReport): CandidateSpan[] {
  if (!targetText.trim() || report.flags.length === 0) return []
  const tokens = extractSurfaceTokenSpans(targetText)
  const candidates: CandidateSpan[] = []

  for (const flag of report.flags) {
    let start = utf8ByteOffsetToUtf16(targetText, flag.byteStart)
    let end = utf8ByteOffsetToUtf16(targetText, flag.byteEnd)
    if (end <= start || end > targetText.length) {
      const fallback = resolveTokenSpan(tokens, targetText, flag.tokenIndex, flag.token)
      if (!fallback) continue
      start = fallback.start
      end = fallback.end
    }
    const meta = natFlagMeta(t, flag)
    candidates.push({
      start,
      end,
      kind: meta.kind,
      priority: meta.priority,
      title: meta.title,
    })
  }
  return candidates
}

/** Convert a FastIso `SpanAnomalyReport` into character-offset `HealthDisplaySpan`s. */
export function spanReportToHealthSpans(
  t: TFunction,
  targetText: string,
  report: SpanAnomalyReport,
  opts: {
    minWorstSpanGain?: number
    minSeamZ?: number
  } = {},
): HealthDisplaySpan[] {
  return resolveCandidateSpans(collectIsoCandidateSpans(t, targetText, report, opts))
}

/** Convert a FastNat `NatSpanReport` into character-offset `HealthDisplaySpan`s. */
export function natSpanReportToHealthSpans(
  t: TFunction,
  targetText: string,
  report: NatSpanReport,
): HealthDisplaySpan[] {
  return resolveCandidateSpans(collectNatCandidateSpans(t, targetText, report))
}

/**
 * Merge trust-calibrated sub-span reports from BOTH `FastIso v2.1` (project consistency)
 * and `FastNat v1.0` (project naturalness) into non-overlapping `HealthDisplaySpan`s.
 */
export function mergeDualSpanReports(
  t: TFunction,
  targetText: string,
  isoReport?: SpanAnomalyReport,
  natReport?: NatSpanReport,
): HealthDisplaySpan[] {
  const candidates: CandidateSpan[] = []
  if (isoReport) candidates.push(...collectIsoCandidateSpans(t, targetText, isoReport))
  if (natReport) candidates.push(...collectNatCandidateSpans(t, targetText, natReport))
  return resolveCandidateSpans(candidates)
}

function checkHints(t: TFunction, [first, second]: readonly MessageKey[]): string {
  return second
    ? t("editor.health.checkTwo", { first: t(first), second: t(second) })
    : t("editor.health.checkOne", { hint: t(first) })
}

/** Build plain-language detail lines (no internal ML jargon) for the Health tab and ribbon. */
export function extractPlainHealthSignals(t: TFunction, args: {
  isoBreakdown?: ScoreBreakdown
  isoSpanReport?: SpanAnomalyReport
  natBreakdown?: NaturalnessBreakdown
  natSpanReport?: NatSpanReport
}): CellIssueLine[] {
  const { isoBreakdown, isoSpanReport, natBreakdown, natSpanReport } = args
  const lines: CellIssueLine[] = []

  // 1. Actionable typo repairs & naturalness span flags first
  if (natSpanReport && natSpanReport.flags.length > 0) {
    const typos = natSpanReport.flags.filter((f) => f.kind === "typo_repair" && f.suggestedFix?.trim())
    if (typos.length > 0) {
      lines.push({
        ruleId: "fastnat:typos",
        name: t("editor.health.notePossibleTypo"),
        reason: typos.slice(0, 3).map((f) => `“${f.token}” → “${f.suggestedFix}”`).join(", "),
      })
    }
    const otherNat = natSpanReport.flags.filter((f) => !(f.kind === "typo_repair" && f.suggestedFix?.trim()))
    if (otherNat.length > 0) {
      lines.push({
        ruleId: "fastnat:spans",
        name: t("editor.health.signalWording"),
        reason: otherNat
          .slice(0, 3)
          .map((f) => t("editor.health.wordNoteInline", { word: f.token, note: plainSpanReason(t, f.reason) }))
          .join(", "),
      })
    }
  }

  // 2. Consistency span flags & missing project terms
  if (isoSpanReport) {
    if (isoSpanReport.foreignTokens.length > 0) {
      const toks = isoSpanReport.foreignTokens
        .slice(0, 3)
        .map((f) => t("editor.health.wordNoteInline", { word: f.token, note: plainSpanReason(t, f.reason) }))
        .join(", ")
      lines.push({
        ruleId: "fastiso:foreign",
        name: t("editor.health.signalWords"),
        reason: toks,
      })
    }
    if (isoSpanReport.missingTerms.length > 0) {
      const missing = isoSpanReport.missingTerms
        .slice(0, 3)
        .map((m) => (m.expectedTarget ? `${m.sourceTerm} → ${m.expectedTarget}` : m.sourceTerm))
        .join(", ")
      lines.push({
        ruleId: "fastiso:missing",
        name: t("editor.health.signalMissingTerm"),
        reason: missing,
      })
    }
    if (isoSpanReport.worstSpanIdx && isoSpanReport.worstSpanGain >= 0.45) {
      lines.push({
        ruleId: "fastiso:span",
        name: t("editor.health.signalPhrase"),
        reason: t("editor.health.phraseStandsOutShort", { phrase: isoSpanReport.worstSpanText }),
      })
    }
  }

  // 3. Plain-language lens hints only when a lens actually fired strongly and no specific span already explained it
  if (isoBreakdown?.lensZ && isoBreakdown.lensZ.length === ISO_LENS_HINT_KEYS.length) {
    const topIso = isoBreakdown.lensZ
      .map((z, i) => ({ hint: ISO_LENS_HINT_KEYS[i], z }))
      .filter((entry) => entry.z <= -1.6)
      .sort((a, b) => a.z - b.z)
      .slice(0, 2)
    if (topIso.length > 0) {
      lines.push({
        ruleId: "fastiso:focus",
        name: t("editor.health.signalConsistency"),
        reason: checkHints(t, topIso.map((a) => a.hint)),
      })
    }
  }

  if (natBreakdown?.lensZ && natBreakdown.lensZ.length === NAT_LENS_HINT_KEYS.length) {
    const topNat = natBreakdown.lensZ
      .map((z, i) => ({ hint: NAT_LENS_HINT_KEYS[i], z }))
      .filter((entry) => entry.z <= -1.7)
      .sort((a, b) => a.z - b.z)
      .slice(0, 2)
    if (topNat.length > 0) {
      lines.push({
        ruleId: "fastnat:focus",
        name: t("editor.health.signalNaturalness"),
        reason: checkHints(t, topNat.map((a) => a.hint)),
      })
    }
  }

  return lines
}

/**
 * Format project-based Consistency + Naturalness scores and plain-language findings
 * for the HealthRibbon popover.
 */
export function formatDualHealthIssueLines(t: TFunction, args: {
  isoBreakdown?: ScoreBreakdown
  isoSpanReport?: SpanAnomalyReport
  natBreakdown?: NaturalnessBreakdown
  natSpanReport?: NatSpanReport
}): CellIssueLine[] {
  const { isoBreakdown, isoSpanReport, natBreakdown, natSpanReport } = args
  const lines: CellIssueLine[] = []

  const consistency = isoBreakdown ? breakdownToHealthScore(isoBreakdown) : undefined
  const naturalness = natBreakdown ? naturalnessToHealthScore(natBreakdown) : undefined

  if (consistency !== undefined) {
    lines.push({
      ruleId: "fastiso:summary",
      name: t("editor.health.consistencyLabel"),
      reason: `${consistency}%`,
    })
  }
  if (naturalness !== undefined) {
    lines.push({
      ruleId: "fastnat:summary",
      name: t("editor.health.naturalnessLabel"),
      reason: `${naturalness}%`,
    })
  }

  lines.push(...extractPlainHealthSignals(t, { isoBreakdown, isoSpanReport, natBreakdown, natSpanReport }))
  return lines
}

/** Build the structured `CellHealthBreakdown` shown inside the Cell Details → Health tab. */
export function buildCellHealthBreakdown(t: TFunction, args: {
  overall?: number
  isoBreakdown?: ScoreBreakdown
  isoSpanReport?: SpanAnomalyReport
  natBreakdown?: NaturalnessBreakdown
  natSpanReport?: NatSpanReport
  baseline: "validated" | "drafts"
  corpusCount: number
}): CellHealthBreakdown {
  const consistency = args.isoBreakdown ? breakdownToHealthScore(args.isoBreakdown) : undefined
  const naturalness = args.natBreakdown ? naturalnessToHealthScore(args.natBreakdown) : undefined
  return {
    overall: args.overall,
    consistency,
    naturalness,
    signals: extractPlainHealthSignals(t, {
      isoBreakdown: args.isoBreakdown,
      isoSpanReport: args.isoSpanReport,
      natBreakdown: args.natBreakdown,
      natSpanReport: args.natSpanReport,
    }),
    baseline: args.baseline,
    corpusCount: args.corpusCount,
  }
}

/**
 * Evenly stride-sample `pairs` down to `maxPairs` so FastIso's IBM1 aligner and
 * 1000-cell echo index see a representative spread across the entire corpus.
 */
export function selectRepresentativePairs(
  pairs: readonly ParallelPair[],
  maxPairs = FASTISO_MAX_LEXICAL_PAIRS,
): ParallelPair[] {
  const clean: ParallelPair[] = []
  for (const pair of pairs) {
    const source = pair.source.trim()
    const target = pair.target.trim()
    if (!source || !target) continue
    clean.push({ source, target })
  }
  if (clean.length <= maxPairs) return clean

  const out: ParallelPair[] = []
  const step = clean.length / maxPairs
  for (let i = 0; i < maxPairs; i++) {
    out.push(clean[Math.min(clean.length - 1, Math.floor(i * step))])
  }
  return out
}

/** Evenly stride-sample monolingual target lines for FastNat fitting. */
export function selectRepresentativeTexts(
  texts: readonly string[],
  maxLines = FASTNAT_INDEX_CAP,
): string[] {
  const clean: string[] = []
  for (const raw of texts) {
    const trimmed = raw.trim()
    if (trimmed) clean.push(trimmed)
  }
  if (clean.length <= maxLines) return clean

  const out: string[] = []
  const step = clean.length / maxLines
  for (let i = 0; i < maxLines; i++) {
    out.push(clean[Math.min(clean.length - 1, Math.floor(i * step))])
  }
  return out
}

/** Fast deterministic FNV-1a fingerprint for caching fitted indexes by corpus content. */
export function fingerprintPairs(pairs: readonly ParallelPair[]): string {
  let h1 = 2166136261
  let h2 = 2166136261
  const stride = Math.max(1, Math.floor(pairs.length / 256))
  for (let i = 0; i < pairs.length; i += stride) {
    const s = pairs[i].source
    const t = pairs[i].target
    for (let j = 0; j < s.length && j < 48; j++) {
      h1 ^= s.charCodeAt(j)
      h1 = Math.imul(h1, 16777619)
    }
    for (let j = 0; j < t.length && j < 48; j++) {
      h2 ^= t.charCodeAt(j)
      h2 = Math.imul(h2, 16777619)
    }
  }
  return `${pairs.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`
}

/** Fast deterministic FNV-1a fingerprint for caching FastNat monolingual indexes. */
export function fingerprintTexts(texts: readonly string[]): string {
  let h = 2166136261
  const stride = Math.max(1, Math.floor(texts.length / 256))
  for (let i = 0; i < texts.length; i += stride) {
    const t = texts[i]
    for (let j = 0; j < t.length && j < 64; j++) {
      h ^= t.charCodeAt(j)
      h = Math.imul(h, 16777619)
    }
  }
  return `${texts.length}:${(h >>> 0).toString(36)}`
}
