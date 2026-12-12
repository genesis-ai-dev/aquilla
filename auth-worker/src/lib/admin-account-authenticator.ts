import type { Context } from "hono"
import type { AuthHonoEnv } from "../middleware/auth"
import { deployment } from "./admin-totp"
import { accountMutation } from "./account-mutation"
import {
  consumeFactor,
  deployment as accountDeployment,
  noteWrongFactorCode,
  requireCurrentSecuritySession,
  securityAttempt,
  securityFactor,
} from "./account-security"

export async function verifyAccountAuthenticator(
  c: Context<AuthHonoEnv>,
  code: string,
  approval?: { generation: string; emailCodeId: number },
) {
  const userId = c.get("user").id
  const session = c.get("sessionKey")
  const scope = deployment(c)
  try {
    await securityAttempt(c)
    return await accountMutation(c.env.AQUILLA_PG, userId, async (db) => {
      await requireCurrentSecuritySession(c, db)
      const account = await securityFactor(db, userId, accountDeployment(c))
      if (!account?.enabled) return c.json({ error: "not_enrolled" }, 409)
      const binding = await db
        .prepare(
          "SELECT enabled, generation, account_generation FROM admin_totp WHERE user_id=? AND deployment=? FOR UPDATE",
        )
        .bind(userId, scope)
        .first<{
          enabled: boolean
          generation: string
          account_generation: string | null
        }>()
      if (approval) {
        if (binding?.enabled || account.generation !== approval.generation)
          return c.json({ error: "enrollment_changed" }, 409)
        const fresh = await db
          .prepare(
            "DELETE FROM admin_elevation_codes WHERE id=? AND user_id=? AND expires_at>now() RETURNING id",
          )
          .bind(approval.emailCodeId, userId)
          .first()
        if (!fresh) return c.json({ error: "fresh_verification_required" }, 403)
      } else if (
        !binding?.enabled ||
        binding.account_generation !== account.generation
      ) {
        return c.json({ error: "approval_required" }, 403)
      }
      await consumeFactor(c, db, code, false, false)
      let generation = binding?.generation
      if (approval) {
        const linked = await db
          .prepare(
            `INSERT INTO admin_totp(user_id,deployment,generation,account_generation,enabled,secret_enc,setup_session,expires_at)
           VALUES(?,?,?,?,true,'',?,now()) ON CONFLICT(user_id,deployment) DO UPDATE SET
           generation=EXCLUDED.generation,account_generation=EXCLUDED.account_generation,enabled=true,
           secret_enc='',recovery_hashes='[]',confirmed_step=NULL WHERE NOT admin_totp.enabled RETURNING generation`,
          )
          .bind(userId, scope, crypto.randomUUID(), account.generation, session)
          .first<{ generation: string }>()
        if (!linked) throw new Error("enrollment_changed")
        generation = linked.generation
        await db
          .prepare("DELETE FROM admin_elevations WHERE user_id=?")
          .bind(userId)
          .run()
        await db
          .prepare("DELETE FROM admin_elevation_codes WHERE user_id=?")
          .bind(userId)
          .run()
      }
      if (!generation) throw new Error("enrollment_changed")
      const until = new Date(
        Date.now() + Number(c.env.ELEVATION_SESSION_HOURS ?? 6) * 3600000,
      ).toISOString()
      await db
        .prepare(
          `INSERT INTO admin_elevations(user_id,session_key,elevated_until,updated_at,factor_generation)
         VALUES(?,?,?,now(),?) ON CONFLICT(user_id,session_key) DO UPDATE SET
         elevated_until=EXCLUDED.elevated_until,updated_at=now(),factor_generation=EXCLUDED.factor_generation`,
        )
        .bind(userId, session, until, generation)
        .run()
      await db
        .prepare(
          "INSERT INTO admin_audit_log(user_id,action,detail) VALUES(?,?,'{}')",
        )
        .bind(
          userId,
          approval ? "totp.account_approved" : "elevation.account_totp",
        )
        .run()
      return c.json({ elevated: true, elevatedUntil: until })
    })
  } catch (error) {
    await noteWrongFactorCode(c, error)
    const reason = error instanceof Error ? error.message : ""
    if (reason === "invalid_code") return c.json({ error: reason }, 400)
    if (reason === "rate_limited") return c.json({ error: reason }, 429)
    if (reason === "enrollment_changed") return c.json({ error: reason }, 409)
    if (reason === "fresh_verification_required")
      return c.json({ error: reason }, 403)
    return c.json({ error: "authenticator_unavailable" }, 503)
  }
}
