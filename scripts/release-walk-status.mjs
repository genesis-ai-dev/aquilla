// Puts a PR's walk on its head commit as the `qa-walk` status, so a missing
// walk is visible on the PR before it merges instead of on the release cut
// after. The value is the planner's own (release-plan-walk.mjs,
// walkFromComments): same comments, same trusted authors, same head sha.
//
// Why it exists. QA-BOT-REGIMEN.md says a PR merges on a PASS walk, and
// nothing checked: from 2026-11-12, when CI previews were restricted to the
// dev access list and the walker could no longer sign in, PRs merged with a
// test-level walk or none, and the only place that showed was the held list
// of a release cut days later (36 of 47 PRs on 2026-11-19).
//
//   success  PASS, or no UI claim (a docs/test-only diff, or a NOT CHECKED walk)
//   failure  FAIL, FLAKY or BLOCKED at this head
//   pending  no walk at this head yet (or waiting for a dev walk after merge
//            when the PR adds/modifies a SQL migration), a PASS at test level
//            only, or a walk that left a claim for the real desktop app and
//            waits for a person (`desktop`)
//
// The status reports; it does not gate until branch protection on dev
// requires `qa-walk`, which is a repository setting and a decision
// (docs/RELEASE-RISK-GATES.md). Under the default walk policy the planner
// ships a `pending` PR, so the status is the one place a person sees that a
// change went out unwalked.
//
// Usage: node scripts/release-walk-status.mjs <pr-number>
//   GITHUB_TOKEN          statuses: write, pull-requests: read, issues: read
//   WALK_TRUSTED_LOGINS   as for the planner
import { pathToFileURL } from "node:url"
import { isDocsOrTestOnly, isLocaleCatalogOnly } from "./release-plan.mjs"
import { prComments, walkFromComments, walkTrustedLogins } from "./release-plan-walk.mjs"

const REPO = "genesis-ai-dev/aquilla"
const MIGRATIONS_DIR = "db/postgres/migrations/"
const MAX_DESCRIPTION_LENGTH = 140
export const WALK_STATUS_CONTEXT = "qa-walk"

/** Migration basenames added or modified by a PR (excludes removed and non-SQL files). */
export function pendingMigrations(fileRows) {
  if (!Array.isArray(fileRows)) return []
  return fileRows
    .filter(
      (file) =>
        typeof file?.filename === "string" &&
        file.filename.startsWith(MIGRATIONS_DIR) &&
        file.filename.endsWith(".sql") &&
        file.status !== "removed",
    )
    .map((file) => file.filename.slice(MIGRATIONS_DIR.length))
    .sort((a, b) => a.localeCompare(b))
}

function migrationStatusDescription(migrations) {
  const prefix =
    migrations.length === 1
      ? "Waits for dev walk after merge (pending migration: "
      : "Waits for dev walk after merge (pending migrations: "
  const full = `${prefix}${migrations.join(", ")})`
  if (full.length <= MAX_DESCRIPTION_LENGTH) return full

  if (migrations.length > 1) {
    const shown = []
    for (let i = 0; i < migrations.length; i++) {
      const remaining = migrations.length - i - 1
      const tail = remaining > 0 ? `, +${remaining} more)` : ")"
      const candidate = `${prefix}${[...shown, migrations[i]].join(", ")}${tail}`
      if (candidate.length > MAX_DESCRIPTION_LENGTH) break
      shown.push(migrations[i])
    }
    if (shown.length > 0) {
      const remaining = migrations.length - shown.length
      return `${prefix}${shown.join(", ")}, +${remaining} more)`
    }
  }

  const suffix = migrations.length > 1 ? `…, +${migrations.length - 1} more)` : "…)"
  const maxName = MAX_DESCRIPTION_LENGTH - prefix.length - suffix.length
  return `${prefix}${migrations[0].slice(0, Math.max(1, maxName))}${suffix}`
}

/** The commit status for one walk value. */
export function walkStatus(walk, { pendingMigrations: migrations = [] } = {}) {
  if (walk === "PASS") return { state: "success", description: "Walk PASS at this head" }
  if (walk === "none") return { state: "success", description: "No UI claim to walk" }
  if (walk === "fail") return { state: "failure", description: "The walk did not prove the claim at this head (FAIL, FLAKY or BLOCKED)" }
  if (walk === "partial") return { state: "pending", description: "Walk passed at test level only; nobody saw this head in a browser" }
  if (walk === "desktop") return { state: "pending", description: "Needs a person: a claim only the desktop app can show is unchecked at this head" }
  if (Array.isArray(migrations) && migrations.length > 0) {
    return { state: "pending", description: migrationStatusDescription(migrations) }
  }
  return { state: "pending", description: "No walk at this head yet" }
}

async function githubApi(path, { token, method = "GET", body }) {
  const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`GitHub ${method} ${path} failed: HTTP ${response.status}`)
  return response.json()
}

async function prFiles(number, token) {
  const files = []
  for (let page = 1; page <= 30; page++) {
    const rows = await githubApi(`/pulls/${number}/files?per_page=100&page=${page}`, { token })
    files.push(...rows)
    if (rows.length < 100) break
  }
  return files
}

async function main() {
  const number = Number(process.argv[2])
  const token = process.env.GITHUB_TOKEN
  if (!number || !token) throw new Error("usage: GITHUB_TOKEN=… node scripts/release-walk-status.mjs <pr-number>")
  const pr = await githubApi(`/pulls/${number}`, { token })
  if (pr.state !== "open") {
    console.log(JSON.stringify({ number, skipped: `PR is ${pr.state}` }))
    return
  }
  const headSha = pr.head.sha
  const fileRows = await prFiles(number, token)
  const filenames = fileRows.flatMap((row) =>
    typeof row?.previous_filename === "string" ? [row.previous_filename, row.filename] : [row.filename],
  )
  const migrations = pendingMigrations(fileRows)
  const walk = isDocsOrTestOnly(filenames) || isLocaleCatalogOnly(filenames)
    ? "none"
    : walkFromComments(await prComments(number, { token }), { number, headSha, trustedLogins: walkTrustedLogins() })
  const status = walkStatus(walk, { pendingMigrations: migrations })
  await githubApi(`/statuses/${headSha}`, { token, method: "POST", body: { ...status, context: WALK_STATUS_CONTEXT } })
  console.log(JSON.stringify({ number, headSha, walk, pendingMigrations: migrations, ...status }))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
