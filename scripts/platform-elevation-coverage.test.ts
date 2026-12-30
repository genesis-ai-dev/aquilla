// Platform-admin elevation coverage drift guard (OPSEC review 2026-10-12, OPS-44).
//
// WHY THIS EXISTS. `resolveProjectRole` gives every platform operator level 700
// on every project in every org, and a sync token minted on that path carries
// `src: "platform"` — the claim the sync-worker treats as its one blanket
// exemption from the live membership re-check and the lane read wall. So one
// mint on admin authority yields cross-tenant read AND write on draft content
// (D2) and the membership graph (D3), reaching further than anything the admin
// console's own step-up gate protects.
//
// AQU-1322 established the rule that fixes this — "admin power applies only
// while elevated" — but applied it to eleven grant-management writes and not to
// the two paths that hand out that capability: the sync-token mint and the
// merge-sibling fold. OPS-44 closed both. This test keeps them closed, and
// keeps the blast radius of a platform-source token visible:
//
//   * every module that signs a sync token with a role-derived `src` is listed
//     in MINTERS with the gate that covers it, and that gate is still present;
//   * every caller of mintSyncTokenForUser has made an explicit decision about
//     `platformElevated`, so a new caller cannot default into the admin path;
//   * the sync-worker sites that exempt `src: "platform"` match EXEMPTIONS, so
//     a new exemption widens the radius visibly rather than silently.
//
// AQU-2003 NARROWED the sync-token mint (Ryder + Matthew, 2026-10-16): the
// browser route now mints an UN-elevated, platform-only caller a Viewer (100)
// token that keeps `src: "platform"`, so a platform admin can open another
// tenant's project read-only. User-content writes are refused by the
// sync-worker's role floors plus the explicit platform-view rule in
// events/authorize.ts (the link-sync trigger is the one exception, and writes
// only server-authored mirror data). Elevation re-mints at the full level. The server-side agent harness does not
// opt in and still fails closed. MINT_CALLERS below records which is which.
//
// This is a coverage ledger over source text, not a runtime assertion. The
// behavioural tests are auth-worker/src/__tests__/admin-membership-elevation.test.ts
// ("sync-token mint (OPS-44)") and .../merge-sibling.test.ts ("admin power
// needs elevation (OPS-44)").

import { describe, expect, it } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"

const REPO = path.resolve(import.meta.dirname, "..")

/** Strip block and line comments so a doc comment naming a pattern is not a hit. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue
      out.push(...walk(full))
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(full)
    }
  }
  return out
}

const rel = (p: string) => path.relative(REPO, p).replace(/\\/g, "/")
const read = (p: string) => readFileSync(path.join(REPO, p), "utf8")

/**
 * Modules that sign a sync token whose `src` claim comes from a resolved role —
 * i.e. that can emit `src: "platform"` — mapped to the gate that covers them.
 * services/source-linking.ts signs a token too but sets NO `src`, so it carries
 * no exemption and is correctly absent.
 */
