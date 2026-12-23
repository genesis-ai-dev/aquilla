// Effective-prompt preview for the Agent API (AQU-1230).
//
//   GET /api/v1/external/projects/:projectId/cells/:cellId/prompt-preview
//     [?targetLang=<lane>]  — '' (default lane) when omitted, same convention
//                             as cells.target_lang / the branching-search route
//     [?fileId=<id>]        — disambiguates a cell_id that exists in more than
//                             one file; otherwise the lowest-ordered match wins
//
// Why this exists: an agent can already PATCH the prompt-shaping settings
// (translationInstructions, draftingSettings, rules — see
// commands-patch-settings.ts) but had no way to see what the copilot actually
// receives after injection. Tuning was change-a-setting-then-guess. This route
// closes the loop: it returns the assembled messages plus the labeled parts
// they were built from, so cause→effect is observable.
//
// FIDELITY IS THE WHOLE POINT. This module does not re-implement prompt
// assembly. It gathers the same inputs the editor gathers and hands them to
// the SAME builders (src/lib/completion/prompt-build.ts — extracted from
// completion-service.ts for exactly this) and the SAME retrieval primitive
// (AD-13 branching search, lib/branching-search/*, which the copilot reaches
// through GET /branching-search). Terminology compiles through the shared
// core (src/lib/terminology/compile-core.ts) the editor's compileConceptsToRules
// wraps. If the copilot's assembly changes, this changes with it.
//
// Mirrors `useCompletion.completeSingle` / `prepareSingleEvidence`
// (src/hooks/useCompletion.ts). Two documented departures, both because the
// editor's own value is unavailable or inapplicable server-side:
//   - The corpus for the validated-pair FALLBACK is the cell's FILE (the
//     editor's `cellStore.getAllCellViews()` holds the open file's cells).
//   - No `systemAddendum` / `preSourceBlock`: those come from footnote and
//     IDML decomposition of the live editor buffer. A cell whose source
//     carries USFM footnote markers gets a `warnings` entry saying the real
//     draft call will add a footnote instruction block.
// Per-device provider overrides (user Settings, localStorage) are likewise
// invisible to the server; `generation` reports the PROJECT's configuration.
//
// AQU-2342: the role text is always DEFAULT_SYSTEM_PROMPT (no longer
// project-editable); the project's own guidance is the ONE instructions block
// (`settings.translationInstructions`, or the legacy sources composed on read
// by resolveTranslationInstructions — the same call the editor makes).
//
// AQU-2404: because that role text is fixed, a project that still stores a
// customized `systemPrompt` gets a `warnings` entry saying where its text
// actually went (into `parts.instructions` by migrate-on-read, or nowhere at
// all once `translationInstructions` is stored) rather than a silently default
// `parts.base`. The preview is the tool that proves a setting landed, so a
// setting that lands nowhere has to be said out loud.
//
// Role floor: VIEWER, same as every other external read — this is a read of
// configuration the caller can already read piecemeal (/projects, settings),
// assembled. It performs no writes and mints no drafts.

import { externalError } from "./errors"
import {
  loadProjectVirtualSourceFiles,
  loadVirtualSourceFile,
  type LoadedVirtualFile,
} from "../../../db/shared/virtual-source-store"
import { laneLanguage } from "../../../src/lib/lanes/lane-display"
import { laneLanguageForTag } from "../../../src/lib/lanes/lane-language"
import { stripTrailingBareMarkers } from "../../../src/lib/completion/strip-trailing-usfm-markers"
import { targetLaneDualReadBinds, targetLaneDualReadSql } from "../events/lane-id-sql"
import { branchingSearch } from "../lib/branching-search/algorithm"
import { loadCorpus } from "../lib/branching-search/corpus"
import { DEFAULT_EXAMPLE_VALIDATION, exampleValidationLevel } from "../../../db/shared/drafting-settings"
import {
  applyBranchingSearchDefaults,
  loadBranchingSearchSettings,
} from "../lib/branching-search/settings"
import { resolveLane } from "../../../db/shared/lane-ref"
import { loadProjectSettings } from "../../../db/shared/projects"
import {
  legacySystemPromptSetting,
  loadTranslationInstructions,
} from "../../../db/shared/load-translation-instructions"
import { customSystemPromptText } from "../../../db/shared/translation-instructions"
import { listProjectLanes } from "../../../db/shared/lanes"
import { retrieveKnowledgeForDrafting } from "../../../db/shared/knowledge"
import { knowledgeBlock } from "../../../db/shared/prompt-blocks"
import { styleInstructionsForCells } from "../../../db/shared/style-instructions"
import { readLanguageProfile } from "../../../db/shared/language-profile"
import { conceptsForLane, mapSubscribedConceptLanes } from "../../../src/lib/terminology/rendering-lane"
import {
  buildChecksBlock,
  buildPrompt,
  buildTerminologyBlock,
  DEFAULT_APPROVED_EXAMPLE_COUNT,
  DEFAULT_MAX_INJECTED_TERMS,
  DEFAULT_SYSTEM_PROMPT,
  instructionsPromptBlock,
  selectApprovedExamples,
  selectInjectedTerms,
  type ChatMessage,
  type InjectedTerm,
  type PromptRule,
  type ValidatedPair,
} from "../../../src/lib/completion/prompt-build"
import {
  compileConceptsToRulesCore,
  type CompiledConcept,
  type CompileLabels,
} from "../../../src/lib/terminology/compile-core"

