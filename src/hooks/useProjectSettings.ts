import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useOnline } from "@/hooks/useOnline"
import { useT } from "@/lib/i18n/I18nProvider"
import { getProject, patchProject } from "@/lib/store/project-index"
import { ROLE } from "@/lib/frontier/roles"
import { resolveTermbaseEditFloor } from "@/lib/terminology/glossary-view"
import { resolveLanguageEditFloor } from "@/lib/sync/role-policy"
import {
  fetchProjectSettingsResult,
  patchProjectSettings,
  postProjectTtsOps,
  type PatchResult,
  type ProjectWideSettings,
  type ProjectSettingsResponse,
  type ProjectLaneView,
  type ProjectSettingsEditor,
  type SourceTextTier,
  settingsEditorName,
} from "@/lib/sync/project-settings"
import { readOfflineProjectSettings, rememberProjectSettingsOffline, whenOfflineStoreOpen } from "@/lib/sync/project-resolve"
import type { ProjectOrgPolicy, ProjectVisibilityFloors, VisibilityFloorView } from "@/lib/sync/project-org-policy"
import { subscribeWindowRegainedFocus } from "@/lib/sync/window-focus-revalidate"
import { noteProjectSettingsWrite } from "@/lib/sync/project-settings-write-signal"
import {
  readProjectSettingsShared,
  sameProjectSettingsResponse,
  type ProjectSettingsReadMode,
} from "@/lib/sync/project-settings-shared-read"
import { claimHydrationReport, retainProjectOpen } from "./project-settings-open"
import { useDraftingSettingsUpload } from "./useDraftingSettingsUpload"
import { registerSettingsAccessor } from "@/lib/history/settings-access"
import type { CompletionSettings, ProjectRecord } from "@/lib/parsers/types"
import type { MediaDefaults } from "../../db/shared/media-setting-defaults"
import { MAX_TTS_OPS_PER_REQUEST, applyTtsOps, type TtsOp } from "../../db/shared/tts-ops"
import { readSettingAt } from "@/lib/settings/setting-at"

/** AQU-1768: one stable empty value, so an org with no media defaults never re-renders. */
const EMPTY_MEDIA_DEFAULTS: MediaDefaults = Object.freeze({})

// Floor aligned with the server's SETTINGS_WRITE_MIN_ROLE = ROLE.MAINTAINER (600).
// Spec (01-personas-and-roles.md §Role ladder): "Invite / remove members; change
// project settings (languages, system prompt, validation rules, health) — maintainer"
// (row 600). Lowering the floor to PROJECT_LEAD (500) would widen server permissions
// without spec support — do not change without a matching auth-worker update + spec citation.
export const SETTINGS_EDIT_ROLE_FLOOR = ROLE.MAINTAINER

/**
 * AQU-822: the one settings key that does NOT sit behind
 * {@link SETTINGS_EDIT_ROLE_FLOOR}. A patch that touches only `terminology`
 * is gated by the org's configurable `termbaseEditMinRole` floor instead
 * (default project_lead 500), so an org can let translators own terminology
 * without handing them AI config, languages, or health thresholds.
 *
 * Mirrors the server carve-out in auth-worker/src/routes/project-settings.ts,
 * which re-derives the same "only terminology changed" test against the
 * stored row and remains authoritative.
 */
const TERMINOLOGY_KEY = "terminology"

/** True when a patch changes the termbase and nothing else. */
export function isTerminologyOnlyPatch(partial: ProjectWideSettings): boolean {
  const keys = Object.keys(partial)
  return keys.length > 0 && keys.every((key) => key === TERMINOLOGY_KEY)
}

/** AQU-1083: the second key with a floor below maintainer. */
export const COUNT_STRUCTURAL_KEY = "countStructuralCells"

/**
 * Is this patch only the structural-cells override?
 *
 * Mirrors the terminology carve-out above, and mirrors the server's, which is
 * the point: this hook refuses a write it believes the server would reject, so
 * a floor it does not know about shows up as a control that silently does
 * nothing for exactly the role the feature was written for.
 */
export function isCountStructuralOnlyPatch(partial: ProjectWideSettings): boolean {
  const keys = Object.keys(partial)
  return keys.length > 0 && keys.every((key) => key === COUNT_STRUCTURAL_KEY)
}

/**
 * AQU-1086 / AQU-984: the project-language keys, gated by the org's
 * configurable `languageEditMinRole` (default project lead 500 when unset)
 * rather than {@link SETTINGS_EDIT_ROLE_FLOOR}. The default target language
 * and the extra-lane registry are one scope so the Project Info and Languages
 * cards can never disagree about who may edit them (AQU-898).
 *
 * Mirrors the server carve-out in auth-worker/src/routes/project-settings.ts,
 * which re-derives the same "only language keys changed" test against the
 * stored row and remains authoritative.
 */
const LANGUAGE_KEYS = new Set(["sourceLanguage", "targetLanguage", "targetLanes", "archivedLanes"])

/** True when a patch changes only project-language keys. */
export function isLanguageOnlyPatch(partial: ProjectWideSettings): boolean {
  const keys = Object.keys(partial)
  return keys.length > 0 && keys.every((key) => LANGUAGE_KEYS.has(key))
}

/**
 * AQU-1246: the second key that does NOT sit behind
 * {@link SETTINGS_EDIT_ROLE_FLOOR}. A patch that touches only
 * `autopilotEnabled` — opting this project into (or out of) the experimental
 * Autopilot surface — is admitted at project_lead(500)+.
 *
 * Deliberately a carve-out rather than a floor change: whether your own
 * project may try an experiment is a lead's call, and admitting this one key
 * hands a lead nothing else. Everything above it (languages, system prompt,
 * validation rules, health) keeps the maintainer gate.
 *
 * Mirrors the server carve-out in auth-worker/src/routes/project-settings.ts,
 * which re-derives the same "only this key changed" test against the stored
 * row and remains authoritative. This client copy exists to stop a
 * guaranteed-403 write and to keep the AQU-255 rule intact (never apply a
 * below-floor patch locally).
 */
export const AUTOPILOT_EDIT_ROLE_FLOOR = ROLE.PROJECT_LEAD

const AUTOPILOT_KEY = "autopilotEnabled"

/** True when a patch changes the Autopilot opt-in and nothing else. */
export function isAutopilotOnlyPatch(partial: ProjectWideSettings): boolean {
  const keys = Object.keys(partial)
  return keys.length > 0 && keys.every((key) => key === AUTOPILOT_KEY)
}

/**
 * AQU-2041: a voice-settings patch. Admitted at project lead only when the
 * stored project has turned on "Project leads can manage voices". The server
 * still checks that the change stays on lanes the lead can write.
 */
export function isTtsSettingsOnlyPatch(partial: ProjectWideSettings): boolean {
  const keys = Object.keys(partial)
  return keys.length > 0 && keys.every((key) => key === "ttsSettings")
}

/**
 * Copy one settings key across. Generic over the key so both sides of the
 * assignment are the same `ProjectWideSettings[K]`; a write keyed by the whole
 * `keyof` union does not typecheck, which is why the call sites below used to
 * cast the value away.
 */
function copySettingsKey<K extends keyof ProjectWideSettings>(
  target: ProjectWideSettings,
  source: ProjectWideSettings,
  key: K,
): void {
  target[key] = source[key]
}

/**
 * Write one settings key onto a cached project record. The record and the
 * settings object only overlap in part — a settings key the record does not
 * declare still has to land, which a keyed assignment cannot express — so this
 * goes through `Object.assign`, which sets the same own property without
 * casting either side away.
 */
function copySettingsKeyToRecord<K extends keyof ProjectWideSettings>(
  target: ProjectRecord,
  source: ProjectWideSettings,
  key: K,
): void {
  Object.assign(target, { [key]: source[key] })
}

/**
 * Roll a settings snapshot back to server truth for exactly the keys a
 * rejected patch tried to write: a key the server stores takes its stored
 * value back, a key it does not know is dropped, and anything outside the
 * write attempt is left alone.
 */
