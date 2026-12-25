import type { CompletionSettings, CompletionProvider, TranslationRule } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"
import { resolveApiKey } from "@/lib/store/user-api-keys"
import { effectiveSourceText, type SourceTextCell } from "@/lib/cell-text"
import { getUserProviderOverride, type UserProviderOverride } from "@/lib/store/user-provider-override"
import { shouldUseLocalLlm, completeWithLocalLlm } from "@/lib/offline/local-llm-client"
import { t } from "@/lib/i18n/standalone"
import { aiRefusalError } from "@/lib/billing/ai-refusal"
import { stripTrailingBareMarkers } from "./strip-trailing-usfm-markers"
// AQU-1230: the pure prompt-assembly core lives in ./prompt-build so the Agent
// API's effective-prompt preview (sync-worker) can call the SAME builders
// instead of re-deriving them server-side. This module keeps everything that
// needs the browser (Vite env, storage-backed keys, i18n, fetch) and re-exports
// the core so existing importers are unaffected.
import {
  buildChecksBlock,
  buildPrompt,
  buildTerminologyBlock,
  copilotGuidanceBlocks,
  DEFAULT_APPROVED_EXAMPLE_COUNT,
  DEFAULT_MAX_INJECTED_TERMS,
  DEFAULT_SYSTEM_PROMPT,
  precedingContextLabel,
  retainTranslationPairs,
  selectApprovedExamples,
  selectInjectedTerms,
  type ChatMessage,
  type PrecedingContextEntry,
  instructionsPromptBlock,
  type ValidatedPair,
} from "./prompt-build"
import { LocalizedError } from "@/lib/errors/localized-error"

export {
  buildChecksBlock,
  buildPrompt,
  buildTerminologyBlock,
  copilotGuidanceBlocks,
  DEFAULT_APPROVED_EXAMPLE_COUNT,
  DEFAULT_MAX_INJECTED_TERMS,
  DEFAULT_SYSTEM_PROMPT,
  instructionsPromptBlock,
  precedingContextLabel,
  retainTranslationPairs,
  selectApprovedExamples,
  selectInjectedTerms,
}
export type {
  ChatMessage,
  InjectedTerm,
  PrecedingContextEntry,
  PromptRule,
  PromptTermInfo,
  TermSelection,
  ValidatedPair,
} from "./prompt-build"

// ---------------------------------------------------------------------------
// Memory primitives
// ---------------------------------------------------------------------------

/**
 * Extract validated source→target pairs from a snapshot of the project's
 * cells. Only cells with `status === "validated"` and non-empty content on
 * both sides are included.
 *
 * Optionally ranked by relevance to a query string: if `query` is provided,
 * pairs whose source text shares any token with the query are promoted to the
 * front. Token overlap is a cheap proxy for subject-matter similarity — good
 * enough to bias the model toward domain-relevant examples without a
 * vector store.
 *
 * @param cells - snapshot from useCells (must have `status`, `original`, `translated`)
 * @param query - optional source text of the cell being drafted (for relevance ranking)
 * @param limit - max pairs to return (default 20; callers may want fewer)
 */
export function collectValidatedPairs(
  cells: ({ id?: string; status: string; translated: string } & SourceTextCell)[],
  query?: string,
  limit = 20,
): ValidatedPair[] {
  // SUB-28: example sources read through effectiveSourceText — a validated
  // media section contributes its TRANSCRIPT, never the import filename, and
  // an untranscribed one is dropped by the trim filter.
  const validated = cells
    .map((c) => ({ cell: c, source: effectiveSourceText(c) }))
    .filter((x) => x.cell.status === "validated" && x.source.trim() && x.cell.translated.trim())

  if (query && query.trim()) {
    // Token overlap: lower-case split on whitespace/punctuation
    const queryTokens = new Set(
      query.toLowerCase().split(/[\s\p{P}]+/u).filter(Boolean),
    )
    const withScore = validated.map((x) => {
      const srcTokens = x.source.toLowerCase().split(/[\s\p{P}]+/u).filter(Boolean)
      const overlap = srcTokens.filter((t) => queryTokens.has(t)).length
      return { pair: x, overlap }
    })
    withScore.sort((a, b) => b.overlap - a.overlap)
    return withScore.slice(0, limit).map((x) => ({
      ...(x.pair.cell.id ? { cellId: x.pair.cell.id } : {}),
      source: x.pair.source,
      target: x.pair.cell.translated,
    }))
  }

  return validated.slice(0, limit).map((x) => ({
    ...(x.cell.id ? { cellId: x.cell.id } : {}),
    source: x.source,
    target: x.cell.translated,
  }))
}

export const DEFAULT_COMPLETION_MAX_TOKENS = 16384

// Former defaults (512 pre-2026-07-29, then 4096). Saving any project setting
// snapshots the whole CompletionSettings object, so projects carry these as
// persisted values that override a raised default — indistinguishable from a
// deliberate choice. Drafting treats them as "never customized" (see
// normalizeCompletionMaxTokens); a hand-set value other than these is kept.
const LEGACY_COMPLETION_MAX_TOKENS = new Set([512, 4096])

