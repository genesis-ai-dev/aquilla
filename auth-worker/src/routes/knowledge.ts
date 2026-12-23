// Knowledge base HTTP surface (spec: docs/superpowers/specs/2026-08-07-knowledge-base-design.md).
// projectKnowledge mounts at /api/v2/projects, orgKnowledge at /api/v2/orgs.
// Originals live in R2 (SNAPSHOTS) under kb/…; extracted text + tree in
// knowledge_docs via db/shared/knowledge.ts. Indexing runs on the per-document
// Durable Object driver (AQU-2051, src/knowledge-index-do.ts), on a connection
// of its own — see indexDocOnOwnConnection (AQU-1763) for the fallback path
// used where that binding is absent.
import { Hono, type Context } from "hono"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { ROLE, type Env } from "../types"
import { resolveProjectRole } from "../services/project-permissions"
import { getEffectiveOrgRole } from "../services/org-permissions"
import {
  roleWithoutUnelevatedAdmin,
  orgLevelWithoutUnelevatedAdmin,
} from "../services/elevation-gate"
import { DocumentExtractionError, extractTextFromDocx, startsAsPdf } from "./parse-document"
import { shipLog } from "../posthog-logs"
import { declaresOversizeBody, readBytesWithLimit } from "../../../shared/http-body-limit"
import { indexKnowledgeDoc, KB_INDEX_BUDGET_MS } from "../lib/knowledge/index-doc"
import { kickKnowledgeIndexDriver } from "../lib/knowledge/index-driver"
import { propagateKnowledgeDocs } from "../../../db/shared/inherited-settings"
import { makePostgres, type AquillaDb } from "../../../db/shim/postgres"
import {
  createDoc,
  listProjectDocs,
  listOrgDocs,
  getDocMeta,
  getDocTree,
  getDocText,
  deleteDoc,
  searchKnowledge,
  retrieveKnowledgeForDrafting,
  kbExtension,
  kbR2Key,
  MAX_KB_ORIGINAL_BYTES,
  MAX_KB_TEXT_CHARS,
  type KnowledgeScopeRef,
  type KnowledgeDocMeta,
  type KnowledgeDocType,
} from "../../../db/shared/knowledge"
import { MAX_DOCX_BYTES } from "../../../shared/docx-limit"

type ErrorCode =
  | "not_found"
  | "permission_denied"
  | "validation_failed"
  | "storage_unavailable"
  | "job_failed"
  // AQU-2551: a PDF arrived without the text the app reads from it.
  | "pdf_text_required"
  // A DOCX over MAX_DOCX_BYTES. The app checks the size before uploading and
  // words this code itself; the message is for other callers.
  | "docx_too_large"

function errorJson(code: ErrorCode, message: string, status: ContentfulStatusCode) {
  return { body: { error: { code, message } }, status } as const
}

// ──────────────────────────────────────────────────────────────────────────
// Shared internals
// ──────────────────────────────────────────────────────────────────────────

/** decodeURIComponent that never throws (mirrors agent-artifacts.ts). */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("")
}

/** Content type stored/served for the original blob, keyed on the validated extension.
 *  The client-sent Content-Type header is never trusted here: /original serves this
 *  value with Content-Disposition: inline, so a caller could otherwise upload a .md/.txt
 *  file with Content-Type: text/html and get stored XSS served from the worker origin. */
const KB_CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}

function kbContentTypeForExtension(fileName: string): string {
  const ext = kbExtension(fileName)
  return (ext && KB_CONTENT_TYPE_BY_EXTENSION[ext]) ?? "application/octet-stream"
}

type ExtractResult =
  | {
      ok: true
      text: string
      /** Only the first MAX_KB_TEXT_CHARS of the document's text was kept. */
      truncated: boolean
    }
  | {
      ok: false
      code: ErrorCode
      message: string
      status: ContentfulStatusCode
      /** Inflated size of word/document.xml, when the failure was about it. */
      documentXmlBytes?: number
    }

/** `pdfText`: the text the app read from a PDF in the browser (AQU-2551). The
 *  server never reads a PDF itself; it checks that the original is one. */
function extractText(fileName: string, bytes: Uint8Array, pdfText: string | null): ExtractResult {
  const ext = kbExtension(fileName)
  let text: string
  if (ext === ".md" || ext === ".txt") {
    text = new TextDecoder().decode(bytes)
  } else if (ext === ".pdf") {
    if (!startsAsPdf(bytes)) {
      return { ok: false, code: "validation_failed", message: "the file is not a PDF", status: 422 }
    }
    text = pdfText ?? ""
  } else if (ext === ".docx") {
    if (bytes.byteLength > MAX_DOCX_BYTES) {
      return {
        ok: false,
        code: "docx_too_large",
        message: `file exceeds the ${MAX_DOCX_BYTES}-byte extraction limit`,
        status: 400,
      }
    }
    try {
      text = extractTextFromDocx(bytes)
    } catch (err) {
      // AQU-1499: this used to be a bare `catch` returning a flat "could not
      // extract text", so an uploader whose file failed for a knowable,
      // fixable reason had nothing to act on and no way to tell a bad file
      // from a bad parser. DocumentExtractionError messages are authored in
      // parse-document.ts for exactly this — they name no internals and are
      // passed through verbatim. Anything else still reports generically.
      if (err instanceof DocumentExtractionError) {
        return {
          ok: false,
          code: "validation_failed",
          message: `could not extract text: ${err.message}`,
          status: 422,
          ...(err.documentXmlBytes !== undefined ? { documentXmlBytes: err.documentXmlBytes } : {}),
        }
      }
      console.error("[knowledge] text extraction failed:", err)
      return { ok: false, code: "validation_failed", message: "could not extract text", status: 422 }
    }
  } else {
    return { ok: false, code: "validation_failed", message: "unsupported file extension", status: 400 }
  }

  if (!text.trim()) {
    return {
      ok: false,
      code: "validation_failed",
      message: "document contains no extractable text",
      status: 422,
    }
  }
  return {
    ok: true,
    text: text.slice(0, MAX_KB_TEXT_CHARS),
    truncated: text.length > MAX_KB_TEXT_CHARS,
  }
}