function rollbackRejectedKeys(
  prev: ProjectWideSettings,
  partial: ProjectWideSettings,
  snapTarget: ProjectWideSettings,
): ProjectWideSettings {
  const next = { ...prev }
  for (const key of Object.keys(partial) as (keyof ProjectWideSettings)[]) {
    if (key in snapTarget) {
      copySettingsKey(next, snapTarget, key)
    } else {
      delete next[key]
    }
  }
  return next
}

/**
 * AQU-1408: interlinear alignment seeds — what a member writes by confirming
 * (✓) or rejecting (✕) a word-alignment suggestion in the BT tab. A patch that
 * touches only this key is admitted at contributor(400)+.
 *
 * This carve-out exists because the panel's confirm/reject buttons are shown to
 * every project member, so under the flat maintainer floor they were a
 * silently dead control below 600: the in-memory model moved, the AQU-255
 * guard (correctly) refused the below-floor local apply, and the seed never
 * reached the server — the decision was simply gone on reload.
 *
 * Contributor matches `cell.backtranslation.set` in the sync perimeter's
 * role policy, which is the same act at a different grain: saying what the
 * words of a translation mean.
 *
 * Mirrors the server carve-out in auth-worker/src/routes/project-settings.ts,
 * which re-derives the same "only this key changed" test against the stored
 * row and remains authoritative.
 */
export const ALIGNMENT_SEEDS_EDIT_ROLE_FLOOR = ROLE.CONTRIBUTOR

const ALIGNMENT_SEEDS_KEY = "alignmentSeeds"

/** True when a patch changes the alignment seeds and nothing else. */
export function isAlignmentSeedsOnlyPatch(partial: ProjectWideSettings): boolean {
  const keys = Object.keys(partial)
  return keys.length > 0 && keys.every((key) => key === ALIGNMENT_SEEDS_KEY)
}

/**
 * The team's default Parallel Bibles versions. A patch that touches only this
 * key is admitted at project_lead(500)+ — a lead sets them from the panel's
 * "Make these the project defaults". Mirrors the server carve-out in
 * auth-worker/src/routes/project-settings.ts, which remains authoritative.
 */
export const PARALLEL_BIBLES_EDIT_ROLE_FLOOR = ROLE.PROJECT_LEAD

const PARALLEL_BIBLES_KEY = "parallelBibleVersions"

/** True when a patch changes the default Parallel Bibles versions and nothing else. */
export function isParallelBiblesOnlyPatch(partial: ProjectWideSettings): boolean {
  const keys = Object.keys(partial)
  return keys.length > 0 && keys.every((key) => key === PARALLEL_BIBLES_KEY)
}

/**
 * AQU-979: the same-tab convergence channel for project-wide settings.
 *
 * Project settings are PATCHed through auth-worker's REST API, not the sync
 * event log, so nothing in the SPA's own state graph tells a *sibling*
 * `useProjectSettings` instance that a write just landed. That matters because
 * `/project/:id/settings` renders as a route-modal **over the still-mounted
 * ProjectWorkspace** (see App.tsx `backgroundLocation` routes): the dialog owns
 * one hook instance, the workspace owns another, and only the dialog's instance
 * sees the patch. Before AQU-979 the workspace's instance converged only via the
 * server round-trip (auth-worker → best-effort sync-worker notify → DO
 * `project.settings.updated` frame → ProjectWorkspace relay) or on window focus
 * — neither of which fires when the user closes the dialog and keeps editing in
 * the same tab. The workspace therefore kept the OLD `sourceLanguage` /
 * `targetLanguage`, and since `useCompletion` takes both from that record, an AI
 * generation triggered right after a language change ran against the stale
 * language until a manual page reload.
 *
 * Broadcasting locally on every successful write closes that window without
 * waiting on (or trusting) the best-effort server notify. The DO relay keeps
 * dispatching the same event for *remote* writers, so cross-tab and
 * cross-collaborator convergence is unchanged.
 */
export const PROJECT_SETTINGS_UPDATED_EVENT = "aquilla:project-settings-updated"

export interface ProjectSettingsUpdatedDetail {
  projectId: string
  version?: number
  /**
   * Instance id of the hook that performed the write, when the event came from
   * a local patch. The originating instance already holds the authoritative
   * response, so it skips the redundant re-GET; every other instance refreshes.
   * Absent for the DO relay (a remote write — everyone must refresh).
   */
  origin?: string
}

/** Tell every other mounted settings consumer in this tab to re-read the row. */
export function broadcastProjectSettingsUpdated(detail: ProjectSettingsUpdatedDetail): void {
  noteProjectSettingsWrite(detail.projectId)
  if (typeof window === "undefined") return
  window.dispatchEvent(
    new CustomEvent<ProjectSettingsUpdatedDetail>(PROJECT_SETTINGS_UPDATED_EVENT, { detail }),
  )
}

let settingsInstanceSeq = 0

interface PendingSettingsWrite {
  id: number
  partial: ProjectWideSettings
  mergeKeys: readonly string[] | undefined
}
let pendingWriteSeq = 0

/** `settings` with every unanswered write laid over it, oldest first. */
export function withPendingWrites(
  settings: ProjectWideSettings,
  pending: readonly { partial: ProjectWideSettings; mergeKeys: readonly string[] | undefined }[],
): ProjectWideSettings {
  let out = settings
  for (const write of pending) out = applySettingsPatch(out, write.partial, write.mergeKeys)
  return out
}

export type CannotEditReason = "offline" | "role" | null

export type PatchOutcome =
  | { kind: "ok" }
  | { kind: "conflict"; latest: ProjectSettingsResponse }
  | { kind: "blocked"; reason: "offline" | "role" }
  /**
   * `status` is the HTTP status when the server answered (0 on a transport
   * failure). Callers that must tell a *refused value* apart from a flaky
   * network read it: a 422 means the server will never accept this value, so
   * a client-durable copy of it has to be rolled back rather than retried
   * (AQU-1943, the TTS settings cap).
   */
  | { kind: "error"; message: string; status?: number }

/**
 * Map a non-`ok` {@link PatchOutcome} to a user-facing message, or `null` when
 * the write succeeded. `patch` never rejects — it resolves an outcome — so any
 * caller that ignores the result silently swallows role/offline/conflict/server
 * failures (the AQU-749 class of silent no-op). Callers that write on a user's
 * behalf should surface `describePatchFailure(outcome)` instead of dropping it.
 */
export function describePatchFailure(outcome: PatchOutcome): string | null {
  switch (outcome.kind) {
    case "ok":
      return null
    case "blocked":
      return outcome.reason === "offline"
        ? "You're offline — reconnect to save term base changes."
        : "You need the Maintainer role or higher to change the term base."
    case "conflict":
      return "The term base was changed elsewhere. Re-open the concept and try again."
    case "error":
      return `Saving the term base failed: ${outcome.message}`
  }
}

