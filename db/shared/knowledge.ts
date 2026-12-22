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
