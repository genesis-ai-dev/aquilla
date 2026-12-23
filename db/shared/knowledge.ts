// Shared knowledge_docs domain logic. Lives in db/shared/ so auth-worker
// routes, the harness agent tools, and the sync-worker external Agent API
// reads all apply the SAME CRUD + org-inheritance + search logic with no
// forked implementation.
//
// Scope: this module owns the knowledge_docs SQL primitives (create / list /
// get / delete / index-result write), org-inherited project reads, plain
// substring search, and node-addressed tree reads (PageIndex-style — a doc's
// extracted text is split into a tree of char-range nodes so an agent can
// fetch one section instead of the whole document). Identity + authorization
// (session JWT, project-role floors) stay in the caller — this module never
// touches HTTP.
//
// Takes the bare `AquillaDb` handle (db/shim/postgres.ts) so it is callable
// from either a route, the harness, or sync-worker's external reads — the
// same handle each inject as `env.AQUILLA_PG`.

import type { AquillaDb } from "../shim/postgres"
import { tokenize } from "../../src/lib/completion/tokenize"
import { forEachNgram } from "../../sync-worker/src/lib/text/char-ngrams"
import { ENGLISH_STOPWORDS } from "../../src/lib/terminology/stopwords"

// ──────────────────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────────────────

export type KnowledgeIndexStatus = "pending" | "ready" | "failed"

export interface KnowledgeNode {
  id: string // "n1", "n1.2", … stable within a doc
  title: string
  summary?: string
  charStart: number // inclusive index into extracted_text
  charEnd: number // exclusive
  children?: KnowledgeNode[]
}

/** What a document is, when whoever added it said (AQU-2968). Keep in step with
 *  the CHECK on knowledge_docs.doc_type. */
export const KB_DOC_TYPES = ["style_guide", "reference_translation", "glossary", "other"] as const
export type KnowledgeDocType = (typeof KB_DOC_TYPES)[number]

export function isKnowledgeDocType(value: unknown): value is KnowledgeDocType {
  return (KB_DOC_TYPES as readonly unknown[]).includes(value)
}