export interface UseProjectSettings {
  /** Merged view: server values overlay local IDB values for keys the
   *  server has set. Always defined (may be empty). */
  settings: ProjectWideSettings
  /** Server version of the settings row. null = never fetched yet. */
  version: number | null
  /** "When was this last edited and by whom" — null if no server row yet. */
  updatedBy: ProjectSettingsEditor
  updatedAt: string | null
  /** True after the first GET resolves (success OR network failure). */
  hasFetched: boolean
  /** The project the last server answer was for (null before one). After a move
   *  to another project, `hasFetched` and the values are still the previous
   *  project's until this changes. */
  fetchedProjectId: string | null
  /**
   * AQU-1083: the org default this project inherits when it has no
   * `countStructuralCells` of its own. Null when the project has no org, or
   * before the first response that carries it — read it as
   * `settings.countStructuralCells ?? orgCountStructuralCells ?? true`.
   */
  orgCountStructuralCells: boolean | null
  /**
   * AQU-1771: the org's validation defaults this project inherits when it has
   * no `validationCount` / `validationCountAudio` of its own. Null when the
   * org set none, or before the first response that carries them.
   */
  orgValidationCount: number | null
  orgValidationCountAudio: number | null
  /**
   * AQU-1768: the org's media defaults this project follows for any of those
   * keys it does not set itself. Empty when the org set none, or before the
   * first response that carries them.
   */
  orgMediaDefaults: MediaDefaults
  /**
   * AQU-2647: the org's source-text floor. Null when the org set none, or
   * before the first response that carries it; then the floor is Maintainer.
   */
  orgSourceTextFloor: SourceTextTier | null
  /** AQU-2342: the legacy agent brief text from the same response ("" when
   *  none, or once the project stored its own instructions). */
  legacyProjectBriefText: string
  /**
   * AQU-1771: the org policy this project's surfaces apply, and the
   * visibility floors it enforces, from the same response. Null before the
   * first response that carries them, and on a server that predates them —
   * read both through `resolveProjectPolicy` (src/lib/sync/project-org-policy.ts).
   */
  orgPolicy: ProjectOrgPolicy | null
  visibilityFloors: ProjectVisibilityFloors | null
  /** AQU-2305: the import floor this project enforces, split org / own /
   *  effective. Null until a response carries it (and on a server that
   *  predates it), where `resolveProjectPolicy` derives the same split. */
  importFloor: VisibilityFloorView | null
  /** AQU-1418: the project's lane rows from the last settings response.
   *  Null before the first response that carries them, and on a server
   *  that predates lane rows. */
  lanes: ProjectLaneView[] | null
  isOnline: boolean
  canEdit: boolean
  reasonCannotEdit: CannotEditReason
  /** AQU-1086: whether the caller may edit the project-language keys
   *  (`sourceLanguage`, `targetLanguage`, `targetLanes`, `archivedLanes`).
   *  Same as {@link canEdit} unless the org lowered `languageEditMinRole`
   *  below MAINTAINER, in which case a project lead gets the language fields
   *  while the rest of the form stays locked. */
  canEditLanguages: boolean
  reasonCannotEditLanguages: CannotEditReason
  /** AQU-1912: whether the caller may change `countStructuralCells` — project
   *  lead and up, the same floor `patch` and the server apply to a patch that
   *  touches only that key (AQU-1083). The hook-wide {@link canEdit} is
   *  maintainer, which left the control locked for the role it was built for. */
  canEditCountStructural: boolean
  reasonCannotEditCountStructural: CannotEditReason
  /** The effective language floor used by {@link canEditLanguages} — for the
   *  lock hint, which must name the role the user actually needs rather than
   *  a hardcoded "Maintainer" (AQU-427 convention). */
  languageEditFloor: number
  /** True when the last save returned a 409 conflict. The user's pending edits
   *  were snapped to the server winner; the UI should show a visible notice.
   *  SWARM-TODO: preserve pending form values across a conflict instead of
   *  discarding them (requires lifting draft state into the hook or passing
   *  pending values back via the conflict payload). */
  conflict: boolean
  /** Call to dismiss the conflict notice after the user has acknowledged it. */
  dismissConflict: () => void
  /** Force a re-GET. */
  refresh: () => Promise<ProjectSettingsResponse | null>
  /**
   * AQU-1816: re-read after a write that went AROUND `patch` — the lane-row
   * endpoints (create / rename / archive). `patch` tells every other settings
   * consumer in this tab that the row moved; those writes never did, so the
   * page behind the settings modal (overview, workspace) kept its old lanes
   * until a reload. Broadcasts with this instance's origin — the writer
   * re-reads through the returned refresh, not the event — then re-GETs.
   */
  refreshAfterWrite: () => Promise<ProjectSettingsResponse | null>
  /** Apply a partial settings update. Optimistic local update, server PATCH,
   *  conflict-snap on 409, returns outcome. Blocked when offline or below
   *  MAINTAINER (600) — except a terminology-only patch, gated by the org's
   *  `termbaseEditMinRole` floor (AQU-822), and an autopilotEnabled-only
   *  patch, gated by PROJECT_LEAD (AQU-1246). Server-forbidden writes are
   *  surfaced as blocked and the optimistic overlay is rolled back — no silent
   *  local divergence. */
  patch: (partial: ProjectWideSettings, opts?: PatchOptions) => Promise<PatchOutcome>
}

/**
 * AQU-2262: what a one-setting write (Project settings save as you change
 * them) tells the patch besides the new values.
 */
export interface PatchOptions {
  /**
   * The value of each setting (or one field of an object setting) as the
   * person saw it when they changed it. The write is refused — a conflict,
   * with the server's row — when the server holds something else there by
   * the time it goes: someone else changed that same setting first, and
   * their change is kept. Settings not named here are never compared, so a
   * change to one setting goes ahead over someone's change to another.
   */
  expect?: SettingExpectation[]
  /** Keys whose object value is merged into the server's object (one field
   *  of the drafting settings) rather than replacing it. */
  mergeKeys?: string[]
  /**
   * AQU-2940: for a patch of `ttsSettings` alone, the edit as ops ("put this
   * voice", "cast this line"). They are sent instead of the whole value, so
   * the server writes only what the edit names. The patch's own value is
   * still what is shown while the write is on its way, and it is what gets
   * saved, whole, when the server cannot take ops.
   */
  ttsOps?: readonly TtsOp[]
}

export interface SettingExpectation {
  key: string
  field?: string
  value: unknown
}

const sameSettingValue = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The first expectation the settings no longer meet, if any. */
export function unmetExpectation(
  settings: ProjectWideSettings | undefined,
  expect: readonly SettingExpectation[] | undefined,
): SettingExpectation | null {
  for (const e of expect ?? []) {
    if (!sameSettingValue(readSettingAt(settings, e.key, e.field), e.value)) return e
  }
  return null
}

/**
 * AQU-2940: send one voice or cast edit as ops, and work out the settings row
 * the server now holds without reading it back.
 *
 * `held` is the row this client last saw. Each accepted request reports the
 * version it left; when that is the one after `held`, nobody else wrote in
 * between and applying the same ops to `held` gives the server's row. When it
 * is not, the row is read once. That read is the only time a voice edit costs
 * more than its own ops.
 *
 * Null when the server cannot take ops at all: the caller saves the whole
 * value, as every client did before.
 */
async function sendTtsOps(
  jwt: string,
  projectId: string,
  ops: readonly TtsOp[],
  held: ProjectSettingsResponse | null,
  partial: ProjectWideSettings,
): Promise<PatchResult | null> {
  let row = held
  let inStep = held != null
  let version = held?.version ?? 0
  for (let at = 0; at < ops.length; at += MAX_TTS_OPS_PER_REQUEST) {
    const chunk = ops.slice(at, at + MAX_TTS_OPS_PER_REQUEST)
    const res = await postProjectTtsOps(jwt, projectId, chunk)
    if (res.kind === "unsupported") {
      if (at === 0) return null
      return { kind: "error", status: 501, message: "voice edits were only partly saved" }
    }
    if (res.kind !== "ok") return res
    if (row && inStep && res.version === row.version + (res.changed ? 1 : 0)) {
      row = {
        ...row,
        version: res.version,
        settings: {
          ...row.settings,
          ttsSettings: applyTtsOps(row.settings.ttsSettings, chunk) as ProjectWideSettings["ttsSettings"],
        },
      }
    } else {
      inStep = false
    }
    version = res.version
  }
  if (row && inStep) return { kind: "ok", value: row }
  const probe = await fetchProjectSettingsResult(jwt, projectId)
  if (probe.ok && probe.value) return { kind: "ok", value: probe.value }
  // The write is stored; only the read-back failed. Show the value that was
  // saved. The next focus or reconnect read brings the rest of the row.
  return {
    kind: "ok",
    value: {
      version,
      updatedAt: held?.updatedAt ?? new Date().toISOString(),
      updatedBy: held?.updatedBy ?? null,
      settings: { ...(held?.settings ?? {}), ...partial },
    },
  }
}

