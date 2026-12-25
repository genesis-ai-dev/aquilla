// draft — perform the span from the scene brief (graph node `draft`).
//
// Generalizes the agent draft tool (../agent/tools/draft.ts): same numbered
// cell list + strict [{"i","t"}] output + tolerant parse, but the performer
// works FROM THE SCENE BRIEF, not wording-by-wording — target-language idioms
// are explicitly licensed, and the ambiguity register rides in the system
// prompt as HARD constraints ("do not resolve"), which verify_ambiguity later
// enforces with a veto.

import { parseDraftReply } from "../agent/tools/draft"
import type { LintRule } from "../agent/lint"
import type { CellPair } from "../agent/tools/select-cells"
import { termHints, type TermGuidance } from "./project-context"
import { instructionsPromptBlock } from "../../../../db/shared/translation-instructions"
import {
  assemblePromptSections,
  checksHintBlock,
  knowledgeBlock,
  runDirectionsBlock,
  terminologyBlock,
  type KnowledgeHint,
} from "../../../../db/shared/prompt-blocks"
import type { LanguageProfile } from "../../../../db/shared/language-profile"
import { chargeBudget, type AmbiguityEntry, type LlmCall, type RunBudget, type SpanDraft } from "./types"

// v3 (AQU-1691): the "Project decisions" block.
// v4 (AQU-1690): per-cell Bible facts lines, and examples chosen by pack features.
// v5 (AQU-2342 phase 2): the one section order shared by every drafting path
// (db/shared/prompt-blocks.ts) — examples and preceding context move into the
// system prompt; decisions fold into the instructions; the Language profile,
// style rules and org rules ride in the shared checks hint.
// v6 (AQU-2022): passages from the project's uploaded documents.
export const CONTEXTUAL_PROMPT_VERSION = "contextual-draft-v6"

export interface ExamplePair {
  cellId?: string
  source: string
  target: string
  validated: boolean
}

export interface PerformSpanDeps {
  sceneBrief: {
    id: string
    spanId: string
    l1Summary: string
    ambiguityRegister: AmbiguityEntry[]
  }
  /** The cells to draft, in display order (already filtered to the work list). */
  pairs: CellPair[]
  examples: ExamplePair[]
  /** Validated pairs immediately preceding the span (discourse left-context). */
  precedingValidated: CellPair[]
  steeringDirections?: string[]
  /** AQU-2342: the project's resolved translation instructions. */
  translationInstructions?: string
  /** Approved/forbidden renderings for the key terms that appear in THIS span. */
  terms?: TermGuidance[]
  /** AQU-2022: passages of the project's uploaded documents for THIS span. */
  knowledge?: readonly KnowledgeHint[]
  /** AQU-2342: the Language profile — data the Bible data checks verify; its
   *  filled slots join the checks hint. (The decision log is folded into the
   *  instructions.) */
  languageProfile?: LanguageProfile
  /** AQU-2342: style-rule instructions in force for THIS span. */
  styleInstructions?: string[]
  /** Project rules then org rules, already narrowed to the run's lane. */
  rules?: LintRule[]
  /** Per-cell constraints from a previous quorum rejection (redraft loop —
   *  losing verdicts, never "improve this"). */
  constraints?: { cellId: string; constraints: string[] }[]
  /** AQU-1690: one Bible facts line per cell id (who speaks to whom, quote
   *  levels, participants, "you"), shown under its segment. */
  facts?: ReadonlyMap<string, string>
  sourceLanguage?: string
  targetLanguage?: string
  llm: LlmCall
  budget: RunBudget
}

export type PerformSpanResult =
  | { ok: true; draft: SpanDraft; missedCellIds: string[] }
  | { ok: false; error: string }

/** FNV-1a over the effective system prompt (idiom from useCompletion.ts). */
export function promptFingerprint(prompt: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < prompt.length; index++) {
    hash ^= prompt.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, "0")
}

