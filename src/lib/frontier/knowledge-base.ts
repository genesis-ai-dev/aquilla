import { AUTH_BASE } from "@/lib/frontier/auth"
import { activeLocale, t } from "@/lib/i18n/standalone"
import { formatFileSize } from "@/lib/i18n/format"
import { fetchWithTimeout, RequestTimeoutError, type FetchTimeoutOptions } from "@/lib/sync/fetch-timeout"
import { MAX_KB_TEXT_CHARS, type KnowledgeSnippet } from "../../../db/shared/knowledge"
import { MAX_DOCX_BYTES } from "../../../shared/docx-limit"
import { LocalizedError } from "@/lib/errors/localized-error"
import { errorText } from "@/lib/errors/user-error"

export type KnowledgeIndexStatus = "pending" | "ready" | "failed"

export interface KnowledgeDocument {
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
  /**
   * AQU-2002: why the last indexing run ended where it did, or null when it
   * had nothing to report.
   *
   * Server-authored and shown verbatim (auth-worker's `describeIndexFailure`),
   * for the same reason `KnowledgeBaseApiError.serverMessage` is: the reason
   * names the fix, and a status badge on its own does not. A `ready` doc can
   * carry one too — structure indexed, summaries missing — so this is not
   * "the error" but "what this run has to say".
   */
  indexError: string | null
  /**
   * AQU-1766: how many sections the last indexing run left in the document's
   * index — the card's "how much was indexed", so a real index is tellable
   * from an empty one. Always a number; 0 means nothing was indexed.
   */
  nodeCount: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface KnowledgeNode {
  id: string
  title: string
  summary?: string
  charStart: number
  charEnd: number
  children?: KnowledgeNode[]
}

export type KnowledgeScope =
  | { kind: "project"; id: string }
  | { kind: "org"; id: number }

/**
 * AQU-1376: how long a doc may sit at `pending` before we call it stalled.
 *
 * Indexing is a fire-and-forget `waitUntil` job in auth-worker; nothing revisits
 * the row afterwards. If the worker is evicted mid-job — or the compensating
 * `index_status = 'failed'` write is itself what failed — the row stays
 * `pending` forever, and "Indexing…" becomes a lie no reload will correct. Past
 * this window the job cannot still be running, so the read side says so and
 * offers a retry instead.
 *
 * Deliberately well above the worker's own job budget (`KB_INDEX_BUDGET_MS` in
 * auth-worker/src/lib/knowledge/index-doc.ts, itself derived from the 30s the
 * platform grants a waitUntil task) so a job still inside its budget is never
 * flagged: a real run either finishes or self-aborts long before this. Keep the
 * two in step if either moves.
 */
export const KB_INDEX_STALE_MS = 5 * 60_000

/**
 * True when `doc` is pending but too old for its job to still be alive. Only
 * `pending` can stall — `ready` and `failed` are terminal, and `failed` already
 * has its own badge and retry.
 */
export function isKnowledgeIndexStalled(
  doc: Pick<KnowledgeDocument, "indexStatus" | "updatedAt">,
  now: number = Date.now(),
): boolean {
  if (doc.indexStatus !== "pending") return false
  const updatedAt = Date.parse(doc.updatedAt)
  // An unparseable timestamp is a server contract break, not evidence of a
  // stall — don't offer a retry on a guess.
  if (Number.isNaN(updatedAt)) return false
  return now - updatedAt > KB_INDEX_STALE_MS
}

export class KnowledgeBaseApiError extends Error {
  readonly status: number
  /**
   * The server's own explanation, when it sent one (AQU-1499).
   *
   * This class used to carry nothing but the status, so a knowledge-base
   * upload rejected for a knowable, fixable reason — a .docx whose
   * `word/document.xml` is too bloated to read — surfaced as a bare "Could not
   * upload X. Try again." The retry cannot succeed, and the uploader has no
   * way to learn that re-saving the file fixes it. Server messages for these
   * 4xx codes are authored to be shown (auth-worker/src/routes/knowledge.ts),
   * so keep them instead of discarding them at the boundary.
   */
  readonly serverMessage: string | undefined

  constructor(status: number, serverMessage?: string) {
    super(serverMessage ?? `Knowledge Base request failed (${status})`)
    this.status = status
    this.serverMessage = serverMessage
  }
}

/** A file the app could not read before uploading it (AQU-2551: a PDF is read
 *  here, not on the server). Its message is the import's own, meant to be shown. */
export class KnowledgeBaseReadError extends LocalizedError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = "KnowledgeBaseReadError"
  }
}

/** A Word file over the DOCX limit, the same sentence whether this client
 *  caught it or the server did. */
function docxTooLargeMessage(): string {
  return t("knowledgeBase.docxTooLarge", { limit: formatFileSize(MAX_DOCX_BYTES, activeLocale()) })
}

