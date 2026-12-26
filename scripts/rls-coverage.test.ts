// RLS coverage drift guard (OPSEC review 2026-09-28).
//
// WHY THIS EXISTS. Migration 0034 put a row-level-security backstop on seven
// project-scoped tables and every pass since has cited it as the thing that
// catches a query the application layer scoped wrongly — including the agent
// SQL guard, whose own comments used to delegate its documented residual gap
// to "the RLS backstop where it exists". Nothing ever checked where it exists.
// By 2026-09-28 the schema had 55 project-scoped tables and 21 policies;
// db/postgres/RLS.md still documented nine, one of which (`snapshots`) had been
// dropped 60 migrations earlier. A control nobody measures is a control nobody
// can rely on, so this test measures it:
//
//   * every table with a project_id column is either RLS-covered or listed in
//     UNCOVERED below with a reason, so a new table cannot join the uncovered
//     set silently; and
//   * db/postgres/RLS.md's coverage table matches the migrations, so the doc
//     cannot drift from the schema again.
//
// This is a coverage ledger, not an assertion that RLS is enforced at runtime.
// Whether the deployed Hyperdrive role is subject to policies at all is not
// verifiable from this repo — see RLS.md § Deployment status.

import { describe, expect, it } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { expectedSchemaContract } from "./neon-schema-contract"

const repoRoot = path.resolve(import.meta.dirname, "..")
const pgDir = path.join(repoRoot, "db/postgres")
const migrationsDir = path.join(pgDir, "migrations")

const schemaSql = readFileSync(path.join(pgDir, "schema.sql"), "utf8")
const migrationFiles = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()
const contract = expectedSchemaContract(
  schemaSql,
  migrationFiles.map((f) => readFileSync(path.join(migrationsDir, f), "utf8")),
)

const projectScoped = [...contract.tables]
  .filter(([, columns]) => columns.has("project_id"))
  .map(([table]) => table)
  .sort()

const rlsCovered = projectScoped.filter((table) => contract.rls.get(table)?.enabled)

/**
 * Project-scoped tables with no RLS policy, and why. Adding a table here is a
 * deliberate decision to leave one layer of defence off it; removing one means
 * a migration gave it a policy.
 *
 * The blanket reason is that extending 0034's pattern is blocked on a question
 * this repo cannot answer (RLS.md § Deployment status): 19 of these tables were
 * never granted to `app_runtime` at all, so the role the workers actually
 * connect as cannot be `app_runtime` — and a policy written `TO app_runtime` is
 * inert for any other role. Two entries have a further, structural reason,
 * called out individually.
 */
