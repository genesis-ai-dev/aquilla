import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
import posthog from "@/lib/posthog"
// Phase 2c-gamma → AQU-174 → AQU-211: useCompletion drives the LLM stream and
// reports per-cell completion status. Both single-cell and batch completions
// auto-commit the generated text as an *unvalidated* cell; review happens
// through the validation workflow (the gutter validation circle), not an inline
// Tab/Esc accept/reject step. The streaming preview is shown only while
// generating.

import { useState, useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react"

/** AQU-1025: examples/previews/errors/completing are per (cell, lane). The
 *  source cell id is shared across lanes, so a cell-id-only map kept showing
 *  the previous lane's few-shot chip until the next sparkle. */
export function completionLaneKey(cellId: string, lane: string): string {
  return `${cellId}\u0000${lane}`
}

export function sliceCompletionLaneMap<T>(store: Map<string, T>, lane: string): Map<string, T> {
  const suffix = `\u0000${lane}`
  const out = new Map<string, T>()
  for (const [key, value] of store) {
    if (!key.endsWith(suffix)) continue
    out.set(key.slice(0, -suffix.length), value)
  }
  return out
}

/** The status/preview/error/example maps are all keyed by `lk(cellId)` and all
 *  written copy-on-write. These three are the only shapes those writes ever
 *  take; spelling them out per call site duplicated the copy 73 times. */
type LaneMapSetter<T> = Dispatch<SetStateAction<Map<string, T>>>

/** `value` is `NoInfer` so `T` comes from the setter: a literal argument like
 *  `"error"` would otherwise narrow `T` and reject the `Map<string, string>`
 *  setter, since `Dispatch` is invariant in its payload. */
function putLaneEntry<T>(set: LaneMapSetter<T>, key: string, value: NoInfer<T>): void {
  set((p) => new Map(p).set(key, value))
}

function dropLaneEntry<T>(set: LaneMapSetter<T>, key: string): void {
  set((p) => { const m = new Map(p); m.delete(key); return m })
}

/** Identity-preserving variant: an absent key returns the same map, so a
 *  no-op clear does not re-render. Used where a fresh attempt supersedes a
 *  prior error (see `clearCellError`). */
function dropLaneEntryIfPresent<T>(set: LaneMapSetter<T>, key: string): void {
  set((p) => {
    if (!p.has(key)) return p
    const next = new Map(p)
    next.delete(key)
    return next
  })
}
import type { CompletionSettings } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"
import type { KnowledgeHint } from "../../db/shared/prompt-blocks"
import type { ScoredPair } from "@/lib/search/dual-index"
import { useUserProviderOverride } from "@/lib/store/user-provider-override"
import { useUserApiKey } from "@/lib/store/user-api-keys"

/**
 * Few-shot retrieval for the AI copilot. As of AD-13 (branching search) the
 * canonical implementation hits the server-side endpoint; this signature is
 * async so the ProjectWorkspace can wire it through `fetchBranchingSearch`.
 *
 * The result shape stays `ScoredPair` for now — internal consumers (history
 * entries, ExamplePanel) read `coverageWeight` and source/target text only,
 * and adapting at the call site keeps the rewire small.
 */
type SearchFn = (
  query: string,
  limit?: number,
  excludeId?: string,
) => Promise<ScoredPair[]>
import type { CellData } from "./useCells"
import {
  createTagMask,
  describeTagFailure,
  isTagsOnlyText,
  protectPromptSource,
  restoreProtectedPreview,
  settleProtectedReply,
  type TagLadderResult,
  type TagProtection,
} from "@/lib/completion/tag-protection"
import { buildPrompt, buildBatchPrompt, buildParagraphPrompt, complete, resolveProvider, resolveEffectiveCompletionSettings, isCompletionConfigured, DEFAULT_COMPLETION_SETTINGS, DEFAULT_APPROVED_EXAMPLE_COUNT, DEFAULT_SYSTEM_PROMPT, collectValidatedPairs, normalizeCompletionMaxTokens, retainTranslationPairs, selectApprovedExamples, type ValidatedPair } from "@/lib/completion/completion-service"
import { buildFootnoteInstruction, prepareFootnotesForPrompt } from "@/lib/footnotes/completion"
import { reintegrateFootnotes } from "@/lib/footnotes/reintegrate"
import { paragraphGroupForCell } from "@/lib/parsers/paragraphs"
import { parseParagraphResponse } from "@/lib/completion/paragraph-protocol"
import { isRefusalReply, REFUSAL_ERROR_MESSAGE } from "@/lib/completion/refusal"
import { fixedSlices, packSelectionIntoCalls, type GroupingCell } from "@/lib/completion/draft-grouping"
import { isMeaningUnitDraftingEnabled } from "@/lib/completion/seams-flag"
import type { PrecedingContextEntry } from "@/lib/completion/prompt-build"
import {
  resetBatchCompletionState,
  finishBatchCompletion,
  recordBatchCompletionDone,
  recordBatchCompletionFailed,
  noteBatchCompletionActivity,
  registerBatchCompletionResumer,
  getCurrentBatchRunId,
  getCompletionBatchProgress,
  isBatchCompletionCancelled,
  getBatchCompletionSignal,
  cancelBatchCompletion,
  reportBatchCompletionUnavailable,
} from "@/lib/completion/batch-completion"
import type { TranslationRule } from "@/lib/parsers/types"
import type { PassageHit } from "./useSearchIndex"
import { useFrontierHealth, checkFrontierHealth } from "@/lib/completion/frontier-health"
import { memMark } from "@/lib/perf-log"
import { effectiveSourceText } from "@/lib/cell-text"
import { noteAbAssignment } from "@/lib/ab/feedback"
import { mergeInRunDraftContext, gatherPrecedingContext, gatherFollowingSource, structuralExampleExclusions, DEFAULT_DRAFT_CONTEXT, type DraftContextSettings } from "@/lib/completion/draft-context"
import type { AiDraftProvenance } from "@/lib/sync/outbox-types"
import type { ModelCallRecord, RecordModelCall } from "@/lib/ai-interventions/client"
import { measureTranslationEvidence, type TranslationEvidenceSnapshot } from "@/lib/completion/translate-as-read"
import {
  idmlCompletionPromptSource,
  idmlCompletionSystemAddendum,
  normalizeProtectedCompletionWithRepair,
  IdmlCompletionError,
  type IdmlRepairMessage,
} from "@/lib/idml/completion"
import { idmlDraftRejectionProperties } from "@/lib/idml/telemetry"
import { alignIdmlStyles, cellCanAlignStyles } from "@/lib/idml/align-styles"
import { forceAlignIdmlStyles } from "@/lib/idml/force-align"
import { clearManualStyleAlign, clearStyleAlignDirty } from "@/lib/store/style-align-dirty"
import { t } from "@/lib/i18n/standalone"

// Cap per LLM call. Above this we split into independent review packages.
// Tuned for typical context windows; revisit if real selections start brushing
// up against model limits.
// Keep generation/review units small enough for a human to inspect as one
// coherent work package. Research supports 5–10 consecutive items as a useful
// review unit; larger files still run, but are split into independently
// reviewable chunks.
const MAX_CELLS_PER_CALL = 10

/** AQU-1386: the view of a cell the seam/unit machinery needs. `text` is the
 *  EFFECTIVE source, so a media section contributes its transcript rather than
 *  its filename — the same rule the rest of the drafting path follows. */
function toGroupingCell(cell: CellData): GroupingCell {
  return {
    id: cell.id,
    fileId: cell.fileId,
    sourceEventId: cell.sourceEventId ?? null,
    text: effectiveSourceText(cell),
    ref: cell.cellLabel ?? null,
  }
}

// AQU-620: a "regenerate" request re-drafts a cell that already has a
// prediction. The project's configured temperature is tuned low for a stable
// first draft, so repeating generation yields effectively the same text. When
// the user explicitly asks for another iteration we raise the sampling
// temperature (unless the project is already hotter) so the new candidate
// differs. Scoped to regenerate only — first-draft generation is unchanged.
const REGENERATE_TEMPERATURE = 0.8

/** How long a focus-time few-shot prefetch stays usable by a draft (AQU-617). */
const EVIDENCE_PREFETCH_TTL_MS = 30_000

// Default settings for projects that haven't customized anything yet.
// Frontier provider + default system prompt, no custom endpoint.
// Exported for other LLM call sites (e.g. back-translation) that must apply
// the same "project settings else Frontier default" precedence. Aliases the
// single definition in completion-service so the two cannot drift (AQU-1671).
export const FALLBACK_COMPLETION_SETTINGS: CompletionSettings = DEFAULT_COMPLETION_SETTINGS

// AQU-2654: few-shot retrieval is an optimisation, not a dependency — the
// batch already drafts without it when the request fails. The fetch behind it
// carries no timeout (unlike the model call, the sync-token mint and the
// events POST), so a connection that died without closing used to park the
// whole run on this await with the progress bar frozen and nothing to say
// why. Past this bound the chunk proceeds exactly as for a retrieval error.
const BATCH_RETRIEVAL_TIMEOUT_MS = 45_000

async function settleWithin<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms / 1000}s`)), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** The project a batch runs in — lets the progress surface name the file and
 *  link back to it from outside the editor, and resume a run's remainder
 *  through the workspace that is mounted (AQU-2654). */
export interface CompletionBatchProject {
  id: string
  files?: ReadonlyArray<{ id: string; name: string }>
}

export type CommitCompletedCell = (
  cell: CellData,
  text: string,
  author: string,
  provenance: AiDraftProvenance,
) => Promise<void>

export interface CompletedCellDraft {
  cell: CellData
  text: string
  author: string
  provenance: AiDraftProvenance
}

export type CommitCompletedCellsResult = PromiseSettledResult<void>[]

export type CommitCompletedCells = (
  drafts: CompletedCellDraft[],
) => Promise<CommitCompletedCellsResult>

const PROMPT_VERSION = "translation-draft-v3"

function promptFingerprint(prompt: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < prompt.length; index++) {
    hash ^= prompt.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

function uniqueExampleIds(...groups: Array<Array<string | undefined>>): string[] {
  return Array.from(new Set(groups.flat().filter((id): id is string => Boolean(id))))
}

function passageCandidates(passages: PassageHit[]): ValidatedPair[] {
  return passages.flatMap((passage) => {
    // Preserve retriever ranking, but keep the direct hit ahead of its passage
    // neighbors when the configured global budget fills up.
    const ordered = [
      ...passage.cells.filter((cell) => cell.hit),
      ...passage.cells.filter((cell) => !cell.hit),
    ]
    return ordered.map((cell) => ({
      cellId: cell.cellId,
      source: cell.source,
      target: cell.target,
    }))
  })
}

/**
 * Passage-mode retrieval for the batch completion path. As of AD-13 the
 * canonical implementation hits the server `/branching-search/passages`
 * endpoint; signature is async so the ProjectWorkspace can inject a
 * fetcher that maps server `Passage` to the existing `PassageHit` shape.
 *
 * Fallback to a local in-memory index is the consumer's responsibility
 * (transient network failure shouldn't break batch translation outright).
 */
type SearchPassagesFn = (
  query: string,
  hits?: number,
  radius?: number,
) => Promise<PassageHit[]>

export interface PreparedSingleEvidence {
  found: ScoredPair[]
  approvedExamples: ValidatedPair[]
  precedingContext: { source: string; target: string }[]
  snapshot: TranslationEvidenceSnapshot
}

export interface CompleteSingleOptions {
  regenerate?: boolean
  mode?: AiDraftProvenance["mode"]
  preparedEvidence?: PreparedSingleEvidence
  /** Re-check ownership immediately before persistence after a slow model call. */
  commitGuard?: () => boolean
}

/**
 * Union of the style instructions in force across a group of cells, in first-seen
 * order. A batch/paragraph call shares ONE system prompt, so it must carry the
 * union of what applies to its members rather than any single cell's set.
 */
function unionStyleInstructions(
  cells: CellData[],
  resolve: ((cell: CellData) => string[]) | undefined,
): string[] | undefined {
  if (!resolve) return undefined
  const seen = new Set<string>()
  for (const cell of cells) {
    for (const instruction of resolve(cell)) seen.add(instruction)
  }
  return seen.size > 0 ? [...seen] : undefined
}

/**
 * AQU-1964: count the drafts refused for touching a protected IDML anchor.
 * The refusal itself is correct behaviour, but it was invisible — no exception
 * reached PostHog from the batch-commit seam, and the single-cell path reported
 * it only as a generic exception, so nobody could tell whether this happened
 * once or on every cell of a Biblica file.
 *
 * Properties come from the IDML telemetry boundary, which emits codes and
 * counts only: an IDML cell id IS its anchor locator, so it must never ride
 * along here.
 */
function captureIdmlDraftRejection(
  analytics: ReturnType<typeof useAccountAnalytics>,
  cells: readonly { metadata?: Record<string, unknown> | null }[],
  error: unknown,
  mode: string,
): void {
  if (!(error instanceof IdmlCompletionError)) return
  analytics.capture(
    "idml draft rejected for protected anchor",
    idmlDraftRejectionProperties({
      cells,
      diagnostics: error.diagnostics,
      mode,
      repairAttempted: error.repairAttempted,
    }),
  )
}

/**
 * AQU-2385: report what the inline-tag ladder did to one reply. A clean reply
 * is silent. A repair and a quarantine both get a log line and an analytics
 * event — the quarantine rate is how a bad model is told apart from a bad
 * sentinel grammar, and the quarantined draft itself still lands (unvalidated,
 * and flagged by the export fidelity report) so a human reviews it.
 */
function reportTagLadder(
  where: string,
  cellId: string,
  ladder: TagLadderResult,
  meta: { mode: string; model: string; provider: string },
): void {
  if (ladder.status === "clean" || !ladder.reason) return
  console.warn(
    `[${where}] inline tags ${ladder.status} for cell ${cellId}: ` +
    describeTagFailure(ladder.reason, ladder.detail),
  )
  posthog.capture("ai draft inline tags", {
    outcome: ladder.status,
    reason: ladder.reason,
    mode: meta.mode,
    model: meta.model,
    provider: meta.provider,
  })
}

export function useCompletion(
  settings: CompletionSettings | undefined,
  sourceLanguage: string,
  targetLanguage: string,
  search: SearchFn,
  searchPassages: SearchPassagesFn,
  session: FrontierSession | null = null,
  commitCompletedCell?: CommitCompletedCell,
  // SWARM-TODO(memory-wiring): ProjectWorkspace.tsx line ~692 — add two more
  // args to the useCompletion call:
  //   rules: rules,           (from `const { rules } = useRules(project ?? null, refresh)` at line 553)
  //   allCells: fileCells,    (from `const fileCells = cells` — the current file's cells snapshot)
  // e.g.:  useCompletion(...existingArgs, frontierSession, commitCompletedCell, rules, fileCells)
  rules?: TranslationRule[],
  allCells?: CellData[] | (() => CellData[]),
  /** The project instructions (AQU-2342, resolveTranslationInstructions) —
   *  injected right after the fixed role text of every prompt. */
  instructions?: string,
  draftContext: DraftContextSettings = DEFAULT_DRAFT_CONTEXT,
  /** Active target lane tag (`activeLane`). Default `""`. */
  lane = "",
  /** AQU-1145: persist one mapped model-response chunk as one local batch. */
  commitCompletedCells?: CommitCompletedCells,
  /** Style-rule instructions in force for one cell, resolved from the
   *  applicability graph (AQU-934). Omitted → no style block is injected. */
  styleInstructionsFor?: (cell: CellData) => string[],
  /** AQU-1656: audit trail for each model call that committed a draft.
   *  Fire-and-forget — never awaited, never fails a draft. */
  recordModelCall?: RecordModelCall,
  /** AQU-2342: the Language profile — its filled slots join every prompt's
   *  checks hint (db/shared/prompt-blocks.ts). */
  languageProfile?: import("../../db/shared/language-profile").LanguageProfile,
  /** AQU-2654: project + file naming for the batch progress surface. Its id
   *  also rides on every model call for spend attribution, so a batch that
   *  outlives the editor route stays billed to the project it started in (a
   *  run keeps the callbacks, and so the id, it started with). Omitted →
   *  complete() falls back to the URL. */
  batchProject?: CompletionBatchProject | null,
  /** AQU-2022: passages of the project's uploaded documents for the cells one
   *  prompt drafts. Omitted while the project has not turned that on. */
  fetchKnowledge?: (sourceTexts: string[]) => Promise<KnowledgeHint[]>,
) {
  const batchProjectId = batchProject?.id
  // Read at run start only, so a refreshed project object (new `files`
  // identity) does not rebuild completeBatch and everything keyed on it.
  const batchFilesRef = useRef(batchProject?.files)
  useEffect(() => { batchFilesRef.current = batchProject?.files })
  const analytics = useAccountAnalytics()
  const [completing, setCompleting] = useState<Map<string, string>>(new Map())
  const [examples, setExamples] = useState<Map<string, ScoredPair[]>>(new Map())
  const [errors, setErrors] = useState<Map<string, string>>(new Map())
  // Phase 2c-gamma: streaming output is held here until a writeback path lands.
  const [previews, setPreviews] = useState<Map<string, string>>(new Map())
  const lk = useCallback((cellId: string) => completionLaneKey(cellId, lane), [lane])

  // Missing settings means "Frontier default with in-memory fallback" — we
  // don't persist anything until the user customizes.
  // maxTokens is normalized: legacy default snapshots persisted in project
  // settings (512/4096) would otherwise silently truncate long cells even
  // after the shipped default was raised.
  const effectiveSettings = useMemo(() => {
    const base = settings ?? FALLBACK_COMPLETION_SETTINGS
    return { ...base, maxTokens: normalizeCompletionMaxTokens(base.maxTokens) }
  }, [settings])
  // Project custom provider beats the device-wide personal override.
  // Mirror complete() so isConfigured matches the request that will fire.
  const deviceOverride = useUserProviderOverride()
  // Subscribe so a device-local completion key (Project Settings "save across
  // my projects") re-evaluates the sparkle gate without a remount.
  useUserApiKey("completion")
  const resolvedSettings: CompletionSettings = resolveEffectiveCompletionSettings(
    effectiveSettings,
    deviceOverride,
  )
  const provider = resolveProvider(resolvedSettings)
  const modelName = resolvedSettings.model || "frontier-default"
  const { available: frontierAvailable } = useFrontierHealth()

  // "Configured" = the user has done the setup. Frontier: signed in.
  // Custom / personal override: endpoint (+ key when the host requires one).
  // A missing model must not reopen Set up AI — connecting OpenRouter lists
  // models; the sparkle should run with the saved key.
  const isConfigured = isCompletionConfigured(
    effectiveSettings,
    session?.jwt,
    deviceOverride,
  )

  // "Available" = service is reachable right now. Used to disable Generate
  // with a clear "service unavailable" message — never to gate setup.
  const isAvailable = provider === "frontier" ? frontierAvailable : true
  const getAllCells = useCallback(
    () => typeof allCells === "function" ? allCells() : allCells ?? [],
    [allCells],
  )
  // AQU-617: few-shot retrieval is the one round trip a sparkle pays before
  // generation can start. The editor starts it when a cell is focused; a draft
  // of the same cell, source and lane soon after reuses that in-flight result
  // once, so a regenerate still retrieves fresh.
  const prefetchedSearch = useRef<{ key: string; search: SearchFn; at: number; result: Promise<ScoredPair[]> } | null>(null)
  const searchKey = useCallback((cell: CellData) => {
    const sourceText = effectiveSourceText(cell)
    const topK = effectiveSettings.top_k ?? DEFAULT_APPROVED_EXAMPLE_COUNT
    return { sourceText, topK, key: `${cell.id}\u0000${topK}\u0000${sourceText}` }
  }, [effectiveSettings.top_k])
  const prefetchSingleEvidence = useCallback((cell: CellData) => {
    const { sourceText, topK, key } = searchKey(cell)
    const held = prefetchedSearch.current
    if (held && held.key === key && held.search === search && Date.now() - held.at < EVIDENCE_PREFETCH_TTL_MS) return
    const result = search(sourceText, topK, cell.id)
    result.catch(() => {}) // a failure surfaces when a draft consumes it
    prefetchedSearch.current = { key, search, at: Date.now(), result }
  }, [search, searchKey])

  const prepareSingleEvidence = useCallback(async (cell: CellData): Promise<PreparedSingleEvidence> => {
    const { sourceText, topK, key } = searchKey(cell)
    const held = prefetchedSearch.current
    const prefetched = held && held.key === key && held.search === search && Date.now() - held.at < EVIDENCE_PREFETCH_TTL_MS
      ? held.result
      : null
    if (prefetched) prefetchedSearch.current = null
    let found: ScoredPair[] = []
    try {
      // AQU-153: branching search ranks SOURCE cells, so an untranslated cell
      // is a valid hit but not an example. Drop the unpaired hits here, at the
      // retrieval boundary, so the evidence panel's count and the prompt pool
      // both mean "real source→target pairs" rather than trusting whatever
      // filter the retriever was asked for.
      found = retainTranslationPairs(await (prefetched ?? search(sourceText, topK, cell.id)))
    } catch (err) {
      console.warn("[useCompletion] few-shot retrieval failed:", err)
    }

    const corpusCells = getAllCells()
    // AQU-1362: a book title's translation IS a validated pair, so the
    // retriever ranks it like any other — but it is structure, not something to
    // imitate while drafting a verse. Dropping it here rather than only in the
    // prompt pool keeps the editor's "examples used" panel reporting the same
    // examples the request was built from (the AQU-153 invariant).
    const structuralIds = new Set(structuralExampleExclusions(corpusCells, [cell]))
    if (structuralIds.size > 0) found = found.filter((h) => !h.cellId || !structuralIds.has(h.cellId))
    const precedingContext = gatherPrecedingContext(
      corpusCells,
      cell.id,
      draftContext.precedingTargetCells,
    )
    const approvedExamples = selectApprovedExamples(
      found,
      collectValidatedPairs(corpusCells, sourceText, topK * 2),
      topK,
      precedingContext,
      // By id, not by source text: an identical line elsewhere in the project
      // is an exact match and must reach the model.
      // AQU-1362: plus every structural row, so a translated book title is not
      // offered as something to imitate while drafting a verse.
      [cell.id, ...structuralIds],
    )
    return {
      found,
      approvedExamples,
      precedingContext,
      snapshot: measureTranslationEvidence(sourceText, approvedExamples),
    }
  }, [draftContext.precedingTargetCells, getAllCells, search, searchKey])

  /** Never rejects: like the examples, documents help a draft but do not gate it. */
  const knowledgeFor = useCallback(async (cells: CellData[]): Promise<KnowledgeHint[]> => {
    if (!fetchKnowledge) return []
    try {
      return await fetchKnowledge(cells.map((cell) => effectiveSourceText(cell)))
    } catch (err) {
      console.warn("[useCompletion] knowledge retrieval failed:", err)
      return []
    }
  }, [fetchKnowledge])

  const draftProvenance = useCallback((
    mode: AiDraftProvenance["mode"],
    approvedExamples: readonly ValidatedPair[],
    evidence?: TranslationEvidenceSnapshot,
    interventionId?: string,
  ): AiDraftProvenance => ({
    ...(interventionId ? { interventionId } : {}),
    model: modelName,
    provider,
    promptVersion: `${PROMPT_VERSION}:${promptFingerprint(instructions ? `${DEFAULT_SYSTEM_PROMPT}\n\n${instructions}` : DEFAULT_SYSTEM_PROMPT)}`,
    exampleIds: uniqueExampleIds(approvedExamples.map((example) => example.cellId)),
    exampleTexts: approvedExamples.map((example, index) => ({
      cellId: example.cellId ?? `example-${index}`,
      source: example.source,
      target: example.target,
    })),
    generatedAt: Date.now(),
    mode,
    projectState: {
      sourceLanguage,
      targetLanguage,
      approvedExampleCount: approvedExamples.length,
      ...(evidence ? {
        evidenceCoverage: evidence.coverage,
        evidenceWeight: evidence.weight,
      } : {}),
    },
  }), [instructions, modelName, provider, sourceLanguage, targetLanguage])

  // AQU-670: resolves `true` only when the draft actually committed (the outbox
  // enqueue succeeded), and `false` on any failure — commit/enqueue rejection,
  // an abort, or an unconfigured provider. The single-cell sparkle flow reads
  // this to decide whether to show the "Saved" confirmation, so a draft that
  // never queued no longer reports success.
  const completeSingle = useCallback(async (
    cell: CellData,
    signal?: AbortSignal,
    opts?: CompleteSingleOptions,
  ): Promise<boolean> => {
    if (!isConfigured || !isAvailable) return false
    // SUB-28: media sections speak through their transcript — `original` is
    // the import FILENAME, never legitimate source text. Untranscribed → a
    // clear error instead of a garbage "translation" of the filename.
    const sourceText = effectiveSourceText(cell)
    if (!sourceText.trim()) {
      putLaneEntry(setErrors, lk(cell.id), "No source text yet — transcribe this section first.")
      putLaneEntry(setCompleting, lk(cell.id), "error")
      return false
    }
    // AQU-2385, rung 0 of the inline-tag ladder: a cell that is nothing but
    // inline markup (plus at most one placeholder) has no words to translate.
    // Copy the source across instead of spending a model call on it — no model
    // call means no reply that could drop, duplicate or reorder its tags. It
    // lands as an ordinary unvalidated draft, exactly like a generated one.
    // Protected-markup (IDML) cells keep their own path.
    if (!idmlCompletionSystemAddendum([cell]) && isTagsOnlyText(sourceText)) {
      dropLaneEntryIfPresent(setErrors, lk(cell.id))
      try {
        await commitCompletedCell?.(
          cell,
          sourceText,
          modelName,
          draftProvenance(opts?.mode ?? "single", [], undefined, crypto.randomUUID()),
        )
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          dropLaneEntry(setCompleting, lk(cell.id))
          return false
        }
        posthog.captureException(err instanceof Error ? err : new Error(String(err)))
        putLaneEntry(setCompleting, lk(cell.id), "error")
        putLaneEntry(setErrors, lk(cell.id), err instanceof Error ? err.message : "Failed")
        return false
      }
      dropLaneEntry(setPreviews, lk(cell.id))
      dropLaneEntry(setCompleting, lk(cell.id))
      return true
    }
    // AQU-620: raise the temperature for an explicit regenerate so the second
    // request varies; leave first-draft generation on the configured value.
    const generationSettings: CompletionSettings = opts?.regenerate
      ? { ...effectiveSettings, temperature: Math.max(effectiveSettings.temperature ?? 0, REGENERATE_TEMPERATURE) }
      : effectiveSettings

    // A new attempt supersedes any prior error for this cell — without this,
    // messages like the SUB-28 "transcribe first" guidance stuck to the cell
    // forever (nothing ever deleted from the errors map).
    dropLaneEntryIfPresent(setErrors, lk(cell.id))
    putLaneEntry(setCompleting, lk(cell.id), "searching")
    const [evidence, knowledge] = await Promise.all([
      opts?.preparedEvidence ?? prepareSingleEvidence(cell),
      knowledgeFor([cell]),
    ])
    const { found, approvedExamples, precedingContext } = evidence
    putLaneEntry(setExamples, lk(cell.id), found)
    putLaneEntry(setCompleting, lk(cell.id), "generating")

    try {
      // AQU-662: decompose any inline footnote markers into clean base text +
      // a separately-listed footnote block so raw \f...\f* markup is not fed
      // to the model (and echoed back into the target). The output contract
      // (translate the line keeping [n] markers, then one [n] line per
      // footnote) rides in the SYSTEM prompt — inside `Source:` it contradicts
      // the "final source line only" output rule and the model emits nothing.
      // No-footnote cells pass through unchanged. Runs on the EFFECTIVE
      // source (SUB-28): for text cells that IS `original`; media transcripts
      // carry no USFM markers and pass through.
      const idmlAddendum = idmlCompletionSystemAddendum([cell])
      const prepared = prepareFootnotesForPrompt(sourceText)
      const systemAddendum = idmlAddendum
        ?? (prepared.footnoteCount > 0
          ? buildFootnoteInstruction(prepared.footnoteCount)
          : undefined)

      // AQU-2385: inline tags go to the model as opaque sentinels, so it has
      // nothing to "translate", reflow or reformat. Masking sits ONLY around
      // the call: nothing below writes `originalHtml`/`translatedHtml`, and a
      // protected-markup (IDML) cell opts out because its anchor contract is
      // already a masking scheme of its own.
      const tagProtection = protectPromptSource(
        idmlCompletionPromptSource(cell, prepared.promptSource),
        { protectedMarkup: Boolean(idmlAddendum) },
      )
      const messages = buildPrompt({
        sourceLanguage, targetLanguage,
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        sourceText: tagProtection.promptSource,
        examples: [],
        rules,
        ...(styleInstructionsFor && { styleInstructions: styleInstructionsFor(cell) }),
        ...(languageProfile && { languageProfile }),
        knowledge,
        validatedPairs: approvedExamples,
        exampleFormat: effectiveSettings.fewShotExampleFormat,
        instructions,
        precedingContext,
        ...(systemAddendum && { systemAddendum }),
        ...(!idmlAddendum && prepared.footnoteCount > 0 && {
          preSourceBlock: prepared.footnoteBlock,
        }),
      })
      const result = await complete({
        settings: generationSettings, session, projectId: batchProjectId,
        messages,
        // Protected IDML markup is committed only after whole-response anchor
        // validation; never flash partial HTML as a translator-visible draft.
        stream: !idmlAddendum,
        ...(!idmlAddendum && {
          onChunk: (text: string) => {
            // A translator must never see a sentinel, not even mid-stream.
            putLaneEntry(setPreviews, lk(cell.id), restoreProtectedPreview(tagProtection, text))
          },
        }),
        signal,
        // Model A/B: remember which experiment request drafted this cell so the
        // user's validate/edit gesture can be attributed to the served model.
        onAbAssignment: (ab) => noteAbAssignment(cell.fileId, cell.id, ab, analytics),
      })
      // AQU-685: a successful HTTP call can still yield an empty completion —
      // the model produced no content, or a streamed 200 carried only an
      // error/usage frame with no content deltas. Committing that persists a
      // blank translation and clears the spinner, so the prediction silently
      // "doesn't show up" with nothing to tell the user it failed. Treat an
      // empty result as a failure so the catch path below surfaces it visibly
      // (error badge + message) instead of writing an empty draft.
      if (!result.trim()) {
        throw new Error("The AI returned an empty translation. Please try again.")
      }
      // AQU-2217: the model can answer a perfectly healthy request with a
      // refusal ("I'm sorry, but I cannot assist with that request."). That is
      // a non-empty reply, so the guard above let it through and AQU-211's
      // auto-commit wrote the boilerplate into the cell as a real draft —
      // which is why reload, re-login and Regenerate never cleared it. A
      // refusal is a failed generation: nothing is committed, the previous
      // target is untouched, and the cell shows the error badge instead.
      if (isRefusalReply(result)) {
        console.warn(`[completeSingle] model refused (not committed): ${cell.id}`)
        analytics.capture("ai translation refused", {
          provider,
          model: modelName,
          mode: opts?.mode ?? "single",
          source_language: sourceLanguage,
          target_language: targetLanguage,
          regenerate: Boolean(opts?.regenerate),
        })
        dropLaneEntry(setPreviews, lk(cell.id))
        putLaneEntry(setCompleting, lk(cell.id), "error")
        putLaneEntry(setErrors, lk(cell.id), REFUSAL_ERROR_MESSAGE)
        return false
      }
      analytics.capture("ai translation completed", {
        provider,
        model: modelName,
        source_language: sourceLanguage,
        target_language: targetLanguage,
        example_count: approvedExamples.length,
        validated_pair_count: approvedExamples.length,
        rule_count: (rules ?? []).filter((r) => r.enabled).length,
        regenerate: Boolean(opts?.regenerate),
      })
      // Reassemble the model's [n]-form reply into real \f...\f* markers so
      // the committed target carries actual footnotes, not placeholder text.
      let finalText = result
      if (!idmlAddendum && prepared.footnoteCount > 0) {
        const rein = reintegrateFootnotes(result, prepared.notes)
        if (rein.missingNoteLines.length || rein.appendedCallers.length) {
          console.warn(
            `[completeSingle] footnote reply degraded for cell ${cell.id}: ` +
            `missing note lines [${rein.missingNoteLines.join(", ")}], ` +
            `appended callers [${rein.appendedCallers.join(", ")}]`,
          )
        }
        finalText = rein.text ?? ""
      }
      // AQU-2385, rungs 2-4: put the real tags back, then detect → repair →
      // quarantine. A quarantined draft is NOT dropped — it commits
      // unvalidated and the export fidelity report flags it, so the defect is
      // reviewed rather than silently shipped.
      const singleLadder = settleProtectedReply(tagProtection, finalText)
      finalText = singleLadder.value
      reportTagLadder("completeSingle", cell.id, singleLadder, {
        mode: opts?.mode ?? "single", model: modelName, provider,
      })
      // D11 trust-killer guard, single-cell edition (mirrors completeParagraph):
      // an empty draft — the model returned nothing, or the footnote reply had
      // no translated base — is flagged and NEVER committed, and we resolve
      // false so the sparkle flow does not show its "Saved" confirmation.
      if (!finalText.trim()) {
        console.warn(`[completeSingle] empty draft from model (not committed): ${cell.id}`)
        dropLaneEntry(setPreviews, lk(cell.id))
        putLaneEntry(setCompleting, lk(cell.id), "error")
        putLaneEntry(setErrors, lk(cell.id), "The model returned no translation — nothing was saved")
        return false
      }
      // AQU-211: auto-commit like the batch path. The cell lands unvalidated
      // and flows through the validation workflow — no inline accept/reject.
      const llmAuthor = modelName
      // IDML: reconstruct safe multi-slot damage locally; if anchors are still
      // broken, run one repair pass that rebuilds the source shell with the
      // draft's translated wording.
      const completed = await normalizeProtectedCompletionWithRepair(
        cell,
        finalText,
        async (messages) => complete({
          settings: generationSettings,
          session, projectId: batchProjectId,
          messages: [...messages],
          stream: false,
          signal,
        }),
      )
      finalText = completed.valueHtml ?? completed.value
      if (opts?.commitGuard && !opts.commitGuard()) {
        dropLaneEntry(setPreviews, lk(cell.id))
        dropLaneEntry(setCompleting, lk(cell.id))
        return false
      }
      const mode = opts?.mode ?? "single"
      const exampleIds = uniqueExampleIds(approvedExamples.map((example) => example.cellId))
      const interventionId = crypto.randomUUID()
      const committedText = completed.valueHtml ?? completed.value
      await commitCompletedCell?.(
        cell,
        committedText,
        llmAuthor,
        draftProvenance(mode, approvedExamples, evidence.snapshot, interventionId),
      )
      recordModelCall?.({
        callId: interventionId,
        kind: "draft",
        mode,
        model: modelName,
        provider,
        messages,
        rawOutput: result,
        cells: [{
          interventionId,
          fileId: cell.fileId,
          cellId: cell.id,
          basedOnEventId: cell.targetEventId ?? null,
          output: committedText,
          exampleCellIds: exampleIds,
        }],
      })
      dropLaneEntry(setPreviews, lk(cell.id))
      dropLaneEntry(setCompleting, lk(cell.id))
      return true
    } catch (err) {
      // AbortError: the user stopped the run — clear state without persisting
      // an error entry (no stuck spinner, no error badge on the cell).
      if (err instanceof DOMException && err.name === "AbortError") {
        dropLaneEntry(setPreviews, lk(cell.id))
        dropLaneEntry(setCompleting, lk(cell.id))
        return false
      }
      // AQU-670: a commit/enqueue failure lands here (commitCompletedCell
      // rethrows after reverting its optimistic patch). Record the error and
      // report failure so the caller does not show a "Saved" confirmation.
      analytics.captureException(err instanceof Error ? err : new Error(String(err)))
      captureIdmlDraftRejection(analytics, [cell], err, opts?.mode ?? "single")
      dropLaneEntry(setPreviews, lk(cell.id))
      putLaneEntry(setCompleting, lk(cell.id), "error")
      putLaneEntry(setErrors, lk(cell.id), err instanceof Error ? err.message : "Failed")
      return false
    }
  }, [effectiveSettings, isConfigured, isAvailable, sourceLanguage, targetLanguage, session, provider, modelName, commitCompletedCell, rules, styleInstructionsFor, instructions, draftProvenance, prepareSingleEvidence, lk, recordModelCall, languageProfile, analytics, batchProjectId, knowledgeFor])

  // Move an existing translation into the source cell's style runs. The model
  // does not rewrite the words; a placement that would change them is refused.
  const alignCellStyles = useCallback(async (
    cell: CellData,
    signal?: AbortSignal,
  ): Promise<boolean> => {
    if (!isConfigured || !isAvailable) return false
    dropLaneEntryIfPresent(setErrors, lk(cell.id))
    if (!cellCanAlignStyles(cell)) {
      putLaneEntry(setCompleting, lk(cell.id), "error")
      putLaneEntry(setErrors, lk(cell.id), t("editor.idml.alignStylesUnavailable"))
      return false
    }
    putLaneEntry(setCompleting, lk(cell.id), "aligning")
    try {
      // The shape placement keeps the saved words and does not call the model,
      // so a provider rate limit cannot leave the note as one unsplit block.
      const preserved = forceAlignIdmlStyles(cell)
      if (preserved?.valueHtml && preserved.valueHtml !== cell.translatedHtml) {
        const interventionId = crypto.randomUUID()
        await commitCompletedCell?.(
          cell,
          preserved.valueHtml,
          modelName,
          {
            interventionId,
            model: modelName,
            provider,
            promptVersion: "align-styles-v1",
            exampleIds: [],
            generatedAt: Date.now(),
            mode: "align-styles",
            projectState: {
              sourceLanguage,
              targetLanguage,
              approvedExampleCount: 0,
            },
          },
        )
        clearStyleAlignDirty(cell.id)
        clearManualStyleAlign(cell.id)
        dropLaneEntry(setCompleting, lk(cell.id))
        return true
      }
      // AQU-1656: kept for the AI intervention trail, like every other draft.
      let sentMessages: ModelCallRecord["messages"] = []
      let rawOutput = ""
      const aligned = await alignIdmlStyles(cell, async (messages) => {
        sentMessages = messages
        rawOutput = await complete({
          settings: { ...effectiveSettings, temperature: 0 },
          session, projectId: batchProjectId,
          messages: [...messages],
          stream: false,
          signal,
        })
        return rawOutput
      })
      if (!aligned.changed) {
        clearStyleAlignDirty(cell.id)
        clearManualStyleAlign(cell.id)
        dropLaneEntry(setCompleting, lk(cell.id))
        putLaneEntry(setErrors, lk(cell.id), t("editor.idml.alignStylesUnchanged"))
        return false
      }
      analytics.capture("ai styles aligned", {
        provider,
        model: modelName,
        source_language: sourceLanguage,
        target_language: targetLanguage,
      })
      const interventionId = crypto.randomUUID()
      const committedText = aligned.completion.valueHtml ?? aligned.completion.value
      await commitCompletedCell?.(
        cell,
        committedText,
        modelName,
        {
          interventionId,
          model: modelName,
          provider,
          promptVersion: "align-styles-v1",
          exampleIds: [],
          generatedAt: Date.now(),
          mode: "align-styles",
          projectState: {
            sourceLanguage,
            targetLanguage,
            approvedExampleCount: 0,
          },
        },
      )
      recordModelCall?.({
        callId: interventionId,
        kind: "draft",
        mode: "align-styles",
        model: modelName,
        provider,
        messages: sentMessages,
        rawOutput,
        cells: [{
          interventionId,
          fileId: cell.fileId,
          cellId: cell.id,
          basedOnEventId: cell.targetEventId ?? null,
          output: committedText,
          exampleCellIds: [],
        }],
      })
      clearStyleAlignDirty(cell.id)
      clearManualStyleAlign(cell.id)
      dropLaneEntry(setCompleting, lk(cell.id))
      return true
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        dropLaneEntry(setCompleting, lk(cell.id))
        return false
      }
      analytics.captureException(err instanceof Error ? err : new Error(String(err)))
      putLaneEntry(setCompleting, lk(cell.id), "error")
      putLaneEntry(setErrors, lk(cell.id), err instanceof Error ? err.message : "Failed")
      return false
    }
  }, [effectiveSettings, isConfigured, isAvailable, sourceLanguage, targetLanguage, session, provider, modelName, commitCompletedCell, lk, recordModelCall, analytics, batchProjectId])

  const askAlignStyles = useCallback(async (
    messages: readonly IdmlRepairMessage[],
    signal?: AbortSignal,
  ) => complete({
    settings: { ...effectiveSettings, temperature: 0 },
    session, projectId: batchProjectId,
    messages: [...messages],
    stream: false,
    signal,
  }), [effectiveSettings, session, batchProjectId])

  // Segmented batch translation: each small sub-batch goes out as one
  // <vN>-framed prompt and the response is demuxed back to cells. This preserves
  // discourse context without claiming that larger joint calls are inherently
  // higher quality. Cells whose tag is
  // missing/malformed in the response fall through to single-cell completion;
  // the batch as a whole does not fail.
  //
  // AQU-235: Integrated with batch-completion progress store. The banner shows
  // progress and exposes a Stop button. Abort semantics:
  //   - cancelBatchCompletion() sets the cancel flag AND calls AbortController.abort().
  //   - The driver checks isBatchCompletionCancelled() before each chunk.
  //   - The in-flight fetch/stream receives the AbortSignal and terminates immediately.
  //   - Already-committed cells are unaffected; partial streaming text is discarded.
  const completeBatch = useCallback(async (allRequested: CellData[]) => {
    if (!isConfigured) return
    // AQU-1377: a cached "unavailable" could be a stale negative left by a probe
    // that fired while the network was down, in which case the service is fine
    // and the user's click should just work. Re-probe on demand (forced, so it
    // bypasses the TTL) before refusing, and when it really is unreachable say
    // so — this used to `return` silently, making the click a no-op with no
    // banner, no drafts and no error until the page was reloaded.
    if (!isAvailable) {
      const okNow = provider === "frontier" ? await checkFrontierHealth(true) : true
      if (!okNow) {
        reportBatchCompletionUnavailable()
        return
      }
    }

    // SUB-28: untranscribed media sections have NO source text (the filename
    // doesn't count) — skip them instead of asking the model to "translate"
    // an empty source line.
    const withSource = allRequested.filter((c) => effectiveSourceText(c).trim() !== "")

    // AQU-2385, rung 0: cells that are nothing but inline markup (plus at most
    // one placeholder) are copied straight across. No model call is spent on
    // them, and no reply exists that could drop, duplicate or reorder their
    // tags. They never enter the run, so the banner counts only the cells the
    // model is actually asked to draft. Protected-markup (IDML) cells keep
    // their own path.
    const forModel: CellData[] = []
    const tagsOnlyCells: CellData[] = []
    for (const c of withSource) {
      if (!idmlCompletionSystemAddendum([c]) && isTagsOnlyText(effectiveSourceText(c))) {
        tagsOnlyCells.push(c)
      } else {
        forModel.push(c)
      }
    }
    if (tagsOnlyCells.length > 0) {
      const copies: CompletedCellDraft[] = tagsOnlyCells.map((c) => ({
        cell: c,
        text: effectiveSourceText(c),
        author: modelName,
        provenance: draftProvenance("batch", [], undefined, crypto.randomUUID()),
      }))
      try {
        if (commitCompletedCells) {
          await commitCompletedCells(copies)
        } else {
          for (const draft of copies) {
            await commitCompletedCell?.(draft.cell, draft.text, draft.author, draft.provenance)
          }
        }
      } catch (err) {
        // A failed copy is reported and skipped; it must not abandon the cells
        // the model still has to draft.
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          posthog.captureException(err instanceof Error ? err : new Error(String(err)))
        }
      }
    }

    const cells = forModel
    if (cells.length === 0) return

    // AQU-1386: pack whole drafting units into calls instead of slicing every
    // MAX_CELLS_PER_CALL cells, so a sentence straddling the boundary goes out
    // in ONE call. Seams come from the file, never from the selection — see
    // src/lib/completion/draft-grouping.ts.
    //
    // Off by default until the shadow eval clears (seams-flag.ts). The flag-off
    // path calls the same fixed-slice helper the old inline loop was, so
    // "grouping disabled" is literally today's behaviour, not a re-derivation.
    const groupingEnabled = isMeaningUnitDraftingEnabled()
    const corpusCells = getAllCells()
    const selectedById = new Map(cells.map((c) => [c.id, c]))
    const chunks: CellData[][] = groupingEnabled
      ? packSelectionIntoCalls(
          cells.map(toGroupingCell),
          corpusCells.map(toGroupingCell),
          MAX_CELLS_PER_CALL,
        )
        .map((ids) => ids
          .map((id) => selectedById.get(id))
          .filter((c): c is CellData => c !== undefined))
        .filter((chunk) => chunk.length > 0)
      : fixedSlices(cells, MAX_CELLS_PER_CALL)

    analytics.capture("ai batch translation started", {
      provider,
      model: modelName,
      source_language: sourceLanguage,
      target_language: targetLanguage,
      cell_count: cells.length,
      chunk_count: chunks.length,
      max_cells_per_call: MAX_CELLS_PER_CALL,
      meaning_units: groupingEnabled,
    })

    // AQU-235 fix: resetBatchCompletionState supersedes any live run (cancels it)
    // and returns a fresh run ID. Every flag check, increment, and the
    // finally-clear pass this ID so a stale run cannot affect us.
    const batchFileId = cells[0].fileId
    const runId = resetBatchCompletionState(cells.length, {
      cellIds: cells.map((c) => c.id),
      scope: {
        projectId: batchProjectId,
        fileId: batchFileId,
        fileName: batchFilesRef.current?.find((f) => f.id === batchFileId)?.name,
      },
    })
    memMark(`completeBatch.start(${cells.length}c)`)

    // AQU-2654: failures are recorded BY CELL, with the reason, in one store
    // transition per group — the end-of-run summary names what to retry.
    const failCells = (failed: CellData[], reason: string) => {
      recordBatchCompletionFailed(runId, failed.map((c) => ({
        cellId: c.id,
        ...(c.cellLabel ? { label: c.cellLabel } : {}),
        reason,
      })))
    }
    let runError: unknown

    const fallbackQueue: CellData[] = []
    // AQU-1386 §3: this run's own drafts, carried into the NEXT call's
    // discourse window. Run-scoped by construction — it is a local, so it
    // cannot outlive the run or reach another one.
    const inRunDrafts: PrecedingContextEntry[] = []
    const runCellIds: ReadonlySet<string> = new Set(selectedById.keys())

    try {
      for (const chunk of chunks) {
        // Stop starting new sub-batches if cancelled between chunks.
        if (isBatchCompletionCancelled(runId)) break
        noteBatchCompletionActivity(runId)

        // A new attempt supersedes prior errors for these cells (see the
        // matching completeSingle note).
        setErrors((p) => {
          if (!chunk.some((c) => p.has(lk(c.id)))) return p
          const next = new Map(p)
          for (const c of chunk) next.delete(lk(c.id))
          return next
        })
        for (const c of chunk) putLaneEntry(setCompleting, lk(c.id), "searching")
        const concatenated = chunk.map((c) => effectiveSourceText(c)).join(" ")
        const knowledgeRequest = knowledgeFor(chunk)
        let passages: PassageHit[] = []
        try {
          passages = await settleWithin(
            searchPassages(concatenated, 3, 2),
            BATCH_RETRIEVAL_TIMEOUT_MS,
            "Example retrieval",
          )
        } catch (err) {
          console.warn("[useCompletion] passage retrieval failed:", err)
        }
        const knowledge = await knowledgeRequest
        noteBatchCompletionActivity(runId)

        // If we were superseded while awaiting searchPassages, bail out cleanly.
        if (isBatchCompletionCancelled(runId)) {
          for (const c of chunk) {
            dropLaneEntry(setPreviews, lk(c.id))
            dropLaneEntry(setCompleting, lk(c.id))
          }
          break
        }

        // AQU-153: same pair requirement as the single path — a passage hit
        // whose target is still empty is not an example, so it must not swell
        // the per-cell example count the editor shows.
        // AQU-1362: and no structural row — the same rule the single path
        // applies, so neither the panel nor the prompt offers a book title as
        // an example for a verse.
        const structuralIds = new Set(structuralExampleExclusions(corpusCells, chunk))
        const flatExamples: ScoredPair[] = retainTranslationPairs(
          passages.flatMap((p) =>
            p.cells.filter((c) => c.hit).map((c) => ({
              cellId: c.cellId, fileId: p.fileId, source: c.source, target: c.target,
              score: 1, matchedTokens: [], coverageWeight: 1,
            }))
          )
        ).filter((h) => !h.cellId || !structuralIds.has(h.cellId))
        const llmAuthor = modelName
        for (const c of chunk) {
          putLaneEntry(setExamples, lk(c.id), flatExamples)
          putLaneEntry(setCompleting, lk(c.id), "generating")
        }

        // AQU-2385: one mask per CALL — a single nonce and one ordinal
        // sequence across every cell in the chunk, so no two cells can mint
        // the same sentinel and a sentinel cannot be carried over from an
        // earlier call. Protected-markup (IDML) cells opt out, as in the
        // single path.
        const batchMask = createTagMask()
        const protections: TagProtection[] = chunk.map((c) =>
          protectPromptSource(idmlCompletionPromptSource(c, effectiveSourceText(c)), {
            mask: batchMask,
            protectedMarkup: Boolean(idmlCompletionSystemAddendum([c])),
          }),
        )

        const filledText = new Map<number, string>()
        const completedRe = /<v(\d+)>([\s\S]*?)<\/v\1>/g
        const consumeFull = (full: string) => {
          completedRe.lastIndex = 0
          let m: RegExpExecArray | null
          while ((m = completedRe.exec(full)) !== null) {
            const idx = Number(m[1])
            if (filledText.has(idx)) continue
            const cell = chunk[idx - 1]
            if (!cell) continue
            // Sentinels are put back before anything reads the text — the
            // preview a translator watches, and the value committed below.
            const text = restoreProtectedPreview(protections[idx - 1], m[2].trim())
            if (!idmlCompletionSystemAddendum([cell])) {
              putLaneEntry(setPreviews, lk(cell.id), text)
            }
            filledText.set(idx, text)
          }
        }

        // AQU-1386 §3: the approved discourse window, then whatever THIS run
        // has already drafted immediately before this chunk. Without the
        // second part, every chunk after the first starts its discourse cold —
        // `corpusCells` was read once before the loop, so call N+1 could never
        // see call N.
        //
        // In-run only. `inRunDrafts` is a local that dies with the run: nothing
        // is persisted, and the rule that unapproved text never becomes a
        // retrieval EXAMPLE is untouched — these rows are labelled as
        // unreviewed drafts in the prompt and excluded from the example pool
        // below, exactly like the approved window is.
        // This run's own cells are skipped: their fresh drafts come from
        // `inRunDrafts`, and the snapshot's older text for them is stale.
        const approvedContext = gatherPrecedingContext(
          corpusCells,
          chunk[0].id,
          draftContext.precedingTargetCells,
          false,
          runCellIds,
        )
        const precedingContext: PrecedingContextEntry[] = mergeInRunDraftContext(
          approvedContext,
          inRunDrafts,
          draftContext.precedingTargetCells,
        )
        // The global examples are one bounded pool across passage retrieval
        // and the local approved fallback. They stay separate from the
        // configured immediately preceding bilingual context window.
        const batchTopK = effectiveSettings.top_k ?? DEFAULT_APPROVED_EXAMPLE_COUNT
        const batchApprovedExamples = selectApprovedExamples(
          passageCandidates(passages),
          collectValidatedPairs(corpusCells, concatenated, batchTopK * 2),
          batchTopK,
          precedingContext,
          // AQU-1362: the drafted chunk, plus every structural row.
          [...chunk.map((cell) => cell.id), ...structuralIds],
        )
        const messages = buildBatchPrompt({
          sourceLanguage, targetLanguage,
          systemPrompt: DEFAULT_SYSTEM_PROMPT,
          cells: protections.map((p) => ({ source: p.promptSource })),
          examples: [],
          rules,
          ...(languageProfile && { languageProfile }),
          ...(styleInstructionsFor && {
            styleInstructions: unionStyleInstructions(chunk, styleInstructionsFor),
          }),
          knowledge,
          validatedPairs: batchApprovedExamples,
          exampleFormat: effectiveSettings.fewShotExampleFormat,
          instructions,
          precedingContext,
          systemAddendum: idmlCompletionSystemAddendum(chunk),
        })

        // AQU-361: a sub-batch call gets one retry before it's given up on.
        // Most failures here are transient (timeout, 5xx, flaky network) and
        // a single retry clears the large majority without materially
        // slowing the run.
        let result = ""
        let chunkFailed = false
        let lastErr: unknown
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            result = await complete({
              settings: effectiveSettings, session, projectId: batchProjectId, messages,
              stream: true,
              onChunk: (full) => {
                // Every delta proves the stream is alive (stall watchdog).
                noteBatchCompletionActivity(runId)
                consumeFull(full)
              },
              // AQU-235 fix: getBatchCompletionSignal(runId) returns an
              // already-aborted signal when this run has been superseded.
              signal: getBatchCompletionSignal(runId),
              // Model A/B: one batch request drafts every cell in the chunk; the
              // first gesture on any of them reports (server keeps one outcome).
              onAbAssignment: (ab) => {
                for (const c of chunk) noteAbAssignment(c.fileId, c.id, ab, analytics)
              },
            })
            lastErr = undefined
            break
          } catch (err) {
            // AbortError: user cancelled (or run superseded) — clear all
            // still-pending cells cleanly and stop the whole run (this is
            // the one case where not continuing is correct: the user asked
            // to stop, or a newer run has taken over).
            if (err instanceof DOMException && err.name === "AbortError") {
              for (let i = 0; i < chunk.length; i++) {
                const c = chunk[i]
                dropLaneEntry(setPreviews, lk(c.id))
                dropLaneEntry(setCompleting, lk(c.id))
              }
              chunkFailed = true
              lastErr = err
              break
            }
            lastErr = err
            // First attempt failed on a real error — retry once immediately.
          }
        }

        if (lastErr) {
          if (lastErr instanceof DOMException && lastErr.name === "AbortError") break

          // AQU-361: sub-batch failed twice (original + one retry). Skip this
          // chunk — mark its still-uncommitted cells as errored — and CONTINUE
          // to the next chunk rather than abandoning the rest of the file.
          // The overall run reports the failure via the progress summary
          // (see failCells below) instead of going quiet.
          //
          // AQU-2654: EVERY cell of the chunk is failed, including the ones
          // whose <vN> had already streamed in before the request died. This
          // branch saves nothing, so a cell it skipped here was left with a
          // spinner and a preview forever and was counted neither done nor
          // failed — the run then "finished" short with no account of it.
          const msg = lastErr instanceof Error ? lastErr.message : "Failed"
          setPreviews((p) => {
            const m = new Map(p)
            for (const c of chunk) m.delete(lk(c.id))
            return m
          })
          setCompleting((p) => {
            const m = new Map(p)
            for (const c of chunk) m.set(lk(c.id), "error")
            return m
          })
          setErrors((p) => {
            const m = new Map(p)
            for (const c of chunk) m.set(lk(c.id), msg)
            return m
          })
          failCells(chunk, msg)
          analytics.captureException(lastErr instanceof Error ? lastErr : new Error(String(lastErr)))
          chunkFailed = true
        }

        if (chunkFailed) continue

        noteBatchCompletionActivity(runId)
        consumeFull(result)

        // AQU-235 fix: only commit and increment done when this run is still
        // live. If superseded between the await and here, skip commits so the
        // cancelled run does not persist AI text or inflate run B's counter.
        if (isBatchCompletionCancelled(runId)) {
          for (let i = 0; i < chunk.length; i++) {
            const c = chunk[i]
            dropLaneEntry(setPreviews, lk(c.id))
            dropLaneEntry(setCompleting, lk(c.id))
          }
          break
        }

        const preparedDrafts: CompletedCellDraft[] = []
        for (let i = 0; i < chunk.length; i++) {
          const cell = chunk[i]
          const text = filledText.get(i + 1)
          // D11: a present-but-empty <vN></vN> is "no emitted content" just
          // like a missing tag — send it to the per-cell fallback instead of
          // committing an empty draft.
          if (text !== undefined && text.trim()) {
            try {
              // AQU-2385: detect → repair → quarantine for this cell's reply.
              const ladder = settleProtectedReply(protections[i], text)
              reportTagLadder("completeBatch", cell.id, ladder, {
                mode: "batch", model: modelName, provider,
              })
              const completed = await normalizeProtectedCompletionWithRepair(
                cell,
                ladder.value,
                async (messages) => complete({
                  settings: effectiveSettings,
                  session, projectId: batchProjectId,
                  messages: [...messages],
                  stream: false,
                  signal: getBatchCompletionSignal(runId),
                }),
              )
              preparedDrafts.push({
                cell,
                text: completed.valueHtml ?? completed.value,
                author: llmAuthor,
                provenance: draftProvenance(
                  "batch",
                  batchApprovedExamples,
                  undefined,
                  crypto.randomUUID(),
                ),
              })
            } catch (err) {
              if (err instanceof DOMException && err.name === "AbortError") throw err
              analytics.captureException(err instanceof Error ? err : new Error(String(err)))
              captureIdmlDraftRejection(analytics, [cell], err, "batch")
              dropLaneEntry(setPreviews, lk(cell.id))
              putLaneEntry(setCompleting, lk(cell.id), "error")
              putLaneEntry(setErrors, lk(cell.id), err instanceof Error ? err.message : "Failed")
              failCells([cell], err instanceof Error ? err.message : "Failed")
            }
          } else {
            fallbackQueue.push(cell)
          }
        }

        // Carry this chunk's fresh drafts into the next call's discourse
        // window (AQU-1386 §3), marked unreviewed so the prompt weighs them
        // below approved translations.
        for (const draft of preparedDrafts) {
          inRunDrafts.push({
            source: effectiveSourceText(draft.cell),
            target: draft.text,
            draft: true,
          })
        }
        // Only the tail is ever read, so keep only the tail: a 1000-cell run
        // would otherwise hold the whole file's source and target text here
        // for the run's duration.
        const draftWindow = Math.max(0, draftContext.precedingTargetCells)
        if (inRunDrafts.length > draftWindow) {
          inRunDrafts.splice(0, inRunDrafts.length - draftWindow)
        }

        // AQU-1145: a model response is already a bounded, coherent package.
        // Hand that package to the workspace once so it can apply one store
        // mutation, one outbox transaction, and one refresh. The scalar path
        // remains the compatibility fallback for callers that have not wired
        // the batch persistence callback yet.
        let commitResults: CommitCompletedCellsResult = []
        if (preparedDrafts.length > 0) {
          if (commitCompletedCells) {
            try {
              commitResults = await commitCompletedCells(preparedDrafts)
            } catch (err) {
              if (err instanceof DOMException && err.name === "AbortError") throw err
              commitResults = preparedDrafts.map(() => ({ status: "rejected", reason: err }))
            }
          } else {
            // Preserve the scalar callback's established ordering and
            // cancellation boundary until its caller wires the batch seam.
            for (const draft of preparedDrafts) {
              try {
                await commitCompletedCell?.(
                  draft.cell,
                  draft.text,
                  draft.author,
                  draft.provenance,
                )
                commitResults.push({ status: "fulfilled", value: undefined })
              } catch (err) {
                if (err instanceof DOMException && err.name === "AbortError") throw err
                commitResults.push({ status: "rejected", reason: err })
              }
              if (isBatchCompletionCancelled(runId)) break
            }
          }
        }

        // AQU-235: a superseding run owns the progress store. Persistence may
        // already have completed, but this stale run must not update counters.
        if (isBatchCompletionCancelled(runId)) {
          for (const draft of preparedDrafts) {
            dropLaneEntry(setPreviews, lk(draft.cell.id))
            dropLaneEntry(setCompleting, lk(draft.cell.id))
          }
          break
        }

        // AQU-2654: the chunk's outcome is ONE transition — one update per
        // per-cell map and one progress-store emit for all ten cells, instead
        // of a setState and a store notify per cell.
        const savedIds: string[] = []
        const rejected: Array<{ cell: CellData; message: string }> = []
        for (let i = 0; i < preparedDrafts.length; i++) {
          const cell = preparedDrafts[i].cell
          const outcome = commitResults[i] ?? {
            status: "rejected" as const,
            reason: new Error("Batch commit returned no result for this cell"),
          }
          if (outcome.status === "fulfilled") {
            savedIds.push(cell.id)
            continue
          }
          const err = outcome.reason
          analytics.captureException(err instanceof Error ? err : new Error(String(err)))
          captureIdmlDraftRejection(analytics, [cell], err, "batch")
          rejected.push({ cell, message: err instanceof Error ? err.message : "Failed" })
        }
        setPreviews((p) => {
          const m = new Map(p)
          for (const draft of preparedDrafts) m.delete(lk(draft.cell.id))
          return m
        })
        setCompleting((p) => {
          const m = new Map(p)
          for (const id of savedIds) m.delete(lk(id))
          for (const { cell } of rejected) m.set(lk(cell.id), "error")
          return m
        })
        if (rejected.length > 0) {
          setErrors((p) => {
            const m = new Map(p)
            for (const { cell, message } of rejected) m.set(lk(cell.id), message)
            return m
          })
        }
        recordBatchCompletionDone(runId, savedIds)
        recordBatchCompletionFailed(runId, rejected.map(({ cell, message }) => ({
          cellId: cell.id,
          ...(cell.cellLabel ? { label: cell.cellLabel } : {}),
          reason: message,
        })))

        // AQU-1656: one trail record per model call, covering only the cells
        // that actually committed.
        const recorded = preparedDrafts.filter((_, i) => commitResults[i]?.status === "fulfilled")
        if (recorded.length > 0) {
          recordModelCall?.({
            callId: crypto.randomUUID(),
            kind: "draft",
            mode: "batch",
            model: modelName,
            provider,
            messages,
            rawOutput: result,
            cells: recorded.map((d) => ({
              interventionId: d.provenance.interventionId ?? crypto.randomUUID(),
              fileId: d.cell.fileId,
              cellId: d.cell.id,
              basedOnEventId: d.cell.targetEventId ?? null,
              output: d.text,
              exampleCellIds: d.provenance.exampleIds,
            })),
          })
        }

        // If we broke out of the inner loop due to supersession, stop chunks.
        if (isBatchCompletionCancelled(runId)) break

        analytics.capture("ai batch translation chunk completed", {
          provider,
          model: modelName,
          cell_count: chunk.length,
          filled_count: filledText.size,
          fallback_count: chunk.length - filledText.size,
          example_count: batchApprovedExamples.length,
          validated_pair_count: batchApprovedExamples.length,
          rule_count: (rules ?? []).filter((r) => r.enabled).length,
        })
      }

      // Per-cell fallback for any cells whose <vN> never closed — only if not cancelled.
      if (!isBatchCompletionCancelled(runId)) {
        for (const cell of fallbackQueue) {
          if (isBatchCompletionCancelled(runId)) break
          // AQU-235 fix: thread the batch signal into completeSingle so it is
          // visible to Stop during a batch. getBatchCompletionSignal(runId)
          // returns an already-aborted signal if this run has been superseded.
          noteBatchCompletionActivity(runId)
          const committed = await completeSingle(cell, getBatchCompletionSignal(runId))
          // Only count if the run is still live after the await — and count it
          // where it actually landed: a fallback that failed (empty draft,
          // enqueue rejection) must not inflate the "done" tally.
          if (!isBatchCompletionCancelled(runId)) {
            if (committed) recordBatchCompletionDone(runId, [cell.id])
            else failCells([cell], "The model returned no usable translation for this cell")
          }
        }
      } else {
        // Clear pending fallback cells without erroring them.
        for (const cell of fallbackQueue) {
          dropLaneEntry(setPreviews, lk(cell.id))
          dropLaneEntry(setCompleting, lk(cell.id))
        }
      }
    } catch (err) {
      // AQU-2654: nothing may leave this loop without a terminal state. An
      // AbortError is the user's Stop (or a superseding run) and ends as
      // "stopped"; anything else is the loop itself dying — it used to escape
      // as an unhandled rejection while `finally` wiped the banner, so the
      // run looked finished. Record it and say so.
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        runError = err
        analytics.captureException(err instanceof Error ? err : new Error(String(err)))
      }
    } finally {
      // No cell of this run may keep a spinner or a preview once the loop is
      // over, whichever way it ended ("error" entries are kept: they carry
      // the per-cell message). The exception is a run that was superseded by
      // one that is drafting right now (retry / resume): those cells' state
      // belongs to the new run.
      const supersededByLiveRun =
        getCurrentBatchRunId() !== runId && getCompletionBatchProgress()?.finished === false
      if (!supersededByLiveRun) setPreviews((p) => {
        if (!cells.some((c) => p.has(lk(c.id)))) return p
        const m = new Map(p)
        for (const c of cells) m.delete(lk(c.id))
        return m
      })
      if (!supersededByLiveRun) setCompleting((p) => {
        const live = cells.filter((c) => {
          const state = p.get(lk(c.id))
          return state !== undefined && state !== "error"
        })
        if (live.length === 0) return p
        const m = new Map(p)
        for (const c of live) m.delete(lk(c.id))
        return m
      })
      // The ONE exit: done / stopped / failed, kept on screen until dismissed.
      // No-op for a superseded run — run A cannot end run B's progress.
      finishBatchCompletion(runId, runError !== undefined ? { error: runError } : {})
      memMark(`completeBatch.end(${cells.length}c)`)
    }
  }, [effectiveSettings, isConfigured, isAvailable, sourceLanguage, targetLanguage, searchPassages, session, provider, modelName, completeSingle, commitCompletedCell, commitCompletedCells, rules, styleInstructionsFor, getAllCells, instructions, draftContext, draftProvenance, lk, recordModelCall, languageProfile, analytics, batchProjectId, knowledgeFor])

  // AQU-2654: "retry the remainder" / "resume" run through the driver of the
  // workspace that is mounted NOW. The status surface only knows cell ids; the
  // live cells — and whether they still need a draft — are resolved here, so a
  // cell that was drafted meanwhile is never drafted twice.
  useEffect(() => {
    if (!batchProjectId) return
    return registerBatchCompletionResumer(batchProjectId, (cellIds) => {
      const wanted = new Set(cellIds)
      const pending = getAllCells().filter((c) => wanted.has(c.id) && !c.translated.trim())
      if (pending.length === 0) return false
      void completeBatch(pending)
      return true
    })
  }, [batchProjectId, getAllCells, completeBatch])

  // completeParagraph: draft a whole paragraph group as ONE model call, fan results
  // out to per-cell commits via the existing commitCompletedCell path (D3, D11).
  const completeParagraph = useCallback(async (startCellId: string, signal?: AbortSignal) => {
    if (!isConfigured || !isAvailable) return

    // 1. Identify paragraph group from the starting cell.
    const cells = getAllCells()
    const groupIds = paragraphGroupForCell(cells, startCellId)
    if (!groupIds.length) {
      console.warn("[useCompletion] completeParagraph: cell not found in any paragraph group", startCellId)
      return
    }

    const groupCells = groupIds
      .map((id) => cells.find((c) => c.id === id))
      .filter((c): c is CellData => c !== undefined)

    if (!groupCells.length) return

    // AQU (p1-paragraph-ui-wiring, coordinator adjudication): a paragraph
    // draft must NEVER overwrite an already-validated cell — the confirm
    // dialog promises "cells already validated are skipped," matching the
    // single-cell UI (the Regenerate rail button is likewise hidden once
    // cell.status === "validated"). Validated cells are excluded from the
    // model request entirely (not just the commit step) so the protocol
    // never even asks for them; parseParagraphResponse only reconciles
    // `expectedIds`, so leaving them out never flags them missing.
    const draftCells = groupCells.filter((c) => c.status !== "validated")

    if (!draftCells.length) {
      // Every cell in the group is already validated — nothing to draft.
      return
    }

    // Mark only the cells actually being drafted as "generating". Validated
    // cells are left untouched (no pulsing ring — they were never queued).
    for (const c of draftCells) putLaneEntry(setCompleting, lk(c.id), "generating")

    // Track which cells were actually committed so a mid-loop commit failure
    // does NOT relabel already-persisted cells as errored (declared outside the
    // try so the catch can read it).
    const committedIds = new Set<string>()

    try {
      // 2. Gather discourse window: preceding committed TARGET context (D4).
      // Left-context is the COMMITTED TARGET of preceding paragraphs (not source): this is what
      // gives real discourse flow — connectives and participant reference that follow what was
      // actually said in the target language. Falls back to source before anything is committed. (D4)
      const precedingContext = gatherPrecedingContext(
        cells,
        startCellId,
        draftContext.precedingTargetCells,
      )

      const topK = effectiveSettings.top_k ?? DEFAULT_APPROVED_EXAMPLE_COUNT
      const concatenated = draftCells.map((c) => effectiveSourceText(c)).join(" ")

      // Retrieve passage examples for the paragraph's source text.
      const knowledgeRequest = knowledgeFor(draftCells)
      let passages: import("./useSearchIndex").PassageHit[] = []
      try {
        passages = await searchPassages(concatenated, 3, 2)
      } catch (err) {
        console.warn("[useCompletion] completeParagraph: passage retrieval failed:", err)
      }

      const approvedExamples = selectApprovedExamples(
        passageCandidates(passages),
        collectValidatedPairs(cells, concatenated, topK * 2),
        topK,
        precedingContext,
        // AQU-1362: the drafted group, plus every structural row.
        [...groupCells.map((cell) => cell.id), ...structuralExampleExclusions(cells, draftCells)],
      )

      // AQU-2385: one mask per CALL covers the whole paragraph group — the
      // requested cells and the locked reference segments alike, so the model
      // sees one consistent sentinel vocabulary. Protected-markup (IDML) cells
      // opt out and keep their own anchor contract.
      const paragraphMask = createTagMask()
      const paragraphProtections = new Map<string, TagProtection>(
        groupCells.map((c) => [
          c.id,
          protectPromptSource(idmlCompletionPromptSource(c, effectiveSourceText(c)), {
            mask: paragraphMask,
            protectedMarkup: Boolean(idmlCompletionSystemAddendum([c])),
          }),
        ]),
      )

      // 3. Build the paragraph prompt.
      const messages = buildParagraphPrompt({
        sourceLanguage,
        targetLanguage,
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        // Full group, IN POSITION (coordinator adjudication): a validated
        // cell mid-group must not leave a silent gap that makes its drafted
        // neighbors read as artificially adjacent. Locked (validated) cells
        // carry `lockedTarget` so buildParagraphPrompt renders them as a
        // reference segment instead of a `<c id>` tag — they are never
        // requested from the model.
        cells: groupCells.map((c) => {
          const protection = paragraphProtections.get(c.id)
          return {
            cellId: c.id,
            source: protection?.promptSource ?? idmlCompletionPromptSource(c, effectiveSourceText(c)),
            ...(c.status === "validated"
              // The reference target is masked with the SAME mask, so a locked
              // segment does not show the model real markup beside sentinels.
              ? { lockedTarget: protection && c.translated
                  ? protectPromptSource(c.translated, { mask: paragraphMask }).promptSource
                  : c.translated }
              : {}),
          }
        }),
        examples: [],
        knowledge: await knowledgeRequest,
        validatedPairs: approvedExamples,
        rules,
        ...(languageProfile && { languageProfile }),
        ...(styleInstructionsFor && {
          styleInstructions: unionStyleInstructions(groupCells, styleInstructionsFor),
        }),
        instructions,
        exampleFormat: effectiveSettings.fewShotExampleFormat,
        precedingContext,
        // Following-source context (right side of discourse window, D4): the
        // source of cells after the paragraph group, same file. Reuses the
        // preceding budget as a symmetric window size for v1.
        // SWARM-TODO(p1-followups): split into its own followingSourceCells budget + settings UI (D10).
        followingSource: gatherFollowingSource(
          cells,
          groupIds[groupIds.length - 1],
          draftContext.precedingTargetCells,
        ),
        systemAddendum: idmlCompletionSystemAddendum(draftCells),
      })

      // 4. Call model (on-complete; progressive streaming disabled for Frontier per spec).
      const result = await complete({
        settings: effectiveSettings,
        session, projectId: batchProjectId,
        messages,
        // SWARM-TODO(p1-draft): enable progressive streaming here once Frontier SSE fix ships
        // (the tag format already supports it — see paragraph-protocol.ts).
        stream: false,
        signal,
        // Model A/B: the paragraph request drafts the whole group.
        onAbAssignment: (ab) => {
          for (const c of draftCells) noteAbAssignment(c.fileId, c.id, ab, analytics)
        },
      })

      // 5. Parse + reconcile LOUDLY (D11). Validated cells were excluded from
      // the request above, so they're correctly absent from `expectedIds` —
      // parseParagraphResponse never flags them missing.
      const expectedIds = draftCells.map((c) => c.id)
      const { mapped, missing, extra } = parseParagraphResponse(result, expectedIds)

      // Surface extra (unknown) tags as a warning — never commit them.
      if (extra.length) {
        const msg = `[completeParagraph] extra/unknown cell ids in model response (discarded): ${extra.join(", ")}`
        console.warn(msg)
        // Surface in hook errors so callers can show a toast/badge if desired.
        for (const id of extra) {
          putLaneEntry(setErrors, lk(id), `Unknown tag in response: ${id}`)
        }
      }

      // Surface missing cells as warnings — they are flagged, NEVER committed empty.
      if (missing.length) {
        const msg = `[completeParagraph] cells missing from model response (not committed): ${missing.join(", ")}`
        console.warn(msg)
        for (const id of missing) {
          putLaneEntry(setErrors, lk(id), `Cell not translated by model: ${id}`)
          // Clear the "generating" spinner for the missing cell.
          dropLaneEntry(setCompleting, lk(id))
        }
      }

      // 6. Fan out: commit each mapped cell via the EXISTING commitCompletedCell path.
      const llmAuthor = modelName
      const paragraphExampleIds = uniqueExampleIds(approvedExamples.map((example) => example.cellId))
      const recordedCells: ModelCallRecord["cells"] = []
      for (const { cellId, text } of mapped) {
        const cell = draftCells.find((c) => c.id === cellId)
        if (!cell) continue
        // D11 trust-killer guard: a present-but-empty tag (<c id="…"></c>) is
        // "no emitted content" just like a missing tag — flag it and NEVER commit
        // an empty cell. parseParagraphResponse reports the tag as present (mapped),
        // but the don't-commit-empty policy lives here in the draft path.
        if (!text.trim()) {
          console.warn(`[completeParagraph] empty content for cell (not committed): ${cellId}`)
          putLaneEntry(setErrors, lk(cellId), `Cell not translated by model: ${cellId}`)
          dropLaneEntry(setCompleting, lk(cellId))
          continue
        }
        // AQU-2217: a refusal inside a present tag is "no translation" just
        // like an empty one — flag it and NEVER commit the boilerplate.
        if (isRefusalReply(text)) {
          console.warn(`[completeParagraph] model refused for cell (not committed): ${cellId}`)
          analytics.capture("ai translation refused", {
            provider,
            model: modelName,
            mode: "paragraph",
            source_language: sourceLanguage,
            target_language: targetLanguage,
            regenerate: false,
          })
          putLaneEntry(setErrors, lk(cellId), REFUSAL_ERROR_MESSAGE)
          dropLaneEntry(setCompleting, lk(cellId))
          continue
        }
        // AQU-2385, rungs 2-4: restore this cell's tags, then detect →
        // repair → quarantine. An unverifiable draft still commits
        // unvalidated and is flagged by the export fidelity report.
        const paragraphProtection = paragraphProtections.get(cellId)
        const settledText = paragraphProtection
          ? (() => {
              const ladder = settleProtectedReply(paragraphProtection, text)
              reportTagLadder("completeParagraph", cellId, ladder, {
                mode: "paragraph", model: modelName, provider,
              })
              return ladder.value
            })()
          : text
        if (!idmlCompletionSystemAddendum([cell])) {
          putLaneEntry(setPreviews, lk(cellId), settledText)
        }
        const completed = await normalizeProtectedCompletionWithRepair(
          cell,
          settledText,
          async (messages) => complete({
            settings: effectiveSettings,
            session, projectId: batchProjectId,
            messages: [...messages],
            stream: false,
            signal,
          }),
        )
        const interventionId = crypto.randomUUID()
        const committedText = completed.valueHtml ?? completed.value
        await commitCompletedCell?.(
          cell,
          committedText,
          llmAuthor,
          draftProvenance("paragraph", approvedExamples, undefined, interventionId),
        )
        committedIds.add(cellId)
        recordedCells.push({
          interventionId,
          fileId: cell.fileId,
          cellId: cell.id,
          basedOnEventId: cell.targetEventId ?? null,
          output: committedText,
          exampleCellIds: paragraphExampleIds,
        })
        dropLaneEntry(setPreviews, lk(cellId))
        dropLaneEntry(setCompleting, lk(cellId))
      }

      if (recordedCells.length > 0) {
        recordModelCall?.({
          callId: crypto.randomUUID(),
          kind: "draft",
          mode: "paragraph",
          model: modelName,
          provider,
          messages,
          rawOutput: result,
          cells: recordedCells,
        })
      }

      analytics.capture("ai paragraph translation completed", {
        provider,
        model: modelName,
        source_language: sourceLanguage,
        target_language: targetLanguage,
        group_size: groupCells.length,
        drafted_count: draftCells.length,
        skipped_validated_count: groupCells.length - draftCells.length,
        mapped_count: mapped.length,
        committed_count: committedIds.size,
        missing_count: missing.length,
        extra_count: extra.length,
      })
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        for (const c of draftCells) {
          dropLaneEntry(setPreviews, lk(c.id))
          dropLaneEntry(setCompleting, lk(c.id))
        }
        return
      }
      analytics.captureException(err instanceof Error ? err : new Error(String(err)))
      captureIdmlDraftRejection(analytics, draftCells, err, "paragraph")
      const msg = err instanceof Error ? err.message : "Failed"
      for (const c of draftCells) {
        // Don't relabel a cell that was already committed before the failure —
        // its AI draft is persisted; only the still-uncommitted cells errored.
        if (committedIds.has(c.id)) {
          dropLaneEntry(setCompleting, lk(c.id))
          continue
        }
        putLaneEntry(setCompleting, lk(c.id), "error")
        putLaneEntry(setErrors, lk(c.id), msg)
      }
    }
  }, [effectiveSettings, isConfigured, isAvailable, sourceLanguage, targetLanguage, searchPassages, session, provider, modelName, commitCompletedCell, rules, styleInstructionsFor, getAllCells, instructions, draftContext, draftProvenance, lk, recordModelCall, languageProfile, analytics, batchProjectId, knowledgeFor])

  /**
   * AQU-913: forget a cell's failure entirely — the visible message AND the
   * per-cell `"error"` status that rides alongside it. Until this existed the
   * only thing that cleared either was starting a new attempt on the same cell,
   * so a stuck `completing: "error"` entry kept the cell looking failed
   * downstream long after the message had served its purpose.
   *
   * Deliberately narrow: an in-flight attempt ("searching"/"generating") is
   * left alone, so dismissing a stale error can never cancel a live draft.
   */
  const clearCellError = useCallback((cellId: string) => {
    dropLaneEntryIfPresent(setErrors, lk(cellId))
    setCompleting((p) => {
      if (p.get(lk(cellId)) !== "error") return p
      const next = new Map(p)
      next.delete(lk(cellId))
      return next
    })
  }, [lk])

  const examplesForLane = useMemo(() => sliceCompletionLaneMap(examples, lane), [examples, lane])
  const previewsForLane = useMemo(() => sliceCompletionLaneMap(previews, lane), [previews, lane])
  const completingForLane = useMemo(() => sliceCompletionLaneMap(completing, lane), [completing, lane])
  const errorsForLane = useMemo(() => sliceCompletionLaneMap(errors, lane), [errors, lane])

  return { completeSingle, alignCellStyles, askAlignStyles, alignStylesModel: { model: modelName, provider }, prepareSingleEvidence, prefetchSingleEvidence, completeBatch, completeParagraph, cancelCompletion: cancelBatchCompletion, clearCellError, isConfigured, isAvailable, completing: completingForLane, examples: examplesForLane, errors: errorsForLane, previews: previewsForLane }
}
