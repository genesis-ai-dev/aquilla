// Map network-layer errors (HTTP status codes + known failure shapes) to
// human-readable, actionable strings. Technical detail is preserved on the
// error's `cause` field and structured properties — never shown as the primary
// user-facing message.
//
// Pattern mirrors src/lib/audio/ai-error.ts but for the general network layer
// (sync-worker, frontier, auth-worker). See AQU-281.
//
// This module runs outside React (plain fetch-helper code, no hooks), so it
// can't call useT(); it uses the standalone `t()` instead — see AQU-832.

import { formatDenialScope } from "../access/scope-path"
import { DEFAULT_LOCALE } from "../i18n/locales"
import { activeLocale, t, tIfLocalized } from "../i18n/standalone"
import type { MessageKey } from "../i18n/messages/en"
import { resolveRoleName } from "../frontier/roles"
import { isNetworkFailureMessage } from "../net/online"
import { KeyedError, LocalizedError } from "./localized-error"

/**
 * AQU-1821: the closed vocabulary of nouns an error sentence may name.
 *
 * `context` used to be a free `string`, and every caller passed a bare English
 * word straight into `error.network.contextSuffix`'s `{context}`. The frame was
 * translated and the noun was not, so a Burmese 403 read
 * "ဤအရာကို ပြုလုပ်ရန် ခွင့်ပြုချက် မရှိပါ ဤteam အတွက်။" — a sentence that changes
 * language halfway through.
 *
 * A context is now an IDENTIFIER, not a word: each one names the message key
 * the catalogues own the noun under, so the noun is translated wherever the
 * frame is. `"team"` is a key of this map; `"teams"`, `"organization members"`
 * or any other English phrase is a compile error, which is what keeps a raw
 * noun from coming back (the acceptance criterion asks for enforcement rather
 * than convention).
 *
 * The three scope nouns reuse `org.access.scope.*`, already translated for the
 * access surfaces — so the reported Burmese case is now Burmese throughout,
 * not merely shortened.
 */
export const ERROR_CONTEXT_NOUNS = {
  org: "org.access.scope.org",
  team: "org.access.scope.team",
  project: "org.access.scope.project",
  user: "error.network.context.user",
  invite: "error.network.context.invite",
  changeset: "error.network.context.changeset",
} as const satisfies Record<string, MessageKey>

/** A noun `messageForStatus` / `toUserFacingError` may be asked to name. */
export type ErrorContext = keyof typeof ERROR_CONTEXT_NOUNS

/**
 * The rendered `{contextSuffix}` for `context` — `""` when there is none to
 * render.
 *
 * Empty whenever the caller named no object, and whenever this locale has not
 * translated EITHER half of the clause — the noun or the frame around it. The
 * five frame sentences read correctly on their own in all three cases. That is
 * the AQU-1821 rule: `tIfLocalized` returns null exactly where `t()` would fall
 * back to English, and half an English sentence is worse than a shorter fully
 * localized one. `locales.ts` (AQU-1306) rules out closing the gap with a
 * machine translation. Both halves are checked, not just the noun, so a locale
 * that translates the word but not the clause cannot leak " for this ___"
 * either.
 */
export function contextSuffixFor(context?: ErrorContext): string {
  if (!context) return ""
  const noun = tIfLocalized(ERROR_CONTEXT_NOUNS[context])
  if (noun === null) return ""
  return tIfLocalized("error.network.contextSuffix", { context: noun }) ?? ""
}

export type NetworkErrorCategory =
  | "forbidden"
  | "not-found"
  | "session-expired"
  | "offline"
  | "server-error"
  | "conflict"
  | "gone"
  | "unknown"

export interface UserFacingError {
  /** Short heading for toasts / inline errors. Plain English, no HTTP jargon. */
  message: string
  /** The original raw message, preserved for DevTools / error.cause. */
  raw: string
  category: NetworkErrorCategory
  /** HTTP status, if the error came from a response. */
  status?: number
}

/**
 * AQU-2357: removing the last project Owner is a 409 with `error: "last_owner"`.
 * Org leave uses the same code and handles it before this mapper.
 */
function lastProjectOwnerMessage(raw: string): string | null {
  try {
    const body = JSON.parse(raw) as { error?: unknown }
    if (body.error === "last_owner") return t("error.network.lastProjectOwner")
  } catch {
    return null
  }
  return null
}

/**
 * Map an HTTP status code to a human-readable message.
 *
 * The optional `context` names what failed (e.g. `"project"`, `"invite"`) and is
 * woven into the message where useful to keep it actionable. It is one of
 * `ERROR_CONTEXT_NOUNS` — an identifier for a translated noun, never a word.
 */