export interface KnowledgeDocMeta {
  id: string
  orgId: number | null
  projectId: string | null
  scope: "project" | "org"
  name: string
  contentType: string | null
  sizeBytes: number
  sha256: string
  r2Key: string
  docSummary: string | null
  indexStatus: KnowledgeIndexStatus
  /** Why the last indexing run ended where it did, phrased for the uploader,
   *  or null when it had nothing to report (AQU-2002). Carried on `ready` rows
   *  too: a doc whose structure landed without summaries is indexed *and* has
   *  something to say about it. */
  indexError: string | null
  /** How many nodes the last successful indexing run left in the doc's tree —
   *  the "sections indexed" count (AQU-1766, AQU-1762). 0 means nothing was
   *  indexed, which is what distinguishes a real index from an empty one, so
   *  it is always a number and never null. Derived in SQL from `index_tree`
   *  (see META_COLS) rather than shipped as the tree itself. */
  nodeCount: number
  /** null when no type was given, as for every in-app upload. */
  docType: KnowledgeDocType | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface KnowledgeSnippet {
  docId: string
  docName: string
  snippet: string
}

export const MAX_KB_ORIGINAL_BYTES = 25 * 1024 * 1024
// A DOCX's raw bytes are also capped by MAX_DOCX_BYTES (shared/docx-limit.ts),
// the server extractor's limit, shared with the rule import. PDFs are not: the
// app reads a PDF's text in the browser (AQU-2551) and sends it with the
// original, which only MAX_KB_ORIGINAL_BYTES limits.
export const MAX_KB_TEXT_CHARS = 2_000_000 // extracted_text truncation
export const KB_EXTENSIONS = [".md", ".txt", ".docx", ".pdf"] as const

export type KnowledgeScopeRef = { projectId: string } | { orgId: number }

// ──────────────────────────────────────────────────────────────────────────
// Row mapping
// ──────────────────────────────────────────────────────────────────────────

// `index_node_count` is DERIVED, not stored: the flattened node count of
// `index_tree`, computed in SQL so every meta read carries "how much was
// indexed" without shipping the tree to the caller (AQU-1766). `strict` is
// load-bearing — in lax mode `$.**` auto-unwraps the root array and counts the
// top-level nodes twice. `silent => true` keeps an unexpected tree shape from
// turning a list read into a 500; it reports 0, which reads as "not indexed".
const NODE_COUNT_COL = `jsonb_array_length(
    jsonb_path_query_array(COALESCE(index_tree, '[]'::jsonb), 'strict $.**.id', '{}', true)
  ) AS index_node_count`

const META_COLS = `id, org_id, project_id, name, content_type, size_bytes, sha256,
  r2_key, doc_summary, index_status, index_error, ${NODE_COUNT_COL},
  doc_type, created_by, created_at, updated_at`

interface Row {
  id: string
  org_id: number | null
  project_id: string | null
  name: string
  content_type: string | null
  size_bytes: number
  sha256: string
  r2_key: string
  doc_summary: string | null
  index_status: string
  index_error: string | null
  index_node_count: number | null
  doc_type: string | null
  created_by: string
  created_at: string
  updated_at: string
}

function rowToMeta(r: Row): KnowledgeDocMeta {
  return {
    id: r.id,
    orgId: r.org_id,
    projectId: r.project_id,
    scope: r.project_id != null ? "project" : "org",
    name: r.name,
    contentType: r.content_type,
    sizeBytes: r.size_bytes,
    sha256: r.sha256,
    r2Key: r.r2_key,
    docSummary: r.doc_summary,
    indexStatus: r.index_status as KnowledgeIndexStatus,
    indexError: r.index_error ?? null,
    // jsonb_array_length comes back as a number from postgres.js and PGlite
    // alike; Number() guards a driver that hands integers back as strings.
    nodeCount: Number(r.index_node_count ?? 0),
    docType: isKnowledgeDocType(r.doc_type) ? r.doc_type : null,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────

export function kbExtension(name: string): (typeof KB_EXTENSIONS)[number] | null {
  const dot = name.lastIndexOf(".")
  if (dot < 0) return null
  const ext = name.slice(dot).toLowerCase()
  return (KB_EXTENSIONS as readonly string[]).includes(ext)
    ? (ext as (typeof KB_EXTENSIONS)[number])
    : null
}

export function kbR2Key(prefix: string | undefined, scope: KnowledgeScopeRef, docId: string): string {
  const p = prefix?.trim().replace(/^\/+|\/+$/g, "") ?? ""
  const pre = p ? `${p}/` : ""
  return "projectId" in scope
    ? `${pre}kb/project/${scope.projectId}/${docId}`
    : `${pre}kb/org/${scope.orgId}/${docId}`
}

export function flattenNodes(tree: KnowledgeNode[] | null): KnowledgeNode[] {
  if (!tree) return []
  const out: KnowledgeNode[] = []
  const walk = (nodes: KnowledgeNode[]) => {
    for (const n of nodes) {
      out.push(n)
      if (n.children) walk(n.children)
    }
  }
  walk(tree)
  return out
}

export function resolveNode(tree: KnowledgeNode[] | null, nodeId: string): KnowledgeNode | null {
  return flattenNodes(tree).find((n) => n.id === nodeId) ?? null
}

/** JSONB comes back as an object from both postgres.js and PGlite; guard the
 *  rare case it arrives as a raw string. */
function parseTree(raw: unknown): KnowledgeNode[] | null {
  if (raw == null) return null
  if (typeof raw === "string") return JSON.parse(raw) as KnowledgeNode[]
  return raw as KnowledgeNode[]
}

// ──────────────────────────────────────────────────────────────────────────
// CRUD primitives
// ──────────────────────────────────────────────────────────────────────────

export interface CreateDocInput {
  id: string
  scope: KnowledgeScopeRef
  name: string
  contentType: string | null
  sizeBytes: number
  sha256: string
  r2Key: string
  extractedText: string
  createdBy: string
  docType?: KnowledgeDocType | null
}

export async function createDoc(db: AquillaDb, doc: CreateDocInput): Promise<void> {
  const orgId = "orgId" in doc.scope ? doc.scope.orgId : null
  const projectId = "projectId" in doc.scope ? doc.scope.projectId : null
  await db
    .prepare(
      `INSERT INTO knowledge_docs
         (id, org_id, project_id, name, content_type, size_bytes, sha256, r2_key, extracted_text, created_by, doc_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      doc.id,
      orgId,
      projectId,
      doc.name,
      doc.contentType,
      doc.sizeBytes,
      doc.sha256,
      doc.r2Key,
      doc.extractedText,
      doc.createdBy,
      doc.docType ?? null,
    )
    .run()
}

/** Project docs AND its org's shared docs, scope-tagged on each row. */
export async function listProjectDocs(db: AquillaDb, projectId: string): Promise<KnowledgeDocMeta[]> {
  const { results } = await db
    .prepare(
      `SELECT ${META_COLS} FROM knowledge_docs
       WHERE project_id = ?
          OR org_id = (SELECT org_id FROM projects WHERE id = ?)
       ORDER BY created_at DESC`,
    )
    .bind(projectId, projectId)
    .all<Row>()
  return results.map(rowToMeta)
}

/** Project + org-inherited docs with each doc's index-node count — the "chunk
 *  count" the Agent API publishes so a caller can tell an indexed doc from one
 *  that merely uploaded (AQU-1762).
 *
 *  Kept as its own export because the Agent API's documented response shape
 *  names it, but it no longer selects anything extra: the in-app card needs the
 *  same count (AQU-1766), so `nodeCount` is part of every doc's meta and this
 *  is `listProjectDocs`. */
export async function listProjectDocsWithNodeCounts(
  db: AquillaDb,
  projectId: string,
): Promise<(KnowledgeDocMeta & { nodeCount: number })[]> {
  return listProjectDocs(db, projectId)
}

export async function listOrgDocs(db: AquillaDb, orgId: number): Promise<KnowledgeDocMeta[]> {
  const { results } = await db
    .prepare(`SELECT ${META_COLS} FROM knowledge_docs WHERE org_id = ? ORDER BY created_at DESC`)
    .bind(orgId)
    .all<Row>()
  return results.map(rowToMeta)
}

export async function getDocMeta(db: AquillaDb, docId: string): Promise<KnowledgeDocMeta | null> {
  const row = await db
    .prepare(`SELECT ${META_COLS} FROM knowledge_docs WHERE id = ?`)
    .bind(docId)
    .first<Row>()
  return row ? rowToMeta(row) : null
}

export async function getDocTree(
  db: AquillaDb,
  docId: string,
): Promise<{ meta: KnowledgeDocMeta; tree: KnowledgeNode[] | null } | null> {
  const row = await db
    .prepare(`SELECT ${META_COLS}, index_tree FROM knowledge_docs WHERE id = ?`)
    .bind(docId)
    .first<Row & { index_tree: unknown }>()
  if (!row) return null
  return { meta: rowToMeta(row), tree: parseTree(row.index_tree) }
}

/** No nodeId → full extracted text. nodeId → its char-range substring, or
 *  null when the id doesn't resolve in the doc's tree.
 *
 *  `tree` is whatever the last indexing run left on the row. The indexing job
 *  reads it to continue from the summaries already there instead of paying for
 *  the whole document again (AQU-2050); it is null before the first run. */
export async function getDocText(
  db: AquillaDb,
  docId: string,
  nodeId?: string,
): Promise<{ meta: KnowledgeDocMeta; text: string; tree: KnowledgeNode[] | null } | null> {
  const row = await db
    .prepare(`SELECT ${META_COLS}, extracted_text, index_tree FROM knowledge_docs WHERE id = ?`)
    .bind(docId)
    .first<Row & { extracted_text: string; index_tree: unknown }>()
  if (!row) return null
  const meta = rowToMeta(row)
  const tree = parseTree(row.index_tree)
  if (nodeId == null) return { meta, text: row.extracted_text, tree }
  const node = resolveNode(tree, nodeId)
  if (!node) return null
  return { meta, text: row.extracted_text.slice(node.charStart, node.charEnd), tree }
}

/** Deletes the row and returns its r2Key (so the caller can delete the R2
 *  object too), or null if no such doc exists. */
export async function deleteDoc(db: AquillaDb, docId: string): Promise<string | null> {
  const row = await db
    .prepare(`DELETE FROM knowledge_docs WHERE id = ? RETURNING r2_key`)
    .bind(docId)
    .first<{ r2_key: string }>()
  return row ? row.r2_key : null
}

/** Write the terminal outcome of one indexing run.
 *
 *  `indexError` is the run's own explanation (AQU-2002) and is always written,
 *  including as `null` on a clean run — a stale reason left behind by an
 *  earlier failure would outlive the retry that cleared it. */
export async function setIndexResult(
  db: AquillaDb,
  docId: string,
  status: KnowledgeIndexStatus,
  tree: KnowledgeNode[] | null,
  docSummary: string | null,
  indexError: string | null = null,
): Promise<void> {
  await db
    .prepare(
      `UPDATE knowledge_docs
          SET index_status = ?, index_tree = ?::jsonb, doc_summary = ?,
              index_error = ?, updated_at = now()
        WHERE id = ?`,
    )
    .bind(status, tree ? JSON.stringify(tree) : null, docSummary, indexError, docId)
    .run()
}

/** Plain case-insensitive substring search across a project's own docs plus
 *  its org's shared docs, with a snippet window around the first match.
 *  position() is exact substring search, not LIKE — % and _ in `q` are
 *  ordinary characters, never wildcards. */
export async function searchKnowledge(
  db: AquillaDb,
  projectId: string,
  q: string,
  limit = 5,
): Promise<KnowledgeSnippet[]> {
  const needle = q.trim().toLowerCase()
  if (!needle) return []
  const { results } = await db
    .prepare(
      `SELECT id, name,
              substr(extracted_text,
                     GREATEST(position(? in lower(extracted_text)) - 240, 1),
                     560) AS snippet
       FROM knowledge_docs
       WHERE (project_id = ? OR org_id = (SELECT org_id FROM projects WHERE id = ?))
         AND position(? in lower(extracted_text)) > 0
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .bind(needle, projectId, projectId, needle, limit)
    .all<{ id: string; name: string; snippet: string }>()
  return results.map((r) => ({ docId: r.id, docName: r.name, snippet: r.snippet.trim() }))
}

/** Length of a passage: 240 characters before the match and the rest after, as searchKnowledge cuts them. */
const PASSAGE_CHARS = 560
/** With PASSAGE_CHARS, the most document text one prompt can carry. */
export const MAX_KNOWLEDGE_PASSAGES = 4
/** Bounds the scan for a long batch. */
const MAX_QUERY_WORDS = 60
/** How many of a batch's n-grams are looked up before the rarest MAX_QUERY_WORDS are kept. */
const MAX_QUERY_NGRAMS = 600
/** The most document text one request reads. Past it, documents go unread and the log says so. */
export const MAX_KNOWLEDGE_SCAN_CHARS = 2_000_000
/** Shared by the reads of one request. A draft waits on them, so they give up long before the connection's own ceiling. */
export const KNOWLEDGE_STATEMENT_TIMEOUT_MS = 1_500

/** A run of a script compared by character n-grams, not words: those written
 *  without spaces, and Korean, whose particles join the noun (docs/decisions/0018).
 *  U+30FC is the Japanese long-vowel mark, which Unicode gives no script. */
const NGRAM_RUN =
  /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]+)/u

/** U+0130 is the one letter that lowercases to two characters, which would shift every position after it. */
function keepLength(text: string): string {
  return text.replaceAll("\u0130", "i")
}

/** `tokenize`, with a change between spaced and unspaced script ending a word: "羊飼いはshepherdと" has "shepherd". */
function scriptWords(text: string): string[] {
  return tokenize(keepLength(text.normalize("NFC"))).flatMap((token) => token.split(NGRAM_RUN).filter(Boolean))
}

/** `max` of `items`, taken evenly from the whole list so the end of a long batch counts too. */
function spread<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items
  return Array.from({ length: max }, (_, i) => items[Math.floor((i * items.length) / max)])
}

interface QueryWord {
  word: string
  /** An n-gram matches wherever it occurs; a word only where a word starts. */
  anywhere: boolean
}

function queryWords(text: string): QueryWord[] {
  const words = new Set<string>()
  const ngrams = new Set<string>()
  for (const w of scriptWords(text.replace(/<[^>]*>/g, " "))) {
    if (NGRAM_RUN.test(w)) {
      forEachNgram(w, (_key, start, length) => ngrams.add(w.slice(start, start + length)))
    } else if (
      // Three letters are a content word in Hebrew or Arabic; in Latin script, mostly a function word.
      w.length >= (/\p{Script=Latin}/u.test(w) ? 4 : 3) && /\p{L}/u.test(w) && !ENGLISH_STOPWORDS.has(w)
    ) {
      words.add(w)
    }
  }
  const longest = [...words]
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_QUERY_WORDS)
  return [
    ...longest.map((word) => ({ word, anywhere: false })),
    ...spread([...ngrams], MAX_QUERY_NGRAMS).map((word) => ({ word, anywhere: true })),
  ]
}

