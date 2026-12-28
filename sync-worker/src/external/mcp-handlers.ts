// MCP tools/call dispatch (AQU-533 §4). Each tool is either:
//   - a thin DELEGATION to an existing Wave-1 external route handler
//     (search/read/history -> read-routes.ts; prepare/get/commit/discard ->
//     changesets-route.ts) via an in-process synthetic Request carrying the same
//     bearer credential — no read/write logic is reimplemented here; or
//   - a small DIRECT read (capabilities/identity/list/get project) built from the
//     validated credential + the shared role/scope helpers.
//
// Tool errors are returned as MCP results with isError: true and a text body of
// { error: { code, message } } using the SAME stable codes as the REST surface,
// so agents branch identically across adapters.

import { credentialAllowsOrganization } from '../../../db/shared/api-credentials'
import { ExternalError } from './errors'
import { createUploadUrl, uploadArtifact } from './mcp-artifact-upload'
import { planSetTerms, SET_TERMS_REQUIRED_ROLE } from './mcp-set-terms'
import type { ExternalErrorCode } from './errors'
import { REQUIRED_ROLE, ROLE } from '../events/role-policy'
import { assertCredentialScope } from './token-bridge'
import { loadChangeset } from './store'
import { approvalUrlFor, CHANGESET_ASK_TTL_MS, CHANGESET_TTL_MS } from './prepare'
import { WAIT_MAX_TIMEOUT_MS } from './changeset-wait'
import { PLAN_IMPORT_MAX_CELLS } from './commands'
import { MAX_ARTIFACT_BYTES, handleExternalArtifactsRequest } from './artifacts-route'
import { SERVER_PARSEABLE_FILE_TYPES, CLIENT_ONLY_FORMATS } from './import-parse'
import { uiOnlySection } from './ui-only'
import { handleExternalReadRequest } from './read-routes'
import { handleExternalCommentsRequest } from './comments-route'
import { handleExternalMemoryReadRequest } from './memory-read-routes'
import { handleExternalStyleRulesReadRequest } from './style-rules-read-routes'
import { handleExternalExportRequest } from './export-route'
import { handleExternalQualityRequest } from './quality-routes'
import { handleExternalChangesetsRequest } from './changesets-route'
import { handleExternalTranscriptionRequest } from './transcription-route'
import { listProjectsForCredential } from './projects-list'
import { decodeCursor, encodeCursor } from './pagination'
import { loadProjectDetail } from './project-detail'
import { ORG_MEMBER_COMMAND_KINDS } from './commands-org-members'
import { listOrgMembers, ORG_MEMBERS_READ_FLOOR, resolveOrgMemberLevel } from './org-members-read'
import { listOrgsForCredential } from './orgs-list'
import { claimSupportAccess, PLATFORM_ROLE_LEVEL } from './support-access'
import { MAX_SEARCH_PROJECTS } from './search-reads'
import { resolveProjectRoleShared } from '../../../db/shared/project-roles'
import { COMMAND_CATALOG } from '../../../db/shared/command-catalog'
import { AGENT_SKILLS, getSkill } from '../../../db/shared/agent-skills'
import { helpIndex, helpPage } from '../../../db/shared/help-site'
import type { ApiCredentialContext } from '../../../db/shared/api-credentials'
import type { ExternalEnv } from './types'

/** MCP tools/call result envelope. */
export interface McpToolResult {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

/** The fixed external error-code set, published by get_capabilities. Mirrors
 *  ExternalErrorCode in errors.ts (kept as a runtime array — a type is erased). */
const ERROR_CODES: ExternalErrorCode[] = [
  'permission_denied',
  'scope_denied',
  'plan_stale',
  'confirmation_required',
  'validation_failed',
  'conflict',
  'job_failed',
  'rate_limited',
  'not_found',
]

function ok(payload: unknown): McpToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] }
}

function fail(code: ExternalErrorCode, message: string, extra?: Record<string, unknown>): McpToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: { code, message, ...(extra ?? {}) } }) }],
    isError: true,
  }
}

/** Serialize a non-ok delegated Response (already an errors.ts envelope) as a
 *  tool error, preserving its stable code. */
async function delegatedError(res: Response): Promise<McpToolResult> {
  let body: unknown
  try {
    body = await res.json()
  } catch {
    body = null
  }
  const err = (body as { error?: { code?: string; message?: string; details?: unknown } })?.error
  const code = (err?.code as ExternalErrorCode) ?? 'job_failed'
  const message = err?.message ?? `upstream error (status ${res.status})`
  return fail(code, message, err?.details !== undefined ? { details: err.details } : undefined)
}

// ── argument helpers ─────────────────────────────────────────────────────────

