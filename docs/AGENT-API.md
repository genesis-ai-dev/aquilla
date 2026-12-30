# Agent API — trusted commands, changesets, and autonomy modes (AQU-533)

Status: **draft v2, post-review** · 2026-07-13 · Ryder + Claude
Linear: [AQU-533](https://linear.app/frontierrandd/issue/AQU-533/expose-a-public-permission-checked-api-agentic-import-admin-partner)
Related: AQU-550 (Biblica), AQU-525 / AQU-532 (WAHA JSON import)

## Implementation status (2026-07-17)

This document is the **design spec**. For what is actually implemented and callable today, see
the practitioner guide: [`docs/api/agent-api.md`](api/agent-api.md) (plus
[`docs/api/examples/blackfoot-import.md`](api/examples/blackfoot-import.md) and
[`docs/api/openapi.yaml`](api/openapi.yaml)). The v1.1 follow-on slice (token UI, the three
remaining commands, commit idempotency) is tracked in
[`docs/superpowers/specs/2026-07-17-agent-api-v1.1-design.md`](superpowers/specs/2026-07-17-agent-api-v1.1-design.md).
Status against the §6 release gates:

| # | Gate | Status |
| --- | --- | --- |
| 1 | Credential creation, scoping, expiry, revocation | **Done** — `auth-worker/src/routes/credentials.ts`. As of v1.1, also mintable/revocable from the UI (Preferences → Account → "API tokens", `src/components/settings/ApiTokensSection.tsx`) — see the v1.1 design doc §1. |
| 2 | Read project state via MCP and REST | **Done** — `sync-worker/src/external/read-routes.ts`, `mcp-handlers.ts` |
| 3 | Update translations via commands + changesets | **Done.** `SetTranslation`/`PlanImport` since v1; as of v1.1, `CreateProject`, `UpdateProjectSettings`, and `LinkMedia` are also implemented and MCP-stageable (via the same `prepare_translations`/`confirm_changeset` tools) — see the v1.1 design doc §2 and `docs/api/agent-api.md` §4.1. `PlanImport` remains the only command with no MCP staging tool (REST-only). |
| 4 | Upload and preserve a source artifact | **Done**, but worker-proxied bytes, not signed URLs (D10 not yet built). As of v1.1, artifact upload also accepts `kind: audio` (for `LinkMedia`) via `x-artifact-kind: audio` — see the v1.1 design doc §3. |
| 5 | One supported end-to-end import: Blackfoot / USFM | **Done** via `PlanImport` (REST only, capped 5,000 cells/changeset) — see the worked example |
| 6 | Ask/act changeset behavior incl. one-time approval + `plan_stale` | **Done** — `sync-worker/src/external/{prepare,commit}.ts`, `auth-worker/src/routes/changeset-approvals.ts`, `src/pages/ApproveChangeset/`. As of v1.1, commit is also crash-safe: prepare-time ids + a `committing` status let a mid-commit retry resume without duplicating events/files — see the v1.1 design doc §4. |
| 7 | Permission-parity tests | **Done for the shipped command set** — `sync-worker/src/__tests__/external-permission-parity.test.ts` covers reads, `SetTranslation`, `PlanImport`, and (v1.1) `LinkMedia`; `CreateProject`/`UpdateProjectSettings` role/scope gates are covered in `external-project-commands.test.ts` instead of the shared parity matrix. |
| 8 | Provenance envelope + execution receipts | **Done.** Envelope stamped on every changeset-committed event (`SetTranslation`/`PlanImport`/`LinkMedia`); `channel` now distinguishes `"mcp"` vs `"rest"` (v1.1 — no longer hardcoded). `CreateProject`/`UpdateProjectSettings` are receipt-only and carry their provenance in the receipt itself (no `events.provenance` row — see `docs/api/agent-api.md` §6). There is still no separate audit ledger for reads/searches/discarded plans. |
| 9 | Minimal REST + MCP docs with one worked example | **Done** — `docs/api/agent-api.md`, `docs/api/openapi.yaml`, `docs/api/examples/blackfoot-import.md`, kept current through v1.1. |
| 10 | Cold-start test | **Not run** — no evidence of an executed cold-start session in this repo. Cold-start hardening landed 2026-07-21 after real-world agent feedback: unauthenticated discovery root (`GET /api/v1/external` — machine-readable API map), REST bootstrap pair (`GET /me`, `GET /projects`), JSON 404s with hints on unmatched external paths, teaching 401/405 messages, a `quickstart` in `get_capabilities`, and a hand-to-your-agent [`docs/api/QUICKSTART.md`](api/QUICKSTART.md). |

Also not yet implemented, called out explicitly rather than left silent: `run_checks`, jobs
(`get_job`), the job-shaped export pair (`prepare_export`/`get_export`), OAuth 2.1, and an MCP
staging tool for `PlanImport` (REST-only). Single-file **round-trip export ships** (AQU-858) as
one synchronous call instead of that pair — `export_file` (MCP) and
`GET .../files/:fileId/export` (REST), gated at the org export floor; a whole-project bundle
and target-format writers beyond the imported original are still open. Full detail in `docs/api/agent-api.md` §8 and the running list
in `docs/swarm/AGENT-API-TRACES.md`. Rate limiting is now complete: `/search` (2026-07-30 pen
test), changeset prepare/commit, and artifact upload (2026-08-20 pen test), plus `/me`,
`/projects`, project/file/cell GETs, artifact meta/content/inspect, and changeset GET/discard
(2026-08-27 pen test) are all throttled. AQU-1843 made every one of those checks a
single atomic counter upsert keyed on the credential's **owner** rather than the
credential — minting a second PAT no longer buys a second budget — and made the
money-spending and write routes fail *closed* when the limiter itself is unavailable,
while the free paginated reads keep failing open.

---

## 1. Product thesis and user outcomes

Aquilla exposes a **trusted command and changeset API**: one authenticated domain
command layer, with MCP as the agent-facing adapter and REST as the integration-facing
adapter. External agents (Claude Code, Codex, WAHA's Hermes) and partner systems drive
translation projects end-to-end — discover capabilities, read, stage, verify, commit,
export — with every mutation permission-checked against the caller's credential and
recorded with server-stamped provenance.

The goal is not "an API." It is making a translation team plus an agent strictly more
capable than either alone: the agent does the coordination and drafting at machine
speed; the human holds authority, reviews staged work in plain language, and can always
answer *who did what, under whose authority, and why*.

### The Claude Code analogy (orientation, not architecture)

Claude Code worked because it dropped an agent into an environment with five
properties: a legible workspace (read/grep), safe composable verbs (edit/run), a
verification loop (tests), history with attribution (git), and permission boundaries.
Aquilla's internals already have the equivalents; this API packages them for external
callers.

| Claude Code | Aquilla equivalent | Status |
| --- | --- | --- |
| read / grep | search cells, concordance, cell history | primitives exist — expose |
| edit a file | `SetTranslation` command → target-cell event | exists internally |
| run tests | rules/health checks, structured failures | primitives exist — **key gap to expose** |
| git log / blame | append-only event log: history, attribution, compensating operations | exists for cell/file operations |
| plan mode / accept-edits | **ask mode / act mode** (§2–3) | new |
| CLAUDE.md | project brief: glossary, style, audience | partial (project settings) |
| MCP servers | Aquilla as a remote MCP server | new |
| hooks / CI | webhooks on events → continuous localization | deferred |

The analogy is load-bearing only where scoped precisely: the append-only event model
provides history, attribution, and compensating operations **for event-backed
operations** (cells, files). Project creation, settings, and administrative operations
currently write directly to tables; §2 defines how v1 handles that honestly.

### User outcomes (lifecycle function map)

Design principle: **the agent coordinates; Aquilla's deterministic primitives
execute.** An agent should never parse USFM with ad-hoc code; it should drive the
ingestion workflow (§5).

1. **Onboard** — create project, upload source artifacts, import with round-trip
   fidelity, apply human-readable labels.
2. **Ingest heterogeneous shapes** — e.g. USFM + per-chapter audio + phrase-level
   timestamp alignment. The agent recognizes the moving parts, selects/authors mapping
   recipes, and wires them together; parsers and jobs do the mechanical work.
3. **Translate the next logical chunk** — the agent assembles context (prior
   renderings via search, glossary, adjacent cells) and stages drafts. Judgment lives
   in context assembly; search is the tool.
4. **Verify** — run rules/health/consistency checks, iterate until green. Without this
   an agent can only *write*, never *finish*.
5. **Hand off for review** — staged changesets, comments, approval. Humans review
   summarized diffs, not walls of text.
6. **Round-trip export** — reconstruct the original format, deliver.
7. **Keep in sync** — upstream change → staleness (AD-9) → re-translate deltas →
   re-verify. (Deferred; validation scenario in §7.)
8. **Migrate in** — Crowdin → Aquilla and similar (§7).

### Why now

The single highest-frequency ask of the 2026-07-09 sessions: WAHA's Matthew (Hermes
agent, Crowdin migration dry-run), Biblica (AQU-550), and Ryder's own need to script
the Blackfoot import. One prospect's evaluation question verbatim: *"do you have an
API I can just point my agent at?"* Discovery detail (Crowdin pricing, migration
economics) lives in the AQU-533 comment thread, not here.

---

## 2. Trust model: identity, permissions, autonomy, provenance

### Credentials

- **Hashed, revocable API credentials**, minted per user in auth-worker. Internal
  sync tokens are never exposed externally.
- Scoped to **org and/or project**. Language-level authorization is deferred until a
  real use case requires it.
- Carry an **autonomy ceiling** (`ask` or `act`, below), expiry, last-used metadata,
  rotation, and emergency revocation.
- Carry an **access ceiling** (`read` or `write`, AQU-1242) — orthogonal to autonomy.
  See "Access ceiling" below.
- **Live role/membership resolution on every call** — a credential never outlives or
  exceeds the user's current role. Every command passes the same per-action permission
  checks as the in-app path.

- **Carry an identity ceiling (`pii`, AQU-1180) — default off.** Everything this API
  returns lands in whatever third-party AI console holds the token, including that
  vendor's logs and retention, so collaborator identity is withheld unless a human
  released it deliberately. See "Collaborator identity" below.

Invariant: **the agent can never exceed the credential, and the credential can never
exceed the user.**

### Collaborator identity (AQU-1180)

For translation teams in restricted regions, *who* produced a translation is a safety
fact about a person, not a preference. An agent needs none of it to translate. So:

| Layer | Default | Who can change it |
| --- | --- | --- |
| Author fields (`lastEditor` on cells, `author` on history) | stable per-project pseudonym `u_xxxxxxxx` | credential `pii` flag |
| `GET /me` / `get_identity_and_scope` | `credentialId` + mode + access + scope; no `userId`/`username` | credential `pii` flag |
| Project-wide | authorship exposed pseudonymously | project setting `agentAuthorship` |

- **Pseudonyms are HMAC(SYNC_SECRET_KEY, projectId ‖ author)**, truncated to 8 hex. Stable
  within a project, so an agent can group edits by person; distinct *across* projects, so
  two agents comparing notes cannot re-identify anyone by intersecting ids. Machine authors
  (`importer`, `system`, `agent`) pass through verbatim — pseudonymising them destroys
  provenance and protects nobody.
- **`pii: true` at mint** returns real identities. Requires **OWNER** of the credential's
  scoped org/project (`permission_denied` otherwise), and an unscoped credential can never
  carry it — there is no owner of "everything this user can reach" to make the call.
- **`agentAuthorship: 'none'`** on a project drops author fields **entirely — absent, not
  blanked**: a present-but-null `lastEditor` still discloses that an editor exists and is
  being hidden. It overrides the credential flag, so a team's opt-out cannot be undone by
  issuing a token. The key is in `POLICY_SETTINGS_KEYS`, so no agent surface can write it.
- **Every read is attributable.** `agent_read_audit` records one row per read call
  (credential, project, resource + id, row count) so an exposure found later traces back to
  the token that pulled it.

Implementation: `sync-worker/src/external/pii.ts` (the single scrub choke-point, applied at
the external boundary — the internal SPA read path legitimately shows real names).

Auth transport: personal access tokens for the initial developer preview; OAuth 2.1
for broadly compatible remote MCP (connector directories) as a fast follow.

### Access ceiling (AQU-1242)

`access` answers a different question from `mode`: **may this token change anything at
all?** `mode` is the autonomy dial for writes that are already permitted — an ask-mode
token still writes, with a human at the approval page.

- **`write`** (the default, and what every token minted before migration 0113 carries)
  — the original grant: stage, commit, upload artifacts.
- **`read`** — the whole API is read-only. Changeset prepare, changeset commit and
  artifact upload answer `403 scope_denied`; reads, search, history and export are
  unaffected. `GET /me` reports `access: "read"` with a hint saying so, so an agent
  learns the ceiling from discovery rather than from a refusal on work it already did.

A read-only refusal is **not** retryable and is not about the caller's project role:
only a human minting a new token can lift it. That is why it is `scope_denied` rather
than `permission_denied` — the token's scope is what falls short, exactly as it does
for an out-of-scope org or project.

Enforced at three depths, the deepest being load-bearing: prepare and commit refuse
early so an agent does not build a plan it can never apply, and `mintInternalSyncToken`
(the one door every external event write passes — the engine never constructs an
`AuthorizedEvent` itself) refuses unconditionally, so a write path added later is
refused even if it forgets the route-level check.

Access is fixed at mint time and cannot be raised by any API call. It is a ceiling like
every other: the caller's live project role is still resolved per call, so a read-only
token can only ever narrow what its owner could already do.