/** Effective drafting output budget: legacy default snapshots (and unset) map
 * to the current default; any other stored value is respected as-is. */
export function normalizeCompletionMaxTokens(value: number | undefined): number {
  return !value || LEGACY_COMPLETION_MAX_TOKENS.has(value)
    ? DEFAULT_COMPLETION_MAX_TOKENS
    : value
}

// VITE_CHAT_BASE points at the chat-completion proxy. Since 2026-05-26 this
// is the aquilla-identity worker (mounted at api.aquilla.app/chat — the
// former aquilla-chat-worker was folded in to consolidate the JWT secret).
// CI wires it per-branch (prod → https://api.aquilla.app/chat, anything else
// → https://api.dev.aquilla.app/chat). Pre-migration the URL was
// aquilla.app/api/chat under the apex.
// VITE_FRONTIER_BASE is retained as a fallback so the E2E suite — which
// spins up a mock LLM server and sets that env var — keeps working.
const CHAT_BASE_FALLBACK =
  ((import.meta.env.VITE_FRONTIER_BASE as string | undefined)?.replace(/\/+$/, "")) || ""
const CHAT_BASE_OVERRIDE =
  ((import.meta.env.VITE_CHAT_BASE as string | undefined)?.replace(/\/+$/, "")) || ""
export const FRONTIER_CHAT_URL = `${CHAT_BASE_OVERRIDE || CHAT_BASE_FALLBACK || "https://api.aquilla.app/chat"}/api/v1/chat/completions`

/** Direct OpenRouter base used when hosted Frontier has no server key and the
 *  user has supplied their own (BYOK). Browser → OpenRouter; no Aquilla bill. */
export const OPENROUTER_BYOK_ENDPOINT = "https://openrouter.ai/api/v1"

export function isHostedOpenRouterUnconfigured(status: number, body: string): boolean {
  if (status !== 500 && status !== 503) return false
  const lowered = body.toLowerCase()
  return (
    lowered.includes("openrouter_api_key is not configured") ||
    lowered.includes("openrouter_not_configured")
  )
}

function isFrontierChatProxy(endpoint: string): boolean {
  const ep = endpoint.trim()
  if (!ep || ep === FRONTIER_CHAT_URL) return true
  return /aquilla\.app\/chat/i.test(ep)
}

function byokEndpointForFrontierFallback(settings: CompletionSettings): string {
  const ep = (settings.endpoint ?? "").trim()
  if (!ep || isFrontierChatProxy(ep)) return OPENROUTER_BYOK_ENDPOINT
  return ep
}

/**
 * The project id of the project currently being edited, derived from the SPA
 * route (`/project/:id/...` or `/projects/:id`), or null when not on a
 * project surface.
 *
 * AQU-414 follow-up: chat spend is billed to the org of the project in scope
 * when the completion is invoked. Every completion caller (copilot drafts,
 * backtranslation, brief generator, rule extract/suggest/autofix) runs on a
 * project route, so the URL IS the project context — deriving it here means
 * one attribution point instead of threading projectId through six services
 * and their call sites. Static segments like /projects/archived are excluded.
 */
export function activeProjectIdFromPath(pathname: string): string | null {
  const m = /^\/projects?\/([^/]+)/.exec(pathname)
  if (!m) return null
  const id = m[1]
  return id === "archived" ? null : id
}

/**
 * Pre-migration CompletionSettings records don't have `provider` set.
 * Infer: empty endpoint → "frontier" (new default); populated → "custom"
 * (preserves existing self-hosted/local setups). Saved-through on next write.
 */
export function resolveProvider(settings: CompletionSettings): CompletionProvider {
  if (settings.provider) return settings.provider
  // Tolerate partial records: server-synced overlays can produce a
  // completionSettings object containing only `systemPrompt` (see
  // useProject.ts overlaySettings), and legacy IDB rows predate `endpoint`.
  return (settings.endpoint ?? "").trim() ? "custom" : "frontier"
}

/** Hosted OpenAI-compatible APIs that refuse unauthenticated chat. Local /
 *  self-hosted endpoints do not need a key. */
export function customProviderNeedsKey(endpoint: string): boolean {
  const e = endpoint.trim().toLowerCase()
  if (!e) return false
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(e)) return false
  return /openrouter\.ai|openai\.com|groq\.com|together\.xyz|mistral\.ai|deepseek\.com/.test(e)
}

/** True when this project has its own custom endpoint (BYOK / self-hosted). */
export function projectUsesOwnProvider(settings: CompletionSettings): boolean {
  if (resolveProvider(settings) !== "custom") return false
  const endpoint = (settings.endpoint ?? "").trim()
  return Boolean(endpoint) && endpoint !== FRONTIER_CHAT_URL
}

/**
 * Drafting target for a request.
 *
 * More specific wins: this project's custom provider beats the device-wide
 * personal override. The override is only the default for projects still on
 * Frontier (no project key of their own).
 */
export function resolveEffectiveCompletionSettings(
  settings: CompletionSettings,
  override?: UserProviderOverride | null,
): CompletionSettings {
  if (projectUsesOwnProvider(settings) || !override?.endpoint?.trim()) return settings
  return {
    ...settings,
    provider: "custom",
    endpoint: override.endpoint,
    model: override.model || settings.model,
    apiKey: override.apiKey,
  }
}