/** Fire-and-forget a background task off c.executionCtx.waitUntil when there
 *  is one. Hono throws on `c.executionCtx` when the request was made without a
 *  real ExecutionContext (the vitest harness calls app.fetch directly), so fall
 *  back to letting the promise settle on its own — same pattern as
 *  `runIndexing` below and the middleware in index.ts. */
function runInBackground(c: Context<AuthHonoEnv>, task: Promise<void>): void {
  try {
    c.executionCtx.waitUntil(task)
  } catch {
    void task
  }
}

/** A Postgres handle the indexing job owns, plus the release that hands it
 *  back. The job always awaits `close`, so it runs exactly once per handle. */
export interface IndexingConnection {
  db: AquillaDb
  close(): Promise<void>
}

/** Open a connection the indexing job owns, or null when this worker has no
 *  connection string to open one from (the vitest harness injects AQUILLA_PG
 *  directly and sets none). */
export function openIndexingConnection(
  env: Pick<Env, "PG_CONNECTION_STRING">,
): IndexingConnection | null {
  if (!env.PG_CONNECTION_STRING) return null
  const shim = makePostgres(env.PG_CONNECTION_STRING)
  return { db: shim as unknown as AquillaDb, close: () => shim.close() }
}

/** Index one doc on a connection that outlives the response, releasing it only
 *  once the job has settled.
 *
 *  AQU-1763: this job must NOT run on the request-scoped `AQUILLA_PG` shim.
 *  index.ts closes that shim in its `finally` the moment the Response returns,
 *  and postgres.js `end({ timeout: 5 })` destroys the pool 5s later — while
 *  indexing is still awaiting a model round-trip, for as long as
 *  `KB_INDEX_BUDGET_MS` allows. Both the terminal `index_status='ready'`
 *  write and the compensating `'failed'` write in its catch then landed on a
 *  dead connection, so the row never left `pending`: every upload showed
 *  "Indexing…" and then "Indexing stalled" (AQU-1376's read-side window) for a
 *  document that was never indexed at all — whatever its size, format or
 *  language. The job therefore owns its connection for its lifetime, the same
 *  contract the other post-response writers use (routes/agent.ts's `runShim`,
 *  routes/chat.ts's `afterResponse`).
 *
 *  `open` is injectable so the regression test can supply a live handle while
 *  the request-scoped one is already dead. */
export async function indexDocOnOwnConnection(
  env: Env,
  docId: string,
  open: (env: Pick<Env, "PG_CONNECTION_STRING">) => IndexingConnection | null = openIndexingConnection,
): Promise<void> {
  const own = open(env)
  try {
    await indexKnowledgeDoc(env, own?.db ?? env.AQUILLA_PG, docId)
  } finally {
    // Releasing the connection must not mask the job's own outcome, and
    // indexKnowledgeDoc never throws — so a close failure is logged, not raised.
    await own?.close().catch((err: unknown) => {
      console.error(`[knowledge] releasing the indexing connection for ${docId} failed:`, err)
    })
  }
}

/** Hand the indexing job to the per-document Durable Object driver (AQU-2051),
 *  which runs it on its own alarm invocation and so is not cut off by this
 *  request's ~30 s `waitUntil` budget. The handshake is deliberately tiny
 *  (store the job, arm the alarm, 202), so the upload or retry response returns
 *  as fast as it did before.
 *
 *  Where the binding is absent — the vitest route suites, and any environment
 *  deployed before the DO migration — this keeps the old behaviour exactly:
 *  the job runs off `c.executionCtx.waitUntil`, or, in the test harness where
 *  there is no real ExecutionContext and the getter throws, by letting the
 *  promise settle on its own (the pattern used elsewhere in this worker, e.g.
 *  routes/project-members.ts).
 *
 *  A kick that fails is NOT retried in-request: see `kickKnowledgeIndexDriver`
 *  for why a local fallback there would race the alarm it may already have
 *  armed. */
function runIndexing(c: Context<AuthHonoEnv>, docId: string): void {
  const kick = kickKnowledgeIndexDriver(c.env, docId)
  if (kick) {
    runInBackground(c, kick)
    return
  }
  runInBackground(
    c,
    indexDocOnOwnConnection(c.env, docId).catch((err: unknown) => {
      console.error(`[knowledge] indexing job for ${docId} failed to start:`, err)
    }),
  )
}