const UNCOVERED: Record<string, string> = {
  // Reading either of these is how app_user_can_access_project() decides
  // access, so a policy on them that calls it recurses through itself
  // (SECURITY INVOKER: the function's own reads are subject to the caller's
  // policies). Covering them needs a different policy shape — a self-scoped
  // predicate, or a SECURITY DEFINER helper with a pinned search_path — not a
  // copy of 0034's.
  project_members: "policy would recurse through app_user_can_access_project()",
  group_project_grants: "policy would recurse through app_user_can_access_project()",

  agent_authorizations: "granted to app_runtime, no policy yet",
  assignments: "granted to app_runtime, no policy yet",
  cell_backtranslations: "granted to app_runtime, no policy yet",
  cell_waivers: "granted to app_runtime, no policy yet",
  cell_word_morph: "granted to app_runtime, no policy yet",
  checkpoints: "granted to app_runtime, no policy yet",
  diarization_jobs: "granted to app_runtime, no policy yet",
  file_source_blobs: "granted to app_runtime, no policy yet",
  // 0034's shape does not fit: the OAuth token endpoint redeems a code by its
  // hash with no user in context, and codes issued since 0125 carry org_ids
  // with project_id NULL. Rows hold only the SHA-256 of a five-minute code.
  mcp_oauth_codes: "granted to app_runtime, no policy — redeemed by code hash with no user context (0124/0125)",
  project_invites: "granted to app_runtime, no policy yet — rows are plaintext credentials (OPS-26)",
  project_termbase_subscriptions: "granted to app_runtime, no policy yet",

  agent_memories: "never granted to app_runtime",
  ai_interventions: "never granted to app_runtime",
  agent_read_audit: "never granted to app_runtime",
  // Platform bookkeeping for the react watcher (0158, AQU-1846): a cursor into
  // the event log, per-file cooldown stamps and the round-robin visit stamp.
  // No user content and no reader outside the watcher itself.
  agent_react_state: "never granted to app_runtime",
  agent_runs: "never granted to app_runtime",
  agent_sessions: "never granted to app_runtime",
  api_credentials: "never granted to app_runtime",
  cell_links: "never granted to app_runtime",
  // AQU-1408 (0184): hand-corrected statistical glosses, created alongside
  // cell_backtranslations' shape and read through the same sync-worker
  // perimeter. Listed here rather than given a policy for the blanket reason
  // above — a new table is not granted to app_runtime, so a policy written
  // `TO app_runtime` would be inert.
  cell_glosses: "never granted to app_runtime",
  chain_claims: "never granted to app_runtime",
  concepts: "never granted to app_runtime",
  file_segmentation: "never granted to app_runtime",
  // AQU-2308 (0194): hand-set navigator milestones — a name and two cell
  // anchors per file, written and read only through the sync-worker perimeter
  // (the two file.milestone.* events and the per-file read route). Listed here
  // rather than given a policy for the blanket reason above, and the same one
  // cell_glosses carries: a new table is not granted to app_runtime, so a
  // policy written `TO app_runtime` would be inert — it would flip this ledger
  // to "covered" while enforcing nothing, which is the one outcome the header
  // of this file argues against.
  file_milestones: "never granted to app_runtime",
  // AQU-2459 (0197): the index row per revision of a file's source side
  // (artifact sha, filter stamp, R2 manifest key, counts). Written and read
  // only through the sync-worker perimeter — the revisions route and rebuild —
  // so, as with file_milestones, it is not granted to app_runtime and a policy
  // `TO app_runtime` would be inert.
  file_revisions: "never granted to app_runtime",
  // AQU-2459 (0238): a project's linked Google Drive folders. Written and read
  // only through the sync-worker perimeter (drive-links-route.ts and the
  // DriveFolderPoller), so, as with file_revisions, it is not granted to
  // app_runtime and a policy `TO app_runtime` would be inert.
  drive_folder_links: "never granted to app_runtime",
  // AQU-1813 (0172): the lanes a team attachment covers. Unlike
  // group_project_grants, app_user_can_access_project() never reads it.
  group_project_lanes: "never granted to app_runtime",
  integration_links: "never granted to app_runtime",
  knowledge_docs: "never granted to app_runtime",
  lanes: "never granted to app_runtime",
  // AQU-2105 (0185): a project's LangQuest link (encrypted token) and its
  // passage→cell map, read and written only by auth-worker routes/langquest.ts.
  langquest_links: "never granted to app_runtime — rows hold an encrypted credential",
  langquest_passages: "never granted to app_runtime",
  project_access_links: "never granted to app_runtime — rows are credentials",
  // AQU-1249: anonymous guests redeem a link by its token with no user in
  // context, so 0034's per-user policy shape cannot apply (as mcp_oauth_codes).
  checking_links: "never granted to app_runtime — rows are credentials, redeemed by token with no user context (0162)",
  published_bibles: "never granted to app_runtime — rows are credentials, read by token with no user context (0229)",
  // Only the sync worker uses this cache after checking the publication token
  // or publisher permissions. Anonymous chapter requests have no user context.
  published_book_index: "never granted to app_runtime — publication metadata cache (0234)",
  published_approved_book_index: "never granted to app_runtime — publication metadata cache (0238)",
  project_brief_history: "never granted to app_runtime",
  project_brief_proposals: "never granted to app_runtime",
  project_briefs: "never granted to app_runtime",
  // AQU-2719 (0210): the authored living-memory entries, moved off the
  // project_settings blob. The same call `concepts` carries — terminology's
  // equivalent table, from the equivalent move — and for the blanket reason
  // above: a new table is not granted to app_runtime, so a policy written
  // `TO app_runtime` would be inert and would flip this ledger to "covered"
  // while enforcing nothing. Written and read only through the settings
  // perimeter (db/shared/projects.ts and db/shared/living-memory-entries.ts),
  // which authorizes the project before it reads or writes a row.
  project_living_memory_entries: "never granted to app_runtime",
  project_member_lane_roles: "never granted to app_runtime",
  project_member_scopes: "never granted to app_runtime",
  project_seq_counters: "never granted to app_runtime",
  // AQU-2940 (0226): the voice library and the per-line voice data, moved off
  // the project_settings document. The same call project_living_memory_entries
  // carries, for the same reason: a new table is not granted to app_runtime,
  // so a policy written `TO app_runtime` would be inert. Written and read
  // only through the settings perimeter (db/shared/projects.ts and
  // db/shared/tts-settings-rows.ts), which authorizes the project first, and
  // whose GET applies the lane read wall to what these rows hold.
  project_tts_entries: "never granted to app_runtime",
  project_tts_voices: "never granted to app_runtime",
  seq_allocations: "never granted to app_runtime",
  // AQU-1694 (0164): derived word links, written like cell_word_morph.
  source_word_alignment: "never granted to app_runtime",
  // AQU-1767 (0171): what a row removal took, kept so the removal can be
  // undone. Written and read only by the sync-worker's projection of
  // source.cell.delete / source.cell.restore; no app read path touches it.
  removed_cell_archive: "never granted to app_runtime",
  // AQU-2492 (0199): the approvals a cut or its undo took off a take, kept so
  // the cut can be undone and redone with them. Written and read only by the
  // sync-worker's projection of cell.audio.cut / cell.audio.uncut.
  cell_audio_cut_votes: "never granted to app_runtime",
  // Decision 11 (0191): each person's undo history for a project, read and
  // written only by auth-worker's /edit-history route for the caller's own row.
  edit_histories: "never granted to app_runtime",
  // 0195: admin-defined email routes for feedback; admin console and feedback route only.
  feedback_routes: "never granted to app_runtime",
  style_rules: "never granted to app_runtime",
  workspace_usage_requests: "never granted to app_runtime",
  project_tools: "never granted to app_runtime (tools prototype)",
  project_tool_versions: "never granted to app_runtime (tools prototype)",
  project_tool_grants: "never granted to app_runtime (tools prototype)",
  // 0231 (org-level files): direct project assignments for org_file_nodes.
  // Same blanket reason as other new tables: never granted to app_runtime, so
  // a policy written `TO app_runtime` would be inert. Read and written only
  // through auth-worker/src/routes/org-files.ts after org/project role checks.
  org_file_project_uses: "never granted to app_runtime",
}

