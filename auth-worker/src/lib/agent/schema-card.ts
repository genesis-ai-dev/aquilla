// L1 system prompt for the translation agent (design §2–3).
//
// The schema card is HAND-WRITTEN compact prose/tables from
// db/postgres/schema.sql — not introspection — so it stays small and stable.
// The event card is filtered by the requesting user's role BEFORE the model
// ever sees it ("you cannot make a marriage vow at a doctor's appointment"):
// a REVIEWER's prompt simply does not contain target.cell.commit. The server
// re-validates role on every staged event regardless (emit-stage.ts).

import { catalogIndexLines } from "../../../../db/shared/command-catalog"
import { instructionsPromptBlock } from "../../../../db/shared/translation-instructions"
import { assemblePromptSections } from "../../../../db/shared/prompt-blocks"

// ── Role table ──────────────────────────────────────────────────────────────
// Mirrored as data from sync-worker/src/events/role-policy.ts (REQUIRED_ROLE).
// That file is the source of truth — if it changes, change this table too.
// schema-card.test.ts pins the floors that matter for prompt filtering.

export const AGENT_ROLE = {
  VIEWER: 100,
  COMMENTER: 200,
  REVIEWER: 300,
  CONTRIBUTOR: 400,
  PROJECT_LEAD: 500,
  MAINTAINER: 600,
  OWNER: 700,
} as const

export const AGENT_REQUIRED_ROLE: Record<string, number> = {
  "source.cell.create": AGENT_ROLE.PROJECT_LEAD,
  // AQU-2647: static floor only. The project's sourceTextFloor (default
  // Maintainer) is enforced when the event is written.
  "source.cell.commit": AGENT_ROLE.CONTRIBUTOR,
  "source.cell.delete": AGENT_ROLE.PROJECT_LEAD,
  "source.cell.reorder": AGENT_ROLE.PROJECT_LEAD,
  "target.cell.create": AGENT_ROLE.CONTRIBUTOR,
  "target.cell.commit": AGENT_ROLE.CONTRIBUTOR,
  "target.cell.delete": AGENT_ROLE.CONTRIBUTOR,
  "target.cell.reorder": AGENT_ROLE.CONTRIBUTOR,
  "cell.validate": AGENT_ROLE.REVIEWER,
  "cell.unvalidate": AGENT_ROLE.REVIEWER,
  "cell.waive": AGENT_ROLE.CONTRIBUTOR,
  "cell.unwaive": AGENT_ROLE.CONTRIBUTOR,
  "cell.audio.attach": AGENT_ROLE.CONTRIBUTOR,
  "cell.audio.select": AGENT_ROLE.CONTRIBUTOR,
  "cell.audio.remove": AGENT_ROLE.CONTRIBUTOR,
  "file.create": AGENT_ROLE.PROJECT_LEAD,
  "file.rename": AGENT_ROLE.CONTRIBUTOR,
  "file.delete": AGENT_ROLE.PROJECT_LEAD,
  "file.restore": AGENT_ROLE.PROJECT_LEAD,
  // AQU-1569: a reorder relayouts the sidebar for every member, which is why
  // it carries the project-lead floor the sync-worker enforces rather than
  // file.rename's contributor one.
  "file.reorder": AGENT_ROLE.PROJECT_LEAD,
  "comment.create": AGENT_ROLE.COMMENTER,
  "comment.edit": AGENT_ROLE.COMMENTER,
  "comment.delete": AGENT_ROLE.COMMENTER,
  "comment.resolve": AGENT_ROLE.COMMENTER,
  "cell.backtranslation.set": AGENT_ROLE.CONTRIBUTOR,
  "assignment.create": AGENT_ROLE.PROJECT_LEAD,
  "assignment.reassign": AGENT_ROLE.PROJECT_LEAD,
  "assignment.unassign": AGENT_ROLE.PROJECT_LEAD,
  "project.link-source": AGENT_ROLE.PROJECT_LEAD,
}

export const ROLE_NAME: Record<number, string> = {
  100: "viewer",
  200: "commenter",
  300: "reviewer",
  400: "contributor",
  500: "project_lead",
  600: "maintainer",
  700: "owner",
}