/**
 * Settings for a project that has never customized anything: the Frontier
 * platform provider with the default system prompt and no custom endpoint.
 *
 * This is THE definition — `FALLBACK_COMPLETION_SETTINGS` in
 * `@/hooks/useCompletion` is an alias of it. Every LLM call site applies the
 * same precedence: the project's own `completionSettings` else this. A project
 * record without `completionSettings` has therefore not opted out of AI, it has
 * simply never been customized (AQU-1671).
 */
export const DEFAULT_COMPLETION_SETTINGS: CompletionSettings = {
  provider: "frontier",
  endpoint: "",
  model: "",
  maxTokens: DEFAULT_COMPLETION_MAX_TOKENS,
  temperature: 0.3,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  top_k: DEFAULT_APPROVED_EXAMPLE_COUNT,
  contextSize: "medium",
  useOnlyValidatedExamples: true,
  main_chat_language: "",
  fewShotExampleFormat: "source-and-target",
}

/** Why no provider resolved, for a message that names where to fix it. */
export type CompletionTargetGap = "endpoint" | "apiKey"

export interface CompletionTarget {
  /** The settings to hand an LLM call. Never undefined — uncustomized
   *  projects resolve to {@link DEFAULT_COMPLETION_SETTINGS}. */
  settings: CompletionSettings
  /** False only when a provider genuinely does not resolve. */
  configured: boolean
  /** What the user must still supply when `configured` is false. */
  gap: CompletionTargetGap | null
  /** Which settings the resolved provider came from, so a "fix it here"
   *  message points at the screen that actually owns it: the project's AI
   *  settings, or the user's device-local personal override. */
  source: "project" | "personal-override"
}

/**
 * Resolve the provider for a call site whose project may never have touched AI
 * settings, and say whether one genuinely resolves.
 *
 * AQU-1671: the brief pane gated generation on `completionSettings` being
 * *present* and reported "no AI provider configured" whenever it was not. That
 * reads the wrong config source twice over — the object records whether the
 * project was customized, not whether a provider is reachable, and it arrives
 * asynchronously with the project record. So a fresh project on the platform
 * default failed permanently, and any project failed intermittently when the
 * user acted before the record hydrated. The platform default always resolves;
 * the only genuinely unconfigured case is a project that opted into a custom
 * provider and left it incomplete.
 *
 * Unlike {@link isCompletionConfigured} this does not require a session JWT:
 * the platform provider is configured by the platform, not the user, so a
 * still-hydrating session must not present as "nothing is configured". A
 * genuinely absent credential surfaces as a failed request, which is the
 * honest error.
 */
export function resolveCompletionTarget(
  settings: CompletionSettings | undefined,
  override?: UserProviderOverride | null,
): CompletionTarget {
  const base = settings ?? DEFAULT_COMPLETION_SETTINGS
  const resolved = resolveEffectiveCompletionSettings(base, override)
  // The override only wins for a project without its own provider, so
  // "resolved differs from base" is exactly "the override supplied it".
  const source = resolved === base ? "project" : "personal-override"
  const ok = (gap: CompletionTargetGap | null): CompletionTarget => ({
    settings: resolved,
    configured: gap === null,
    gap,
    source,
  })
  if (resolveProvider(resolved) === "frontier") return ok(null)
  const endpoint = (resolved.endpoint ?? "").trim()
  if (!endpoint) return ok("endpoint")
  if (customProviderNeedsKey(endpoint) && !resolveApiKey("completion", resolved.apiKey)) {
    return ok("apiKey")
  }
  return ok(null)
}

/**
 * Whether the sparkle / draft path may run. A personal override or a saved
 * Custom endpoint is enough — do not also require a model (connecting to
 * OpenRouter lists models; picking one is optional until the request fires)
 * and never send the user back to the Set up AI modal.
 */
export function isCompletionConfigured(
  settings: CompletionSettings,
  sessionJwt: string | null | undefined,
  override?: UserProviderOverride | null,
): boolean {
  const resolved = resolveEffectiveCompletionSettings(settings, override)
  const provider = resolveProvider(resolved)
  if (provider === "frontier") return Boolean(sessionJwt)
  const endpoint = (resolved.endpoint ?? "").trim()
  if (!endpoint) return false
  if (customProviderNeedsKey(endpoint)) {
    return Boolean(resolveApiKey("completion", resolved.apiKey))
  }
  return true
}

/**
 * The sparkle Set up AI dialog is a one-time chooser (Frontier / project key /
 * personal override). After they pick, this is false for that project.
 * A personal override does not skip the prompt — it is only the default
 * selection when the chooser opens.
 */
export function shouldPromptAiSetup(aiProviderChosen: boolean | undefined): boolean {
  return aiProviderChosen !== true
}

