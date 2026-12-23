// pipeline — one graph instance: run ONE SPAN end to end (construe loop →
// summarize → persist → draft → lint → support → route → verifiers → quorum →
// one redraft → stage → report).
//
// This function is PURE composition: every side effect (persisting the brief,
// linting, staging, neighbor-brief reads) arrives as an injected callback,
// and the model is behind LlmCall — so the whole graph unit-tests with a
// scripted mock and serializable values on every edge. The Workflows runtime
// (slice D) wraps each phase in step.do(); nothing here knows about it.
//
// Budget is threaded through every model call. On exhaustion the report marks
// the span incomplete and NAMES the dropped work — no silent truncation.

import { statusOf, type CellPair } from "../agent/tools/select-cells"
import { construeScene, type ClosureContext, type ClosureResult } from "./closure"
import { performSpan, type ExamplePair, type PerformSpanResult } from "./draft"
import { classifyRisk } from "./router"
import { termGuidanceForSpan, type Concept } from "./project-context"
import { checkSpanBible, newBibleMetrics, recordBible, type SpanBible } from "./bible-span"
import { repairExpectations, type RepairCell } from "./bible-repair"
import type { LanguageProfile } from "../../../../db/shared/language-profile"
import { encodeBibleParams } from "../../../../db/shared/bible-checks/params"
import type { TermMatchingSettings } from "../../../../src/lib/terminology/model"
import { analyzeSupport, confirmSupport, toSupportSignal, type SupportCorpus, type SupportSignal } from "./support"
import { summarizeConstrual, renderConstrualL2 } from "./summarize"
import { tallyVotes } from "./quorum"
import { cellFindings } from "./findings"
import { verifySpan } from "./verify"
import type { LintRule } from "../agent/lint"
import type { KnowledgeHint } from "../../../../db/shared/prompt-blocks"
import {
  createRunBudget,
  type Construal,
  type LintFlag,
  type LlmCall,
  type RunBudget,
  type SceneBriefDraft,
  type Scope,
  type SkippedCell,
  type SpanDraft,
  type SpanPhase,
  type SpanReport,
  type SpanSeed,
  type StagedOutcome,
  type VerifierKey,
  type Vote,
} from "./types"

/** Retrieval target for few-shot examples (draft tool's EXAMPLES_N). */
export const EXAMPLES_TARGET = 10
const PRECEDING_CONTEXT = 5
/** Barrier at quorum: minimum successful verifier votes with the full panel. */
const MIN_PANEL_SUCCESS = 2

export interface RunSpanDeps {
  seed: SpanSeed
  scope: Scope
  /** The whole file's pairs in display order. */
  pairs: CellPair[]
  /** Cells already carrying a live proposal from another run. Recovery may
   * fill their siblings but cannot supersede these before human review. */
  excludedCellIds?: ReadonlySet<string>
  /** Closure context beyond the raw pairs. */
  neighborBriefs: ClosureContext["neighborBriefs"]
  layerAbove: ClosureContext["layerAbove"]
  examples: ExamplePair[]
  /** AQU-2342: the project's resolved translation instructions. */
  translationInstructions?: string
  /** Active key-term concepts for the project (scoped to the span in here). */
  concepts?: Concept[]
  /** AQU-1691 Language profile — data behind Checks; its filled slots join the
   *  checks hint (AQU-2342). The decision log reaches the performer through
   *  the instructions, not here. */
  languageProfile?: LanguageProfile
  /** AQU-2342: the style-rule instructions in force for this span. */
  styleInstructions?: string[]
  /** AQU-2022: passages of the project's uploaded documents for this span. */
  knowledge?: readonly KnowledgeHint[]
  /** The project's affix inventory, so terms are found as the editor finds them. */
  termMatching?: TermMatchingSettings
  /** AQU-1690: Bible data for this span, when autopilot uses it. */
  bible?: SpanBible
  steeringDirections?: string[]
  rules?: LintRule[]
  sourceLanguage?: string
  targetLanguage?: string
  priorConstrual?: Construal
  llm: LlmCall
  budget?: RunBudget
  // ── Injected side effects ──
  /** Upsert the scene brief row (proposed); returns the sceneBriefId. */
  persistBrief: (brief: SceneBriefDraft) => Promise<string>
  /** Deterministic project-rule lint over the drafted cells (wraps lintDraft). */
  lint: (draft: SpanDraft) => Promise<LintFlag[]>
  /** Stage accepted commits through the emit-stage perimeter. */
  stage: (draft: SpanDraft) => Promise<StagedOutcome>
  /** Live progress only (fire-and-forget). Never awaited, never a control
   *  signal — a throwing reporter must not fail the span. */
  onPhase?: (phase: SpanPhase) => void
}

