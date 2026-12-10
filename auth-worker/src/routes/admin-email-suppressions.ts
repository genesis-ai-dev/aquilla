// Admin → Platform → Undeliverable email. The addresses we stopped mailing
// because they bounced for good, and a way to let one through again. Why the
// list exists: db/shared/email-suppressions.ts.
//
// Mounted from routes/admin.ts after requirePlatformAdmin and
// requireAdminElevation, so every route here needs a platform admin with an
// active step-up session.
//
// Routes (mounted at /api/v2/admin):
//   GET    /email-suppressions         — { suppressions }
//   DELETE /email-suppressions/:email  — allow the address again (404 if not suppressed)

import { Hono } from "hono"
import type { AuthHonoEnv } from "../middleware/auth"
import { clearEmailSuppression, listEmailSuppressions } from "../../../db/shared/email-suppressions"

const adminEmailSuppressions = new Hono<AuthHonoEnv>()

adminEmailSuppressions.get("/email-suppressions", async (c) => {
  return c.json({ suppressions: await listEmailSuppressions(c.env.AQUILLA_PG) })
})

adminEmailSuppressions.delete("/email-suppressions/:email", async (c) => {
  const email = decodeURIComponent(c.req.param("email"))
  const userId = c.get("user").id
  const cleared = await clearEmailSuppression(c.env.AQUILLA_PG, email, userId)
  if (!cleared) return c.json({ error: "not_suppressed" }, 404)
  try {
    await c.env.AQUILLA_PG.prepare(`INSERT INTO admin_audit_log (user_id, action, detail) VALUES (?, ?, ?)`)
      .bind(userId, "email_suppression.clear", JSON.stringify({ email: email.trim().toLowerCase() }))
      .run()
  } catch (err) {
    console.error("[admin-email-suppressions] audit log failed:", err)
  }
  return c.json({ ok: true })
})

export default adminEmailSuppressions
