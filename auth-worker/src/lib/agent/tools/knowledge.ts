// search_knowledge — the agent's search of the project's uploaded documents
// (AQU-2022). Not gated by knowledgeBaseEnabled, which governs drafting prompts.

import type { AquillaDb } from "../../../../../db/shim/postgres"
import { findKnowledgePassages, searchKnowledge } from "../../../../../db/shared/knowledge"
import { knowledgeBlock } from "../../../../../db/shared/prompt-blocks"
import type { ToolOutcome } from "./types"

export interface KnowledgeSearchArgs {
  q?: unknown
}

export async function executeKnowledgeSearch(
  db: AquillaDb,
  args: KnowledgeSearchArgs,
  ctx: { projectId: string },
): Promise<ToolOutcome> {
  const q = typeof args.q === "string" ? args.q.trim() : ""
  if (!q) return { ok: false, text: "error: search_knowledge needs {q: \"…\"}" }
  try {
    // The phrase as written first; it also finds words too short to search alone.
    const exact = await searchKnowledge(db, ctx.projectId, q)
    const passages = exact.length > 0 ? exact : await findKnowledgePassages(db, ctx.projectId, q)
    if (passages.length === 0) return { ok: true, text: "No uploaded document mentions that." }
    return { ok: true, text: knowledgeBlock(passages) }
  } catch (err) {
    // The passage read has a short time limit; reaching it must not end the agent's run.
    console.warn("[knowledge] search_knowledge failed:", err instanceof Error ? err.message : err)
    return { ok: false, text: "error: the uploaded documents could not be searched. Try a shorter phrase." }
  }
}