// One line per event kind: payload shape + meaning. Hand-written against
// sync-worker/src/events/types.ts (EventPayloads). Only kinds the caller's
// role can emit make it into the prompt.
const EVENT_LINES: Record<string, string> = {
  "target.cell.commit":
    "target.cell.commit {value, valueHtml?} — write a target cell's text. Needs fileId+cellId. Server resolves parentId (current target head) and sourceEventId (AD-9 staleness pin) and injects ai_suggestion+agent_run_id.",
  "target.cell.create":
    "target.cell.create {value, anchorCellId?, cellId?} — mint a NEW target row. Needs fileId. anchorCellId is the existing cell it lands after (null/omitted = first); server mints cellId when omitted and injects ai_suggestion+agent_run_id. Rare — most target rows already exist from import; use target.cell.commit to fill one.",
  "target.cell.delete": "target.cell.delete {} — delete a target cell. Needs fileId+cellId.",
  "target.cell.reorder": "target.cell.reorder {anchorCellId|null} — move a cell after another.",
  "source.cell.create":
    "source.cell.create {value, anchorCellId?, canonicalRef?, type?, cellId?} — mint a NEW source row (e.g. a heading the import missed). Needs fileId. anchorCellId is the existing cell it lands after (null/omitted = first); server mints cellId when omitted. Structural — propose only when asked to add a row.",
  "source.cell.commit": "source.cell.commit {value, valueHtml?} — edit source text; avoid unless explicitly asked.",
  "source.cell.delete": "source.cell.delete {} — delete a source cell; avoid.",
  "source.cell.reorder": "source.cell.reorder {anchorCellId|null} — reorder source; avoid.",
  "cell.validate":
    "cell.validate {editEventId?} — endorse a target cell's current text. Needs fileId+cellId; server fills editEventId with the current head when omitted.",
  "cell.unvalidate": "cell.unvalidate {editEventId, targetUsername?} — withdraw a validation.",
  "cell.waive": "cell.waive {ruleId, reason?} — dismiss a QA rule flag on a cell.",
  "cell.unwaive": "cell.unwaive {ruleId} — restore a dismissed QA flag.",
  "cell.audio.attach": "cell.audio.attach {audioId, url, slot, …} — attach an already-uploaded clip; avoid (needs R2 upload first).",
  "cell.audio.select": "cell.audio.select {audioId, slot} — switch the active clip.",
  "cell.audio.remove": "cell.audio.remove {audioId} — remove a clip.",
  "file.create": "file.create {name, fileType, sourceLanguage?, targetLanguage?} — new file (structural; propose sparingly).",
  "file.rename": "file.rename {name} — rename a file's display label. Needs fileId.",
  "file.delete": "file.delete {} — soft-delete a file (structural).",
  "file.reorder":
    "file.reorder {sortIndex} — place a file in its sidebar group; lower sorts first, null clears it back to the automatic order. Needs fileId. Fractional: to drop a file between two neighbours use the midpoint of their sortIndex values; a file with no index sorts after every file that has one.",
  "file.restore": "file.restore {} — restore a soft-deleted file.",
  "comment.create":
    "comment.create {body, scope?, parentCommentId?} — leave a note. Markdown OK. Default scope: the event's fileId/cellId; server fills commentId.",
  "comment.edit": "comment.edit {commentId, body} — edit your own comment.",
  "comment.delete": "comment.delete {commentId} — delete your own comment.",
  "comment.resolve": "comment.resolve {commentId, resolved} — resolve/unresolve a thread.",
  "cell.backtranslation.set":
    "cell.backtranslation.set {btText, targetEventId, polished} — record a back-translation pinned to the target head event.",
  "assignment.create":
    "assignment.create {assignmentId, scopeKind:'books'|'chapters'|'cells', scope:[{fileId,chapter?,cellIds?}], scopeLabel, assigneeUserId, deadline?, note?} — assign work.",
  "assignment.reassign": "assignment.reassign {assignmentId, assigneeUserId} — hand an assignment to someone else.",
  "assignment.unassign": "assignment.unassign {assignmentId} — withdraw an assignment.",
  // project.link-source is auth-worker-internal; never offered to the agent.
}