/** AQU-2002: how long after its last write an indexing job may still be
 *  running. A job settles inside its whole-job budget (`KB_INDEX_BUDGET_MS`),
 *  itself inside the platform's waitUntil window, so past this window nothing
 *  is in flight any more.
 *
 *  This is the *server's* debounce, deliberately much shorter than the read
 *  side's `KB_INDEX_STALE_MS` (5 min, src/lib/frontier/knowledge-base.ts): the
 *  UI only offers the retry button once a doc looks stalled, so a human retry
 *  always clears this window. What it does catch is a second request for a job
 *  already in flight — a double-clicked button, a replayed request, two agents
 *  reindexing the same doc — which would otherwise start a duplicate job and
 *  reset the staleness clock out from under the first one.
 *
 *  AQU-2051 revisited this against the driver's ceiling, as that ticket asked,
 *  and left it where it is — still derived from the *request-hosted* budget,
 *  which is the only path this row-level claim now has to cover on its own. A
 *  driver-hosted run legitimately outlasts this window (`KB_DRIVER_BUDGET_MS`),
 *  but it can no longer be double-started by doing so: the per-document object
 *  refuses a second job while it is driving, and its heartbeat keeps the row
 *  off the read side's stalled list for as long as it works, so the retry
 *  button is never offered over a live job at all. So this stays the cheap
 *  first line — it stops a duplicate request before any object is reached —
 *  and it still clears long before a dead job's row goes stale, so a human
 *  retry is never blocked. */
export const KB_REINDEX_DEBOUNCE_MS = KB_INDEX_BUDGET_MS + 30_000

/** Restart indexing for one doc, unless a job is already running for it.
 *
 *  The claim is the UPDATE itself, so two concurrent requests cannot both win
 *  it: the row only moves back to `pending` when it is not already a *fresh*
 *  `pending`, and the caller that fails to move it starts no job. Retrying a
 *  doc also clears the previous run's `index_error` — the reason belongs to the
 *  run that produced it, and leaving it in place would make the retry look like
 *  it had already failed. */
async function restartIndexing(c: Context<AuthHonoEnv>, docId: string): Promise<Response> {
  // updated_at is the clock the read side uses to tell "indexing now" from
  // "stalled since forever" (AQU-1376), so a retry has to restart it — without
  // this an older doc would look stalled the instant it went back to pending.
  const claimed = await c.env.AQUILLA_PG.prepare(
    `UPDATE knowledge_docs
        SET index_status = 'pending', index_error = NULL, updated_at = now()
      WHERE id = ?
        AND NOT (index_status = 'pending'
                 AND updated_at > now() - make_interval(secs => ?::int))
    RETURNING id`,
  )
    .bind(docId, Math.round(KB_REINDEX_DEBOUNCE_MS / 1000))
    .first<{ id: string }>()
  if (!claimed) return c.json({ ok: true, alreadyIndexing: true }, 202)
  runIndexing(c, docId)
  return c.json({ ok: true }, 202)
}

/** The multipart envelope of a PDF upload: the original (up to its own cap)
 *  plus its text (up to MAX_KB_TEXT_CHARS, at most 3 UTF-8 bytes a UTF-16
 *  unit), with room for the part headers. */
export const MAX_KB_PDF_FORM_BYTES = MAX_KB_ORIGINAL_BYTES + 3 * MAX_KB_TEXT_CHARS + 64 * 1024

const PDF_TEXT_REQUIRED: Record<"app" | "api", string> = {
  app: "PDFs are read in the app before they are uploaded: reload the page and upload this PDF again.",
  api: "PDFs can't be read through the API: send the document's text as a .txt or .md file, or upload the PDF in the app.",
}

/** AQU-2838 (slow networks): the app may send the text gzipped, as a
 *  `textGz` file part, in place of the `text` field (an old page still sends
 *  `text`, which wins when both come). Only as much is unzipped as the route
 *  keeps (`maxChars`), so a small zip that would unpack to gigabytes stops
 *  there. Null when it is not valid gzip: the upload is then refused as
 *  having no text, and the app sends the plain text instead. */
export async function gunzipText(gz: Blob, maxChars: number): Promise<string | null> {
  if (typeof DecompressionStream === "undefined") return null
  try {
    const reader = gz.stream().pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream()).getReader()
    let out = ""
    for (;;) {
      if (out.length > maxChars) {
        await reader.cancel().catch(() => {})
        return out
      }
      const { done, value } = await reader.read()
      if (done) return out
      out += value
    }
  } catch {
    return null
  }
}

/** AQU-2551 re-review finding 6: a PDF form of up to ~31 MB was held three
 *  times at once (the raw body, the parsed form, the file's buffer), about
 *  80–90 MB of a Worker's 128 MB. Now: a declared Content-Length over the cap
 *  is refused before a byte is read; the form is parsed once, straight from
 *  the request, through a byte counter that stops it past the cap (a body
 *  with no declared length); and only the file's one buffer is kept. */
export async function readPdfForm(
  headers: Headers,
  body: ReadableStream<Uint8Array> | null,
): Promise<{ ok: true; bytes: Uint8Array; text: string } | { ok: false; reason: "too-large" | "bad-form" | "no-text" }> {
  if (declaresOversizeBody(headers, MAX_KB_PDF_FORM_BYTES)) return { ok: false, reason: "too-large" }
  let seen = 0
  let tooLarge = false
  const capped = body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctrl) {
      seen += chunk.byteLength
      if (seen > MAX_KB_PDF_FORM_BYTES) {
        tooLarge = true
        ctrl.error(new Error("form exceeds its limit"))
        return
      }
      ctrl.enqueue(chunk)
    },
  }))
  let file: ReturnType<FormData["get"]>
  let text: ReturnType<FormData["get"]>
  let textGz: ReturnType<FormData["get"]>
  try {
    const form = await new Response(capped ?? null, { headers: { "content-type": headers.get("content-type") ?? "" } }).formData()
    file = form.get("file")
    text = form.get("text")
    textGz = form.get("textGz")
  } catch {
    return { ok: false, reason: tooLarge ? "too-large" : "bad-form" }
  }
  if (!file || typeof file === "string") return { ok: false, reason: "bad-form" }
  // A form sends its text's line ends as CRLF; the text is stored with LF.
  // Only the first MAX_KB_TEXT_CHARS + 1 characters are kept (the one past
  // the cap tells the route the text was cut), so the line-end pass runs
  // over no more than that. A CRLF shrinks to one character, so a raw prefix
  // twice that long always holds them, whatever its line ends.
  const kept = MAX_KB_TEXT_CHARS + 1
  if (typeof text !== "string" && textGz && typeof textGz !== "string") text = await gunzipText(textGz as Blob, 2 * kept)
  textGz = null
  if (typeof text !== "string") return { ok: false, reason: "no-text" }
  const bytes = new Uint8Array(await (file as File).arrayBuffer())
  file = null
  return { ok: true, bytes, text: text.slice(0, 2 * kept).replace(/\r\n?/g, "\n").slice(0, kept) }
}