export function messageForStatus(
  status: number,
  rawBody: string,
  context?: ErrorContext,
): UserFacingError {
  const contextSuffix = contextSuffixFor(context)
  const raw = rawBody.trim()

  switch (status) {
    case 400:
      return {
        message: t("error.network.badRequest", { contextSuffix }),
        raw,
        category: "unknown",
        status,
      }
    case 401:
      return {
        message: t("error.network.sessionExpired"),
        raw,
        category: "session-expired",
        status,
      }
    case 403:
      return {
        message:
          (isElevationRequiredBody(raw) ? t("error.network.elevationRequired") : null) ??
          roleRequiredMessage(raw) ??
          t("error.network.forbidden", { contextSuffix }),
        raw,
        category: "forbidden",
        status,
      }
    case 404:
      return {
        message: t("error.network.notFound", { contextSuffix }),
        raw,
        category: "not-found",
        status,
      }
    case 409: {
      const lastOwner = lastProjectOwnerMessage(raw)
      return {
        message: lastOwner ?? t("error.network.conflict", { contextSuffix }),
        raw,
        category: "conflict",
        status,
      }
    }
    case 410:
      return {
        message: t("error.network.gone", { contextSuffix }),
        raw,
        category: "gone",
        status,
      }
    case 429:
      return {
        message: t("error.network.tooManyRequests"),
        raw,
        category: "server-error",
        status,
      }
    default:
      if (status >= 500) {
        return {
          message: t("error.network.serverError"),
          raw,
          category: "server-error",
          status,
        }
      }
      return {
        message: t("error.network.unknownStatus", { status }),
        raw,
        category: "unknown",
        status,
      }
  }
}

/** AQU-1322: part-2 step-up denials all carry an `error` starting "elevation required". */
export const ELEVATION_REQUIRED_PREFIX = "elevation required"

export function isElevationRequiredBody(raw: string): boolean {
  try {
    const body: unknown = JSON.parse(raw)
    const error = body && typeof body === "object" ? (body as { error?: unknown }).error : null
    return typeof error === "string" && error.startsWith(ELEVATION_REQUIRED_PREFIX)
  } catch {
    return false
  }
}

/**
 * AQU-2728: true when a 403 means the caller lacks the role, so a dialog may
 * swap the message for its own "only owners can…" line. The admin step-up 403
 * shares the `forbidden` category but is not a denial: the admin may make the
 * change once verified, and its own message says so.
 */
export function isRoleDenial(error: UserFacingError): boolean {
  return error.category === "forbidden" && !isElevationRequiredBody(error.raw)
}

// AQU-1352 §3.9 rule 2: badge labels reused from the access-model legend so the
// denial names the same origin the members table shows.
const SOURCE_LABEL_KEYS: Record<string, MessageKey> = {
  override: "org.accessModelLegend.direct.label",
  group: "org.accessModelLegend.viaGroup.label",
  team: "org.accessModelLegend.viaGroup.label",
  org: "org.accessModelLegend.orgWide.label",
  creator: "org.accessModelLegend.creator.label",
  platform: "org.access.origin.platform",
}

/**
 * AQU-1352 §3.9 rule 2: when a 403 body carries `code: "role_required"`, say
 * who the caller is here, where that came from, and what is required — never
 * a numeric level. Returns null for any other body so the generic copy stands.
 */
export function roleRequiredMessage(raw: string): string | null {
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return null
  }
  if (!body || typeof body !== "object") return null
  const b = body as {
    code?: unknown
    required?: { roleLevel?: unknown }
    actual?: { roleLevel?: unknown; source?: unknown; scopePath?: unknown }
  }
  if (b.code !== "role_required" || typeof b.required?.roleLevel !== "number") return null
  const required = resolveRoleName(t, b.required.roleLevel)
  const actualLevel = b.actual?.roleLevel
  if (typeof actualLevel !== "number") return t("error.network.roleRequiredNoRole", { required })
  const role = resolveRoleName(t, actualLevel)
  const path = formatDenialScope(b.actual?.scopePath)
  const sourceKey = typeof b.actual?.source === "string" ? SOURCE_LABEL_KEYS[b.actual.source] : undefined
  const origin = [sourceKey ? t(sourceKey) : "", path].filter(Boolean).join(" · ")
  return origin
    ? t("error.network.roleRequired", { role, origin, required })
    : t("error.network.roleRequiredNoOrigin", { role, required })
}

/**
 * Detect offline / network-level failures (before an HTTP response is
 * received). Returns true for TypeError "Failed to fetch" etc.
 */
export function isNetworkFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (isNetworkFailureMessage(err.message)) return true
  const m = err.message.toLowerCase()
  return (
    m.includes("failed to fetch") ||
    m.includes("fetch failed") ||
    m.includes("network error") ||
    m.includes("err_internet") ||
    m.includes("err_network") ||
    m.includes("offline")
  )
}

