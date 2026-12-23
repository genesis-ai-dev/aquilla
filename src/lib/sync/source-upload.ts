import { syncWorkerHttpOrigin } from "./sync-worker-url"
import {
  MAX_SOURCE_ARTIFACT_BYTES,
  type SourceArtifactFormat,
} from "../../../shared/import-contract"
// This module runs outside React (plain fetch-helper code, no hooks), so it
// uses the standalone t() rather than useT() — see src/lib/i18n/standalone.ts.
import { activeLocale, t } from "../i18n/standalone"
import { formatMB } from "../i18n/format"
import { messageForStatus } from "../errors/user-error"
import { LocalizedError } from "../errors/localized-error"

export interface UploadSourceArgs {
  projectId: string
  fileId: string
  /** Client-minted id makes retries converge on one immutable artifact row. */
  artifactId: string
  bytes: ArrayBuffer
  /** Stable import format label persisted beside the immutable original. */
  format: SourceArtifactFormat
  artifactName?: string
  bindingRole?: "source" | "target" | "support"
  targetLang?: string
  memberPath?: string
  profileId?: string
  profileVersion?: string
  fidelity?: "native" | "verified-recipe" | "content-only" | "preserved-only"
  /** Support/package artifacts must not replace the file's native export sidecar. */
  updateSourceSidecar?: boolean
  getToken: (fileId: string) => Promise<string | null>
  fetchFn?: typeof fetch
  /** Cancels both the active PUT and any pending retry backoff. */
  signal?: AbortSignal
  /** Override the base URL (for tests). Defaults to syncWorkerHttpOrigin(). */
  baseUrl?: string
  /** Retry backoff between attempts, in ms (test override). Defaults to the
   *  same schedule bulk-import uses for chunk uploads. */
  retryDelaysMs?: readonly number[]
}

export interface UploadSourceResult {
  artifactId: string
  key: string
  sha256: string
}

/** An HTTP refusal from the source-artifact routes, with its status, so a
 *  caller can tell "your role can't do this" (403) from a failure. */
export class SourceUploadHttpError extends LocalizedError {
  readonly status: number
  constructor(message: string, status: number, options?: ErrorOptions) {
    super(message, options)
    this.name = "SourceUploadHttpError"
    this.status = status
  }
}

/** True when the server refused a source-artifact write for the caller's role. */
export function isSourceUploadRoleRefusal(error: unknown): boolean {
  return error instanceof SourceUploadHttpError && error.status === 403
}

// Same attempts/backoff as the bulk-import chunk uploads: a transient network
// blip or 5xx on the R2 PUT shouldn't abort a whole import mid-way.
const IMPORT_ATTEMPTS = 3
const IMPORT_RETRY_DELAYS_MS = [200, 800] as const

function sourceUploadTooLargeMessage(): string {
  const locale = activeLocale()
  return t("importExport.errors.sourceUploadTooLarge", { maxSize: formatMB(MAX_SOURCE_ARTIFACT_BYTES, locale) })
}

export function assertSourceUploadByteLength(byteLength: number): void {
  if (byteLength === 0) throw new LocalizedError(t("importExport.errors.sourceUploadEmpty"))
  if (byteLength > MAX_SOURCE_ARTIFACT_BYTES) throw new LocalizedError(sourceUploadTooLargeMessage())
}

/**
 * The sentence a source-artifact route's error status becomes in the dialog.
 *
 * "Source upload failed" on its own sent a project member hunting for a cause
 * that was only ever on `.cause` in DevTools. The network layer's mapper
 * (AQU-281, src/lib/errors/user-error.ts) already turns every status into a
 * localized, actionable sentence — a 401 says to sign in again, a 5xx says to
 * retry — and reads the AQU-1352 `role_required` body the worker now sends on
 * a role refusal, so a 403 names the caller's role and the one required
 * ("You are Contributor here. Project Lead is required."). Two statuses are
 * told apart from those generic frames: a 413 reuses the size-limit sentence,
 * and a 400 carries the worker's own validation reason as data, because
 * "check your input" would point at the wrong thing.
 */
export function sourceUploadRefusalMessage(
  kind: "upload" | "binding",
  status: number,
  body: string,
): string {
  const detail = body.trim()
  if (kind === "upload" && status === 413) return sourceUploadTooLargeMessage()
  const reason = status === 400 && detail ? detail : messageForStatus(status, detail, "project").message
  return kind === "upload"
    ? t("importExport.errors.sourceUploadRefused", { reason })
    : t("importExport.errors.artifactBindingRefused", { reason })
}

export function assertSourceUploadSize(bytes: ArrayBuffer): void {
  assertSourceUploadByteLength(bytes.byteLength)
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join("")
}

function isRetryableImportStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500
}

function throwIfSourceUploadAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new LocalizedError(t("importExport.errors.importCancelled"))
}