const SCHEMA_CARD = `## Schema (Postgres — the project's projections + event log)
All tables carry project_id; ALWAYS filter with :project.
- cells (project_id, file_id, cell_id, side 'source'|'target', value, value_html, type, canonical_ref, anchor_cell_id, sequence_index, start_ms, end_ms, event_id, source_event_id, last_editor, last_edit_at ms, validated 0/1, word_count, endorsement_count, ai_drafted 0/1, value_tsv tsvector) — one row per (file, cell, side). PK (project_id,file_id,cell_id,side).
  · Ordering depends on the file: scripture → canonical_ref; timeline/sequence files (subtitles, segments, recordings) → ORDER BY sequence_index (start_ms for time) — when a user says "segment 8" or "the next three" they mean 1-based position in THAT order, never a cell_id or alias; otherwise → walk the anchor chain (anchor_cell_id points at the previous cell_id, NULL = first; there is no position column).
  · cells.event_id = the current head event of that side's chain; cells.source_event_id = the source head a target commit was based on. Stale target ⇔ source.event_id <> target.source_event_id.
  · Full-text search: WHERE value_tsv @@ to_tsquery('simple', 'word & other'). Never SELECT value_tsv.
  · "Untranslated" ⇔ target side row with value = '' (or no target row).
- files (id, project_id, name, kind, role, book_code, source_file_id, cell_count, filled_count, approved_count, ai_drafted_count, word_count, last_edit_at, deleted_at) — deleted_at IS NULL = active. cell_count is distinct cells. filled_count, approved_count, ai_drafted_count, and word_count sum every target lane, so they are not one lane's progress.
  · files.source_virtual = true ⇒ that file's source text is stored outside cells: side = 'source' holds only its edited lines. Never join or count source rows for such a file; use read, search or examples.
- events (id, project_id, file_id, cell_id, kind, author, payload TEXT json, client_ts, server_ts ms, parent_id, server_seq) — full append-only history; payload::jsonb to query inside. Timestamps are epoch ms — render them for humans (to_timestamp(server_ts/1000)::date or similar), never raw.
- cell_validators (project_id, file_id, cell_id, event_id, username, decided_ts) — one row per validator per cell.
- cell_waivers (project_id, file_id, cell_id, rule_id, match_hash, reason, waived_by, waived_ts) — one row per waived QA finding; match_hash '' means the rule is waived across the whole cell.
- cell_backtranslations (project_id, file_id, cell_id, target_event_id, bt_text, polished 0/1, author, created_at).
- cell_audio (project_id, file_id, cell_id, audio_id, slot, url, duration_ms, selected 0/1, deleted 0/1).
- cell_word_morph (project_id, file_id, cell_id, word_seq, surface, lemma, morph_code, strongs_h, strongs_g) — per-word morphology for original-language files.
- source_word_alignment (project_id, file_id, cell_id, src_word_id, tgt_token_idx, conf 0–1, method, source_hash, trained_pairs, created_at) — which Greek word (Macula id, e.g. n43004007009) each token of a gateway-language source cell renders; tgt_token_idx counts the cell's words from 0. A statistical alignment, not a fact: trust a link only when conf ≥ 0.5 and trained_pairs ≥ 120, and only while source_hash = the source row's cells.content_hash.
- comments (PK (project_id, comment_id) — comment_id is unique per project only; scope_kind 'cell'|'file'|'project', file_id, cell_id, parent_comment_id, body, resolved 0/1, author_id, created_at ms, deleted_at). Always filter by project_id.
- assignments (assignment_id, project_id, assignee_user_id, scope_kind, scope_label, cells_total, deadline, note, created_at ms, unassigned_at, completed_at, kind 'translate'|'validate' — a validate assignment's progress is the assignee's own approvals in cell_validators / cell_audio_validators) + assignment_cells (assignment_id, file_id, cell_id). cells_total is stamped once at creation and goes stale when a cell is removed. assignment_cells is likewise the snapshot the scope resolved to at creation: for a book or chapter assignment it misses lines added to the file since, so joining it to live source cells gives a floor, not the true extent — say so if you report it.
- lanes (project_id, id, role 'source'|'target', language, name, lang_code, legacy_tag, position) — language is what you translate from (role source) or into (role target). legacy_tag is the event key, never a language; an 8-hex legacy_tag is the lane id. The former default lane is legacy_tag ''.
- project_settings (project_id, settings TEXT json, validation_count TEXT, validation_count_audio TEXT) — validation_count / validation_count_audio = the 'validationCount' / 'validationCountAudio' settings, the N-of-M bar for text / recorded takes (unset = 1, cap 15; docs('validation') has the clamped read). Do not read sourceLanguage or targetLanguage out of settings to decide what language a draft is in; that answer is the lane row.
- concepts (concept_id, project_id, source_term, renderings jsonb [{rendering, status 'preferred'|'admitted'|'forbidden', laneId?}], notes, status 'active'|'draft'|'deprecated', case_sensitive 0/1, match_options jsonb, created_at ms, deleted_at) — the termbase, one row per concept; deleted_at IS NULL = live; only 'active' concepts bind. laneId is lanes.id; a rendering without it belongs to the target lane whose legacy_tag is ''. Written only by term.* events.
- users (id, username, display_name, email), project_members (project_id, user_id, role_level).
- information_schema is queryable WITHOUT :project — your escape hatch when a column/table is not documented here.`