function str(args: Record<string, unknown>, key: string): string | undefined {
  const v = args[key]
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

/** Marks a synthetic in-process Request as MCP-originated so commit.ts stamps
 *  `channel: 'mcp'` into the provenance envelope (§2) instead of the REST default. */
const MCP_CHANNEL_HEADER: Record<string, string> = { 'x-aquilla-channel': 'mcp' }

const makeRequest = (input: RequestInfo | URL, init?: RequestInit) => new Request(input, init)

const EXTERNAL_ROOT = 'https://internal/api/v1/external'
const EXTERNAL_BASE = `${EXTERNAL_ROOT}/projects`

// ── direct reads ─────────────────────────────────────────────────────────────

function getCapabilities(cred: ApiCredentialContext): McpToolResult {
  return ok({
    apiVersion: 'v1',
    credentialMode: cred.mode,
    // AQU-1242: the write ceiling, published beside the autonomy mode so an MCP
    // agent plans against it instead of discovering it as a 403 on work it has
    // already done. Read it as the gate on whether the write tools exist for
    // you at all; credentialMode only governs writes you are permitted.
    credentialAccess: cred.access,
    // The numbered golden path, so a weak agent doesn't have to reconstruct
    // the workflow from per-tool descriptions.
    quickstart: [
      '0. Setting up a partner project? get_skill { name: "project-setup" } and follow it (one ProjectSetup command, one approval).',
      '1. get_identity_and_scope — confirm who you are, your access (read|write), your mode (ask|act), and your org/project scope. access "read" means steps 4 and 5 will be refused: report that and stop rather than retrying.',
      '2. list_projects — find a projectId. Managing a whole workspace? list_orgs first, then list_projects { orgId } per org.',
      '3. read_content with just projectId to list files; add fileId to read cells. search_project for full-text search in one project, search_projects { projectIds: [...] } across several, find_similar_cells for translation-memory precedents. list_memory for what the copilot has learned about the project (and read_cell_memory for what it is given on one cell).',
      '4. prepare_translations — stage your writes as a changeset. Nothing is applied yet. Returns { changesetId, digest, summary, mode, approvalUrl? }.',
      '5. confirm_changeset with that changesetId + digest. act mode: applies immediately. ask mode: first show the approvalUrl to a human and wait for them to approve in their browser, then call confirm_changeset — until then it returns confirmation_required and applies nothing.',
      '6. export_file — when the work is done, pull the file back out in its delivered format (e.g. USFM for Paratext). See exporting below for the role floor and the fidelity fields to check before you hand the result to anyone.',
    ],
    // All six domain command kinds now ship (Agent API v1.1 + AQU-1221).
    // PlanImport stages via the dedicated preview_import / prepare_import tools
    // (or raw REST PlanImport cells); prepare_translations's `commands`
    // argument still does not accept it. CreateOrg / CreateProject /
    // UpdateProjectSettings / LinkMedia stage through the SAME
    // prepare_translations / confirm_changeset tools as SetTranslation, via
    // that `commands` argument — see projectLifecycle and linkMedia below for
    // their per-kind rules.
    commandKinds: [
      'SetTranslation',
      'PlanImport',
      'CreateOrg',
      'CreateProject',
      'UpdateProjectSettings',
      'LinkMedia',
    ],
    // FROZEN legacy field (Agent API v1.1) — the five kinds stageable through
    // prepare_translations's `commands` argument, kept byte-stable for callers
    // that branch on it under its original name. It is NOT the live command
    // list: newer kinds (PatchSettings, EmitEvents) are published in
    // `commands.index` below and documented by describe_command. PlanImport
    // stages via the dedicated preview_import / prepare_import tools (or raw
    // REST PlanImport cells); `commands` still does not accept it.
    // CreateProject / UpdateProjectSettings / LinkMedia stage through the
    // SAME prepare_translations / confirm_changeset tools as SetTranslation —
    // see projectLifecycle and linkMedia below for their per-kind rules;
    // PatchSettings has its own patch_settings tool (see projectSettings).
    commandKindsLegacy: ['SetTranslation', 'PlanImport', 'CreateProject', 'UpdateProjectSettings', 'LinkMedia'],
    // AQU-926 command registry: the role-agnostic catalog index (every
    // agent-reachable command, incl. the newer PatchSettings / EmitEvents).
    // Static floors only — dynamic checks (org overrides, per-key/per-event
    // floors) run at prepare. Full per-command params docs come from the
    // describe_command tool, which serves this same shared catalog on both
    // the MCP and in-app surfaces (AQU-1222).
    commands: {
      index: COMMAND_CATALOG.filter((c) => c.agentReachable).map((c) => ({
        kind: c.kind,
        title: c.title,
        tier: c.tier,
        minRoleLevel: c.minRoleLevel,
      })),
      note:
        'Commands stage via prepare_translations `commands` (or REST .../changesets) and ' +
        'commit via confirm_changeset. Call describe_command({ kind }) for any command\'s ' +
        'full parameter doc — params, floors, gotchas, worked example — before hand-building ' +
        'one; omit kind for the index. EmitEvents is REST-only for now (POST ' +
        '.../changesets); every other agent-reachable kind is stageable over MCP.',
    },
    // AQU-1294: skills — server-owned sequencing prose (L2, fetched on demand
    // with get_skill). Same shared set the REST /skills routes and the in-app
    // harness serve (db/shared/agent-skills.ts).
    skills: {
      index: AGENT_SKILLS.map((s) => ({ name: s.name, title: s.title, oneLiner: s.oneLiner })),
      tool: 'get_skill',
      note:
        'A skill sequences EXISTING commands and tools; it adds no capability and stages ' +
        'nothing on its own. Call get_skill { name } for the full body before starting the ' +
        'workflow it covers. project-setup: intake template → one ProjectSetup command → one ' +
        'approval → verification receipt.',
    },
    // AQU-2581: app help from the public help site, not API documentation.
    help: {
      tool: 'get_help',
      note:
        'Public app help from https://help.aquilla.app: how to do things in the Aquilla app and where ' +
        'its controls are. Call get_help with no page for the index, then get_help { page } for one ' +
        'page. Not API documentation: for commands use describe_command and for API workflows get_skill.',
    },
    projectSettings: {
      readTool: 'get_project_settings',
      patchTool: 'patch_settings',
      note:
        'Read settings + their live version with get_project_settings, then change specific ' +
        'keys with patch_settings { projectId, ops: [{ key, value }], ifMatchVersion } — a ' +
        'field-scoped write: keys you do not name stay byte-identical. `ifMatchVersion` must ' +
        'equal the live version at prepare AND commit (plan_stale on drift), so always read ' +
        'before you patch. Floors: MAINTAINER 600 for every key (the language keys use the ' +
        'org language-edit floor, default 600). `terminology` is retired (AQU-1724) and ' +
        'rejected — write key terms with term.create / term.update events in an EmitEvents ' +
        'changeset. Policy keys governing agent ' +
        'oversight itself (agentMemoryAutonomy, validationRoleFloor, validationNamedUsers, ' +
        'validationCount, validationCountAudio, allowSelfValidation, validationRoleFloorAudio, ' +
        'validationNamedUsersAudio, allowSelfValidationAudio, harmonize_min_role, ' +
        'contributeToGlobalTm, cellEditingFloor, agentAuthorship) are writable in the ' +
        'RESTRICTIVE direction ONLY (AQU-1282) — TIGHTENING oversight stages like any other ' +
        'write, LOOSENING it returns permission_denied naming the key in details.loosening. ' +
        'describe_command({ kind: "PatchSettings" }) has the per-key direction table. ' +
        'PatchSettings must be the sole command in its changeset, and — like every write — ' +
        'applies only at confirm_changeset. Prefer it over the deprecated whole-blob ' +
        'UpdateProjectSettings, which can clobber keys you never read.',
    },
    // AQU-2407: the brief. Named explicitly because it lives INSIDE the
    // settings blob, so an agent that found patch_settings first would write
    // the whole translationBrief record by hand — l2Markdown, l1Summary and
    // provenance included — and nothing checked those agreed with the answers.
    translationBrief: {
      writeTool: 'prepare_set_brief',
      summaryTool: 'regenerate_brief_summary',
      readVia: 'get_project_settings',
      note:
        'Write the brief with prepare_set_brief { projectId, parameters: { <sectionId>: ' +
        '"answer" }, freeformNotes? } — ANSWERS ONLY: the server merges them into the live ' +
        'brief, reassembles l2Markdown in the code-owned section order, stamps ' +
        'version/updatedAt/updatedBy from your credential, and re-renders the L1 summary at ' +
        'commit. describe_command({ kind: "SetBrief" }) lists the section ids. Do NOT write ' +
        'the translationBrief key through patch_settings unless you deliberately want a raw ' +
        'whole-record overwrite (still supported): hand-written l2Markdown/l1Summary are ' +
        'never checked against the answers. If a receipt reports briefSummary.rendered: ' +
        'false, the sections are committed but the summary is stale — call ' +
        'regenerate_brief_summary. The brief reaches prompts only while ' +
        'translationInstructions is unwritten (get_prompt_preview → parts.instructions).',
    },
    // AQU-1175: terminology. Named explicitly because the read and the write
    // live on DIFFERENT surfaces (a read tool; the EmitEvents door) and because
    // matching is exact by default — the two things an agent got wrong.
    terminology: {
      readTool: 'list_terms',
      // AQU-2968: a whole list in one call, with the matching done for you.
      applyListTool: 'prepare_set_terms',
      applyListMinRoleLevel: SET_TERMS_REQUIRED_ROLE,
      writeVia: 'EmitEvents',
      eventKinds: ['term.create', 'term.update', 'term.approve', 'term.reject', 'term.delete'],
      minRoleLevel: REQUIRED_ROLE['term.create'],
      note:
        'To add or update many terms, or to apply a file, use prepare_set_terms: it matches ' +
        'terms already in the glossary and never deletes. For anything it does not do, ' +
        'list the termbase with list_terms, then write through an EmitEvents changeset (REST ' +
        'POST .../changesets) carrying term.* events — there is no bespoke term endpoint; the ' +
        'event log IS the term surface (AQU-1179). ALWAYS list before you write: a second ' +
        'term.create for a sourceTerm that already has a concept does not merge, it leaves the ' +
        'project two competing entries — patch the existing conceptId with term.update ' +
        'instead. term.create takes an explicit status (\'draft\' to propose, \'active\' to ' +
        'enforce immediately); status is NOT patchable by term.update — use term.approve / ' +
        'term.reject so the audit trail separates "edited" from "approved". Approving needs ' +
        'the org termbase-edit floor.\n' +
        'MATCHING IS EXACT unless you say otherwise. `match` on create/update carries ' +
        'forms (extra literal source forms treated as alternates of sourceTerm), ' +
        'excludedForms (surfaces a human rejected), affixes (allow the project\'s configured ' +
        'prefixes/suffixes) and foldMarks (ignore combining marks). In an inflected language a ' +
        'concept with no forms matches the lemma ONLY, so a term staged without match.forms ' +
        'will read back as configured and still flag none of its inflected forms. Like ' +
        'renderings, `match` is replaced wholesale when present and left untouched when ' +
        'absent — so send the FULL option set you want, and `match: {}` to clear every ' +
        'option back to defaults. An unrecognized key inside `match` is an error, not an ' +
        'ignored extra: `{ form: [...] }` is rejected rather than silently clearing `forms`. ' +
        'Verify a landed term with get_prompt_preview (injectedTerms) and ' +
        'read_term_consistency.',
    },
    // AQU-1178: the permanent exclusions. Published from the same module the
    // REST discovery map and the external 404 hints read, so the three cannot
    // drift (sync-worker/src/external/ui-only.ts).
    uiOnly: uiOnlySection(),
    planImport: {
      stagingChannels: ['rest', 'mcp'],
      mcpStagingTool: 'prepare_import',
      maxCellsPerChangeset: PLAN_IMPORT_MAX_CELLS,
      note:
        'Stage file imports with prepare_import (server-side parsing of an uploaded ' +
        'artifact — see importing below), or POST raw PlanImport cells to REST ' +
        '.../changesets when you parsed the file yourself.',
    },
    importing: {
      // The artifact-first import workflow (docs/AGENT-API.md §5): preserve the
      // original bytes FIRST, then let the server's built-in parsers turn them
      // into a staged, human-approvable changeset.
      workflow: [
        '1. Upload the ORIGINAL file bytes via REST: POST .../projects/:projectId/artifacts with headers "Authorization: Bearer aqk_..." and "x-artifact-name: <filename>" (body = raw bytes). From MCP, call create_upload_url and curl the bytes to the URL it returns (upload_artifact only takes small files inline). This preserves the original in storage for round-trip export.',
        '2. preview_import { projectId, artifactId } — the server parses with its built-in importers and returns totalCells + the first 10 cells, WITHOUT staging. Pass fileType to override detection.',
        '3. prepare_import (same arguments) — parses again and stages a PlanImport changeset linking the artifact; returns { changesetId, digest, summary, mode, approvalUrl? }.',
        '4. confirm_changeset as usual (ask mode: a human approves at the approvalUrl first).',
      ],
      serverParseableFormats: SERVER_PARSEABLE_FILE_TYPES,
      clientOnlyFormats: CLIENT_ONLY_FORMATS,
      notes:
        'Formats in clientOnlyFormats need DOM/browser parsers and are not yet server-' +
        'parseable — import those through the in-app Import dialog, or parse them yourself ' +
        'and stage raw PlanImport cells over REST. Limits: artifact uploads max ' +
        `${MAX_ARTIFACT_BYTES} bytes (64MiB); imports max ${PLAN_IMPORT_MAX_CELLS} cells ` +
        'per changeset. A multi-book USFM artifact parses into one file per book — stage ' +
        'each book separately via resultIndex.',
    },
    exporting: {
      // AQU-858: the mirror of `importing` above — the way a deliverable gets
      // back OUT of Aquilla without a human clicking Export in the app.
      mcpTool: 'export_file',
      restEndpoint: 'GET /api/v1/external/projects/:projectId/files/:fileId/export?lane=<tag>',
      minRoleLevel: ROLE.MAINTAINER,
      maxInlineBytes: MCP_EXPORT_MAX_BYTES,
      note:
        'export_file reconstructs one file from the ORIGINAL artifact preserved at import ' +
        'time with the current translations substituted in (untranslated segments keep their ' +
        'source text, so the output stays valid). Export is gated HIGHER than reading: the ' +
        'floor is the org\'s exportMinRole, MAINTAINER by default, and an org can raise or ' +
        'lower it — permission_denied here will not change on retry. A file imported without ' +
        'a preserved source artifact returns not_found and must be re-imported before it can ' +
        'be exported.',
      fidelity:
        'Check exportMode before delivering: "round-trip" = translations substituted; ' +
        '"raw-original"/"raw-sidecar" = this format has no server-side target serializer yet, ' +
        'so you are getting the preserved ORIGINAL bytes with NO translations in them. For ' +
        'USFM, lossyVerseCount counts verses whose intra-verse markers (footnotes, poetry, ' +
        'character markers) the plain-text substitution dropped; 0 = clean round-trip.',
      binaryAndLargeFiles:
        `Binary results (docx/pptx/idml side-cars) and anything over ${MCP_EXPORT_MAX_BYTES} ` +
        'bytes are not returned inline — export_file fails with validation_failed naming the ' +
        'REST URL to fetch instead, the same MCP-cannot-carry-binary asymmetry as the ' +
        'REST-only artifact upload on the import side.',
    },
    projectLifecycle: {
      mcpStagingTool: 'prepare_translations',
      commitTool: 'confirm_changeset',
      note:
        'CreateOrg, CreateProject and UpdateProjectSettings are receipt-only (a plain row ' +
        'write, not an event) — stage via prepare_translations\'s `commands` argument and ' +
        'commit with confirm_changeset exactly like SetTranslation. Each must be the sole ' +
        'command in its changeset. CreateOrg (AQU-1221) starts a whole new tenant: it takes ' +
        'ONLY a name, requires an UNSCOPED credential (org- or project-scoped gets ' +
        'scope_denied), makes the credential\'s minting user the org OWNER, rejects any ' +
        'tier/billing/entitlement field with validation_failed naming it, and is capped at 5 ' +
        'staged creations per credential per 15 minutes (rate_limited). Its receipt carries ' +
        'orgId, not projectId — feed that orgId to a follow-up CreateProject to populate the ' +
        'new org. CreateProject requires an unscoped or org-scoped credential with org ' +
        'role >= MAINTAINER (a project-scoped credential gets scope_denied) — and prepare ' +
        'ALWAYS stages CreateOrg and CreateProject in ask-mode regardless of credential ' +
        'mode, so they always require human approval at the approvalUrl before they can ' +
        'commit; a project id claimed by another caller between prepare and commit returns ' +
        'conflict. UpdateProjectSettings requires project role >= MAINTAINER and a matching ' +
        'ifMatchVersion (else plan_stale). Receipt shape: { credentialId, channel, ' +
        'changesetId, command, appliedAt, projectId?, orgId?, version? }.',
    },
    linkMedia: {
      mcpStagingTool: 'prepare_translations',
      commitTool: 'confirm_changeset',
      note:
        'LinkMedia attaches an already-uploaded audio artifact to a cell. Upload the audio ' +
        'bytes first via REST POST .../projects/:projectId/artifacts with header ' +
        '"x-artifact-kind: audio" (MCP is JSON-RPC text and cannot carry that binary body) — ' +
        'see limits.maxArtifactBytes for the size cap. Then stage LinkMedia via ' +
        'prepare_translations\'s `commands` argument with the target lane\'s `laneId` ' +
        '(required — lanes.id from get_project; a take with no lane is filed under the ' +
        'legacy default lane and never shows in a tagged lane\'s Takes) and an optional ' +
        '`slot` ("recording", the default, or "generatedVoice" for externally synthesized ' +
        'voice). The receipt\'s `media[]` carries the native take audioId the app plays. ' +
        'Multiple LinkMedia commands may share one changeset; LinkMedia cannot mix with any ' +
        'other command kind.',
    },
    structure: {
      mcpStagingTool: 'prepare_translations',
      commitTool: 'confirm_changeset',
      commandKinds: ['InsertCell', 'DeleteCell', 'SplitCell'],
      note:
        'Cell-structure commands change a file\'s SHAPE — add a row, remove one, or cut a ' +
        'long source sentence in two — using the same cell-lifecycle events the workspace ' +
        'emits, so the event log is indistinguishable from a human edit. Stage via ' +
        'prepare_translations\'s `commands` argument; each must be the SOLE command in its ' +
        'changeset and requires PROJECT_LEAD. All three are REFUSED on a file imported with ' +
        'preserved export slots (IDML/OOXML locators), because those exporters address ' +
        'cells by locator and a structural change would break the round trip. DeleteCell is ' +
        'refused while the cell still owns validators, waivers, comments, back-translations, ' +
        'audio takes, links or assignment rows. SplitCell requires an explicit `targets` ' +
        '("blank" or "divide"); both halves come out unvalidated either way. MergeCells is ' +
        'NOT available — see docs/AGENT-API.md for why it is deferred.',
    },
    membership: {
      readTool: 'list_members',
      mcpStagingTool: 'prepare_translations',
      commitTool: 'confirm_changeset',
      commandKinds: ['InviteMember', 'SetRole', 'RemoveMember'],
      note:
        'Read the roster with list_members, then stage InviteMember / SetRole / RemoveMember ' +
        'via prepare_translations\'s `commands` argument and commit with confirm_changeset. ' +
        'Receipt-only (a plain project_members row write, not an event). People are named by ' +
        'username or by email. InviteMember with an email that no verified account holds sends ' +
        'an emailed invite at commit (role 400 at most); until the person joins they are in ' +
        'list_members\'s `pendingInvites`, and inviting them again is refused with conflict ' +
        '`already_invited`. An unknown username is not_found at prepare. Every one of these ' +
        'requires project role >= MAINTAINER (600) and prepare ALWAYS stages them in ' +
        'ask-mode regardless of the credential\'s mode — membership is governance, so each ' +
        'change passes a human at the approvalUrl before it can commit. Caps, all ' +
        'permission_denied: you cannot grant a role above your own (`role_above_caller`), ' +
        'act on yourself (`self_target`), or touch anyone whose EFFECTIVE role is >= yours ' +
        'unless you are OWNER (`target_outranks_caller`). list_members\'s `direct` field ' +
        'picks the command — InviteMember needs no existing project_members row and is ' +
        'rejected with conflict `already_member` if there is one; SetRole and RemoveMember ' +
        'need one and are rejected with conflict `not_a_direct_member` without it. ' +
        'RemoveMember drops the direct row only: org, team and creator grant paths are ' +
        'additive (AD-12) and keep conferring access, so check roleSource before promising ' +
        'that a removal ends somebody\'s access. Membership commands batch with each other ' +
        '(at most 25, one per person) but never with other command kinds, and each ' +
        'command\'s projectId must equal the changeset\'s. Receipt shape: { credentialId, ' +
        'channel, changesetId, command: "Membership", appliedAt, projectId, membership[] }.',
    },
    // AQU-2662: the ORG half of governance. Separate from `membership` above
    // because almost nothing carries over — a different roster, a different
    // floor, a different scope rule, and a reach that spans every project in
    // the org rather than one.
    orgMembership: {
      readTool: 'list_org_members',
      mcpStagingTool: 'prepare_translations',
      commitTool: 'confirm_changeset',
      commandKinds: ORG_MEMBER_COMMAND_KINDS,
      note:
        'Read the org roster with list_org_members, then stage AddOrgMember / SetOrgRole / ' +
        'RemoveOrgMember via prepare_translations\'s `commands` argument and commit with ' +
        'confirm_changeset. Receipt-only (a plain org_members row write, not an event). ' +
        'People are named by USERNAME. Every one of these requires org OWNER (700) on the ' +
        'TARGET org and each must be the SOLE command in its changeset; prepare ALWAYS ' +
        'stages them in ask-mode regardless of the credential\'s mode, because staffing an ' +
        'org is exactly the class of change that must pass a human at the approvalUrl. A ' +
        'project-scoped credential can never reach this surface at all (scope_denied), and ' +
        'the changeset URL\'s project id is only where the plan is filed \u2014 it is not the ' +
        'thing being changed. Refusals, all permission_denied: below OWNER on the target ' +
        'org, granting a role above your own, targeting yourself, or demoting/removing the ' +
        'organization\'s owner seat or its last remaining owner. list_org_members\'s ' +
        '`direct` field picks the command (AddOrgMember needs no org_members row, SetOrgRole ' +
        'and RemoveOrgMember need one) and its `orgOwner` field marks the seat none of them ' +
        'can touch. An org role reaches EVERY project in the org, so to confine an org ' +
        'maintainer to N projects you RemoveOrgMember once and then InviteMember on each of ' +
        'the N projects \u2014 two changesets, two approvals, because org and project ' +
        'membership commands never share one.',
    },
    multiLanguage: {
      note:
        'A project holds a source lane and any number of target lanes. Each lane has an id, ' +
        'a name, a language, and a role. get_project returns the lanes you may use. Writes ' +
        'and reads that mean a target lane take that id. A language tag is not a lane id ' +
        'and is not aliased. Omitting the id is validation_failed and names GET /api/v1/external.',
      workflow: [
        '1. Read lanes from get_project (lanes: [{ id, name, language, role }]). Create them with CreateProject or ProjectSetup (lanes: [{ role, language, name?, code? }]). Do not write sourceLanguage, targetLanguage, targetLanes, or archivedLanes.',
        '2. Write per lane: laneId on SetTranslation is that id and is required. An unknown id, a tag, or a lane you cannot see is validation_failed with "lane does not exist".',
        '3. Read per lane: read_content takes a required lane argument — the lane id. Target cells are filtered to that lane.',
        '4. Importing a file names the lane by id: PlanImport cells take variants: [{ laneId, content }] (REST-only).',
      ],
      preconditionScope:
        'Preconditions and drift (plan_stale) are lane-scoped: concurrent edits to the SAME ' +
        'cell in DIFFERENT lanes never invalidate each other\'s changesets.',
    },
    // AQU-1236: org-scoped reads. PATs are scoped org-or-project, so a console
    // managing a partner's whole workspace can work from one org-scoped token
    // instead of one token per project.
    orgScopedReads: {
      tools: ['list_orgs', 'list_projects', 'search_projects'],
      note:
        'list_orgs returns the orgs this credential covers; list_projects takes an optional ' +
        'orgId to enumerate one of them; search_projects searches an explicit list of up to ' +
        `${MAX_SEARCH_PROJECTS} projects in one call, each result carrying its projectId. ` +
        'Scope only ever narrows: an org-scoped credential is confined to that org, a ' +
        'project-scoped one to its single project (and that project\'s org), and naming ' +
        'anything outside it returns scope_denied rather than an empty result. ' +
        'search_projects is strict — one unauthorized project in the list fails the whole ' +
        'call, so a result set is never silently partial — and costs one search-rate-limit ' +
        'unit per project searched.',
      maxProjectsPerSearch: MAX_SEARCH_PROJECTS,
    },
    limits: {
      // Act mode. Kept under its original name so existing callers keep reading
      // the TTL that applies when THEY hold the whole loop.
      changesetExpirySeconds: CHANGESET_TTL_MS / 1000,
      // Ask mode waits on a human, so it gets its own, longer deadline
      // (AQU-1177 §3) — publish it rather than let an agent assume one hour.
      changesetExpirySecondsAskMode: CHANGESET_ASK_TTL_MS / 1000,
      changesetWaitMaxTimeoutMs: WAIT_MAX_TIMEOUT_MS,
      // Wave-1 validateCommands enforces no hard per-changeset command cap.
      maxCommandsPerChangeset: null,
      planImportMaxCells: PLAN_IMPORT_MAX_CELLS,
      maxArtifactBytes: MAX_ARTIFACT_BYTES,
    },
    errorCodes: ERROR_CODES,
    accessCeiling:
      'access "read" is a read-only credential: prepare_translations, confirm_changeset and ' +
      'artifact upload all fail with scope_denied, while every read, search and export tool ' +
      'works normally. It is not retryable and not about your project role — only the human ' +
      'who owns the token can lift it by minting a read-write one. access "write" is the ' +
      'normal grant, and askModeFlow below then describes how a commit lands.',
    askModeFlow:
      'In ask mode you can prepare_translations but cannot commit directly. prepare returns ' +
      'an approvalUrl; surface it to a human who opens it in an authenticated Aquilla browser ' +
      'session, reviews the server-computed effect summary, and approves. Then call ' +
      'confirm_changeset — until a human approval is recorded, confirm returns ' +
      'confirmation_required and nothing is applied. In act mode confirm_changeset commits ' +
      'immediately through the same validated pipeline.',
  })
}

function getIdentityAndScope(cred: ApiCredentialContext): McpToolResult {
  return ok({
    // AQU-1180: byte-for-byte the same policy as REST GET /me — human identity
    // only when the credential was minted `pii: true`. These two adapters must
    // never disagree about what a token is allowed to learn.
    ...(cred.pii === true ? { userId: cred.userId, username: cred.username } : {}),
    mode: cred.mode,
    // AQU-1242: same reason as the pii parity above — this tool is the MCP twin
    // of REST GET /me, and the two must not disagree about what a token may do
    // any more than about what it may learn.
    access: cred.access,
    orgId: cred.orgId,
    ...(cred.orgIds !== undefined ? { orgIds: cred.orgIds } : {}),
    projectId: cred.projectId,
    credentialId: cred.credentialId,
  })
}

async function listOrgs(env: ExternalEnv, cred: ApiCredentialContext): Promise<McpToolResult> {
  if (!env.AQUILLA_PG) return fail('job_failed', 'AQUILLA_PG not configured')
  // Shared with REST GET /api/v1/external/orgs (orgs-list.ts) — AQU-1236.
  // The tool name is passed so an AQU-2504 support-access audit row names the
  // MCP tool rather than the REST route the REST adapter would report.
  const orgs = await listOrgsForCredential(env.AQUILLA_PG, cred, 'list_orgs')
  return ok({ orgs })
}

async function listProjects(
  env: ExternalEnv,
  cred: ApiCredentialContext,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  if (!env.AQUILLA_PG) return fail('job_failed', 'AQUILLA_PG not configured')
  // AQU-1236: an org id from the caller narrows the list, but only inside the
  // credential's own scope — an org-scoped credential naming a different org
  // gets scope_denied, matching the REST route rather than returning [].
  const orgId = str(args, 'orgId')
  if (orgId !== undefined && !credentialAllowsOrganization(cred, orgId)) {
    return fail('scope_denied', 'credential is not scoped to this org')
  }
  // Shared with REST GET /api/v1/external/projects (projects-list.ts) so the
  // two adapters can never drift.
  const offset = decodeCursor(str(args, 'cursor'))
  const { projects, total } = await listProjectsForCredential(
    env.AQUILLA_PG,
    cred,
    {
      ...(orgId !== undefined ? { orgId } : {}),
      ...(typeof args.limit === 'number' ? { limit: args.limit } : {}),
      offset,
      tool: 'list_projects',
    },
  )
  const seen = offset + projects.length
  return ok({ projects, total, nextCursor: seen < total ? encodeCursor(seen) : null })
}

async function getProject(
  env: ExternalEnv,
  cred: ApiCredentialContext,
  projectId: string,
): Promise<McpToolResult> {
  if (!env.AQUILLA_PG) return fail('job_failed', 'AQUILLA_PG not configured')
  const db = env.AQUILLA_PG
  let scopedOrgId: string | null
  try {
    scopedOrgId = (await assertCredentialScope(db, cred, projectId)).orgId
  } catch (err) {
    if (err instanceof ExternalError) return fail(err.code, err.message)
    throw err
  }
  const resolved = await resolveProjectRoleShared(db, { id: cred.userId }, projectId)
  // AQU-2504: with no genuine grant, live support access is the one remaining
  // path, and claiming it writes the audit row. Shared with
  // scopeCredentialToProject (read-auth.ts) so this adapter and the REST one
  // cannot disagree about who may open a project.
  let level = resolved && resolved.level >= ROLE.VIEWER ? resolved.level : null
  if (level === null) {
    if (!(await claimSupportAccess(db, cred, projectId, 'get_project', scopedOrgId))) {
      return fail('permission_denied', 'no project membership (VIEWER role required)')
    }
    level = PLATFORM_ROLE_LEVEL
  }
  // AQU-1222: shared with the REST GET /projects/:projectId route so the two
  // adapters cannot drift — and so both carry settingsVersion, the number
  // PatchSettings.ifMatchVersion has to match.
  const detail = await loadProjectDetail(db, projectId, level, {
    flag: env.LANE_READ_WALL,
    userId: Number(cred.userId),
  })
  if (!detail) return fail('not_found', `project ${projectId} not found`)
  return ok(detail)
}

// ── describe_command ─────────────────────────────────────────────────────────

/** AQU-1222: the command catalog's L2 params doc, previously reachable only
 *  from the in-app agent harness (auth-worker command-tools.ts) even though
 *  get_capabilities.commands pointed external agents at it. Same shared catalog,
 *  so the two describe_command surfaces answer identically.
 *
 *  No role gate: the catalog is static documentation, and every credential
 *  already sees the same index through get_capabilities. Kinds with
 *  agentReachable=false are governance-only and stay indistinguishable from
 *  unknown on every agent surface (audit §6.7). */
function describeCommandTool(args: Record<string, unknown>): McpToolResult {
  const index = COMMAND_CATALOG.filter((c) => c.agentReachable)
  const kind = str(args, 'kind')
  if (!kind) {
    // No kind → the index, so a caller that guessed the argument name wrong
    // still learns what it may ask about instead of just being rejected.
    return ok({
      commands: index.map((c) => ({
        kind: c.kind,
        title: c.title,
        tier: c.tier,
        minRoleLevel: c.minRoleLevel,
        oneLiner: c.oneLiner,
      })),
      note: 'Call describe_command({ kind }) for one command\'s full parameter doc.',
    })
  }

  const entry = index.find((c) => c.kind === kind)
  if (!entry) {
    return fail('not_found', `unknown command "${kind}"`, {
      details: { availableKinds: index.map((c) => c.kind) },
    })
  }
  return ok({
    kind: entry.kind,
    title: entry.title,
    tier: entry.tier,
    minRoleLevel: entry.minRoleLevel,
    oneLiner: entry.oneLiner,
    paramsDoc: entry.paramsDoc,
  })
}

// ── get_skill ────────────────────────────────────────────────────────────────

/** AQU-1294: one skill's full body, from the same shared set REST
 *  GET /api/v1/external/skills/:name and the in-app harness serve. Static
 *  prose, no role gate, no projectId — like describe_command. */
function getSkillTool(args: Record<string, unknown>): McpToolResult {
  const name = str(args, 'name')
  if (!name) {
    return ok({
      skills: AGENT_SKILLS.map((s) => ({ name: s.name, title: s.title, oneLiner: s.oneLiner })),
      note: 'Call get_skill({ name }) for one skill\'s full body.',
    })
  }
  const skill = getSkill(name)
  if (!skill) {
    return fail('not_found', `unknown skill "${name}"`, {
      details: { availableSkills: AGENT_SKILLS.map((s) => s.name) },
    })
  }
  return ok({ name: skill.name, title: skill.title, oneLiner: skill.oneLiner, body: skill.body })
}

// ── get_help ─────────────────────────────────────────────────────────────────

/** AQU-2581: app help from the public help site (db/shared/help-site.ts). Like get_skill,
 *  no role gate and no projectId: the pages are public text. The helpers never
 *  throw, so an outage is a tool error and the other tools are unaffected. */
async function getHelpTool(env: ExternalEnv, args: Record<string, unknown>): Promise<McpToolResult> {
  const page = str(args, 'page')
  const result = page === undefined ? await helpIndex(env) : await helpPage(env, page)
  if (!result.ok) return fail(result.code, result.message, result.details ? { details: result.details } : undefined)
  return ok(result.body)
}

// ── delegated reads ──────────────────────────────────────────────────────────

async function runRead(env: ExternalEnv, token: string, path: string): Promise<McpToolResult> {
  const req = (env.mcpRequest ?? makeRequest)(`${EXTERNAL_BASE}/${path}`, { headers: bearer(token) })
  const res = await handleExternalReadRequest(req, env)
  if (!res) return fail('not_found', 'read route did not match')
  if (!res.ok) return delegatedError(res)
  return ok(await res.json())
}

/** Same in-process delegation as runRead, against the Living Memory read
 *  router (AQU-1229) — a separate module, so a separate entry point. */
async function runMemoryRead(
  env: ExternalEnv,
  token: string,
  path: string,
): Promise<McpToolResult> {
  const req = (env.mcpRequest ?? makeRequest)(`${EXTERNAL_BASE}/${path}`, { headers: bearer(token) })
  const res = await handleExternalMemoryReadRequest(req, env)
  if (!res) return fail('not_found', 'memory read route did not match')
  if (!res.ok) return delegatedError(res)
  return ok(await res.json())
}

async function listMemory(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const params = new URLSearchParams()
  const status = str(args, 'status')
  if (status) params.set('status', status)
  const kind = str(args, 'kind')
  if (kind) params.set('kind', kind)
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  const cursor = str(args, 'cursor')
  if (cursor) params.set('cursor', cursor)
  const qs = params.toString() ? `?${params.toString()}` : ''
  return runMemoryRead(env, token, `${encodeURIComponent(projectId)}/memory${qs}`)
}

async function listStyleRules(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const params = new URLSearchParams()
  const status = str(args, 'status')
  if (status) params.set('status', status)
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  const cursor = str(args, 'cursor')
  if (cursor) params.set('cursor', cursor)
  const qs = params.toString() ? `?${params.toString()}` : ''
  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/style-rules${qs}`,
    { headers: bearer(token) },
  )
  const res = await handleExternalStyleRulesReadRequest(req, env)
  if (!res) return fail('not_found', 'style-rules read route did not match')
  if (!res.ok) return delegatedError(res)
  return ok(await res.json())
}

async function readCellMemory(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const fileId = str(args, 'fileId')
  const cellId = str(args, 'cellId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!fileId) return fail('validation_failed', 'fileId is required')
  if (!cellId) return fail('validation_failed', 'cellId is required')
  return runMemoryRead(
    env,
    token,
    `${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/cells/${encodeURIComponent(cellId)}/memory`,
  )
}

async function searchProject(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const q = str(args, 'q')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!q) return fail('validation_failed', 'q is required')
  const params = new URLSearchParams({ q })
  const side = str(args, 'side')
  if (side) params.set('side', side)
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  return runRead(env, token, `${encodeURIComponent(projectId)}/search?${params.toString()}`)
}

// Omnilingual ASR spec §7. Argument marshalling only: the REST route owns the
// gate, windowing and the hop to auth-worker's shared billing path.
async function runTranscription(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  status: boolean,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const { projectId: _omit, ...body } = args
  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/transcriptions${status ? '/status' : ''}`,
    { method: 'POST', headers: { ...bearer(token), 'Content-Type': 'application/json', ...MCP_CHANNEL_HEADER }, body: JSON.stringify(body) },
  )
  const res = await handleExternalTranscriptionRequest(req, env)
  if (!res) return fail('not_found', 'transcription route did not match')
  if (!res.ok) return delegatedError(res)
  return ok(await res.json())
}

// AQU-1232: translation-memory retrieval. Same delegation shape as
// search_project — the REST route owns the ranking, this is argument marshalling.
async function findSimilarCells(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const cellId = str(args, 'cellId')
  const text = str(args, 'text')
  if (!cellId && !text) return fail('validation_failed', 'one of cellId or text is required')
  if (cellId && text) return fail('validation_failed', 'pass either cellId or text, not both')
  const params = new URLSearchParams()
  if (cellId) params.set('cellId', cellId)
  if (text) params.set('text', text)
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  return runRead(env, token, `${encodeURIComponent(projectId)}/similar?${params.toString()}`)
}

/** Cross-project search (AQU-1236) — delegates to REST
 *  GET /api/v1/external/search, which sits at the external ROOT rather than
 *  under /projects, so it cannot use runRead's project-scoped base. */
async function searchProjects(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const q = str(args, 'q')
  if (!q) return fail('validation_failed', 'q is required')
  if (!Array.isArray(args.projectIds)) {
    return fail('validation_failed', 'projectIds must be an array of project ids')
  }
  const projectIds = args.projectIds.filter((p): p is string => typeof p === 'string' && p.length > 0)
  if (projectIds.length === 0) {
    return fail('validation_failed', 'projectIds must be a non-empty array of project ids')
  }
  if (projectIds.length > MAX_SEARCH_PROJECTS) {
    return fail(
      'validation_failed',
      `too many projects: ${projectIds.length} requested, max ${MAX_SEARCH_PROJECTS} per call`,
    )
  }

  const params = new URLSearchParams({ q, projectIds: projectIds.join(',') })
  const side = str(args, 'side')
  if (side) params.set('side', side)
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))

  const req = (env.mcpRequest ?? makeRequest)(`${EXTERNAL_ROOT}/search?${params.toString()}`, { headers: bearer(token) })
  const res = await handleExternalReadRequest(req, env)
  if (!res) return fail('not_found', 'read route did not match')
  if (!res.ok) return delegatedError(res)
  return ok(await res.json())
}