/** `partial` laid over `base`, merging the objects under `mergeKeys`. */
export function applySettingsPatch(
  base: ProjectWideSettings | undefined,
  partial: ProjectWideSettings,
  mergeKeys: readonly string[] | undefined,
): ProjectWideSettings {
  const next: Record<string, unknown> = { ...(base ?? {}), ...partial }
  for (const key of mergeKeys ?? []) {
    const add = (partial as Record<string, unknown>)[key]
    if (!add || typeof add !== "object") continue
    const had = (base as Record<string, unknown> | undefined)?.[key]
    const merged: Record<string, unknown> = { ...(had && typeof had === "object" ? (had as Record<string, unknown>) : {}), ...(add as Record<string, unknown>) }
    // An undefined field means "unset": leave it out rather than send it.
    for (const [field, value] of Object.entries(merged)) if (value === undefined) delete merged[field]
    next[key] = merged
  }
  return next as ProjectWideSettings
}

export interface UseProjectSettingsOptions {
  /**
   * AQU-822: the org's effective termbase-edit floor for this project
   * (`ProjectRecord.termbaseEditMinRole`, resolved server-side). Applies only
   * to terminology-only patches; every other key keeps the MAINTAINER floor.
   * Omitted ⇒ the PROJECT_LEAD default.
   */
  termbaseEditMinRole?: number | null
  /**
   * AQU-1086: the org's effective language-edit floor for this project
   * (`ProjectRecord.languageEditMinRole`, resolved server-side). Applies only
   * to language-only patches; every other key keeps the MAINTAINER floor.
   * Omitted ⇒ the MAINTAINER default (today's behaviour).
   */
  languageEditMinRole?: number | null
  /**
   * AQU-1274: role context stamped onto the `project settings hydrated`
   * PostHog event. A hidden panel is indistinguishable from a broken one in
   * telemetry unless the event says which role the viewer actually resolved
   * to and which grant path produced it — diagnosing the Biblica ETT report
   * took a screenshot hunt for exactly this reason. Optional: callers that
   * don't have the role context omit it and the properties are absent.
   */
  roleTelemetry?: {
    /** The viewer's `org_members` role level, or null if not an org member. */
    orgRole: number | null
    /** The resolved (max-wins) role level on this project. */
    resolvedRole: number | null
    /** Which grant path won: override | group | org | creator | platform. */
    resolvedFrom: string | null
  }
}

function settingsValueEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a == null || b == null) return a == null && b == null
  if (typeof a !== "object" || typeof b !== "object") return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function projectWideSettingsEqual(a: ProjectWideSettings, b: ProjectWideSettings): boolean {
  if (a === b) return true
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof ProjectWideSettings)[])
  for (const key of keys) {
    if (!settingsValueEqual(a[key], b[key])) return false
  }
  return true
}

function mergeProjectWideSettings(local: ProjectWideSettings, server: ProjectWideSettings): ProjectWideSettings {
  if (Object.keys(server).length === 0) return local
  let changed = false
  for (const key of Object.keys(server) as (keyof ProjectWideSettings)[]) {
    if (!settingsValueEqual(local[key], server[key])) {
      changed = true
      break
    }
  }
  return changed ? { ...local, ...server } : local
}

// useOnline moved to @/hooks/useOnline (2026-08-05) — shared with the
// recording modal's offline gate.

function localSettingsFrom(
  record: Awaited<ReturnType<typeof getProject>>,
): ProjectWideSettings {
  if (!record) return {}
  const out: ProjectWideSettings = {}
  if (record.sourceLanguage != null) out.sourceLanguage = record.sourceLanguage
  if (record.targetLanguage != null) out.targetLanguage = record.targetLanguage
  if (record.completionSettings?.systemPrompt != null)
    out.systemPrompt = record.completionSettings.systemPrompt
  if (record.rules != null) out.rules = record.rules
  if (record.rulePenalties != null) out.rulePenalties = record.rulePenalties
  if (record.algorithmicChecks != null) out.algorithmicChecks = record.algorithmicChecks
  if (record.algorithmicChecksByLane != null)
    out.algorithmicChecksByLane = record.algorithmicChecksByLane
  if (record.validationCount != null) out.validationCount = record.validationCount
  if (record.validationCountAudio != null)
    out.validationCountAudio = record.validationCountAudio
  // AQU-1083. `!= null` rather than a truthiness test: `false` is a real
  // answer here — it is the whole point of the setting — and absent means
  // "inherit the org", which must stay absent rather than become `false`.
  if (record.countStructuralCells != null)
    out.countStructuralCells = record.countStructuralCells
  if (record.validationRoleFloor != null) out.validationRoleFloor = record.validationRoleFloor
  if (record.validationNamedUsers != null) out.validationNamedUsers = record.validationNamedUsers
  if (record.allowSelfValidation != null) out.allowSelfValidation = record.allowSelfValidation
  if (record.ttsSettings != null) {
    const { apiKey, ...ttsRest } = record.ttsSettings
    void apiKey
    out.ttsSettings = ttsRest
  }
  if (record.terminology != null) out.terminology = record.terminology
  if (record.translationInstructions != null)
    out.translationInstructions = record.translationInstructions
  if (record.livingMemoryEntries != null) out.livingMemoryEntries = record.livingMemoryEntries
  if (record.translationBrief != null) out.translationBrief = record.translationBrief
  if (record.draftContext != null) out.draftContext = record.draftContext
  return out
}