/** Server error codes this client words itself, in place of the server's text. */
const SERVER_CODE_MESSAGES: Readonly<Record<string, () => string>> = {
  // AQU-2551: a PDF reached the server without its text (a page from before
  // PDFs were read in the browser).
  pdf_text_required: () => t("importExport.errors.pdfServerRefused"),
  // Checked here before uploading; the server's check is the backstop.
  docx_too_large: docxTooLargeMessage,
}

/** Pull `{ error: { message } }` off a non-OK response, if it has one. The body
 *  may be empty or not JSON at all (a gateway error page), which is not itself
 *  worth failing on — the status alone still produces a usable error. */
async function readServerMessage(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.clone().json()) as { error?: { code?: unknown; message?: unknown } }
    const code = body.error?.code
    if (typeof code === "string" && Object.prototype.hasOwnProperty.call(SERVER_CODE_MESSAGES, code)) {
      return SERVER_CODE_MESSAGES[code]()
    }
    const message = body.error?.message
    return typeof message === "string" && message.trim() ? message : undefined
  } catch {
    return undefined
  }
}

function scopePath(scope: KnowledgeScope): string {
  return scope.kind === "project"
    ? `/api/v2/projects/${encodeURIComponent(scope.id)}/knowledge`
    : `/api/v2/orgs/${encodeURIComponent(String(scope.id))}/knowledge`
}

/**
 * AQU-2836: reads and small writes keep the 15 s limit; a read is retried after
 * 1 and 3 s on a dropped connection or a busy server.
 */
const READ_LIMITS: FetchTimeoutOptions = { totalMs: 15_000, retryDelaysMs: [1_000, 3_000] }

/**
 * AQU-2836 (review top 10 #6): an upload is timed on its progress, never by a
 * fixed 15 s, which carried only about 2 MB on a 1 Mbit/s hotspot. It fails
 * only when nothing moves for 30 s, or after 10 minutes in all; once the file
 * has gone, the server's reading of it has until that 10-minute limit. It is not
 * retried: the server makes a new document per request, so a retry after a
 * reply lost on the way back would add a second copy (see the server note on
 * idempotency in AQU-2836).
 */
const UPLOAD_LIMITS: FetchTimeoutOptions = { stallMs: 30_000, totalMs: 10 * 60_000, answerMs: 10 * 60_000 }

async function request(scope: KnowledgeScope, jwt: string, suffix = "", init: RequestInit = {}, limits?: FetchTimeoutOptions) {
  const method = (init.method ?? "GET").toUpperCase()
  const response = await fetchWithTimeout(`${AUTH_BASE}${scopePath(scope)}${suffix}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${jwt}`,
      ...init.headers,
    },
  }, limits ?? (method === "GET" ? READ_LIMITS : 15_000))
  if (!response.ok) throw new KnowledgeBaseApiError(response.status, await readServerMessage(response))
  return response
}

export async function listKnowledgeDocuments(
  scope: KnowledgeScope,
  jwt: string,
): Promise<KnowledgeDocument[]> {
  const response = await request(scope, jwt)
  const body = (await response.json()) as { docs: KnowledgeDocument[] }
  return body.docs
}

export async function getKnowledgeDocument(
  scope: KnowledgeScope,
  jwt: string,
  docId: string,
): Promise<{ doc: KnowledgeDocument; tree: KnowledgeNode[] | null }> {
  const response = await request(scope, jwt, `/${encodeURIComponent(docId)}`)
  return response.json() as Promise<{ doc: KnowledgeDocument; tree: KnowledgeNode[] | null }>
}

export async function getKnowledgeDocumentContent(
  scope: KnowledgeScope,
  jwt: string,
  docId: string,
  nodeId?: string,
): Promise<string> {
  const query = nodeId ? `?nodeId=${encodeURIComponent(nodeId)}` : ""
  const response = await request(
    scope,
    jwt,
    `/${encodeURIComponent(docId)}/content${query}`,
  )
  const body = (await response.json()) as { text: string }
  return body.text
}

/** How long an editor draft waits for matching document passages (AQU-2022).
 *  Leaves headroom above the server's KNOWLEDGE_STATEMENT_TIMEOUT_MS for CORS
 *  preflight, auth/role resolution, cold Workers and high-latency links, with
 *  no retry so an unreachable endpoint still falls back to drafting without
 *  passages. */
export const DRAFTING_KNOWLEDGE_TIMEOUT_MS = 8_000

/** The passages an editor draft of `sourceTexts` should quote (AQU-2022). The
 *  server checks the project's setting. A draft waits on this, so the limit is
 *  bounded and there is no retry. */