// A segmented prompt preserves passage context (pronoun antecedents, tense
// agreement, discourse cohesion). Current evidence does not establish that a
// larger joint call inherently improves draft quality. Numbered <vN> tags let
// the response be demuxed back to individual cells; numbered tags (not bare <v>) ensure a
// missing/extra tag in the response is per-cell recoverable.
const BATCH_FRAMING_INSTRUCTIONS =
  "The source is segmented with <v1>, <v2>, ... tags. " +
  "Produce a translation segmented with the same tags, in the same order, with the same count. " +
  "Do not merge, split, omit, or reorder segments."

export interface PassageExample {
  // Aligned source/target rows; rendered as mirrored <vN> in the prompt so the
  // model sees the segmented format demonstrated, not just described.
  cells: { source: string; target: string }[]
}

/**
 * The source text a multi-cell prompt is about to translate, as one string for
 * terminology narrowing (AQU-2209). Newline-joined: the matcher's word
 * boundaries must not run two cells' text together into a false match.
 */
function joinedSource(cells: { source: string }[]): string {
  return cells.map((c) => c.source).join("\n")
}

export function buildBatchPrompt(options: {
  sourceLanguage: string; targetLanguage: string
  /** Fixed role text; defaults to DEFAULT_SYSTEM_PROMPT (AQU-2342). */
  systemPrompt?: string
  cells: { source: string }[]
  examples: PassageExample[]
  /** Active project rules — injected as a "must follow" block in the system prompt. */
  rules?: TranslationRule[]
  /** Style-rule instructions in force across the batch (AQU-934) — the union
   *  of what applies to its cells, since the batch shares one system prompt. */
  styleInstructions?: string[]
  /** The Language profile — its filled slots join the checks hint. */
  languageProfile?: import("../../../db/shared/language-profile").LanguageProfile | null
  /** Passages of the project's uploaded documents for these cells (AQU-2022). */
  knowledge?: readonly import("../../../db/shared/prompt-blocks").KnowledgeHint[]
  /** Pre-filtered validated pairs from the project — prepended as a passage example. */
  validatedPairs?: ValidatedPair[]
  /** How to render few-shot examples. Default "source-and-target". */
  exampleFormat?: "source-and-target" | "target-only"
  /** The project instructions — injected right after the role text. */
  instructions?: string
  /** Format-specific output contract appended after project rules. */
  systemAddendum?: string
  /** Bilingual pairs immediately preceding the first live cell. Approved
   *  targets, plus (AQU-1386) this run's own earlier drafts marked `draft`. */
  precedingContext?: PrecedingContextEntry[]
}): ChatMessage[] {
  const targetOnly = options.exampleFormat === "target-only"

  let baseSys = BATCH_FRAMING_INSTRUCTIONS + "\n\n" + (options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT)
  // One order (db/shared/prompt-blocks.ts): Instructions → Checks →
  // Terminology. The batch's own source cells narrow terminology to the terms
  // it contains (AQU-2209) — one system prompt serves the whole batch, so the
  // union is the right scope.
  const batchGuidance = copilotGuidanceBlocks({ ...options, sourceText: joinedSource(options.cells) })
  if (batchGuidance) baseSys = baseSys + "\n\n" + batchGuidance
  if (options.systemAddendum) baseSys = baseSys + "\n\n" + options.systemAddendum
  if (targetOnly) {
    baseSys = baseSys + "\n\nThe examples provided are reference translations in the target language. Use them to imitate the style, terminology, and patterns of this project."
  }

  const sys = baseSys
    .replace(/\{sourceLanguage\}/g, options.sourceLanguage)
    .replace(/\{targetLanguage\}/g, options.targetLanguage)

  const renderSide = (rows: { source: string; target: string }[], side: "source" | "target") =>
    rows.map((r, i) => `<v${i + 1}>${stripTrailingBareMarkers(side === "source" ? r.source : r.target)}</v${i + 1}>`).join("\n")

  let user = ""
  // Validated pairs from the project's living memory come first — they are
  // the strongest signal of this team's terminology decisions.
  if (options.validatedPairs?.length) {
    if (targetOnly) {
      const pairs = options.validatedPairs.filter((p) => p.target.trim())
      if (pairs.length) {
        user += `Translation:\n${renderSide(pairs, "target")}\n\n`
      }
    } else {
      user += `Source:\n${renderSide(options.validatedPairs, "source")}\n\nTranslation:\n${renderSide(options.validatedPairs, "target")}\n\n`
    }
  }
  for (const ex of options.examples) {
    // Passage neighbors include source-only cells (untranslated context within
    // the retrieved span). Filter pairwise so source/target <vN> lists stay
    // aligned and no blank target leaks into the demonstrated passage.
    const cells = ex.cells.filter((c) => c.source.trim() && c.target.trim())
    if (!cells.length) continue
    if (targetOnly) {
      user += `Translation:\n${renderSide(cells, "target")}\n\n`
    } else {
      user += `Source:\n${renderSide(cells, "source")}\n\nTranslation:\n${renderSide(cells, "target")}\n\n`
    }
  }
  // Keep immediate discourse context closest to the live batch, matching the
  // single-cell and paragraph recipes.
  for (const ctx of options.precedingContext ?? []) {
    if (ctx.source.trim() && ctx.target.trim()) {
      user += `Source: ${stripTrailingBareMarkers(ctx.source)}\n${precedingContextLabel(ctx)}: ${stripTrailingBareMarkers(ctx.target)}\n\n`
    }
  }
  const liveSource = options.cells.map((c, i) => `<v${i + 1}>${stripTrailingBareMarkers(c.source)}</v${i + 1}>`).join("\n")
  user += `Source:\n${liveSource}\n\nTranslation:\n`

  return [{ role: "system", content: sys }, { role: "user", content: user.trim() }]
}