/** AQU-2551 (review findings 1–3): the server no longer reads PDFs. The app
 *  reads one in the browser and posts a form with the original (`file`) and
 *  its text (`text`); the original is stored as it came. A PDF sent any other
 *  way (raw bytes from an old page, or the Agent API) is refused with
 *  `pdf_text_required`. */
async function readPdfUpload(
  c: Context<AuthHonoEnv>,
  via: "app" | "api",
): Promise<
  | { ok: true; bytes: Uint8Array; text: string }
  | { ok: false; body: ReturnType<typeof errorJson>["body"]; status: ContentfulStatusCode }
> {
  const refused = () => errorJson("pdf_text_required", PDF_TEXT_REQUIRED[via], 415)
  const type = c.req.header("content-type") ?? ""
  if (via === "api" || !type.toLowerCase().startsWith("multipart/form-data")) return { ok: false, ...refused() }
  const read = await readPdfForm(c.req.raw.headers, c.req.raw.body)
  if (read.ok) return read
  if (read.reason === "too-large") {
    return { ok: false, ...errorJson("validation_failed", `file exceeds the ${MAX_KB_ORIGINAL_BYTES}-byte limit`, 400) }
  }
  if (read.reason === "no-text") return { ok: false, ...refused() }
  return { ok: false, ...errorJson("validation_failed", "expected a form with the PDF and its text", 400) }
}

/** The one upload implementation: extension allowlist → size cap → text
 *  extraction → R2 put → row insert → async indexing. Exported so the
 *  server-to-server route the Agent API bridges through (routes/
 *  knowledge-internal.ts, AQU-1762) runs exactly this, rather than forking a
 *  second uploader that would strand its docs at index_status 'pending'. */
/**
 * OPS-59: the numeric writer for a propagation's bookkeeping write.
 *
 * `project_settings.updated_by` is BIGINT, so this must NOT be the username
 * that `knowledge_docs.created_by` (TEXT) takes — that mismatch is the whole
 * finding. Two kinds of caller reach {@link handleUpload}: the in-app routes,
 * which carry an authenticated session, and `routes/knowledge-internal.ts`,
 * a shared-secret server-to-server route that has no session at all and names
 * its principal in `x-acting-user-id` instead. Reading the session
 * unconditionally would throw on the second. `settingsWriterId` coerces
 * whatever comes back, so an unreadable value costs the attribution, not the
 * write.
 */
function propagationWriterId(c: Context<AuthHonoEnv>): number | string | null {
  const sessionUser = c.get("user") as AuthHonoEnv["Variables"]["user"] | undefined
  if (sessionUser) return sessionUser.id
  return c.req.header("x-acting-user-id")?.trim() ?? null
}