export function spanPairs(seed: SpanSeed, pairs: CellPair[]): CellPair[] {
  const start = pairs.findIndex((p) => p.cellId === seed.startCellId)
  const end = pairs.findIndex((p) => p.cellId === seed.endCellId)
  if (start === -1 || end === -1 || end < start) return []
  return pairs.slice(start, end + 1)
}

function precedingValidated(seed: SpanSeed, pairs: CellPair[]): CellPair[] {
  const start = pairs.findIndex((p) => p.cellId === seed.startCellId)
  const out: CellPair[] = []
  for (let i = start - 1; i >= 0 && out.length < PRECEDING_CONTEXT; i--) {
    if (pairs[i].validated && pairs[i].target.trim()) out.unshift(pairs[i])
  }
  return out
}

interface VerifyPhaseResult {
  votes: Vote[]
  failed: { verifier: VerifierKey; error: string }[]
  /** Barrier verdict: mandatory ambiguity vote present + min_success met. */
  barrierMet: boolean
}

/**
 * Run the verifier set with the barrier's retry-once-on-failure policy.
 *
 * The stances are `independent: true` in the graph spec — they share no state
 * and never read each other's votes — so they dispatch CONCURRENTLY. On a
 * three-stance panel that turns three serial deep/mid round-trips into one,
 * which is the single largest latency term in a high-risk span.
 *
 * Budget stays exact under concurrency without extra machinery: `chargeBudget`
 * is synchronous (no await between reading and writing the counters), so on
 * JS's single thread each charge is atomic and the cap cannot be overshot.
 * Charges land in dispatch order, exactly as they did serially.
 */
async function runVerifiers(
  verifiers: VerifierKey[],
  deps: RunSpanDeps,
  brief: { spanId: string; l1Summary: string; ambiguityRegister: SceneBriefDraft["ambiguityRegister"] },
  draft: SpanDraft,
  pairs: CellPair[],
  budget: RunBudget,
): Promise<VerifyPhaseResult> {
  const settled = await Promise.all(
    verifiers.map(async (key) => {
      const args = {
        sceneBrief: brief,
        draft,
        pairs,
        ...(deps.bible ? { facts: deps.bible.draftFacts } : {}),
        llm: deps.llm,
        budget,
      }
      let result = await verifySpan(key, args)
      // Barrier on_partial: retry, retries: 1.
      if (!result.ok) result = await verifySpan(key, args)
      return { key, result }
    }),
  )

  const votes: Vote[] = []
  const failed: { verifier: VerifierKey; error: string }[] = []
  for (const { key, result } of settled) {
    if (result.ok) votes.push(result.vote)
    else failed.push({ verifier: key, error: result.error })
  }
  const hasAmbiguity = votes.some((v) => v.verifier === "ambiguity")
  const minSuccess = verifiers.length >= 3 ? MIN_PANEL_SUCCESS : 1
  return { votes, failed, barrierMet: hasAmbiguity && votes.length >= minSuccess }
}