describe("RLS coverage over project-scoped tables", () => {
  it("accounts for every project-scoped table as covered or explicitly uncovered", () => {
    const unaccounted = projectScoped.filter(
      (table) => !contract.rls.get(table)?.enabled && !(table in UNCOVERED),
    )
    expect(
      unaccounted,
      "new project-scoped table(s) with no RLS policy and no entry in UNCOVERED — " +
        "give them a policy, or record the decision (and the reason) in UNCOVERED",
    ).toEqual([])
  })

  it("does not carry stale UNCOVERED entries", () => {
    const stale = Object.keys(UNCOVERED).filter(
      (table) => !contract.tables.has(table) || contract.rls.get(table)?.enabled,
    )
    expect(stale, "these are covered (or gone) now — drop them from UNCOVERED").toEqual([])
  })

  it("forces RLS wherever it is enabled", () => {
    // ENABLE without FORCE leaves the table owner unfiltered, which is how
    // migrations and admin tooling reach it — but every policy in this schema
    // is written `TO app_runtime`, so a table that is enabled-not-forced is
    // almost certainly a half-written migration.
    const enabledNotForced = rlsCovered.filter((table) => !contract.rls.get(table)?.forced)
    expect(enabledNotForced).toEqual([])
  })

  it("gives every RLS-enabled table at least one policy", () => {
    // ENABLE with no policy denies everything to app_runtime rather than
    // filtering — the silent-zero-rows failure mode RLS.md warns about.
    const policyless = rlsCovered.filter((table) => (contract.policies.get(table)?.size ?? 0) === 0)
    expect(policyless).toEqual([])
  })
})

describe("db/postgres/RLS.md", () => {
  const doc = readFileSync(path.join(pgDir, "RLS.md"), "utf8")

  it("documents every RLS-covered project-scoped table", () => {
    const missing = rlsCovered.filter((table) => !new RegExp(`\`${table}\``).test(doc))
    expect(missing, "RLS.md's coverage table is behind the migrations").toEqual([])
  })

  it("does not claim coverage for a table that has none", () => {
    // `snapshots` sat in this doc's coverage table for 60+ migrations after
    // 0039 dropped the table.
    const overclaimed = [...doc.matchAll(/^\| `([a-z_][a-z0-9_]*)` \| `rls_/gm)]
      .map((match) => match[1])
      .filter((table) => !contract.rls.get(table)?.enabled)
    expect(overclaimed).toEqual([])
  })
})