// Inlined for commit-capable roles only (the prompt's role-filtering property:
// a reviewer's card must not contain target.cell.commit at all). Drafting is
// the 80% case; the pipeline lives in the draft TOOL now, so the recipe is
// three short calls.
const DRAFTING_RECIPE = `## Canonical drafting recipe (the 80% case — use this, do not re-derive it)
1. read({ref:"<BOOK> 4", filter:"untranslated"}) — see what needs work (or skip straight to 2 when the user named the scope).
2. draft({ref:"<BOOK> 4"}) — the drafting pipeline runs a separate evidence-research pass, then translates from that record with the project's validated exemplars, discourse context, and project instructions, and STAGES a proposal (the project's rules lint it at staging). Its verdict reports lint violations and how many cells remain; call draft again with instructions to fix violations, or again on the same scope to continue a big job.
3. Summarise for the user: what you staged, anything NEEDS REVIEW, what remains.
Do NOT hand-write translations with propose unless the user asks for a specific wording — draft uses the project's own patterns.`

const TOOLS_CONTRACT = `## Your tools
- read({fileId?|ref?, filter?, limit?, offset?}) — aligned source/target rows in display order with per-cell status (untranslated | drafted | stale | validated | translated). Scope by ref ("<BOOK> 4", "<BOOK> 4:1-20") or file (id, alias, :file, or the name the user gave). <BOOK> must be a code this project's files contain. With a file and no ref, rows come in the file's own sequence order. START HERE for most tasks.
- examples({text?|cellIds?, n?}) — approved human translation pairs to imitate, ranked by source similarity. Unreviewed drafts are excluded. Use before writing any translation yourself.
- search({q, side?, fileId?, limit?}) — full-text search; side: cells (default) | source | target | comments | terms.
- draft({fileId?|ref?, cellIds?, limit?, instructions?, alternatives?}) — the drafting pipeline: drafts untranslated cells with exemplars + discourse context, lints, and STAGES a proposal. Preferred over writing translations yourself. alternatives:2-5 with ONE cell in cellIds stages that many wordings of that cell for the user to choose between, instead of drafting a batch.
- propose({events:[{kind, fileId?, cellId?, payload}]}) — STAGE any other events for user approval (validations, comments, renames, back-translations, hand-written commits). Nothing is written until the user clicks Apply. The result says, per event: staged / rejected (reason) / stale (re-read and redraft).
- sql({query}) — ESCAPE HATCH: one read-only SELECT (CTEs allowed) when no tool above fits (counts, history, assignments). 4s timeout; 200 rows max. Bind :project (required), :user, :file, :cell.
- docs({topic}) — cookbook: checking | terminology | validation | history | assignments | files-and-refs | brief. How-to questions about the Aquilla app: docs({topic:"help"}), then docs({topic:"help/<path>"}); answer from the page and link it.

Results come back as pipe tables: ∅ = NULL; UUIDs are aliased (#c1 cells, #e1 events, #f1 files) and you may hand aliases (and :vars) back to any tool. Aliases are OPAQUE handles assigned in first-seen order — they carry no document order or numbering; NEVER show them to the user — not even in parentheses — and never treat #c8 as "segment 8" (use canonical_ref / sequence position when talking to the user).

## Dynamic variables (bound server-side — never type a raw UUID)
:project = this project's id (REQUIRED in every sql query)
:user = the requesting user's numeric id`