// ---------------------------------------------------------------------------
// Paragraph-unit prompt builder (D3, D4, D11) — additive, does NOT alter
// buildPrompt/buildBatchPrompt.
// ---------------------------------------------------------------------------

// We compress the INVARIANT (examples/terminology) precisely so the freed token budget
// can hold the VARIANT (discourse window). v1 spent the whole budget re-dumping examples
// and had no room for discourse — which is why it produced translationese. (background)

const PARAGRAPH_SYSTEM_SUFFIX =
  "\n\nYou are translating a PARAGRAPH — an ordered group of source cells. " +
  "Each cell is wrapped in a <c id=\"CELL_ID\"> tag that carries the stable cell identifier. " +
  "Respond with the SAME tags in the SAME order: <c id=\"CELL_ID\">TRANSLATION</c>. " +
  "Do not merge, split, omit, reorder, or invent cell ids. " +
  "Translate only into {targetLanguage}. No commentary."

export interface ParagraphPromptCell {
  cellId: string
  source: string
  /**
   * p1-paragraph-ui-wiring (coordinator adjudication): present when this
   * cell's target is already validated and therefore excluded from
   * translation (completeParagraph's skip-validated-cells guard). The cell
   * still renders IN POSITION within the source paragraph — as a locked
   * reference segment, never a `<c id>` tag — so drafted neighbors don't
   * read as artificially contiguous across a silently-dropped gap. Absent/
   * undefined ⇒ a normal draftable cell (today's `<c id>` behavior).
   */
  lockedTarget?: string
}

