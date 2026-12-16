// Per-project TTS settings (voice library, cast assignments, default voice,
// engine, API key), persisted in localStorage keyed by projectId.
//
// Why not the IDB project record? Under the AD-3 thin client the project record
// is server-sourced and re-hydrated on load; `patchProject` even no-ops when no
// IDB row exists yet, so settings written only there are silently dropped on
// reload (the same class of bug that lost the Gemini key and the editor lens).
// localStorage is the durable, client-owned store these settings need — mirrors
// useEditorLensPreference / user-api-keys.
//
// Threat model matches user-api-keys: localStorage is readable by any script on
// this origin; we don't store anything here we wouldn't already keep in the
// (unencrypted) local project record.

import type { ProjectTtsSettings } from "@/lib/parsers/types"
import { ownerScopedLocalStorageKey } from "@/lib/frontier/client-local-storage"
import { compactTtsOps, ttsOpProblem, type TtsOp } from "../../../db/shared/tts-ops"

const PREFIX = "frontier:project-tts:"
const UNSENT_PREFIX = "frontier:project-tts-unsent:"

function storageKey(projectId: string): string {
  return ownerScopedLocalStorageKey(PREFIX + projectId)
}

function unsentKey(projectId: string): string {
  return ownerScopedLocalStorageKey(UNSENT_PREFIX + projectId)
}

export function loadProjectTts(projectId: string): ProjectTtsSettings | undefined {
  try {
    if (typeof localStorage === "undefined") return undefined
    const raw = localStorage.getItem(storageKey(projectId))
    if (!raw) return undefined
    return JSON.parse(raw) as ProjectTtsSettings
  } catch {
    return undefined
  }
}

export function saveProjectTts(projectId: string, settings: ProjectTtsSettings): void {
  try {
    if (typeof localStorage === "undefined") return
    localStorage.setItem(storageKey(projectId), JSON.stringify(settings))
  } catch {
    /* quota / access denied — ignore; in-memory state still reflects the edit */
  }
}

/**
 * Forget this project's local copy (AQU-1943). Used when the server refuses
 * the value outright — a durable copy of a value the server will never accept
 * is worse than none, because it is re-sent on every later save and, being the
 * read source of truth, survives a reload.
 */
export function clearProjectTts(projectId: string): void {
  try {
    if (typeof localStorage === "undefined") return
    localStorage.removeItem(storageKey(projectId))
  } catch {
    /* access denied — nothing durable to clear */
  }
}

// AQU-2940: the edits this device made that the server has not taken yet.
//
// A voice or cast edit is sent as the ops it amounts to ("put this voice",
// "cast this line"), not as the whole settings value. The value above is still
// what this device reads, so an edit the server never received (offline, a
// dropped request, a role that may not save voices) would otherwise exist here
// and nowhere else for good: the next edit sends only itself. The unsent ops
// are kept here and ride along with the next edit until one is delivered.
//
// Each op is a set, not a delta, so sending one twice is harmless, and only
// the last op per voice or per line is kept (`compactTtsOps`).
//
// `null` stands for "the whole value": what is owed when an edit could not be
// said as ops (`ttsOpsCover`), or when the list has outgrown the value it
// describes. The whole value carries every edit made before it, so once it is
// owed, nothing shorter is sent until it has been delivered.

/** What this device owes the server: these ops, or (`null`) the whole value. */
export type UnsentTts = TtsOp[] | null

/** Past this many ops the whole value is the smaller thing to send. */
export const MAX_UNSENT_TTS_OPS = 20_000

const WHOLE_VALUE = "whole"

export function loadUnsentTtsOps(projectId: string): UnsentTts {
  try {
    if (typeof localStorage === "undefined") return []
    const raw = localStorage.getItem(unsentKey(projectId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (parsed === WHOLE_VALUE) return null
    if (!Array.isArray(parsed)) return []
    return parsed.filter((op): op is TtsOp => ttsOpProblem(op) === null)
  } catch {
    return []
  }
}

function saveUnsentTtsOps(projectId: string, unsent: UnsentTts): void {
  try {
    if (typeof localStorage === "undefined") return
    if (unsent === null) localStorage.setItem(unsentKey(projectId), JSON.stringify(WHOLE_VALUE))
    else if (unsent.length === 0) localStorage.removeItem(unsentKey(projectId))
    else localStorage.setItem(unsentKey(projectId), JSON.stringify(unsent))
  } catch {
    /* quota / access denied: the next edit then sends only itself */
  }
}

/**
 * Add this edit to what is unsent: its ops, or `null` when only the whole
 * value says it. Returns everything there is to send.
 */
export function queueUnsentTtsOps(projectId: string, ops: readonly TtsOp[] | null): UnsentTts {
  const pending = loadUnsentTtsOps(projectId)
  const queued = ops === null || pending === null ? null : compactTtsOps([...pending, ...ops])
  const unsent = queued !== null && queued.length > MAX_UNSENT_TTS_OPS ? null : queued
  saveUnsentTtsOps(projectId, unsent)
  return unsent
}

/**
 * Take what was sent off the unsent list: it was delivered, or the server
 * refused its value. An op queued since for the same voice or line with a
 * different value is a newer edit and stays. A delivered whole value settles
 * everything queued before it.
 */
export function settleUnsentTtsOps(projectId: string, sent: UnsentTts): void {
  if (sent === null) {
    saveUnsentTtsOps(projectId, [])
    return
  }
  const pending = loadUnsentTtsOps(projectId)
  if (sent.length === 0 || pending === null) return
  const settled = new Set(sent.map((op) => JSON.stringify(op)))
  saveUnsentTtsOps(projectId, pending.filter((op) => !settled.has(JSON.stringify(op))))
}