export async function runSpan(deps: RunSpanDeps): Promise<SpanReport> {
  const budget = deps.budget ?? createRunBudget()
  const skipped: SkippedCell[] = []
  const notes: string[] = []
  const incompleteReasons: string[] = []
  let decisionRequired: SpanReport["decisionRequired"]
  // AQU-1690 metrics, reported per span.
  let closureInfo: SpanReport["closure"] = undefined
  const bibleMetrics = newBibleMetrics()
  /** Progress is decoration: a broken reporter must never fail a span. */
  const phase = (p: SpanPhase): void => {
    try {
      deps.onPhase?.(p)
    } catch {
      /* ignore */
    }
  }

  const report = (cellsStaged: string[], ambiguities: number): SpanReport => ({
    spanId: deps.seed.id,
    fileId: deps.scope.fileId,
    cellsStaged,
    cellsSkipped: skipped,
    ambiguities,
    incomplete: incompleteReasons.length > 0,
    incompleteReasons,
    ...(decisionRequired ? { decisionRequired } : {}),
    notes,
    unitsUsed: budget.unitsUsed,
    callsUsed: budget.callsUsed,
    ...(closureInfo ? { closure: closureInfo } : {}),
    ...(deps.bible ? { bible: bibleMetrics } : {}),
  })

  const inSpan = spanPairs(deps.seed, deps.pairs)
  const work = inSpan.filter(
    (p) => statusOf(p) === "untranslated" && !deps.excludedCellIds?.has(p.cellId),
  )
  if (work.length === 0) {
    notes.push("no untranslated cells in span")
    return report([], 0)
  }

  // ── scene_closure loop (construe ⇄ expand_window, register at exit) ──
  phase("reading")
  const context: ClosureContext = {
    orderedPairs: deps.pairs,
    neighborBriefs: deps.neighborBriefs,
    layerAbove: deps.layerAbove,
    ...(deps.bible ? { facts: deps.bible.construeFacts } : {}),
  }
  const closure: ClosureResult = await construeScene({
    seed: deps.seed,
    llm: deps.llm,
    budget,
    context,
    ...(deps.priorConstrual ? { priorConstrual: deps.priorConstrual } : {}),
    ...(deps.steeringDirections ? { steeringDirections: deps.steeringDirections } : {}),
  })
  closureInfo = { rounds: closure.rounds, exit: closure.exit }
  if (!closure.closed) {
    // Budget/iteration exhaustion — the OTHER exit. Drafting from an
    // unconverged construal would ship confident nonsense; every cell is
    // named as dropped instead.
    incompleteReasons.push(`scene construal did not close (exit: ${closure.exit}, ${closure.rounds} rounds)`)
    for (const p of work) skipped.push({ cellId: p.cellId, reason: `construal incomplete (${closure.exit})` })
    const questions = closure.construal.openQuestions
      .map((question) => question.trim())
      .filter(Boolean)
      .slice(0, 3)
    decisionRequired = {
      reason: questions.length > 0
        ? `Autopilot needs context before it can safely translate this passage: ${questions.join(" ")}`
        : "Autopilot could not safely determine the passage context. Clarify who is speaking, the intended situation, or the translation direction that should govern this passage.",
      cellIds: work.map((pair) => pair.cellId),
    }
    return report([], 0)
  }

  // ── summarize → persist ──
  const summary = await summarizeConstrual({ construal: closure.construal, llm: deps.llm, budget })
  if (summary.fallback) notes.push("L1 summary fell back to truncated L2 (summarize unavailable)")
  const briefDraft: SceneBriefDraft = {
    spanId: deps.seed.id,
    startCellId: deps.seed.startCellId,
    endCellId: deps.seed.endCellId,
    l2Construal: renderConstrualL2(closure.construal),
    l1Summary: summary.l1Summary,
    ambiguityRegister: closure.register,
    provenance: {
      closureRounds: closure.rounds,
      closureExit: closure.exit,
      windowCellIds: closure.window.cellIds,
    },
  }
  const sceneBriefId = await deps.persistBrief(briefDraft)
  const brief = {
    id: sceneBriefId,
    spanId: deps.seed.id,
    l1Summary: briefDraft.l1Summary,
    ambiguityRegister: briefDraft.ambiguityRegister,
  }

  // ── draft → lint → route → verify → quorum, then ONE redraft pass ──
  const exampleCoverage = Math.min(
    deps.examples.filter((e) => e.validated).length / EXAMPLES_TARGET,
    1,
  )
  const accepted: { cellId: string; text: string; findings: string[]; values?: Record<string, string> }[] = []
  const ambiguityCount = briefDraft.ambiguityRegister.length
  let attemptPairs = work
  let carriedConstraints: { cellId: string; constraints: string[] }[] = []
  let stagePromptVersion = ""
  // AQU-1690: cells the panel accepted whose only problem is a Bible data
  // expectation. Attempt 2 gives them the cheap repair (bible-repair.ts).
  let repairCells: RepairCell[] = []

  // Key terms are scoped to the SPAN, not the project: a 900-entry termbase in
  // the prompt buries the eight entries that matter for this passage. Computed
  // once from the span's source text, before the redraft loop.
  const spanTerms = deps.concepts
    ? termGuidanceForSpan(deps.concepts, inSpan.map((p) => p.source), deps.termMatching)
    : []

  // The evidence the draft prompt carries, as the support check will see it.
  // Hoisted: it is the same on both attempts, and building it per attempt
  // would re-walk the file for no benefit.
  const preceding = precedingValidated(deps.seed, deps.pairs)
  const supportCorpus: SupportCorpus = {
    targets: [...deps.examples.map((e) => e.target), ...preceding.map((p) => p.target)],
    sources: [...deps.examples.map((e) => e.source), ...inSpan.map((p) => p.source)],
  }
  const sourcesByCellId = new Map(deps.pairs.map((p) => [p.cellId, p.source]))

  const draftCells = (pairs: CellPair[], constraints: { cellId: string; constraints: string[] }[]) =>
    performSpan({
      sceneBrief: brief,
      pairs,
      examples: deps.examples,
      precedingValidated: preceding,
      ...(deps.steeringDirections ? { steeringDirections: deps.steeringDirections } : {}),
      ...(deps.translationInstructions ? { translationInstructions: deps.translationInstructions } : {}),
      ...(spanTerms.length > 0 ? { terms: spanTerms } : {}),
      ...(deps.languageProfile ? { languageProfile: deps.languageProfile } : {}),
      ...(deps.styleInstructions?.length ? { styleInstructions: deps.styleInstructions } : {}),
      ...(deps.knowledge?.length ? { knowledge: deps.knowledge } : {}),
      ...(deps.rules ? { rules: deps.rules } : {}),
      ...(constraints.length > 0 ? { constraints } : {}),
      ...(deps.bible ? { facts: deps.bible.draftFacts } : {}),
      ...(deps.sourceLanguage ? { sourceLanguage: deps.sourceLanguage } : {}),
      ...(deps.targetLanguage ? { targetLanguage: deps.targetLanguage } : {}),
      llm: deps.llm,
      budget,
    })

  for (let attempt = 1; attempt <= 2; attempt++) {
    if (repairCells.length > 0 && deps.bible) {
      // Attempt 2's cheap path for expectation-only failures: a mid-tier
      // redraft and a re-check by code and Jev, no deep panel.
      phase("drafting")
      const repaired = await repairExpectations(repairCells, { pairs: deps.pairs, bible: deps.bible, draft: draftCells, lint: deps.lint })
      accepted.push(...repaired.accepted)
      notes.push(...repaired.notes)
      recordBible(bibleMetrics, repaired.flags, repaired.judged)
      bibleMetrics.repaired += repairCells.length
      if (repaired.promptVersion) stagePromptVersion = repaired.promptVersion
      repairCells = []
    }
    if (attemptPairs.length === 0) break
    phase("drafting")
    const drafted: PerformSpanResult = await draftCells(attemptPairs, carriedConstraints)
    if (!drafted.ok) {
      incompleteReasons.push(`draft attempt ${attempt} failed: ${drafted.error}`)
      for (const p of attemptPairs) skipped.push({ cellId: p.cellId, reason: `draft failed (${drafted.error})` })
      break
    }
    stagePromptVersion = drafted.draft.promptVersion
    for (const cellId of drafted.missedCellIds) {
      skipped.push({ cellId, reason: `no draft returned (attempt ${attempt})` })
    }
    if (drafted.draft.cells.length === 0) break

    phase("checking")
    const flags = await deps.lint(drafted.draft)
    // AQU-1690 judgeExpectations: the Bible data questions code cannot settle,
    // one batched Jev call for the span. Shadow answers are only recorded.
    const bibleCheck = await checkSpanBible(deps.bible, drafted.draft, flags)
    recordBible(bibleMetrics, flags, bibleCheck.judged)

    // Support: code first (free), the fast model only on what code flagged.
    // Both tiers are reported — a routing decision nobody can inspect is a
    // routing decision nobody can fix.
    const support = analyzeSupport(drafted.draft, supportCorpus)
    let supportSignal: SupportSignal | undefined
    if (!support.applicable) {
      // Corpus-derived, so identical on a redraft — report it once.
      if (attempt === 1) notes.push(`support check abstained: ${support.abstainReason ?? "corpus too thin"}`)
    } else {
      const confirmation = await confirmSupport({
        draft: drafted.draft,
        support,
        sourcesByCellId,
        ...(deps.targetLanguage ? { targetLanguage: deps.targetLanguage } : {}),
        llm: deps.llm,
        budget,
      })
      supportSignal = toSupportSignal(support, confirmation)
      if (support.suspect.length > 0) {
        notes.push(
          `support: ${support.suspect.length} cell(s) flagged in code, ${confirmation.riskyCellIds.length} confirmed risky` +
            (confirmation.confirmed ? "" : ` (confirmation unavailable: ${confirmation.error ?? "unknown"} — all flagged cells escalated)`),
        )
      }
    }

    const risk = classifyRisk(
      drafted.draft,
      flags,
      brief.ambiguityRegister,
      exampleCoverage,
      { rounds: closure.rounds, exit: closure.exit },
      supportSignal,
    )
    const verified = await runVerifiers(risk.verifiers, deps, brief, drafted.draft, attemptPairs, budget)
    for (const f of verified.failed) {
      notes.push(`verifier ${f.verifier} failed after retry: ${f.error}`)
    }
    if (!verified.barrierMet) {
      // Mandatory verify_ambiguity (or min_success) unmet: the run cannot
      // claim its distinctive guarantee for these cells — skip, never stage.
      incompleteReasons.push(
        `verifier barrier unmet on attempt ${attempt} (votes: ${verified.votes.length}/${risk.verifiers.length}, ambiguity ${verified.votes.some((v) => v.verifier === "ambiguity") ? "present" : "MISSING"})`,
      )
      for (const c of drafted.draft.cells) {
        skipped.push({ cellId: c.cellId, reason: "verification unavailable (barrier unmet)" })
      }
      break
    }

    const tally = tallyVotes(verified.votes, drafted.draft)
    const textById = new Map(drafted.draft.cells.map((c) => [c.cellId, c.text]))
    for (const cellId of tally.accepted) {
      const entry = {
        cellId,
        text: textById.get(cellId) ?? "",
        // What the reviewer should know about a cell that passed: kept as
        // codes so the PR view can show them (they used to be discarded).
        findings: cellFindings(cellId, {
          votes: verified.votes,
          flags,
          ...(supportSignal ? { support: supportSignal } : {}),
          redrafted: attempt === 2,
          bible: bibleCheck.activeCodes.get(cellId) ?? [],
        }),
      }
      // AQU-1690: a first draft the panel passed, with a Bible data
      // expectation to fix, takes the cheap repair on attempt 2.
      const fix = attempt === 1 ? bibleCheck.constraints.get(cellId) : undefined
      if (fix) repairCells.push({ ...entry, constraints: fix })
      else accepted.push(entry)
    }

    if (tally.rejected.length === 0 || attempt === 2) {
      // Second rejection ships as skipped-with-reason — never a worse draft
      // shipped to look complete.
      for (const r of tally.rejected) {
        skipped.push({ cellId: r.cellId, reason: `rejected by quorum twice: ${r.constraints.join("; ")}` })
      }
      attemptPairs = []
      // Attempt 2 still runs, for the cheap repair alone.
      if (repairCells.length === 0) break
      continue
    }
    const rejectedIds = new Set(tally.rejected.map((r) => r.cellId))
    attemptPairs = attemptPairs.filter((p) => rejectedIds.has(p.cellId))
    // The redraft carries the verifiers' reasons and, AQU-1690, the cell's
    // Bible data constraints: one redraft fixes both.
    carriedConstraints = tally.rejected.map((r) => ({
      cellId: r.cellId,
      constraints: [...r.constraints, ...(bibleCheck.constraints.get(r.cellId) ?? [])],
    }))
    notes.push(`redrafting ${tally.rejected.length} rejected cell(s) with verifier constraints`)
  }

  // ── C1 (AQU-1701): Translation Questions on the FINAL drafts. After the
  // attempts on purpose: a "no" is a finding for a person to review, never a
  // redraft. Shadow answers are only recorded. ──
  if (accepted.length > 0 && deps.bible?.checks) {
    const comprehension = await deps.bible.checks.comprehension(accepted)
    recordBible(bibleMetrics, [], comprehension)
    for (const finding of comprehension.findings) {
      const entry = accepted.find((c) => c.cellId === finding.cellId)
      if (!entry) continue
      if (!entry.findings.includes(finding.code)) entry.findings.push(finding.code)
      entry.values = { ...entry.values, [finding.code]: encodeBibleParams(finding.params) }
    }
  }

  // ── stage → report ──
  let stagedCellIds: string[] = []
  if (accepted.length > 0) {
    phase("staging")
    const staged = await deps.stage({
      spanId: deps.seed.id,
      sceneBriefId,
      cells: accepted,
      exampleIds: Array.from(new Set(deps.examples.flatMap((e) => (e.cellId ? [e.cellId] : [])))),
      promptVersion: stagePromptVersion,
    })
    stagedCellIds = staged.stagedCellIds
  }
  return report(stagedCellIds, ambiguityCount)
}