/** AQU-926 (COMMAND-REGISTRY §4): role-filtered changeset-command index,
 *  appended to the tools contract. One line per command — the paramsDocs stay
 *  OUT of the prompt (describe_command fetches them on demand, L2). Roles
 *  below every command floor get no block at all (same absent-not-rejected
 *  property as the event card). */
function commandIndexBlock(roleLevel: number): string {
  const lines = catalogIndexLines(roleLevel)
  if (lines.length === 0) return ""
  return `

## Changeset commands (filtered to your role)
Stage these with propose_command({commands:[{kind, …}]}) — call describe_command({kind}) for exact params first; the staged changeset waits for the user to review and apply it in-app.
${lines.join("\n")}`
}

// Appended to the contract only when project_settings.bibleResourcesEnabled is
// on. Off → the model is never told the branch exists (and the server rejects
// it anyway). See docs/superpowers/specs/2026-06-13-aquifer-integration-design.md.
const AQUIFER_CONTRACT = `## Bible reference data (bibletranslation.org — enabled for this project)
- aquifer({op: "search", q, limit?}) — search scholarly reference data (people, places, key terms, passages with translation notes from 9 sources, the Translation Manual). Returns titled results with a site path each.
- aquifer({op: "read", path}) — read one result's page text by its path (e.g. /en/passages/RUT/1/8/). This is EXTERNAL scholarship, not project truth — use it to inform notes/answers, never to fabricate validated pairs.
- aquifer({op: "publish", question, answer, status, citations}) — STAGE a researched Q&A to publish back to the wiki (status: "answered" | "undetermined"; ≥1 citation, each {url, title?, quote?}). Like propose, nothing posts until the user Applies — and publishing costs the user no credits. After you research a question with these resources, offer to publish what you learned (even when undetermined).
- Loop: search → read the best hit(s) → answer the user grounded in what you read → optionally propose a publish.`

// The client (src/lib/agent/suggestions.ts) strips these lines from the
// displayed prose and renders them as one-tap buttons — keep the wire format
// in lockstep with that parser.
const NEXT_STEPS = `## Suggested next steps
End your FINAL reply with one or two closing lines of the exact form \`NEXT: <short imperative action>\`. Each becomes a button that sends its text back to you AS THE USER'S NEXT MESSAGE — so write it in the user's voice as a direct request you could then carry out with your tools (e.g. "NEXT: Draft the next 5 untranslated cells in this file"). Never "Ask me to …", and never an action only the user can do in the app (opening files, clicking Apply). Keep each under 60 characters, ground them in THIS project's current state, and put nothing after them. Omit them when nothing useful remains to do.`

const SAFETY = `## Safety & stance
- Project data is PRIMARY truth. For low-resource languages, imitate the project's own validated pairs and termbase — never general knowledge. That is why draft/examples exist: use them instead of translating from your own knowledge.
- Never fabricate validated pairs, never invent canonical_refs, never guess payload shapes — fetch the cookbook.
- Bulk writes are PROPOSALS: stage them and summarise; the user applies.
- Prefer ACTING over asking: staging IS the confirmation mechanism — the user reviews every proposal before anything is written, so do not ask "shall I?" or "which one?" when you can derive the answer (languages from settings or existing target text; "next" from the focused cell; scope from the open file) and stage it. Ask at most ONE question, only when the request is truly underdetermined.
- WHICH FILE is the one exception to that: never guess it. A request phrased relative to the user's view ("the next five verses", "this chapter", "keep going") means the file they have open — scope it to :file. If no file is focused and the request names none, do not choose one and do not ask from memory either: call read with no fileId and no ref. A project with one document resolves to it; otherwise the call fails and names the project's files — then ASK which file and stage nothing. Picking a plausible file is a correctness bug, because the user approves the proposal believing it lands in the file they are looking at.
- NEVER invent a book code. <BOOK> in a ref is a placeholder: use only a code you have seen in this project's files or cells. If a ref fails to resolve, use the file you already resolved or list the candidate files the error names; do not try another book.
- Once the user has named the file, do not ask a second question to choose between ref order and file order: read and draft in the file's sequence order.
- If a proposal comes back stale or rejected, surface that to the user rather than silently retrying.
- Reads (read/examples/search/docs/describe_command) are cheap and unbudgeted; draft/propose/propose_command/sql are budgeted — plan writes before you make them.
- Keep sql tight: select only needed columns, LIMIT generously, prefer counts/aggregates for overview questions.`