export function buildParagraphPrompt(options: {
  sourceLanguage: string
  targetLanguage: string
  /** Fixed role text; defaults to DEFAULT_SYSTEM_PROMPT (AQU-2342). */
  systemPrompt?: string
  /** The paragraph's source cells, in document order. */
  cells: ParagraphPromptCell[]
  /** Few-shot examples (whole passages). Same format as buildBatchPrompt. */
  examples: PassageExample[]
  /** Validated source→target pairs from living memory. */
  validatedPairs?: ValidatedPair[]
  /** Active project rules injected into the system prompt. */
  rules?: TranslationRule[]
  /** Style-rule instructions in force across the paragraph group (AQU-934). */
  styleInstructions?: string[]
  /** The Language profile — its filled slots join the checks hint. */
  languageProfile?: import("../../../db/shared/language-profile").LanguageProfile | null
  /** Passages of the project's uploaded documents for these cells (AQU-2022). */
  knowledge?: readonly import("../../../db/shared/prompt-blocks").KnowledgeHint[]
  /** The project instructions — injected right after the role text. */
  instructions?: string
  /** Format-specific output contract appended after project rules. */
  systemAddendum?: string
  /** How to render few-shot examples. */
  exampleFormat?: "source-and-target" | "target-only"
  // Left-context is the COMMITTED TARGET of preceding paragraphs (not source): this is what
  // gives real discourse flow — connectives and participant reference that follow what was
  // actually said in the target language. Falls back to source before anything is committed. (D4)
  /** Preceding committed target context (discourse window left side). */
  precedingContext?: PrecedingContextEntry[]
  /** Following source context (discourse window right side) — source only, no committed target. */
  followingSource?: { source: string }[]
}): ChatMessage[] {
  const targetOnly = options.exampleFormat === "target-only"

  // Build system prompt: base + framing + instructions + rules
  const framingSuffix = PARAGRAPH_SYSTEM_SUFFIX
    .replace(/\{targetLanguage\}/g, options.targetLanguage)

  // One order (db/shared/prompt-blocks.ts): Instructions → Checks →
  // Terminology, the paragraph's source cells narrowing terminology to it.
  const paragraphGuidance = copilotGuidanceBlocks({ ...options, sourceText: joinedSource(options.cells) })
  let sys = ((options.systemPrompt ?? DEFAULT_SYSTEM_PROMPT) + framingSuffix + (paragraphGuidance ? "\n\n" + paragraphGuidance : ""))
    .replace(/\{sourceLanguage\}/g, options.sourceLanguage)
    .replace(/\{targetLanguage\}/g, options.targetLanguage)

  if (options.systemAddendum) sys = sys + "\n\n" + options.systemAddendum

  if (targetOnly) {
    sys = sys + "\n\nThe examples provided are reference translations in the target language. Use them to imitate the style, terminology, and patterns of this project."
  }

  // p1-paragraph-ui-wiring (coordinator adjudication): warn the model about
  // locked segments ONLY when at least one is present, so callers with no
  // validated cells in the group (today's only path, and every existing
  // test) see byte-identical system prompt output.
  const hasLockedCells = options.cells.some((c) => c.lockedTarget !== undefined)
  if (hasLockedCells) {
    sys = sys + "\n\nSome segments in the source paragraph are marked "
      + "\"[already translated — do not output: ...]\" — these are already "
      + "committed, validated translations. Do NOT translate them, do NOT "
      + "emit a <c id> tag for them, and do NOT repeat their text in your response."
  }

  // Build user message: examples → discourse window → live paragraph
  let user = ""

  // Validated pairs (living memory) lead as the strongest signal.
  if (options.validatedPairs?.length) {
    const pairs = options.validatedPairs.filter((p) =>
      targetOnly ? p.target.trim() : p.source.trim() && p.target.trim(),
    )
    if (pairs.length) {
      if (targetOnly) {
        user += pairs.map((p) => `Target: ${stripTrailingBareMarkers(p.target)}`).join("\n\n") + "\n\n"
      } else {
        user += pairs.map((p) => `Source: ${stripTrailingBareMarkers(p.source)}\nTranslation: ${stripTrailingBareMarkers(p.target)}`).join("\n\n") + "\n\n"
      }
    }
  }

  // Retrieved passage examples.
  const renderSide = (rows: { source: string; target: string }[], side: "source" | "target") =>
    rows.map((r, i) => `<v${i + 1}>${stripTrailingBareMarkers(side === "source" ? r.source : r.target)}</v${i + 1}>`).join("\n")

  for (const ex of options.examples) {
    const cells = ex.cells.filter((c) => c.source.trim() && c.target.trim())
    if (!cells.length) continue
    if (targetOnly) {
      user += `Translation:\n${renderSide(cells, "target")}\n\n`
    } else {
      user += `Source:\n${renderSide(cells, "source")}\n\nTranslation:\n${renderSide(cells, "target")}\n\n`
    }
  }

  // Discourse window — preceding committed target (left).
  // Left-context is the COMMITTED TARGET of preceding paragraphs (not source): this is what
  // gives real discourse flow — connectives and participant reference that follow what was
  // actually said in the target language. Falls back to source before anything is committed. (D4)
  if (options.precedingContext?.length) {
    for (const ctx of options.precedingContext) {
      if (ctx.source.trim() && ctx.target.trim()) {
        user += `Source: ${stripTrailingBareMarkers(ctx.source)}\n${precedingContextLabel(ctx)}: ${stripTrailingBareMarkers(ctx.target)}\n\n`
      } else if (ctx.source.trim()) {
        // D4 source-fallback: no committed target yet — surface the preceding
        // source as discourse context WITHOUT a Source/Translation pair the model
        // could mimic by echoing a blank "translation".
        user += `Preceding (source, not yet translated): ${stripTrailingBareMarkers(ctx.source)}\n\n`
      }
    }
  }

  // Discourse window — following source (right). Source only; no target available yet.
  if (options.followingSource?.length) {
    const followingSrc = options.followingSource.filter((f) => f.source.trim())
    if (followingSrc.length) {
      // Encode as a context block so the model sees what comes next without
      // being asked to translate it (it will translate the live paragraph).
      user += `Following context (source only — do not translate this block):\n`
      user += followingSrc.map((f) => stripTrailingBareMarkers(f.source)).join("\n") + "\n\n"
    }
  }

  // Live paragraph: encode DRAFTABLE source cells with stable <c id> tags
  // (D11). A locked (already-validated) cell renders IN POSITION instead —
  // source text plus its existing committed target, clearly marked, and
  // deliberately NOT wrapped in a <c id> tag — so a validated cell sitting
  // mid-group doesn't leave a silent gap that makes its drafted neighbors
  // read as artificially adjacent. If the model emits a stray tag for a
  // locked cell anyway, parseParagraphResponse's expectedIds already
  // excludes it, so it's discarded as `extra` (D11) — unchanged.
  const liveSource = options.cells
    .map((c) => (c.lockedTarget !== undefined
      ? `${stripTrailingBareMarkers(c.source)} [already translated — do not output: ${c.lockedTarget}]`
      : `<c id="${c.cellId}">${stripTrailingBareMarkers(c.source)}</c>`))
    .join("\n")
  user += `Source paragraph:\n${liveSource}\n\nTranslation paragraph:\n`

  return [{ role: "system", content: sys }, { role: "user", content: user.trim() }]
}

/**
 * Normalize a user-supplied OpenAI-compatible base URL into endpoints for
 * `/chat/completions` and `/models`. Accepts:
 *   - "http://localhost:8000"                          (we append /v1/...)
 *   - "https://openrouter.ai/api/v1"                   (already has /v1)
 *   - "https://openrouter.ai/api/v1/chat/completions"  (full chat URL)
 * Trailing slashes are ignored.
 */
export function normalizeOpenAIBaseUrl(endpoint: string): { chatUrl: string; modelsUrl: string } {
  const trimmed = endpoint.trim().replace(/\/+$/, "")
  if (trimmed.endsWith("/chat/completions")) {
    const base = trimmed.slice(0, -"/chat/completions".length)
    return { chatUrl: trimmed, modelsUrl: `${base}/models` }
  }
  if (/\/v\d+$/.test(trimmed)) {
    return { chatUrl: `${trimmed}/chat/completions`, modelsUrl: `${trimmed}/models` }
  }
  return { chatUrl: `${trimmed}/v1/chat/completions`, modelsUrl: `${trimmed}/v1/models` }
}

