import { withTransportRetry } from "./transport-retry"

const FRONTIER_BASE =
  process.env.VITE_FRONTIER_BASE ?? "http://127.0.0.1:8787"

export interface SeedUser {
  username: "alice" | "bob" | "carol"
  email: string
  password: string
}

export const SEED_USERS: SeedUser[] = [
  { username: "alice", email: "alice@mail.aquilla-e2e.internal", password: "alice-test-pw" },
  { username: "bob",   email: "bob@example.test",   password: "bob-test-pw" },
  { username: "carol", email: "carol@example.test", password: "carol-test-pw" },
]

/** Hits the /__test__/reset route to truncate + reseed the local D1.
 * Throws on any non-2xx response. Retries transient wrangler transport
 * errors (ECONNREFUSED / fetch failed) the same way login does — a dead
 * identity worker still fails the test after the last attempt. */
export async function resetBackend(): Promise<void> {
  await withTransportRetry(async () => {
    const r = await fetch(`${FRONTIER_BASE}/__test__/reset`, { method: "POST" })
    if (!r.ok) {
      throw new Error(`backend reset failed: HTTP ${r.status} — ${await r.text()}`)
    }
  })
}

/** Lookup a seed user by username. */
export function seedUser(name: SeedUser["username"]): SeedUser {
  const u = SEED_USERS.find((x) => x.username === name)
  if (!u) throw new Error(`unknown seed user: ${name}`)
  return u
}