async function readContent(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const params = new URLSearchParams()
  if (typeof args.since === 'number') params.set('since', String(args.since))
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  const cursor = str(args, 'cursor')
  if (cursor) params.set('cursor', cursor)
  // AQU-538: optional target-language lane filter, forwarded to the cells read.
  const lane = str(args, 'lane')
  if (lane) params.set('lane', lane)
  const qs = params.toString() ? `?${params.toString()}` : ''
  const fileId = str(args, 'fileId')
  const path = fileId
    ? `${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/cells${qs}`
    : `${encodeURIComponent(projectId)}/files${qs}`
  return runRead(env, token, path)
}

async function readHistory(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const cellId = str(args, 'cellId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (cellId) {
    return runRead(env, token, `${encodeURIComponent(projectId)}/cells/${encodeURIComponent(cellId)}/history`)
  }
  // AQU-2968: no cell asks for the project's connector writes, which is where
  // glossary terms and knowledge documents show up.
  const params = new URLSearchParams()
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  const cursor = str(args, 'cursor')
  if (cursor) params.set('cursor', cursor)
  const query = params.toString()
  return runRead(env, token, `${encodeURIComponent(projectId)}/connector-history${query ? `?${query}` : ''}`)
}

/** AQU-1233: comment reads live in their own route module (comments-route.ts),
 *  so they are dispatched directly rather than through runRead's read-routes
 *  delegate. Same bearer credential, same error mapping. */