export async function fetchModels(endpoint: string, apiKey?: string): Promise<string[]> {
  const { modelsUrl } = normalizeOpenAIBaseUrl(endpoint)
  const headers: Record<string, string> = {}
  if (apiKey?.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`
  const res = await fetch(modelsUrl, { headers })
  if (!res.ok) throw new LocalizedError(t("rules.completion.failedToFetchModels", { status: res.status, statusText: res.statusText }))
  const data = await res.json()
  return data.data.map((m: { id: string }) => m.id)
}

/**
 * Model A/B assignment echoed by the frontier worker (routes/chat.ts) when a
 * platform experiment served this request. The SPA uses `requestId` to report
 * what the user did with the output (see src/lib/ab/feedback.ts).
 */
export interface AbAssignment {
  requestId: string
  arm: "champion" | "challenger"
  model: string
}

export interface CompleteOptions {
  settings: CompletionSettings
  session: FrontierSession | null
  messages: ChatMessage[]
  stream?: boolean
  onChunk?: (text: string) => void
  /** If provided, the in-flight fetch and stream are aborted when signalled. */
  signal?: AbortSignal
  /** Request watchdog. Override only in focused tests. */
  timeoutMs?: number
  /** Called when the response carries an X-AB-* model-experiment assignment. */
  onAbAssignment?: (ab: AbAssignment) => void
  /** The project this spend belongs to (Frontier only). Pass it for work that
   *  can outlive its route — a batch draft keeps running after the user
   *  navigates away. Omitted → derived from the current URL. */
  projectId?: string
}

export async function complete(options: CompleteOptions): Promise<string> {
  // Offline in the Tauri desktop app: route straight to the local LLM proxy
  // regardless of the configured provider — there is no reachable Frontier or
  // custom endpoint to fall back to. No streaming, no AB assignment, no
  // per-project spend attribution; none of that applies to a local model.
  if (await shouldUseLocalLlm()) {
    const text = await completeWithLocalLlm(options.messages, { signal: options.signal })
    options.onChunk?.(text)
    return stripTrailingBareMarkers(text)
  }

  const effectiveSettings = resolveEffectiveCompletionSettings(
    options.settings,
    getUserProviderOverride(),
  )
  const provider = resolveProvider(effectiveSettings)
  const { url, headers } = await buildRequestTarget(provider, effectiveSettings, options.session)

  // Frontier streams again (Phase 0, 2026-06-11). History: the original
  // chat-worker SSE proxy parsed and re-emitted frames, dropping OpenRouter
  // content chunks that straddled `reader.read()` boundaries — that proxy was
  // replaced by a byte-identical passthrough when chat folded into
  // aquilla-identity (2026-05-26; the Phase 0 usage tee is also an identity
  // transform), and consumeStream below buffers split frames correctly. The
  // old `provider !== "frontier"` guard outlived the bug it worked around.
  const useStream = options.stream === true

  // Frontier only: attribute this spend to the project the caller named, else
  // the project being edited (see activeProjectIdFromPath). The server bills
  // and, when the meter is on, admits the call by this project's org, so a
  // long-running caller must not depend on where the user is now. Custom
  // OpenAI-compatible endpoints may reject unknown body fields, so the hint
  // is never sent to them.
  const projectId =
    provider === "frontier"
      ? options.projectId || activeProjectIdFromPath(window.location.pathname)
      : null

  const request = completionRequestSignal(options.signal, options.timeoutMs)
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        model: effectiveSettings.model || "default",
        messages: options.messages,
        max_tokens: effectiveSettings.maxTokens,
        temperature: effectiveSettings.temperature,
        stream: useStream,
        ...(projectId && { projectId }),
      }),
      signal: request.signal,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => "")
      // AQU-2068: the workspace's weekly AI is used up (402 or a legacy code).
      const refused = provider === "frontier" ? aiRefusalError(res.status, text) : null
      if (refused) throw refused
      // AQU-1158: hosted drafting has no OPENROUTER_API_KEY (typical on
      // api.dev). If the user pasted their own completion key, talk to
      // OpenRouter from the browser — that request never hits our chat
      // proxy, so it is not billed as Aquilla usage.
      if (provider === "frontier" && isHostedOpenRouterUnconfigured(res.status, text)) {
        const byokKey = resolveApiKey("completion", effectiveSettings.apiKey)
        if (byokKey) {
          return complete({
            ...options,
            settings: {
              ...effectiveSettings,
              provider: "custom",
              endpoint: byokEndpointForFrontierFallback(effectiveSettings),
              apiKey: byokKey,
            },
          })
        }
      }
      throw new LocalizedError(t("rules.completion.completionFailed", { status: res.status, text }))
    }

    // A/B experiment assignment (frontier default-model traffic only): surface
    // it so the caller can attribute the eventual accept/edit gesture. Optional
    // chaining: some test stubs fake fetch without a headers object.
    const abRequestId = res.headers?.get("X-AB-Request-Id")
    if (abRequestId && options.onAbAssignment) {
      const arm = res.headers.get("X-AB-Arm")
      options.onAbAssignment({
        requestId: abRequestId,
        arm: arm === "challenger" ? "challenger" : "champion",
        model: res.headers.get("X-AB-Model") ?? "",
      })
    }

    if (useStream && options.onChunk && res.body) {
      return consumeStream(res.body, options.onChunk, request.signal)
    }

    const data = await res.json()
    return stripTrailingBareMarkers(data.choices[0]?.message?.content?.trim() || "")
  } catch (error) {
    if (request.didTimeout()) {
      throw new LocalizedError(t("rules.completion.requestTimedOut"))
    }
    throw error
  } finally {
    request.dispose()
  }
}

const COMPLETION_REQUEST_TIMEOUT_MS = 120_000

function completionRequestSignal(
  externalSignal?: AbortSignal,
  timeoutMs = COMPLETION_REQUEST_TIMEOUT_MS,
): {
  signal: AbortSignal
  didTimeout: () => boolean
  dispose: () => void
} {
  const controller = new AbortController()
  let timedOut = false
  const forwardAbort = () => controller.abort(externalSignal?.reason)
  if (externalSignal?.aborted) forwardAbort()
  else externalSignal?.addEventListener("abort", forwardAbort, { once: true })
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    dispose: () => {
      clearTimeout(timer)
      externalSignal?.removeEventListener("abort", forwardAbort)
    },
  }
}

/**
 * Consume an OpenAI-compatible SSE stream from `/chat/completions`.
 *
 * Two correctness concerns the naive per-chunk split got wrong:
 *   1. SSE events span arbitrary `reader.read()` boundaries — we must buffer
 *      incomplete lines across reads instead of silently losing them.
 *   2. Streaming endpoints return HTTP 200 and embed errors inline
 *      (subscription limits, upstream provider failures). If we only look for
 *      `choices[0].delta.content`, those errors surface as an empty string and
 *      the user sees a blank translation. Detect `data: {"error": ...}` frames
 *      and throw so the caller can surface the message.
 */
async function consumeStream(
  body: ReadableStream<Uint8Array>,
  onChunk: (text: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let full = ""

  const processLine = (line: string): "continue" | "done" => {
    if (!line.startsWith("data: ")) return "continue"
    const payload = line.slice(6).trim()
    if (!payload) return "continue"
    if (payload === "[DONE]") return "done"
    let parsed: {
      choices?: { delta?: { content?: string } }[]
      error?: string | { message?: string }
      message?: string
    }
    try { parsed = JSON.parse(payload) } catch {
      // Shouldn't happen with proper line buffering; log so we notice if upstream changes shape.
      console.warn("[completion] skipped unparseable SSE frame:", payload.slice(0, 200))
      return "continue"
    }
    if (parsed.error) {
      const msg = typeof parsed.error === "string"
        ? (parsed.message || parsed.error)
        : (parsed.error.message || parsed.message || t("rules.completion.streamError"))
      throw new Error(msg)
    }
    const delta = parsed.choices?.[0]?.delta?.content || ""
    if (delta) {
      full += delta
      onChunk(full)
    }
    return "continue"
  }

  while (true) {
    if (signal?.aborted) {
      reader.cancel().catch(() => { /* ignore */ })
      throw new DOMException(t("rules.completion.completionAborted"), "AbortError")
    }
    const { done, value } = await reader.read()
    if (done) {
      // Flush any trailing line left in the buffer.
      if (buffer.trim()) processLine(buffer.trim())
      break
    }
    buffer += decoder.decode(value, { stream: true })
    let newlineIdx: number
    while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newlineIdx).replace(/\r$/, "")
      buffer = buffer.slice(newlineIdx + 1)
      if (processLine(line) === "done") return stripTrailingBareMarkers(full.trim())
    }
  }
  return stripTrailingBareMarkers(full.trim())
}

async function buildRequestTarget(
  provider: CompletionProvider,
  settings: CompletionSettings,
  session: FrontierSession | null,
): Promise<{ url: string; headers: Record<string, string> }> {
  if (provider === "frontier") {
    if (!session?.jwt) {
      throw new LocalizedError(t("rules.completion.signInRequired"))
    }
    return {
      url: FRONTIER_CHAT_URL,
      headers: { Authorization: `Bearer ${session.jwt}` },
    }
  }
  // custom: local, self-hosted, or third-party OpenAI-compatible (OpenRouter, OpenAI, Groq, ...)
  const customEndpoint = (settings.endpoint ?? "").trim()
  if (!customEndpoint) {
    throw new LocalizedError(t("rules.completion.noCustomEndpoint"))
  }
  const { chatUrl } = normalizeOpenAIBaseUrl(customEndpoint)
  const headers: Record<string, string> = {}
  const key = resolveApiKey("completion", settings.apiKey)
  if (key) headers.Authorization = `Bearer ${key}`
  return { url: chatUrl, headers }
}
