// Platform-admin per-project model pins (lib/project-models.ts).
// Mounted on the admin router after elevation, same gate as /settings.
//
//   GET /api/v2/admin/project-models             every project + its pins
//   PUT /api/v2/admin/project-models/:projectId  set or clear one project's pins

import { Hono } from "hono"
import { zValidator } from "@hono/zod-validator"
import { z } from "zod"
import type { AuthHonoEnv } from "../middleware/auth"
import { getAllowedModels } from "../lib/ai-budget"
import { loadPlatformSettings } from "../lib/platform-settings"
import { saveProjectModelChange } from "../lib/project-models"

const adminProjectModels = new Hono<AuthHonoEnv>()

/** The allowlist as a menu: the "let the server pick" aliases are not models. */
function allowedMenu(allowed: Set<string>): string[] {
  return [...allowed].filter((m) => m !== "default" && m !== "free-tier")
}

/**
 * GET /api/v2/admin/project-models — every project (light: no rollups) with
 * its pins, plus the settings version so the console's settings form can stay
 * in step with saves made here.
 */
adminProjectModels.get("/project-models", async (c) => {
  const rec = await loadPlatformSettings(c.env)
  const pins = rec.settings.projectModels ?? {}
  const { results } = await c.env.AQUILLA_PG.prepare(
    `SELECT p.id, p.name, p.archived_at, o.name AS org_name
       FROM projects p
       LEFT JOIN organizations o ON o.id = p.org_id
      ORDER BY p.name ASC NULLS LAST, p.id ASC`,
  ).all<{ id: string; name: string | null; archived_at: string | null; org_name: string | null }>()

  return c.json({
    version: rec.version,
    projects: results.map((r) => ({
      id: r.id,
      name: r.name ?? "",
      orgName: r.org_name,
      archived: r.archived_at != null,
      chatModel: pins[r.id]?.chatModel ?? null,
      agentModel: pins[r.id]?.agentModel ?? null,
    })),
  })
})

const projectModelPutSchema = z
  .object({
    // null or "" clears the pin; leaving a role out keeps it as it is.
    chatModel: z.string().nullable().optional(),
    agentModel: z.string().nullable().optional(),
  })
  .refine((body) => body.chatModel !== undefined || body.agentModel !== undefined, {
    message: "Send chatModel, agentModel, or both.",
  })

/**
 * PUT /api/v2/admin/project-models/:projectId — pin or clear one project's
 * chat and/or agent model. A pinned model must already be in the allowed-models
 * list, or the AI guard would reject every request the project makes. Audited.
 */
adminProjectModels.put(
  "/project-models/:projectId",
  zValidator("json", projectModelPutSchema),
  async (c) => {
    const user = c.get("user")
    const projectId = c.req.param("projectId")
    const change = c.req.valid("json")

    const project = await c.env.AQUILLA_PG.prepare(`SELECT id FROM projects WHERE id = ?`)
      .bind(projectId)
      .first<{ id: string }>()
    if (!project) return c.json({ error: "not_found", message: "No such project." }, 404)

    const current = await loadPlatformSettings(c.env)
    const allowed = getAllowedModels(c.env, current.settings)
    for (const role of ["chatModel", "agentModel"] as const) {
      const value = change[role]
      if (value && !allowedMenu(allowed).includes(value)) {
        return c.json(
          {
            error: "model_not_allowed",
            message: `${role} "${value}" is not in the allowed-models list. Add it there first, or choose one of: ${allowedMenu(allowed).join(", ")}.`,
          },
          400,
        )
      }
    }

    const saved = await saveProjectModelChange(c.env, projectId, change, user.id)
    if (!saved) {
      return c.json(
        { error: "version_mismatch", message: "Settings kept changing underneath this save. Try again." },
        409,
      )
    }

    await c.env.AQUILLA_PG.prepare(
      `INSERT INTO admin_audit_log (user_id, action, detail) VALUES (?, 'project_model.update', ?)`,
    )
      .bind(user.id, JSON.stringify({ projectId, ...change }))
      .run()

    const pin = saved.settings.projectModels?.[projectId]
    return c.json({
      projectId,
      chatModel: pin?.chatModel ?? null,
      agentModel: pin?.agentModel ?? null,
      version: saved.version,
    })
  },
)

export default adminProjectModels