async function readComments(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const fileId = str(args, 'fileId')
  const cellId = str(args, 'cellId')
  if (cellId && !fileId) return fail('validation_failed', 'cellId requires fileId')
  const params = new URLSearchParams()
  if (fileId) params.set('fileId', fileId)
  if (cellId) params.set('cellId', cellId)
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  const cursor = str(args, 'cursor')
  if (cursor) params.set('cursor', cursor)
  const query = params.toString()
  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/comments${query ? `?${query}` : ''}`,
    { headers: bearer(token) },
  )
  const res = await handleExternalCommentsRequest(req, env)
  if (!res) return fail('not_found', 'comments route did not match')
  if (!res.ok) return delegatedError(res)
  return ok(await res.json())
}

/** MCP mirror of REST GET .../projects/:projectId/settings (AQU-1176) — the
 *  version read that makes patch_settings' ifMatchVersion usable. */
async function readProjectSettings(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  return runRead(env, token, `${encodeURIComponent(projectId)}/settings`)
}

/** AQU-1230 — the assembled copilot prompt for one cell. Delegates to the REST
 *  read so auth, scope, role and rate limiting stay in one place. */
async function getPromptPreview(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const cellId = str(args, 'cellId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!cellId) return fail('validation_failed', 'cellId is required')
  const params = new URLSearchParams()
  const targetLang = str(args, 'targetLang')
  // '' is a MEANINGFUL lane (the default lane) and is also the route's own
  // default, so it need not be sent.
  if (targetLang) params.set('targetLang', targetLang)
  const fileId = str(args, 'fileId')
  if (fileId) params.set('fileId', fileId)
  const qs = params.toString() ? `?${params.toString()}` : ''
  return runRead(
    env,
    token,
    `${encodeURIComponent(projectId)}/cells/${encodeURIComponent(cellId)}/prompt-preview${qs}`,
  )
}

// ── delegated quality reads (AQU-1231) ───────────────────────────────────────

/** Same delegation shape as runRead, against the quality router. */
async function runQualityRead(env: ExternalEnv, token: string, path: string): Promise<McpToolResult> {
  const req = (env.mcpRequest ?? makeRequest)(`${EXTERNAL_BASE}/${path}`, { headers: bearer(token) })
  const res = await handleExternalQualityRequest(req, env)
  if (!res) return fail('not_found', 'quality route did not match')
  if (!res.ok) return delegatedError(res)
  return ok(await res.json())
}

/** fileId / lane / limit / offset — shared by both quality tools. */
function qualityParams(args: Record<string, unknown>): URLSearchParams {
  const params = new URLSearchParams()
  const fileId = str(args, 'fileId')
  if (fileId) params.set('fileId', fileId)
  const lane = str(args, 'lane')
  if (lane) params.set('lane', lane)
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  if (typeof args.offset === 'number') params.set('offset', String(args.offset))
  return params
}

async function readQuality(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const qs = qualityParams(args).toString()
  return runQualityRead(env, token, `${encodeURIComponent(projectId)}/quality${qs ? `?${qs}` : ''}`)
}

/**
 * list_terms — the termbase read (AQU-1175).
 *
 * Not on `qualityParams`: this read pages by opaque cursor like the other list
 * reads (comments, memory), not by fileId/lane — a termbase is project-scoped,
 * it has no per-file slice.
 */
async function listTerms(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const params = new URLSearchParams()
  const status = str(args, 'status')
  if (status) params.set('status', status)
  if (args.includeDeleted === true) params.set('includeDeleted', '1')
  if (typeof args.limit === 'number') params.set('limit', String(args.limit))
  const cursor = str(args, 'cursor')
  if (cursor) params.set('cursor', cursor)
  const qs = params.toString()
  return runQualityRead(env, token, `${encodeURIComponent(projectId)}/terms${qs ? `?${qs}` : ''}`)
}

/** AQU-2403: the governance roster (MAINTAINER-floored) that the InviteMember /
 *  SetRole / RemoveMember commands are built from. */
async function listMembers(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  return runRead(env, token, `${encodeURIComponent(projectId)}/members`)
}

/** The ORG roster (AQU-2662). Unlike listMembers this does not delegate to the
 *  REST route: it reads through the same shared listOrgMembers the route does,
 *  the way list_orgs / list_projects pair with their routes through
 *  orgs-list.ts / projects-list.ts. */
async function listOrgMembersTool(
  env: ExternalEnv,
  cred: ApiCredentialContext,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  if (!env.AQUILLA_PG) return fail('job_failed', 'AQUILLA_PG not configured')
  const raw = str(args, 'orgId')
  if (raw === undefined) return fail('validation_failed', 'orgId is required')
  // Same refusal as the write half: org governance is out of reach for a
  // project-scoped credential.
  if (cred.projectId != null) {
    return fail('scope_denied', 'a project-scoped credential cannot read the org membership roster')
  }
  const orgId = Number(raw)
  if (!Number.isInteger(orgId)) return fail('validation_failed', 'orgId must be an integer org id')
  if (!credentialAllowsOrganization(cred, String(orgId))) {
    return fail('scope_denied', 'credential is not scoped to this org')
  }
  const callerLevel = await resolveOrgMemberLevel(env.AQUILLA_PG, orgId, cred.userId)
  if (callerLevel == null || callerLevel < ORG_MEMBERS_READ_FLOOR) {
    return fail(
      'permission_denied',
      'org role owner is required to read the org membership roster',
      // Nested under `details` so this denial is byte-identical to the REST
      // route's (org-read-routes.ts), which callers may already branch on.
      { details: { requiredRole: ORG_MEMBERS_READ_FLOOR } },
    )
  }
  const roster = await listOrgMembers(env.AQUILLA_PG, orgId)
  if (!roster) return fail('not_found', `org ${orgId} not found`)
  return ok({
    data: roster.members,
    total: roster.total,
    truncated: roster.truncated,
    nextCursor: null,
  })
}

async function readTermConsistency(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const params = qualityParams(args)
  if (args.onlyDrift === true) params.set('onlyDrift', '1')
  const qs = params.toString()
  return runQualityRead(
    env,
    token,
    `${encodeURIComponent(projectId)}/terms/consistency${qs ? `?${qs}` : ''}`,
  )
}

// ── delegated changesets ─────────────────────────────────────────────────────

interface PrepareBody {
  changeset: { id: string; autonomyMode: 'ask' | 'act' }
  summary: unknown
  digest: string
  approvalUrl: string
}

async function prepareTranslations(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')

  const commands: Record<string, unknown>[] = []

  if (args.translations !== undefined) {
    if (!Array.isArray(args.translations)) {
      return fail('validation_failed', 'translations must be an array')
    }
    commands.push(
      ...(args.translations as Record<string, unknown>[]).map((t) => ({
        kind: 'SetTranslation',
        fileId: t?.fileId,
        cellId: t?.cellId,
        value: t?.value,
        ...(t?.valueHtml !== undefined ? { valueHtml: t.valueHtml } : {}),
        ...(t?.laneId !== undefined ? { laneId: t.laneId } : {}),
        ...(t?.externalAiDraft !== undefined ? { externalAiDraft: t.externalAiDraft } : {}),
        ...(t?.overwriteHuman !== undefined ? { overwriteHuman: t.overwriteHuman } : {}),
      })),
    )
  }

  // Agent API v1.1: CreateProject / UpdateProjectSettings / LinkMedia stage
  // through this SAME tool via a generic `commands` array, passed through
  // as-is — validateCommands (server-side, in the delegated changesets route)
  // is the single source of truth for per-kind shape, sole-command, and
  // scope/role checks, so this adapter does not re-derive any of it.
  if (args.commands !== undefined) {
    if (!Array.isArray(args.commands)) {
      return fail('validation_failed', 'commands must be an array')
    }
    commands.push(...(args.commands as Record<string, unknown>[]))
  }

  if (commands.length === 0) {
    return fail('validation_failed', 'translations or commands must be a non-empty array')
  }

  return stageCommands(env, token, projectId, commands, str(args, 'changesetId'), ctx)
}

/** Stage `commands` through the REST changesets route and shape the shared
 *  prepare response every staging tool returns. The route's validateCommands
 *  stays the single source of truth for per-kind shape/floor/scope rules — no
 *  staging tool re-derives any of it. */
async function stageCommands(
  env: ExternalEnv,
  token: string,
  projectId: string,
  commands: Record<string, unknown>[],
  changesetId: string | undefined,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const body: Record<string, unknown> = { commands }
  if (changesetId) body.id = changesetId

  const req = (env.mcpRequest ?? makeRequest)(`${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/changesets`, {
    method: 'POST',
    headers: { ...bearer(token), 'Content-Type': 'application/json', ...MCP_CHANNEL_HEADER },
    body: JSON.stringify(body),
  })
  const res = await handleExternalChangesetsRequest(req, env, ctx)
  if (!res) return fail('not_found', 'changesets route did not match')
  if (!res.ok) return delegatedError(res)
  const prep = (await res.json()) as PrepareBody
  const mode = prep.changeset.autonomyMode
  return ok({
    changesetId: prep.changeset.id,
    summary: prep.summary,
    digest: prep.digest,
    mode,
    ...(mode === 'ask'
      ? {
          approvalUrl: prep.approvalUrl,
          nextStep:
            'ask mode: show approvalUrl to a human, wait for approval, then call confirm_changeset with this changesetId and digest.',
        }
      : {
          nextStep: 'act mode: call confirm_changeset with this changesetId and digest to commit.',
        }),
  })
}

/** patch_settings (AQU-1176): the dedicated MCP door onto the PatchSettings
 *  command. Only the argument marshalling lives here — per-key floors, the
 *  policy-key denial, the sole-command rule, and the ifMatchVersion guard are
 *  all enforced server-side by commands-patch-settings.ts at prepare/commit. */
async function patchSettings(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!Array.isArray(args.ops) || args.ops.length === 0) {
    return fail('validation_failed', 'ops must be a non-empty array of { key, value }')
  }
  if (typeof args.ifMatchVersion !== 'number') {
    return fail(
      'validation_failed',
      'ifMatchVersion is required (a number) — read it from get_project_settings',
    )
  }

  const command = {
    kind: 'PatchSettings',
    projectId,
    ops: args.ops,
    ifMatchVersion: args.ifMatchVersion,
  }
  return stageCommands(env, token, projectId, [command], str(args, 'changesetId'), ctx)
}

// ── translation brief (AQU-2407) ─────────────────────────────────────────────

/**
 * Resolve the `ifMatchVersion` the brief commands pin. Both tools make it
 * OPTIONAL — unlike patch_settings, neither asks the agent to read-modify-write
 * the key, so demanding the version only bought a mandatory extra round trip
 * (and a hand-written brief record when the agent gave up and reached for
 * patch_settings instead). Omitted, the live version is read here through the
 * same delegated settings read `get_project_settings` serves, so the scope,
 * role and throttle gates are identical; passed, it is honoured verbatim, which
 * is how a caller asserts the brief has not moved since it read it.
 */
async function resolveSettingsVersion(
  env: ExternalEnv,
  token: string,
  projectId: string,
  args: Record<string, unknown>,
): Promise<number | McpToolResult> {
  if (args.ifMatchVersion !== undefined) {
    if (typeof args.ifMatchVersion !== 'number' || !Number.isInteger(args.ifMatchVersion)) {
      return fail(
        'validation_failed',
        'ifMatchVersion must be an integer settings version from get_project_settings — omit it to pin the live version',
      )
    }
    return args.ifMatchVersion
  }
  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/settings`,
    { headers: bearer(token) },
  )
  const res = await handleExternalReadRequest(req, env)
  if (!res) return fail('not_found', 'read route did not match')
  if (!res.ok) return delegatedError(res)
  const body = (await res.json()) as { version?: unknown }
  if (typeof body.version !== 'number') {
    return fail('job_failed', 'settings read returned no version to pin')
  }
  return body.version
}