const WORD_CHAR = /[\p{L}\p{N}\p{M}]/u

/** Every place `low` uses the word: "shepherd" finds "shepherds", "rest" does not find "forest". */
function usesOf(low: string, { word, anywhere }: QueryWord): number[] {
  const at: number[] = []
  for (let i = low.indexOf(word); i >= 0; i = low.indexOf(word, i + word.length)) {
    const before = low[i - 1]
    if (anywhere || before === undefined || !WORD_CHAR.test(before) || NGRAM_RUN.test(before)) at.push(i)
  }
  return at
}

interface Passage {
  docId: string
  docName: string
  pos: number
  snippet: string
  score: number
  uses: number
}

/** The passages, across the project's own and its org's shared docs, that share
 *  the rarest words with `text`. Unlike searchKnowledge, which needs `q` to
 *  appear whole, this takes a sentence or a batch of them. Reads the extracted
 *  text, so a document without a summary is found too. The matching runs here,
 *  not in SQL: one pass over text already in memory is faster than a scan per
 *  word, and does not depend on the database's locale. Throws when the read
 *  outlasts KNOWLEDGE_STATEMENT_TIMEOUT_MS. */
export async function findKnowledgePassages(
  db: AquillaDb,
  projectId: string,
  text: string,
  limit = MAX_KNOWLEDGE_PASSAGES,
): Promise<KnowledgeSnippet[]> {
  const candidates = queryWords(text)
  if (candidates.length === 0) return []
  // One statement (one transaction under withStatementTimeout) sizes the
  // project's own documents first, then the newest org documents, and reads
  // only the prefix within MAX_KNOWLEDGE_SCAN_CHARS. octet_length reads the
  // TOAST header without decompressing skipped documents.
  const { results } = await (db.withStatementTimeout?.(KNOWLEDGE_STATEMENT_TIMEOUT_MS) ?? db)
    .prepare(
      `WITH ranked AS (
         SELECT
           id,
           LEAST(octet_length(extracted_text), ?::int) AS size,
           COALESCE(
             SUM(LEAST(octet_length(extracted_text), ?::int)) OVER (
               ORDER BY (project_id IS NULL), updated_at DESC, id
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
             ),
             0
           )::bigint AS used_before,
           COUNT(*) OVER ()::int AS total_docs
         FROM knowledge_docs
         WHERE project_id = ? OR org_id = (SELECT org_id FROM projects WHERE id = ?)
       ),
       budgeted AS (
         SELECT
           id,
           size,
           GREATEST(0::bigint, ?::bigint - used_before) AS budget_left,
           total_docs
         FROM ranked
       ),
       summary AS (
         SELECT
           COUNT(*) FILTER (WHERE size > budget_left)::int AS cut_docs,
           MAX(total_docs)::int AS total_docs
         FROM budgeted
       )
       SELECT
         k.id,
         k.name,
         left(k.extracted_text, LEAST(b.size::bigint, b.budget_left)::int) AS body,
         s.cut_docs,
         s.total_docs
       FROM budgeted b
       CROSS JOIN summary s
       JOIN knowledge_docs k ON k.id = b.id
       WHERE b.size > 0 AND b.budget_left > 0
       ORDER BY k.name, k.id`,
    )
    .bind(MAX_KB_TEXT_CHARS, MAX_KB_TEXT_CHARS, projectId, projectId, MAX_KNOWLEDGE_SCAN_CHARS)
    .all<{ id: string; name: string; body: string; cut_docs: number; total_docs: number }>()
  if (results.length === 0) return []
  const cut = Number(results[0].cut_docs ?? 0)
  if (cut > 0) {
    console.warn(
      `[knowledge] scan limit of ${MAX_KNOWLEDGE_SCAN_CHARS} characters reached in project ${projectId}: ` +
        `${cut} of ${Number(results[0].total_docs ?? results.length)} documents not read in full`,
    )
  }

  const read = results.map((r) => {
    const body = r.body.normalize("NFC")
    const low = keepLength(body).toLowerCase()
    return { id: r.id, name: r.name, body, uses: candidates.map((w) => usesOf(low, w)) }
  })
  // Cut to the rarest only now, so a key term used once in a long batch is not lost among n-grams no document has.
  const kept = candidates
    .map((_, w) => ({ w, total: read.reduce((sum, d) => sum + d.uses[w].length, 0) }))
    .filter((c) => c.total > 0)
    .sort((a, b) => a.total - b.total)
    .slice(0, MAX_QUERY_WORDS)
  const words = kept.map((c) => candidates[c.w])
  const docs = read.map((d) => ({ ...d, uses: kept.map((c) => d.uses[c.w]) }))
  const rarity = kept.map((c) => 1 / c.total)

  const passages: Passage[] = []
  for (const doc of docs) {
    // Every use of every word in reading order, each packed into one number so the sort stays cheap.
    const hits = Float64Array.from(doc.uses.flatMap((at, w) => at.map((pos) => pos * words.length + w))).sort()
    const posOf = (hit: number) => Math.floor(hits[hit] / words.length)
    const wordOf = (hit: number) => hits[hit] % words.length
    // A passage may start at any use, so a word's first one (often a contents
    // page) does not hide a later rule. The best of each stretch is kept.
    const best = new Map<number, { pos: number; score: number; uses: number }>()
    const inside = words.map(() => 0)
    let first = 0
    let end = 0
    for (let i = 0; i < hits.length; i++) {
      const pos = posOf(i)
      const start = Math.max(0, pos - 240)
      while (end < hits.length && posOf(end) + words[wordOf(end)].word.length <= start + PASSAGE_CHARS) inside[wordOf(end++)]++
      while (posOf(first) < start) inside[wordOf(first++)]--
      const score = inside.reduce((sum, n, w) => (n > 0 ? sum + rarity[w] : sum), 0)
      const stretch = Math.floor(pos / PASSAGE_CHARS)
      const kept = best.get(stretch)
      if (!kept || score > kept.score || (score === kept.score && end - first > kept.uses)) {
        best.set(stretch, { pos, score, uses: end - first })
      }
    }
    for (const { pos, score, uses } of best.values()) {
      if (score === 0) continue
      const start = Math.max(0, pos - 240)
      passages.push({ docId: doc.id, docName: doc.name, pos, snippet: doc.body.slice(start, start + PASSAGE_CHARS), score, uses })
    }
  }
  // Of passages with the same words, the one that uses them more: a rule above a contents page.
  passages.sort((a, b) => b.score - a.score || b.uses - a.uses)

  const picked: Passage[] = []
  for (const p of passages) {
    if (picked.length >= limit) break
    if (picked.some((q) => q.docId === p.docId && Math.abs(q.pos - p.pos) < PASSAGE_CHARS)) continue
    picked.push(p)
  }
  return picked.map((p) => ({ docId: p.docId, docName: p.docName, snippet: p.snippet.trim() }))
}

/** The project's "use in drafting" setting, default off. It gates drafting
 *  prompts only; the agent's own search of the documents is never gated. */
export async function isKnowledgeBaseEnabled(db: AquillaDb, projectId: string): Promise<boolean> {
  const enabled = await db.prepare(
    `SELECT settings::jsonb ->> 'knowledgeBaseEnabled' AS enabled
     FROM project_settings WHERE project_id = ?`,
  ).bind(projectId).first<string>("enabled")
  return enabled === "true"
}

/** What a drafting prompt's knowledge block is built from: [] with the setting
 *  off or nothing relevant. Best-effort, a failed read never fails a draft. */
export async function retrieveKnowledgeForDrafting(
  db: AquillaDb,
  projectId: string,
  sourceTexts: readonly string[],
): Promise<KnowledgeSnippet[]> {
  try {
    if (!(await isKnowledgeBaseEnabled(db, projectId))) return []
    return await findKnowledgePassages(db, projectId, sourceTexts.join("\n"))
  } catch (err) {
    console.warn("[knowledge] drafting without documents:", err instanceof Error ? err.message : err)
    return []
  }
}
