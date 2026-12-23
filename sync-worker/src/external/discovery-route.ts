// Agent API discovery root (AQU-533 cold-start hardening).
//
//   GET /api/v1/external          — unauthenticated machine-readable API map.
//   *   /api/v1/external/<other>  — JSON 404 fallback with a pointer back to
//                                   the map (mounted AFTER every real external
//                                   handler in index.ts, so it only ever sees
//                                   paths nothing else claimed).
//
// Rationale: an agent holding only an `aqk_` token has no way to learn the
// path shape, the two-host split, or the prepare→approve→commit model — every
// wrong guess used to be a bare plain-text 404. This route makes the API
// self-describing at its root so a cold-start agent converges in one request
// instead of burning tokens guessing. It exposes no data (static text only),
// so it is deliberately unauthenticated.

import { matchUiOnly, uiOnlyHint, uiOnlySection } from './ui-only'
import { PLAN_IMPORT_MAX_CELLS, SET_TRANSLATION_MAX_COMMANDS } from './commands'
import {
  CLIENT_ONLY_FORMATS,
  CLIENT_ONLY_PROSE,
  SERVER_PARSEABLE_FILE_TYPES,
} from './import-parse-formats'
import { AGENT_SKILLS } from '../../../db/shared/agent-skills'

const EXTERNAL_ROOT = '/api/v1/external'

/** Where the map points callers for prose docs.
 *
 *  AQU-1222: this used to be
 *  `https://github.com/genesis-ai-dev/aquilla/blob/main/docs/api/QUICKSTART.md`
 *  — a PRIVATE repo, so the one link every external agent was handed 404'd for
 *  everyone outside the org. The API now documents itself: this path is served
 *  by this same unauthenticated route, from the same static map below, so it
 *  cannot rot and cannot 404 for a logged-out caller. Host-relative for the
 *  same reason the rest of the map is — the caller already reached this host. */
export const DOCS_URL = `${EXTERNAL_ROOT}/docs`

/** One-line auth teaching string, shared with the 401 sites in this tier. */
export const AUTH_HINT =
  `send header "Authorization: Bearer aqk_..." (an Aquilla API credential); GET ${EXTERNAL_ROOT} for the API map`

/** The static API map served at the discovery root. Host-relative paths on
 *  purpose — the caller already reached this host, so relative paths are the
 *  only ones guaranteed correct in every environment. */