/** prepare_set_brief (AQU-2407): the dedicated MCP door onto SetBrief, so a
 *  brief can be written as ANSWERS. Only argument marshalling lives here — the
 *  section-id validation, the MAINTAINER floor, the sole-command rule, the
 *  server-side merge + l2Markdown reassembly + provenance stamp, and the
 *  best-effort L1 render all stay in commands-set-brief.ts. */
async function prepareSetBriefTool(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (args.parameters === undefined && args.freeformNotes === undefined) {
    return fail(
      'validation_failed',
      'pass parameters (section id → answer) and/or freeformNotes — describe_command({ kind: "SetBrief" }) lists the section ids',
    )
  }

  const version = await resolveSettingsVersion(env, token, projectId, args)
  if (typeof version !== 'number') return version

  const command = {
    kind: 'SetBrief',
    projectId,
    ...(args.parameters !== undefined ? { parameters: args.parameters } : {}),
    ...(args.freeformNotes !== undefined ? { freeformNotes: args.freeformNotes } : {}),
    ifMatchVersion: version,
  }
  return stageCommands(env, token, projectId, [command], str(args, 'changesetId'), ctx)
}

/** prepare_orthography_exceptions (AQU-2642 §4): the dedicated MCP door onto
 *  PatchOrthographyExceptions. Only argument marshalling lives here — the op
 *  validation, the CONTRIBUTOR/MAINTAINER split, the no-orthography refusal and
 *  the commit-time merge all stay in commands-orthography-exceptions.ts.
 *
 *  `ifMatchVersion` is passed through only when the caller supplied one: the
 *  merge is the point of this command, so the server must NOT helpfully pin a
 *  version the caller did not ask to pin (that would turn every concurrent
 *  entry into a plan_stale). */