/** Ceiling on retrieved few-shot examples, matching the branching-search
 *  route's MAX_TOP_K so a hand-set `top_k` cannot turn a preview into a
 *  full-corpus scan. */
const MAX_TOP_K = 50

/** How many preceding cells to consider when the project has no
 *  `draftContext` setting — DEFAULT_DRAFT_CONTEXT.precedingTargetCells
 *  (src/lib/completion/draft-context.ts). */
const DEFAULT_PRECEDING_TARGET_CELLS = 5

/** Hard cap on the discourse window regardless of the stored setting; the
 *  window is rendered verbatim into the prompt. */
const MAX_PRECEDING_TARGET_CELLS = 50

/**
 * Rule `name`/`description` are display strings and are NOT injected into the
 * prompt (buildRulesBlock reads only `check`), so the worker compiles with
 * plain-English stand-ins rather than pulling the SPA's 2.9 MB i18n catalogs
 * into the bundle. The `check` shapes — the part that reaches the model — are
 * byte-identical to the editor's.
 */
const WORKER_COMPILE_LABELS: CompileLabels = {
  approvedName: (term) => `Terminology: ${term}`,
  approvedDescription: (term, renderings) =>
    `"${term}" must be rendered as one of: ${renderings}`,
  forbiddenName: (term) => `Terminology (forbidden): ${term}`,
  forbiddenDescription: (rendering, term) =>
    `"${rendering}" is a forbidden rendering of "${term}"`,
}

export interface PromptPreviewEnv {
  AQUILLA_PG?: AquillaDb
  /** AQU-2459 Phase B: R2 bucket holding revision manifests for virtual source files. */
  SNAPSHOTS?: R2Bucket
}

interface CellRow {
  file_id: string
  canonical_ref: string | null
  value: string
  medium: string | null
  transcription: string | null
  sequence_index: number | null
}

interface ContextRow {
  cell_id: string
  value: string
  medium: string | null
  transcription: string | null
  sequence_index: number | null
  target_value: string | null
  target_validated: number | null
}

/**
 * The cell's SEMANTIC source text. Mirrors `effectiveSourceText`
 * (src/lib/cell-text.ts): an imported media section speaks through its
 * TRANSCRIPT — `value` holds the import filename, which is never legitimate
 * source text — so an untranscribed section has none. That module cannot be
 * imported here (its type graph reaches `@/` aliases sync-worker's tsconfig
 * does not map), so the two-line rule is restated; keep them in step.
 */
function effectiveSource(row: {
  value: string
  medium: string | null
  transcription: string | null
}): string {
  if ((row.medium ?? "text") !== "media") return stripTrailingBareMarkers(row.value)
  return row.transcription?.trim() ? stripTrailingBareMarkers(row.transcription) : ""
}