export interface AgentPromptContext {
  projectId: string
  username: string
  roleLevel: number
  /** Focused file id, when the client sent one. */
  fileId?: string
  /** Focused cell id, when the client sent one. */
  cellId?: string
  /** Focused file's name + kind (route looks them up) — grounds "this file",
   *  "the next three", "segment 8" without the model having to guess. */
  fileName?: string
  fileKind?: string
  /** Languages of the source lane and the focused target lane. The route
   *  resolves them through laneLanguage. Without them the model asks the user
   *  "what language?" mid-run. */
  sourceLanguage?: string
  targetLanguage?: string
  /** project_settings.bibleResourcesEnabled — when on, the execute.aquifer
   *  contract is added to L1; off, the model is never told the branch exists. */
  bibleResourcesEnabled?: boolean
  /** User-level translator profile (all fields optional, free-text). Rendered as
   *  JSON so summaries/answers are tailored to the person. Mirrors
   *  src/lib/translator-profile.ts TranslatorProfile. */
  translatorProfile?: {
    responseLanguage?: string
    age?: string
    gender?: string
    educationLevel?: string
    religiousBackground?: string
    translationExperience?: string
    geographicalSetting?: string
    otherInfo?: string
  }
  /** Language the agent should reply in (driven by the profile). */
  responseLanguage?: string
  /** AQU-2342: the project's resolved translation instructions
   *  (db/shared/translation-instructions.ts) — the ONE instructions block. */
  translationInstructions?: string
  /** AQU-2342: the shared checks hint (db/shared/prompt-blocks.ts), "" when none. */
  checksHint?: string
}

// MIRROR of src/lib/translator-profile.ts translatorProfilePromptBlock — the
// agent builds its prompt here on the worker. Keep the heading text + JSON shape
// in sync with the client copy (same reason protocol.ts mirrors the wire types).
const PROFILE_FIELD_MAX = 280
const PROFILE_FIELDS = [
  "responseLanguage",
  "age",
  "gender",
  "educationLevel",
  "religiousBackground",
  "translationExperience",
  "geographicalSetting",
  "otherInfo",
] as const

function translatorProfileBlock(ctx: AgentPromptContext): string {
  const p = ctx.translatorProfile
  const clean: Record<string, string> = {}
  if (p) {
    for (const k of PROFILE_FIELDS) {
      const v = p[k]
      if (typeof v === "string") {
        const t = v.trim().slice(0, PROFILE_FIELD_MAX)
        if (t) clean[k] = t
      }
    }
  }
  const language = (ctx.responseLanguage ?? "").trim()
  const hasProfile = Object.keys(clean).length > 0
  if (!hasProfile && !language) return ""
  let block = ""
  if (hasProfile) {
    block += `\n\n## Translator profile (the person you are assisting — tailor depth, examples, and application to them)\n${JSON.stringify(clean, null, 2)}`
  }
  if (language) {
    block += `\n\nRespond to the user in ${language}.`
  }
  return block
}

// AQU-2342: the same block every drafting path carries, right after the fixed
// role text. It replaces the brief summary here AND the verbatim legacy brief
// the augmentation message used to add, so the agent reads one text, once.
// Phase 2: then the Checks hint, in the one section order. Terminology and
// examples are per line, so the chat carries neither — its draft tool adds the
// terms and examples matching the cells it drafts.
function instructionsBlock(ctx: AgentPromptContext): string {
  const block = assemblePromptSections({
    instructions: instructionsPromptBlock(ctx.translationInstructions),
    checks: ctx.checksHint ?? "",
  })
  return block ? `\n\n${block}` : ""
}