function apiMap(): Record<string, unknown> {
  return {
    name: 'Aquilla Agent API',
    version: 'v1.1',
    docs: DOCS_URL,
    conceptualModel: [
      'Reads are plain authenticated GETs.',
      'Every WRITE is a two-step changeset: (1) prepare — stage an immutable plan, get back { changesetId, digest, summary }; (2) commit — apply it by echoing that digest.',
      'Your credential has an autonomy mode. mode=act: commit applies immediately. mode=ask: commit fails with confirmation_required until a human opens the approvalUrl (returned by prepare) in a browser and approves; then call commit again.',
      'Nothing is ever applied by prepare alone, and approval alone never applies anything — your commit call does.',
    ],
    auth: {
      header: 'Authorization: Bearer aqk_...',
      note:
        'Same token for REST and MCP. Tokens are minted by a signed-in human at Preferences → Account → "API tokens" in the Aquilla app (or POST /api/v2/credentials on the identity host with a browser-session JWT — NOT with an aqk_ token). 401 means the token is missing, malformed, revoked, or expired.',
      oauth:
        'MCP hosts that run OAuth themselves (ChatGPT plugins, Claude, Codex) need no pasted token: the MCP endpoint\'s 401 carries a WWW-Authenticate resource_metadata URL (RFC 9728) naming the identity host as authorization server (authorization code + PKCE S256, clients identified by a client-metadata-document URL). The token it issues is an ordinary aqk_ credential.',
    },
    hosts: {
      thisHost: 'sync — everything under /api/v1/external/* (reads, artifacts, changesets, MCP) lives here.',
      identityHost:
        'A separate host serves /api/v2/credentials (minting, browser session required) and the human approval pages. In production: this host is https://api.aquilla.app/sync, identity is https://api.aquilla.app/identity. Agents normally never call the identity host.',
    },
    quickstart: [
      `0. Setting up a partner project? GET ${EXTERNAL_ROOT}/skills/project-setup and follow it (one ProjectSetup command, one approval).`,
      `1. GET ${EXTERNAL_ROOT}/me — confirm your token works; learn your mode (ask|act) and scope.`,
      `2. GET ${EXTERNAL_ROOT}/projects — find a projectId you can access.`,
      `3. GET ${EXTERNAL_ROOT}/projects/:projectId/files — list files; then .../files/:fileId/cells to read content.`,
      `3a. GET ${EXTERNAL_ROOT}/projects/:projectId — the project itself: settings plus the live settingsVersion a PatchSettings ifMatchVersion must match.`,
      `3b. GET ${EXTERNAL_ROOT}/commands/:kind — what a command kind takes, before you build one.`,
      `4. GET ${EXTERNAL_ROOT}/projects/:projectId and copy a target lane's id from lanes[]. Then POST ${EXTERNAL_ROOT}/projects/:projectId/changesets with { "commands": [{ "kind": "SetTranslation", "fileId": "...", "cellId": "...", "laneId": "<that id>", "value": "..." }] } — stages a plan, returns { changeset, digest, summary, approvalUrl }. laneId is required; a language tag is not accepted.`,
      `5. POST ${EXTERNAL_ROOT}/projects/:projectId/changesets/:id/commit — applies it (act mode). In ask mode this returns 428 confirmation_required: show the approvalUrl to a human, wait for their approval, then call commit again.`,
    ],
    endpoints: {
      'GET /api/v1/external/me': 'Which token am I: credentialId, autonomy mode, access (read | write), scope. Start here — a read-only token learns it here rather than from a 403 on a plan it already built. Human identity (userId/username) is returned ONLY for a credential minted with pii enabled — see privacy below.',
      'GET /api/v1/external/orgs': 'List the organizations this credential covers (up to 100): { id, name, role, role_source }. See "orgScopedReads".',
      'GET /api/v1/external/orgs/:orgId/projects': 'List one org’s projects, paged like /projects ({ data, total, nextCursor }). An org outside the credential’s scope returns scope_denied.',
      'GET /api/v1/external/orgs/:orgId/members': 'The ORG membership roster (AQU-2662): { data: [{ userId, username, role, roleName, roleSource, direct, orgOwner }], total, truncated, nextCursor: null }, highest role first. Does not page — at most 500 rows, and truncated: true with a larger total means the org has more members than that; the rows returned are the top of the ladder. OWNER 700 on that org only — the same floor as changing org membership, so a caller who cannot act on the roster cannot enumerate it either; below the floor this is permission_denied, never an empty list, and a project-scoped credential gets scope_denied because org governance is out of its reach entirely. No platform-admin elevation and no support-access widening apply: this is the one org read that names people. `role` is the org_members.role_level the AddOrgMember / SetOrgRole / RemoveOrgMember gates judge — NOT the max-wins blend GET /orgs reports for your own orgs. `direct` picks the command (SetOrgRole and RemoveOrgMember need an org_members row, AddOrgMember is refused when there is one) and `orgOwner` marks the organization’s owner seat, which none of them may demote or remove. An org role reaches every project in the org, so confining an org maintainer to N projects is RemoveOrgMember once plus InviteMember on each of the N. Rows name people by username; no email addresses are returned.',
      'GET /api/v1/external/projects': 'List accessible projects: { data, total, nextCursor }. total counts every accessible project; page with ?limit= (default 100, max 500) and ?cursor=nextCursor. Optional ?orgId= narrows to one org; ?sort=created lists newest first (default: by name).',
      'GET /api/v1/external/projects/:projectId': 'One project: { id, name, org_id, archived, role, settings, builtinChecks, builtinChecksByLane, settingsVersion, settingsUpdatedAt }. builtinChecks is the effective check list (see the settings endpoint). Read settingsVersion here before staging PatchSettings — its ifMatchVersion must equal it or prepare returns plan_stale.',
      'GET /api/v1/external/search?q=&projectIds=a,b': 'Full-text search SEVERAL projects in one call; every result carries its projectId. Optional side=source|target. See "orgScopedReads".',
      'GET /api/v1/external/commands': 'Index of every command kind you can stage. No auth needed.',
      'GET /api/v1/external/commands/:kind': 'One command kind’s full parameter doc, gotchas, and example (MCP: the describe_command tool). No auth needed.',
      'GET /api/v1/external/docs': 'This API map rendered as Markdown prose. No auth needed.',
      'GET /api/v1/external/skills': 'Index of agent skills — L2 playbooks that sequence existing commands (MCP: the get_skill tool). No auth needed.',
      'GET /api/v1/external/skills/:name': 'One skill’s full Markdown body. Start with project-setup when standing up a partner project. No auth needed.',
      'GET /api/v1/external/help': 'Index of the public Aquilla help site (app how-to pages): { site, pages: [{ path, title, description, section, url }] }. For questions about the app’s interface, not API work (MCP: the get_help tool). No auth needed.',
      'GET /api/v1/external/help/:page': 'One help page as Markdown: { path, title, url, markdown }. Accepts a page path such as help/export/ (or help/export). An unlisted page returns not_found. No auth needed.',
      'GET /api/v1/external/setup-template': 'The partner intake form as Markdown (to email a partner) plus the JSON schema of the ProjectSetup body it produces. No auth needed.',
      'POST /api/v1/external/setup-template/parse': 'Body { markdown } (the filled intake form) → { setup, warnings, nextStep }: a ProjectSetup body minus kind/projectId, every blank named, required: true on the four never-guess fields. Pure transform; no auth needed.',
      'GET /api/v1/external/projects/:projectId/files': 'List a project’s files. Optional ?sort=created lists newest first (default: most recently edited first).',
      'GET /api/v1/external/projects/:projectId/files/:fileId/cells': 'Read a file’s cells (source + target). Supports since/limit/cursor, and lane=<id> to filter targets to one lane (see multiLanguage). Cells include laneId. An empty legacy tag is still that lane’s id, not every lane.',
      'GET /api/v1/external/projects/:projectId/files/:fileId/export': 'Export a file in its delivered format (round-trip: the original artifact with current translations substituted in). lane=<id> is required. See "exporting" below.',
      'GET /api/v1/external/projects/:projectId/search?q=': 'Full-text search cells. Optional side=source|target.',
      'GET /api/v1/external/projects/:projectId/similar?cellId=': 'Translation memory: source cells most LIKE this one, each with its current target and a score in [0,1]. Pass cellId (the query cell is excluded) or text=<free text>, not both. Optional limit (default 10, max 50). LEXICAL ONLY — scored by term overlap, NOT by meaning: it will not find a paraphrase that shares no words. Use search when you know the words you want; use this when you have a line and want prior renderings of similar lines.',
      'GET /api/v1/external/projects/:projectId/cells/:cellId/history': 'Append-only event history for one cell.',
      'GET /api/v1/external/projects/:projectId/connector-history': 'What connectors and API tokens have written to the project, newest first, one entry per committed changeset: { data: [{ changesetId, committedAt, via, commands, summary, document?, author }], nextCursor }. summary holds counts only. Glossary terms and knowledge documents, which belong to no cell, show here. Optional limit (default 25, max 100), cursor.',
      'GET /api/v1/external/projects/:projectId/activity': 'Project activity feed, newest first: { items: [{ id, kind, fileId, cellId, serverSeq, serverTs, origin, author, data }], nextCursor }. origin is agent, tool or human; human means no sign of a machine, so imports and AI suggestions a person accepted count as human (see data.aiDrafted). Optional since=<serverSeq> returns only newer events: follow nextCursor to the end before you save a new since value. Optional kinds=comment.create,target.cell.commit,…, fileId=<id>, limit (default 50, max 100), cursor. The cursor is a keyset on serverSeq, so walking it never repeats or skips an event even as new ones arrive; to poll for new activity, re-read page 1 and dedupe on id. Each call scans at most the 5000 newest events below the cursor, so a rare-kind filter can return a short or empty page with a nextCursor — keep walking if you need older matches. data is a per-kind allowlist (comment body, translated value, file name, …), never the raw payload. Replication bookkeeping kinds (*.mirror, link.cursor.advance) never appear.',
      'GET /api/v1/external/projects/:projectId/comments':
        'Reviewer comment threads, oldest first. Optional fileId, or fileId+cellId for one cell; limit (default 50, max 200) + cursor to page. parentCommentId null = thread root. `author` is a per-project pseudonym unless the credential was minted with real identities; `viaAgent` marks comments this API posted. Reply with an EmitEvents changeset carrying comment.create + parentCommentId.',
      'GET /api/v1/external/projects/:projectId/members': 'The project membership roster (AQU-2403): { data: [{ userId, username, role, roleName, roleSource, direct }], total, truncated, pendingInvites: [{ email, role, roleName, invitedAt, expiresAt }], nextCursor: null }, highest role first. pendingInvites (AQU-2966) are people who were emailed an invite and have not joined: not members, so check it before inviting anybody again. Does not page — at most 500 rows, and truncated: true with a larger total means more people reach the project than that (an org whose every member holds its projects through the org path); the rows returned are the top of the ladder, so the people a membership command could be aimed at are never the ones cut. MAINTAINER 600 and above only — the same floor as changing membership, so a caller who cannot act on the roster cannot enumerate it either; below the floor this is permission_denied, never an empty list. `role` is the EFFECTIVE (max-wins) level the membership caps are judged against, and `roleSource` is the winning path (override = a direct project_members row, group = a team grant, org = an organization role, creator = they created the project). `direct` picks the command: SetRole and RemoveMember act on the direct row only and are rejected with conflict not_a_direct_member without one, while InviteMember is rejected with already_member when there is one. RemoveMember drops the direct row ONLY — org, team and creator paths are additive and still confer access, so check roleSource before promising that a removal ends somebody’s access. Rows name people by username; a membership command may name its target by either (AQU-2576 — `username` accepts an email address, and `email` is an accepted alias for it; an InviteMember address with no verified account is sent an emailed invite at commit, AQU-2966).',
      'GET /api/v1/external/projects/:projectId/settings': 'Project settings blob + its live version: { projectId, settings, builtinChecks, builtinChecksByLane, version, updatedAt, translationInstructions, translationInstructionsStored }. `translationInstructions` is the RESOLVED project instructions — the one text every drafting prompt carries (copilot, in-app agent and its draft tool, DraftCells, Autopilot); `translationInstructionsStored: false` means it is composed on read from the brief, a customized systemPrompt, Living Memory instruction entries and the legacy agent brief. Write it with a PatchSettings `translationInstructions` op. Read this before staging a PatchSettings command — `version` is the ifMatchVersion that command requires. No settings row yet reads as {} at version 0. `settings` is the raw stored blob and holds only OVERRIDES: a built-in check that is on by default is never stored. `builtinChecks` lists every check in force as [{ id, name, enabled, severity, overridden }] (defaults with `algorithmicChecks` laid over them; Bible data checks appear only while the project\'s Bible data checks are on). `builtinChecksByLane` does the same for each lane that has its own `algorithmicChecksByLane` entries, keyed by lane tag. Change a check by patching `algorithmicChecks`, never these read-only fields.',
      'GET /api/v1/external/projects/:projectId/cells/:cellId/prompt-preview': 'The prompt the project copilot would actually send for this cell — assembled messages plus labeled parts (parts.base role text, parts.instructions, parts.checks, parts.terminology + injectedTerms, parts.knowledge (uploaded-document passages, only with knowledgeBaseEnabled on), examples, precedingContext). parts.base is the FIXED role text (AQU-2342): a stored `systemPrompt` setting does not replace it, and a project that still holds a customized one gets a warnings entry saying where its text went instead (AQU-2404). parts.brief, parts.rules and parts.styleRules are DEPRECATED aliases (AQU-2342, removed after one release): brief = instructions; rules = the rule hints of checks plus terminology; styleRules = the style-rule lines of checks. Optional targetLang=<lane>, fileId=<id>. Use it to verify a PatchSettings prompt change or a term.* write instead of guessing.',
      'GET /api/v1/external/projects/:projectId/memory': 'Living Memory: the resolved project instructions (`instructions`), the brief interview record, plus every memory entry (examples, decisions, notes, observations) with its status — the same rows the in-app Memory page shows. Filter with ?status=proposed|approved|rejected|archived and ?kind=example|decision|note|observation|other. Each entry carries inRetrieval: whether the in-app agent is actually being given it.',
      'GET /api/v1/external/projects/:projectId/style-rules': 'The Rules page’s Style rules section: every rule (natural-language instruction, category, scope, severity, enabled, status, version, source with sourceDocTitle) the project owns or inherits from its org, newest first. Filter with ?status=proposed|approved|rejected|archived; page with limit (default 100, max 500) + cursor. inherited: true marks an org-owned rule that cannot be reviewed through the project. Only approved, enabled rules reach a drafting prompt, as lines of the Checks hint (see prompt-preview parts.checks). Approve, reject or edit with a ReviewStyleRules changeset, sending each rule’s version as ifMatchVersion.',
      'GET /api/v1/external/projects/:projectId/files/:fileId/cells/:cellId/memory': 'What the in-app agent’s retrieval would inject for that cell: the project instructions plus the capped approved-memory index (drafting prompts carry the instructions, not the index). Retrieval is project-scoped today (no per-cell narrowing) — the response says so in retrieval.scope.',
      'GET /api/v1/external/projects/:projectId/quality': 'Quality signals per file: health score (0-100), coverage (total/filled/validated cells + percentages) and the project rollup. Optional fileId=<id> to scope to one file. lane=<id> is required; the response laneId is that id. Same numbers the in-app health ring and progress surfaces show.',
      'GET /api/v1/external/projects/:projectId/terms/consistency': 'Term-consistency drift: per active concept, how many occurrences used an approved rendering, which cells used which rendering, and which cells used none. Optional fileId=<id>, onlyDrift=1 (findings with flagged cells only). lane=<id> is required; the response laneId is that id. Runs the same scan as the in-app "Check file" pass.',
      'GET /api/v1/external/projects/:projectId/terms': 'The project termbase: one entry per glossary concept with its conceptId, sourceTerm, renderings (preferred|admitted|forbidden), status (active|draft|deprecated), notes, caseSensitive and matchOptions, oldest first. Optional status=<one of those>, includeDeleted=1, limit + cursor. Same rows as the in-app Terminology page. Read it before writing a term: a second term.create for an existing sourceTerm does not merge, and matchOptions.forms is what makes a term match its inflected forms at all (matching is exact without it). Write via an EmitEvents changeset carrying term.* events.',
      'POST /api/v1/external/projects/:projectId/artifacts': 'Upload raw bytes (max 64MiB). Headers: x-artifact-name (required), content-type, x-artifact-kind (source|audio).',
      'GET /api/v1/external/projects/:projectId/artifacts/:artifactId': 'Artifact metadata (/content for bytes, /inspect for a format sniff).',
      'POST /api/v1/external/projects/:projectId/artifacts/:artifactId/parse': 'Parse a source artifact with the built-in importers. Default = preview { fileName, fileType, totalCells, sampleCells, warnings }; body { "stage": true } also stages a PlanImport changeset linking the artifact. See "importing" below.',
      'POST /api/v1/external/projects/:projectId/knowledge': 'Upload a knowledge-base (reference) document — a published Bible, approved prior translations, a style guide. Body = raw bytes, header x-doc-name: <filename> (required, URL-encoded). Extensions: .md .txt .docx (25MB cap); a .pdf is refused here, since PDFs are read only in the app: send its text as .txt or .md. Needs PROJECT_LEAD, the same floor as the in-app upload. Text is extracted and indexed server-side; a direct write, NOT a changeset. → { doc, textTruncated? }: textTruncated: true means the document is very long and only its first 2 million characters were read and indexed.',
      'GET /api/v1/external/projects/:projectId/knowledge': 'The project’s knowledge-base documents plus its org’s shared ones: name, sizeBytes, indexStatus (pending|ready|failed), indexError (why the last indexing run ended where it did, including on a ready doc whose summaries are missing), nodeCount and docSummary each. Read it after an upload to confirm it landed and was indexed instead of trusting silence. Deleting a document is UI-only.',
      'POST /api/v1/external/projects/:projectId/transcriptions': 'Speech to text with word timings. Body { laneId, fileId, cellId } transcribes that cell\'s selected recorded take; or { audio: { data: <base64>, format: "wav" } } (16 kHz mono PCM16, windowed server-side, up to 10 min). model: auto (default: Whisper for its languages, Qwen3-ASR for Chinese varieties, Omnilingual CTC for 1,600+ others) | whisper | qwen3-asr | omni-ctc | omni-zs | omni-fast. omni-fast is the fast first pass: Omnilingual CTC 300M, CPU, no GPU queue; less accurate than zero-shot; auto never picks it. omni-zs (zero-shot) learns a low-resource language from up to 10 of the lane\'s own recorded + transcribed cells (auto-picked by source-text overlap, or exampleCellIds); warm it first via /transcriptions/status. language (BCP-47) defaults to the lane\'s. → { text, words: [{ text, start, end }], model, timingsApproximate, creditsCharged }. Spends workspace credits; needs a project-scoped read-write credential and CONTRIBUTOR. Writes nothing — store a result with a changeset (SetTranslation for a target take, SetTranscription for a source media cell). A cold zero-shot model fails job_failed with details.reason "asr_warming"; an org that turned zero-shot off gets permission_denied.',
      'POST /api/v1/external/projects/:projectId/transcriptions/status': 'Omnilingual readiness. Body { model: "omni-zs"|"omni-ctc"|"omni-fast", warm?: true } → { state: cold|starting|ready, estGpuSecPerAudioSec }. warm: true starts a cold model (free; ~2 min for omni-zs). Poll until ready before an omni-zs transcription.',
      'POST /api/v1/external/projects/:projectId/changesets': 'Prepare (stage) a changeset. Body { commands: [...], id?, autonomyMode? }. Command kinds: SetTranslation, PlanImport, LinkMedia, RenameFile, EmitEvents, PatchSettings, UpdateProjectSettings, CreateProject, CreateOrg, RenameProject, ArchiveProject, UnarchiveProject, InsertCell, DeleteCell, SplitCell, HideCell, ShowCell, SetSource, SetTranscription, SetTiming, SetTrackOverride, ReviewStyleRules, AddKnowledgeDocument, InviteMember, SetRole, RemoveMember, AddOrgMember, SetOrgRole, RemoveOrgMember — call describe_command (MCP) or see docs/COMMAND-REGISTRY.md for per-kind params, floors, and sole-command rules. See "settings" below for the PatchSettings shape. CreateOrg needs an unscoped credential and takes only { name }; the :projectId in the path is just the changeset’s filing id (no project is created) and its receipt carries orgId. AddOrgMember / SetOrgRole / RemoveOrgMember are ORG-level and owner-only: each is the sole command in its changeset, always ask-mode, and the :projectId is likewise only the filing id — read the roster with GET /orgs/:orgId/members first.',
      'GET /api/v1/external/projects/:projectId/changesets/pending': 'Every staged, unexpired changeset on the project waiting for approval, by any credential, newest first: { data: [{ id, createdAt, summary, author, approvalUrl }], nextCursor: null }. Maintainer and above only (the people who can approve); summary is counts plus command kind. Optional limit (default 25, max 100).',
      'GET /api/v1/external/projects/:projectId/changesets/:id': 'Changeset status/summary/digest/receipt/approvalUrl.',
      'POST /api/v1/external/projects/:projectId/changesets/:id/commit': 'Commit a prepared changeset. Idempotent; safe to retry.',
      'POST /api/v1/external/projects/:projectId/changesets/:id/discard': 'Discard a staged changeset.',
      'POST /api/v1/external/mcp': 'MCP server (JSON-RPC 2.0, streamable HTTP, same bearer token). Tools mirror the REST surface — see "mcp" below.',
    },
    privacy: {
      note:
        'Translator identity is not agent-readable by default (AQU-1180). Everything this API returns ends up in whatever AI console holds the token, so author fields are pseudonymous unless a human deliberately opted in.',
      authorFields:
        'Cell reads carry lastEditor and history events carry author. By default both are a stable per-project opaque id (e.g. "u_3f9ab21c"): you can tell that two edits came from the SAME person, and nothing else. The ids are per-project — the same translator is a different id in another project, so do not correlate across projects. Machine authors ("importer", "system", "agent") pass through under their real names.',
      pii: 'A credential minted with pii enabled returns real usernames, and GET /me additionally returns userId + username. Only an OWNER of the credential\'s org/project can mint one, and it is off unless they asked for it.',
      agentAuthorship:
        'A project may set agentAuthorship: "none", in which case lastEditor and author are ABSENT from the payload entirely (the key is missing, not null) regardless of the token. Do not treat a missing author as a data error; the project has opted out of authorship exposure. An agent may SET this to "none" (tightening — AQU-1282), and may never clear it.',
      auditing: 'Every read call is recorded against the calling credential (which project, which file or cell, how many rows).',
    },
    // AQU-1178: what is deliberately NOT here, so an agent stops guessing at
    // endpoints that will never exist. Same list the MCP get_capabilities tool
    // publishes and the 404 hints quote (sync-worker/src/external/ui-only.ts).
    uiOnly: uiOnlySection(),
    // AQU-1294: skills — server-owned sequencing prose. Same shared set the MCP
    // get_skill tool and the in-app harness serve (db/shared/agent-skills.ts).
    skills: {
      index: AGENT_SKILLS.map((s) => ({ name: s.name, title: s.title, oneLiner: s.oneLiner })),
      endpoint: `GET ${EXTERNAL_ROOT}/skills/:name`,
      note:
        'A skill sequences EXISTING commands and routes; it adds no capability and stages nothing on its own. project-setup: intake template → one ProjectSetup command → one approval → verification receipt.',
    },
    // AQU-2581: app help from the public help site, not API documentation.
    help: {
      index: `GET ${EXTERNAL_ROOT}/help`,
      endpoint: `GET ${EXTERNAL_ROOT}/help/:page`,
      tool: 'get_help',
      note:
        'Public app help from https://help.aquilla.app: how to do things in the Aquilla app and where its controls are. Not API documentation: for commands use describe_command and for API workflows get_skill.',
    },
    accessCeiling: {
      note:
        'AQU-1242: every token carries an access ceiling alongside its autonomy mode. `write` is the original grant. `read` makes the whole API read-only: GET /me reports access: "read", and changeset prepare, changeset commit and artifact upload all answer 403 scope_denied, while reads, search, history and export work normally. It is a CEILING, never a grant — the owner’s live project role is still resolved on every call, so a read-only token can only narrow what its owner could already do.',
      whyNotMode:
        'Do not read `mode` as whether you may write. `mode` is the autonomy dial for writes that are already permitted (ask parks them at a human approval, act applies them); `access` is whether writing is possible at all. An ask-mode token still writes — with a human in the loop. A read-only token never does, in either mode.',
      minting:
        'Access is fixed when a human mints the token (Preferences → Account → "API tokens") and cannot be raised by any API call. An agent that needs to write must ask its human for a read-write token.',
    },
    orgScopedReads: {
      note:
        'Credentials are scoped org-or-project. An ORG-scoped token can work a partner’s whole workspace from one credential: list its orgs, enumerate each org’s projects, and search several projects in one call. Scope only ever narrows — a PROJECT-scoped token sees exactly its one project (and that project’s org) from these routes, and naming anything outside the scope returns scope_denied rather than an empty list, so "not yours" never looks like "empty".',
      workflow: [
        `1. GET ${EXTERNAL_ROOT}/orgs → { data: [{ id, name, role, role_source }] } — the orgs this credential covers.`,
        `2. GET ${EXTERNAL_ROOT}/orgs/:orgId/projects (or ${EXTERNAL_ROOT}/projects?orgId=:orgId) → that org’s projects.`,
        `3. GET ${EXTERNAL_ROOT}/search?q=term&projectIds=proj-a,proj-b → one merged, rank-ordered result set; each row carries its projectId, and the response echoes the projectIds searched.`,
      ],
      maxProjectsPerSearch: 10,
      strictness:
        'Cross-project search is all-or-nothing: if ANY listed project is unknown, outside the credential’s scope, or one you have no membership on, the whole call fails (not_found / scope_denied / permission_denied) instead of returning a quietly partial result set. It also costs one search-rate-limit unit per project searched.',
      privacy:
        'These routes expose ids, names, and YOUR role level only — no org member lists, emails, or owner identities.',
    },
    importing: {
      note:
        'Artifact-first file imports: preserve the ORIGINAL bytes first (enables round-trip export), then let the server parse them with Aquilla\'s built-in importers and stage a human-approvable PlanImport changeset. The MCP tools preview_import / prepare_import wrap steps 2–3.',
      workflow: [
        `1. POST ${EXTERNAL_ROOT}/projects/:projectId/artifacts with header "x-artifact-name: <filename>" and the raw file bytes as the body (max 64MiB) → { artifactId }.`,
        `2. POST ${EXTERNAL_ROOT}/projects/:projectId/artifacts/:artifactId/parse (empty body) → PREVIEW: { fileName, fileType, totalCells, sampleCells, warnings, results }. Pass { "fileType": "..." } to override detection (required for po/properties/obs/sbv, which are not sniffable).`,
        `3. Same route with { "stage": true } (plus optional fileName/sourceLanguage/targetLanguage/resultIndex, and laneId when the file already has translations) → stages a PlanImport changeset linking the artifact; returns the standard { changeset, digest, summary, approvalUrl }. laneId is a lane id from GET .../projects/:projectId, not a language tag.`,
        `4. POST ${EXTERNAL_ROOT}/projects/:projectId/changesets/:id/commit as usual (ask mode: human approval at the approvalUrl first).`,
      ],
      limits: {
        maxArtifactBytes: 25 * 1024 * 1024,
        planImportMaxCells: PLAN_IMPORT_MAX_CELLS,
        // AQU-1852: the SetTranslation batch ceiling, named here so a caller
        // sizing a whole-book batch learns it from discovery rather than from a
        // validation_failed. Above it, prepare refuses; split the work.
        setTranslationMaxCommands: SET_TRANSLATION_MAX_COMMANDS,
      },
      serverParseableFormats: SERVER_PARSEABLE_FILE_TYPES,
      clientOnlyFormats: CLIENT_ONLY_FORMATS,
      unsupportedFormats:
        `${CLIENT_ONLY_PROSE} need DOM/browser parsers and are not yet server-parseable — import them through the in-app Import dialog, or parse them yourself and stage raw PlanImport cells (POST .../changesets with a PlanImport command). A multi-book USFM artifact parses into one file per book; stage each book separately via resultIndex.`,
    },
    livingMemory: {
      note:
        'Living Memory is what the in-app agent has learned about a project: path-keyed entries (examples/<slug>.md, decisions/<slug>.md, notes/<file>/<cell>-<digest>.md, observations/…) that move proposed -> approved -> archived under human review. Only APPROVED entries reach a prompt, and only the most-recently-updated indexRenderCap of them, and only into the in-app agent’s chat — the drafting prompts read the project instructions (settings.translationInstructions) instead. Approving a decisions/ entry appends its text to those instructions; the agent is given each entry as path + first line and pulls full text just-in-time.',
      reading: [
        `GET ${EXTERNAL_ROOT}/projects/:projectId/memory — instructions + brief + entries + per-entry inRetrieval. Read this before proposing an entry: it tells you whether one already exists at that path and whether it was approved.`,
        `GET ${EXTERNAL_ROOT}/projects/:projectId/files/:fileId/cells/:cellId/memory — exactly what retrieval would inject for that cell's draft, so you can predict what the in-app agent is working from.`,
      ],
      privacy:
        'Author fields (createdBy/reviewedBy/brief.updatedBy) are per-project pseudonyms, never usernames — stable within a project, uncorrelatable across projects. Translator identity is not agent-readable.',
    },
    styleRules: {
      note:
        'Style rules are the natural-language rules in the Rules page’s Style rules section. “Extract from knowledge base” proposes them (often hundreds); a project lead approves, rejects or edits each. Only APPROVED, ENABLED rules reach a drafting prompt, and only where their scope applies to the cell.',
      reading: [
        `GET ${EXTERNAL_ROOT}/projects/:projectId/style-rules?status=proposed — the rules awaiting review, each with the version to send back and the knowledge document it cites.`,
      ],
      writing: [
        'Stage one ReviewStyleRules command: { kind, projectId, decisions: [{ ruleId, action: approve|reject|update, ifMatchVersion, patch? }] }. PROJECT_LEAD or above; at most 500 decisions; one per rule.',
        'The batch is all or nothing: a missing, org-owned, wrongly-stated or stale rule refuses the whole commit (details.decisions lists each) and changes nothing. A stale version is plan_stale: re-read the list and stage again.',
      ],
    },
    exporting: {
      note:
        'The other end of the import loop (AQU-858): pull a finished file back out in the format its consumer actually reads — USFM for Paratext, say — without a human clicking Export in the app. The export reconstructs the ORIGINAL artifact preserved at import time with the current translations substituted in; untranslated segments keep their source text so the file stays valid. The MCP tool export_file wraps the same route.',
      workflow: [
        `1. GET ${EXTERNAL_ROOT}/projects/:projectId/files — find the fileId.`,
        `2. GET ${EXTERNAL_ROOT}/projects/:projectId/files/:fileId/export?lane=<lane id> → the file bytes, with Content-Disposition naming it. lane is required and is a lane id, not a language tag.`,
        '3. Check the fidelity headers before delivering (below), then hand the bytes to whatever consumes them.',
      ],
      fidelityHeaders: {
        'X-Export-Mode':
          'Absent = round-trip (translations were substituted). "raw-original" / "raw-sidecar" = this format has no server-side target serializer yet, so the response is the preserved ORIGINAL bytes with NO translations in them — do not deliver it as a translation.',
        'X-Usfm-Lossy-Verse-Count':
          'USFM only: verses whose intra-verse markers (footnotes, poetry, character markers) the plain-text substitution dropped. 0 = clean round-trip.',
      },
      roleFloor:
        'Export is gated HIGHER than reading: the floor is the org\'s exportMinRole setting, MAINTAINER by default (an org may raise or lower it). A VIEWER/CONTRIBUTOR credential that can read a project still gets permission_denied here, and retrying will not change that.',
      notes:
        'A file with no preserved source artifact returns not_found — it must be re-imported before it can be exported. Binary results (docx/pptx/idml side-cars) come back as raw bytes over REST; the MCP export_file tool cannot carry them (JSON-RPC is text) and fails with validation_failed naming this URL instead.',
    },
    settings: {
      note:
        'Project settings are read with GET .../projects/:projectId/settings and changed with the PatchSettings command — a FIELD-SCOPED write: keys you do not name are left byte-identical, so you can never clobber settings you have not read. Prefer it over UpdateProjectSettings (deprecated whole-blob replace).',
      workflow: [
        `1. GET ${EXTERNAL_ROOT}/projects/:projectId/settings → { projectId, settings, builtinChecks, builtinChecksByLane, version, updatedAt }.`,
        `2. POST ${EXTERNAL_ROOT}/projects/:projectId/changesets with { "commands": [{ "kind": "PatchSettings", "projectId": "...", "ops": [{ "key": "translationInstructions", "value": "..." }], "ifMatchVersion": <that version> }] } — one op per key (duplicates rejected); top-level keys only; each op replaces its key's value wholesale. JSON cannot carry undefined, so write null rather than deleting a key. sourceLanguage, targetLanguage, targetLanes, and archivedLanes are not settings — create lanes with CreateProject or ProjectSetup.`,
        '3. Commit as usual (ask mode: a human approves at the approvalUrl first). `ifMatchVersion` is re-checked at commit — a racing writer surfaces as plan_stale, so re-read and re-prepare.',
      ],
      rules:
        'PatchSettings must be the SOLE command in its changeset. Floors: every key needs MAINTAINER 600 (the language keys use the org language-edit floor, default 600). `terminology` is retired (AQU-1724): PatchSettings, ProjectSetup and UpdateProjectSettings reject a write to it with validation_failed — write key terms with term.create / term.update events in an EmitEvents changeset. The policy keys that govern agent oversight itself — agentMemoryAutonomy, validationRoleFloor, validationNamedUsers, validationCount, validationCountAudio, allowSelfValidation, validationRoleFloorAudio, validationNamedUsersAudio, allowSelfValidationAudio, harmonize_min_role, contributeToGlobalTm, cellEditingFloor, agentAuthorship — are writable in the RESTRICTIVE direction ONLY (AQU-1282): a write that TIGHTENS oversight stages like any other, a write that would LOOSEN it returns permission_denied naming the key in details.loosening, and the direction is re-checked against live settings at commit. GET /api/v1/external/commands/PatchSettings has the per-key direction table. UpdateProjectSettings (deprecated whole-blob replace) is still rejected outright if its blob would change any policy key.',
    },
    multiLanguage: {
      note:
        'A project holds a source lane and any number of target lanes. Each lane has an id (lanes.id), a name, a language, and a role. Writes and reads that mean a target lane take that id as laneId (or ?lane= / ?targetLang=). A language tag is not a lane id and is not aliased. Omitting the id is validation_failed and names this discovery endpoint. GET .../projects/:projectId returns the lanes you may use; a lane you cannot see is absent, the same as one that does not exist. Preconditions/drift are lane-scoped: edits to the same cell in different lanes never invalidate each other\'s changesets.',
      workflow: [
        `1. Read the lanes: GET ${EXTERNAL_ROOT}/projects/:projectId → lanes: [{ id, name, language, role }]. Create them with CreateProject or ProjectSetup (lanes: [{ role, language, name?, code? }]). Do not write sourceLanguage, targetLanguage, targetLanes, or archivedLanes.`,
        '2. Write per lane: "laneId" on SetTranslation, DraftCells, PlanImport variants, SplitCell targetOffsets, and the EmitEvents kinds that address one cell is that id. It is required. An unknown id, a tag, or a lane you cannot see is validation_failed with "lane does not exist".',
        `3. Read per lane: GET .../files/:fileId/cells?lane=<id>, export, quality, and term consistency use the same ?lane=<id>, and prompt-preview uses ?targetLang=<id>. The value is the lane id. Cells, quality, and term consistency come back with laneId.`,
        '4. Importing a file can seed a lane: each PlanImport cell takes "variants": [{ "laneId": "<id>", "content": "..." }]. A bilingual parse passes the same id as laneId. A ProjectSetup import that omits it lands on the single target lane that plan leaves; with none or several, laneId is required.',
      ],
    },
    mcp: {
      endpoint: `${EXTERNAL_ROOT}/mcp`,
      note:
        'Any MCP client that speaks streamable HTTP with bearer auth works. First tool to call: get_capabilities.',
      claudeCode:
        'claude mcp add aquilla --transport http <this-host>/api/v1/external/mcp --header "Authorization: Bearer $AQUILLA_TOKEN"',
      mcpJson: {
        mcpServers: {
          aquilla: {
            type: 'http',
            url: '<this-host>/api/v1/external/mcp',
            headers: { Authorization: 'Bearer aqk_your_token_here' },
          },
        },
      },
    },
    errors: {
      shape: '{ "error": { "code", "message", "details?" } }',
      codes: {
        permission_denied: '401/403 — bad token, or your live project role is below the operation’s minimum. Do not retry unchanged.',
        scope_denied: '403 — credential’s scope does not cover this: either its org/project scope excludes the resource, or it is a READ-ONLY credential (access: "read") and the call writes. Re-reading GET /me tells you which. Neither is retryable and neither is about your project role — a read-only refusal cannot be fixed by anything the agent does, only by a human minting a read-write token.',
        validation_failed: '400 — malformed request; fix per message, do not retry unchanged.',
        not_found: '404 — no such resource (or not visible to you).',
        plan_stale: '409 — state drifted since prepare; re-prepare a fresh changeset. details.status distinguishes "stale" (the plan no longer describes reality) from "superseded" (its end-state already exists — a human did the work; nothing to re-prepare).',
        conflict: '409 — CreateProject id claimed by someone else; pick another id and re-prepare.',
        confirmation_required: '428 — ask-mode commit needs a human approval at the approvalUrl first.',
        rate_limited: '429 — too many requests from this account in the current 15-minute window (enforced per USER on every external route, so minting extra credentials does not raise the cap; back off and retry after the window rolls over). CreateOrg has its own, much tighter cap: 5 staged org creations per user per 15 minutes.',
        job_failed: '500 — server-side failure; safe to retry once.',
      },
    },
  }
}