/** Read a top-level settings key as a plain object, tolerating junk. */
function objectSetting(
  settings: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const value = settings[key]
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function stringSetting(settings: Record<string, unknown>, key: string): string {
  const value = settings[key]
  return typeof value === "string" ? value : ""
}

/** A prompt-injectable rule that also carries the AQU-609 lane scoping fields.
 *  `TranslationRule` (and the compiled terminology rules) satisfy this. */
type ScopedPromptRule = PromptRule & { scope?: string; lane?: string }

/** Rules stored in a settings blob, defensively narrowed. Anything that is not
 *  a rule-shaped object is dropped rather than 500ing a read. */
function rulesSetting(settings: Record<string, unknown>, key: string): ScopedPromptRule[] {
  const value = settings[key]
  if (!Array.isArray(value)) return []
  return value.filter(
    (r): r is ScopedPromptRule =>
      !!r && typeof r === "object" && "check" in r && "enabled" in r,
  )
}

/** AQU-609 lane filter — the same predicate as `rulesForLane`
 *  (src/lib/rules/rule-engine.ts): lane-scoped rules apply only in their own
 *  lane; org, project, builtin and terminology rules apply in every lane. */
function forLane(rules: ScopedPromptRule[], lane: string): ScopedPromptRule[] {
  return rules.filter((r) => r.scope !== "lane" || (r.lane ?? "") === lane)
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? Math.floor(value) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** Labeled description of one injected term, so a caller can see WHICH
 *  terminology entry produced a line in the rules block. Re-exported from the
 *  shared builder: since AQU-2209 this list IS the builder's selection — the
 *  concepts present in this cell's source — not the whole termbase. */
export type { InjectedTerm }

export interface PromptPreviewBody {
  projectId: string
  fileId: string
  cellId: string
  targetLang: string
  sourceLanguage: string
  targetLanguage: string
  /** The cell's effective source text — what the final `Source:` line carries. */
  sourceText: string
  /** The assembled messages, exactly as the copilot would send them. */
  messages: ChatMessage[]
  /** The same content, labeled by where it came from. */
  parts: {
    /** The FIXED role text after {sourceLanguage}/{targetLanguage}
     *  substitution, before any injection. Not project-editable since
     *  AQU-2342: a stored `systemPrompt` does not replace this, and a project
     *  that still holds one gets a `warnings` entry saying so (AQU-2404). */
    base: string
    /** The project-instructions block (AQU-2342), or "" when the project has
     *  none. Sits right after `base`. */
    instructions: string
    /** AQU-2342: the Checks hint — org, project and lane rules, the style
     *  rules in force for this cell (approved + enabled only) and the filled
     *  Language-profile slots — or "" when nothing can be hinted. Sits after
     *  `instructions`. The same builder every drafting path uses. */
    checks: string
    /** AQU-2342: the Terminology block — only the glossary concepts that occur
     *  in this cell's source (`injectedTerms`), with their notes — or "". */
    terminology: string
    /** AQU-2022: passages of the project's uploaded documents that share words
     *  with this cell's source, or "" when `knowledgeBaseEnabled` is off or
     *  nothing matches. Sits after `terminology`. */
    knowledge: string
    injectedTerms: InjectedTerm[]
    examples: ValidatedPair[]
    precedingContext: { source: string; target: string }[]
    /** @deprecated AQU-2342 compat alias, kept for one release: the same text
     *  as `instructions`. Read `instructions`. */
    brief: string
    /** @deprecated AQU-2342 compat alias, kept for one release: the rule hints
     *  of `checks` without the style rules, then `terminology` — what the old
     *  rules block covered. Read `checks` and `terminology`. */
    rules: string
    /** @deprecated AQU-2342 compat alias, kept for one release: the style-rule
     *  lines of `checks` on their own. Read `checks`. */
    styleRules: string
  }
  /** What the draft call would be made WITH (project configuration; a
   *  per-device provider override in user Settings is invisible here). */
  generation: {
    provider: string
    model: string
    temperature: number | null
    maxTokens: number | null
    exampleFormat: string
    topK: number
  }
  retrieval: {
    /** AD-13 branching search, validated-only, excluding this cell. */
    primitive: "branching-search"
    topK: number
    corpusSize: number
    upstreamProjectId: string | null
    /** Retrieved before the validated-cell fallback filled remaining slots. */
    retrievedCount: number
  }
  /** Non-fatal notes: things the real draft call adds that a read cannot. */
  warnings: { code: string; message: string }[]
}

/**
 * Build the preview. Split from the route handler so tests can drive it
 * against a seeded DB without minting a credential.
 */
export async function buildPromptPreview(
  db: AquillaDb,
  args: { projectId: string; cellId: string; targetLang: string; fileId?: string; r2?: R2Bucket },
): Promise<{ ok: true; body: PromptPreviewBody } | { ok: false; response: Response }> {
  const { projectId, cellId, targetLang } = args

  // ── the cell itself ──────────────────────────────────────────────────────
  const cellSql =
    "SELECT file_id, canonical_ref, value, medium, transcription, sequence_index " +
    "FROM cells WHERE project_id = ? AND cell_id = ? AND side = 'source'" +
    (args.fileId ? " AND file_id = ?" : "") +
    " ORDER BY file_id LIMIT 1"
  const cellBinds: unknown[] = args.fileId
    ? [projectId, cellId, args.fileId]
    : [projectId, cellId]
  let cell = await db.prepare(cellSql).bind(...cellBinds).first<CellRow>()
  let virtualFile: LoadedVirtualFile | null = null
  if (!cell && args.r2) {
    if (args.fileId) {
      virtualFile = await loadVirtualSourceFile(db, args.r2, projectId, args.fileId)
      const vr = virtualFile?.byCellId.get(cellId)
      if (vr) {
        cell = {
          file_id: vr.file_id,
          canonical_ref: vr.canonical_ref,
          value: vr.value,
          medium: vr.medium,
          transcription: vr.transcription,
          sequence_index: vr.sequence_index,
        }
      }
    } else {
      const vfs = await loadProjectVirtualSourceFiles(db, args.r2, projectId)
      for (const vf of vfs) {
        const vr = vf.byCellId.get(cellId)
        if (vr) {
          virtualFile = vf
          cell = {
            file_id: vr.file_id,
            canonical_ref: vr.canonical_ref,
            value: vr.value,
            medium: vr.medium,
            transcription: vr.transcription,
            sequence_index: vr.sequence_index,
          }
          break
        }
      }
    }
  }
  if (!cell) {
    return {
      ok: false,
      response: externalError("not_found", "no source cell with that id in this project", 404),
    }
  }
  if (!virtualFile && args.r2) {
    virtualFile = await loadVirtualSourceFile(db, args.r2, projectId, cell.file_id)
  }
  const fileId = cell.file_id
  const sourceText = effectiveSource(cell)

  // ── settings ─────────────────────────────────────────────────────────────
  const { settings, lanes } = await loadProjectSettings(db, projectId)
  // AQU-2259: the team's drafting settings (`draftingSettings`: retrieval,
  // example format, provider, model, sampling). Each of its fields wins over
  // the older nested `completionSettings` copy, which the SPA no longer
  // writes.
  const completion = {
    ...objectSetting(settings, "completionSettings"),
    ...objectSetting(settings, "draftingSettings"),
  }
  const draftContext = objectSetting(settings, "draftContext")

  // AQU-1593 / AQU-1595: both languages come from the lane row. `targetLang`
  // is the lane's legacy_tag — an event key, and an 8-hex id when the language
  // string was already taken. Settings are not consulted.
  const sourceLane = (lanes ?? []).find((lane) => lane.role === "source")
  const sourceLanguage = laneLanguage(sourceLane ?? { role: "source" }, {
    role: "source",
    legacyTag: sourceLane?.legacyTag ?? null,
  })
  const targetLanguage = laneLanguageForTag(targetLang, lanes) ?? ""

  // AQU-2342: fixed role text + the one instructions text. A legacy prompt
  // that only ever lived in the nested completionSettings copy still feeds
  // migrate-on-read, exactly as the SPA's record overlay does.
  //
  // AQU-2422: that resolution is `legacySystemPromptSetting`, the SAME lookup
  // the live drafting paths get inside `loadTranslationInstructions` — the
  // blob is handed over raw, so this read cannot see a `systemPrompt` the
  // draft call would not. It is re-derived here only for the warning below.
  const systemPrompt = DEFAULT_SYSTEM_PROMPT
  const legacySystemPrompt = legacySystemPromptSetting(settings)
  // The legacy agent brief is read too, exactly as the editor gets it from the
  // settings GET, so the preview and every server path resolve the same text.
  const { text: instructions, stored: instructionsStored } = await loadTranslationInstructions(
    db,
    projectId,
    settings,
  )
  const topK = clampInt(completion.top_k, DEFAULT_APPROVED_EXAMPLE_COUNT, 1, MAX_TOP_K)
  const exampleFormat =
    completion.fewShotExampleFormat === "target-only" ? "target-only" : "source-and-target"
  const precedingCount = clampInt(
    draftContext.precedingTargetCells,
    DEFAULT_PRECEDING_TARGET_CELLS,
    0,
    MAX_PRECEDING_TARGET_CELLS,
  )

  // ── rules: org → project → terminology, then the lane filter ─────────────
  // Builtin (algorithmic) checks are deliberately absent: buildRulesBlock
  // renders no text for them, so including them would change nothing in the
  // prompt while requiring the builtin resolver here.
  const orgRow = await db
    .prepare(
      "SELECT os.settings AS settings FROM org_settings os " +
        "JOIN projects p ON p.org_id = os.org_id WHERE p.id = ?",
    )
    .bind(projectId)
    .first<{ settings: string }>()
  let orgSettings: Record<string, unknown> = {}
  if (orgRow?.settings) {
    try {
      const parsed: unknown = JSON.parse(orgRow.settings)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        orgSettings = parsed as Record<string, unknown>
      }
    } catch {
      // Non-JSON org settings — treat as none rather than failing the read.
    }
  }

  // The concepts the editor compiles (useRules): first those of the termbases
  // this project subscribes to, then this project's OWN concepts from the
  // sync-worker projection (the `terminology` settings key is gone — see
  // useRules' localConcepts note).
  //
  // The subscribed read mirrors the editor's (useSubscribedConcepts, through
  // auth-worker route #8; AQU-1721): subscriptions in the order the
  // subscriptions list shows (priority, then age), and each termbase's active
  // live concepts, oldest first. A subscription counts only while its termbase
  // is published, not archived, and in this project's org. That is the gate
  // canReadTermbase puts on route #8, and autopilot applies it too.
  //
  // AQU-1777: a termbase's renderings carry ITS lane ids. Each termbase's
  // concepts are mapped onto this project's lanes by language
  // (mapSubscribedConceptLanes), as route #8 and autopilot map them, before
  // the lane filter below, so the preview injects what the editor compiles.
  type ConceptRow = {
    concept_id: string
    source_term: string
    renderings: unknown
    status: string
    case_sensitive: number
    notes: string | null
  }
  const subscribedRows = await db
    .prepare(
      "SELECT s.termbase_project_id, c.concept_id, c.source_term, c.renderings, c.status, c.case_sensitive, c.notes " +
        "FROM project_termbase_subscriptions s " +
        "JOIN projects sub ON sub.id = s.project_id " +
        "JOIN projects tb ON tb.id = s.termbase_project_id " +
        "JOIN concepts c ON c.project_id = s.termbase_project_id " +
        "WHERE s.project_id = ? AND s.termbase_project_id <> s.project_id " +
        "AND tb.org_published_termbase = TRUE AND tb.archived_at IS NULL AND tb.org_id = sub.org_id " +
        "AND c.deleted_at IS NULL AND c.status = 'active' " +
        "ORDER BY s.priority ASC, s.created_at ASC, s.termbase_project_id, c.created_at ASC, c.concept_id",
    )
    .bind(projectId)
    .all<ConceptRow & { termbase_project_id: string }>()
  const conceptRows = await db
    .prepare(
      "SELECT concept_id, source_term, renderings, status, case_sensitive, notes " +
        "FROM concepts WHERE project_id = ? AND deleted_at IS NULL ORDER BY concept_id",
    )
    .bind(projectId)
    .all<ConceptRow>()

  const toConcept = (row: ConceptRow): CompiledConcept => {
    const parsed: unknown =
      typeof row.renderings === "string" ? safeJson(row.renderings) : row.renderings
    const renderings = Array.isArray(parsed)
      ? parsed.filter(
          (r): r is { rendering: string; status: string } =>
            !!r &&
            typeof r === "object" &&
            typeof (r as { rendering?: unknown }).rendering === "string" &&
            typeof (r as { status?: unknown }).status === "string",
        )
      : []
    return {
      id: row.concept_id,
      sourceTerm: row.source_term,
      renderings,
      status: row.status,
      ...(row.case_sensitive ? { caseSensitive: true } : {}),
      ...(row.notes?.trim() ? { notes: row.notes.trim() } : {}),
    }
  }
  // Rows arrive grouped by termbase in subscription order (the ORDER BY), and
  // a Map keeps that order, so the mapped list stays subscribed-first.
  const rowsByTermbase = new Map<string, ConceptRow[]>()
  for (const row of subscribedRows.results) {
    const rows = rowsByTermbase.get(row.termbase_project_id) ?? []
    rows.push(row)
    rowsByTermbase.set(row.termbase_project_id, rows)
  }
  const subscribedConcepts: CompiledConcept[] = []
  for (const [termbaseProjectId, rows] of rowsByTermbase) {
    const termbaseLanes = await listProjectLanes(db, termbaseProjectId)
    subscribedConcepts.push(
      ...mapSubscribedConceptLanes(rows.map(toConcept), termbaseLanes, lanes ?? []),
    )
  }
  const concepts: CompiledConcept[] = [...subscribedConcepts, ...conceptRows.results.map(toConcept)]

  const emptyLane = await resolveLane(db, projectId, { targetLang: "" })
  const activeLane = emptyLane.laneId
    ? await resolveLane(db, projectId, { targetLang })
    : null
  const visibleConcepts = !emptyLane.laneId
    ? concepts
    : !activeLane?.laneId
      ? concepts.map((concept) => ({ ...concept, renderings: [] }))
      : conceptsForLane(concepts, activeLane.laneId, emptyLane.laneId)

  const terminologyRules = compileConceptsToRulesCore(visibleConcepts, WORKER_COMPILE_LABELS)
  const rules: ScopedPromptRule[] = forLane(
    [
      ...rulesSetting(orgSettings, "rules"),
      ...rulesSetting(settings, "rules"),
      ...terminologyRules,
    ],
    targetLang,
  )

  // AQU-2209: report exactly what the prompt injects — the concepts whose
  // source term occurs in THIS cell — by asking the builder that does the
  // narrowing, never by re-deriving it from the full concept list. An agent
  // tuning a termbase reads this to confirm a term landed, so a preview that
  // listed all 722 concepts while the prompt carried two was worse than none.
  const termSelection = selectInjectedTerms(rules, sourceText)
  const injectedTerms: InjectedTerm[] = termSelection.injected

  // ── discourse window (D4): the approved target of preceding cells ────────
  const precedingContext = precedingCount
    ? await loadPrecedingContext(db, {
        projectId,
        fileId,
        cellId,
        targetLang,
        count: precedingCount,
        sequenceIndex: cell.sequence_index,
        virtualFile,
      })
    : []

  // ── retrieval: AD-13 branching search, exactly as the copilot calls it ───
  let retrieved: ValidatedPair[] = []
  let corpusSize = 0
  let upstreamProjectId: string | null = null
  if (sourceText.trim()) {
    const searchSettings = applyBranchingSearchDefaults({
      ...(await loadBranchingSearchSettings({ AQUILLA_PG: db }, projectId)),
      topK,
    })
    const corpus = await loadCorpus(
      { AQUILLA_PG: db, SNAPSHOTS: args.r2 },
      {
        projectId,
        validation: exampleValidationLevel(completion.exampleValidation) ?? DEFAULT_EXAMPLE_VALIDATION,
        excludeCellId: cellId,
        targetLang,
      },
    )
    corpusSize = corpus.cells.length
    upstreamProjectId = corpus.upstreamProjectId
    retrieved = branchingSearch(sourceText, corpus.cells, searchSettings).results.map((r) => ({
      cellId: r.cellId,
      source: r.sourceText,
      target: r.targetText,
    }))
  }

  // The editor's local fallback: validated pairs from the open file's cells,
  // ranked by token overlap with the source. Only fills slots retrieval left.
  const fallback = await loadValidatedFallback(db, {
    projectId,
    fileId,
    cellId,
    targetLang,
    query: sourceText,
    limit: topK * 2,
    virtualFile,
  })

  // The cell is kept out by id (as the editor does), never by source text: an
  // identical line elsewhere in the project is an exact match, not a duplicate.
  const examples = selectApprovedExamples(retrieved, fallback, topK, precedingContext, [cellId])

  // ── style rules: the Rules page's Style rules library (AQU-2195) ──────────
  // The same selection the editor makes (ProjectWorkspace styleInstructionsFor):
  // approved, enabled rules resolved against this cell's place in the
  // applicability graph, with the org's shared rules included.
  const styleInstructions = await styleInstructionsForCells(db, {
    projectId,
    fileId,
    cells: [{ cellId, canonicalRef: cell.canonical_ref }],
    settings,
  })

  // AQU-2342: the Language profile's filled slots join the checks hint.
  const languageProfile = readLanguageProfile(settings.languageProfile)

  const knowledge = await retrieveKnowledgeForDrafting(db, projectId, [sourceText])

  const messages = buildPrompt({
    sourceLanguage,
    targetLanguage,
    systemPrompt,
    sourceText,
    examples: [],
    rules,
    styleInstructions,
    languageProfile,
    knowledge,
    validatedPairs: examples,
    exampleFormat,
    instructions,
    precedingContext,
  })

  const instructionsBlock = instructionsPromptBlock(instructions)
    .replace(/\{sourceLanguage\}/g, sourceLanguage)
    .replace(/\{targetLanguage\}/g, targetLanguage)
  const terminologyBlock = buildTerminologyBlock(rules, { sourceText })

  const warnings: { code: string; message: string }[] = []
  if (!sourceText.trim()) {
    warnings.push({
      code: "empty_source",
      message:
        "this cell has no effective source text (an untranscribed media section, or an empty cell) — " +
        "the copilot refuses to draft it, and retrieval was skipped",
    })
  }
  if (termSelection.dropped > 0) {
    warnings.push({
      code: "terms_capped",
      message:
        `${termSelection.matched} glossary concepts occur in this source, more than the ` +
        `${DEFAULT_MAX_INJECTED_TERMS}-term injection cap: the ${termSelection.dropped} ` +
        "lowest-precedence matches (the project's own concepts before any subscribed " +
        "termbase's) were left out of the prompt",
    })
  }
  // AQU-2404: a stored `systemPrompt` never replaces `parts.base` — since
  // AQU-2342 the role text is fixed, and the live draft path (auth-worker
  // ai-draft-internal / the agent's draft tool) passes no systemPrompt either,
  // so previewing the default IS the faithful answer. Silence was the bug: the
  // key is still writable and still readable, so a caller who set it had no way
  // to learn it changed nothing. Say where it went instead.
  const customSystemPrompt = customSystemPromptText(legacySystemPrompt)
  if (customSystemPrompt) {
    warnings.push(
      instructionsStored
        ? {
            code: "system_prompt_ignored",
            message:
              "this project stores a customized `systemPrompt`, but no drafting path reads it: since " +
              "AQU-2342 the role text in `parts.base` is fixed and not project-editable, and the " +
              "project's own guidance comes from the stored `translationInstructions` shown in " +
              "`parts.instructions`. Put the custom wording in `translationInstructions` " +
              "(PatchSettings) — editing `systemPrompt` changes no prompt.",
          }
        : {
            code: "system_prompt_in_instructions",
            message:
              "this project stores a customized `systemPrompt` and has not written " +
              "`translationInstructions` yet, so the hand-written part of that prompt is migrated ON " +
              "READ into `parts.instructions` — it is deliberately NOT in `parts.base`, which is the " +
              "fixed role text since AQU-2342. Writing `translationInstructions` makes the text " +
              "explicit and stops `systemPrompt` feeding any prompt.",
          },
    )
  }
  if (/\\f\s/.test(sourceText) || sourceText.includes("\\f*")) {
    warnings.push({
      code: "footnote_addendum_not_previewed",
      message:
        "source carries USFM footnote markers — the real draft call decomposes them and appends a " +
        "footnote output contract to the system prompt (buildFootnoteInstruction), which this read cannot reproduce",
    })
  }

  return {
    ok: true,
    body: {
      projectId,
      fileId,
      cellId,
      targetLang,
      sourceLanguage,
      targetLanguage,
      sourceText,
      messages,
      parts: {
        base: systemPrompt
          .replace(/\{sourceLanguage\}/g, sourceLanguage)
          .replace(/\{targetLanguage\}/g, targetLanguage),
        instructions: instructionsBlock,
        checks: buildChecksBlock(rules, styleInstructions, languageProfile),
        terminology: terminologyBlock,
        knowledge: knowledgeBlock(knowledge)
          .replace(/\{sourceLanguage\}/g, sourceLanguage)
          .replace(/\{targetLanguage\}/g, targetLanguage),
        injectedTerms,
        examples,
        precedingContext,
        // AQU-2342: the pre-2342 part names, for one release (see the type).
        brief: instructionsBlock,
        rules: [buildChecksBlock(rules, [], languageProfile), terminologyBlock].filter(Boolean).join("\n\n"),
        styleRules: buildChecksBlock([], styleInstructions, null),
      },
      generation: {
        provider:
          typeof completion.provider === "string" && completion.provider
            ? completion.provider
            : stringSetting(completion, "endpoint").trim()
              ? "custom"
              : "frontier",
        model: stringSetting(completion, "model"),
        temperature: typeof completion.temperature === "number" ? completion.temperature : null,
        maxTokens: typeof completion.maxTokens === "number" ? completion.maxTokens : null,
        exampleFormat,
        topK,
      },
      retrieval: {
        primitive: "branching-search",
        topK,
        corpusSize,
        upstreamProjectId,
        retrievedCount: retrieved.length,
      },
      warnings,
    },
  }
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * The approved target of up to `count` cells immediately preceding `cellId` in
 * the same file, in document order — `gatherPrecedingContext`
 * (src/lib/completion/draft-context.ts) expressed as SQL. Cells with no
 * effective source, or with no VALIDATED target, are skipped: unapproved
 * target text is never prompt context.
 */
async function loadPrecedingContext(
  db: AquillaDb,
  args: {
    projectId: string
    fileId: string
    cellId: string
    targetLang: string
    count: number
    sequenceIndex: number | null
    virtualFile?: LoadedVirtualFile | null
  },
): Promise<{ source: string; target: string }[]> {
  // A null sequence_index means the projection never ordered this cell; there
  // is no "preceding" to speak of, so the window is empty rather than wrong.
  if (args.sequenceIndex === null) return []

  if (args.virtualFile) {
    const tRes = await db
      .prepare(
        `SELECT cell_id, value FROM cells
          WHERE project_id = ? AND file_id = ? AND side = 'target'
            AND ${targetLaneDualReadSql("cells")}
            AND validated = 1 AND value != ''`,
      )
      .bind(args.projectId, args.fileId, ...targetLaneDualReadBinds(args.projectId, args.targetLang))
      .all<{ cell_id: string; value: string }>()
    const tById = new Map((tRes.results ?? []).map((t) => [t.cell_id, t.value]))
    const pairs: Array<{ seq: number; source: string; target: string }> = []
    for (const s of args.virtualFile.rows) {
      if (s.sequence_index === null || s.sequence_index >= args.sequenceIndex) continue
      const target = tById.get(s.cell_id)
      if (!target) continue
      const source = effectiveSource(s)
      if (!source.trim() || !target.trim()) continue
      pairs.push({ seq: s.sequence_index, source, target })
    }
    pairs.sort((a, b) => b.seq - a.seq)
    return pairs.slice(0, args.count).reverse().map(({ source, target }) => ({ source, target }))
  }

  const rows = await db
    .prepare(
      "SELECT s.cell_id AS cell_id, s.value AS value, s.medium AS medium, " +
        "s.transcription AS transcription, s.sequence_index AS sequence_index, " +
        "t.value AS target_value, t.validated AS target_validated " +
        "FROM cells s " +
        "LEFT JOIN cells t ON t.project_id = s.project_id AND t.file_id = s.file_id " +
        "  AND t.cell_id = s.cell_id AND t.side = 'target' AND " +
        targetLaneDualReadSql("t") +
        " " +
        "WHERE s.project_id = ? AND s.file_id = ? AND s.side = 'source' " +
        "  AND s.sequence_index IS NOT NULL AND s.sequence_index < ? " +
        "  AND t.validated = 1 AND t.value != '' " +
        "ORDER BY s.sequence_index DESC LIMIT ?",
    )
    .bind(
      ...targetLaneDualReadBinds(args.projectId, args.targetLang),
      args.projectId,
      args.fileId,
      args.sequenceIndex,
      args.count,
    )
    .all<ContextRow>()

  return rows.results
    .map((row) => ({ source: effectiveSource(row), target: row.target_value ?? "" }))
    .filter((pair) => pair.source.trim() && pair.target.trim())
    .reverse() // restore document order (oldest → newest)
}

/**
 * Validated source→target pairs from the cell's file, ranked by token overlap
 * with the query — `collectValidatedPairs` (completion-service.ts) over the
 * editor's open-file cell store, expressed against the projection. Ranking is
 * done in TS on a bounded row set so the overlap rule stays identical to the
 * client's (whitespace/punctuation split, lower-cased, unique query tokens).
 */
async function loadValidatedFallback(
  db: AquillaDb,
  args: {
    projectId: string
    fileId: string
    cellId: string
    targetLang: string
    query: string
    limit: number
    virtualFile?: LoadedVirtualFile | null
  },
): Promise<ValidatedPair[]> {
  if (args.limit <= 0) return []
  let pairs: ValidatedPair[]
  if (args.virtualFile) {
    const tRes = await db
      .prepare(
        `SELECT cell_id, value FROM cells
          WHERE project_id = ? AND file_id = ? AND side = 'target'
            AND ${targetLaneDualReadSql("cells")}
            AND validated = 1 AND value != ''`,
      )
      .bind(args.projectId, args.fileId, ...targetLaneDualReadBinds(args.projectId, args.targetLang))
      .all<{ cell_id: string; value: string }>()
    const tById = new Map((tRes.results ?? []).map((t) => [t.cell_id, t.value]))
    pairs = []
    for (const s of args.virtualFile.rows) {
      if (s.cell_id === args.cellId) continue
      const target = tById.get(s.cell_id)
      if (!target) continue
      const source = effectiveSource(s)
      if (!source.trim() || !target.trim()) continue
      pairs.push({ cellId: s.cell_id, source, target })
      if (pairs.length >= Math.min(2000, args.limit * 20)) break
    }
  } else {
    const rows = await db
      .prepare(
        "SELECT s.cell_id AS cell_id, s.value AS value, s.medium AS medium, " +
          "s.transcription AS transcription, s.sequence_index AS sequence_index, " +
          "t.value AS target_value, t.validated AS target_validated " +
          "FROM cells s " +
          "JOIN cells t ON t.project_id = s.project_id AND t.file_id = s.file_id " +
          "  AND t.cell_id = s.cell_id AND t.side = 'target' AND " +
          targetLaneDualReadSql("t") +
          " " +
          "WHERE s.project_id = ? AND s.file_id = ? AND s.side = 'source' " +
          "  AND s.cell_id != ? AND t.validated = 1 AND t.value != '' " +
          "ORDER BY s.sequence_index NULLS LAST, s.cell_id " +
          // Bounded scan: the client ranks its whole open file, but the file can
          // be tens of thousands of cells. 20x the requested limit is a wide
          // enough net for token overlap while staying a cheap query.
          "LIMIT ?",
      )
      .bind(
        ...targetLaneDualReadBinds(args.projectId, args.targetLang),
        args.projectId,
        args.fileId,
        args.cellId,
        Math.min(2000, args.limit * 20),
      )
      .all<ContextRow>()

    pairs = rows.results
      .map((row) => ({
        cellId: row.cell_id,
        source: effectiveSource(row),
        target: row.target_value ?? "",
      }))
      .filter((p) => p.source.trim() && p.target.trim())
  }

  const query = args.query.trim()
  if (!query) return pairs.slice(0, args.limit)

  const queryTokens = new Set(query.toLowerCase().split(/[\s\p{P}]+/u).filter(Boolean))
  return pairs
    .map((pair) => ({
      pair,
      overlap: pair.source
        .toLowerCase()
        .split(/[\s\p{P}]+/u)
        .filter(Boolean)
        .filter((token) => queryTokens.has(token)).length,
    }))
    // Stable sort (ES2019+): equal-overlap pairs keep document order, matching
    // the client's Array#sort over its already-ordered cell list.
    .sort((a, b) => b.overlap - a.overlap)
    .slice(0, args.limit)
    .map((scored) => scored.pair)
}

/** Route handler. Auth/scope/rate-limit are applied by the caller in
 *  read-routes.ts, which owns the external read perimeter. */
export async function handlePromptPreview(
  request: Request,
  env: PromptPreviewEnv,
  projectId: string,
  cellId: string,
): Promise<Response> {
  if (!env.AQUILLA_PG) return externalError("job_failed", "AQUILLA_PG not configured", 500)
  const url = new URL(request.url)
  const targetLang = url.searchParams.get("targetLang") ?? ""
  const fileId = url.searchParams.get("fileId") ?? undefined

  const result = await buildPromptPreview(env.AQUILLA_PG, {
    projectId,
    cellId,
    targetLang,
    ...(fileId ? { fileId } : {}),
    r2: env.SNAPSHOTS,
  })
  if (!result.ok) return result.response
  return Response.json(result.body)
}