async function prepareOrthographyExceptionsTool(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!Array.isArray(args.ops) || args.ops.length === 0) {
    return fail(
      'validation_failed',
      'ops must be a non-empty array of { action: "add" | "remove", word, ref? }',
    )
  }

  const command = {
    kind: 'PatchOrthographyExceptions',
    projectId,
    ops: args.ops,
    ...(args.ifMatchVersion !== undefined ? { ifMatchVersion: args.ifMatchVersion } : {}),
  }
  return stageCommands(env, token, projectId, [command], str(args, 'changesetId'), ctx)
}

/** prepare_set_terms (AQU-2968): a term list, staged as one EmitEvents
 *  changeset. mcp-set-terms.ts reads the list and works out the events. */
async function prepareSetTermsTool(
  env: ExternalEnv,
  cred: ApiCredentialContext,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  let plan: Awaited<ReturnType<typeof planSetTerms>>
  try {
    plan = await planSetTerms(env, cred, projectId, args)
  } catch (err) {
    if (err instanceof ExternalError) return fail(err.code, err.message)
    throw err
  }
  if (plan.events.length === 0) {
    return ok({ changesetId: null, terms: plan.report, nextStep: 'nothing to apply: the glossary already says everything this list says.' })
  }
  const staged = await stageCommands(
    env, token, projectId, [{ kind: 'EmitEvents', events: plan.events }], str(args, 'changesetId'), ctx,
  )
  if (staged.isError) return staged
  return ok({ ...(JSON.parse(staged.content[0].text) as Record<string, unknown>), terms: plan.report })
}