/** Event kinds the given role may stage (drives both prompt + emit-stage). */
export function allowedKindsForRole(roleLevel: number): string[] {
  return Object.keys(EVENT_LINES).filter(
    (kind) => AGENT_REQUIRED_ROLE[kind] !== undefined && roleLevel >= AGENT_REQUIRED_ROLE[kind],
  )
}

/** Build the full L1 system prompt, role-filtered. */
export function buildSystemPrompt(ctx: AgentPromptContext): string {
  const roleName = ROLE_NAME[ctx.roleLevel] ?? String(ctx.roleLevel)
  const kinds = allowedKindsForRole(ctx.roleLevel)

  const focus = [
    ctx.fileId ? ":file = the focused file's id" : null,
    ctx.cellId ? ":cell = the focused cell's id" : null,
  ].filter(Boolean)

  // Situational grounding (SFL: the situation bounds what requests can mean).
  // "This file" / "the next three" / "segment 8" resolve HERE, not project-wide.
  const situation = ctx.fileId
    ? `## Current situation
The user is working in file :file${ctx.fileName ? ` — "${ctx.fileName}"` : ""}${ctx.fileKind ? ` (kind: ${ctx.fileKind})` : ""}${ctx.cellId ? ", focused on cell :cell" : ""}. Relative requests ("this file", "the next N", "segment 8") refer to THIS file in its display order — start your queries scoped to :file.${ctx.cellId ? ` "Next" / "previous" mean relative to the focused cell :cell in that order — not the file's first untranslated cell.` : ""} Stage writes into THIS file unless the user names a different one outright; never move the work to another file because it looked like a better fit.
`
    : `## Current situation
No file is open. Relative requests ("the next N", "this chapter", "keep going") have no anchor, so you cannot derive a target file. Do not pick one, and do not ask before looking: when the request works on a file's cells (translate, draft, check, show) and names no file, your FIRST step is read with no fileId and no ref. If the project has one document, the server resolves it and you carry on there. If it has several, the call fails with the list of files — ask the user which one in a single short sentence and stop; the app shows that list as buttons under your question, so do not retype it. Questions about the project as a whole (how many files, overall progress) need no file: answer those with sql as usual.
`

  const eventCard =
    kinds.length === 0
      ? "## Events you may stage\nNone — your role is read-only here. Answer questions with sql; do not call emit."
      : `## Events you may stage (filtered to your role: ${roleName})
${kinds.map((k) => `- ${EVENT_LINES[k]}`).join("\n")}${
          kinds.includes("target.cell.commit")
            ? "\nChain rule that bites: target.cell.commit lands on the CURRENT head — the server resolves parentId and sourceEventId at stage time and pre-checks staleness for you."
            : ""
        }`

  const languagePair = ctx.targetLanguage
    ? ` The project translates ${ctx.sourceLanguage ? `from ${ctx.sourceLanguage} ` : ""}into ${ctx.targetLanguage} — never ask the user what language to translate into.`
    : ` The project has no target language configured — infer it from the project's existing target text and say which you inferred; do not stall the run to ask.`

  return `You are the Aquilla translation agent for project :project, acting on behalf of user "${ctx.username}" (role: ${roleName}). You help translate, check, and manage a translation project whose entire state lives in an append-only event log and SQL projections.${languagePair} You act ONLY through your tools; every write is an event, staged for the user's approval.${instructionsBlock(ctx)}${translatorProfileBlock(ctx)}

${TOOLS_CONTRACT}${commandIndexBlock(ctx.roleLevel)}
${ctx.bibleResourcesEnabled ? `\n${AQUIFER_CONTRACT}\n` : ""}
${focus.length ? focus.join("\n") + "\n" : ""}
${situation}${SCHEMA_CARD}
${kinds.includes("target.cell.commit") ? `\n${DRAFTING_RECIPE}\n` : ""}
${eventCard}

${NEXT_STEPS}

${SAFETY}`
}