export async function fetchDraftingKnowledge(
  projectId: string,
  jwt: string,
  sourceTexts: string[],
): Promise<KnowledgeSnippet[]> {
  const response = await request(
    { kind: "project", id: projectId },
    jwt,
    "/drafting-context",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sourceTexts }) },
    { totalMs: DRAFTING_KNOWLEDGE_TIMEOUT_MS },
  )
  const body = (await response.json()) as { snippets: KnowledgeSnippet[] }
  return body.snippets
}

/** An uploaded document, and whether only the first part of its text was
 *  kept (the server keeps at most 2 M characters; AQU-2594). */
export interface KnowledgeUpload {
  doc: KnowledgeDocument
  textTruncated: boolean
}

export async function uploadKnowledgeDocument(
  scope: KnowledgeScope,
  jwt: string,
  file: File,
  options?: { onPdfProgress?: (page: number, pages: number) => void },
): Promise<KnowledgeUpload> {
  if (file.name.toLowerCase().endsWith(".docx") && file.size > MAX_DOCX_BYTES) {
    throw new KnowledgeBaseReadError(docxTooLargeMessage())
  }
  const post = (body: BodyInit) =>
    request(scope, jwt, "", { method: "POST", headers: { "x-doc-name": encodeURIComponent(file.name) }, body }, UPLOAD_LIMITS)
  let response: Response
  try {
    if (file.name.toLowerCase().endsWith(".pdf")) {
      const text = await readPdfUploadText(file, options?.onPdfProgress)
      const zipped = await pdfUploadForm(file, text, true)
      try {
        response = await post(zipped.form)
      } catch (err) {
        // AQU-2838: a server from before the gzipped text part refuses it as
        // "no text" (415); send the plain text once instead.
        if (!(zipped.gzipped && err instanceof KnowledgeBaseApiError && err.status === 415)) throw err
        response = await post((await pdfUploadForm(file, text, false)).form)
      }
    } else response = await post(file)
  } catch (err) {
    // The fallback: the upload stalled or ran out of time. Say so plainly.
    if (err instanceof RequestTimeoutError) throw new KnowledgeBaseReadError(t("importExport.errors.uploadTooSlow"), { cause: err })
    throw err
  }
  const body = (await response.json()) as { doc: KnowledgeDocument; textTruncated?: boolean }
  return { doc: body.doc, textTruncated: body.textTruncated === true }
}

/** AQU-2551 (review findings 1–3): the server no longer parses PDFs. A PDF is
 *  read here with the import's reader, and the upload carries the original,
 *  untouched, beside its text. */
async function readPdfUploadText(file: File, onProgress?: (page: number, pages: number) => void): Promise<string> {
  const { readPdfText } = await import("@/lib/import/pdf-import")
  let text: string
  try {
    text = await readPdfText(await file.arrayBuffer(), { onProgress })
  } catch (err) {
    throw new KnowledgeBaseReadError(errorText(err), { cause: err })
  }
  // Only the first MAX_KB_TEXT_CHARS are kept. The one character past the cap
  // lets the server see the text was longer and mark it truncated; without
  // the cut, a huge PDF's text would push the form past its byte limit.
  return text.slice(0, MAX_KB_TEXT_CHARS + 1)
}

/** AQU-2838 (slow networks): the text is gzipped where the browser can
 *  (CompressionStream: Safari 16.4+, Chrome 80+, Firefox 113+), as a
 *  `textGz` part; 2 M characters of non-Latin text is several MB, which
 *  gzip cuts to a fraction on a metered hotspot. Elsewhere, plain text. */
export async function pdfUploadForm(file: File, text: string, gzip: boolean): Promise<{ form: FormData; gzipped: boolean }> {
  const form = new FormData()
  form.append("file", file, file.name)
  if (gzip && typeof CompressionStream !== "undefined") {
    try {
      const gz = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob()
      form.append("textGz", new Blob([gz], { type: "application/gzip" }), "text.gz")
      return { form, gzipped: true }
    } catch {
      // fall through to plain text
    }
  }
  form.append("text", text)
  return { form, gzipped: false }
}

export async function deleteKnowledgeDocument(
  scope: KnowledgeScope,
  jwt: string,
  docId: string,
): Promise<void> {
  await request(scope, jwt, `/${encodeURIComponent(docId)}`, { method: "DELETE" })
}

export async function reindexKnowledgeDocument(
  scope: KnowledgeScope,
  jwt: string,
  docId: string,
): Promise<void> {
  await request(scope, jwt, `/${encodeURIComponent(docId)}/reindex`, { method: "POST" })
}

export async function getKnowledgeDocumentOriginal(
  scope: KnowledgeScope,
  jwt: string,
  docId: string,
): Promise<Blob> {
  const response = await request(scope, jwt, `/${encodeURIComponent(docId)}/original`)
  return response.blob()
}