async function waitForSourceRetry(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfSourceUploadAborted(signal)
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timeout)
      reject(new LocalizedError(t("importExport.errors.importCancelled")))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export async function uploadSourceOriginal(args: UploadSourceArgs): Promise<UploadSourceResult> {
  throwIfSourceUploadAborted(args.signal)
  assertSourceUploadSize(args.bytes)
  // Supplying the checksum lets the worker stream the request directly into
  // R2 while R2 verifies integrity. It also avoids hashing/buffering a 95 MB
  // Paratext package inside the worker isolate.
  const sha256 = await sha256Hex(args.bytes)
  let token = await args.getToken(args.fileId)
  if (!token) throw new LocalizedError(t("importExport.errors.couldNotGetUploadToken"))
  const origin = args.baseUrl ?? syncWorkerHttpOrigin()
  const url = `${origin}/api/v1/projects/${encodeURIComponent(args.projectId)}/files/${encodeURIComponent(args.fileId)}/source`
  const fetchFn = args.fetchFn ?? fetch
  const delays = args.retryDelaysMs ?? IMPORT_RETRY_DELAYS_MS

  let lastError: Error | null = null
  for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
    throwIfSourceUploadAborted(args.signal)
    let res: Response | null = null
    try {
      res = await fetchFn(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Source-Format": args.format,
          "X-Source-Size": String(args.bytes.byteLength),
          "X-Source-Sha256": sha256,
          "X-Artifact-Id": args.artifactId,
          ...(args.artifactName ? { "X-Artifact-Name": encodeURIComponent(args.artifactName) } : {}),
          ...(args.bindingRole ? { "X-Artifact-Binding-Role": args.bindingRole } : {}),
          ...(args.targetLang ? { "X-Artifact-Target-Lang": encodeURIComponent(args.targetLang) } : {}),
          ...(args.memberPath ? { "X-Artifact-Member-Path": encodeURIComponent(args.memberPath) } : {}),
          ...(args.profileId ? { "X-Artifact-Profile-Id": args.profileId } : {}),
          ...(args.profileVersion ? { "X-Artifact-Profile-Version": args.profileVersion } : {}),
          ...(args.fidelity ? { "X-Artifact-Fidelity": args.fidelity } : {}),
          ...(args.updateSourceSidecar !== undefined
            ? { "X-Update-Source-Sidecar": String(args.updateSourceSidecar) }
            : {}),
        },
        body: args.bytes,
        signal: args.signal,
      })
    } catch (err) {
      throwIfSourceUploadAborted(args.signal)
      // Network-level failure (offline, DNS, etc.) — the raw message is
      // interpolated as data inside the translated frame, not itself translated.
      lastError = new LocalizedError(
        t("importExport.errors.sourceUploadNetworkFailed", { detail: err instanceof Error ? err.message : String(err) }),
      )
    }

    if (res) {
      if (res.ok) return await res.json() as UploadSourceResult
      // HTTP diagnostic — keyed frame carrying the status's own sentence; the
      // raw status/body is kept on `.cause` for DevTools.
      const detail = await res.text().catch(() => "")
      lastError = new SourceUploadHttpError(sourceUploadRefusalMessage("upload", res.status, detail), res.status, {
        cause: `HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
      })

      // A long import can outlive its original file token — refresh once and
      // retry the same idempotent PUT before treating 401 as fatal.
      if (res.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
        const refreshed = await args.getToken(args.fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableImportStatus(res.status)) throw lastError
    }

    if (attempt < IMPORT_ATTEMPTS - 1) {
      await waitForSourceRetry(delays[attempt], args.signal)
    }
  }

  throw lastError ?? new LocalizedError(t("importExport.errors.sourceUploadFailed"))
}

export interface BindSourceArtifactArgs {
  projectId: string
  fileId: string
  artifactId: string
  memberPath?: string
  profileId: string
  profileVersion: string
  fidelity: "native" | "verified-recipe" | "content-only" | "preserved-only"
  bindingRole?: "support" | "target"
  targetLang?: string
  getToken: (fileId: string) => Promise<string | null>
  fetchFn?: typeof fetch
  baseUrl?: string
  /** Cancels both the active binding request and any pending retry backoff. */
  signal?: AbortSignal
  /** Test override; production uses the standard import retry schedule. */
  retryDelaysMs?: readonly number[]
}

/** Bind an already-uploaded package artifact to another file without
 * re-uploading its bytes. Used by Paratext, where one ZIP owns many books. */
export async function bindSourceArtifact(args: BindSourceArtifactArgs): Promise<void> {
  throwIfSourceUploadAborted(args.signal)
  let token = await args.getToken(args.fileId)
  if (!token) throw new LocalizedError(t("importExport.errors.couldNotGetUploadToken"))
  const origin = args.baseUrl ?? syncWorkerHttpOrigin()
  const url = `${origin}/api/v1/projects/${encodeURIComponent(args.projectId)}/files/${encodeURIComponent(args.fileId)}/source-bindings`
  const fetchFn = args.fetchFn ?? fetch
  const delays = args.retryDelaysMs ?? IMPORT_RETRY_DELAYS_MS
  const body = JSON.stringify({
    artifactId: args.artifactId,
    bindingRole: args.bindingRole ?? "support",
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
    memberPath: args.memberPath ?? "",
    profileId: args.profileId,
    profileVersion: args.profileVersion,
    fidelity: args.fidelity,
  })

  let lastError: Error | null = null
  for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
    throwIfSourceUploadAborted(args.signal)
    let response: Response | null = null
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body,
        signal: args.signal,
      })
    } catch (error) {
      throwIfSourceUploadAborted(args.signal)
      // Network-level failure — raw message interpolated as data, not translated.
      lastError = new LocalizedError(
        t("importExport.errors.artifactBindingNetworkFailed", { detail: error instanceof Error ? error.message : String(error) }),
      )
    }

    if (response) {
      if (response.ok) return
      // HTTP diagnostic — keyed frame carrying the status's own sentence; the
      // raw status/body is kept on `.cause` for DevTools.
      const detail = await response.text().catch(() => "")
      lastError = new SourceUploadHttpError(sourceUploadRefusalMessage("binding", response.status, detail), response.status, {
        cause: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      })
      if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
        const refreshed = await args.getToken(args.fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableImportStatus(response.status)) throw lastError
    }

    if (attempt < IMPORT_ATTEMPTS - 1) {
      await waitForSourceRetry(delays[attempt], args.signal)
    }
  }
  throw lastError ?? new LocalizedError(t("importExport.errors.artifactBindingFailed"))
}

export interface BindSourceArtifactBatchArgs {
  projectId: string
  artifactId: string
  bindings: Array<{ fileId: string; memberPath?: string }>
  profileId: string
  profileVersion: string
  fidelity: "native" | "verified-recipe" | "content-only" | "preserved-only"
  bindingRole?: "support" | "target"
  targetLang?: string
  getToken: (fileId: string) => Promise<string | null>
  fetchFn?: typeof fetch
  baseUrl?: string
  signal?: AbortSignal
  retryDelaysMs?: readonly number[]
}

/**
 * AQU-2459 Phase B: bind one shared package artifact to many files in a single
 * HTTP request (`POST /api/v1/projects/:projectId/source-bindings/batch`),
 * replacing 65 serial requests on a whole-Bible Paratext import.
 */
export async function bindSourceArtifactBatch(args: BindSourceArtifactBatchArgs): Promise<void> {
  if (args.bindings.length === 0) return
  if (args.bindings.length === 1) {
    return bindSourceArtifact({
      projectId: args.projectId,
      fileId: args.bindings[0].fileId,
      artifactId: args.artifactId,
      memberPath: args.bindings[0].memberPath,
      profileId: args.profileId,
      profileVersion: args.profileVersion,
      fidelity: args.fidelity,
      bindingRole: args.bindingRole,
      targetLang: args.targetLang,
      getToken: args.getToken,
      fetchFn: args.fetchFn,
      baseUrl: args.baseUrl,
      signal: args.signal,
      retryDelaysMs: args.retryDelaysMs,
    })
  }
  throwIfSourceUploadAborted(args.signal)
  let token = await args.getToken(args.bindings[0].fileId)
  if (!token) throw new LocalizedError(t("importExport.errors.couldNotGetUploadToken"))
  const origin = args.baseUrl ?? syncWorkerHttpOrigin()
  const url = `${origin}/api/v1/projects/${encodeURIComponent(args.projectId)}/source-bindings/batch`
  const fetchFn = args.fetchFn ?? fetch
  const delays = args.retryDelaysMs ?? IMPORT_RETRY_DELAYS_MS
  const body = JSON.stringify({
    artifactId: args.artifactId,
    bindingRole: args.bindingRole ?? "support",
    ...(args.targetLang ? { targetLang: args.targetLang } : {}),
    profileId: args.profileId,
    profileVersion: args.profileVersion,
    fidelity: args.fidelity,
    bindings: args.bindings.map((b) => ({ fileId: b.fileId, memberPath: b.memberPath ?? "" })),
  })

  let lastError: Error | null = null
  for (let attempt = 0; attempt < IMPORT_ATTEMPTS; attempt++) {
    throwIfSourceUploadAborted(args.signal)
    let response: Response | null = null
    try {
      response = await fetchFn(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body,
        signal: args.signal,
      })
    } catch (error) {
      throwIfSourceUploadAborted(args.signal)
      lastError = new LocalizedError(
        t("importExport.errors.artifactBindingNetworkFailed", { detail: error instanceof Error ? error.message : String(error) }),
      )
    }

    if (response) {
      if (response.ok) return
      const detail = await response.text().catch(() => "")
      lastError = new SourceUploadHttpError(sourceUploadRefusalMessage("binding", response.status, detail), response.status, {
        cause: `HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
      })
      if (response.status === 401 && attempt < IMPORT_ATTEMPTS - 1) {
        const refreshed = await args.getToken(args.bindings[0].fileId)
        if (refreshed) {
          token = refreshed
          continue
        }
      }
      if (!isRetryableImportStatus(response.status)) throw lastError
    }

    if (attempt < IMPORT_ATTEMPTS - 1) {
      await waitForSourceRetry(delays[attempt], args.signal)
    }
  }
  throw lastError ?? new LocalizedError(t("importExport.errors.artifactBindingFailed"))
}