export async function handleUpload(
  c: Context<AuthHonoEnv>,
  scope: KnowledgeScopeRef,
  createdBy: string,
  /** "api": the Agent API, which has no browser to read a PDF first. */
  via: "app" | "api" = "app",
  /** The connector's approved plan (AQU-2968) fixes the document's id, so a
   *  retried commit finds the document it already stored, and its type. */
  planned: { docId?: string; docType?: KnowledgeDocType } = {},
): Promise<Response> {
  if (planned.docId) {
    const existing = await getDocMeta(c.env.AQUILLA_PG, planned.docId)
    if (existing) {
      if (!("projectId" in scope) || existing.projectId !== scope.projectId) {
        const { body, status } = errorJson("validation_failed", "that document id is already in use", 409)
        return c.json(body, status)
      }
      return c.json({ doc: existing }, 200)
    }
  }
  const bucket = c.env.SNAPSHOTS
  if (!bucket) {
    const { body, status } = errorJson(
      "storage_unavailable",
      "artifact storage (SNAPSHOTS) is not configured on this worker",
      503,
    )
    return c.json(body, status)
  }

  const rawName = c.req.header("x-doc-name")?.trim()
  const fileName = rawName ? safeDecode(rawName) : ""
  if (!fileName) {
    const { body, status } = errorJson("validation_failed", "x-doc-name header is required", 400)
    return c.json(body, status)
  }
  if (kbExtension(fileName) == null) {
    const { body, status } = errorJson("validation_failed", "unsupported file extension", 400)
    return c.json(body, status)
  }

  // The request's Content-Type header is ignored for storage: it is client-controlled
  // and, since /original serves it back with Content-Disposition: inline, trusting it
  // would let an uploader mislabel bytes (e.g. name x.md, Content-Type: text/html) and
  // get them rendered as HTML for any viewer who opens the original. Derive it instead
  // from the extension we already validated above.
  const contentType = kbContentTypeForExtension(fileName)
  let bytes: Uint8Array
  let pdfText: string | null = null
  if (kbExtension(fileName) === ".pdf") {
    const read = await readPdfUpload(c, via)
    if (!read.ok) return c.json(read.body, read.status)
    bytes = read.bytes
    pdfText = read.text
  } else {
    // AQU-2594: read through the cap (AQU-1858's reader), not whole and then
    // measured: a chunked body could otherwise hold the platform's 100 MB+
    // request limit in a 128 MB isolate.
    const upload = await readBytesWithLimit(c.req.raw.headers, c.req.raw.body, MAX_KB_ORIGINAL_BYTES)
    if (!upload.ok) {
      const { body, status } = errorJson(
        "validation_failed",
        `file exceeds the ${MAX_KB_ORIGINAL_BYTES}-byte limit`,
        400,
      )
      return c.json(body, status)
    }
    bytes = upload.bytes
  }
  if (bytes.byteLength === 0) {
    const { body, status } = errorJson("validation_failed", "uploaded file is empty", 400)
    return c.json(body, status)
  }
  // A PDF's form is capped at MAX_KB_PDF_FORM_BYTES; its original has its own cap.
  if (bytes.byteLength > MAX_KB_ORIGINAL_BYTES) {
    const { body, status } = errorJson(
      "validation_failed",
      `file exceeds the ${MAX_KB_ORIGINAL_BYTES}-byte limit`,
      400,
    )
    return c.json(body, status)
  }

  const extracted = extractText(fileName, bytes, pdfText)
  if (!extracted.ok) {
    // AQU-1499: count the rejections. Partners hit this on their first
    // knowledge-base upload and work around it privately (re-saving the file),
    // so without a queryable record of its own the failure stays invisible to
    // us — the generic 4xx log the global middleware already ships cannot be
    // counted by reason or by document.xml size.
    runInBackground(
      c,
      shipLog(c.env, "aquilla-identity", "warn", `kb-extract-failed: ${extracted.code}`, {
        "kb.extension": kbExtension(fileName) ?? "unknown",
        "kb.size_bytes": bytes.byteLength,
        "kb.document_xml_bytes": extracted.documentXmlBytes,
        "kb.reason": extracted.message,
        "http.status": extracted.status,
      }),
    )
    const { body, status } = errorJson(extracted.code, extracted.message, extracted.status)
    return c.json(body, status)
  }

  const id = planned.docId ?? crypto.randomUUID()
  const sha256 = await sha256Hex(bytes)
  const r2Key = kbR2Key(c.env.R2_KEY_PREFIX, scope, id)

  await bucket.put(r2Key, bytes, {
    httpMetadata: contentType ? { contentType } : undefined,
  })

  try {
    await createDoc(c.env.AQUILLA_PG, {
      id,
      scope,
      name: fileName,
      contentType,
      sizeBytes: bytes.byteLength,
      sha256,
      r2Key,
      extractedText: extracted.text,
      createdBy,
      docType: planned.docType ?? null,
    })
  } catch (err) {
    // Roll back the orphaned R2 object so a failed insert leaves no dangling blob.
    await bucket.delete(r2Key).catch(() => {})
    // [Pen test] API security & data exposure (2026-09-03): this used to echo
    // `String(err)` — a raw Postgres driver error, which can name
    // tables/columns/constraints — straight back to the caller. Log it
    // server-side, return a generic message (mirrors
    // sync-worker/src/external/errors.ts's toErrorResponse).
    console.error("[knowledge] doc insert failed:", err)
    const { body, status } = errorJson("job_failed", "knowledge doc insert failed", 500)
    return c.json(body, status)
  }

  // AQU-2002: the pipeline shipped no events at all, so "the upload never
  // indexed" could not be answered from telemetry — not even "did the bytes
  // ever reach us". This is the first of the four (upload-received,
  // index-started, index-ready/degraded, index-failed; the rest are in
  // lib/knowledge/index-doc.ts).
  runInBackground(
    c,
    shipLog(c.env, "aquilla-identity", "info", "kb-upload-received", {
      "kb.doc_id": id,
      "kb.extension": kbExtension(fileName) ?? "unknown",
      "kb.size_bytes": bytes.byteLength,
      "kb.text_chars": extracted.text.length,
      "kb.scope": "projectId" in scope ? "project" : "org",
    }),
  )

  runIndexing(c, id)

  // Snapshot before the copy. Indexing is already in flight, and awaiting the
  // downstream copy yields long enough for that job to finish — the response
  // would then say "ready" for a document the client was told was still pending.
  const doc = await getDocMeta(c.env.AQUILLA_PG, id)
  if ("projectId" in scope) {
    try {
      // OPS-59: `createdBy` is a USERNAME (it feeds the TEXT
      // knowledge_docs.created_by column); project_settings.updated_by is
      // BIGINT, so the propagation's bookkeeping write must carry the numeric
      // user id or it fails and knowledgeDocCopies is never recorded.
      await propagateKnowledgeDocs(c.env.AQUILLA_PG, scope.projectId, {
        updatedBy: propagationWriterId(c),
        blobs: bucket,
        r2KeyPrefix: c.env.R2_KEY_PREFIX,
      })
    } catch (err) {
      console.error("[inherited-settings] knowledge propagate failed:", err)
    }
  }

  // AQU-2594: say when only the first part of the text was kept, so the
  // uploader is told rather than handed a silently shorter document.
  return c.json(extracted.truncated ? { doc, textTruncated: true } : { doc }, 201)
}