/** Render any JSON value from the API map as Markdown.
 *
 *  Deliberately generic: `apiMap()` above stays the SINGLE source of truth and
 *  this function contributes no prose of its own, so the human-readable docs
 *  cannot drift from the machine-readable map the way a hand-written file in
 *  another repo did (AQU-1222). */
function renderMarkdown(value: unknown, depth: number): string[] {
  if (value === null || value === undefined) return ['_none_']
  if (typeof value === 'string') return [value]
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)]

  if (Array.isArray(value)) {
    const out: string[] = []
    for (const item of value) {
      const [head = '', ...tail] = renderMarkdown(item, depth + 1)
      out.push(`- ${head}`, ...tail.map((line) => `  ${line}`))
    }
    return out
  }

  const out: string[] = []
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const rendered = renderMarkdown(child, depth + 1)
    if (rendered.length === 1 && !rendered[0].startsWith('- ')) {
      out.push(`- **${key}** — ${rendered[0]}`)
    } else {
      // h2..h6 — Markdown has no deeper heading level.
      out.push('', `${'#'.repeat(Math.min(6, depth + 2))} ${key}`, '', ...rendered, '')
    }
  }
  return out
}

/** GET /api/v1/external/docs — the API map as prose, so `docs:` points at
 *  something an external, logged-out caller can actually open. */