export function useProjectSettings(
  projectId: string | null,
  roleLevel: number | null,
  options?: UseProjectSettingsOptions,
): UseProjectSettings {
  const analytics = useAccountAnalytics()
  // AQU-2654: the analytics scope is a new object every time the account's
  // analytics generation moves, and it moves on every return to the tab
  // (suspended while hidden, re-verified on return). As a dependency of
  // `refresh` it gave `refresh` a new identity each time, which re-ran the
  // hydration effect below and re-sent the settings GET, once per generation
  // bump per mounted instance: 8 to 13 GETs for one return. Callbacks read the
  // scope through this ref when they START, so a response that outlives an
  // account switch is still dropped by the scope it started under.
  const analyticsRef = useRef(analytics)
  useEffect(() => {
    analyticsRef.current = analytics
  }, [analytics])
  const termbaseEditMinRole = options?.termbaseEditMinRole
  const languageEditMinRole = options?.languageEditMinRole
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const isOnline = useOnline()
  const t = useT()

  const [server, setServer] = useState<ProjectSettingsResponse | null>(null)
  const [local, setLocal] = useState<ProjectWideSettings>({})
  const [hasFetched, setHasFetched] = useState(false)
  const [fetchedProjectId, setFetchedProjectId] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  // Writes that have been asked for and not yet answered, oldest first. They
  // are laid over whatever was last read, so a change shows the moment it is
  // made and keeps showing until its own answer arrives: a read that started
  // before the write and lands during it cannot put the old value back.
  const [pendingWrites, setPendingWrites] = useState<readonly PendingSettingsWrite[]>([])
  const dismissConflict = useCallback(() => setConflict(false), [])

  // aliveRef tracks component liveness for long-running callbacks that start
  // *outside* of an effect (e.g. the write-path patch() and refresh() called
  // imperatively by callers). It is NOT used to guard the initial-fetch effect
  // — that effect uses a per-invocation `let alive` local so StrictMode's
  // mount→cleanup→remount cycle cannot poison the surviving mount.
  const aliveRef = useRef(true)
  useEffect(
    () => () => {
      aliveRef.current = false
    },
    [],
  )

  // AQU-1470: count this instance toward the project's open so the hydration
  // event fires once per open, not once per instance or refetch. Declared
  // before the fetch effect so the open exists when the first GET resolves.
  useEffect(() => {
    if (!projectId) return
    return retainProjectOpen(projectId)
  }, [projectId])

  // AQU-979: stable per-instance id so this hook can ignore the settings-updated
  // event it broadcast itself (it already holds the authoritative response).
  const instanceIdRef = useRef<string>("")
  if (!instanceIdRef.current) instanceIdRef.current = `ps-${++settingsInstanceSeq}`

  // All server-side writes (the one-shot migration + every user `patch`) go
  // through this promise chain. Without it, the migration's PATCH and a fast
  // user blur both hit the server with `ifMatchVersion=0` against a fresh
  // settings row — one wins and the other 409s. Serializing means the second
  // write reads the just-bumped `server.version`, so its `ifMatchVersion`
  // matches and the user's edit lands without a console error.
  const writeChainRef = useRef<Promise<unknown>>(Promise.resolve())
  const runSerialized = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = writeChainRef.current.then(fn, fn)
    writeChainRef.current = next.catch(() => {})
    return next
  }, [])

  // Live ref to the latest server snapshot so serialized writers see the
  // version bumped by the writer ahead of them in the queue. MUST stay in
  // lockstep with `setServer` calls — a useEffect mirror is too late, because
  // the next queued PATCH runs in the same microtask the previous one
  // resolves, well before React commits and runs the effect.
  const serverRef = useRef<ProjectSettingsResponse | null>(null)
  // AQU-1083: the org default, held apart from the snapshot above because not
  // every snapshot carries it — the optimistic one built during a patch has no
  // server response behind it, and a server that predates the field omits it.
  // Either would otherwise blank the org default for a moment and flip the
  // project control's meaning while a save was in flight.
  const [orgCountStructuralCells, setOrgCountStructuralCells] = useState<boolean | null>(null)
  const [orgValidationCount, setOrgValidationCount] = useState<number | null>(null)
  const [orgValidationCountAudio, setOrgValidationCountAudio] = useState<number | null>(null)
  const [orgPolicy, setOrgPolicy] = useState<ProjectOrgPolicy | null>(null)
  const [visibilityFloors, setVisibilityFloors] = useState<ProjectVisibilityFloors | null>(null)
  const [importFloor, setImportFloor] = useState<VisibilityFloorView | null>(null)
  const [orgMediaDefaults, setOrgMediaDefaults] = useState<MediaDefaults>(EMPTY_MEDIA_DEFAULTS)
  const [orgSourceTextFloor, setOrgSourceTextFloor] = useState<SourceTextTier | null>(null)
  const [legacyProjectBriefText, setLegacyProjectBriefText] = useState("")
  const [lanes, setLanes] = useState<ProjectLaneView[] | null>(null)
  const writeServer = useCallback((next: ProjectSettingsResponse | null) => {
    serverRef.current = next
    setServer(next)
    if (next?.orgCountStructuralCells !== undefined) {
      setOrgCountStructuralCells(next.orgCountStructuralCells)
    }
    if (next?.orgValidationCount !== undefined) setOrgValidationCount(next.orgValidationCount)
    if (next?.orgValidationCountAudio !== undefined) setOrgValidationCountAudio(next.orgValidationCountAudio)
    if (next?.orgPolicy !== undefined) setOrgPolicy(next.orgPolicy)
    if (next?.visibilityFloors !== undefined) setVisibilityFloors(next.visibilityFloors)
    if (next?.importFloor !== undefined) setImportFloor(next.importFloor)
    if (next?.orgMediaDefaults !== undefined) setOrgMediaDefaults(next.orgMediaDefaults)
    if (next?.orgSourceTextFloor !== undefined) setOrgSourceTextFloor(next.orgSourceTextFloor)
    if (next?.legacyProjectBriefText !== undefined) setLegacyProjectBriefText(next.legacyProjectBriefText)
    if (next?.lanes !== undefined) setLanes(next.lanes)
  }, [])
  // A response the server actually returned (never an optimistic guess): also
  // kept as the desktop's offline copy, so a cold offline open sees the
  // settings as they were last saved, not as they were last fetched.
  const writeServerConfirmed = useCallback((next: ProjectSettingsResponse | null) => {
    writeServer(next)
    if (projectId && jwt && next) rememberProjectSettingsOffline(projectId, jwt, next)
  }, [projectId, jwt, writeServer])

  // Keep a ref so refresh's identity is stable across connectivity changes.
  const isOnlineRef = useRef(isOnline)
  useEffect(() => {
    isOnlineRef.current = isOnline
  }, [isOnline])

  // AQU-1274: read through a ref so role context stamped on the hydration
  // event never becomes a refresh() dependency — the role resolves on its own
  // schedule and must not re-trigger the settings fetch (or re-fire the event).
  const roleTelemetryRef = useRef(options?.roleTelemetry)
  useEffect(() => {
    roleTelemetryRef.current = options?.roleTelemetry
  }, [options?.roleTelemetry])

  // React StrictMode invokes the initial hydration effect twice, and settings
  // can also be requested by more than one effect during a fast route change.
  // Keep one request per mounted consumer in flight and let every caller await
  // the same result instead of stacking identical GETs.
  const refreshInFlightRef = useRef<Promise<ProjectSettingsResponse | null> | null>(null)
  // Which (identity, project) the snapshot in `serverRef` was read for, once a
  // server answer has been applied. The hook keeps its state across a change
  // of `projectId`, so "already holds this answer" is only true per key.
  const appliedReadKeyRef = useRef<string | null>(null)
  // Desktop, server unreachable: hydrate from the downloaded project's last
  // settings response so the editor gets its lane rows and allows edits. Never
  // marks hasFetched — anything that fails closed on it stays closed.
  const hydrateFromOfflineCopy = useCallback(async () => {
    if (!projectId || !jwt || serverRef.current) return
    let cached = await readOfflineProjectSettings(projectId, jwt)
    // The read gives up on a store that is slow to open (e.g. rebuilding after
    // an update); read once more when it has opened rather than leave the
    // editor without lane rows.
    if (!cached && (await whenOfflineStoreOpen()) && aliveRef.current && !serverRef.current) {
      cached = await readOfflineProjectSettings(projectId, jwt)
    }
    if (cached && aliveRef.current && !serverRef.current) writeServer(cached)
  }, [projectId, jwt, writeServer])

  // AQU-2654: the read itself is shared by every mounted instance; the modes
  // and what each may be answered with are in project-settings-shared-read.ts.
  const read = useCallback(async (mode: ProjectSettingsReadMode): Promise<ProjectSettingsResponse | null> => {
    if (!projectId || !jwt) return null
    if (!isOnlineRef.current) {
      void hydrateFromOfflineCopy()
      return null
    }
    // A read that follows a write must not be answered by this instance's own
    // older request: that one may hold the row from before the write.
    if (mode !== "afterWrite" && refreshInFlightRef.current) return refreshInFlightRef.current

    const analyticsAtStart = analyticsRef.current
    const request = (async (): Promise<ProjectSettingsResponse | null> => {
      const out = await readProjectSettingsShared(jwt, projectId, mode)
      // Guard against post-unmount state updates. aliveRef is only set false on
      // final unmount; explicit refresh() calls from still-mounted consumers
      // should always land (aliveRef.current will be true for them).
      if (!aliveRef.current) return null
      if (!out.ok) {
        // FAIL CLOSED: the GET failed (network / 401 / 5xx) — the settings state
        // is UNKNOWN, not "empty". Do NOT mark hasFetched (consumers like the DCS
        // source lockdown treat un-fetched as locked), and do NOT clobber a
        // previously fetched server snapshot with null. The existing focus /
        // online / settings-updated revalidation paths retry the GET.
        if (out.status === 0) void hydrateFromOfflineCopy()
        return null
      }
      const got = out.value
      // A revalidation that returns what this instance already applied changes
      // nothing: no state is set (an equal-by-content new object would re-render
      // every consumer), and the IDB mirror below already holds these values.
      const readKey = `${jwt}\n${projectId}`
      if (appliedReadKeyRef.current === readKey && sameProjectSettingsResponse(serverRef.current, got)) {
        return serverRef.current
      }
      // An answer older than the row this instance already holds (a read that
      // started before a write and landed after it) would put the old values
      // back until the next read. The version only ever counts up.
      const held = serverRef.current
      if (appliedReadKeyRef.current === readKey && got && held && got.version < held.version) {
        return held
      }
      writeServerConfirmed(got)
      appliedReadKeyRef.current = readKey
      setHasFetched(true)
      setFetchedProjectId(projectId)
      const withinMs = got ? claimHydrationReport(projectId) : null
      if (got && withinMs !== null) {
        analyticsAtStart.capture("project settings hydrated", {
          project_id: projectId,
          within_ms: withinMs,
          has_server_row: got.version > 0,
          // AQU-1274 — see UseProjectSettingsOptions.roleTelemetry.
          ...(roleTelemetryRef.current
            ? {
                org_role: roleTelemetryRef.current.orgRole,
                resolved_role: roleTelemetryRef.current.resolvedRole,
                resolved_from: roleTelemetryRef.current.resolvedFrom,
              }
            : {}),
        })
      }
      if (got && got.version > 0) {
        try {
          await patchProject(projectId, (existing) => ({
            ...existing,
            ...(got.settings.sourceLanguage != null
              ? { sourceLanguage: got.settings.sourceLanguage }
              : {}),
            ...(got.settings.targetLanguage != null
              ? { targetLanguage: got.settings.targetLanguage }
              : {}),
            ...(got.settings.systemPrompt != null
              ? {
                  completionSettings: {
                    // A project that has never had AI settings written has no
                    // `completionSettings` at all, and the server sends only
                    // `systemPrompt`, so the merged object is deliberately partial
                    // until the settings editor fills the required keys in. The
                    // assertion names that gap instead of erasing the whole shape.
                    ...((existing.completionSettings ?? {}) as CompletionSettings),
                    systemPrompt: got.settings.systemPrompt,
                  },
                }
              : {}),
            ...(got.settings.rules != null ? { rules: got.settings.rules } : {}),
            ...(got.settings.rulePenalties != null
              ? { rulePenalties: got.settings.rulePenalties }
              : {}),
            ...(got.settings.algorithmicChecks != null
              ? { algorithmicChecks: got.settings.algorithmicChecks }
              : {}),
            ...(got.settings.algorithmicChecksByLane != null
              ? { algorithmicChecksByLane: got.settings.algorithmicChecksByLane }
              : {}),
            ...(got.settings.validationCount != null
              ? { validationCount: got.settings.validationCount }
              : {}),
            ...(got.settings.validationCountAudio != null
              ? { validationCountAudio: got.settings.validationCountAudio }
              : {}),
            ...(got.settings.countStructuralCells != null
              ? { countStructuralCells: got.settings.countStructuralCells }
              : {}),
            ...(got.settings.terminology != null
              ? { terminology: got.settings.terminology }
              : {}),
            ...(got.settings.translationInstructions != null
              ? { translationInstructions: got.settings.translationInstructions }
              : {}),
            ...(got.settings.livingMemoryEntries != null
              ? { livingMemoryEntries: got.settings.livingMemoryEntries }
              : {}),
            ...(got.settings.translationBrief != null
              ? { translationBrief: got.settings.translationBrief }
              : {}),
          }))
        } catch (err) {
          console.warn("[useProjectSettings] failed to mirror settings to IDB", err)
        }
      }
      return got
    })()
    refreshInFlightRef.current = request
    try {
      return await request
    } finally {
      if (refreshInFlightRef.current === request) refreshInFlightRef.current = null
    }
  }, [projectId, jwt, hydrateFromOfflineCopy, writeServerConfirmed])

  // What callers get: a read that follows something they know changed.
  const refresh = useCallback(() => read("afterWrite"), [read])
  const hydrate = useCallback(() => read("mount"), [read])
  const revalidate = useCallback(() => read("revalidate"), [read])

  // AQU-1816: what a writer that bypasses `patch` calls instead of a bare
  // `refresh()`. The broadcast reaches the sibling instances (and the overview's
  // portfolio row); the origin keeps this instance from answering its own
  // event, since the refresh below already re-reads it.
  const refreshAfterWrite = useCallback(async (): Promise<ProjectSettingsResponse | null> => {
    if (projectId) {
      broadcastProjectSettingsUpdated({ projectId, origin: instanceIdRef.current })
    }
    return refresh()
  }, [projectId, refresh])

  // Hydrate local cache and server state in parallel on projectId change. The
  // server snapshot overlays local values, so their completion order is safe;
  // serializing these reads only made route-modals wait on IDB before the
  // authoritative request could even start.
  //
  // IMPORTANT: we use a per-invocation `alive` local (not `aliveRef`) to guard
  // state updates. Under React StrictMode the effect runs twice:
  //   mount → cleanup (sets aliveRef.current=false) → remount
  // If we used `aliveRef` here, the surviving remount's async callbacks would
  // see aliveRef.current===false and silently drop the fetched settings, leaving
  // server===null and hasFetched===false forever (BUG-TERM-1).
  // The per-invocation local is flipped only in THIS closure's cleanup, so each
  // effect run has its own independent alive flag. aliveRef is reserved for
  // post-unmount guards on imperatively-called refresh()/patch().
  useEffect(() => {
    if (!projectId) return
    let alive = true
    // Reset aliveRef so that refresh() (which uses aliveRef for its own
    // post-unmount guard) works correctly on the surviving mount after StrictMode
    // runs the cleanup on the first mount.
    aliveRef.current = true

    void hydrate()
    void getProject(projectId)
      .then((rec) => {
        if (!alive) return
        const nextLocal = localSettingsFrom(rec)
        setLocal((prev) => projectWideSettingsEqual(prev, nextLocal) ? prev : nextLocal)
      })
      .catch((err) => {
        if (!alive) return
        console.warn("[useProjectSettings] failed to read local IDB cache", err)
        // Continue with empty local; the parallel refresh still supplies server values.
      })
    return () => {
      alive = false
    }
  }, [projectId, hydrate])

  // Re-fetch only when transitioning offline -> online. Calling refresh on an
  // initially-online mount duplicates the parallel initial request above.
  const previousOnlineRef = useRef(isOnline)
  useEffect(() => {
    const wasOnline = previousOnlineRef.current
    previousOnlineRef.current = isOnline
    if (!wasOnline && isOnline && projectId && jwt) void revalidate()
  }, [isOnline, projectId, jwt, revalidate])

  // Project settings are written by identity, while the editor's live channel
  // is the project Durable Object. Two producers feed this listener:
  //   - ProjectWorkspace relays the additive DO frame (a REMOTE writer), and
  //   - AQU-979: `patch` below broadcasts locally the moment a write lands, so
  //     sibling instances in this tab (the settings route-modal vs. the
  //     workspace underneath it) converge without waiting on the best-effort
  //     server notify — or on a manual page reload.
  // Either way every mounted settings consumer converges without polling.
  useEffect(() => {
    if (!projectId || typeof window === "undefined") return
    const onSettingsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<ProjectSettingsUpdatedDetail>).detail
      if (detail?.projectId !== projectId) return
      // Our own write — `patch` already committed the authoritative response to
      // `serverRef`/`server`, so a re-GET would only cost a round-trip.
      if (detail.origin && detail.origin === instanceIdRef.current) return
      // The relayed frame for a write this instance made itself (or has already
      // read): it holds that version, so there is nothing newer to fetch.
      const held = serverRef.current
      if (detail.version != null && held && appliedReadKeyRef.current && detail.version <= held.version) return
      void refresh()
    }
    window.addEventListener(PROJECT_SETTINGS_UPDATED_EVENT, onSettingsUpdated)
    return () => window.removeEventListener(PROJECT_SETTINGS_UPDATED_EVENT, onSettingsUpdated)
  }, [projectId, refresh])

  // Re-fetch on tab focus / visibility regain (AQU-349). Validation-policy
  // settings (validationCount, validationRoleFloor, …) are PATCHed through the
  // auth-worker REST API, NOT the sync event log — so no WS `event.applied`
  // frame ever notifies a connected client that another maintainer changed
  // them. Without this, an already-open workspace keeps a STALE threshold until
  // a full page reload: a cell with 1 validation still renders "1/3 confirmed"
  // after the owner lowered the requirement to 1. `refresh()` re-GETs the
  // server row; the fresh validationCount overlays onto the ProjectRecord
  // (useProject) and useCells' threshold effect re-derives the badge. Mirrors
  // useCells' "refetch on focus is the cheap drift mitigation" for settings.
  useEffect(() => {
    if (!projectId || !jwt) return
    return subscribeWindowRegainedFocus(() => { void revalidate() })
  }, [projectId, jwt, revalidate])

  // Server values overlay local for keys the server has set (non-empty row).
  const settings: ProjectWideSettings = useMemo(
    () => withPendingWrites(
      server && server.version > 0
        ? mergeProjectWideSettings(local, server.settings)
        : local,
      pendingWrites,
    ),
    [local, server, pendingWrites],
  )

  const canEdit = isOnline && roleLevel != null && roleLevel >= SETTINGS_EDIT_ROLE_FLOOR
  const reasonCannotEdit: CannotEditReason = canEdit
    ? null
    : !isOnline
      ? "offline"
      : "role"

  // AQU-1086: the language keys carry their own (org-configurable) floor, so
  // the Project Info language fields and the Languages card gate on this
  // rather than on the hook-wide `canEdit`. Unsynced projects (roleLevel ==
  // null) keep the existing unrestricted local-edit path — see patch().
  const languageEditFloor = resolveLanguageEditFloor(languageEditMinRole)
  const canEditLanguages =
    isOnline && roleLevel != null && roleLevel >= languageEditFloor
  const reasonCannotEditLanguages: CannotEditReason = canEditLanguages
    ? null
    : !isOnline
      ? "offline"
      : "role"

  // AQU-1912: the headings switch has its own project-lead floor (the
  // countStructuralCells-only carve-out in patch() below and on the server),
  // so it gates on this rather than the hook-wide maintainer `canEdit`.
  const canEditCountStructural =
    isOnline && roleLevel != null && roleLevel >= ROLE.PROJECT_LEAD
  const reasonCannotEditCountStructural: CannotEditReason = canEditCountStructural
    ? null
    : !isOnline
      ? "offline"
      : "role"

  // One-shot migration: push local IDB values to the server when the server
  // row is empty (version 0) and the caller has PROJECT_LEAD+ authority.
  // This handles projects created locally before cloud settings existed.
  const migrationFiredRef = useRef(false)
  useEffect(() => {
    if (migrationFiredRef.current) return
    if (!hasFetched) return
    if (!server || server.version !== 0) return
    if (!canEdit) return
    if (!projectId || !jwt) return
    // Treat local as empty if every value is an empty string / falsy primitive.
    if (!Object.values(local).some((v) => v !== "" && v != null)) return

    // Claim the flag before the await so a re-render during the network call
    // cannot double-fire within this hook instance.
    migrationFiredRef.current = true
    const analyticsAtStart = analyticsRef.current
    void (async () => {
      const baseVersion = serverRef.current?.version ?? 0
      const out = await runSerialized(() =>
        patchProjectSettings(jwt, projectId, local, baseVersion),
      )
      if (!aliveRef.current) return
      const nonEmptyCount = Object.values(local).filter((v) => v !== "" && v != null).length
      if (out.kind === "ok") {
        writeServerConfirmed(out.value)
        analyticsAtStart.capture("project settings migrated", {
          project_id: projectId,
          fields_count: nonEmptyCount,
        })
      } else if (out.kind === "conflict") {
        writeServerConfirmed(out.latest)
        analyticsAtStart.capture("project settings migration conflict", {
          project_id: projectId,
          fields_count: nonEmptyCount,
        })
      }
      // forbidden / error: leave server at version 0; display is still backed
      // by local cache. A fresh hook instance will retry on next mount.
    })()
  }, [hasFetched, server, canEdit, local, jwt, projectId, writeServerConfirmed])

  // AQU-2259: upload this browser's old drafting settings once, when the team
  // has none yet (src/hooks/useDraftingSettingsUpload.ts).
  const onDraftingUploadResponse = useCallback((response: ProjectSettingsResponse, wrote: boolean) => {
    if (!aliveRef.current || !projectId) return
    writeServerConfirmed(response)
    broadcastProjectSettingsUpdated({
      projectId,
      version: response.version,
      origin: instanceIdRef.current,
    })
    if (wrote) analyticsRef.current.capture("project drafting settings uploaded", { project_id: projectId })
  }, [projectId, writeServerConfirmed])
  useDraftingSettingsUpload({
    projectId,
    jwt,
    canEdit,
    hasFetched,
    server,
    runSerialized,
    onServerResponse: onDraftingUploadResponse,
  })

  const patch = useCallback(async (partial: ProjectWideSettings, opts?: PatchOptions): Promise<PatchOutcome> => {
    const analytics = analyticsRef.current
    const mergeKeys = opts?.mergeKeys
    const over = (base: ProjectWideSettings | undefined) => applySettingsPatch(base, partial, mergeKeys)
    // Gate logic for local apply vs. server write:
    //
    // 1. No jwt or no projectId → error immediately (no session/project).
    // 2. Offline → apply locally (preserve work, server reconciles on reconnect).
    // 3. roleLevel === null → unsynced project (server has no record of this
    //    project); apply locally only, no server roundtrip. Same as original.
    // 4. roleLevel < the floor required for THIS patch → synced project, below
    //    floor. DO NOT apply locally — this was the root cause of AQU-255
    //    silent divergence. The server would reject, leaving stale IDB data
    //    the user can't clear.
    // 5. roleLevel >= that floor → optimistic local apply happens *after*
    //    this block, just before the serialized server write.
    //
    // AQU-822 / AQU-1086 / AQU-1246 / AQU-1408: the required floor is
    // SETTINGS_EDIT_ROLE_FLOOR (maintainer) for every patch EXCEPT the
    // single-scope carve-outs — a terminology-only one (org's configured
    // termbaseEditMinRole), a countStructuralCells-only one (project_lead), a
    // language-only one (org's configured languageEditMinRole), an
    // autopilotEnabled-only one (project_lead), an alignmentSeeds-only one
    // (contributor), and a parallelBibleVersions-only one (project_lead). Deriving it per-patch (rather than loosening the
    // hook-wide floor) keeps the AQU-255 guarantee intact for all other keys.

    if (!projectId || !jwt) return { kind: "error", message: t("workspace.projectSettingsHook.noSessionError") }

    if (!isOnlineRef.current) {
      // Offline — apply locally so work isn't lost; server will reconcile on reconnect.
      setLocal((prev) => over(prev))
      void patchProject(projectId, (existing) => ({ ...existing, ...over(existing as ProjectWideSettings) })).catch((err) => {
        console.warn("[useProjectSettings] local IDB patch failed (offline)", err)
      })
      return { kind: "blocked", reason: "offline" }
    }

    if (roleLevel == null) {
      // Unsynced project — only local storage exists; no server to write to.
      setLocal((prev) => over(prev))
      void patchProject(projectId, (existing) => ({ ...existing, ...over(existing as ProjectWideSettings) })).catch((err) => {
        console.warn("[useProjectSettings] local IDB patch failed (unsynced)", err)
      })
      return { kind: "blocked", reason: "role" }
    }

    const requiredLevel =
      isTerminologyOnlyPatch(partial) ? resolveTermbaseEditFloor(termbaseEditMinRole)
      : isCountStructuralOnlyPatch(partial) ? ROLE.PROJECT_LEAD
      : isLanguageOnlyPatch(partial) ? languageEditFloor
      : isAutopilotOnlyPatch(partial) ? AUTOPILOT_EDIT_ROLE_FLOOR
      : isAlignmentSeedsOnlyPatch(partial) ? ALIGNMENT_SEEDS_EDIT_ROLE_FLOOR
      : isParallelBiblesOnlyPatch(partial) ? PARALLEL_BIBLES_EDIT_ROLE_FLOOR
      : isTtsSettingsOnlyPatch(partial) && serverRef.current?.settings.projectLeadsManageVoices === true
        ? ROLE.PROJECT_LEAD
      : SETTINGS_EDIT_ROLE_FLOOR
    if (roleLevel < requiredLevel) {
      // Synced project below floor — do NOT apply locally; the server will
      // reject and we'd silently diverge (the original AQU-255 bug).
      return { kind: "blocked", reason: "role" }
    }

    // Optimistic local apply for synced+online+authorized path. We apply here
    // (after the role guard) rather than before it so a below-floor user never
    // writes stale data to IDB on a synced project.
    setLocal((prev) => over(prev))
    // Shown from this moment until the write is answered (see `pendingWrites`).
    // Taken off in the same turn the answer is applied, so the value on screen
    // goes straight from "what I chose" to "what the server holds".
    const pendingId = ++pendingWriteSeq
    setPendingWrites((prev) => [...prev, { id: pendingId, partial, mergeKeys }])
    const settlePending = () => setPendingWrites((prev) => prev.filter((write) => write.id !== pendingId))
    void patchProject(projectId, (existing) => ({ ...existing, ...over(existing as ProjectWideSettings) })).catch((err) => {
      console.warn("[useProjectSettings] local IDB patch failed", err)
    })

    // Serialize the network write so it can't race the one-shot migration or a
    // prior user patch. Reading server state from the ref *inside* the
    // serialized callback means we always see the version bumped by the
    // writer ahead of us in the queue.
    const result: PatchResult = await runSerialized(async () => {
      // AQU-2940: a voice or cast edit goes as its ops when it can. Null means
      // the server cannot take them, and the whole-value save below runs.
      if (opts?.ttsOps && isTtsSettingsOnlyPatch(partial)) {
        const sent = await sendTtsOps(jwt, projectId, opts.ttsOps, serverRef.current, partial)
        if (sent) {
          if (sent.kind === "ok") writeServerConfirmed(sent.value)
          return sent
        }
      }
      // Fetch the latest server snapshot right before the write. This is the
      // belt-and-suspenders fix for the persistent 409s: even with our write
      // queue and live `serverRef`, the cached version can drift from the
      // real DB row (initial fetch hadn't landed, a previous tab wrote, an
      // earlier session's migration succeeded but its response was dropped,
      // etc.). One extra GET per save eliminates the whole class of bug.
      const probe = await fetchProjectSettingsResult(jwt, projectId)
      const fresh = (probe.ok ? probe.value : null) ?? serverRef.current
      // AQU-2262: someone else changed this same setting since the person
      // saw it. Their change stands; nothing is written.
      if (fresh && unmetExpectation(fresh.settings, opts?.expect)) {
        writeServerConfirmed(fresh)
        return { kind: "conflict", latest: fresh } satisfies PatchResult
      }
      const baseVersion = fresh?.version ?? 0
      const optimistic: ProjectSettingsResponse = {
        version: baseVersion,
        updatedAt: fresh?.updatedAt ?? new Date().toISOString(),
        updatedBy: fresh?.updatedBy ?? null,
        settings: over(fresh?.settings),
      }
      writeServer(optimistic)

      // Retry once for the (now rare) case that a concurrent writer slipped
      // in between the GET above and our PATCH — unless that writer changed
      // the setting this write was about (AQU-2262).
      const first = await patchProjectSettings(jwt, projectId, optimistic.settings, baseVersion)
      const outcome =
        first.kind === "conflict" && !unmetExpectation(first.latest.settings, opts?.expect)
          ? await patchProjectSettings(
              jwt,
              projectId,
              over(first.latest.settings),
              first.latest.version,
            )
          : first
      // Commit the authoritative result to `serverRef` *before* the next
      // serialized writer runs. Without this, a back-to-back save would read
      // the optimistic version we wrote above and send the same `ifMatchVersion`
      // twice — guaranteed 409.
      if (outcome.kind === "ok") writeServerConfirmed(outcome.value)
      else if (outcome.kind === "conflict") writeServerConfirmed(outcome.latest)
      return outcome
    }).catch((err: unknown) => {
      // Never leave a failed write showing as if it were still on its way.
      settlePending()
      throw err
    })
    if (!aliveRef.current) return { kind: "ok" }
    settlePending()

    if (result.kind === "ok") {
      writeServer(result.value)
      // AQU-979: the row on the server has moved; tell every other mounted
      // consumer in this tab immediately. Without this the workspace under the
      // settings modal keeps the pre-save sourceLanguage/targetLanguage (and
      // useCompletion with it) until the DO notify lands or the page reloads.
      broadcastProjectSettingsUpdated({
        projectId,
        version: result.value.version,
        origin: instanceIdRef.current,
      })
      return { kind: "ok" }
    }
    if (result.kind === "conflict") {
      writeServer(result.latest)
      // A conflict still means the server row advanced (someone else's write
      // won). Siblings are just as stale as they'd be after our own write.
      broadcastProjectSettingsUpdated({
        projectId,
        version: result.latest.version,
        origin: instanceIdRef.current,
      })
      // Snap local + IDB to the conflict winner so the overlay stops lying
      // about what state we're in. Without this, `local` keeps the user's
      // doomed edit and the overlay merges it on top of the server truth.
      setLocal((prev) => ({ ...prev, ...result.latest.settings }))
      void patchProject(projectId, (existing) => ({ ...existing, ...result.latest.settings })).catch((err) => {
        console.warn("[useProjectSettings] local IDB conflict-snap failed", err)
      })
      setConflict(true)
      analytics.capture("project settings sync conflict", {
        project_id: projectId,
        conflicting_user: settingsEditorName(result.latest.updatedBy),
      })
      return { kind: "conflict", latest: result.latest }
    }
    if (result.kind === "forbidden") {
      // Server rejected the write (role check failed at the API layer). Roll back
      // the optimistic local state we applied above — do not silently retain the
      // rejected value per AQU-255 acceptance criteria.
      void refresh() // revert optimistic overlay by re-fetching truth
      const snapTarget: ProjectWideSettings = serverRef.current?.settings ?? {}
      // Remove keys from partial that the server rejected; keep anything
      // that wasn't part of this write attempt.
      setLocal((prev) => rollbackRejectedKeys(prev, partial, snapTarget))
      void patchProject(projectId, (existing) => {
        // Roll back IDB keys to server truth for the keys in partial.
        const next = { ...existing }
        for (const key of Object.keys(partial) as (keyof ProjectWideSettings)[]) {
          if (key in snapTarget) {
            copySettingsKeyToRecord(next, snapTarget, key)
          }
        }
        return next
      }).catch((err) => {
        console.warn("[useProjectSettings] local IDB forbidden-rollback failed", err)
      })
      analytics.capture("project settings write forbidden", {
        project_id: projectId,
        role_level: roleLevel,
      })
      return { kind: "blocked", reason: "role" }
    }
    // Network/server error — roll back optimistic local apply so IDB doesn't
    // permanently diverge from server truth.
    void refresh()
    setLocal((prev) => {
      // Read inside the updater, not at the call site: `refresh()` above is in
      // flight, so the snapshot this resolves to is whatever the ref holds when
      // React runs the update.
      const snapTarget: ProjectWideSettings = serverRef.current?.settings ?? {}
      return rollbackRejectedKeys(prev, partial, snapTarget)
    })
    return { kind: "error", message: result.message, status: result.status }
  }, [projectId, jwt, roleLevel, termbaseEditMinRole, languageEditFloor, refresh, runSerialized, t, writeServerConfirmed])

  // AQU-1767 phase 2: let a history step read and write this project's
  // settings through this hook, wherever the person presses Undo.
  const settingsForHistoryRef = useRef(settings)
  const patchForHistoryRef = useRef(patch)
  useEffect(() => {
    settingsForHistoryRef.current = settings
    patchForHistoryRef.current = patch
  }, [settings, patch])
  useEffect(() => {
    if (!projectId) return
    return registerSettingsAccessor(projectId, {
      read: () => settingsForHistoryRef.current as Record<string, unknown>,
      write: async (next, opts) => {
        const out = await patchForHistoryRef.current(next as ProjectWideSettings, opts)
        if (out.kind !== "ok") throw new Error(`settings write ${out.kind}`)
      },
    })
  }, [projectId])

  return {
    settings,
    version: server ? server.version : null,
    updatedBy: server?.updatedBy ?? null,
    updatedAt: server?.updatedAt ?? null,
    hasFetched,
    fetchedProjectId,
    orgCountStructuralCells,
    orgValidationCount,
    orgValidationCountAudio,
    orgPolicy,
    visibilityFloors,
    importFloor,
    orgMediaDefaults,
    orgSourceTextFloor,
    legacyProjectBriefText,
    lanes,
    isOnline,
    canEdit,
    reasonCannotEdit,
    canEditLanguages,
    reasonCannotEditLanguages,
    canEditCountStructural,
    reasonCannotEditCountStructural,
    languageEditFloor,
    conflict,
    dismissConflict,
    refresh,
    refreshAfterWrite,
    patch,
  }
}