/** prepare_add_knowledge_document (AQU-2968): the MCP door onto
 *  AddKnowledgeDocument. The checks all live with the command. */
async function prepareAddKnowledgeDocumentTool(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const { artifactId, title, documentType } = args
  return stageCommands(
    env, token, projectId,
    [{ kind: 'AddKnowledgeDocument', projectId, artifactId, title, documentType }],
    str(args, 'changesetId'), ctx,
  )
}

/** regenerate_brief_summary (AQU-2407): the dedicated MCP door onto
 *  RegenerateBriefSummary — the agent's equivalent of the in-app "Regenerate
 *  summary" button. The render, its metering and the empty-brief refusal are
 *  commands-regenerate-brief.ts's, unchanged. */
async function regenerateBriefSummaryTool(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')

  const version = await resolveSettingsVersion(env, token, projectId, args)
  if (typeof version !== 'number') return version

  const command = { kind: 'RegenerateBriefSummary', projectId, ifMatchVersion: version }
  return stageCommands(env, token, projectId, [command], str(args, 'changesetId'), ctx)
}

// ── delegated import parsing (preview_import / prepare_import) ───────────────

/** Shared argument marshalling for the two import tools: both delegate to the
 *  REST parse route (artifacts-route → import-parse.ts) via a synthetic
 *  in-process request, so format detection, the TranslatableString →
 *  PlanImportCell mapping, and (for staging) the whole handlePrepare pipeline
 *  come from ONE implementation. `stage` is the only difference. */
async function runParseArtifact(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  stage: boolean,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const artifactId = str(args, 'artifactId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!artifactId) return fail('validation_failed', 'artifactId is required')

  const body: Record<string, unknown> = { stage }
  for (const key of ['fileType', 'fileName', 'sourceLanguage', 'targetLanguage', 'sourceTextDirection', 'targetTextDirection', 'changesetId'] as const) {
    const v = str(args, key)
    if (v) body[key] = v
  }
  if (typeof args.resultIndex === 'number') body.resultIndex = args.resultIndex
  if (typeof args.excludeFrontMatter === 'boolean') body.excludeFrontMatter = args.excludeFrontMatter
  if (typeof args.virtual === 'boolean') body.virtual = args.virtual

  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/artifacts/${encodeURIComponent(artifactId)}/parse`,
    {
      method: 'POST',
      headers: { ...bearer(token), 'Content-Type': 'application/json', ...MCP_CHANNEL_HEADER },
      body: JSON.stringify(body),
    },
  )
  const res = await handleExternalArtifactsRequest(req, env)
  if (!res) return fail('not_found', 'artifacts route did not match')
  if (!res.ok) return delegatedError(res)

  if (!stage) return ok(await res.json())

  // Staged: reshape like prepare_translations so agents branch identically.
  const prep = (await res.json()) as PrepareBody & { parse: unknown }
  const mode = prep.changeset.autonomyMode
  return ok({
    changesetId: prep.changeset.id,
    summary: prep.summary,
    digest: prep.digest,
    mode,
    parse: prep.parse,
    ...(mode === 'ask'
      ? {
          approvalUrl: prep.approvalUrl,
          nextStep:
            'ask mode: show approvalUrl to a human, wait for approval, then call confirm_changeset with this changesetId and digest.',
        }
      : {
          nextStep: 'act mode: call confirm_changeset with this changesetId and digest to commit.',
        }),
  })
}

// ── delegated export (AQU-858) ───────────────────────────────────────────────

/** Ceiling on an export returned inline through MCP. A JSON-RPC tool result is
 *  text in a conversation, so a whole Bible-sized file would blow the client's
 *  context long before it blew any wire limit. Above this the tool names the
 *  REST URL instead of truncating — silently half-delivering a deliverable is
 *  the one failure mode an export must never have. */
export const MCP_EXPORT_MAX_BYTES = 512 * 1024

/** Pull the suggested filename out of a Content-Disposition header. */
function dispositionFileName(header: string | null): string | undefined {
  const match = header?.match(/filename="([^"]*)"/)
  return match?.[1] || undefined
}

async function exportFile(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
  cred: ApiCredentialContext,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const fileId = str(args, 'fileId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!fileId) return fail('validation_failed', 'fileId is required')
  if (!env.SNAPSHOTS) return fail('job_failed', 'SNAPSHOTS binding not configured')

  const lane = str(args, 'lane')
  const qs = lane ? `?lane=${encodeURIComponent(lane)}` : ''
  const restPath = `/api/v1/external/projects/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}/export${qs}`

  const res = await handleExternalExportRequest(
    (env.mcpRequest ?? makeRequest)(`https://internal${restPath}`, { headers: bearer(token) }),
    { ...env, SNAPSHOTS: env.SNAPSHOTS },
  )
  if (!res) return fail('not_found', 'export route did not match')
  if (!res.ok) return delegatedError(res)

  const contentType = res.headers.get('Content-Type') ?? 'application/octet-stream'
  const fileName = dispositionFileName(res.headers.get('Content-Disposition')) ?? fileId
  // The internal route only stamps X-Export-Mode on the fallbacks that hand
  // back preserved bytes; its absence means translations WERE substituted.
  const exportMode = res.headers.get('X-Export-Mode') ?? 'round-trip'
  const lossyHeader = res.headers.get('X-Usfm-Lossy-Verse-Count')

  const fallback = cred.oauthResource
    ? 'Open the project in Aquilla and export from the app. MCP OAuth credentials cannot authorize REST downloads.'
    : `Fetch the bytes with this separately authorized REST credential: GET ${restPath}`

  if (!contentType.startsWith('text/')) {
    return fail(
      'validation_failed',
      `"${fileName}" exports as ${contentType}, which this inline text export does not support. ` +
        fallback,
      { restPath, contentType, exportMode },
    )
  }

  const content = await res.text()
  const bytes = new TextEncoder().encode(content).length
  if (bytes > MCP_EXPORT_MAX_BYTES) {
    return fail(
      'validation_failed',
      `"${fileName}" is ${bytes} bytes, over the ${MCP_EXPORT_MAX_BYTES}-byte inline export ` +
        `limit. ${fallback}`,
      { restPath, bytes, maxBytes: MCP_EXPORT_MAX_BYTES, exportMode },
    )
  }

  return ok({
    fileName,
    contentType,
    exportMode,
    ...(lossyHeader === null ? {} : { lossyVerseCount: Number(lossyHeader) }),
    bytes,
    content,
    ...(exportMode === 'round-trip'
      ? {}
      : {
          warning:
            'This is the preserved ORIGINAL artifact — no translations are substituted into it, ' +
            'because this format has no server-side target serializer yet. Do not deliver it as a translation.',
        }),
  })
}