Not yet scoped finer than read/write — per-book, per-file and per-interaction-type
scoping is tracked separately (see AQU-1242's follow-up); a book-scoped token would have
to filter every read surface, and a half-filtered one would restrict in appearance only.

### Autonomy modes

The credential defines a **ceiling**, not a suggestion. A request may downgrade `act`
to `ask`; nothing can upgrade `ask` to `act`.

- **Ask mode** — the agent prepares work as a staged changeset and *cannot commit it*.
  Commitment requires a one-time human approval assertion (§3). The human both
  authorized the credential and approved this specific changeset.
- **Act mode** — commits flow through the same validated pipeline, auto-confirmed. The
  human granted persistent autonomy when issuing the credential, and that grant is
  itself recorded.

This gives "human provenance" a precise, two-tier meaning rather than a vague claim.

### Provenance — server-stamped envelope, not caller payload

Trusted provenance never lives solely inside caller-controlled business payloads. The
server stamps an envelope on every externally-originated event
(`events.provenance` JSONB on Postgres):

```json
{
  "origin": "agent" | "integration",
  "human_authority": { "user_id": "…", "credential_id": "…" },
  "agent": {
    "run_id": "…",
    "session_id": "…",
    "provider": "caller_declared",
    "model": "caller_declared"
  },
  "channel": "mcp" | "rest",
  "autonomy_mode": "ask" | "act",
  "changeset_id": "…",
  "confirmation_id": "…"    // present iff ask-mode approval consumed
}
```

- **Verified fields** (stamped by Aquilla): `human_authority`, `channel`,
  `autonomy_mode`, `changeset_id`, `confirmation_id`, `origin`.
- **Caller-declared fields** (recorded, not verified): agent provider/model/run
  metadata. A partner claiming a particular model is testimony, not fact, and the
  schema says so.

### What goes in the event log vs the audit ledger

- **State-changing domain actions** → the event log, with the provenance envelope.
- **Reads, searches, check runs, tool failures, discarded plans** → a separate
  bounded-retention **agent-run audit ledger**. Forcing reads into the domain event
  stream would make it noisy and expensive; keeping them out keeps "the event log is
  the project's history" true and useful.

### Scope honesty for v1

Some operations (project creation/settings, admin) mutate tables directly today,
outside the event log. v1 therefore:

- limits the **event-provenance promise** to event-backed operations (cells, files);
- covers non-event operations with **execution receipts + audit-ledger entries**
  carrying the same envelope fields;
- treats unifying admin operations under event coverage as explicitly deferred (§8).

The doc promises universal *auditability* in v1, and universal *event* provenance only
where events exist.

**Org-scoped reads (AQU-1236).** Credentials have always been scoped org-**or**-project,
but the read tier only ever exposed the single scoped project, so a console managing a
partner's whole workspace had to mint and juggle one token per project. An org-scoped
credential can now enumerate its orgs (`GET …/orgs`), list a given org's projects
(`GET …/orgs/:orgId/projects`, or `GET …/projects?orgId=`), and search an explicit list
of projects in one call (`GET …/search?q=&projectIds=a,b`). Three invariants hold:

- **Scope narrows, never widens.** Every query runs through the credential's own scope.
  A *project*-scoped credential sees exactly its one project and that project's org — it
  cannot reach the org's siblings. Naming a resource outside the scope returns
  `scope_denied`, not an empty list, so "not yours" never reads as "empty".
- **Cross-project search is all-or-nothing.** Every listed project is gated before any of
  them is searched; one unauthorized id fails the whole call. A partial result set would
  otherwise be indistinguishable from a complete one, and diffing result sets would leak
  which project ids exist. Fan-out is bounded (10 projects) and charges the search rate
  limit once per project searched.
- **No new PII.** These routes expose ids, names, and the *caller's own* role level.
  Org member lists, emails, and owner identities stay on the in-app surfaces.

---

## 3. Commands, changesets, confirmation, and jobs

### Commands, not events

External callers never submit raw outbox-shaped events. They submit **stable domain
commands**; Aquilla validates them (permissions, invariants, preconditions) and
compiles them into canonical internal events. This decouples the public contract from
event internals and makes provenance forgery or invariant bypass structurally
impossible rather than merely prohibited.

Initial command set:

- `CreateOrg` (create an organization owned by the credential's minting user — always
  human-approved, unscoped credentials only, default tier, rate-limited)
- `CreateProject`, `UpdateProjectSettings`
- `PlanImport` (produces an import changeset from an artifact + recipe, §5)
- `SetTranslation` (batch; compiled to `target.cell.commit` chained per AD-9 —
  pinned to `sourceEventId`, parented on the prior target event). A cell a person owns is
  skipped with a `human_owned` warning: a person wrote its text, approved it, or cleared it.
  AI drafts nobody has approved stay writable. If every cell is skipped, prepare fails with
  `validation_failed`, and `details.reason` is `human_owned` when that is the only kind of
  warning. `overwriteHuman: true` on a command replaces the text, and the whole
  changeset becomes ask-mode. Commit checks again: if a person approved a cell after prepare,
  it returns `plan_stale` with `details.humanOwned` and applies nothing. Once a commit has
  started writing, it checks again before each batch of 500 and skips such a cell instead, with
  the same `human_owned` warning. An approval given while a batch is being written can still be
  missed. `DraftCells` follows the same rule but has no override. `DeleteCell` and `SplitCell`
  are not covered: they may change a cell a person owns. After a `SplitCell` with
  `targets: 'divide'`, both halves of a person's text stay protected. The activity feed still
  shows the split as `origin: agent`, because an agent made that change.
- `LinkMedia` (attach audio/alignment relationships)

### Multi-language projects: lanes by id

A project holds a source lane and any number of target lanes. Each lane is a row
(`lanes.id`, name, language, role). A language tag is not a lane id and is not
aliased. Agents read `GET /api/v1/external` and then
`GET /api/v1/external/projects/:projectId`, which returns the lanes that caller
may see (`lanes: [{ id, name, language, role }]`). A lane the caller cannot see
is absent, the same as one that does not exist.

1. **Create lanes**: `CreateProject` or `ProjectSetup` take
   `lanes: [{ role, language, name?, code? }]`. They do not write
   `sourceLanguage`, `targetLanguage`, `targetLanes`, or `archivedLanes`.
   `PatchSettings` and `UpdateProjectSettings` reject those four keys and point
   at lanes.
2. **Write per lane**: `laneId` is required on `SetTranslation`, `DraftCells`,
   `PlanImport` variants, `SplitCell` `targetOffsets`, and the `EmitEvents`
   kinds that address one target cell (`cell.validate`, `cell.unvalidate`,
   `cell.backtranslation.set`, `target.cell.repin`). The value is `lanes.id`.
   Omitting it is `validation_failed` and the message names
   `GET /api/v1/external`. An unknown id, a tag, or a lane the caller cannot
   see is `validation_failed` with `lane does not exist` (no name, no
   "archived"). A visible archived lane is `validation_failed` naming that lane
   as archived. The compiled event still stores the lane's frozen tag as
   `payload.targetLang` and the id as `payload.laneId`.
3. **Read per lane**: `GET .../files/:fileId/cells?lane=<id>` (and export,
   quality, and the MCP `read_content` `lane` argument) require that id.
   Prompt preview takes `?targetLang=<id>` — the value is the lane id, not a
   language tag. Cells come back with `laneId`. Quality and term consistency
   return `laneId` (the lane's id, including the blank bridge). Similar results
   return `laneId` and omit rows on a lane the caller cannot see.
4. **Import several lanes at once**: each `PlanImport` cell takes
   `variants: [{ laneId, languageTag?, content, contentHtml? }]`. `laneId` is
   the lane's id. A bilingual parse passes the same id. A ProjectSetup import
   that omits it lands on the single target lane that plan leaves; with none
   or several, `laneId` is required.

Preconditions and drift are lane-scoped — the same cell edited concurrently in two
different lanes never triggers `plan_stale` across lanes. The self-discovery
surfaces teach this workflow: `GET /api/v1/external` (`multiLanguage` section) and
the MCP `get_capabilities` tool (`multiLanguage` field).

### Changesets: immutable execution plans

A changeset is not a bag of proposed writes; it is an **immutable execution plan**:

- normalized commands, or an immutable **import manifest reference** (digest + object
  storage pointer — never thousands of proposed operations inlined in one JSON value)
- resource/version **preconditions** (e.g. "cell X's target head is event E")
- required permissions, resolved at prepare time
- **deterministic effect summary** — counts and descriptions computed by the server
  from the plan itself: "creates 1 file (Genesis.usfm), adds 1,533 source cells,
  modifies 12 translations, removes nothing"
- warnings and skipped items (no silent truncation — anything dropped is listed)
- content digest, expiration, status, and (after commit) an **execution receipt**

Rules:

- The effect summary is **server-computed, never agent-narrated**. The agent may add
  phrasing *around* the fixed facts; the facts come from the plan.
- If relevant state changes between prepare and confirm, the commit returns
  **`409 plan_stale`**. Aquilla never silently recomputes and applies something other
  than what was approved.
- **One pipeline for both modes:**

```
prepare → validate permissions → resolve operations → summarize
    ask → human approval assertion → commit
    act → automatic confirmation      → commit
```

Act mode is the same machinery with confirmation auto-granted — one code path, and
every agent action (including autonomous ones) leaves a changeset record and receipt.

### Ask-mode confirmation: enforced, not requested

A summary hash proves which plan was referenced; it does not prove a human saw it. So:

- **Ask-mode credentials can prepare but cannot commit. Period.**
- Confirmation requires a **one-time approval assertion** from an authenticated
  Aquilla browser session: `get_changeset` returns an approval URL; the human opens
  it (already signed in or signing in), sees the server-computed effect summary and
  warnings, and approves or rejects.
- The assertion **binds**: human identity, changeset digest, credential id, timestamp,
  and expiry. The server **consumes it exactly once**; the agent's next
  `confirm_changeset` (or a poll) observes the committed status.
- A trusted-agent-host assertion path (the host performs a real user confirmation
  interaction and attests to it) is a designed extension, not v1.

This preserves the claim that matters: Aquilla *enforces* "ask before acting" —
it does not trust the agent, or the agent's host, to behave.

v1 ships the minimal approval page (summary, warnings, approve/reject). A full
pending-changesets review surface with cell-level diffs is deliberate v2 UI — the
changeset shape already carries everything it needs.

### Jobs

Long-running work (imports, exports, large check runs) executes as **resumable async
jobs**: commit returns a job id; callers poll `get_job` (event streaming later). Job
completion produces the execution receipt: counts, generated event IDs, warnings,
export/artifact IDs.

---

## 4. Interfaces: one command layer, two adapters

```
MCP tools ──────┐
                ├── authenticated domain commands ── permissions / events / jobs
REST API ───────┘
```

Both adapters ship in v1 against the same command layer. Neither has capabilities the
other lacks; they differ in shape, not power.

- **MCP** — the agent-facing adapter: high-level, outcome-oriented tools with rich
  descriptions (the tool descriptions are the agent's documentation). Remote MCP
  hosted on Workers, mounted under `aquilla.app/api/*` (Safari drops `*.workers.dev`;
  same constraint as SYNC.md).
- **REST** — uploads/downloads, resources, jobs, pagination, and direct partner
  integrations, with OpenAPI. Minimal but real in v1: the command endpoints, artifact
  signed-URL flows, changeset/job resources.
- **Binary transfer always via signed HTTP upload/download URLs** — never inside MCP
  messages.

Design discipline retained from draft v1: the tool-shaped workflows are authored
first, and REST exposes the same commands — the failure mode to avoid is a generic
CRUD surface with MCP bolted on.

### MCP tool surface (organized by outcome)

| Outcome | Tools |
| --- | --- |
| Discovery | `get_capabilities`, `get_identity_and_scope` |
| Orgs | `list_orgs` — **implemented** (AQU-1236): the orgs a credential covers, `{ id, name, role, role_source }`. REST: `GET …/orgs` and `GET …/orgs/:orgId/projects` |
| Projects | `list_projects` (optional `orgId` filter — AQU-1236), `get_project`, `create_project`, `update_project` |
| Artifacts | `create_artifact_upload`, `inspect_artifact` |
| Ingestion | `preview_import`, `prepare_import` — **implemented**: both parse an already-uploaded source artifact server-side with the built-in DOM-free parsers (txt, md, json, po, properties, obs, vtt, srt, sbv, csv, tsv, usfm, docx; 5000-cell cap) — preview returns cells without staging, prepare stages a `PlanImport` changeset linking the artifact. Upload stays REST-only (`POST …/artifacts`, 25MB). REST equivalent: `POST …/artifacts/:artifactId/parse` (body `{ "stage": true }` to stage). `docx` is parsed by the SAME `extractDocxStrings` the in-app Import dialog runs (AQU-1237 moved it off `DOMParser`/JSZip onto the platform-only `xml-lite`/`zip-lite` readers), so an agent import and a browser import of one file yield identical cells. Still DOM-bound and not yet server-parseable: pptx, html, xliff, tmx, usx, idml. **USFM is content-only (AQU-1283):** the `agent:usfm` profile declares `fidelity: "content-only"` and now delivers it — footnotes/endnotes/cross-refs are lifted out of `value` into `metadata.usfmNotes[{ kind, caller, ref, text, raw }]`, character markers are unwrapped, paragraph/poetry markers become line breaks, and USFM `~` becomes a space, so a cell value carries no `\` marker. Export substitutes translations into the preserved original artifact, and **re-attaches each verse's `usfmNotes` to its translation (AQU-1295)** — appended at the end of the verse, restored from `raw` where the importer captured it — so a translated verse keeps its notes instead of losing them with the replaced span. **Both importers now do this (AQU-2743).** The projection moved into the one parse core they share (`usfmSectionToStrings`), so the in-app "Upload files" path produces the same cells as this route for the same bytes; before AQU-2743 only this route cleaned, and a browser import committed the raw `\f`/`\wj`/`\q1` spans into `value`. Losslessness lives where it always did — the file's own bytes are kept as the source blob and export serializes from those, not from cell text. **`excludeFrontMatter` defaults to the project's `importExcludeFrontMatter` setting** when the request omits it; both the preview and the stage envelope echo `excludeFrontMatter: { value, source: "request" \| "project-setting" \| "default" }`, and the preview reports exactly what the commit will contain. |
| Reading | `search_project`, `search_projects` (cross-project, explicit id list, max 10 — AQU-1236), `read_content`, `read_history` (one cell, or without `cellId` the project's connector writes — AQU-2968), `read_comments`, `find_similar_cells`, `get_prompt_preview`, `list_memory`, `read_cell_memory`, `list_terms` (AQU-1175 — the termbase) |
| Quality | `read_quality`, `read_term_consistency` — **implemented (AQU-1231)**: per-file health (0-100) + coverage (total/filled/validated + percentages) and the project rollup; and the term-consistency drift list (per active concept: occurrences, consistent count/percent, which approved rendering was used in which cells, and the cells that used none). Both are PARITY reads — `read_quality` delegates to the internal `health-rollup` and `files/:fileId/progress` routes the in-app health ring and progress surfaces read, and `read_term_consistency` runs the SPA's own scan (`src/lib/check/term-consistency-scan.ts`, shared with the in-app "Check file" pass). Whatever counting rules the progress projection applies (e.g. AQU-1083's headings/paratextual exclusion) the API inherits by construction — there is no second denominator to keep in step. REST equivalents: `GET …/projects/:projectId/quality` and `GET …/projects/:projectId/terms/consistency` (both take optional `fileId`, `lane`; the latter also `onlyDrift=1`). |
| Translation | `prepare_translations` |
| Transcription | `transcribe_audio`, `transcription_status` — **implemented (Omnilingual ASR, 2026-10-16)**: speech to text with word timings for a cell's selected take or raw WAV, including low-resource languages through Omnilingual zero-shot. Output only; store results with a changeset (`SetTranslation` for a target take, `SetTranscription` for a source media cell). See the addendum at the end. |
| Verification | `run_checks` — structured, actionable failures (e.g. `"term 'covenant' rendered 3 ways: [refs]"`), never a bare 400. The term-consistency half of this now exists as `read_term_consistency` (above); `run_checks` remains unimplemented for the RULE pass. |
| Membership | `list_members` — **implemented (AQU-2403)**: the project roster, `{ userId, username, role, roleName, roleSource, direct }`, highest role first, alongside `total` and `truncated` (capped at 500 rows, not paged: the rows kept are the top of the ladder, so a cut never hides somebody a membership command could be aimed at). Floored at MAINTAINER 600, the same floor as changing membership, so the read half of governance is never visible to a credential that cannot act on it; a caller below the floor gets `permission_denied`, not an empty list. `role` is the EFFECTIVE (max-wins, AD-12) level — the same number `commands-membership.ts`'s target cap is judged against, resolved through the shared `resolveFromGrants` so the roster and the gate cannot drift. `direct` says whether a `project_members` row exists, which is what picks the command: `SetRole`/`RemoveMember` act on that row only and 409 `not_a_direct_member` without one, while `InviteMember` 409s `already_member` with one. `roleSource` (`override`/`group`/`org`/`creator`) is why `RemoveMember` is not revocation — the other paths are additive and survive it. REST: `GET …/projects/:projectId/members`. The three write commands (`InviteMember`, `SetRole`, `RemoveMember` — AQU-1185) now have MCP staging via `prepare_translations`'s `commands` argument and, on the OAuth connector, the dedicated `prepare_invite_member` / `prepare_set_role` / `prepare_remove_member` tools; prepare forces ask-mode on all three, so an `act` credential still cannot re-role a project's staff without a human at the approvalUrl. People are named by username or email. An `InviteMember` email with no verified account is sent an emailed invite at commit (AQU-2966), and `pendingInvites` on this read lists everyone invited by email who has not joined: `{ email, role, roleName, invitedAt, expiresAt }`. |
| Org membership | `list_org_members` — **implemented (AQU-2662)**: the ORG roster, `{ userId, username, role, roleName, roleSource, direct, orgOwner }`, highest role first, alongside `total` and `truncated` (capped at 500 rows, not paged). Floored at **OWNER 700 on that org** — the same floor as changing org membership (AQU-780), so the read half is never visible to a credential that cannot act on it; below it you get `permission_denied`, not an empty list, and a **project-scoped credential gets `scope_denied`** because org governance is out of its reach entirely. No platform-admin elevation and no AQU-2504 support-access widening apply here: this is the one org read that names people. `role` is the `org_members.role_level` the gates judge, resolved through the same shared `resolveOrgMemberLevel` the write half calls — deliberately **not** the max-wins blend `GET /orgs` reports for your own orgs, because a roster that disagreed with the gate would hand an agent a plan the gate then refuses. `direct` picks the command (`SetOrgRole`/`RemoveOrgMember` need an `org_members` row, `AddOrgMember` is refused when there is one) and `orgOwner` marks the `organizations.owner_user_id` seat, which the last-owner guard will not let any of them demote or remove. REST: `GET …/orgs/:orgId/members`. The three write commands (`AddOrgMember`, `SetOrgRole`, `RemoveOrgMember` — AQU-1235) stage through `prepare_translations`'s `commands` argument; each must be the SOLE command in its changeset and prepare forces ask-mode on all three, so an `act` credential still cannot restaff an org without a human at the approvalUrl. The changeset URL's `:projectId` is only where the plan is filed — no project is touched. People are named by USERNAME; no emails are returned. |
| Changesets | `get_changeset`, `confirm_changeset`, `discard_changeset` |
| Jobs | `get_job` |
| Export | `prepare_export`, `get_export` — shipped instead as the synchronous `export_file` (AQU-858); the job-shaped pair is still open |

### Confining an org member to N projects (AQU-2662)

An org role reaches **every** project in the org, so "give her only these five" is never a
project-level edit — it is the removal of one org row plus N project grants:

1. `list_org_members { orgId }` — confirm she is there at `maintainer` with `direct: true`
   (an `org_members` row to remove) and `orgOwner: false` (not the undemotable seat).
2. Stage `RemoveOrgMember { orgId, username }`, show the `approvalUrl`, then
   `confirm_changeset`. She now reaches no project through the org path.
3. For each of the N projects she should keep, stage `InviteMember { projectId, username,
   role }`. These batch with each other (at most 25, one per person) but **never** with the
   org command, so this is a second changeset and a second approval.

Order matters: do step 2 first and her access narrows immediately, with step 3 restoring the
five. Do step 3 first and she holds the five twice over — harmless, but `list_members` on each
will show `roleSource: override` rather than `org`, which is the point of the exercise.
Removing the org row does not revoke anything granted by a team or by having created a
project: those paths are additive (AD-12), and `list_members`'s `roleSource` on each project is
where you check that before you promise a partner the access is gone.

`get_capabilities` + `get_identity_and_scope` are what make the cold-start test (§6)
passable: an agent must be able to learn what it may do before trying to do it.

### Intentionally UI-only — the `uiOnly` map section (AQU-1178)

Knowing what the API *won't* do is part of learning what it will. Some capabilities are
browser-only **by design**, not by backlog: they are the steps whose whole value is that a
human account holder performs them. Left undocumented they read as gaps, so agents kept
probing for endpoints that will never exist and burning turns on `not_found`.

The list is published as a `uiOnly` section in both adapters — REST `GET /api/v1/external`
and MCP `get_capabilities` — and quoted back in the misses:

| `uiOnly` id | Not exposed | Why it is a human's job | Where the human does it |
| --- | --- | --- | --- |
| `credential-minting` | Minting, rotating, or revoking `aqk_` credentials | A token that can mint tokens makes revocation meaningless and lets an agent outlive its own grant | Preferences → Account → "API tokens" (identity host, browser session) |
| `project-deletion` | Deleting/archiving a project; bulk-deleting its files or members | Irreversible for everyone on the project, and there is no changeset to review | Project Settings → Danger zone |
| `billing` | Plans, credits, payment methods, invoices, entitlements | Money movement is bound to the account holder and the payment provider's own authenticated flow | Org Settings → Billing |
| `changeset-approval` | Approving your own staged changeset in ask mode | The gate only means something if a person other than the caller performs it — an API that could approve would be act mode wearing a costume | The `approvalUrl` from prepare, in a browser |

Behaviour these rows buy:

- An unmatched `/api/v1/external/**` path that looks like one of these probes returns its
  `not_found` with the exclusion's reason, the human path, and `details.uiOnly: "<id>"`
  instead of the generic "check the API map" hint. Unknown MCP tool names
  (`mint_credential`, `delete_project`, …) get the same treatment on their JSON-RPC error.
- **One source, no drift.** The rows above, the two published `uiOnly` sections, and the
  404/unknown-tool hints all come from `UI_ONLY_SURFACES` in
  [`sync-worker/src/external/ui-only.ts`](../sync-worker/src/external/ui-only.ts); a test
  asserts this table lists exactly those ids. Add a row there — never a second list.

A capability that is merely *unbuilt* does not belong in `uiOnly`: the section promises
"never", not "not yet". Deferred work lives in §8 instead.

### Operational contract

- **Idempotency keys on all mutations** (UUIDv7, consistent with the outbox design)
- **Cursor pagination** on all list endpoints
- **Optimistic concurrency** via preconditions; `plan_stale` on violation
- **Stable, machine-actionable error codes**: `permission_denied`, `scope_denied`,
  `plan_stale`, `confirmation_required`, `validation_failed`, `job_failed`,
  `rate_limited` — each with a human-readable message and, where applicable, the
  data an agent needs to self-correct
- **Rate limits** and maximum file/job sizes, published in `get_capabilities`
- **API versioning** (`/api/v2/…` convention already in place) and MCP tool
  compatibility policy: additive changes are free; breaking changes version the tool
- **Execution receipts** on every commit and job: counts, generated event IDs,
  warnings, artifact/export IDs

### Storage decisions

- **Changesets, jobs, credentials → Postgres (Neon).** These are greenfield tables,
  avoiding a later migration off D1's single-writer ceiling for large plans and job
  bookkeeping.
- **Uploaded source artifacts and large immutable manifests → R2** (object storage),
  referenced by digest.

---

## 5. Ingestion and artifact model

Aquilla's DOM-bound parsers run client-side; the worker-safe text parse core
(`src/lib/parsers/parse-text-formats.ts`) now ALSO runs server-side behind
`preview_import` / `prepare_import`, and the raw import endpoint still accepts
already-parsed cells. A magical server-side `import_file` would overpromise. Ingestion
is instead an **explicit workflow** the agent drives:

```
upload artifact (signed URL)
→ inspect / detect format
→ select or create a mapping recipe
→ preview extracted entities and relationships
→ prepare import changeset (manifest digest, not inlined operations)
→ confirm (ask) / auto-confirm (act)
→ execute as resumable job
→ execution receipt
```

This one pipeline covers:

- **Known formats** (USFM, XLIFF, subtitles) — first-party recipes backed by the
  existing parsers.
- **Custom JSON** (WAHA's ~6 differently-shaped files) — the agent authors a **mapping
  recipe** once; thereafter it is a deterministic, reusable, versionable asset. No
  ad-hoc production code, and the customer's second file of the same shape imports
  with zero agent judgment. Recipes are the "agent coordinates, primitives execute"
  principle made into a product object.
- **Source-file preservation** for round-trip export (original artifact in R2, keyed
  to the file).
- **Human-readable labels** applied at import time.
- **Multimodal relationships** — text, audio, and alignment artifacts linked via
  `LinkMedia` in the same changeset.

Large imports reference an **immutable manifest** in object storage by digest; the
changeset stays small, the plan stays immutable, and a Biblica-scale migration doesn't
try to squeeze tens of thousands of operations through one JSON value.

External-asset wrinkle (from the Hermes case): Crowdin XLIFF exports contain
session-cookie-authenticated image URLs. The *client-side agent* fetches such assets
under the user's session and uploads them as artifacts; Aquilla never pulls
credentialed third-party URLs.

---

## 6. v1 release gates (AQU-533 ships when these pass)

1. External credential creation, scoping (org/project), expiry, revocation
2. Read project state (search, content, history) via MCP and REST
3. Update translations and project state via commands + changesets
4. Upload and preserve a source artifact (signed URL → R2)
5. **One supported end-to-end import: Blackfoot / USFM** (the dogfood case)
6. Ask/act changeset behavior, including the one-time approval assertion and
   `plan_stale`
7. **Permission-parity tests** — for every exposed command, an API caller can do
   exactly what the same user can do in-app, and nothing more
8. Provenance envelope stamped on all event-backed mutations; execution receipts on
   all commits and jobs
9. Minimal REST + MCP documentation with one worked example (the Blackfoot import)
10. **Cold-start test** — a fresh Claude Code or Codex session, given only the MCP URL
    and a credential, completes a toy project end-to-end (create → import → translate
    → check → export) unassisted. Metric: **agent onboarding time**. If an agent can't
    learn the API from `get_capabilities` and the tool descriptions alone, the API
    isn't done.

---

## 7. Design validation scenarios (shape the architecture; do not gate v1)

These become evaluation fixtures as they land:

- **WAHA / Crowdin migration** — Hermes dry-runs a real Crowdin project into a
  disposable Aquilla project as staged changesets; the approval/review surface is the
  demo. Exercises: recipes, manifests, external-asset handling, ask-mode at scale.
- **Six arbitrary JSON structures** (AQU-525/532) — recipe authoring and reuse.
- **Biblica-scale migration** (AQU-550) — manifest/job limits, partner REST shape.
- **Multimodal USFM + audio + alignment** — `LinkMedia`, multi-artifact changesets.
- **Continuous external synchronization** — webhooks, staleness-driven re-translation
  loops.

Dry-run migrations deserve product framing: a disposable project plus staged
changesets means a prospect can point their agent at Aquilla, migrate real data,
inspect the staged result, and throw it away — the evaluation path *is* the switching
path.

---

## 8. Decisions and deferred questions

### Decided (this doc)

| # | Decision |
| --- | --- |
| D1 | One authenticated domain command layer; MCP and REST are adapters, both in v1 |
| D2 | External callers submit commands, never raw events |
| D3 | Autonomy mode is a credential ceiling; downgrade allowed, upgrade impossible |
| D4 | Changesets are immutable execution plans; `plan_stale` over silent recompute |
| D5 | Ask-mode commit requires a one-time human approval assertion from an authenticated Aquilla session; ask credentials cannot commit |
| D6 | Provenance is a server-stamped envelope; verified vs caller-declared fields are distinguished |
| D7 | Reads and agent telemetry go to a bounded-retention audit ledger, not the event log |
| D8 | v1 event-provenance promise limited to event-backed operations; non-event ops get receipts + audit coverage |
| D9 | Changesets/jobs/credentials on Postgres; artifacts/manifests on R2 |
| D10 | Binary transfer via signed URLs, never MCP message bodies |
| D11 | Ingestion is an explicit workflow with mapping recipes; no magical server-side `import_file` |
| D12 | PATs for developer preview; OAuth 2.1 for remote MCP distribution |

### Deferred

- Trusted-agent-host approval assertions (approval without an Aquilla browser session)
- In-app pending-changesets review UI with cell-level diffs (v2; shape supports it)
- Bringing project/settings/admin operations under event coverage
- Language-level credential scoping
- Webhooks / event streaming for jobs and continuous sync
- MCP connector-directory listing (needs OAuth 2.1)

### Open for feedback

1. Approval-assertion UX: is a bare approval page enough for v1, or does the Hermes
   demo pull cell-diff review forward?
2. Recipe format: declarative mapping DSL vs sandboxed transform — where's the line
   before recipes become ad-hoc code again?
3. Rate-limit and job-size numbers for `get_capabilities`.
4. Credential UX in the app (mint/scope/revoke screens) — v1 gate or CLI-first?

---

## Status addendum (2026-07-21, AQU-AGENT swarm)

This section is additive — nothing above is superseded. The **AQU-AGENT** work added an
**in-app agent harness** (Cloudflare Sandbox containers for code execution + living memory),
while file importing remains a separate, purpose-built product workflow.

The in-app chat does **not** expose `plan_import` and does not mint an internal API credential.
Users select files in the Import dialog. Deterministic adapters run first; unsupported or malformed
inputs may be inspected and parsed in an isolated, default-deny sandbox. The sandbox route writes
no project state: it returns a validated normalized manifest to the ordinary preview, and a human
confirmation commits through the browser's `ImportService` path. This prevents chat and generated
parser code from becoming a second, ambiguous import pipeline.

`PlanImport` remains part of this document's external REST/MCP command layer for authorized
integrations. Those callers still receive the changeset, permission, provenance, `plan_stale`, and
ask-mode approval guarantees described above. Historical chat timelines may also render an older
`changeset.staged` frame, but the current chat harness no longer creates one.

What's genuinely new (out of scope for this document, covered in
[`docs/AGENT-SANDBOX.md`](AGENT-SANDBOX.md)): the sandbox code-execution service
(`agent-worker/`, no model keys, default-deny egress), the chat harness tool surface
(`run_code`/`load_artifact`/memory tools), the dedicated sandbox-assisted import route, and the
living-memory/brief tables and review UI. None of it changes the external credential, command,
changeset, or provenance model documented above — read `docs/AGENT-SANDBOX.md` for the sandbox
architecture and come back here for what an external `PlanImport` changeset is once staged.

## Status addendum (2026-08-17, AQU-926 — command registry P0)

The command layer is now the **shared write spine for both agent surfaces** (see
`docs/COMMAND-REGISTRY.md` for the binding contract and `docs/AGENT-CAPABILITY-AUDIT.md`
§6–7 for the rationale and roadmap):

- **Shared catalog** — `db/shared/command-catalog.ts`: kind/tier/floor metadata + on-demand
  `paramsDoc`s. Drives the in-app agent's role-filtered prompt index (`describe_command` serves
  the bodies) and `get_capabilities`' new `commands` index. `commandKinds` stays at the v1.1
  five for compatibility; the `commands` index is the authoritative vocabulary.
- **New commands** — `PatchSettings` (field-scoped settings write, per-key floors, sole
  command, one op per key; `POLICY_SETTINGS_KEYS` are never agent-writable) and `EmitEvents`
  (≤200 role-allowed events per sole-command changeset from `ALLOWED_EMIT_KINDS`: comments,
  waives, validations (testimony-flagged), back-translation, repin, file rename/delete/restore,
  assignments incl. reassign, and terminology `term.create|update|delete|approve|reject`
  (AQU-1179 — project-level, binding writes gated by the org's termbase floor); head pins are
  server-resolved, whole-plan rejection on any bad reference; the effect summary carries a
  plain-language `label` per kind for the human approval page).
  `UpdateProjectSettings` is deprecated and now rejects policy-key changes.
- **Living Memory writes (AQU-1228)** — `AddExample` / `AddDecision` / `AddNote` (CONTRIBUTOR)
  and `RetireExample` (PROJECT_LEAD), each a sole-command receipt-only changeset writing the
  `agent_memories` table (Living Memory is not event-sourced, so these do NOT ride
  `EmitEvents`). The changeset's human confirmation stands in for the in-app Memory review,
  but only when the APPROVING user's live role is PROJECT_LEAD+; otherwise the entry lands
  `proposed` and the receipt's `memoryStatus` says so. Retirement archives (out of retrieval,
  still auditable); human-edited entries are never overwritten or retired through this
  surface. See `docs/COMMAND-REGISTRY.md` §2.
- **Session principal** — the in-app agent stages changesets through the same engine via
  session sync-token routes (`/api/v1/changesets/:projectId[...]` on the sync host), with
  `credential_id = 'session'`, forced ask mode, `channel: "app"` provenance, and the existing
  `/api/v2/changesets/:id/approval|approve|reject` human gate; the SPA's live ChangesetCard
  commits after approval (per-item confirmation for testimony kinds).

## Status addendum (2026-09-10, AQU-1233 — cell comments)

Comments are now part of the agent surface, so reviewer feedback and an agent's answer to
it live in the same thread the people on the project are reading.

- **Read** — `read_comments` (MCP) / `GET /api/v1/external/projects/:projectId/comments`
  (REST). Optional `fileId`, or `fileId` + `cellId` for one cell's threads; `limit`
  (default 50, max 200) and `cursor` page it. Returns `{ data, nextCursor }` oldest-first,
  each item `{ commentId, scopeKind, fileId, cellId, cellRef, parentCommentId, body,
  resolved, author, viaAgent, createdAt, updatedAt, deletedAt }`; `parentCommentId: null`
  marks a thread root. The route delegates to the in-app comments read
  (`sync-worker/src/events/comments-read-route.ts`), so a page is by construction the page
  the comments drawer renders.
- **Reply** — no new command: one `EmitEvents` changeset carrying a `comment.create` with
  the thread root's `commentId` as `parentCommentId` (plus the cell's `fileId`/`cellId`).
  A `parentCommentId` that does not exist is rejected at prepare with `validation_failed`,
  before any approval is burned.
- **Authorship** — an agent-posted comment is authored **as the credential's minting
  user**: `comments.author_id` is that human, so foreign-comment role floors and edit/
  delete authority are unchanged. The fact that a tool typed it rides `author_label`
  (`"<user> (via agent)"` — `sync-worker/src/events/comment-authorship.ts`), which is what
  the comment surfaces display, and is reported back to agents as the boolean `viaAgent`.
  The marker is stamped server-side at compile; a caller supplying `viaAgent` is rejected
  as a server-resolved field, so it can be neither forged nor suppressed.
- **Notifications** — replies route through the `/events` perimeter like any other comment,
  so the existing mention/thread-participant email path fires unchanged.
- **Identity** — `author` is a stable per-project pseudonym (`u_3f9ab21c`,
  HMAC-SHA256(`SYNC_SECRET_KEY`, `<projectId> <author>`)) unless the credential carries the
  `pii` grant; the raw `authorLabel` never leaves the worker. Same scheme as AQU-1180's
  `external/pii.ts`, so the ids agree once that lands and this collapses into a `mapAuthor()`
  call (which additionally honours a project's `agentAuthorship: none` opt-out).

## Status addendum (2026-09-05, AQU-1186 — DraftCells)

Parity epic AQU-1181 item 7: agents could only write text they wrote themselves, and had
no way to tell a pending AI draft from a committed human value.

- **New command — `DraftCells`** (`{ fileId, cellIds, laneId, instructions? }`, sole
  command, CONTRIBUTOR). Runs the **project's own copilot** over the named cells and stages
  the result as one changeset. It is a *prepare-time expansion*: drafting happens once, at
  prepare, and the generated text is materialized into ordinary `SetTranslation` commands
  carrying server-minted `aiDraft` provenance — so the whole existing pipeline
  (preconditions, digest, approval gate, provenance stamping, crash-retry id ledger)
  applies unchanged, and the human approves text they can actually read. Committed cells
  land `ai_drafted = 1`, identical to an in-app draft.
- **Cost rails.** `cellIds` is explicit and non-empty — wildcards are rejected outright.
  The per-changeset cap is the project's configured completion batch size
  (`db/shared/completion-batch.ts`, mirroring AQU-586's `completionBatchSizeFor`: default
  10, clamp 50); an over-cap request is rejected **naming the cap** and never reaches the
  model. Spend meters through the existing credits system on the `agent` rail against the
  project's org; an exhausted org returns `rate_limited` and **nothing is staged**.
- **Where the model runs.** The drafting pipeline stays in auth-worker, which owns the
  OpenRouter key, the model allowlist and the credit ledger. sync-worker calls
  `POST /api/v1/ai/agent/internal/draft-cells` with the `SYNC_SECRET_KEY` shared secret
  (the same server-to-server pattern as `monday/internal/push`). That endpoint returns
  drafts and **never writes** — staging and the approval gate stay with the changeset
  engine. `auth-worker/src/lib/agent/tools/draft.ts` now exposes `generateDrafts`
  (generation only) with `executeDraft` layered on top, so the in-app agent tool and the
  external command share one pipeline rather than two copies of the copilot.
- **`aiDraft` in reads.** `aiDrafted` + `aiDraft` already ride the external cells read
  (`GET .../files/:fileId/cells`, via `cells-read-route`'s serializer); they are now
  pinned by a regression test so an agent can always distinguish a pending AI draft from
  the committed value.
- **Known divergence.** `completionBatchSize` is written by the SPA into the local project
  record and is not yet synced into the server's `project_settings` blob, so the
  server-side cap reads the default (10) until it is. The resolver accepts both
  `completionSettings.completionBatchSize` and a top-level `completionBatchSize` so it
  picks the value up the moment either lands.

## Status addendum (2026-09-04, AQU-1176 — settings read + PatchSettings over MCP)

The settings loop is now closed on the external surface: an agent can read what it is
about to change instead of guessing the version and blind-overwriting a blob it has
never seen.

- **`GET /api/v1/external/projects/:projectId/settings`** — `{ projectId, settings,
  version, updatedAt }` (`read-routes.ts`). Same credential/scope/role gate and
  per-user throttle as every other project read (VIEWER floor; wrong-project PAT
  gets `scope_denied`). A project with no `project_settings` row reads as `{}` at
  version 0 — patch against 0 to create it. `updated_by` is deliberately NOT echoed:
  this is an agent-facing surface and that id names a human.
- **`get_project_settings`** — the MCP mirror of that read, so an MCP-only agent can
  obtain the `ifMatchVersion` its patch requires.
- **`patch_settings`** — the dedicated MCP tool for the `PatchSettings` command. Pure
  argument marshalling: per-key floors, the `POLICY_SETTINGS_KEYS` denial, the
  sole-command rule, and the version guard stay server-side in
  `commands-patch-settings.ts`, unchanged. `get_capabilities.projectSettings` documents
  the shape, as does the API map's `settings` section.
- `commandKinds` remains frozen at the v1.1 five under `commandKindsLegacy` (see the
  AQU-926 addendum above); `commands.index` stays the authoritative vocabulary, and
  `EmitEvents` is still REST-only for staging. (`describe_command` itself ships as an
  MCP tool in the AQU-1222 addendum below, with an optional `kind` — omit it for the
  index of every command.)

## Status addendum (2026-09-04, AQU-1182 — file + project lifecycle commands)

Parity epic AQU-1181 items 17/21. All four commands are ask-mode-stageable through the same
prepare → human approval → commit engine as everything above; none introduces a new event kind
or a new mutation, and no delete of any kind is exposed.

- **`RenameFile`** — `{ fileId, name }`, CONTRIBUTOR 400 (the UI's own floor for renaming a
  file). Deliberately **sugar**: prepare desugars a RenameFile batch into the equivalent
  `EmitEvents` `file.rename` batch and hands it to that engine, so there is one compile path,
  one set of existence checks, and one prepare-time id ledger. The changeset you read back
  therefore holds `file.rename` events, not a `RenameFile` entry. The named command exists
  because `describe_command` and the role-filtered index are how an agent discovers what it may
  do — "rename a file" is discoverable, "hand-build a `file.rename` payload" is not.
- **`RenameProject`** — `{ projectId, name }`, MAINTAINER 600. **`ArchiveProject` /
  `UnarchiveProject`** — `{ projectId }`, OWNER 700. Receipt-only row writes in the
  `CreateProject` family (D8): each is the sole command in its changeset, mirrors auth-worker
  `routes/projects.ts` (`PATCH /:projectId`, `POST|DELETE /:projectId/archive`) byte for byte,
  and re-runs its guards live at commit. All three are **forced to ask-mode** at prepare
  regardless of the credential's or request's mode (CreateProject's precedent): these reshape
  or retire the whole project, so an act-mode credential running unattended is a hazard, not a
  speed win. `RenameFile` deliberately does NOT force ask — it is a CONTRIBUTOR-floor label
  edit, and forcing approval on it while `SetTranslation` (which writes actual translation
  content at the same floor) stays act-capable would be incoherent.
- **Archived-tolerant role resolution** — `resolveProjectRoleShared` denies every archived
  project, which would make `UnarchiveProject` unreachable by construction. The lifecycle path
  uses the new `resolveProjectRoleIncludingArchivedShared` instead — the shared-module twin of
  the resolver auth-worker's own archive endpoints use. Ordinary read/write authority is
  untouched.
- **End-state checks** — archiving an already-archived project (or renaming to the name it
  already has) is `validation_failed` at prepare, and `plan_stale` with
  `details.status: "superseded"` at commit when a human got there first. A crash-retry
  (`status = 'committing'`) skips that check and re-applies idempotently.
- **Still not reachable, deliberately.** File *delete* stays out of the named-command surface
  while soft-delete/trash semantics are in flux (AQU-272) — it remains available only through
  the raw `EmitEvents` door. Project *delete* stays UI-only: archive is recoverable, delete is
  not. `ReorderFile` and `SetFileAnchor` from the original issue are **not implemented**: there
  is no file-ordering concept in the schema at all (`files` has no order column;
  `files-read-route.ts` orders by `last_edit_at, name`) and `files.anchor_file_id` is written
  only by `file.create`/import-reconcile, with no event kind that changes it afterwards and no
  UI affordance whose floor could be mirrored. Both need new event semantics, which the issue
  explicitly excluded — see the AQU-1182 thread.
- **MCP** — the new kinds pass through `prepare_translations`' `commands` array like
  `PatchSettings` and `EmitEvents` do, but (like those two) are not yet in that tool's
  `oneOf` input schema. A strict MCP client will reject them client-side; REST is unaffected.

## Status addendum (2026-09-09, AQU-1222 — the read half of the settings surface)

Live verification of AQU-1176 found its write half (`PatchSettings`) deployed but its
reads missing, which left the command unusable from outside: `ifMatchVersion` is a hard
equality check against the live settings version, and nothing published that number.
Three gaps closed:

- **`GET /api/v1/external/projects/:projectId`** — new REST read returning
  `{ id, name, org_id, archived, role, settings, settingsVersion, settingsUpdatedAt }`.
  `settingsVersion` is what `PatchSettings.ifMatchVersion` must equal (0 before the
  project's first settings write). The MCP `get_project` tool returns the identical
  payload — both call `external/project-detail.ts`, the single shared read, the way
  `projects-list.ts` is shared by the list adapters. Scope/role gating is unchanged:
  credential scope first, then live project role >= VIEWER, so a wrong-project
  credential gets `scope_denied` rather than a leak.
- **`describe_command` on the external surface** — the shared catalog's `paramsDoc` was
  reachable only from the in-app harness even though `get_capabilities.commands` pointed
  external agents at it. Now an MCP tool (`describe_command({ kind })`, no `kind` returns
  the index) and a REST pair (`GET /api/v1/external/commands`,
  `GET /api/v1/external/commands/:kind`). All three surfaces read
  `db/shared/command-catalog.ts`, so they cannot disagree; `agentReachable: false` kinds
  stay indistinguishable from unknown. The REST pair is unauthenticated for the same
  reason the discovery root is — static documentation, no project data.
- **`docs` link** — the API map advertised
  `github.com/genesis-ai-dev/aquilla/blob/main/docs/api/QUICKSTART.md`, a private repo
  that 404s for every external caller. `DOCS_URL` is now `/api/v1/external/docs`, served
  unauthenticated by the discovery route as a Markdown rendering **generated from the
  API map itself**, so the prose cannot drift from the machine-readable map.

## Status addendum (2026-09-10, AQU-1230 — effective-prompt preview)

Prompt tuning through the Agent API was write-only: `PatchSettings` can change
`systemPrompt`, `completionSettings`, `translationBrief` and `rules`, and the terminology
path can add concepts, but nothing showed what the copilot actually receives after
injection. An agent had to change a setting, draft a cell, and infer.

- **New read** — `GET /api/v1/external/projects/:projectId/cells/:cellId/prompt-preview`
  (required `targetLang=<lane id>`, optional `fileId=<id>`), MCP tool `get_prompt_preview`. Returns
  the assembled `messages` (system + user, exactly as sent) alongside `parts` — base
  instructions after language substitution, the brief block, the compiled rules block,
  `injectedTerms`, the retrieved `examples`, and the preceding approved-target discourse
  window — plus `generation` (the project's provider/model/temperature/maxTokens/topK)
  and `retrieval` (primitive, corpus size, upstream project). VIEWER floor, standard
  external rate limit; it drafts nothing and spends no credits.
- **Fidelity by construction, not by re-implementation.** The pure prompt builders moved
  out of `src/lib/completion/completion-service.ts` (browser-bound: `import.meta.env`,
  `window`, storage, i18n) into `src/lib/completion/prompt-build.ts`, and concept→rule
  compilation into `src/lib/terminology/compile-core.ts`. Both are alias-free and
  worker-importable — the same contract as `src/lib/parsers/parse-text-formats.ts` — so
  the preview calls the builders the editor calls, over the same AD-13 branching-search
  retrieval and the same compiled terminology rules. `completion-service.ts` re-exports
  them, so no SPA call site changed.
- **What a read cannot reproduce is named, not omitted.** `warnings` flags an empty
  effective source (an untranscribed media section) and USFM footnote markers, whose
  output contract the live call derives from the open editor buffer. Per-device provider
  overrides (user Settings, `localStorage`) are invisible server-side, so `generation`
  reports the project's configuration.

## Status addendum (2026-09-10, AQU-1229 — Living Memory read model)

Living Memory — the human-authored project brief plus the path-keyed entries the copilot
learns from — is now **readable by an external agent**, at parity with the in-app Memory
surface (AQU-932). Two GETs, `sync-worker/src/external/memory-read-routes.ts`, mirrored as
the MCP tools `list_memory` / `read_cell_memory`:

- `GET /api/v1/external/projects/:projectId/memory?status=&kind=&limit=&cursor=` — the brief
  plus every entry with its full content, status, `humanEdited`, and `kind` (derived from the
  path prefix: `examples/` → example, `decisions/` → decision, `notes/` → note,
  `observations/` → observation). Same rows and same ordering (most-recently-updated first)
  as the in-app page.
- `GET /api/v1/external/projects/:projectId/files/:fileId/cells/:cellId/memory` — what
  retrieval would inject for that cell's draft, produced by calling `buildMemoryContext`,
  the copilot's own retrieval path.

Three properties of this surface are contract, not implementation detail:

- **`inRetrieval` / `retrieval.*` report reality, not intent.** Only *approved* entries reach
  a prompt, and only the most-recently-updated `MEMORY_INDEX_RENDER_CAP` of them; the rest are
  reachable but not injected. The cap now lives in `db/shared/agent-memory.ts` and is imported
  by both the prompt assembly (`auth-worker/src/lib/agent/prompt-augment.ts`) and this read
  model, so the number an agent is told cannot drift from the prompt it describes.
- **Retrieval is project-scoped today.** There is no per-cell ranking or filtering — every
  cell in a project gets the same brief and the same index. The per-cell route therefore
  reports `retrieval.scope: "project"` rather than implying a narrowing that does not happen.
  If per-cell retrieval lands later (AQU-1232's similarity search being the likely vehicle),
  `scope` is how a caller detects it.
- **Author identities are pseudonymous (AQU-1180 default).** `created_by`/`reviewed_by`/
  `updated_by` hold usernames; agent-facing reads replace each with a keyed per-project
  pseudonym (`author_<hex>`), and `provenance.credentialId` is dropped. Stable within a
  project (so "one person made these decisions" survives), uncorrelatable across projects.
  Keyed HMAC rather than a bare hash because usernames are low-entropy and the projectId is
  already known to the caller.

## Status addendum (2026-09-10, AQU-1234 — cell-structure commands)

The command layer could write a cell's TEXT (`SetTranslation`) and create a whole file
(`PlanImport`), but not restructure an existing one. Three commands close that gap,
implemented in `sync-worker/src/external/commands-structure.ts` (shapes, validation,
floor) and `structure-engine.ts` (prepare/commit):

- **`InsertCell`** `{ fileId, value, afterCellId?, cellId?, type?, canonicalRef?, startMs?,
  endMs?, metadata? }` → `source.cell.create` plus a `source.cell.reorder` for whatever was
  anchored at that position. `afterCellId: null`/omitted inserts at the file head.
- **`DeleteCell`** `{ fileId, cellId }` → a `source.cell.reorder` per following row, a
  `target.cell.delete` per translated lane, then `source.cell.delete`.
- **`SplitCell`** `{ fileId, cellId, offset, targets, targetOffsets?, newCellId? }` →
  `source.cell.commit` truncating the original, `source.cell.create` for the second half,
  reorders, and either `target.cell.delete` per lane (`targets: 'blank'`) or a pair of
  `target.cell.commit`s per lane (`targets: 'divide'`).

All three use the SAME cell-lifecycle events the workspace emits, so the event log after an
agent restructure is indistinguishable from a human one. Each must be the **sole command** in
its changeset (a structural edit is one indivisible rewrite of a file's anchor chain; two in
one plan would have to be ordered and re-pinned against a chain the first one moved), and each
floors at **PROJECT_LEAD** — the same reasoning `emitEventsFloor` applies to `source.cell.*`:
this surface never runs the app's per-event `allowLineCreation` carve-out, so restructuring
source rows stays a re-import-shaped act.

Unlike the other engines these pin their own heads in `plannedIds.structure` rather than the
shared `preconditions` list: the shared drift gate compares both the source head and the lane's
target head for every precondition it holds, and pinning through it would fail a perfectly good
insert because somebody translated the successor cell in the meantime. A split's cut text is
computed at prepare too, so commit applies exactly what was approved rather than re-cutting
whatever the cell says at commit time.

**Validation:** both halves of a split come out unvalidated. `'blank'` removes the target rows
that held the validation; `'divide'` re-commits them, which resets `validated` because the
chain head moved. This is stated in `describe_command`.

An `EmitEvents` plan with `cell.unvalidate` always needs a person's approval when an API token
stages it, even in act mode, because withdrawing an approval lets agents write to the cell.

### Round-trip safety — refusal, not repair

Structural edits are **refused** on a file whose cells carry a preserved export slot (an IDML
v2 / OOXML package-block locator), with `validation_failed` and
`details.reason = "preserved_export_slots"`. Those exporters address cells BY locator and throw
on any cell without one: inserting makes `cellContract` throw, deleting a rejoin sibling makes
`mergeSlicedUnit` throw ("N of them are missing from this export"), and splitting would need
consistent rejoin index/count/ranges plus a protected-HTML cut that no plain-text offset can
make safely. Refusing keeps the hard requirement true by construction — a file that
round-tripped before a structure command still round-trips after it. Both failure modes are
pinned by tests in `src/lib/export/exporters/idml.rejoin.test.ts`.

USFM's lossless bundle export overlays translations onto the preserved original **by canonical
ref**, so it needs narrower guards instead:

- `InsertCell` rejects a `canonicalRef` already used in the file (a duplicate silently drops
  one of the two from the deliverable).
- `SplitCell` is refused on a cell that has a canonical ref in a file with a preserved source
  blob — the second half cannot reuse the ref, so it would vanish from the export.
- `DeleteCell` is safe: the ref's override simply disappears and the original text stands.

`SplitCell` also refuses cells carrying structured source or target HTML
(`details.reason = "structured_source_html"` / `"structured_target_html"`) — a plain-text
offset cannot cut markup without unbalancing it.

**`DeleteCell` orphan guard:** `source.cell.delete`'s projection removes exactly one `cells`
row and cleans up nothing else, so prepare refuses a cell that still owns validators, waivers,
comments, back-translations, audio takes, cell links or assignment rows, naming them in
`details.dependents`. This is the same reasoning the workspace's remove-line applies
(`src/lib/timeline/user-lines.ts` `isLineEmpty`), generalized from "the line is empty" to "the
line owns nothing" so an agent can still remove a stray imported row that has text.

### MergeCells (deferred)

`MergeCells` is deliberately **not** shipped. The issue scoped it as "include only if the
semantics for combining validation state and history are clean" — they are not, and each corner
is a product call rather than an implementation detail:

1. **History.** Two cells are two independent event chains. A merge has to pick one chain to
   survive and tombstone the other, or invent a join event the projection has no concept of.
   Either way one cell's per-cell history stops being reachable from the surviving row, which
   is a durable loss of the audit trail Aquilla's whole model rests on.
2. **Validation.** If A is validated and B is not, the merged cell is neither validated nor
   cleanly unvalidated: dropping A's validation discards real testimony, and keeping it claims
   somebody checked text they never saw. `SplitCell` escapes this because BOTH halves honestly
   lose validation; a merge has no equivalently honest answer.
3. **Everything hanging off the losing cell** — validators, waivers, comments,
   back-translations, audio takes, links, assignment rows — has to be re-pointed or dropped.
   `DeleteCell` refuses rather than guess; a merge cannot refuse, because re-pointing is the
   whole point of merging.
4. **Lanes.** Merging cells translated in different lane sets means choosing, per lane, between
   concatenation, one side, and blank — four commands' worth of policy inside one verb.

The agent-reachable path in the meantime: `SetTranslation` the combined text onto the cell you
want to keep, then `DeleteCell` the other once it owns nothing. That is two reviewable
changesets with no invented semantics, and it is what the workspace does today.

## Status addendum (2026-09-16, AQU-1283 / AQU-1282 / AQU-1294 — partner-setup hotfix)

Found while standing up the IBT Siberian Tatar pilot (`sibtatar`) end-to-end through this
API. Four gaps, all on the path every partner USFM import takes.

- **Notes survive a translated export (AQU-1295).** Content-only import parks a verse's
  notes in `metadata.usfmNotes`, and export used to replace the whole verse span with the
  translation — so every note on a translated verse left the file silently (294 of them on
  Biblica's NRT Acts, invisible until someone proofread the typeset book). The export plan
  now re-attaches a verse's own notes to its translation, at the end of the verse. Offsets
  are not preserved: a translation is a different length and word order, so the source
  offset addresses nothing in it. Placing a note back at its right point inside a
  translated verse needs a translator — that is option A in the ticket, and a separate
  piece of work. `X-Usfm-Lossy-Verse-Count` is unchanged and stays conservative: it still
  counts a verse whose span held any intra-verse marker, including one whose only markers
  were notes that are now restored.
- **Imports are content-only for real (AQU-1283).** See the Ingestion row above. Cell
  `value` no longer carries `\` markers; footnotes move to `metadata.usfmNotes`;
  `importExcludeFrontMatter` is honoured on the agent path and echoed back with its
  source. Note that excluding front matter also drops `\h`/`\mt1` titles — the same
  categories the browser importer drops — so the book intro simply is not imported. That
  is usually the wrong trade for a Bible project: the intro is part of the file and
  skipping it leaves it untranslated. Leave the setting off unless a partner asks.
- **`systemPrompt` reaches the preview (AQU-1283).** `prompt-preview` now resolves the
  top-level `systemPrompt` settings key (what `PatchSettings` writes) before falling back
  to `completionSettings.systemPrompt` and then the stock template. A key that validated
  but did nothing is worse than no key.
- **Policy keys tighten-only (AQU-1282).** See COMMAND-REGISTRY.md. An agent setting up a
  partner project in a restricted region can now set `contributeToGlobalTm: false` and
  `agentAuthorship: "none"` itself, under the same human approval as any other write.
- **The brief reaches the copilot (AQU-1282).** `SetBrief` writes the 11 sections, but the
  copilot reads the rendered L1 summary, which only the in-app brief builder used to
  generate — so an API-written brief was invisible to the AI until a human clicked
  Regenerate. Now `SetBrief`'s commit renders the summary best-effort (receipt carries
  `briefSummary: { rendered, chars, model } | { rendered: false, reason }`), and the new
  **`RegenerateBriefSummary`** command (sole, ask-mode, MAINTAINER, settings
  `ifMatchVersion`) re-runs it on demand. Rendering happens server-side through
  auth-worker's `POST /api/v1/ai/agent/internal/brief-summary`, metered on the org's
  `agent` credit rail like any other paid call; a render failure never fails the section
  write and never consumes the human approval.
- **`GET …/memory`'s brief block now agrees with `prompt-preview`.** It reports
  `settings.translationBrief` (the record the drafting prompt actually injects) with
  `reachesCopilot`, `sections` and `l1Stale`; the older `project_briefs` row is reported
  separately as `legacyBrief` when it is non-empty. Two read surfaces disagreeing about
  "the brief" is how the original bug went unnoticed. The in-app agent harness still
  injects the legacy row — unifying those two briefs is a follow-up.
- **`ProjectSetup`, the intake template, and the `project-setup` skill (AQU-1294).** Setting
  up one partner project took 8 approval URLs across 6 sequenced changesets, in an order
  only the agent knew. `ProjectSetup` is one command, one changeset, one approval: the
  server owns the expansion order and every version guard, so `plan_stale` cannot happen
  inside a plan. `GET /api/v1/external/setup-template` serves the partner intake form as
  Markdown plus a JSON schema, and `POST …/setup-template/parse` turns a filled form back
  into a `ProjectSetup` body with every blank named. `GET /api/v1/external/skills` serves
  the sequencing prose itself, so the workflow lives in one server-owned place instead of
  each partner's chat history.

## Status addendum (2026-09-26, AQU-1426 — HideCell / ShowCell)

AQU-1422 gave the editor a reversible **Hide cell**: a per-cell park flag that takes a row
out of translation and out of every export without deleting anything. Two commands give an
agent the same act, implemented in `sync-worker/src/external/commands-hide-cell.ts`:

- **`HideCell`** `{ fileId, cellId }` → `source.cell.visibility.set` with `hidden: true`.
- **`ShowCell`** `{ fileId, cellId }` → the same kind with `hidden: false`.

**Why they exist.** Before them an agent's only way to get a cell out of a file was
`DeleteCell`, which hard-deletes the row and is refused outright while the cell owns a
comment, a validator or an audio take. A stray heading or an import artefact needed the
destructive tool or a human. Hiding deletes nothing: source text, every lane's translation,
recordings, comments and validations survive and come back untouched on `ShowCell`.

Both are **sugar over `EmitEvents`**, exactly like `RenameFile` — prepare desugars them and
hands the plan to the EmitEvents engine, so existence checks, prepare-time event ids, the
approval gate, the provenance envelope and the `/events` perimeter round-trip are the same
code path every other command uses. The staged plan you read back therefore holds
`source.cell.visibility.set` events, not a `HideCell` entry.

The kind is deliberately **NOT** on `ALLOWED_EMIT_KINDS`: the raw EmitEvents door still
refuses it, and these two named commands are the only way in. That is what makes the act
discoverable (`describe_command`, the role-filtered index, `get_capabilities.commands`) and
what lets the discovery surfaces say the thing that matters — this is the reversible one.

Rules:

- **`PROJECT_LEAD`**, taken from `REQUIRED_ROLE['source.cell.visibility.set']` rather than
  restated, so this surface cannot drift below the perimeter that would refuse the event.
  A Contributor-scoped credential gets the standard role error and nothing is staged.
- Several may share one changeset, but they cannot mix with other command kinds, and hides
  cannot mix with shows — the approval page groups its effect lines by event kind, and one
  sentence cannot honestly describe both directions. Naming one cell twice is refused too.
- Prepare refuses a cell that does not exist, or one already in the state asked for: a plan
  whose whole effect is nothing is not worth a human's approval.
- Commit re-checks that the **source row** still exists (the flag lives there, so a surviving
  target row is not enough) but deliberately does **not** re-check the current visibility: the
  compiled event *sets* the flag rather than toggling it, so a human hiding the same cell
  between prepare and approval leaves commit landing exactly the state that was approved.
- Hiding is per **cell**, not per lane — one command hides the row in every target language.
- Cell reads over REST and the MCP `read_content` tool carry an explicit `hidden` boolean per
  cell, stamped at the agent boundary (`stampCellVisibility` in `read-routes.ts`). The shared
  serializer still OMITS the key on a visible row for the SPA's sake (a 30k-cell Bible file
  would pay ~15 bytes a row for a field false on all but a handful); an agent gets the
  explicit boolean because an absent key is indistinguishable from "this server does not know
  about hiding". The flag rides the SOURCE row, so a cell's visibility is resolved from there
  and stamped onto every row of that cell; a cell whose source row is not in the payload at
  all (possible on a `since=` delta read) carries no `hidden` key rather than a false one.

Out of scope here, each its own issue: the editor's own menu item and reveal toggle
(AQU-1422), exports (AQU-1423), progress/health/drafting/search (AQU-1424), the Codex
migration (AQU-1425).

## Status addendum (2026-09-27, AQU-1175 — termbase read + inflection variants)

Terminology was the one settings-adjacent surface an agent could write but not read, and
the field that decides whether a term matches at all was being dropped on the way in.
AQU-1176 / AQU-1222 shipped settings read + `PatchSettings`, and AQU-1179 put `term.*` on
the EmitEvents allowlist; this closes the remaining two gaps and documents a trap in the
rules engine.

- **New read** — `GET /api/v1/external/projects/:projectId/terms` (optional
  `status=active|draft|deprecated`, `includeDeleted=1`, `limit`, `cursor`), MCP tool
  `list_terms`. One entry per concept: `conceptId`, `sourceTerm`, `renderings`
  (`preferred|admitted|forbidden`), `status`, `notes`, `caseSensitive`, `matchOptions`,
  `createdBy`, `createdAt`/`updatedAt`, `deletedAt`. Oldest first, VIEWER floor, standard
  external rate limit. A **parity read**: it delegates to `concepts-read-route.ts`, the same
  internal route the in-app Terminology page reads, and `read_term_consistency` now shares
  the same fetcher — so the termbase an agent lists and the termbase the drift scan runs
  against cannot diverge.
- **`matchOptions` is always an object, never null.** The column is nullable and `null`
  means "all defaults", but an agent that cannot distinguish "no variants configured" from
  "variants unknown" cannot decide whether a term needs fixing. `{}` says: configured for
  exactly one surface form.
- **Read before you write.** A second `term.create` for a `sourceTerm` that already has a
  concept does not merge — it leaves the project two competing entries. Patch the existing
  `conceptId` with `term.update`.

### `match` (inflection variants) now reaches the projection — it used to be dropped

`term.create` / `term.update` accept `match: { forms?, excludedForms?, affixes?, foldMarks? }`:

| field | meaning |
| --- | --- |
| `match.forms` | extra literal source forms treated as alternates of `sourceTerm` |
| `match.excludedForms` | matched surface forms a human rejected (compared after folding) |
| `match.affixes` | allow the project's configured prefixes/suffixes around the term |
| `match.foldMarks` | ignore combining marks (vowel points, accents) on both sides |

The event kinds, `concepts.match_options` and the in-app Terminology UI have carried this
since AQU-1006, but the EmitEvents payload validators never named `match`, so it was
**silently dropped off every term written through this API** — a caller got a 200, an
applied changeset, and a concept matching one surface form. Matching is exact by default,
so in an inflected language that meant terminology through the Agent API was effectively
unusable: exact-match on `Боже Слово` flags none of its inflected forms. `match` is now
validated and forwarded, replaced wholesale when present and left untouched when absent
(the same rule as `renderings`, for the same reason — no per-item identity to merge on), so
send the full option set you want and `match: {}` to clear every option back to defaults.
`forms`/`excludedForms` are capped at 100 entries each, because every entry becomes an
alternate in a regex that runs on each keystroke in the editor.

An **unrecognized key inside `match` is rejected**, unlike the extra payload keys the other
validators drop. `{ form: [...] }` for `forms` would otherwise filter down to `{}` — i.e.
silently clear the options the caller was trying to set, and return 200 for it. Inside the
one field whose entire history is "silently dropped", a typo has to be an error.

Verify a landed term with `get_prompt_preview` (`injectedTerms`) and `read_term_consistency`.

### Caveat: rule patterns are compiled WITHOUT the `u` flag

A rule you stage through `PatchSettings` (`rules[]`) is evaluated by
`src/lib/rules/rule-engine.ts`, which compiles `new RegExp(pattern, "g" + caseFlag)` — no
`u` flag. Only terminology-derived rules (`id` prefixed `term:`) opt into `u`, because the
shared matcher's boundary patterns need `\p{L}`; user- and agent-authored patterns
deliberately do not, so that a pattern valid without `u` is never silently invalidated by
becoming illegal under `u`.

The consequence for an agent is worse than a rejected pattern: **Unicode property escapes
and `\u{...}` braces still COMPILE without `u`, and quietly mean something else.** Verified
behaviour:

| pattern | with `u` | as your rule is actually compiled (no `u`) |
| --- | --- | --- |
| `\p{L}+` | any letters | matches the literal text `p{L}` — `\p` is an identity escape |
| `\u{0301}` | U+0301 | matches 301 consecutive `u` characters (`{0301}` parses as a quantifier) |
| `\p{Cyrillic}` | *invalid property name — throws* | matches literal `p{Cyrillic}` |

So a rule written in the `u` dialect does not error, does not warn, and does not fire on
the text you meant — it silently matches nothing (or, worse, something unrelated). Nothing
surfaces in the changeset summary or in `read_quality`, because as far as the API is
concerned the pattern is a valid regex.

Write patterns in the non-`u` dialect instead: explicit ranges (`[\u0400-\u04FF]` for
Cyrillic, verified to work in both modes), `\uXXXX` escapes rather than `\u{...}`, and
literal characters where you can. Then **confirm the rule fires** against a cell you know
violates it — `read_quality` after the commit — rather than trusting the changeset receipt.

## Status addendum (2026-10-16, Zapier plan workstream B — trigger feeds)

Polling integrations (Zapier first) need newest-first feeds with stable ids. Three
reads were added; there are still no webhooks.

- **`GET /projects/:projectId/activity?kinds=&fileId=&since=&limit=&cursor=`**
  (`sync-worker/src/external/activity-route.ts`). Newest first:
  `{ items: [{ id, kind, fileId, cellId, serverSeq, serverTs, origin, author?, data }], nextCursor }`.
  - `origin` is `agent` (an Agent API or in-app agent write), `tool` (an extension) or
    `human`. `human` means no machine marker: imports, migrations and AI suggestions a
    person accepted also read as `human` (`data.aiDrafted` marks the last). The raw
    provenance envelope is never returned, because it holds user and credential ids.
  - `since=<serverSeq>` returns only events with a higher `serverSeq`. Pages are still
    newest first, so follow `nextCursor` to the end before saving a new `since` value.
    A bad value is a 400.
  - The cursor is a keyset on `server_seq` (`server_seq < cursor`, served by
    `idx_events_project_seq_id`), not the offset cursor in `pagination.ts`. Events that
    land between two calls sort above every cursor already issued, so a walk never
    repeats or skips. Pollers re-read page 1 and dedupe on `id`. An unreadable cursor
    is a 400, never a silent restart.
  - Each call scans at most the 5,000 newest events below the cursor. There is no
    `kind` index on purpose (it would slow writes on `events`), so a rare-kind filter
    may return a short or empty page plus a `nextCursor` pointing below the window.
  - `*.mirror` and `link.cursor.advance` never appear.
  - `data` is a per-kind allowlist (`projectActivityData`): comment `commentId/body/
    parentCommentId/viaAgent/scope`, target/source cell `value` (+ `laneId/targetLang`,
    `aiDrafted`), validate `editEventId` + lane, file `name/fileType/bookCode`,
    term `conceptId`. Every
    other kind returns `{}`. Raw payloads would leak validator and assignee identities
    (e.g. `cell.unvalidate.targetUsername`).
  - `author` goes through `pii.ts` like every read; `@[username]` mentions inside a
    comment body get the same treatment (pseudonym, or `@[someone]` under `none`).
  - The lane read wall applies: lane-scoped kinds on lanes the caller cannot read are
    dropped after the cursor is fixed, so filtering can shorten a page but never skip.
- **`GET /projects/:projectId/changesets/pending?limit=`**
  (`pending-changesets-route.ts`). Staged, unexpired changesets from any credential,
  newest first, Maintainer+ only: `{ data: [{ id, createdAt, summary, author?,
  approvalUrl }], nextCursor: null }`. `summary` keeps only numeric counts, `command`,
  and `{ kind, count }` per entry of an EmitEvents plan's `events` (so a staged comment
  is not an empty summary), because several summary fields are names. No `credentialId`, `commands` or `receipt`.
  Mounted from the read router, because `changesets-route.ts` would treat `pending` as
  a changeset id.
- **`?sort=created`** on `GET /projects` and `GET /projects/:projectId/files` lists
  newest first. Any other `sort` value is a 400.

## Status addendum (2026-10-16, Omnilingual ASR — agent transcription)

Spec: `docs/superpowers/specs/2026-10-16-omnilingual-asr.md` §7.

**Tools.** `transcribe_audio` and `transcription_status`. REST:
`POST /api/v1/external/projects/:projectId/transcriptions` and
`POST /api/v1/external/projects/:projectId/transcriptions/status`.

**What it does.** Transcribes either a cell's selected recorded take
(`laneId` + `fileId` + `cellId`) or raw audio (`audio: { data, format: "wav" }`,
16 kHz mono PCM16, up to 10 min). Returns
`{ text, words: [{ text, start, end }], model, timingsApproximate, creditsCharged }`.
Times are seconds from the start of the whole clip.

**Models.** `model` is `auto` (default) | `whisper` | `qwen3-asr` | `omni-ctc` | `omni-zs` | `omni-fast`.
`auto` picks Whisper for its 99 languages, Qwen3-ASR for Chinese varieties, and
Omnilingual CTC for any other language code. It never picks zero-shot or fast. `language`
(BCP-47) defaults to the lane's language code.

**Fast (`omni-fast`).** A fast first pass: Omnilingual CTC 300M, CPU, no GPU queue; less accurate than zero-shot.
It needs no warm-up. A service that does not have it yet runs the call as `omni-ctc`,
and the reply's `model` says so.

**Zero-shot (`omni-zs`).** It learns the language from up to 10 of the lane's own
takes that have a transcript (2–30 s each). By default the examples are ranked by
word overlap with the cell's source text, then validation, then length near 8–15 s;
`exampleCellIds` names them instead. It cold-starts in about 2 minutes, so warm it first.

**Same terms as the app.** Every request window goes to auth-worker's
`POST /api/v1/audio/internal/transcriptions` (shared `SYNC_SECRET_KEY`, like
DraftCells). That route runs the same code as the in-app route: the org's
`transcription.zeroShotEnabled` gate, the AI spend ceiling, the per-user rate limit,
the weekly-allowance reservation, and settlement on provider cost (Whisper/Qwen) or
metered GPU-seconds (Omnilingual). `creditsCharged` is that settlement in credit units;
it is `null` while a provider cost is still being reconciled.

**Credentials.** Ordinary REST callers need a **project-scoped** `aqk_` credential with
**read-write** access (the call spends credits), and a contributor role or higher.

Organization-scoped MCP OAuth connections can transcribe within their selected
organizations and live project permissions. The MCP request remains resource-bound;
its token cannot be replayed on ordinary REST. Write access, Contributor permissions
and project credit admission still apply.

**Windowing.** WAV is cut server-side: 30 s windows for Omnilingual, 60 s for
Whisper/Qwen. Each boundary moves back up to 2 s to the quietest 20 ms frame, so
a word is not split. A stored compressed take (webm/ogg) cannot be decoded in a
Worker, so it must fit one window. webm goes only to `omni-ctc`/`omni-zs`/`omni-fast`, because
OpenRouter does not document webm input.

**Errors.**

| Situation | Code | `details.reason` |
| --- | --- | --- |
| Zero-shot model is cold | `job_failed` | `asr_warming` (with `retryAfterSeconds` and `nextStep`) |
| Org turned zero-shot off | `permission_denied` | `zero_shot_disabled` |
| No usable examples in the lane | `validation_failed` | `zs_no_examples` |
| A webm take was sent to Whisper/Qwen | `validation_failed` | `audio_format_unsupported_for_model` |
| Allowance or credit cap reached | `rate_limited` | — |

**Preview limitation.** A PR-preview sync-worker cannot call a preview auth-worker
(see `docs/DEPLOYMENT-ENVIRONMENTS.md`), so these tools work on dev and prod only.

### Worked example: a Dholuo lane (`luo`), zero-shot

```jsonc
// 1. Warm the model and poll until it is ready (~2 min when cold).
{ "name": "transcription_status", "arguments": { "projectId": "p1", "model": "omni-zs", "warm": true } }
// → { "state": "starting", "estGpuSecPerAudioSec": 0.5 }
{ "name": "transcription_status", "arguments": { "projectId": "p1", "model": "omni-zs" } }
// → { "state": "ready", "estGpuSecPerAudioSec": 0.5 }

// 2. Transcribe one cell's take. Examples come from the lane's own recordings.
{ "name": "transcribe_audio", "arguments": {
    "projectId": "p1", "laneId": "a1b2c3d4", "fileId": "jhn", "cellId": "JHN 1:1",
    "model": "omni-zs" } }
// → { "text": "Chakruok ne Wach ni", "words": [{ "text": "Chakruok", "start": 0.42, "end": 1.1 }, …],
//     "model": "omni-zs", "timingsApproximate": false, "creditsCharged": 1.9 }

// 3. To keep it, stage it as the lane's text. The approval gate applies as for any write.
{ "name": "prepare_translations", "arguments": { "projectId": "p1", "commands": [
    { "kind": "SetTranslation", "laneId": "a1b2c3d4", "fileId": "jhn", "cellId": "JHN 1:1",
      "value": "Chakruok ne Wach ni" } ] } }
```

A take in a target lane is a recording of that lane's text, so its transcript
is stored with `SetTranslation`. A source media cell's transcript uses
`SetTranscription` instead (project-lead floor). Call `describe_command` for the
exact parameters before staging either.

## Status addendum (2026-10-26, AQU-2192 — built-in checks and rules over the settings surface)

An agent could neither see nor set a project's checks. The built-in checks that are
on by default are never stored, so the raw `settings` blob showed nothing about them,
and PatchSettings accepted any object for `rules`, `rulePenalties`,
`algorithmicChecks` and `algorithmicChecksByLane`.

- **Reading.** `GET .../projects/:projectId/settings` and `GET .../projects/:projectId`
  (and the MCP `get_project_settings` / `get_project`) now carry two more fields beside
  `settings`: `builtinChecks`, `[{ id, name, enabled, severity, overridden }]` for the
  whole project, and `builtinChecksByLane`, the same list for each lane that has its own
  `algorithmicChecksByLane` entries, keyed by lane tag (`""` is the default lane). A lane
  entry replaces the project-wide entry for that check, as on the Rules page. Bible data
  checks (`bkp:…` ids) are listed only while the project's Bible data checks are on. A
  lane the caller cannot see is left out. `settings` itself is unchanged: it is the raw
  stored blob that PatchSettings patches against.
- **Writing.** The four keys now have checked shapes (shown by
  `describe_command("PatchSettings")`). To turn checks off on a web-article project:

  ```json
  { "kind": "PatchSettings", "projectId": "p1", "ifMatchVersion": 7, "ops": [
    { "key": "algorithmicChecks", "value": {
      "usfm-structure": { "enabled": false },
      "footnote-quote-mismatch": { "enabled": false } } } ] }
  ```

  The op replaces the whole `algorithmicChecks` value, so start from the stored map in
  `settings.algorithmicChecks` and add to it. Omit `severity` to keep the default. The
  command's doc maps each Rules page name ("USFM markers") to its id (`usfm-structure`).
  Unknown check ids, unknown fields and a `type: "builtin"` rule are rejected with the
  field named. Rules read back from `settings.rules` can be patched unchanged.
- **Not covered.** The "Style rules" section of the Rules page lives in the `style_rules`
  table (auth-worker `/api/v2/projects/:id/style-rules`). It is a different store and is
  not reachable through the `rules` key. AQU-2195 (below) covers it.
- **Source of truth.** Check ids, English names and defaults live in
  `db/shared/builtin-checks.ts`; the Rules page and this read both resolve from it.

## Status addendum (2026-10-27, AQU-2195 — style rules: list and review)

"Extract from knowledge base" can propose hundreds of style rules, and until now only a
person in the Rules page could read or decide them. An agent with a project credential
can now do the whole pass.

- **Reading.** `GET .../projects/:projectId/style-rules` (MCP `list_style_rules`). Needs
  VIEWER, and a read-only credential works. Optional `?status=proposed|approved|rejected|archived`
  (anything else is `validation_failed`) and `limit` (default 100, max 500) + `cursor`.
  Each rule carries `id`, `instruction`, `category`, `scope`, `severity`, `enabled`, `status`,
  `version`, `humanEdited` and `source`; a rule that cites a knowledge document also carries
  `sourceDocTitle`. `inherited: true` marks a rule the project's org shares: it shows up here
  as it does in the app, and it cannot be reviewed through the project. The rows, the
  status filter and the ordering (newest first) come from the same code as the in-app list.
- **Writing.** One command, `ReviewStyleRules`, a sole command in its changeset:

  ```json
  { "kind": "ReviewStyleRules", "projectId": "p1", "decisions": [
    { "ruleId": "01J...", "action": "approve", "ifMatchVersion": 1 },
    { "ruleId": "01K...", "action": "reject", "ifMatchVersion": 1 },
    { "ruleId": "01L...", "action": "update", "ifMatchVersion": 1, "patch": { "severity": "major" } } ] }
  ```

  `approve` and `reject` need a `proposed` rule. `update` takes a `patch` (required there,
  refused elsewhere) of `instruction`, `category`, `severity` and `enabled`, marks the rule
  human-edited and bumps its `version`; its status stays as it was. Editing a rule and
  approving it takes two changesets, because a rule appears once per command.
- **Floor.** PROJECT_LEAD, the in-app review floor: checked at prepare (`permission_denied`
  below it) and re-resolved at commit. In ask mode the human who confirms must hold
  PROJECT_LEAD too, and a confirmation from anyone lower refuses the commit without
  consuming it. Unlike a Living Memory proposal there is no "lands as proposed" fallback:
  approving a rule changes every later draft. Act mode with a PROJECT_LEAD credential
  applies directly.
- **Batch and atomicity.** At most 500 decisions per command, one per rule; split a longer
  pass across changesets. Commit locks the rule rows, checks every decision, and writes
  nothing unless all of them pass, in one transaction. A missing rule, an org-inherited
  rule, a rule in the wrong state for its action, or a stale version refuses the whole
  commit with `details.decisions: [{ index, ruleId, code, message }]` where `code` is
  `not_found`, `org_inherited`, `invalid_state` or `stale_version`. Any `stale_version`
  makes the error `plan_stale`: re-read the list and stage again. Prepare runs the same
  check against the live rows, so most refusals arrive before a human is asked.
- **Receipt.** `receipt.rules` lists each rule's `ruleId`, `action`, new `status` and
  `version`. Approve and reject leave `version` unchanged (the in-app review does not bump
  it either); only `update` does. `reviewed_by` is the credential owner's username, as with
  the in-app route.
- **Prompt preview.** `GET .../cells/:cellId/prompt-preview` returns the style rules as
  lines of the Checks hint, `parts.checks` (AQU-2342: one checks block with the project, lane
  and org rules and the Language-profile slots), and in the assembled system message. It carries what the
  editor's drafting call carries: approved, enabled rules (the project's and its org's) that
  apply to that cell through the applicability graph. Proposed, rejected, archived and
  disabled rules never appear.

## Status addendum (2026-11-03, AQU-2342 — one place for AI instructions: changes for callers)

Every drafting prompt now reads ONE project text, `settings.translationInstructions`
(see `docs/AI-GUIDANCE.md`). Until a project writes it, it is composed on read from the old
sources (brief, a customized `systemPrompt`, Living Memory instruction/standard entries, the
decision log, the legacy agent brief, approved `decisions/` memories). What an external caller
sees differently:

- **Prompt preview — part names changed.** `GET .../cells/:cellId/prompt-preview` returns
  `parts.instructions` (the instructions block), `parts.checks` (one Checks hint: project, lane
  and org rules, the style rules in force for the cell, the filled Language-profile slots) and
  `parts.terminology` (only the concepts that occur in the cell's source, with their notes).
  Since AQU-2022, `parts.knowledge` holds the passages quoted from the project's uploaded
  documents, or "" when `knowledgeBaseEnabled` is off or none match.
  The old `parts.brief`, `parts.rules` and `parts.styleRules` are **deprecated aliases kept for
  one release**, then removed: `brief` equals `instructions`; `rules` is the rule hints of
  `checks` (no style rules) followed by `terminology`, roughly what the old rules block
  covered; `styleRules` is the style-rule lines of `checks` on their own. Their text follows
  the new block format, not the old one. Read the new names.
- **The legacy brief reads return the instructions.** `GET .../memory`'s `legacyBrief.content`
  (external) and the in-app `GET /api/v2/projects/:id/brief` now carry the RESOLVED
  instructions text, the one prompts actually use, in the same shape. The brief row's
  `version` is unchanged, so `PUT .../brief` with `ifMatchVersion` still works — but once a
  project has written instructions, the brief row no longer reaches any prompt. Write
  `translationInstructions` with PatchSettings instead.
- **Settings read.** `GET .../settings` adds `translationInstructions` (resolved) and
  `translationInstructionsStored` beside the raw `settings` blob.
- **Decisions append.** Approving an AddDecision (or a `decisions/` memory in the app) appends
  its text to the instructions; a full instructions box refuses the approval with `conflict`.
- **Brief proposals.** `propose_brief_update` is retired from the agent's tools; a legacy call
  becomes a `decisions/instructions-<hash>.md` memory proposal. Brief proposals that were still
  pending are moved into the memory queue the same way the first time the project's memory
  list is read (`GET /api/v2/projects/:id/agent-memory`): the memory carries
  `provenance.briefProposalId`, and the proposal is closed as `rejected` with
  `reviewed_by = "aqu-2342:moved-to-decisions"`. A proposal whose text breaks the memory
  rules (over 10 KB, a secret-looking string) is left pending. The `/brief/proposals` routes
  still answer, unchanged; approving one there writes the legacy brief row only.

## Status addendum (2026-11-05, AQU-2402 — unknown settings keys name the keys themselves)

Setting a built-in check through the Claude/ChatGPT **OAuth connector** was a guessing
game. `PatchSettings` refused an unrecognised key with "call
`describe_command("PatchSettings")` for the valid keys" — and that tool is deliberately
absent from the OAuth profile's tool list (`external/mcp-chatgpt-tools.ts`:
`MCP_TOOLS.filter(t => t.name !== 'describe_command')`), so the only hint on offer could
not be followed. The key was found by reading a Linear title.

- **The refusal names the keys.** `validateSettingsKeyValue` now returns
  `unknownSettingsKeyMessage(key)` (`db/shared/project-settings-keys.ts`): the key that was
  sent, the writable key the caller probably meant where one is unambiguous, and then
  every writable key, generated from `PROJECT_SETTINGS_KEYS`. `describe_command` is still
  cited for the per-key *types*, but it is no longer the only way out.
- **The read name points at the write key.** `SETTINGS_KEY_ALIASES` maps the obvious
  wrong names onto the right one — above all `builtinChecks` → `algorithmicChecks` (a read
  returns the checks under a name that cannot be written back) and `builtinChecksByLane` →
  `algorithmicChecksByLane`, plus `checks`, `qualityChecks`, `brief`, `instructions`,
  `tts`. `suggestSettingsKey` also folds case and separators (`algorithmic_checks`), and
  stays silent when a probe matches more than one key.
- **Every bad op is reported.** `validatePatchSettingsCommand` used to return at the first
  problem, so `details` carried only `ops[0]` and each wrong key cost its own round trip.
  It now reports one issue per bad op and refuses the command once at the end.
- **The tool schema names them too.** `patch_settings`'s `ops[].key` carries the writable
  keys as a JSON Schema `enum` plus the same list in prose, so a caller holding nothing
  but the tool list can turn a check on or off. The OAuth profile rewrites tool
  *descriptions* but keeps `inputSchema`, which is why the list lives there.
  `get_project_settings` now says in so many words that `builtinChecks` is read-only and
  `algorithmicChecks` is the key that writes it.

## Status addendum (2026-11-05, AQU-2407 — the brief is writable as answers over MCP)

`SetBrief` and `RegenerateBriefSummary` existed on the REST changeset surface but on no MCP
tool, so an MCP-only agent that wanted to set a brief reached for `patch_settings { key:
"translationBrief" }` and wrote the whole record by hand: `parameters`, `freeformNotes`,
`l2Markdown`, `l1Summary`, `version`, `updatedAt`, `updatedBy`, `l1GeneratedAt`. That works
and still does — but nothing checks that a hand-written `l2Markdown` / `l1Summary` agree
with the answers, and the provenance fields are whatever the agent typed.

- **`prepare_set_brief { projectId, parameters?, freeformNotes?, ifMatchVersion?,
  changesetId? }`** — the MCP door onto `SetBrief`. Answers only: the server merges the
  named sections into the live brief (unnamed sections keep their value), reassembles
  `l2Markdown` in the code-owned section order, stamps `version` / `updatedAt` /
  `updatedBy` from the credential, and re-renders the L1 summary best-effort at commit. All
  of that is `commands-set-brief.ts`, unchanged — `mcp-handlers.ts` marshals arguments and
  nothing else.
- **`regenerate_brief_summary { projectId, ifMatchVersion?, changesetId? }`** — the MCP door
  onto `RegenerateBriefSummary`: the agent's equivalent of the in-app "Regenerate summary"
  button, for a brief whose sections were committed without a render (the commit receipt's
  `briefSummary.rendered: false`) or edited in-app without one.
- **`ifMatchVersion` is OPTIONAL on both tools**, unlike `patch_settings`. Neither command
  asks the caller to read-modify-write the key, so the mandatory version only bought a
  round trip — and an agent that gave up on it reached for `patch_settings`. Omitted, the
  handler reads the live version through the same delegated settings read
  `get_project_settings` serves (identical scope, role and throttle gates) and pins it;
  passed, it is honoured verbatim, which is how a caller asserts the brief has not moved
  since it read it. Drift still answers `plan_stale` at prepare and again at commit.
- **`get_capabilities.translationBrief`** names both tools beside `get_project_settings`,
  because the brief lives *inside* the settings blob and an agent that found
  `patch_settings` first had no reason to look further.

## Status addendum (2026-11-17, AQU-2642 §4 — the orthography exception list is merged, not replaced)

AQU-2628 gave a project's target lane a spelling configuration
(`languageProfile.orthography`: the digraphs the alphabet replaced, its canonical
apostrophe, and the words those rules must leave alone). The exception list was writable
only through `PatchSettings { key: 'languageProfile' }` — a wholesale replace. That makes
proposing one word a read-modify-write of the whole profile, and two people doing it around
the same time is last-write-wins on a list where **every entry records who asked for the
word and whether a maintainer approved it**. Losing one of those entries to a race, with
nothing to say it happened, is not an acceptable outcome; the version guard turns the race
into a `plan_stale` the caller has to retry, which is only half an answer when the two
writes never actually conflicted.

- **`PatchOrthographyExceptions { projectId, ops: [{ action: "add" | "remove", word, ref? }],
  ifMatchVersion? }`** — sole command, receipt-only. It carries **ops, not a list**, and the
  list is recomputed **at commit** from the then-current stored value, so an entry someone
  else wrote while the plan waited for approval survives it. At most 200 ops per changeset;
  the merged list caps at the profile's 2000.
- **Roles are resolved live, and the acting role decides the STATUS** — the command cannot
  assert one. `contributor` (400+) proposes: the entry lands `pending`, which is inert, so
  it changes no text and silences no flag. `maintainer` (600+) adds as `approved`, and an
  add naming an already-pending word **is** the approval — the entry keeps the original
  proposer's `by` / `ref`, because it records who found the word, not who approved it.
  `remove` is maintainer-only: dropping an approved exception re-exposes the word to the
  rules, which rewrites text.
- **`ifMatchVersion` is OPTIONAL, and here that is a design statement rather than an
  ergonomic one.** A settings-version bump under a merge is not a conflict — it is the case
  the merge exists for — so pinning is how a caller *asserts* nothing moved since it read
  the profile (`plan_stale` at prepare), not a precondition of writing. The write itself is
  still version-guarded (`patchProjectSettingsShared` pinned to the version read in the same
  commit pass), so the rest of the blob can never be clobbered; a lost race re-reads and
  re-merges, up to three times, and then marks the changeset stale rather than overwriting.
- **An op whose state already holds is a no-op, not an error.** Approving an approved word or
  removing an absent one is reported in the receipt's `orthographyExceptions.words` and
  leaves the rest of the batch to apply; a plan where *every* op is a no-op stages with an
  `inert_write` warning and commits without bumping the settings version. Words are compared
  **folded** (case-insensitively, with apostrophe variants treated as one mark) because that
  is how the converter matches, so one word can never sit in the list twice.
- **A project with no `languageProfile.orthography` block is refused**, at prepare and again
  at commit. The rules and the canonical apostrophe are a maintainer's decision — this
  command never seeds one from a single word.
- **`prepare_orthography_exceptions`** is the MCP door onto it; `mcp-handlers.ts` marshals
  arguments and nothing else. The merge is pure and lives in
  `db/shared/orthography-exceptions.ts`, so the prepare preview, the commit write, the
  supersede predicate and the in-app affordance all run one rule table.
- The **reviewer-facing** half — **Propose exception** / **Add as exception** beside Fix in
  the violation panel — is still open on AQU-2642 §1. The rules above are enforced on the
  write, so whichever surface adds the button inherits them.

## Status addendum (2026-12-16, AQU-2968 — term lists and knowledge documents)

The connector could read the glossary but not write it, and could not reach the knowledge
base at all.

- **`prepare_set_terms`** applies a term list. Give `artifactId` (.csv, .tsv, .txt, .md or
  .docx, up to 5 MB; a .docx up to 2 MB) or an inline `terms` array, and `status`
  (`draft` or `active`) for the terms that are new. `laneId` says which target language the
  renderings are in and is required when the project has more than one. Project Lead (500)
  or higher; an org that has raised its glossary floor is asked for that instead.
  - It stages ordinary `term.create` / `term.update` events, so over REST the same write is
    an `EmitEvents` changeset. There is no new command.
  - Nothing is deleted. A term is matched by its source text. A match keeps every rendering,
    note and other language it has and gains what the list adds; a match that already says
    the same produces no event. A rendering's status changes when the list gives the same
    text a different one. Retired terms are skipped and reported.
  - One changeset holds 200 terms. `terms.remaining` says how many are left: confirm, then
    call again with the same list.
  - `terms.sample` shows the first rows as they were read. Columns are found by their header;
    a file without one is read in order, which for a .csv is source, target, status, note.
- **`prepare_add_knowledge_document`** stages the new `AddKnowledgeDocument` command:
  `{ projectId, artifactId, title, documentType }`, where `documentType` is `style_guide`,
  `reference_translation`, `glossary` or `other`. Maintainer (600) or higher, a sole command.
  .md, .txt and .docx; a PDF is refused, as on the REST upload. The document id is fixed when
  the plan is staged, so confirming again after a failure cannot add it twice. Knowledge
  reads now return `docType`, null for a document added without one.
- **`GET /projects/:projectId/connector-history?limit=&cursor=`** (MCP: `read_history`
  without `cellId`) lists the changesets connectors and API tokens have committed to the
  project, newest first: command kinds, counts, the document for `AddKnowledgeDocument`,
  author and time. It carries no changed text. Author names follow the project's
  authorship policy. Plans staged by the in-app agent are not in it.