function performerSystemPrompt(deps: PerformSpanDeps): string {
  const pair = deps.targetLanguage
    ? `You translate${deps.sourceLanguage ? ` from ${deps.sourceLanguage}` : ""} into ${deps.targetLanguage}.`
    : "You translate into the project's target language — infer it from the example pairs."

  // AQU-1690: the facts lines are pack data, not guesses — say so once.
  const factsNote = deps.pairs.some((p) => deps.facts?.has(p.cellId))
    ? `Bible data — given facts. A segment may carry a "Facts:" line: who speaks to whom, where each quotation opens and closes (level 1 is the outer quotation, level 2 a quotation inside it), who is named, and whether "you" is singular or plural. Treat these as true. Mark each quotation with the project's quotation marks for its level.`
    : ""

  const register =
    deps.sceneBrief.ambiguityRegister.length > 0
      ? `Ambiguity register — HARD constraints. Each item below is ambiguous ON PURPOSE in the source. Your draft must keep it just as open; do NOT resolve, clarify, or pick a reading:\n${deps.sceneBrief.ambiguityRegister.map((a) => `- [${a.id}] ${a.question}`).join("\n")}`
      : ""

  const examples =
    deps.examples.length > 0
      ? `Translation pairs from this project (imitate them):\n${deps.examples
          .map((e) => `${e.validated ? "✓" : "·"} ${JSON.stringify(e.source)} → ${JSON.stringify(e.target)}`)
          .join("\n")}`
      : ""
  const preceding =
    deps.precedingValidated.length > 0
      ? `Immediately preceding, already-translated segments (continue their discourse flow):\n${deps.precedingValidated
          .map((p) => `${p.canonicalRef ?? "·"}: ${JSON.stringify(p.source)} → ${JSON.stringify(p.target)}`)
          .join("\n")}`
      : ""

  // [[ctx:draft]] routes the scripted e2e mock (scripts/mock-openrouter.ts).
  // AQU-2342: the ONE section order (db/shared/prompt-blocks.ts). Key terms
  // and checks are HARD constraints: an inconsistently rendered key term is the
  // defect a translation consultant rejects a whole book over. Steering lasts
  // one wave; the instructions, checks and terms hold for every draft.
  return assemblePromptSections({
    role: `[[ctx:draft]] ${pair} You are the PERFORMER in a two-role translation pipeline: an analyzer has already construed the scene below. Work from the scene brief — translate the scene's moves, not word by word. Target-language idioms are explicitly licensed where they carry the same move with the same social force.`,
    instructions: instructionsPromptBlock(deps.translationInstructions),
    checks: checksHintBlock({
      rules: (deps.rules ?? []).filter((r) => r.enabled),
      styleInstructions: deps.styleInstructions ?? [],
      languageProfile: deps.languageProfile ?? null,
    }),
    terminology: terminologyBlock(termHints(deps.terms ?? [])),
    knowledge: knowledgeBlock(deps.knowledge ?? []),
    examples,
    context: [`Scene brief: ${deps.sceneBrief.l1Summary}`, register, preceding, factsNote].filter(Boolean).join("\n\n"),
    directions: runDirectionsBlock(deps.steeringDirections),
    output: `Rules:
1. Translate segment by segment; do not merge, split, or reorder segments.
2. Keep names, numbers, and punctuation conventions consistent with the example pairs.
3. Preserve every registered ambiguity exactly as open as the source leaves it.
4. Render every key term listed above with one of its approved renderings.
5. Output STRICT JSON only: an array like [{"i":1,"t":"<translation>"}] with one object per input segment, i matching the input number. No prose, no code fences.`,
  })
}

function userPrompt(deps: PerformSpanDeps): string {
  const constraintsById = new Map((deps.constraints ?? []).map((c) => [c.cellId, c.constraints]))
  const numbered = deps.pairs
    .map((p, i) => {
      const cs = constraintsById.get(p.cellId)
      const facts = deps.facts?.get(p.cellId)
      const constraintNote =
        (facts ? `\n   Facts: ${facts}` : "") +
        (cs && cs.length > 0 ? `\n   Constraints from review (satisfy each): ${cs.join("; ")}` : "")
      return `${i + 1}. ${p.canonicalRef ? `[${p.canonicalRef}] ` : ""}${p.source}${constraintNote}`
    })
    .join("\n")
  return `Translate these ${deps.pairs.length} segments:\n${numbered}`
}

export async function performSpan(deps: PerformSpanDeps): Promise<PerformSpanResult> {
  if (deps.pairs.length === 0) return { ok: false, error: "no cells to draft" }
  const system = performerSystemPrompt(deps)
  const charge = chargeBudget(deps.budget, "mid")
  if (!charge.ok) return { ok: false, error: `budget: ${charge.reason}` }

  const reply = await deps.llm({
    system,
    user: userPrompt(deps),
    tier: "mid",
    maxTokens: 6144,
    temperature: 0,
    label: "draft",
  })
  const parsed = parseDraftReply(reply)
  if (parsed.size === 0) {
    // parseDraftReply swallows the parse error, so re-run it here to surface
    // WHY. Without this an operator sees only "no parseable array" and cannot
    // tell a truncated response (raise maxTokens) from a malformed one (the
    // model emitted a bad character mid-array — one glitch discards the whole
    // span). Deliberately logs no reply text: these are translation drafts,
    // and the failure classification is the diagnostic value, not the content.
    const start = reply.indexOf("[")
    const end = reply.lastIndexOf("]")
    let why = end <= start ? "no closing ] (truncated mid-array?)" : "no {i,t} items"
    if (end > start) {
      try {
        JSON.parse(reply.slice(start, end + 1))
      } catch (err) {
        why = err instanceof Error ? err.message.slice(0, 120) : "parse failed"
      }
    }
    console.error(
      `[contextual] draft reply unparseable (${deps.pairs.length} segments, ${reply.length} chars): ${why}`,
    )
    return { ok: false, error: "drafting model returned no parseable [{i,t}] array" }
  }

  const cells: { cellId: string; text: string }[] = []
  const missedCellIds: string[] = []
  deps.pairs.forEach((p, i) => {
    const t = parsed.get(i + 1)
    if (t && t.trim()) cells.push({ cellId: p.cellId, text: t.trim() })
    else missedCellIds.push(p.cellId)
  })

  const exampleIds = Array.from(
    new Set(deps.examples.flatMap((e) => (e.cellId ? [e.cellId] : []))),
  )
  return {
    ok: true,
    draft: {
      spanId: deps.sceneBrief.spanId,
      sceneBriefId: deps.sceneBrief.id,
      cells,
      exampleIds,
      promptVersion: `${CONTEXTUAL_PROMPT_VERSION}:${promptFingerprint(system)}`,
    },
    missedCellIds,
  }
}