const MINTERS: Record<string, { gate: string; assert: (src: string) => void }> = {
  "auth-worker/src/services/sync-token-mint.ts": {
    gate: "refuses a platform-only grant path unless opts.platformElevated, or signs Viewer only (AQU-2003)",
    assert: (src) => {
      expect(src).toContain('resolved.source === "platform"')
      expect(src).toContain("platformElevated")
      expect(src).toContain("elevation_required")
      // AQU-2003: the only un-elevated platform token is Viewer (100), and it
      // is opt-in. A change that signs a higher level here breaks this pin.
      expect(src).toContain("platformViewWithoutElevation")
      expect(src).toMatch(/level:\s*100,\s*name:\s*roleNameFor\(100\)/)
    },
  },
  "auth-worker/src/services/merge-sibling.ts": {
    gate: "routes/merge-sibling.ts strips un-elevated admin power on BOTH sides",
    assert: () => {
      const route = stripComments(read("auth-worker/src/routes/merge-sibling.ts"))
      // Once for the host project, once for the donor.
      expect(route.match(/roleWithoutUnelevatedAdmin\(/g) ?? []).toHaveLength(2)
    },
  },
}

/** Callers of the mint core, and the decision each has made about admin power. */
const MINT_CALLERS: Record<string, "gated" | "closed"> = {
  // Passes the request's live elevation through, so an elevated operator keeps
  // the cross-tenant path and an un-elevated one is demoted to their genuine
  // role. AQU-2003: with no genuine role, it gets a Viewer-only platform token
  // (opts.platformViewWithoutElevation), never the 700 one.
  "auth-worker/src/routes/sync-token.ts": "gated",
  // A server-side agent harness has no session to elevate, so it never asserts
  // elevation, never opts into the Viewer view (it can write), and the
  // platform path simply fails closed.
  "auth-worker/src/lib/agent/command-tools.ts": "closed",
}

/** sync-worker checks that treat `src: "platform"` as exempt. This is the reach. */
const EXEMPTIONS: Record<string, number> = {
  // 2 exemptions + 1 AQU-2003 restriction (refusePlatformView: a platform
  // token below Contributor writes nothing). The count is the grep, not the reach.
  "sync-worker/src/events/authorize.ts": 3,
  "sync-worker/src/events/route.ts": 1,
  "sync-worker/src/events/merge-sibling-route.ts": 1,
  "sync-worker/src/events/plan-route.ts": 1,
  "sync-worker/src/events/lane-read-wall.ts": 1,
  // AQU-2682: the audio routes apply the lane wall's own rule (Maintainer+ and
  // platform pass) and the events route's skip of the membership re-check for
  // a platform token. Copies of the two rules above, no new reach: a platform
  // view token is still a Viewer, refused writes by the role floors.
  "sync-worker/src/audio-write-guard.ts": 1,
  "sync-worker/src/events/source-audio-access.ts": 1,
  "sync-worker/src/events/source-audio-access-route.ts": 1,
  // AQU-2935: liveWriteGrantRefusal, the live membership re-check for the
  // write routes outside POST /events (bulk import, batch publish, source
  // upload + artifact bindings, audio and cell-attachment uploads/deletes).
  // A copy of the events route's skip above, no new reach: those routes made
  // no live re-check at all before, so a platform token passes exactly as it
  // did, and every call site sits behind a role floor of Contributor or
  // higher, which the AQU-2003 platform view token (Viewer) never clears.
  "sync-worker/src/events/membership.ts": 1,
}

describe("platform-source sync tokens are minted only behind elevation", () => {
  const authSrc = walk(path.join(REPO, "auth-worker/src"))

  it("every module that can emit src: \"platform\" is a declared minter", () => {
    const found = authSrc
      .filter((f) => {
        const src = stripComments(readFileSync(f, "utf8"))
        return (
          src.includes("sign(") &&
          /aud:\s*["']sync["']/.test(src) &&
          /^\s*src:/m.test(src)
        )
      })
      .map(rel)
      .sort()
    expect(found).toEqual(Object.keys(MINTERS).sort())
  })

  it.each(Object.entries(MINTERS))("%s is still gated (%s)", (file, { assert }) => {
    assert(stripComments(read(file)))
  })

  it("every caller of the mint core has decided about platformElevated", () => {
    const callers = authSrc
      .filter((f) => rel(f) !== "auth-worker/src/services/sync-token-mint.ts")
      .filter((f) => stripComments(readFileSync(f, "utf8")).includes("mintSyncTokenForUser("))
      .map(rel)
      .sort()
    expect(callers).toEqual(Object.keys(MINT_CALLERS).sort())
  })

  it.each(Object.entries(MINT_CALLERS))("%s honours its declared decision: %s", (file, decision) => {
    const src = stripComments(read(file))
    if (decision === "gated") {
      expect(src).toContain("platformElevated")
      expect(src).toContain("hasActiveElevation")
      // AQU-2003: the route is the ONE caller that opts into the Viewer view.
      expect(src).toContain("platformViewWithoutElevation: true")
    } else {
      // Must NOT quietly start asserting elevation it cannot observe.
      expect(src).not.toContain("platformElevated")
      // ... nor hand a write-capable harness a platform token of any level.
      expect(src).not.toContain("platformViewWithoutElevation")
    }
  })
})

/**
 * The paths OPS-44 closed beyond the sync-token mint: each hands out, or
 * discloses, something that OUTLIVES or ESCAPES the session, so a later
 * elevation check cannot reach it. Each must still de-escalate un-elevated
 * admin authority before deciding.
 */
const DE_ESCALATED: Record<string, readonly string[]> = {
  // A PAT outlives the session that minted it: an un-elevated admin could
  // otherwise hold a permanent cross-tenant credential, pii/act included.
  "auth-worker/src/routes/credentials.ts": [
    "roleWithoutUnelevatedAdmin",
    "orgLevelWithoutUnelevatedAdmin",
  ],
  // The unredacted branch returns the org's live vendor API keys (D7).
  "auth-worker/src/routes/org-settings.ts": ["hasActiveElevation", "getOrgMemberRole"],
  // Irreversible cross-tenant fold, both sides.
  "auth-worker/src/routes/merge-sibling.ts": ["roleWithoutUnelevatedAdmin"],
  // OPS-47: approving mints a changeset_confirmations row that the AGENT's
  // credential consumes later (sync-worker external/commit-gates.ts), so the
  // write lands on a principal no elevation check can reach — and it is the
  // ONE human gate in front of it. Rejecting and assigning write to another
  // tenant's staged plan directly. The read stays open, per AQU-2003.
  "auth-worker/src/routes/changeset-approvals.ts": ["roleWithoutUnelevatedAdmin"],
  // OPS-49: the ONE authorization decision made by all three progress-sync
  // routers (monday / airtable / langquest). Their MAINTAINER floors do not
  // guard a row — they guard WHERE a project's progress leaves Aquilla and ON
  // WHOSE credential. A link written here outlives the session and the
  // five-minute cron keeps pushing project names, languages, completion
  // figures and the `translators` username list to the configured third party,
  // so an un-elevated admin could open a standing egress channel on any
  // tenant. The member-level status read (minRole == null) is NOT narrowed,
  // per AQU-2003.
  "auth-worker/src/routes/_integration-helpers.ts": [
    "roleWithoutUnelevatedAdmin",
    "orgLevelWithoutUnelevatedAdmin",
  ],
}

/** The routers whose only authorization decision is that shared guard pair. */
const INTEGRATION_ROUTERS = [
  "auth-worker/src/routes/monday.ts",
  "auth-worker/src/routes/airtable.ts",
  "auth-worker/src/routes/langquest.ts",
]

describe("admin authority is de-escalated on the paths that escape the session", () => {
  it.each(Object.entries(DE_ESCALATED))("%s still de-escalates", (file, symbols) => {
    const src = stripComments(read(file))
    for (const symbol of symbols) expect(src).toContain(symbol)
  })

  it("the changeset approval surface narrows its three WRITES and not its read (OPS-47)", () => {
    const src = stripComments(read("auth-worker/src/routes/changeset-approvals.ts"))
    // approve / reject pass narrowAdmin=true through the shared authority check;
    // the approval read passes false.
    expect(src).toContain('authorityDenied(c, user, cs, "approve", true)')
    expect(src).toContain('authorityDenied(c, user, cs, "reject", true)')
    expect(src).toContain('authorityDenied(c, user, cs, "view", false)')
    // assign resolves its own floor (the org's assignment policy), so it
    // narrows at its own call site rather than through authorityDenied.
    expect(src.match(/roleWithoutUnelevatedAdmin\(/g) ?? []).toHaveLength(2)
  })

  it("the integration guards narrow an asserted floor and leave the status read open (OPS-49)", () => {
    const src = stripComments(read("auth-worker/src/routes/_integration-helpers.ts"))
    // Both guards answer the member-level read BEFORE de-escalating, so
    // AQU-2003's cross-tenant read-only posture is unchanged...
    expect(src.match(/if \(minRole == null\) return/g) ?? []).toHaveLength(2)
    // ... and narrow on every path that asserts one.
    expect(src).toContain("orgLevelWithoutUnelevatedAdmin(c, orgId, user, effective)")
    expect(src).toContain("roleWithoutUnelevatedAdmin(c, user, projectId, role)")
  })

  it("the integration routers make no authorization decision of their own (OPS-49)", () => {
    // If a route in one of these files resolved a role directly it would skip
    // the gate above, so the guard pair would stop being the whole story.
    for (const file of INTEGRATION_ROUTERS) {
      const src = stripComments(read(file))
      for (const resolver of [
        "resolveProjectRole",
        "getEffectiveOrgRole",
        "getOrgMemberRole",
      ]) {
        expect(`${file}: ${resolver}`).toBe(
          `${file}: ${src.includes(resolver) ? `UNGATED ${resolver}` : resolver}`,
        )
      }
    }
  })

  it("the de-escalation helpers only ever NARROW, never widen", () => {
    const gate = stripComments(read("auth-worker/src/services/elevation-gate.ts"))
    // Both helpers must return the de-escalated answer on the un-elevated
    // branch; an early `return callerRole` after the elevation check would
    // silently restore admin power.
    // OPS-51 threads `opts` through so a caller that resolved with the archive
    // rule off (source-linking's router) does not de-escalate an operator who
    // genuinely owns a TRASHED project down to no access. Still the genuine
    // lookup on the un-elevated branch, which is what this pins.
    expect(gate).toContain("resolveGenuineProjectRole(c.env, user, projectId, opts)")
    expect(gate).toContain("getOrgMemberRole(c.env, orgId, user.id)")
  })
})

describe("the reach of a platform-source token stays measured", () => {
  it("authorize() keeps the explicit read-only rule for the platform view token (AQU-2003)", () => {
    const src = stripComments(read("sync-worker/src/events/authorize.ts"))
    // Once for the project-scoped branch, once for the file-scoped branch.
    expect(src.match(/refusePlatformView\(tokenClaims\)/g) ?? []).toHaveLength(2)
    expect(src).toMatch(/claims\.src === 'platform' && claims\.role < ROLE\.CONTRIBUTOR/)
  })

  it("the sync-worker's platform exemptions match the ledger", () => {
    const counts: Record<string, number> = {}
    for (const f of walk(path.join(REPO, "sync-worker/src"))) {
      const hits = stripComments(readFileSync(f, "utf8")).match(
        /(===|!==)\s*['"]platform['"]/g,
      )
      if (hits) counts[rel(f)] = hits.length
    }
    expect(counts).toEqual(EXEMPTIONS)
  })
})

// ──────────────────────────────────────────────────────────────────────────
// OPS-52 (closes OPS-50 §1): the elevation census, as an assertion.
//
// OPS-45 measured how many auth-worker route modules make an elevation
// decision and how many make none; OPS-48 separated their writes from their
// reads and ranked what to decide next; OPS-50 found that the census method
// could not see a decision once AQU-804 moved it into a shared guard, and
// named the fix — "the census belongs in the drift guard, not in a document …
// making it an assertion that fails when a new undecided module appears is
// the follow-up, and it is the only thing that stops this ledger decaying
// between passes."
//
// This is that assertion. Every route module that reaches a role a platform
// operator can win must appear in LEDGER with one of three states:
//
//   "decides"    — makes the elevation decision itself. The assertion checks a
//                  decision symbol is still present, so a refactor that drops
//                  it fails here rather than in the next hand-run pass.
//   "delegates"  — its authorization is a helper that decides (OPS-49's guard
//                  pair). The assertion checks it resolves NO role of its own,
//                  so a new route in it cannot sidestep the guard.
//   "undecided"  — reaches platform-winnable power and makes no elevation
//                  decision. NOT a clean bill: it is the open queue, carried
//                  here so it is counted rather than re-derived. OPS-48's
//                  ranked writes are annotated.
//
// A module that is in none of the three fails the first assertion. That is the
// whole point: the next route to reach a platform-winnable role cannot default
// into the undecided set silently.
//
// What this does NOT claim: that an "undecided" module is safe, or that a
// "decides" module decided correctly. It is a coverage ledger over source
// text. The behavioural tests are the per-finding suites
// (admin-membership-elevation, merge-sibling, changeset-approval-elevation,
// integration-guard-elevation, source-linking-elevation).
// ──────────────────────────────────────────────────────────────────────────

/** Resolvers that can hand back a role a platform operator wins (level 700). */
const PLATFORM_WINNABLE_RESOLVERS = [
  "resolveProjectRole",
  "resolveProjectRoleIncludingArchived",
  "resolveProjectRoles",
  "resolveOrgWriteRole",
  "getEffectiveOrgRole",
  "isPlatformAdmin",
] as const

/** Symbols that constitute making an elevation decision. */
const DECISION_SYMBOLS = [
  "roleWithoutUnelevatedAdmin",
  "orgLevelWithoutUnelevatedAdmin",
  "projectElevationDenial",
  "hasActiveElevation",
  "requireAdminElevation",
  "resolveProjectWriteRole",
] as const

type LedgerState = "decides" | "delegates" | "undecided"

/**
 * OPS-60: modules recorded as `delegates` that nonetheless resolve a role
 * directly, because the resolve asks about a THIRD PARTY rather than about the
 * caller. Each entry pins the function the resolve must stay inside and how
 * many call sites there may be, so a second one — which could be a caller gate
 * sidestepping the shared helper — fails the assertion instead of inheriting
 * this exemption.
 */
const TARGET_LOOKUPS: Record<string, { fn: string; resolver: string; calls: number }> = {
  // `resolveAssignee` answers "can this username be ASKED a question on this
  // project", not "may the caller write" — any level will do, deliberately,
  // because a VIEWER who knows the language is exactly the expert a handoff
  // wants. The caller's own authority is `requireWriteRole` in the helper.
  //
  // Recorded as an OPS-60 residual: because `resolveProjectRole` contributes
  // 700 for every platform operator, this lookup answers truthy for an
  // operator on EVERY project, so any operator can always be named as the
  // expert on any tenant's handoff. That is an un-elevated platform
  // contribution reaching a product decision, but it grants the operator
  // nothing they could not already read, so it is reported, not patched.
  "team-handoffs.ts": { fn: "resolveAssignee", resolver: "resolveProjectRole", calls: 1 },
}

/**
 * One recorded state per route module. Paths are relative to
 * auth-worker/src/routes. Keep the comments: they are the decision, and the
 * next pass reads them before re-deciding anything.
 */
const LEDGER: Record<string, LedgerState> = {
  // ── decides (38) ───────────────────────────────────────────────────────
  "_integration-helpers.ts": "decides", // OPS-49, for all three routers below
  "_contextual-helpers.ts": "decides", // OPS-60, for all five contextual/team routers below
  "access-links.ts": "decides",
  "agent-artifacts.ts": "decides", // AQU-2885 (the R2 upload, via resolveProjectWriteRole)
  "agent-memory.ts": "decides", // AQU-2885 (memory writes + decision approval, which reaches translationInstructions)
  "agent-connect.ts": "decides",
  "ai-smart-edits.ts": "decides", // OPS-64 (the feedback row that steers the scorer, at a VIEWER floor, and the paid /llm call billed to the PROJECT's org)
  "ai-transcript-cleanup.ts": "decides", // OPS-64 (a line-for-line copy of /llm's paid preamble, closed in the same pass)
  "agent.ts": "decides", // OPS-65 (the run start: stages changesets, spends the "agent" rail, and carries role.level into the loop as stageCtx.roleLevel. GET /runs stays a read)
  "chat.ts": "decides", // OPS-65 (the ONE that de-attributes rather than refusing: the role decides who pays, so stripping it drops the spend to org 0 instead of a tenant ledger)
  "import-classify.ts": "decides", // OPS-65 (the paid classifier /llm call the smart-edits preamble was copied FROM)
  "import-recording-names.ts": "decides", // OPS-65 (both halves: the paid ask, and the saved-rule writes whose project floor AND org-member check were each platform-winnable)
  "transcription.ts": "decides", // OPS-65 (the paid "gpu" rail: POST /transcriptions and the warm-up. /status is the read, split inside memberMay — see PAID_RAIL_GATES)
  "changeset-approvals.ts": "decides", // OPS-47
  "email-change.ts": "decides", // AQU-957: moving an admin email grant requires active elevation; bootstrap grants require operator coordination.
  "credentials.ts": "decides", // OPS-44 (a PAT outlives the session)
  "invites.ts": "decides",
  "knowledge.ts": "decides", // OPS-58 (retrieved content that copies itself across the live downstream chain, and a delete that destroys the R2 original)
  "mcp-oauth.ts": "decides", // AQU-2504 (connector support access, a cross-tenant READ grant on a long-lived token)
  "member-scopes.ts": "decides", // OPS-56 (the lane grant rows the read wall enforces, written by one PUT)
  "merge-sibling.ts": "decides", // OPS-44 (irreversible fold)
  "org-access-person.ts": "decides", // The inspector supplies the roster’s live elevation check.
  "org-access-lanes.ts": "decides", // AQU-2322 (one lane grant row at a time; projectElevationDenial after the visibility gate)
  "org-access.ts": "decides", // AQU-2318 follow-up (pending invites on the access tree, gated like the invite lists)
  "org-files.ts": "decides", // orgLevelWithoutUnelevatedAdmin + roleWithoutUnelevatedAdmin on org files tree & project subscriptions
  "org-fonts.ts": "decides", // the org's licensed font files: orgLevelWithoutUnelevatedAdmin for members, roleWithoutUnelevatedAdmin for a project-only reader
  "org-image.ts": "decides", // AQU-3014 (upload and remove the org picture; orgLevelWithoutUnelevatedAdmin). The GET is public by design.
  "org-settings.ts": "decides", // D7 (the org's live vendor keys)
  "orgs.ts": "decides",
  "project-members.ts": "decides", // AQU-1322's original eleven
  "project-settings.ts": "decides", // OPS-62 (SEVEN writes, not OPS-48's "1": the settings blob, five lane-row writes, and the split-cast copy)
  "project-tts-settings.ts": "decides", // AQU-2940 (one voice or cast item per write; roleWithoutUnelevatedAdmin before the same gates the settings PATCH applies to ttsSettings)
  "projects.ts": "decides", // AQU-1322
  "scene-briefs.ts": "decides", // AQU-2885 (brief writes via resolveProjectWriteRole)
  "source-linking.ts": "decides", // OPS-51 (the hard delete, and the link)
  "style-rules.ts": "decides", // AQU-2885 (style-rule writes via resolveProjectWriteRole)
  "sync-token.ts": "decides", // OPS-44 (the mint)
  "termbase-subscriptions.ts": "decides", // OPS-53 (the org's consent flag, and the standing Q19 grant)

  // ── delegates to _integration-helpers' guard pair (3) ──────────────────
  "airtable.ts": "delegates",
  "langquest.ts": "delegates",
  "monday.ts": "delegates",

  // ── delegates to _contextual-helpers' requireWriteRole (5) — OPS-60 ────
  // The four below were absent from this ledger until OPS-60: they resolve no
  // role of their own, so the census could not see that their floors were
  // satisfied by platform power through the shared helper. team-handoffs.ts
  // WAS listed (undecided) only because it also resolves a role directly —
  // for the assignee, not the caller; see TARGET_LOOKUPS.
  "contextual.ts": "delegates", // 7 writes: runs, run actions, steering, react-check, draft review, segmentation PUT + generate
  "contextual-bible-check.ts": "delegates", // 1 write, metered into agent_cost_meter
  "contextual-decisions.ts": "delegates", // 2 writes: decision actions + the profile-slot answer floor
  "team.ts": "delegates", // 1 write: POST /team/messages
  "team-handoffs.ts": "delegates", // 2 writes: raise + assign/answer/resume

  // ── undecided (18) — the open queue, not a clean bill ──────────────────
  // OPS-48's ranked remainder, with its write counts. source-linking.ts was
  // the head of this list and is now decided (OPS-51), then
  // termbase-subscriptions.ts (OPS-53), then member-scopes.ts (OPS-56), then
  // knowledge.ts (OPS-58 — which turned out to be SIX writes across two
  // routers, not OPS-48's "2": the project router and the org router each
  // carry upload/delete/reindex), then team-handoffs.ts — which OPS-60
  // resolved not on its own but by gating the shared helper behind it,
  // taking its 1 ranked write and twelve more the ledger could not see.
  //
  // `ai-interventions.ts` is the new head by OPS-48's ranking, but read the
  // class finding below first — it, not the ranking, is what should drive the
  // next pass.
  //
  // OPS-64 opened `ai-smart-edits.ts` and found the handed-forward note wrong
  // in two ways, both worth recording because they are errors of KIND, not of
  // count (OPS-58, OPS-60 and OPS-62 were all miscounts):
  //
  //   * "platform power is not even needed to be *admitted*" was false. An
  //     operator holds no genuine grant on a tenant project, so
  //     `resolveProjectRole` answers null without the platform contribution
  //     and the route refuses. At a VIEWER floor platform power is not
  //     redundant — it is the ONLY thing that admits them. A low floor made
  //     the finding look smaller than it was; it made it larger.
  //   * "two of them (`/suggest`, `/llm`) are paid model calls" conflated two
  //     payers. `/suggest`'s Jev call is pinned, platform-paid and outside the
  //     credit guard (the router says so in its header), bounded by a window
  //     keyed on the CALLER's id. `/llm` is billed to the org read off the
  //     PROJECT. Only one of the two spends a tenant's money, and it is the
  //     only one of the two this arc's "spends the tenant's money" framing
  //     applies to.
  //
  // THE CLASS FINDING. OPS-64's fix is a one-line resolver swap, and a grep
  // for its exact shape — `SELECT org_id FROM projects` feeding
  // `admitPaidCall`/`creditGuard`, with the floor resolved by bare
  // `resolveProjectRole` — matched SEVEN more modules at this commit.
  // `ai-transcript-cleanup.ts` was a line-for-line copy of the /llm preamble
  // (same CONTRIBUTOR floor, same refusal wording, same rail) and is closed
  // here. The remaining five are listed below with the reason each needs its
  // own judgment rather than the same swap:
  //
  //   * ai-transcript-cleanup.ts — CLOSED by OPS-64, see above.
  //   * import-classify.ts — paid, floor `MIN_IMPORT_ROLE`. The /llm route's
  //     own billing comment names this module as the shape it copied, so the
  //     two should be gated by the same hand.
  //   * agent.ts — TWO resolve sites (a run start and a second at :756), and
  //     an agent run is the surface AQU-2885 and OPS-60 both touched from
  //     other sides. Needs its run-scoped env understood before it is gated.
  //   * chat.ts — paid, and `projectId` is OPTIONAL there (project-less chat
  //     bills org 0), so the gate must not refuse the no-project path.
  //   * import-recording-names.ts — THREE resolve sites across two floors
  //     (`MIN_ASK_ROLE`, `MIN_READ_ROLE`); #1763 already recorded it as
  //     resolving roles and deciding nothing.
  //   * transcription.ts — four sites at `TRANSCRIBE_MIN_ROLE`, and its
  //     refusal bodies differ between sites (`forbidden` vs
  //     `permission_denied`), which a careless swap would homogenise.
  //
  // Measured by grep over route registrations and their floors at this commit,
  // the method OPS-62 introduced — a better starting point than OPS-48's
  // ranking, still not evidence of how much:
  //
  //   * ai-interventions.ts — 1 POST (CONTRIBUTOR) that puts R2 trace bytes +
  //     2 GETs (VIEWER). OPS-48's count looks right here, for once.
  //   * edit-history.ts — recorded below among "reads", and it has a PUT.
  //     The floor is VIEWER on both its routes, so it is the same
  //     write-at-a-Viewer-floor shape OPS-64 just closed on `/feedback` —
  //     but `writeEditHistory` keys on the CALLER's own user id, so an
  //     operator writes their own undo history, not a tenant's. Recorded as
  //     a misclassification of kind with a self-scoped harm, not as a hole.
  "ai-interventions.ts": "undecided", // 1 write (CONTRIBUTOR)
  // The rest: reads, AI proxies and helpers OPS-48 did not rank as writes.
  // Unread by this series as elevation surfaces — which is the state this
  // ledger exists to keep visible, not a judgment that they are fine.
  "access-audit.ts": "undecided",
  "agent-sessions.ts": "undecided",
  "ai-harmonize.ts": "undecided",
  "ai-passage-tags.ts": "undecided",
  "ai-seams.ts": "undecided",
  "aquifer.ts": "undecided",
  "billing-workspace.ts": "undecided",
  "billing.ts": "undecided",
  "edit-history.ts": "undecided",
  "feedback.ts": "undecided",
  "import-sandbox.ts": "undecided",
  "org-comments.ts": "undecided", // Read-only. Org and project roles can include platform power.
  "tools-build.ts": "undecided",
  "tools-web.ts": "undecided",
  "tools.ts": "undecided",
  "usage.ts": "undecided",
  "users.ts": "undecided",
}

describe("the platform-elevation census is an assertion, not a document (OPS-52)", () => {
  const ROUTES = path.join(REPO, "auth-worker/src/routes")
  const routeRel = (p: string) => path.relative(ROUTES, p).replace(/\\/g, "/")
  const sources = new Map(
    walk(ROUTES).map((f) => [routeRel(f), stripComments(readFileSync(f, "utf8"))]),
  )

  /**
   * Reaches platform-winnable power: resolves such a role, delegates to a
   * shared guard that does, or makes an elevation decision about one.
   *
   * The third arm matters — routes/sync-token.ts resolves nothing itself (the
   * mint core does) and would otherwise fall out of the ledger entirely while
   * being the very path OPS-44 closed.
   */
  const reachesDirectly = (src: string): boolean =>
    PLATFORM_WINNABLE_RESOLVERS.some((r) => new RegExp(`\\b${r}\\s*\\(`).test(src)) ||
    /\b(orgGuard|projectGuard)\s*\(/.test(src) ||
    DECISION_SYMBOLS.some((d) => new RegExp(`\\b${d}\\s*\\(`).test(src))

  /**
   * OPS-60: the `_`-prefixed helper modules a module pulls its gates from.
   *
   * WHY THIS ARM EXISTS. OPS-50 found that this census could not see a
   * DECISION once AQU-804 moved it into a shared guard. The mirror of that
   * blind spot was still open: it could not see REACH either. Four route
   * modules — contextual.ts, contextual-bible-check.ts,
   * contextual-decisions.ts and team.ts — resolve no role of their own and
   * named no decision symbol, so `reachesDirectly` was false for all four and
   * they were absent from the ledger entirely. Their thirteen writes were
   * nonetheless satisfied by platform power alone, through
   * `_contextual-helpers.ts`'s `requireRole`, and the ledger counted that
   * helper as ONE undecided row while four of its five callers were invisible.
   * The denominator this series has been quoting was 55; it was 59.
   *
   * Only `_`-prefixed modules are followed, which is this repo's own
   * convention for "an internal helper module, not a router of its own"
   * (`_contextual-helpers.ts`, `_integration-helpers.ts` both say so in their
   * headers). Following every local import instead would pull in
   * knowledge-internal.ts, which imports `handleUpload` from knowledge.ts for
   * the bytes and re-resolves its own role through
   * `resolveProjectRoleShared` WITHOUT passing `adminEmails` — so it reaches
   * no platform-winnable role, and listing it would be a false positive.
   */
  const helperImportsOf = (name: string): string[] => {
    const src = sources.get(name) ?? ""
    const dir = path.posix.dirname(name)
    const out: string[] = []
    for (const m of src.matchAll(/from\s+"(\.\/[^"]+)"/g)) {
      const target = `${path.posix.normalize(path.posix.join(dir, m[1]))}.ts`
      if (sources.has(target) && path.posix.basename(target).startsWith("_")) out.push(target)
    }
    return out
  }

  const reaches = (name: string, seen: Set<string> = new Set()): boolean => {
    if (seen.has(name)) return false
    seen.add(name)
    if (reachesDirectly(sources.get(name) ?? "")) return true
    return helperImportsOf(name).some((dep) => reaches(dep, seen))
  }

  it("every route module that reaches platform-winnable power has a recorded state", () => {
    const found = [...sources.keys()].filter((name) => reaches(name)).sort()
    // Fails in BOTH directions on purpose: a new module that reaches a
    // platform-winnable role must be added with a state, and a module that
    // stops reaching one must be removed rather than left as a stale row.
    expect(found).toEqual(Object.keys(LEDGER).sort())
  })

  it("every module recorded as deciding still makes a decision", () => {
    for (const [name, state] of Object.entries(LEDGER)) {
      if (state !== "decides") continue
      const src = sources.get(name)
      expect(src, `${name} is in the ledger but not on disk`).toBeDefined()
      const decisions = DECISION_SYMBOLS.filter((d) =>
        new RegExp(`\\b${d}\\s*\\(`).test(src as string),
      )
      expect(`${name}: ${decisions.join(",") || "NO DECISION"}`).toBe(
        `${name}: ${decisions.join(",")}`,
      )
      expect(decisions.length, `${name} records "decides" but makes no decision`).toBeGreaterThan(0)
    }
  })

  it("every module recorded as delegating resolves no role of its own", () => {
    // Same rule as the OPS-49 pin above, applied from the ledger so a fourth
    // delegating router inherits it without a new test.
    for (const [name, state] of Object.entries(LEDGER)) {
      if (state !== "delegates") continue
      const src = sources.get(name) as string
      const own = PLATFORM_WINNABLE_RESOLVERS.filter((r) =>
        new RegExp(`\\b${r}\\s*\\(`).test(src),
      )
      // OPS-60: a documented third-party lookup is not a caller gate. The
      // exemption is narrow on purpose — the resolver must be the recorded
      // one, its helper must still exist, and the call count must match.
      const allowed = TARGET_LOOKUPS[name]
      if (allowed && own.length === 1 && own[0] === allowed.resolver) {
        expect(src, `${name}: ${allowed.fn} is gone`).toContain(`function ${allowed.fn}(`)
        const calls = (src.match(new RegExp(`\\b${allowed.resolver}\\s*\\(`, "g")) ?? []).length
        expect(
          `${name}: ${calls} ${allowed.resolver} call(s)`,
          `a new ${allowed.resolver} call appeared in ${name} — if it gates the CALLER it belongs behind requireWriteRole, not under the ${allowed.fn} exemption`,
        ).toBe(`${name}: ${allowed.calls} ${allowed.resolver} call(s)`)
        continue
      }
      expect(`${name}: ${own.length ? `UNGATED ${own.join(",")}` : "delegates"}`).toBe(
        `${name}: delegates`,
      )
    }
  })

  it("every module recorded as undecided still makes no decision", () => {
    // The other direction: a module that quietly STARTS deciding should be
    // promoted in the ledger, so the count below stays true and the next pass
    // does not spend its budget re-deciding something already closed.
    for (const [name, state] of Object.entries(LEDGER)) {
      if (state !== "undecided") continue
      const src = sources.get(name) as string
      const decisions = DECISION_SYMBOLS.filter((d) =>
        new RegExp(`\\b${d}\\s*\\(`).test(src),
      )
      expect(`${name}: ${decisions.length ? `NOW DECIDES (${decisions.join(",")})` : "undecided"}`).toBe(
        `${name}: undecided`,
      )
    }
  })

  /**
   * OPS-60: the read/write split inside the five routers that delegate to
   * `_contextual-helpers.ts`.
   *
   * The ledger states above record that these modules delegate; they cannot
   * record WHICH helper each call site reached, and the helper exports two —
   * `requireRole` (reads: platform power still passes, AQU-2003) and
   * `requireWriteRole` (writes: platform power is stripped unless elevated).
   * Three of the thirteen writes OPS-60 gated are not reachable in the
   * behavioural suite without a model round-trip (`POST /contextual/runs`,
   * `/react-check`, `/segmentation/generate`), so this is what keeps those
   * three closed, and what fails when a NEW write is added on the read gate.
   *
   * A changed count is not necessarily a bug — a new read legitimately moves
   * `reads`. It is a prompt to say which gate the new call site wanted, in a
   * file whose whole finding was thirteen writes behind a read gate.
   */
  const CONTEXTUAL_GATES: Record<string, { reads: number; writes: number }> = {
    "contextual.ts": { reads: 6, writes: 7 },
    "contextual-bible-check.ts": { reads: 0, writes: 1 },
    "contextual-decisions.ts": { reads: 1, writes: 2 },
    "team.ts": { reads: 2, writes: 1 },
    "team-handoffs.ts": { reads: 1, writes: 2 },
  }

  it("the contextual/team routers keep OPS-60's read/write gate split", () => {
    const count = (src: string, symbol: string) =>
      (src.match(new RegExp(`\\b${symbol}\\s*\\(`, "g")) ?? []).length
    const actual: Record<string, { reads: number; writes: number }> = {}
    for (const name of Object.keys(CONTEXTUAL_GATES)) {
      const src = sources.get(name)
      expect(src, `${name} is pinned but not on disk`).toBeDefined()
      actual[name] = {
        reads: count(src as string, "requireRole"),
        writes: count(src as string, "requireWriteRole"),
      }
    }
    expect(actual).toEqual(CONTEXTUAL_GATES)

    // The helper is the only place either gate may be defined, so a router
    // cannot quietly grow a local copy of `requireRole` the way knowledge.ts
    // had one before OPS-58 folded it in.
    for (const name of Object.keys(CONTEXTUAL_GATES)) {
      const src = sources.get(name) as string
      expect(`${name}: ${/function\s+require(Write)?Role\s*\(/.test(src) ? "LOCAL COPY" : "imports the gate"}`)
        .toBe(`${name}: imports the gate`)
    }

    // And the write gate must actually strip platform power.
    const helper = sources.get("_contextual-helpers.ts") as string
    expect(helper).toContain("roleWithoutUnelevatedAdmin(")
    expect(helper).toContain("elevation required to ")
  })

  /**
   * OPS-62: the read/write split inside project-settings.ts.
   *
   * Same reason as CONTEXTUAL_GATES above, one router down. The language floor
   * is reached through two local helpers — `denyLanguageWrite` (the two READS
   * AQU-2003 leaves open to an un-elevated operator: `/lanes/grant-candidates`
   * and `/lanes/:laneId/last-change`) and `denyLanguageWriteOrElevation` (the
   * five lane-row WRITES, where platform power is stripped unless elevated).
   * The ledger's `decides` row cannot record which call site reached which, so
   * the counts are pinned here: a new lane write added on the read helper
   * fails this assertion instead of shipping open.
   *
   * A changed count is not necessarily a bug. It is a prompt to say which gate
   * the new call site wanted, in a file whose whole finding was five lane
   * writes and a settings blob resting on platform power.
   */
  const PROJECT_SETTINGS_GATES = { reads: 2, writes: 5 } as const

  /**
   * OPS-64, the same idea one router along: `ai-smart-edits.ts` has three
   * POSTs and the split between them is the whole finding — `/suggest` is a
   * read that stays open under AQU-2003, while `/feedback` (a VIEWER floor)
   * and `/llm` (a CONTRIBUTOR floor, billed to the project's org) are writes
   * that strip platform power. A fourth POST added on the read resolver fails
   * this assertion instead of shipping open.
   *
   * `/feedback` is the first write this arc has gated at a VIEWER floor, so
   * the floor is no longer a proxy for "is this a write".
   */
  const SMART_EDITS_GATES = { reads: 1, writes: 2 } as const

  it("ai-smart-edits.ts keeps OPS-64's read/write resolver split", () => {
    const src = sources.get("ai-smart-edits.ts") as string
    expect(src, "ai-smart-edits.ts is pinned but not on disk").toBeDefined()
    const count = (symbol: string) =>
      (src.match(new RegExp(`\\b${symbol}\\s*\\(`, "g")) ?? []).length
    // resolveProjectWriteRole contains neither name as a prefix match: the
    // regex requires `(` straight after the name.
    expect({ reads: count("resolveProjectRole"), writes: count("resolveProjectWriteRole") })
      .toEqual(SMART_EDITS_GATES)

    // The sibling closed in the same pass resolves its one paid write the same
    // way, and keeps no bare read resolver at all.
    const sibling = sources.get("ai-transcript-cleanup.ts") as string
    expect(sibling, "ai-transcript-cleanup.ts is pinned but not on disk").toBeDefined()
    expect((sibling.match(/resolveProjectWriteRole\(/g) ?? []).length).toBe(1)
    expect(sibling).not.toMatch(/\bresolveProjectRole\s*\(/)
  })

  /**
   * OPS-65: the same split across the five paid AI rails OPS-64 handed
   * forward, pinned together because they are one CLASS and not five
   * coincidences. Every one of them reads the payer off the project
   * (`SELECT org_id FROM projects` → `admitPaidCall`/`creditGuard`) while the
   * authority came from a resolver that hands a platform operator 700, so the
   * two facts met in each of them.
   *
   * What this guard is for: a sixth paid rail added to any of these modules on
   * the bare read resolver fails here, in the pass that adds it, instead of
   * being found by the next grep. A changed count is not automatically a bug —
   * a new genuine read moves `reads` — it is a prompt to say which resolver the
   * new call site wanted.
   *
   * Two of the five keep a deliberate bare `resolveProjectRole`:
   *   * agent.ts — GET /runs, a read-only acceptance rollup.
   *   * transcription.ts — the read branch of `memberMay`, which serves BOTH
   *     `POST …/warm` (starts a paid GPU container: a write) and
   *     `GET …/status` (a read). That helper is why the decision could not
   *     simply be moved inside it.
   *
   * transcription.ts also holds two `resolveProjectRoleShared` call sites for
   * its SYNC_SECRET_KEY-authenticated internal twins. Those resolve a role for
   * a userId the internal caller supplies, with no session that could be
   * elevated, so they are outside this rule rather than exempt from it — which
   * is why this pass gated two sites in that file and not the "four" the
   * handed-forward note counted.
   */
  const PAID_RAIL_GATES: Record<string, { reads: number; writes: number }> = {
    "import-classify.ts": { reads: 0, writes: 1 },
    "import-recording-names.ts": { reads: 1, writes: 2 },
    "transcription.ts": { reads: 1, writes: 2 },
    "agent.ts": { reads: 1, writes: 1 },
    "chat.ts": { reads: 0, writes: 1 },
  }

  it("the paid AI rails keep OPS-65's read/write resolver split", () => {
    const actual: Record<string, { reads: number; writes: number }> = {}
    for (const name of Object.keys(PAID_RAIL_GATES)) {
      const src = sources.get(name)
      expect(src, `${name} is pinned but not on disk`).toBeDefined()
      const count = (symbol: string) =>
        ((src as string).match(new RegExp(`\\b${symbol}\\s*\\(`, "g")) ?? []).length
      actual[name] = {
        reads: count("resolveProjectRole"),
        writes: count("resolveProjectWriteRole"),
      }
    }
    expect(actual).toEqual(PAID_RAIL_GATES)

    // import-recording-names.ts is the one whose gate has TWO platform-winnable
    // halves, and stripping only the project floor leaves it open: an operator
    // who genuinely holds Project Lead on a tenant project clears that floor,
    // and `getEffectiveOrgRole` then answers max(membership ?? 0, 700) for the
    // org-member check that was supposed to stop them.
    const names = sources.get("import-recording-names.ts") as string
    expect(names).toContain("orgLevelWithoutUnelevatedAdmin(")

    // And `canKeep` on the saved-rule READ must keep asking the write gate
    // itself rather than mirroring its logic — mirroring is what let it drift.
    expect(names).toMatch(/canKeep\s*=\s*\(await mayChangeSaved\(/)
  })


  it("project-settings.ts keeps OPS-62's read/write gate split", () => {
    const src = sources.get("project-settings.ts") as string
    expect(src, "project-settings.ts is pinned but not on disk").toBeDefined()
    const count = (symbol: string) =>
      (src.match(new RegExp(`\\b${symbol}\\s*\\(`, "g")) ?? []).length
    // The two names do not overlap: the regex requires `(` straight after the
    // name, and `denyLanguageWriteOrElevation(` has `OrElevation` in between.
    // Each count is one definition plus its call sites, so drop the
    // definition.
    const writes = count("denyLanguageWriteOrElevation") - 1
    const reads = count("denyLanguageWrite") - 1
    expect({ reads, writes }).toEqual(PROJECT_SETTINGS_GATES)

    // And the three gates must actually strip platform power: the write
    // helper, the settings blob write, and the split-cast copy.
    expect(src).toContain("roleWithoutUnelevatedAdmin(")
    expect((src.match(/roleWithoutUnelevatedAdmin\(/g) ?? []).length).toBe(3)
    for (const wording of [
      "elevation required to change this project's languages with platform-admin access",
      "elevation required to change this project's settings with platform-admin access",
      "elevation required to copy voice casts onto split pieces with platform-admin access",
    ]) {
      expect(src).toContain(wording)
    }
  })

  it("the count is what the review series last reported", () => {
    const tally = (s: LedgerState) => Object.values(LEDGER).filter((v) => v === s).length
    // 10-26 re-measured 13 of 48 covered (deciding, or delegating to a guard
    // that decides) by exactly this method. OPS-51 adds source-linking.ts and
    // the denominator is 49: 16 of 49.
    // 11-05: #1763 adds import-recording-names.ts (undecided); 16 of 50.
    // 11-09: OPS-53 promotes termbase-subscriptions.ts; 17 of 50.
    // 11-10: AQU-2504 adds mcp-oauth.ts, already deciding on arrival — it is
    // where connector support access is granted, so it gates on
    // hasActiveElevation at consent rather than joining the undecided queue;
    // 18 of 51.
    // 11-12: AQU-957 adds email-change.ts with elevation before moving admin grants; 19 of 52.
    // 11-16: OPS-56 promotes member-scopes.ts — the lane grant rows the read
    // wall enforces are written here, and the PUT's two downstream level
    // guards now read the de-escalated role; 20 of 52.
    // 11-23: OPS-58 promotes knowledge.ts — six writes, not the two OPS-48
    // counted, because the org router carries its own upload/delete/reindex
    // behind a MAINTAINER floor that platform power clears just as the
    // project router's PROJECT_LEAD floor did; 21 of 52.
    // 11-24: AQU-2318 follow-up adds org-access.ts as a new deciding module —
    // pending invites on the access tree need the invite-list gates, and
    // platform power counts there only while elevated; 22 of 53.
    // 11-26: AQU-2322 adds org-access-lanes.ts, deciding on arrival
    // (projectElevationDenial after the visibility gate); 23 of 54.
    // AQU-2323: the person inspector checks roster elevation as well; 24 of 55.
    // 11-30: OPS-60 promotes _contextual-helpers.ts to deciding and records
    // its five callers as delegating. FOUR of those five were never in this
    // ledger at all — they resolve no role of their own, so the census was
    // blind to them while their thirteen writes rested on platform power (see
    // `helperImportsOf`). So the denominator moves 55 → 59 and the covered
    // count 24 → 30: +1 deciding, +5 delegating, −2 undecided.
    // AQU-2741 adds a read-only org comments route with no separate elevation decision.
    // 12-07: OPS-62 promotes project-settings.ts — the head of the undecided
    // queue, recorded by OPS-48 as "1 write" and in fact SEVEN: the settings
    // blob (maintainer floor, and the project's own visibility/import floors
    // live in it), five lane-row writes behind the org's languageEditMinRole
    // (create — which also writes lane grants — rename, records-audio,
    // delivers, archive), and the split-cast copy at PROJECT_LEAD; 31 of 60.
    // 12-08: AQU-2885 promotes agent-artifacts.ts, agent-memory.ts,
    // scene-briefs.ts and style-rules.ts — their writes now resolve through
    // resolveProjectWriteRole, so an unelevated operator can no longer approve
    // a decision memory into a tenant's translationInstructions; 35 of 60.
    // 12-14: OPS-64 promotes ai-smart-edits.ts (the head: a feedback row that
    // steers the scorer at a VIEWER floor, and a paid /llm call billed to the
    // project's org) and ai-transcript-cleanup.ts, which was a line-for-line
    // copy of that paid preamble. The grep that found the second matched five
    // more modules, recorded as the class finding in the queue block; 37 of 60.
    // 12-14: AQU-2940 adds project-tts-settings.ts, deciding on arrival: it
    // writes one voice or cast item at a time, and takes the de-escalated role
    // before the gates the settings PATCH applies to ttsSettings; 38 of 61.
    // 12-16: org-files.ts added, deciding on arrival (orgLevelWithoutUnelevatedAdmin + roleWithoutUnelevatedAdmin); 39 of 62.
    // 12-21: OPS-65 closes the CLASS OPS-64 found rather than the next module
    // by ranking — the five remaining paid AI rails that read the payer off
    // `SELECT org_id FROM projects` while resolving authority with a bare
    // `resolveProjectRole`: import-classify.ts, import-recording-names.ts,
    // transcription.ts, agent.ts and chat.ts. Three were not floor swaps:
    // chat.ts never refuses on the role (it decides WHO PAYS, so the strip
    // de-attributes to org 0), import-recording-names.ts needed its ORG half
    // stripped too (`getEffectiveOrgRole` answers max(membership, 700) for an
    // operator, so gating only the project floor left the gate open), and
    // transcription.ts's `memberMay` serves one write and one read; 44 of 62.
    // 12-22: AQU-3014 adds org-image.ts, deciding on arrival; 45 of 63.
    // 12-18: org-fonts.ts added, deciding on arrival: licensed font files are
    // read by org and project members only, and platform power reads or writes
    // them only while elevated; 46 of 64.
    expect({ decides: tally("decides"), delegates: tally("delegates"), undecided: tally("undecided") })
      .toEqual({ decides: 38, delegates: 8, undecided: 18 })
    expect(tally("decides") + tally("delegates") + tally("undecided")).toBe(
      Object.keys(LEDGER).length,
    )
  })
})