/**
 * Convert any caught error into a UserFacingError. An error that carries its
 * own words for the reader keeps them; network failures map to the offline
 * message; HTTP-status errors (thrown by our fetch helpers) are parsed by
 * status; everything else falls through to "unknown".
 *
 * @param err     The raw caught value.
 * @param context Optional `ERROR_CONTEXT_NOUNS` key naming what was being
 *                fetched (e.g. `"project"`) — an identifier, not an English
 *                word; see AQU-1821.
 */
export function toUserFacingError(err: unknown, context?: ErrorContext): UserFacingError {
  return mapError(err, context) ?? {
    message: t("error.network.genericFailure"),
    raw: err instanceof Error ? err.message : String(err),
    category: "unknown",
  }
}

/** `toUserFacingError`, or null when nothing better than a fallback is known. */
function mapError(err: unknown, context?: ErrorContext): UserFacingError | null {
  if (err instanceof UserError) {
    return { message: err.message, raw: err.raw, category: err.category, status: err.status }
  }
  if (err instanceof LocalizedError && err.message) {
    return { message: err.message, raw: err.message, category: "unknown" }
  }
  // Read by property, so an error class of its own can carry a key too.
  const keyed = err as Partial<KeyedError> | null | undefined
  if (err instanceof Error && keyed?.messageKey) {
    // English readers see the thrown sentence, which can name more detail.
    const message = readsEnglish() ? err.message : t(keyed.messageKey, keyed.messageVars)
    return { message, raw: err.message, category: "unknown" }
  }

  if (err instanceof Error && (err.name === "RequestTimeoutError" || err.name === "TimeoutError")) {
    return { message: t("auth.join.networkError"), raw: err.message, category: "server-error" }
  }

  if (isNetworkFailure(err)) {
    const raw = err instanceof Error ? err.message : String(err)
    return {
      message: t("error.network.offline"),
      raw,
      category: "offline",
    }
  }

  if (!(err instanceof Error)) return null
  // Parse "... failed: HTTP 403 — <body>" patterns emitted by our fetch helpers.
  const match = err.message.match(/HTTP (\d{3})(?:\s*[—-]\s*(.*))?$/s)
  if (match) {
    const status = parseInt(match[1], 10)
    const body = (match[2] ?? "").trim()
    return messageForStatus(status, body || err.message, context)
  }
  // Text someone wrote in English: right for a reader of English, and for
  // nobody else (AQU-3025).
  if (readsEnglish()) {
    return err.message ? { message: err.message, raw: err.message, category: "unknown" } : null
  }
  const status = (err as { status?: unknown }).status
  return typeof status === "number" && status >= 400 ? messageForStatus(status, err.message, context) : null
}

function readsEnglish(): boolean {
  return activeLocale() === DEFAULT_LOCALE
}

/**
 * AQU-3025: the one way to put a caught error on screen. Known failures (a
 * refused or failed request, no connection, an error that carries its own
 * translated words) say what happened. Anything else shows `fallback`, which
 * the caller has already translated. Whenever the words shown are not the
 * error's own, the error goes to the console for whoever is debugging. Only
 * someone using Aquilla in English is shown an unrecognised message as thrown.
 */
export function errorText(err: unknown, fallback?: string): string {
  const mapped = mapError(err)
  // A bare 400 or an odd status says less than the caller's own sentence.
  const vague = mapped !== null && mapped.category === "unknown" && mapped.status !== undefined && !(err instanceof UserError)
  if (mapped && !(vague && fallback)) {
    // The offline sentence promises a later sync, which is only true of edits.
    const text = mapped.category === "offline" ? t("auth.join.networkError") : mapped.message
    if (!(err instanceof Error) || text !== err.message || err.cause !== undefined) console.warn("[error]", err)
    return text
  }
  console.warn("[error]", err)
  return fallback ?? toUserFacingError(err).message
}

/**
 * Structured error class for our fetch helpers to throw. Carries the mapped
 * human message as `.message` and raw technical detail as `.raw` + `.cause`.
 *
 * Usage in fetch helpers:
 *   throw new UserError(res.status, bodyText, context)
 */
export class UserError extends Error {
  readonly category: NetworkErrorCategory
  readonly status: number
  readonly raw: string

  constructor(status: number, rawBody: string, context?: ErrorContext) {
    const mapped = messageForStatus(status, rawBody, context)
    super(mapped.message)
    this.name = "UserError"
    this.category = mapped.category
    this.status = status
    this.raw = rawBody.trim()
    // Preserve raw detail so DevTools can drill in.
    this.cause = `HTTP ${status}${rawBody.trim() ? ` — ${rawBody.trim().slice(0, 400)}` : ""}`
  }
}