async function handleDelete(
  c: Context<AuthHonoEnv>,
  docId: string,
  scopeCheck: (meta: KnowledgeDocMeta) => { ok: true } | { ok: false; res: Response },
): Promise<Response> {
  const meta = await getDocMeta(c.env.AQUILLA_PG, docId)
  if (!meta) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  const check = scopeCheck(meta)
  if (!check.ok) return check.res

  await deleteDoc(c.env.AQUILLA_PG, docId)
  const bucket = c.env.SNAPSHOTS
  if (bucket) await bucket.delete(meta.r2Key).catch(() => {})
  if (meta.projectId) {
    try {
      // OPS-59: meta.createdBy is a username; this write needs the numeric
      // id, and the actor deleting is the correct attribution regardless.
      await propagateKnowledgeDocs(c.env.AQUILLA_PG, meta.projectId, {
        updatedBy: propagationWriterId(c),
        blobs: bucket ?? null,
        r2KeyPrefix: c.env.R2_KEY_PREFIX,
      })
    } catch (err) {
      console.error("[inherited-settings] knowledge propagate failed:", err)
    }
  }
  return c.json({ ok: true })
}

async function handleOriginal(c: Context<AuthHonoEnv>, meta: KnowledgeDocMeta): Promise<Response> {
  const bucket = c.env.SNAPSHOTS
  if (!bucket) {
    const { body, status } = errorJson(
      "storage_unavailable",
      "artifact storage (SNAPSHOTS) is not configured on this worker",
      503,
    )
    return c.json(body, status)
  }
  const obj = await bucket.get(meta.r2Key)
  if (!obj) {
    const { body, status } = errorJson("not_found", "original file not found in storage", 404)
    return c.json(body, status)
  }
  const bytes = await obj.arrayBuffer()
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": meta.contentType ?? "application/octet-stream",
      // `attachment` + nosniff: the bytes are user-uploaded (a PDF has a
      // scripting model), so they must never render inline on the API origin.
      // The SPA reads this as a blob, so forcing a download costs no UX.
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
      "X-Content-Type-Options": "nosniff",
    },
  })
}

// ──────────────────────────────────────────────────────────────────────────
// Project router
// ──────────────────────────────────────────────────────────────────────────

export const projectKnowledge = new Hono<AuthHonoEnv>()

/** Resolve the caller's live role floor on a project; null/below floor → 403. */
async function requireRole(
  c: Context<AuthHonoEnv>,
  projectId: string,
  floor: number,
): Promise<{ ok: true } | { ok: false; res: Response }> {
  const user = c.get("user")
  const role = await resolveProjectRole(c.env, user, projectId)
  if (!role || role.level < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      "you do not have sufficient access on this project",
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  return { ok: true }
}

// ──────────────────────────────────────────────────────────────────────────
// OPS-58 (2026-11-23). `requireRole` above resolves a role a platform operator
// wins outright: resolveProjectRole contributes { source: "platform", level:
// 700 } for every ADMIN_EMAILS / platform_admins operator, and this router's
// write floor is ROLE.PROJECT_LEAD (500), so the floor was cleared by the
// admin contribution's own value on every project on the platform, with no
// elevation asserted and no genuine grant required.
//
// Why a knowledge doc is not "one more un-gated write":
//
//   * It is RETRIEVED CONTENT, not a setting. The text lands in
//     knowledge_docs.extracted_text and comes back out through searchKnowledge
//     and the section-tree reads, and extractStyleRulesFromDoc
//     (src/lib/rules/style-rule-extractor.ts) feeds those sections to a
//     completion that proposes the project's own style rules.
//   * It REPLICATES ACROSS TENANTS. Both writes call propagateKnowledgeDocs
//     (db/shared/inherited-settings.ts), whose listLiveDownstreams has no org
//     predicate, so the row and its R2 blob are copied into every receiving
//     downstream, transitively to MAX_CHAIN. The artefact outlives the
//     authority that created it — OPS-44/49/51/53/56 a sixth time, and the
//     first where the artefact makes copies of itself.
//   * The DELETE is irreversible: it drops the row and then the R2 original,
//     which is the tenant's only copy.
//
// So: strip platform power unless the session is elevated, then re-apply this
// route's own floor to what genuinely remains (the OPS-53 / OPS-56 shape). An
// operator who genuinely leads the project is unaffected.
//
// The READS deliberately keep using `requireRole`: AQU-2003 priced un-elevated
// platform access as read-only on our own content, not refused, and 11-09 and
// 11-16 left their reads open on the same grounds.
async function requireWriteRole(
  c: Context<AuthHonoEnv>,
  projectId: string,
  floor: number,
  /** Spliced into the 403 as "elevation required to ${action} with …". */
  action: string,
): Promise<{ ok: true } | { ok: false; res: Response }> {
  const user = c.get("user")
  const role = await resolveProjectRole(c.env, user, projectId)
  // The genuine floor is checked first so a contributor's refusal stays
  // byte-identical to the pre-OPS-58 wording.
  if (!role || role.level < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      "you do not have sufficient access on this project",
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  const effective = await roleWithoutUnelevatedAdmin(c, user, projectId, role)
  if (!effective || effective.level < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      `elevation required to ${action} with platform-admin access`,
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  return { ok: true }
}

/** A doc is visible from a project when it belongs to it or to its org. */
async function projectVisibleDoc(
  c: Context<AuthHonoEnv>,
  projectId: string,
  docId: string,
): Promise<KnowledgeDocMeta | null> {
  const meta = await getDocMeta(c.env.AQUILLA_PG, docId)
  if (!meta) return null
  if (meta.projectId === projectId) return meta
  if (meta.orgId != null) {
    const row = await c.env.AQUILLA_PG.prepare("SELECT org_id FROM projects WHERE id = ?")
      .bind(projectId)
      .first<{ org_id: number | null }>()
    if (row?.org_id != null && row.org_id === meta.orgId) return meta
  }
  return null
}

projectKnowledge.get("/:projectId/knowledge", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res
  return c.json({ docs: await listProjectDocs(c.env.AQUILLA_PG, projectId) })
})

// Registered BEFORE /:docId — otherwise "search" is captured as a docId.
projectKnowledge.get("/:projectId/knowledge/search", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res
  const q = c.req.query("q") ?? ""
  // Clamped both ways: a negative `limit` reached Postgres `LIMIT` and 500'd.
  const limit = Math.max(1, Math.min(Number.parseInt(c.req.query("limit") ?? "5", 10) || 5, 20))
  return c.json({ snippets: await searchKnowledge(c.env.AQUILLA_PG, projectId, q, limit) })
})

// The editor's drafts are assembled in the browser, so it asks for the passages
// its prompt should carry (AQU-2022). A POST because source text is too long
// for a query string; it reads only what the search above can read.
projectKnowledge.post("/:projectId/knowledge/drafting-context", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res
  const payload = (await c.req.json().catch(() => null)) as { sourceTexts?: unknown } | null
  const sourceTexts = payload?.sourceTexts
  if (!Array.isArray(sourceTexts) || !sourceTexts.every((text) => typeof text === "string")) {
    const { body, status } = errorJson("validation_failed", "sourceTexts must be an array of strings", 400)
    return c.json(body, status)
  }
  return c.json({ snippets: await retrieveKnowledgeForDrafting(c.env.AQUILLA_PG, projectId, sourceTexts) })
})

