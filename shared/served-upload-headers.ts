/**
 * Response headers for handing bytes a *user uploaded* back to a browser.
 *
 * WHY THIS EXISTS. Four routes across the two workers already serve stored
 * upload bytes, and each of them independently reached the same two rules,
 * writing the reasoning out longhand:
 *
 *   - `auth-worker/src/routes/knowledge.ts` (`handleOriginal`): "`attachment` +
 *     nosniff: the bytes are user-uploaded (a PDF has a scripting model), so
 *     they must never render inline on the API origin. The SPA reads this as a
 *     blob, so forcing a download costs no UX."
 *   - the same file's `KB_CONTENT_TYPE_BY_EXTENSION`: "The client-sent
 *     Content-Type header is never trusted here … a caller could otherwise
 *     upload a .md/.txt file with Content-Type: text/html and get stored XSS
 *     served from the worker origin."
 *   - `sync-worker/src/cell-attachments.ts`: an allow-list re-checked **on
 *     read**, "so an object stored before this route existed (or written by
 *     another path into the same prefix) can never be served as active
 *     content".
 *   - `auth-worker/src/routes/org-image.ts`: the type comes from the file's
 *     first bytes, "never the declared type, so no SVG or HTML ever gets
 *     served from here".
 *
 * `org-files.ts` was the one route that followed none of them (OPSEC review
 * 2026-12-28, OPS-68): it stored `File.type` verbatim and served it back with
 * `Content-Disposition: inline`. Rather than a fifth longhand copy, the rule
 * lives here, and `scripts/upload-disposition-coverage.test.ts` is the drift
 * guard that stops a sixth route from quietly serving uploads inline.
 *
 * `X-Content-Type-Options: nosniff` is already set on every auth-worker
 * response by the baseline middleware in `auth-worker/src/index.ts`, and these
 * headers restate it so a route that moves worker keeps it.
 */

/**
 * Stored content types that may be served back as declared. Everything else
 * becomes `application/octet-stream`.
 *
 * An allow-list, not a deny-list of `text/html`-and-friends: a browser renders
 * more markup types than anyone remembers (`image/svg+xml`, `application/xhtml+xml`,
 * `text/xml`, …), so the unknown case has to be the safe one. The entries are the
 * types a browser actually puts on a `File` for the documents these libraries
 * hold; a format a browser does not recognise arrives with an empty type and
 * already lands on octet-stream.
 *
 * `application/pdf` is here because attaching a PDF is a reasonable thing to do
 * and the viewer never gets it inline — `servedUploadHeaders` forces
 * `attachment`, which is what keeps a format with a scripting model harmless.
 */
export const SERVABLE_UPLOAD_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "application/pdf",
  "application/rtf",
  "application/zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/csv",
  "text/markdown",
  "text/plain",
  "text/tab-separated-values",
])

/**
 * The content type to put on the wire for a stored upload: the stored value
 * when it is one this codebase is willing to name, `application/octet-stream`
 * otherwise.
 *
 * Parameters (`; charset=utf-8`) and case are normalised away before the
 * comparison, and dropped from the answer — a charset on bytes nobody renders
 * says nothing, and keeping it would be one more thing to match.
 */
export function servedUploadContentType(stored: string | null | undefined): string {
  const essence = (stored ?? "").split(";")[0]!.trim().toLowerCase()
  return SERVABLE_UPLOAD_CONTENT_TYPES.has(essence) ? essence : "application/octet-stream"
}

/**
 * `Content-Disposition: attachment` naming the file, RFC 5987-encoded so a name
 * that is not ASCII survives (knowledge.ts's form). `encodeURIComponent` leaves
 * no quote, backslash, newline or non-ASCII byte in the header value, so the
 * name needs no separate scrub.
 */
export function uploadAttachmentDisposition(fileName: string | null | undefined): string {
  const name = (fileName ?? "").trim()
  return `attachment; filename*=UTF-8''${encodeURIComponent(name || "file")}`
}

/**
 * Every header a route needs to hand stored upload bytes to a browser safely.
 * Spread it into the response's headers and add the route's own
 * (`Cache-Control`, a version stamp, …) beside it.
 */
export function servedUploadHeaders(args: {
  contentType: string | null | undefined
  fileName: string | null | undefined
}): Record<string, string> {
  return {
    "Content-Type": servedUploadContentType(args.contentType),
    "Content-Disposition": uploadAttachmentDisposition(args.fileName),
    "X-Content-Type-Options": "nosniff",
  }
}