async function getChangeset(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const changesetId = str(args, 'changesetId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!changesetId) return fail('validation_failed', 'changesetId is required')
  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/changesets/${encodeURIComponent(changesetId)}`,
    { headers: bearer(token) },
  )
  const res = await handleExternalChangesetsRequest(req, env)
  if (!res) return fail('not_found', 'changesets route did not match')
  if (!res.ok) return delegatedError(res)
  const b = (await res.json()) as {
    changeset: {
      id: string
      status: string
      summary: unknown
      digest: string
      receipt: unknown
      autonomyMode: string
      expiresAt: string
      committedAt: string | null
    }
    approvalUrl: string
  }
  return ok({
    changesetId: b.changeset.id,
    status: b.changeset.status,
    summary: b.changeset.summary,
    digest: b.changeset.digest,
    receipt: b.changeset.receipt,
    autonomyMode: b.changeset.autonomyMode,
    approvalUrl: b.approvalUrl,
    expiresAt: b.changeset.expiresAt,
    committedAt: b.changeset.committedAt,
  })
}

/** Wire shape of one changeset in the delegated REST responses. */
interface ChangesetWire {
  id: string
  status: string
  summary: unknown
  digest: string
  receipt: unknown
  autonomyMode: string
  createdAt: string
  expiresAt: string
  committedAt: string | null
  approvalUrl?: string
}

/** Trim a changeset to the fields an agent acts on. The full commands and
 *  preconditions arrays are deliberately omitted from LIST results — an agent
 *  paging its inbox wants status and effect counts, not every plan re-serialized
 *  (get_changeset returns the whole record when it actually needs it). */
function changesetDigestView(cs: ChangesetWire, approvalUrl: string): Record<string, unknown> {
  return {
    changesetId: cs.id,
    status: cs.status,
    autonomyMode: cs.autonomyMode,
    summary: cs.summary,
    digest: cs.digest,
    approvalUrl,
    createdAt: cs.createdAt,
    expiresAt: cs.expiresAt,
    committedAt: cs.committedAt,
  }
}

async function listChangesets(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  const qs = new URLSearchParams()
  const status = str(args, 'status')
  if (status) qs.set('status', status)
  const limit = args.limit
  if (typeof limit === 'number') qs.set('limit', String(limit))
  const cursor = str(args, 'cursor')
  if (cursor) qs.set('cursor', cursor)

  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/changesets${suffix}`,
    { headers: bearer(token) },
  )
  const res = await handleExternalChangesetsRequest(req, env)
  if (!res) return fail('not_found', 'changesets route did not match')
  if (!res.ok) return delegatedError(res)
  const b = (await res.json()) as { changesets: ChangesetWire[]; nextCursor: string | null }
  return ok({
    changesets: b.changesets.map((cs) => changesetDigestView(cs, cs.approvalUrl ?? '')),
    nextCursor: b.nextCursor,
  })
}

async function waitForChangeset(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const changesetId = str(args, 'changesetId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!changesetId) return fail('validation_failed', 'changesetId is required')
  const timeoutMs = args.timeoutMs
  const qs =
    typeof timeoutMs === 'number' ? `?timeoutMs=${encodeURIComponent(String(timeoutMs))}` : ''

  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/changesets/${encodeURIComponent(changesetId)}/wait${qs}`,
    { headers: bearer(token) },
  )
  const res = await handleExternalChangesetsRequest(req, env)
  if (!res) return fail('not_found', 'changesets route did not match')
  if (!res.ok) return delegatedError(res)
  const b = (await res.json()) as {
    changeset: ChangesetWire
    approvalUrl: string
    approved: boolean
    timedOut: boolean
    waitedMs: number
  }
  return ok({
    ...changesetDigestView(b.changeset, b.approvalUrl),
    approved: b.approved,
    // Not an error: the human simply hasn't decided yet. Call again.
    timedOut: b.timedOut,
    waitedMs: b.waitedMs,
  })
}

async function confirmChangeset(
  env: ExternalEnv,
  cred: ApiCredentialContext,
  token: string,
  args: Record<string, unknown>,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const changesetId = str(args, 'changesetId')
  const digest = str(args, 'digest')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!changesetId) return fail('validation_failed', 'changesetId is required')
  if (!digest) return fail('validation_failed', 'digest is required')
  if (!env.AQUILLA_PG) return fail('job_failed', 'AQUILLA_PG not configured')

  // Optimistic-concurrency guard: the digest the agent is confirming must match
  // the stored plan. A mismatch means the plan the agent saw is not the plan on
  // record — surface plan_stale rather than committing something else.
  const cs = await loadChangeset(env.AQUILLA_PG, projectId, changesetId)
  if (!cs) return fail('not_found', `changeset ${changesetId} not found`)
  if (cs.digest !== digest) {
    return fail('plan_stale', 'digest does not match the stored plan — re-prepare')
  }

  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/changesets/${encodeURIComponent(changesetId)}/commit`,
    { method: 'POST', headers: { ...bearer(token), ...MCP_CHANNEL_HEADER } },
  )
  const res = await handleExternalChangesetsRequest(req, env, ctx)
  if (!res) return fail('not_found', 'changesets route did not match')
  if (res.ok) return ok(await res.json())

  // Ask-mode without a consumed approval → confirmation_required, verbatim, plus
  // the approvalUrl so the agent can route a human to approve. Never fabricated.
  const errResult = await delegatedError(res)
  const parsed = JSON.parse(errResult.content[0].text) as { error: { code: string } }
  if (parsed.error.code === 'confirmation_required') {
    return fail('confirmation_required', 'ask-mode changeset requires a human approval first', {
      approvalUrl: approvalUrlFor(env, changesetId),
    })
  }
  return errResult
}

async function discardChangeset(
  env: ExternalEnv,
  token: string,
  args: Record<string, unknown>,
): Promise<McpToolResult> {
  const projectId = str(args, 'projectId')
  const changesetId = str(args, 'changesetId')
  if (!projectId) return fail('validation_failed', 'projectId is required')
  if (!changesetId) return fail('validation_failed', 'changesetId is required')
  const req = (env.mcpRequest ?? makeRequest)(
    `${EXTERNAL_BASE}/${encodeURIComponent(projectId)}/changesets/${encodeURIComponent(changesetId)}/discard`,
    { method: 'POST', headers: bearer(token) },
  )
  const res = await handleExternalChangesetsRequest(req, env)
  if (!res) return fail('not_found', 'changesets route did not match')
  if (!res.ok) return delegatedError(res)
  const b = (await res.json()) as { changeset: { id: string; status: string } | null }
  return ok({ changesetId: b.changeset?.id ?? changesetId, status: b.changeset?.status ?? null })
}

// ── dispatch ─────────────────────────────────────────────────────────────────

/** Result signalling the tool name is unknown, so the transport emits a
 *  JSON-RPC error rather than a tool result. */
export const UNKNOWN_TOOL = Symbol('unknown-tool')

export async function callTool(
  name: string,
  args: Record<string, unknown>,
  env: ExternalEnv,
  cred: ApiCredentialContext,
  token: string,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<McpToolResult | typeof UNKNOWN_TOOL> {
  switch (name) {
    case 'get_capabilities':
      return getCapabilities(cred)
    case 'get_identity_and_scope':
      return getIdentityAndScope(cred)
    case 'list_orgs':
      return listOrgs(env, cred)
    case 'list_projects':
      return listProjects(env, cred, args)
    case 'get_project': {
      const projectId = str(args, 'projectId')
      if (!projectId) return fail('validation_failed', 'projectId is required')
      return getProject(env, cred, projectId)
    }
    case 'describe_command':
      return describeCommandTool(args)
    case 'get_skill':
      return getSkillTool(args)
    case 'get_help':
      return getHelpTool(env, args)
    case 'search_project':
      return searchProject(env, token, args)
    case 'transcribe_audio':
      return runTranscription(env, token, args, false)
    case 'transcription_status':
      return runTranscription(env, token, args, true)
    case 'find_similar_cells':
      return findSimilarCells(env, token, args)
    case 'search_projects':
      return searchProjects(env, token, args)
    case 'read_content':
      return readContent(env, token, args)
    case 'read_history':
      return readHistory(env, token, args)
    case 'read_comments':
      return readComments(env, token, args)
    case 'get_project_settings':
      return readProjectSettings(env, token, args)
    case 'get_prompt_preview':
      return getPromptPreview(env, token, args)
    case 'list_memory':
      return listMemory(env, token, args)
    case 'read_cell_memory':
      return readCellMemory(env, token, args)
    case 'list_style_rules':
      return listStyleRules(env, token, args)
    case 'read_quality':
      return readQuality(env, token, args)
    case 'read_term_consistency':
      return readTermConsistency(env, token, args)
    case 'list_terms':
      return listTerms(env, token, args)
    case 'list_members':
      return listMembers(env, token, args)
    case 'list_org_members':
      return listOrgMembersTool(env, cred, args)
    case 'prepare_translations':
      return prepareTranslations(env, token, args, ctx)
    case 'patch_settings':
      return patchSettings(env, token, args, ctx)
    case 'prepare_set_brief':
      return prepareSetBriefTool(env, token, args, ctx)
    case 'prepare_orthography_exceptions':
      return prepareOrthographyExceptionsTool(env, token, args, ctx)
    case 'prepare_set_terms':
      return prepareSetTermsTool(env, cred, token, args, ctx)
    case 'prepare_add_knowledge_document':
      return prepareAddKnowledgeDocumentTool(env, token, args, ctx)
    case 'regenerate_brief_summary':
      return regenerateBriefSummaryTool(env, token, args, ctx)
    case 'upload_artifact':
      return uploadArtifact(env, token, args)
    case 'create_upload_url':
      return createUploadUrl(env, cred, args)
    case 'preview_import':
      return runParseArtifact(env, token, args, false)
    case 'prepare_import':
      return runParseArtifact(env, token, args, true)
    case 'export_file':
      return exportFile(env, token, args, cred)
    case 'get_changeset':
      return getChangeset(env, token, args)
    case 'list_changesets':
      return listChangesets(env, token, args)
    case 'wait_for_changeset':
      return waitForChangeset(env, token, args)
    case 'confirm_changeset':
      return confirmChangeset(env, cred, token, args, ctx)
    case 'discard_changeset':
      return discardChangeset(env, token, args)
    default:
      return UNKNOWN_TOOL
  }
}