projectKnowledge.get("/:projectId/knowledge/:docId", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const docId = c.req.param("docId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res

  const doc = await projectVisibleDoc(c, projectId, docId)
  if (!doc) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  const result = await getDocTree(c.env.AQUILLA_PG, docId)
  return c.json({ doc, tree: result?.tree ?? null })
})

projectKnowledge.get("/:projectId/knowledge/:docId/content", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const docId = c.req.param("docId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res

  const doc = await projectVisibleDoc(c, projectId, docId)
  if (!doc) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  const nodeId = c.req.query("nodeId")
  const result = await getDocText(c.env.AQUILLA_PG, docId, nodeId)
  if (!result) {
    const { body, status } = errorJson("not_found", "node not found", 404)
    return c.json(body, status)
  }
  return c.json({ text: result.text })
})

projectKnowledge.get("/:projectId/knowledge/:docId/original", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const docId = c.req.param("docId") ?? ""
  const gate = await requireRole(c, projectId, ROLE.VIEWER)
  if (!gate.ok) return gate.res

  const doc = await projectVisibleDoc(c, projectId, docId)
  if (!doc) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  return handleOriginal(c, doc)
})

projectKnowledge.post("/:projectId/knowledge", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const gate = await requireWriteRole(
    c,
    projectId,
    ROLE.PROJECT_LEAD,
    "upload a knowledge document to a project",
  )
  if (!gate.ok) return gate.res
  const user = c.get("user")
  return handleUpload(c, { projectId }, user.username ?? String(user.id))
})

projectKnowledge.delete("/:projectId/knowledge/:docId", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const docId = c.req.param("docId") ?? ""
  const gate = await requireWriteRole(
    c,
    projectId,
    ROLE.PROJECT_LEAD,
    "delete a project's knowledge document",
  )
  if (!gate.ok) return gate.res

  return handleDelete(c, docId, (meta) => {
    if (meta.projectId !== projectId) {
      const { body, status } = errorJson(
        "permission_denied",
        "org documents are managed at the org level",
        403,
      )
      return { ok: false, res: c.json(body, status) }
    }
    return { ok: true }
  })
})

projectKnowledge.post("/:projectId/knowledge/:docId/reindex", authMiddleware, async (c) => {
  const projectId = c.req.param("projectId") ?? ""
  const docId = c.req.param("docId") ?? ""
  const gate = await requireWriteRole(
    c,
    projectId,
    ROLE.PROJECT_LEAD,
    "reindex a project's knowledge document",
  )
  if (!gate.ok) return gate.res

  const meta = await getDocMeta(c.env.AQUILLA_PG, docId)
  if (!meta) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  if (meta.projectId !== projectId) {
    const { body, status } = errorJson(
      "permission_denied",
      "org documents are managed at the org level",
      403,
    )
    return c.json(body, status)
  }

  return restartIndexing(c, docId)
})

// ──────────────────────────────────────────────────────────────────────────
// Org router
// ──────────────────────────────────────────────────────────────────────────

export const orgKnowledge = new Hono<AuthHonoEnv>()

function parseOrgId(c: Context<AuthHonoEnv>): number | null {
  const raw = c.req.param("orgId") ?? ""
  const orgId = Number.parseInt(raw, 10)
  return Number.isFinite(orgId) ? orgId : null
}

