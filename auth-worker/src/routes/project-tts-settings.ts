// Per-item edits to a project's voices and cast. (AQU-2940; the decision is
// docs/decisions/0023-voices-and-cast-are-rows-edited-one-at-a-time.md)
//
//   POST /api/v2/projects/:projectId/settings/tts   { ops: TtsOp[] }
//   → 200 { version, changed }
//
// WHY THIS ROUTE EXISTS. `PUT /settings` takes the whole settings document,
// and `ttsSettings` inside it carried the voice library and one cast entry
// per line. Renaming a voice re-sent all of it, so the save was judged on the
// size of a cast it never touched: three projects with about 31,000 cast
// lines were over the 1 MB cap and could not save a voice at all, and two
// people casting different lines at once overwrote each other through the
// version check. The voices and the per-line maps are rows now
// (db/shared/tts-settings-rows.ts). This route takes the edit itself, "put
// this voice", "cast this line", and writes only the rows it names.
//
// WHO MAY CALL IT. Exactly who may save `ttsSettings` through `PUT /settings`:
// a maintainer, or a project lead on a project that lets leads manage voices,
// for the lanes that lead can write (`leadMaySaveTtsSettings`). The lead rule
// is judged on the stored value and on the value the ops produce from it, so
// it is the same judgement the whole-document save makes, including the lane
// read wall: an op that names a voice, a cast or a default on a lane the
// caller cannot read changes that lane, and is refused (AQU-2043).
//
// NO VERSION IS SENT. Each op is a set, not a delta, so an op applied to a
// newer state than the caller saw still means what it said. The settings
// `version` is bumped by the write, which is what makes an older
// whole-document save answer 409 instead of writing an older cast back.

import { Hono } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import { authMiddleware, type AuthHonoEnv } from "../middleware/auth"
import { ROLE } from "../types"
import { resolveProjectRole } from "../services/project-permissions"
import { roleWithoutUnelevatedAdmin } from "../services/elevation-gate"
import { notifySyncWorkerOfProjectSettingsChange } from "../services/sync-worker-notify"
import { leadMaySaveTtsSettings } from "../../../src/lib/lanes/voice-wall"
import { visibleTagsForMember } from "../../../db/shared/lane-visibility"
import { loadProjectSettingsState } from "../../../db/shared/projects"
import { ttsSettingsGrowthProblem } from "../../../db/shared/tts-settings-caps"
import {
  MAX_TTS_OPS_PER_REQUEST,
  applyTtsOps,
  compactTtsOps,
  isPlainObject,
  ttsOpProblem,
  type TtsOp,
} from "../../../db/shared/tts-ops"
import {
  migrateProjectTts,
  TtsMoveRaceError,
  splitTtsSettings,
  ttsDocumentHoldsRows,
  writeTtsOps,
} from "../../../db/shared/tts-settings-rows"

const projectTtsSettings = new Hono<AuthHonoEnv>()

const ttsOpsSchema = z.object({
  ops: z.array(z.unknown()).min(1).max(MAX_TTS_OPS_PER_REQUEST),
})

projectTtsSettings.post(
  "/:projectId/settings/tts",
  authMiddleware,
  zValidator("json", ttsOpsSchema),
  async (c) => {
    const user = c.get("user")
    const projectId = c.req.param("projectId") as string

    const resolved = await resolveProjectRole(c.env, user, projectId)
    if (!resolved) return c.json({ error: "no access to project" }, 403)
    // OPS-62: platform-admin power counts only on an elevated session, as on
    // the whole-document save. The gate below judges what genuinely remains.
    const role = await roleWithoutUnelevatedAdmin(c, user, projectId, resolved)
    if (!role) {
      return c.json(
        { error: "elevation required to change this project's voices with platform-admin access" },
        403,
      )
    }

    const raw = c.req.valid("json").ops
    for (const [index, op] of raw.entries()) {
      const problem = ttsOpProblem(op)
      if (problem) return c.json({ error: `ops[${index}]: ${problem}` }, 400)
    }
    const ops = compactTtsOps(raw as TtsOp[])

    const db = c.env.AQUILLA_PG
    const state = await loadProjectSettingsState(db, projectId)
    if (!state.ttsRowsAvailable) {
      // The worker is live before migration 0226. The client falls back to
      // the whole-document save on this answer.
      return c.json({ error: "per-item voice edits are not available yet" }, 501)
    }
    const current = state.settings.ttsSettings
    if (current != null && !isPlainObject(current)) {
      // Not a value an edit to one item can be laid over. A whole save of a
      // well-formed value repairs it.
      return c.json({ error: "ttsSettings is not an object; save the voice settings as a whole" }, 409)
    }
    const storedTts: Record<string, unknown> = isPlainObject(current) ? current : {}
    const nextTts = applyTtsOps(storedTts, ops)

    if (role.level < ROLE.MAINTAINER) {
      const { visible, lanes } = await visibleTagsForMember(
        db, c.env.LANE_READ_WALL, projectId, user.id, role.level,
      )
      const leadMay = state.settings.projectLeadsManageVoices === true
        && role.level >= ROLE.PROJECT_LEAD
        && leadMaySaveTtsSettings(storedTts, nextTts, visible, lanes)
      if (!leadMay) {
        return c.json(
          { error: `role >= maintainer (${ROLE.MAINTAINER}) required, or a project lead on lanes they can write` },
          403,
        )
      }
    }

    // Nothing to write: every op names a value that is already stored. No
    // version is bumped, so nobody else's save conflicts over a no-op.
    if (JSON.stringify(nextTts) === JSON.stringify(storedTts)) {
      return c.json({ version: state.version, changed: false })
    }

    // AQU-1943: the ceiling. A per-item edit is refused only when it makes a
    // part that is already over its limit larger, so a project over a limit
    // can still rename a voice and delete its way back under.
    const over = ttsSettingsGrowthProblem(storedTts, nextTts)
    if (over) {
      console.warn(
        `[project-tts-settings] edit over cap for ${projectId}: ${over.size.voices} voices, `
        + `${over.size.assignments} assignments, ${over.size.lineEntries} line entries, ${over.size.bytes} bytes`,
      )
      return c.json({ error: over.message }, 422)
    }

    // A project whose document still holds its voices and cast moves first.
    // An edit laid over the document would have its deletes undone by the
    // union read.
    let document: unknown = state.storedTts
    try {
      if (ttsDocumentHoldsRows(document)) {
        await migrateProjectTts(db, projectId)
        document = splitTtsSettings(document)?.document ?? document
      }
    } catch (err) {
      // Only a lost race is a 409. A statement that failed is a fault, and
      // answering "try again" for it would hide it behind a retry.
      if (!(err instanceof TtsMoveRaceError)) throw err
      console.warn(`[project-tts-settings] move lost its race for ${projectId}`)
      return c.json({ error: "settings changed while saving; try again" }, 409)
    }

    const result = await writeTtsOps(db, { projectId, ops, updatedBy: user.id, document })
    if (result.status === "conflict") {
      return c.json({ error: "settings changed while saving; try again" }, 409)
    }

    // Best-effort, as on the whole-document save: connected editors re-read
    // on this frame, and a missed one is recovered by the focus/reconnect read.
    const notifyPromise = notifySyncWorkerOfProjectSettingsChange(c.env, projectId, result.version)
    try {
      c.executionCtx.waitUntil(notifyPromise)
    } catch {
      // Hono's direct test harness has no ExecutionContext.
      void notifyPromise
    }
    return c.json({ version: result.version, changed: true })
  },
)

export default projectTtsSettings
