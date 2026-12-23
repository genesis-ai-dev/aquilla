/**
 * Client for the LangQuest link API (auth-worker /api/v2/langquest/*) — the
 * same fetch/auth style as src/lib/airtable/api.ts. The browser sends the
 * pasted token once (connect, link) and never sees it again: every LangQuest
 * read after that goes through the project's link on the server.
 */

import type { MessageKey } from "@/lib/i18n/messages/en"
import { AUTH_BASE } from "../frontier/auth"
import type {
  KnownPassage,
  LangQuestChange,
  LangQuestConnection,
  LangQuestLanguage,
  LangQuestLink,
  LangQuestPassage,
} from "./types"

const BASE = `${AUTH_BASE}/api/v2/langquest`

function headers(jwt: string): HeadersInit {
  return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` }
}

/** A non-2xx from the link API. The UI words it from `status`/`reason`; `message` is diagnostic. */
export class LangQuestLinkError extends Error {
  readonly status: number
  readonly reason: string | null
  /** LangQuest no longer accepts the token: paste a new one. */
  readonly needsReauth: boolean
  constructor(message: string, status: number, reason: string | null, needsReauth: boolean) {
    super(message)
    this.name = "LangQuestLinkError"
    this.status = status
    this.reason = reason
    this.needsReauth = needsReauth
  }

  /** AQU-3025: read by `errorText`, so a rejected token isn't told as an expired Aquilla session. */
  get messageKey(): MessageKey | undefined {
    return this.needsReauth ? "langquest.error.tokenRejected" : undefined
  }

  /** LangQuest's change-feed cursor is too old; start again from a full listing. */
  get cursorExpired(): boolean {
    return this.status === 410
  }
}

async function call<T>(jwt: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, { ...init, headers: headers(jwt) })
  if (!res.ok) {
    let body: { error?: string; reason?: string; needsReauth?: boolean } = {}
    try {
      body = (await res.json()) as typeof body
    } catch {
      // non-JSON body
    }
    throw new LangQuestLinkError(body.error ?? `HTTP ${res.status}`, res.status, body.reason ?? null, !!body.needsReauth)
  }
  return (await res.json()) as T
}

const project = (projectId: string) => `/projects/${encodeURIComponent(projectId)}`

export const fetchLangQuestLink = async (jwt: string, projectId: string) =>
  (await call<{ link: LangQuestLink | null }>(jwt, `${project(projectId)}/link`)).link

export const linkLangQuest = async (jwt: string, projectId: string, token: string, languageId: string) =>
  (
    await call<{ link: LangQuestLink }>(jwt, `${project(projectId)}/link`, {
      method: "PUT",
      body: JSON.stringify({ token, languageId }),
    })
  ).link

/** Link from one of the caller's saved connections: no token leaves the browser. */
export const linkLangQuestFromConnection = async (jwt: string, projectId: string, connectionId: string, languageId: string) =>
  (
    await call<{ link: LangQuestLink }>(jwt, `${project(projectId)}/link`, {
      method: "PUT",
      body: JSON.stringify({ connectionId, languageId }),
    })
  ).link

// ── Account-level connections (routes/langquest-connections.ts) ──

export const fetchLangQuestConnections = async (jwt: string) =>
  (await call<{ connections: LangQuestConnection[] }>(jwt, "/connections")).connections

/** Paste a token once: it becomes (or refreshes) the caller's connection to that token's org. */
export const connectLangQuest = (jwt: string, token: string) =>
  call<{ connection: LangQuestConnection; languages: LangQuestLanguage[] }>(jwt, "/connections", {
    method: "POST",
    body: JSON.stringify({ token }),
  })

/** What the connection's token reaches now; also a health probe (a 401 marks it needs_reauth). */
export const fetchLangQuestConnectionLanguages = (jwt: string, connectionId: string) =>
  call<{ connection: LangQuestConnection; languages: LangQuestLanguage[] }>(
    jwt,
    `/connections/${encodeURIComponent(connectionId)}/languages`,
  )

export const checkLangQuestConnection = (jwt: string, connectionId: string) =>
  call<{ connection: LangQuestConnection }>(jwt, `/connections/${encodeURIComponent(connectionId)}/check`, {
    method: "POST",
  })

export const disconnectLangQuest = (jwt: string, connectionId: string, opts: { revoke: boolean }) =>
  call<{ ok: true; revoked: boolean }>(
    jwt,
    `/connections/${encodeURIComponent(connectionId)}${opts.revoke ? "?revoke=1" : ""}`,
    { method: "DELETE" },
  )

export const unlinkLangQuest = (jwt: string, projectId: string, opts: { revoke: boolean }) =>
  call<{ ok: true; revoked: boolean }>(jwt, `${project(projectId)}/link${opts.revoke ? "?revoke=1" : ""}`, {
    method: "DELETE",
  })

export const fetchLangQuestState = (jwt: string, projectId: string) =>
  call<{ link: LangQuestLink; cursor: string | null; passages: KnownPassage[] }>(jwt, `${project(projectId)}/state`)

export const saveLangQuestState = (
  jwt: string,
  projectId: string,
  body: {
    upserts?: KnownPassage[]
    removed?: string[]
    cursor?: string | null
    outcome?: { error: string | null }
  },
) => call<{ ok: true }>(jwt, `${project(projectId)}/state`, { method: "POST", body: JSON.stringify(body) })

export const fetchLangQuestChanges = (jwt: string, projectId: string, after: string | null) =>
  call<{ changes: LangQuestChange[]; cursor: string; more: boolean }>(
    jwt,
    `${project(projectId)}/changes${after ? `?after=${encodeURIComponent(after)}` : ""}`,
  )

export function fetchLangQuestPassages(
  jwt: string,
  projectId: string,
  opts: { after?: string | null; unitIds?: string[] },
) {
  const q = new URLSearchParams()
  if (opts.after) q.set("after", opts.after)
  for (const id of opts.unitIds ?? []) q.append("unitIds", id)
  const qs = q.toString()
  return call<{ passages: LangQuestPassage[]; nextAfter: string | null }>(
    jwt,
    `${project(projectId)}/passages${qs ? `?${qs}` : ""}`,
  )
}

/** One audio card's bytes, through the link's server-side proxy. */
export async function fetchLangQuestAudio(jwt: string, projectId: string, url: string): Promise<Blob> {
  const res = await fetch(`${BASE}${project(projectId)}/audio?url=${encodeURIComponent(url)}`, {
    headers: { Authorization: `Bearer ${jwt}` },
  })
  if (!res.ok) throw new LangQuestLinkError(`audio HTTP ${res.status}`, res.status, "audio_unavailable", false)
  return res.blob()
}

export const publishLangQuestReleases = (
  jwt: string,
  projectId: string,
  body: { channel: string; live: boolean; url?: string },
) =>
  call<{ released: number; unchanged: number; failed: { unitId: string; error: string }[] }>(
    jwt,
    `${project(projectId)}/releases`,
    { method: "POST", body: JSON.stringify(body) },
  )