function docsMarkdown(): string {
  return ['# Aquilla Agent API', '', ...renderMarkdown(apiMap(), 0), ''].join('\n')
}

/** JSON body for unmatched /api/v1/external/* paths — same error envelope as
 *  every other external error, plus enough of a hint to self-correct. */
function externalNotFound(pathname: string): Response {
  // AQU-1178: a probe at a deliberately browser-only surface is not a typo —
  // saying "no such route" invites another guess, so name the exclusion, the
  // reason, and where a human does it instead.
  const uiOnly = matchUiOnly(pathname)
  const hint = uiOnly
    ? uiOnlyHint(uiOnly, EXTERNAL_ROOT)
    : `GET ${EXTERNAL_ROOT} returns the full API map (endpoints, auth, quickstart, and a uiOnly list of intentional exclusions). Common fixes: project routes live under ${EXTERNAL_ROOT}/projects/:projectId/..., and in production this worker is mounted at https://api.aquilla.app/sync — the /sync prefix is part of the URL.`

  return Response.json(
    {
      error: {
        code: 'not_found',
        message: `no external API route matches ${pathname}`,
        details: {
          hint,
          ...(uiOnly ? { uiOnly: uiOnly.id } : {}),
          docs: DOCS_URL,
        },
      },
    },
    { status: 404 },
  )
}

/**
 * Mounted in index.ts AFTER every other external handler: serves the map at
 * the root, and converts what would have been a bare plain-text 404 into a
 * self-describing JSON 404 for anything else under /api/v1/external.
 */
export function handleExternalDiscoveryRequest(request: Request): Response | null {
  const url = new URL(request.url)
  const path = url.pathname

  if (path === EXTERNAL_ROOT || path === `${EXTERNAL_ROOT}/`) {
    if (request.method !== 'GET') {
      return Response.json(
        {
          error: {
            code: 'validation_failed',
            message: `use GET ${EXTERNAL_ROOT} for the API map`,
          },
        },
        { status: 405, headers: { Allow: 'GET' } },
      )
    }
    return Response.json(apiMap())
  }

  if (path === DOCS_URL) {
    if (request.method !== 'GET') {
      return Response.json(
        { error: { code: 'validation_failed', message: `use GET ${DOCS_URL} for the API docs` } },
        { status: 405, headers: { Allow: 'GET' } },
      )
    }
    return new Response(docsMarkdown(), {
      headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
    })
  }

  if (path.startsWith(`${EXTERNAL_ROOT}/`)) return externalNotFound(path)

  return null
}