async function requireOrgRole(
  c: Context<AuthHonoEnv>,
  orgId: number,
  floor: number,
): Promise<{ ok: true; role: number } | { ok: false; res: Response }> {
  const user = c.get("user")
  const role = await getEffectiveOrgRole(c.env, orgId, user)
  if (role == null || role < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      "you do not have sufficient access on this organization",
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  return { ok: true, role }
}

/**
 * OPS-58, org twin of {@link requireWriteRole}. `getEffectiveOrgRole` returns
 * Math.max(membership ?? 0, 700) for a platform operator and this router's
 * write floor is ROLE.MAINTAINER (600), so the floor was cleared by platform
 * power alone on every org on the platform. Strip it unless elevated, then
 * re-apply the floor to the genuine membership row.
 */
async function requireOrgWriteRole(
  c: Context<AuthHonoEnv>,
  orgId: number,
  floor: number,
  /** Spliced into the 403 as "elevation required to ${action} with …". */
  action: string,
): Promise<{ ok: true; role: number } | { ok: false; res: Response }> {
  const gate = await requireOrgRole(c, orgId, floor)
  if (!gate.ok) return gate
  const user = c.get("user")
  const effective = await orgLevelWithoutUnelevatedAdmin(c, orgId, user, gate.role)
  if (effective == null || effective < floor) {
    const { body, status } = errorJson(
      "permission_denied",
      `elevation required to ${action} with platform-admin access`,
      403,
    )
    return { ok: false, res: c.json(body, status) }
  }
  return { ok: true, role: effective }
}

orgKnowledge.get("/:orgId/knowledge", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) {
    const { body, status } = errorJson("validation_failed", "invalid org id", 400)
    return c.json(body, status)
  }
  const gate = await requireOrgRole(c, orgId, 0)
  if (!gate.ok) return gate.res
  return c.json({ docs: await listOrgDocs(c.env.AQUILLA_PG, orgId) })
})

orgKnowledge.get("/:orgId/knowledge/:docId", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) {
    const { body, status } = errorJson("validation_failed", "invalid org id", 400)
    return c.json(body, status)
  }
  const gate = await requireOrgRole(c, orgId, 0)
  if (!gate.ok) return gate.res
  const docId = c.req.param("docId") ?? ""
  const meta = await getDocMeta(c.env.AQUILLA_PG, docId)
  if (!meta || meta.orgId !== orgId) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  const result = await getDocTree(c.env.AQUILLA_PG, docId)
  return c.json({ doc: meta, tree: result?.tree ?? null })
})

orgKnowledge.get("/:orgId/knowledge/:docId/content", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) {
    const { body, status } = errorJson("validation_failed", "invalid org id", 400)
    return c.json(body, status)
  }
  const gate = await requireOrgRole(c, orgId, 0)
  if (!gate.ok) return gate.res
  const docId = c.req.param("docId") ?? ""
  const meta = await getDocMeta(c.env.AQUILLA_PG, docId)
  if (!meta || meta.orgId !== orgId) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  const nodeId = c.req.query("nodeId")
  const result = await getDocText(c.env.AQUILLA_PG, docId, nodeId)
  if (!result) {
    const { body, status } = errorJson("not_found", "node not found", 404)
    return c.json(body, status)
  }
  return c.json({ text: result.text })
})

orgKnowledge.get("/:orgId/knowledge/:docId/original", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) {
    const { body, status } = errorJson("validation_failed", "invalid org id", 400)
    return c.json(body, status)
  }
  const gate = await requireOrgRole(c, orgId, 0)
  if (!gate.ok) return gate.res
  const docId = c.req.param("docId") ?? ""
  const meta = await getDocMeta(c.env.AQUILLA_PG, docId)
  if (!meta || meta.orgId !== orgId) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }
  return handleOriginal(c, meta)
})

orgKnowledge.post("/:orgId/knowledge", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) {
    const { body, status } = errorJson("validation_failed", "invalid org id", 400)
    return c.json(body, status)
  }
  const gate = await requireOrgWriteRole(
    c,
    orgId,
    ROLE.MAINTAINER,
    "upload a knowledge document to an organization",
  )
  if (!gate.ok) return gate.res
  const user = c.get("user")
  return handleUpload(c, { orgId }, user.username ?? String(user.id))
})

orgKnowledge.delete("/:orgId/knowledge/:docId", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) {
    const { body, status } = errorJson("validation_failed", "invalid org id", 400)
    return c.json(body, status)
  }
  const gate = await requireOrgWriteRole(
    c,
    orgId,
    ROLE.MAINTAINER,
    "delete an organization's knowledge document",
  )
  if (!gate.ok) return gate.res
  const docId = c.req.param("docId") ?? ""

  return handleDelete(c, docId, (meta) => {
    if (meta.orgId !== orgId) {
      const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
      return { ok: false, res: c.json(body, status) }
    }
    return { ok: true }
  })
})

orgKnowledge.post("/:orgId/knowledge/:docId/reindex", authMiddleware, async (c) => {
  const orgId = parseOrgId(c)
  if (orgId == null) {
    const { body, status } = errorJson("validation_failed", "invalid org id", 400)
    return c.json(body, status)
  }
  const gate = await requireOrgWriteRole(
    c,
    orgId,
    ROLE.MAINTAINER,
    "reindex an organization's knowledge document",
  )
  if (!gate.ok) return gate.res
  const docId = c.req.param("docId") ?? ""
  const meta = await getDocMeta(c.env.AQUILLA_PG, docId)
  if (!meta || meta.orgId !== orgId) {
    const { body, status } = errorJson("not_found", `knowledge doc ${docId} not found`, 404)
    return c.json(body, status)
  }

  return restartIndexing(c, docId)
})
