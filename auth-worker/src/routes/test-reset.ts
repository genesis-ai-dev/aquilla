// Test-only reset endpoint for the E2E harness.
//
// POST /__test__/reset — truncates and reseeds enough state that a Playwright
// run can start from a clean baseline. Mirrors the legacy frontier-server's
// `/__test__/reset` route so e2e/helpers/seed.ts works against either backend.
//
// HARD-GATED: 404s unless `WRANGLER_LOCAL=1`. Never deploy this with that
// env set. Production wrangler.toml does NOT define WRANGLER_LOCAL.
//
// Seeds three users (alice, bob, carol) at known passwords so multi-user
// specs can authenticate without going through the registration flow on
// every test. Reseeds idempotently — re-calling /reset is a no-op for any
// state the previous call already produced.

import { Hono } from "hono"
import type { AuthHonoEnv } from "../middleware/auth"
import { hashPasswordWerkzeugScrypt } from "../utils/password"
import { clearSessionCache } from "../lib/session-cache"

const testReset = new Hono<AuthHonoEnv>()

interface SeedUser {
  username: "alice" | "bob" | "carol"
  email: string
  password: string
}

const SEED_USERS: SeedUser[] = [
  { username: "alice", email: "alice@mail.aquilla-e2e.internal", password: "alice-test-pw" },
  { username: "bob", email: "bob@example.test", password: "bob-test-pw" },
  { username: "carol", email: "carol@example.test", password: "carol-test-pw" },
]

testReset.post("/reset", async (c) => {
  if (c.env.WRANGLER_LOCAL !== "1") {
    return c.json({ error: "Not found" }, 404)
  }

  const db = c.env.AQUILLA_PG
  // Cached sessions would otherwise outlive the rows they were hydrated from.
  clearSessionCache()
  // Order matters: drop dependent rows before parents. The hand-rolled
  // delete-everything is safer than a real TRUNCATE because some tables
  // may not exist in older migration states and we want this to no-op
  // gracefully there.
  const tables: Array<{ db: AquillaDb; name: string }> = [
    { db, name: "legacy_identity_links" },
    { db, name: "project_invites" },
    { db, name: "group_project_grants" },
    { db, name: "group_members" },
    { db, name: "project_members" },
    { db, name: "org_billing_events" },
    { db, name: "org_word_usage_daily" },
    { db, name: "org_billing" },
    { db, name: "org_members" },
    { db, name: "org_file_versions" },
    { db, name: "org_file_project_uses" },
    { db, name: "org_file_nodes" },
    { db, name: "org_fonts" },
    { db, name: "cells" },
    { db, name: "files" },
    { db, name: "projects" },
    { db, name: "groups" },
    { db, name: "organizations" },
    { db, name: "password_reset_tokens" },
    { db, name: "activity_logs" },
    { db, name: "users" },
  ]
  for (const t of tables) {
    try {
      await t.db.prepare(`DELETE FROM ${t.name}`).run()
    } catch (err) {
      // Table may not exist in this env — log and continue. The reset is
      // best-effort.
      console.warn(`[test-reset] DELETE FROM ${t.name} failed:`, err)
    }
  }

  // Reseed the three known users.
  for (const u of SEED_USERS) {
    const hash = await hashPasswordWerkzeugScrypt(u.password)
    try {
      await db
        .prepare(
          `INSERT INTO users (username, email, password_hash, created_at, updated_at)
           VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT(username) DO UPDATE SET
             email = excluded.email,
             password_hash = excluded.password_hash,
             updated_at = CURRENT_TIMESTAMP`,
        )
        .bind(u.username, u.email, hash)
        .run()
    } catch (err) {
      console.error(`[test-reset] seed insert for ${u.username} failed:`, err)
      return c.json({ error: `seed failed for ${u.username}` }, 500)
    }
  }

  // Seed alice's "Acme" org so org-membership tests have a stable org name.
  // alice is the owner (role_level 50 = owner); carol is a contributor (10).
  try {
    const aliceRow = await db.prepare(`SELECT id FROM users WHERE username = 'alice'`).first<{ id: number }>()
    if (aliceRow) {
      await db
        .prepare(
          `INSERT INTO organizations (name, owner_user_id, created_at, updated_at)
           VALUES ('Acme', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT DO NOTHING`,
        )
        .bind(aliceRow.id)
        .run()
      const acmeRow = await db
        .prepare(`SELECT id FROM organizations WHERE name = 'Acme' AND owner_user_id = ?`)
        .bind(aliceRow.id)
        .first<{ id: number }>()
      if (acmeRow) {
        await db
          .prepare(
            `INSERT INTO org_members (org_id, user_id, role_level, granted_at)
             VALUES (?, ?, 700, CURRENT_TIMESTAMP)
             ON CONFLICT DO NOTHING`,
          )
          // role_level 700 = owner (matches ROLE_NAMES in org-permissions.ts)
          .bind(acmeRow.id, aliceRow.id)
          .run()
      }
    }
  } catch (err) {
    console.warn("[test-reset] Acme org seed failed (non-fatal):", err)
  }

  return c.json({ ok: true, seeded: SEED_USERS.map((u) => u.username) })
})

export default testReset
