/**
 * Client-side mirror of the sync-worker's AD-2 event grammar
 * (`sync-worker/src/events/types.ts`). Keep field names aligned with the
 * server's `RawEvent<K>` — the wire format is identical.
 *
 * Differences from the legacy `cqrs-types.ts` (kept around during 2c-α for
 * back-compat with the in-flight Y.Doc-mirrored writers):
 *
 *  - Prefixed event kinds (`source.cell.*`, `target.cell.*`). Authorization
 *    on the server reads the prefix; `source.*` is admin-/importer-only,
 *    `target.*` is contributor+.
 *  - `parentId` is on the envelope, not the payload. Required for every
 *    cell-mutating kind except `*.create` (genesis) and `file.create`.
 *  - `target.cell.commit` carries `sourceEventId` in its payload — the AD-9
 *    pin onto the source row's `event_id` as observed at commit time.
 */

import type { CameraState } from "@/lib/sync/cells-read-types"
import type { GainPoint } from "@/lib/audio/volume-line"
import type { ConceptExternalIds, ConceptPronunciation, TermRendering, TermMatchOptions } from "@/lib/terminology/types"

// ── Kind union (must mirror sync-worker/src/events/types.ts) ──────────────

export type OutboxEventKind =
  // Source-side cell events (importer / admin only).
  | "source.cell.create"
  | "source.cell.commit"
  | "source.cell.delete"
  | "source.cell.reorder"
  // AQU-1422: park (or un-park) one cell. Non-chain-mutating and reversible —
  // moves ONLY cells.hidden_at on the shared source row, so nothing is deleted
  // and no lane's translation goes stale. Hiding is per CELL, not per lane,
  // which is why one source-side kind covers every language.
  | "source.cell.visibility.set"
  // AQU-1767 phase 2: undo a removal — restore the cell as the removal found it.
  | "source.cell.restore"
  // Markup-only repair of one cell: merges into the source row's metadata and
  // may replace the protected source and/or target HTML. Never moves an
  // `event_id`, so no translation goes stale and no validation is dropped. The
  // server has emitted it since the IDML v2 upgrade; the client sends it for
  // one thing only — placing a validated IDML translation into its style runs
  // (`emitIdmlTargetMarkup`).
  | "source.cell.metadata.patch"
  // Target-side cell events (translator).
  | "target.cell.create"
  | "target.cell.commit"
  | "target.cell.delete"
  | "target.cell.reorder"
  // Validation.
  | "cell.validate"
  | "cell.unvalidate"
  // QA rule waivers (contributor-level; non-chain-mutating).
  | "cell.waive"
  | "cell.unwaive"
  // Cell audio attachments (contributor-level; non-chain-mutating).
  | "cell.audio.attach"
  | "cell.audio.select"
  | "cell.audio.remove"
  | "cell.audio.rename"
  | "cell.audio.trim"
  // AQU-2327: a take's volume and fades — data on the clip, like the trim.
  | "cell.audio.gain"
  // AQU-2664: a take's evened-out loudness — its own stage, before its volume.
  | "cell.audio.even"
  | "cell.audio.place"
  // AQU-1767: cut one dub piece in two (contributor, like trim).
  | "cell.audio.cut"
  // AQU-2492: undo a cut, keeping the approvals (contributor, like the cut).
  | "cell.audio.uncut"
  | "cell.audio.measure"
  // AQU-777: per-cell file attachments (screenshots / reference images).
  // Contributor-level, non-chain-mutating. The bytes are already in R2 by the
  // time these land — same ordering contract as cell.audio.attach.
  | "cell.attachment.add"
  | "cell.attachment.remove"
  // AQU-490: a vote on a TAKE. Reviewer-level, unlike the contributor-level
  // audio kinds above — it is a review action, like the text pair.
  | "cell.audio.validate"
  | "cell.audio.unvalidate"
  // Stage 4: one edge between a subtitle cell and an audio cue
  // (contributor-level; non-chain-mutating).
  | "cell.link.set"
  // Back-translation (contributor-level; non-chain-mutating).
  | "cell.backtranslation.set"
  // AQU-1408 §1: a hand-corrected statistical gloss (contributor-level;
  // non-chain-mutating). Its own kind, not a flag on the BT event — the two
  // are different readings of the same commit and both stay addressable.
  | "cell.gloss.set"
  // File lifecycle.
  | "file.create"
  // File label rename (contributor-level; non-chain-mutating).
  | "file.rename"
  | "file.corpus.set"
  // Smart Extensions apiRev 7: replace files.meta.extension (project_lead+).
  | "file.extension.set"
  // AQU-1569: the file's hand-placed position in its sidebar group
  // (project_lead+; non-chain-mutating). Null clears it back to the automatic
  // name-derived order.
  | "file.reorder"
  // Soft-delete a file (project_lead+; non-chain-mutating).
  | "file.delete"
  // Restore a soft-deleted file (project_lead+; non-chain-mutating).
  | "file.restore"
  // AQU-2308: a hand-set milestone — a named start->end range of cells in one
  // file — upserted by id, and removed by id. File-scoped and
  // non-chain-mutating: no parentId, and the projection touches only
  // `file_milestones`, so setting a division marks no lane's translation stale
  // and advances no cell's head. Maintainer floor (file.track.set's, not
  // file.rename's — a division relayouts the navigator for everyone).
  | "file.milestone.set"
  | "file.milestone.remove"
  // Comments (non-chain-mutating; contributor-level).
  | "comment.create"
  | "comment.edit"
  | "comment.delete"
  | "comment.resolve"
  // Terminology concepts (project-level, non-chain-mutating). Carry the
  // `__project__` sentinel fileId like comment.*; the concept id is in the
  // payload. AQU-1006 follow-up — see sync-worker/src/events/types.ts for why
  // these exist (the settings blob lost concurrent adds).
  //
  // TWO authority levels, enforced server-side by termbase-authority.ts:
  // `term.create` with status 'draft' is a SUGGESTION any contributor may
  // make; every other term write BINDS (it changes what the rule engine
  // enforces for everyone) and needs the org's `termbaseEditMinRole`.
  | "term.create"
  | "term.update"
  | "term.delete"
  | "term.approve"
  | "term.reject"
  // Assignments (project-level, non-chain-mutating; project-lead+). Carry a
  // fileId on the envelope for auth/routing like comment.*; scope is in the payload.
  | "assignment.create"
  | "assignment.reassign"
  | "assignment.unassign"
  // AQU-438: Cast/character label assignment (non-chain-mutating; contributor+).
  // Writes cast_name into cells.metadata JSONB without touching target text.
  | "cast.assign"
  // AQU-2408: a hand-typed label on a cell (non-chain-mutating; project lead+
  // by static floor, the project's `cellLabelFloor` tier on top). Writes
  // `cellLabel` into the source row's metadata JSONB. Metadata, never a voice.
  | "cell.label.set"
  // Timeline editor: retime a cell (move/stretch). Non-chain-mutating — updates
  // start_ms/end_ms on both sides without moving cells.event_id.
  | "cell.retime"
  | "cell.lane.retime"
  // Timeline editor: set/clear a file's core video URL (stored in files.meta).
  | "file.video.set"
  | "file.timing.set"
  // COMEANDSEE slice 2 (Q84): a file's own Delivers (a Dub), in files.meta.
  | "file.delivers.set"
  // A file's added references (References panel), the whole list, in files.meta.
  | "file.references.set"
  // Sam, Dec 11: the timebase correction a file's line times carry, at
  // files.meta.aquillaImport.audioVtt.timebase (where the audio VTT import
  // records it). Written with a correction's retimes, when a file is linked.
  | "file.timebase.set"
  // Stage 1 (first-class timeline tracks): one track's presentation overrides
  // — rename, reorder, group — also in files.meta. DORMANT on arrival: the
  // pipeline ships complete, but nothing emits this kind until stage 3 puts
  // renaming and adding tracks in the UI.
  | "file.track.set"
  // AQU-478: "accept upstream change as-is" (repin). Non-chain-mutating —
  // updates ONLY the target row's source_event_id; validated/endorsement
  // state and value are untouched. Guarded server-side by
  // expectedTargetEventId (silent no-op if a translator re-committed).
  | "target.cell.repin"

// ── Comment scope ─────────────────────────────────────────────────────────

/**
 * Discriminated union for where a comment is anchored. The `kind` field lets
 * the server projection and the read API handle all three variants without
 * any schema migration when new scopes are added.
 */
export type CommentScope =
  | { kind: "cell"; fileId: string; cellId: string }
  | { kind: "file"; fileId: string }
  | { kind: "project" }

/** Durable context for reproducing and evaluating one machine draft. */
export interface AiDraftProvenance {
  model: string
  provider: string
  promptVersion: string
  exampleIds: string[]
  /** Source/target of examples placed in the prompt (#946 reload). */
  exampleTexts?: Array<{ cellId: string; source: string; target: string }>
  generatedAt: number
  mode: "single" | "batch" | "paragraph" | "agent" | "read" | "align-styles"
  /** AQU-1656: the ai_interventions row holding this draft's prompt and raw
   *  output. A row is current while the cell's draft still carries its id. */
  interventionId?: string
  /** AQU-2398: set when the agent offered several wordings of this cell and a
   *  person chose this one — which option it was, out of how many. Absent on
   *  an ordinary single draft. */
  alternative?: { index: number; of: number }
  /** AQU-2628: set when the lane's orthography rewrote the model's output on
   *  its way to the cell — how many words the rules changed and how many
   *  approved exceptions protected a word from them. Absent when the project
   *  records no orthography, or when the draft was already in it. The model's
   *  own text stays readable through `interventionId`. */
  orthography?: { wordsConverted: number; exceptionsApplied: number }
  projectState: {
    sourceLanguage: string
    targetLanguage: string
    approvedExampleCount: number
    /** Source-token coverage of the examples actually placed in the prompt. */
    evidenceCoverage?: number
    /** Independent-example strength, normalized to 0–1. */
    evidenceWeight?: number
  }
}

// ── Per-kind payload shapes ───────────────────────────────────────────────

export interface OutboxEventPayloads {
  "source.cell.create": {
    cellId: string
    anchorCellId?: string | null
    value: string
    valueHtml?: string
    type?: string
    canonicalRef?: string
    metadata?: Record<string, unknown>
    startMs?: number
    endMs?: number
    // Timeline-segment-model (Scope A).
    medium?: string
    sequenceIndex?: number
    transcription?: string
    cameraState?: string
    /** Smart Extensions apiRev 7: an extension's file write (verified server-side). */
    tool_origin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
  }
  "source.cell.commit": {
    value?: string
    valueHtml?: string
    /** Aquilla Tools: an extension's source edit (verified server-side). */
    tool_origin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
    /** AQU-847 / AQU-646: corrected source text for a MEDIA section. An
     *  imported media cell's `value` is the import filename, so the user's
     *  edit lands here — the field `effectiveSourceText` (and therefore export
     *  and AI) reads. The stored `value` is left untouched; the chain head
     *  still advances, so targets go stale. */
    transcription?: string
  }
  "source.cell.delete": {
    /** Smart Extensions apiRev 7: an extension's file write (verified server-side). */
    tool_origin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
    /** Slice 13: the undo of "make rows from a recording" names the line's
     *  creating event, so its author may take it back below Maintainer. */
    undoOfEventId?: string
  }
  "source.cell.reorder": {
    anchorCellId: string | null
  }
  "source.cell.visibility.set": {
    /** true parks the cell (stamps hidden_at), false brings it back (NULL). */
    hidden: boolean
  }
  "source.cell.restore": {
    /** The removal to undo; absent = the cell's newest unrestored removal. */
    deleteEventId?: string
  }
  "source.cell.metadata.patch": {
    /** Payload contract version; 1 is the only one the server projects. */
    version: 1
    /** Shallow merge into `cells.metadata`. `{}` changes nothing. */
    metadata: Record<string, unknown>
    /** Protected source HTML, when it is being replaced too. */
    valueHtml?: string
    /** The default lane's target HTML. Its text, history, chain head and
     *  validation stay exactly as they were. */
    targetHtml?: string
    /** The same markup-only write for the lane named below, projected only
     *  while `editEventId` is still that translation's head. */
    targetMarkup?: { html: string; editEventId: string }
    /** The lane `targetMarkup` addresses. `''` is omitted from the wire. */
    targetLang?: string
    laneId?: string
  }

  "target.cell.create": {
    cellId: string
    anchorCellId?: string | null
    value: string
    valueHtml?: string
    type?: string
    startMs?: number
    endMs?: number
    /**
     * AQU-538: target-language lane this event addresses. Absent/'' = the
     * file's single configured target language (the default lane — every
     * pre-lane event). Part of the cells row key server-side, and of the
     * AD-2 chain slot for non-default lanes.
     */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  "target.cell.commit": {
    value: string
    valueHtml?: string
    /** AQU-538: target-language lane. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /**
     * AD-9 staleness pin: the source row's `event_id` as observed at commit
     * time. Null when no source counterpart exists (target-owned cell).
     */
    sourceEventId?: string | null
    /** AQU-2459 Phase B: 122-bit source content hash observed at commit time. */
    sourceContentHash?: string | null
    /**
     * AQU-2997: set by an import of an existing translation. The projection
     * records one validation by the importer on this commit, in the same
     * transaction (events/import-validation.ts). The perimeter strips it when
     * the importer may not validate on this project.
     */
    validatedOnImport?: true
    /**
     * AQU-177 / search-and-replace: when true, the cell-service projector
     * re-anchors prior validations to the new head rather than dropping them
     * (Q25 event-anchoring override). Only set by the replace-all path.
     */
    retain_validations?: boolean
    /**
     * AQU-177: audit metadata for replace operations. Records the find/replace
     * query strings for per-cell history display and audit log.
     */
    search_query?: string
    replace_string?: string
    /**
     * AQU-1391 / repetition provenance: the cell whose validation propagated
     * this text here. Present only on commits the auto-propagation path
     * emitted; the Undo that reverses them omits it, so a value carrying the
     * tag is always one the user did not type in this cell.
     */
    propagated_from_cell_id?: string
    /**
     * COMEANDSEE slice 2 (board 80 I) / pull provenance: the Subtitles file a
     * Dub line's "Pull linked text" (its Redo, "Pull again") pulled from, and
     * the exact text pulled. The server keeps `text` on the line
     * (`cells.pulled_text`, read back as `pulledText`); a commit of an empty
     * value (the pull's Undo) clears it; any other commit keeps it, which is
     * how "you edited it" is told from "the subtitle changed". An older server
     * ignores it.
     */
    pulled_from?: { fileId: string; text: string }
    /**
     * AQU-292 / AI provenance: when true, tags this commit as machine-drafted
     * (the `cell.commit.llm-accept` variant per AD-2). Set by the AI completion
     * path (useCompletion → commitCompletedCell). Human edits omit this field
     * entirely — the server projection uses its presence to track `ai_drafted`
     * on the cell row until a human edit or validation clears it.
     */
    ai_suggestion?: true
    /** Model, prompt, retrieval, and project-state snapshot for this draft. */
    ai_draft?: AiDraftProvenance
    /**
     * Translation-agent provenance: the agent_runs ledger row this commit
     * came from. Injected server-side at stage time (agent implementation
     * plan, emit-stage.ts) and preserved verbatim by the client Apply path
     * (src/lib/agent/apply.ts) so "undo run X" can find the run's events.
     */
    agent_run_id?: string
    /**
     * Compensating-undo provenance: set when this commit REVERSES an applied
     * agent draft (restores the pre-run value). Carries the undone run's id so
     * the ledger can count undos per run — deliberately NOT agent_run_id (an
     * undo restores human text and must not inflate a run's applied count) and
     * never paired with ai_suggestion. Emitted by src/lib/agent/undo.ts.
     */
    undo_of_agent_run_id?: string
    /**
     * AQU-186 / harmonization: when present, tags this commit as a harmonize
     * sweep event (`cell.commit.harmonize` variant per AD-2). The server uses
     * this to trigger the AD-14 endorsement-revocation cascade and the
     * harmonize-affected-validation comment thread. Only set by emitCellHarmonize.
     */
    /**
     * Aquilla Tools (prototype): the tool that made this write. Caller-declared;
     * the sync-worker verifies it against project_tool_versions and stamps the
     * trusted envelope into events.provenance (events/tool-provenance.ts).
     */
    tool_origin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
    /** Aquilla Tools: set on the compensating events "revert since T" emits. */
    revert_of_tool?: { toolId: string; sinceMs: number }
    harmonize_origin?: {
      /** Stable id of the built-in check or custom rule that drove the sweep. */
      rule_or_check_id: string
      /** How the replacement was computed. */
      proposal_kind: "cached-regex" | "batch-regex" | "per-cell"
      /** Optional id linking per-cell proposals back to a parent sweep session. */
      parent_proposal_id?: string
    }
  }
  "target.cell.delete": {
    /** AQU-538: target-language lane whose row is deleted. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  "target.cell.reorder": {
    anchorCellId: string | null
    /** AQU-538: target-language lane. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  "cell.validate": {
    /** The target.cell.commit / target.cell.create event being validated. */
    editEventId: string
    /**
     * Aquilla Tools (prototype): the tool that made this write. Caller-declared;
     * the sync-worker verifies it against project_tool_versions and stamps the
     * trusted envelope into events.provenance (events/tool-provenance.ts).
     */
    tool_origin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
    /**
     * AQU-538: lane of the target row being validated. Omitted on the wire for
     * the default lane (`''`). Validation is projected per lane so a cell can
     * be validated in one lane and unvalidated in another.
     */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  "cell.unvalidate": {
    editEventId: string
    /** Aquilla Tools: the tool that withdrew this validation (provenance, apiRev 2). */
    tool_origin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
    /** AQU-538: lane of the target row being unvalidated. Omitted for `''`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  // QA rule waivers. One row per (cell, rule, matchHash); DELETE-on-unwaive.
  "cell.waive": {
    ruleId: string
    /**
     * AQU-1740: finding hash — dismisses just the match whose text hashes to
     * this value. Omitted waives the rule across the whole cell (the only
     * shape that existed before AQU-1740; still emitted and still honoured).
     */
    matchHash?: string
    reason?: string
    /** AQU-1462: lane the member was working in. Omitted for the default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  "cell.unwaive": {
    ruleId: string
    /** AQU-1740: see `cell.waive`. Must match the waiver being lifted —
     *  omitting it lifts the rule-wide waiver, not the per-finding ones. */
    matchHash?: string
    /** AQU-1462: see `cell.waive`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  // Audio attachments. Bytes already live in R2 before these are emitted.
  "cell.audio.attach": {
    audioId: string
    /** Immutable legacy history: insert unselected; leave an existing take untouched. */
    historyOnly?: boolean
    /** Audited missing-row repair; retain the original attach's creation time. */
    restoreProjectionOf?: string
    /** AQU-2426 (review, Nov 9): adds what is known about a clip already on the
     *  line (its words) and chooses nothing; see the sync-worker's copy. */
    wordsOnly?: boolean
    url: string
    /** AQU-646: an OPEN string. `cell_audio.slot` is unconstrained TEXT, and an
     *  extra target-audio track addresses its takes by its own track id. The
     *  two well-known values are "recording" and "generatedVoice". */
    slot: string
    mimeType?: string
    voiceId?: string
    /** AQU-2698: the model that made this take's audio. Fill-only on the server. */
    voiceModel?: string
    referenceAudioId?: string
    durationMs?: number
    /** AQU-646 round 8: the take's permanent display name. */
    label?: string
    /** Non-destructive playback trim window into the clip, in ms. */
    trimStartMs?: number
    trimEndMs?: number
    timings?: { word: string; t0: number; t1: number; start: number; end: number; clip?: string }[]
    /** AQU-646: ASR transcript of the clip's trim window (media source segments
     *  only) — the server lands it on the source cell's `transcription`. */
    transcription?: string
    /** AQU-1462: lane the member was working in. Omitted when the clip is shared. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /** AQU-1565 follow-up: "source" marks the shared programme audio; absent is a dub. */
    role?: "dub" | "source"
    /** AQU-1767: born a piece of this take (a split take's cleaned copy). Fill-only. */
    pieceOf?: string
    /** Two-step transcription (0186): what ASR heard, before learned corrections. */
    asr?: { text: string; model: string }
    /** Provenance of an AI cleanup; new timings without it clear the mark. */
    transcriptAi?: { model: string; at: number; changes: number }
    /** AQU-2733: these timings are a person's own words (a transcript they
     *  corrected and saved). Absent on every other words write. */
    byPerson?: boolean
    /** AQU-2327: a version saved from the Station (or made by its Remove
     *  noise) — what changed and the lines (cell ids) it went on, which the
     *  Station's History reads back ("Version 2 saved: a part deleted, audio
     *  inserted · used on line 331"). History only: nothing is projected. */
    versionChanges?: VersionChanges
  }
  "cell.audio.select": {
    /** null: leave the slot with nothing selected (2026-09-28) — how a line
     *  with no imported source clip hands its recording slot over so its
     *  generated voice is the one that plays. */
    audioId: string | null
    /** Scopes the sibling-deselect only; it is never written onto the row, so
     *  select cannot move a clip between slots. Open string — see attach. */
    slot: string
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  "cell.audio.remove": {
    audioId: string
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  // AQU-646 round 8: rename a take — label only, never selection/trims.
  "cell.audio.rename": {
    audioId: string
    label: string | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * The clip's COMPLETE playback trim window — both ends always stated, null
   * meaning "back to the clip edge". Required-and-nullable rather than
   * optional: an absent field is exactly what made "no opinion" and "clear it"
   * indistinguishable, so a re-attach carrying word timings wiped the window a
   * take had just been given. Sets nothing else.
   */
  /**
   * AQU-2327: the clip's COMPLETE level settings — volume in dB, fades in ms —
   * all three always stated, null meaning none, for the reason the trim states
   * both ends. They never change the recording and keep the take's approvals.
   */
  "cell.audio.gain": {
    audioId: string
    gainDb: number | null
    fadeInMs: number | null
    fadeOutMs: number | null
    /** AQU-2668: the volume line (lib/audio/volume-line.ts); null/[] clears
     *  it, ABSENT keeps it (an older client's edit). With points, `gainDb`
     *  is their average, for copies that predate the line. */
    gainPoints?: GainPoint[] | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /** AQU-2664: the loudness this take is evened out to (null = not evened
   *  out), always stated. Its own stage BEFORE the take's volume and fades,
   *  which it never writes. */
  "cell.audio.even": {
    audioId: string
    evenTargetLufs: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  "cell.audio.trim": {
    audioId: string
    trimStartMs: number | null
    trimEndMs: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-646 stage 3: where THIS take sits against the line it performs, as an
   * offset in ms from the line's own start. May be negative (a take that leads
   * its line) and `0` is a real value.
   *
   * ITS OWN KIND, NEVER RIDING ATTACH. The anchor used to live on the CELL
   * (`cell.lane.retime`'s `targetOffsetMs` → `cells.metadata`), which was exact
   * while a line could hold one dub; with extra target tracks two takes share a
   * line and would share one anchor, so dragging one chip would move the other.
   * Absence has to keep meaning exactly one thing — "never placed by hand" —
   * which is why this cannot be a field on attach, where absence would also
   * mean "this attach had no opinion".
   *
   * `null` CLEARS the placement back to the line's start. Required-and-nullable
   * for the reason `cell.audio.trim` is: an optional field made "no opinion"
   * and "clear it" indistinguishable and cost every take its trim window once
   * already.
   */
  "cell.audio.place": {
    audioId: string
    /** Its place following the source. */
    targetOffsetMs: number | null
    /**
     * AQU-2267: its place following the recordings. Every move states both
     * (`emitCellAudioPlace` requires it); optional here because an event queued
     * before AQU-2267 has none, and the server reads that as null — one place
     * for both timings, as when it was queued.
     */
    recordingsOffsetMs?: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-1767: cut a dub piece in two at `atMs`, a position in the clip's OWN
   * audio (the trim window's domain). The server copies the piece into
   * `newAudioId` over the same bytes, windowed [atMs, old end], shortens the
   * original to [old start, atMs], and resets both halves' votes. A cut it
   * cannot make (too near an edge, not a dub, unknown length) changes nothing.
   */
  "cell.audio.cut": {
    audioId: string
    atMs: number
    newAudioId: string
    newLabel?: string
    firstLabel?: string
    /** AQU-2668: the volume line split at the cut (`splitLineAt`); absent =
     *  the first piece keeps the line and the new piece gets a copy. */
    firstGainPoints?: GainPoint[] | null
    secondGainPoints?: GainPoint[] | null
    /** Review N2: the line the halves were split from; they land only while
     *  the take still has it. */
    splitFromGainPoints?: readonly GainPoint[] | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-2492 (review, Nov 9): UNDO a cut, as one event. The server removes
   * `pieceAudioId` (the piece the cut made; it keeps its approvals, for a
   * Redo), gives `audioId` its whole window and, with `rename`, its old name
   * back, keeps the first piece's approvals with this undo, and gives the take
   * back the approvals it had before the cut. A Redo is a `cell.audio.cut`
   * naming the same `pieceAudioId` again. See sync-worker/src/events/types.ts.
   */
  "cell.audio.uncut": {
    audioId: string
    pieceAudioId: string
    trimStartMs: number | null
    trimEndMs: number | null
    rename?: { label: string | null }
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  // Duration backfill for takes that predate duration capture. The server
  // fills only a NULL duration_ms — never selection/url/slot/trims — so
  // measuring an arbitrary take can never change which take is active.
  "cell.audio.measure": {
    audioId: string
    /** AQU-2664: left out when not known (never 0). */
    durationMs?: number
    /** AQU-2664: the recording's loudness and true peak, both or neither,
     *  and the window of it they measured (to null = the end). */
    loudnessLufs?: number
    truePeakDb?: number
    loudnessFromMs?: number | null
    loudnessToMs?: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-490: one person's vote that this TAKE is good. Presence of the
   * validator row IS the vote, so there is nothing to carry but which take —
   * no editEventId equivalent, because a take has no chain.
   */
  "cell.audio.validate": {
    audioId: string
    /** AQU-1462: see `cell.audio.attach`. The vote itself stays shared. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /** AQU-2733: true when the recorder's app cast this vote for a fresh take
     *  (AQU-490), not a person's verdict on the words. Absent = a person's. */
    auto?: boolean
  }
  /**
   * Withdrawing a vote. `targetUsername` names WHOSE, for a maintainer
   * removing somebody else's; omitted means your own. The route gates a
   * foreign name on MAINTAINER, so an absent field is the safe spelling and
   * the one every ordinary caller uses.
   */
  "cell.audio.unvalidate": {
    audioId: string
    targetUsername?: string
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * Stage 4: link or unlink ONE subtitle cell and ONE audio cue. The subtitle
   * side rides the envelope (fileId/cellId), the cue rides the payload.
   *
   * `linked` is required and boolean — an unlink is a stated `false`, never an
   * absent field. Same rule as the trim window above, and for the same reason:
   * absence must never be the way something is expressed.
   */
  "cell.link.set": {
    kind: "text-audio"
    toFileId: string
    toCellId: string
    linked: boolean
    origin: "auto" | "manual"
    confidence: number | null
  }

  // ── Cell attachments (AQU-777; non-chain-mutating) ──────────────────────
  // Bytes are PUT to R2 before the event is emitted, exactly as
  // cell.audio.attach does it, so a projected row always points at an object
  // that exists. A failed emit after a successful PUT is cleaned up by the
  // client (see src/lib/attachments/attach-file.ts).
  "cell.attachment.add": {
    /** Client-generated uuidv7; the projection's key within the project. */
    attachmentId: string
    /** R2 object name inside the cell's file scope ("<attachmentId>.<ext>"). */
    objectName: string
    /** The user-visible file name, as picked. */
    name: string
    mimeType?: string
    sizeBytes?: number
  }
  "cell.attachment.remove": {
    attachmentId: string // soft-delete: stamps deleted_at
  }

  /**
   * Back-translation event. Non-chain-mutating (parentId omitted).
   * Emitted by the BT tab when a statistical or polished BT is saved.
   * The `targetEventId` pins the BT to the specific target commit it
   * describes — staleness is detected when `cells.event_id` ≠ `targetEventId`.
   */
  "cell.backtranslation.set": {
    btText: string
    btHtml?: string
    /** The target.cell.commit event_id this BT was generated from. */
    targetEventId: string
    /** True when the LLM polish pass has been applied. */
    polished: boolean
    /** AQU-1462: lane whose translation this back-translation describes. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  /**
   * AQU-1408 §1: the statistical gloss as a contributor corrected it.
   * Non-chain-mutating (parentId omitted). `targetEventId` pins the gloss to
   * the commit whose words it reads. No `polished` dimension — every row is a
   * human correction by construction. An empty `glossText` withdraws the
   * correction and restores the computed gloss.
   */
  "cell.gloss.set": {
    glossText: string
    /** The target.cell.commit event_id this gloss reads. */
    targetEventId: string
    /** Lane whose translation this gloss reads. */
    targetLang?: string
    /** The lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  "file.create": {
    name: string
    fileType: string
    sourceLanguage?: string
    targetLanguage?: string
    sourceTextDirection?: "ltr" | "rtl"
    targetTextDirection?: "ltr" | "rtl"
    /** Timeline-segment-model order lens: 'time' | 'sequence'. */
    orderedBy?: string
    corpusMarker?: string
  }
  // Rename a file's display label. Non-chain-mutating (parentId omitted).
  "file.rename": {
    name: string
  }
  // Set/clear the file's sidebar corpus group. Null clears it (Ungrouped).
  "file.corpus.set": {
    corpusMarker: string | null
  }
  // Smart Extensions apiRev 7: kind/tags/group/owner/meta (file-extension.ts).
  "file.extension.set": {
    extension: Record<string, unknown> | null
    tool_origin?: { origin: "tool"; toolId: string; version: number; codeHash: string; session?: string }
  }
  // AQU-1569: the file's hand-placed position within its corpus group, stored
  // in files.meta.sortIndex. Fractional (a midpoint between two neighbours);
  // null clears it, putting the file back under the automatic order.
  "file.reorder": {
    sortIndex: number | null
  }
  // Soft-delete a file (project_lead+). Stamps `files.deleted_at`; cells and
  // audio are retained (R2 wipe deferred). Non-chain-mutating (parentId omitted).
  "file.delete": Record<string, never>
  // Restore a soft-deleted file (project_lead+). Clears `files.deleted_at`.
  // All cells and audio remain intact. Non-chain-mutating (parentId omitted).
  "file.restore": Record<string, never>

  // AQU-2308: upsert one hand-set milestone by id. The covered cells are NOT
  // in the payload — only the two anchors are, and the navigator resolves the
  // run between them from the file's live cell order, so a cell inserted
  // inside the range is covered without a second write. Non-chain-mutating
  // (parentId omitted). Changing who may do this (`milestoneFloor`) is a
  // settings patch, not one of these events, so it does not rewrite a
  // milestone or mark a translation stale.
  "file.milestone.set": {
    milestoneId: string
    name: string
    startCellId: string
    endCellId: string
  }
  // AQU-2308: drop one hand-set milestone by id. Idempotent, so a retried
  // outbox entry never wedges behind a record that is already gone.
  "file.milestone.remove": {
    milestoneId: string
  }

  // ── Comments (non-chain-mutating) ────────────────────────────────────────
  "comment.create": {
    commentId: string // client-generated ulid
    scope: CommentScope
    body: string // markdown OK
    parentCommentId: string | null // null = top-level thread; non-null = reply
    // AQU-692: snapshot of the cell's target text at thread-creation time, for
    // the "Translation changed since this thread was created" badge. Only
    // meaningful on a root (parentCommentId === null); omit/null for replies and
    // for scopes with no target text. A missing value is an unknown baseline.
    createdForTranslated?: string | null
  }
  "comment.edit": {
    commentId: string
    body: string
  }
  "comment.delete": {
    commentId: string // soft-delete: sets body="" and deleted_at
  }
  "comment.resolve": {
    commentId: string // top-level only; server noops on a reply id
    resolved: boolean
  }

  // ── Terminology concepts (project-level, non-chain-mutating) ────────────
  "term.create": {
    conceptId: string // client-generated uuid; the projection's primary key
    sourceTerm: string
    renderings: TermRendering[]
    /** 'draft' = suggested, compiles to no rules; 'active' = enforced now. */
    status: "active" | "draft" | "deprecated"
    notes?: string
    caseSensitive?: boolean
    match?: TermMatchOptions
    /** AQU-1693: the Bible entity the concept names. */
    externalIds?: ConceptExternalIds
    /** How to say the source term. */
    pronunciation?: ConceptPronunciation
  }
  // Partial patch: only the keys present are written, so two people editing
  // different fields of one concept both survive. `renderings` is replaced
  // wholesale when present (a rendering has no stable id to merge on).
  "term.update": {
    conceptId: string
    sourceTerm?: string
    renderings?: TermRendering[]
    notes?: string
    caseSensitive?: boolean
    match?: TermMatchOptions
    /** AQU-1693: replaces the links wholesale; `{}` unlinks. */
    externalIds?: ConceptExternalIds
    /** Replaces the pronunciation wholesale; `{}` clears it. */
    pronunciation?: ConceptPronunciation
  }
  "term.delete": {
    conceptId: string // soft-delete: stamps deleted_at
  }
  "term.approve": {
    conceptId: string // draft -> active
  }
  "term.reject": {
    conceptId: string
    mode: "delete" | "deprecate"
  }

  // ── Assignments (project-level, non-chain-mutating) ──────────────────────
  "assignment.create": {
    assignmentId: string // client-generated uuidv7 — the assignment's stable key
    scopeKind: "books" | "chapters" | "cells"
    /** One entry per assigned unit; `chapter` present for 'chapters' (e.g.
     *  { fileId, chapter: "GEN 1" }), `cellIds` present for 'cells' (AQU-1628:
     *  exactly those source lines), fileId-only for 'books'. */
    scope: { fileId: string; chapter?: string; cellIds?: string[] }[]
    scopeLabel: string
    assigneeUserId: number
    deadline?: string | null
    note?: string | null
    /** AQU-1969: absent = 'translate', the only kind before this field. */
    kind?: "translate" | "validate"
  }
  "assignment.reassign": {
    assignmentId: string
    assigneeUserId: number
  }
  "assignment.unassign": {
    assignmentId: string
  }

  // AQU-438: Cast/character label assignment.
  // Non-chain-mutating: does NOT move cells.event_id, does NOT touch target text.
  // The projection writes castName into cells.metadata.cast_name on the source row.
  // AQU-439: extended with optional cameraState so an angle-embedded label
  // ("Mary Magdalene   (on)") can be split on import and both voice + angle
  // are persisted atomically in one event.
  "cast.assign": {
    /**
     * The cast/character name for the voice actor. Null clears the label.
     */
    castName: string | null
    /**
     * AQU-439: Optional camera-angle override. When present, the projection
     * also updates cells.camera_state. Omitted when no angle was supplied.
     */
    cameraState?: CameraState | null
    /**
     * AQU-646: the client's own line number for this row, from her character
     * sheet's `Line #` column. The projection merges it into cells.metadata as
     * { line_number: value } beside cast_name. Omitted when her sheet had no
     * such column.
     */
    lineNumber?: string | null
  }

  // AQU-2408: a hand-typed label on a cell — docs/decisions/0007. The
  // projection merges `cellLabel` into cells.metadata on the SOURCE row (the
  // key legacy Codex notebooks already carry); null removes it. Never
  // cast_name, never a voice.
  "cell.label.set": {
    /** The label to show on the cell. Null removes it. */
    label: string | null
  }

  // Timeline editor: retime a cell (move/stretch). cellId is on the envelope.
  "cell.retime": {
    startMs: number
    endMs: number
  }
  // AQU-646 round 6: per-LANE presentation timing (subtitle span / target-audio
  // start) merged into source-side metadata. number sets, null clears,
  // undefined = untouched. Absolute file ms, EXCEPT targetOffsetMs.
  "cell.lane.retime": {
    subtitleStartMs?: number | null
    subtitleEndMs?: number | null
    /** Round 8: dub anchor RELATIVE to the cell's own start. May be negative. */
    targetOffsetMs?: number | null
    /** Legacy absolute dub anchor. Still projected so historical events replay
     *  unchanged, but nothing writes it any more. */
    targetStartMs?: number | null
    /** AQU-2432 (Sam, Nov 9): an unrecorded line's ROOM following the
     *  recordings, in ms (≥ 0; 0 is "no room"), for the language `targetLang`
     *  names. Null clears it (its natural length). See lib/timeline/line-room. */
    recordingsRoomMs?: number | null
    /** AQU-1462: lane this presentation timing belongs to. Omitted when shared. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  // The file's audio timing mode (Original vs Free); null clears back to the
  // project-level default. Maintainer floor — structural, like the setting
  // it replaces in Project Settings.
  "file.timing.set": {
    timingMode: "dubbing" | "audioFirst" | null
  }
  // COMEANDSEE slice 2 (Q84): what this file delivers when it has a choice of
  // its own (a Dub: Audio until a lead switches it). Null clears it.
  "file.delivers.set": {
    delivers: "text" | "audio" | "text_and_audio" | null
  }
  // The other files this file shows beside its own lines as read-only rows,
  // the whole list in the order they were added; [] removes them all.
  "file.references.set": {
    references: string[]
  }
  // The file's recorded timebase correction; null removes it (Undo).
  "file.timebase.set": {
    timebase: { fromFps?: string; toFps?: string; scale: number } | null
  }
  // Stage 1: ONE track's presentation delta, merged per-field into
  // files.meta.trackOverrides[trackId]. `patch: null` deletes the entry —
  // dropping a user-added track, or resetting a default back to pure
  // defaults. Inside a patch, null means "clear THAT override" and an absent
  // key means "leave it alone"; `kind` has no null form because a track's
  // kind is its identity. The patch is FLAT on purpose — the projection
  // strips nulls recursively. Maintainer floor.
  //
  // The kind union is spelled out here rather than imported from
  // @/lib/timeline/tracks: this module is the wire mirror of
  // sync-worker/src/events/types.ts and stays free of app imports, so drift
  // shows up against the server, not against a local re-export.
  //
  // Stage 2 adds the two ADDED kinds ("folder" / "audio"), plus `color` (a
  // palette id, never colour values) and `sourceTrackId` (which track's cells
  // an added track lines up with, set once at creation). Both new fields have a
  // null form — clearing a colour is how you go back to the default pair.
  "file.track.set": {
    trackId: string
    patch: {
      kind?: "source-subtitles" | "source-audio" | "target-subtitles" | "target-audio" | "folder" | "audio"
      name?: string | null
      order?: number | null
      groupId?: string | null
      color?: string | null
      sourceTrackId?: string | null
      /** AQU-2252: false makes an added track a layer; null clears it. */
      setsLineLengths?: boolean | null
      /** AQU-2664: the track's volume, dB (−150…+6), or "-inf" for silence;
     *  null clears it to 0 dB. */
      volumeDb?: number | "-inf" | null
    } | null
  }
  // Timeline editor: set/clear a file's core video URL (timeline preview).
  "file.video.set": {
    coreMediaUrl: string | null
  }

  // AQU-478: repin ("accept upstream change as-is"). cellId rides on the
  // envelope. See sync-worker/src/events/types.ts for the full contract.
  "target.cell.repin": {
    /** The (now-current) source row's event_id to pin the target to. */
    sourceEventId: string
    /** AQU-2459 Phase B: the (now-current) source unit's 122-bit content hash. */
    sourceContentHash?: string | null
    /** The target row's event_id as observed when the reviewer opened the
     *  review panel — the server no-ops if the head has since moved. */
    expectedTargetEventId: string
    /** AQU-1902: the lane of the repinned target row. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1902: the lane row's id. Must match `targetLang`. */
    laneId?: string
  }
}

export type OutboxPayloadFor<K extends OutboxEventKind> = OutboxEventPayloads[K]

// ── Event envelope ────────────────────────────────────────────────────────

/**
 * Wire-format raw event. Mirrors `RawEvent<K>` on the server.
 *
 * Genesis-kind events (`source.cell.create`, `target.cell.create`,
 * `file.create`) have `parentId = null`. All other cell-mutating kinds carry
 * the chain-head event id of the row they're modifying.
 */
export interface OutboxRawEvent<K extends OutboxEventKind = OutboxEventKind> {
  /** Client-generated UUIDv7. The events INSERT is idempotent on this. */
  id: string
  /** Bump when an existing payload's shape changes. */
  schemaVersion: number
  kind: K
  projectId: string
  /** Omitted for project-scope events. */
  fileId?: string
  /** Omitted for file-scope events. */
  cellId?: string
  /**
   * AD-2 parent-chain pointer. null only on genesis events
   * (`*.create` and `file.create`). Server's projection guard reads this.
   */
  parentId?: string | null
  /** Username; server validates against the JWT claim. */
  author: string
  payload: OutboxPayloadFor<K>
  /** Wallclock at emit. Server canonical ordering is `serverSeq`. */
  clientTs: number
}

/** Schema version that ships with Phase 2c-α. Bump on payload changes. */
export const OUTBOX_SCHEMA_VERSION = 1

// ── Legacy Cqrs* aliases (moved from the now-deleted cqrs-types.ts shim) ──
// These names predate the AD-2 OutboxRawEvent grammar. Callers still using
// them are correct; no rename is required. Do not add new callers — prefer
// the Outbox* names in new code.
export type CqrsEventKind = OutboxEventKind
export type CqrsEventPayloads = OutboxEventPayloads
export type CqrsPayloadFor<K extends OutboxEventKind> = OutboxPayloadFor<K>
export type CqrsRawEvent<K extends OutboxEventKind = OutboxEventKind> = OutboxRawEvent<K>
export const CQRS_SCHEMA_VERSION = OUTBOX_SCHEMA_VERSION

// ── Type guards ───────────────────────────────────────────────────────────

const CHAIN_MUTATING_KINDS: ReadonlySet<OutboxEventKind> = new Set<OutboxEventKind>([
  "source.cell.create",
  "source.cell.commit",
  "source.cell.delete",
  "source.cell.reorder",
  "target.cell.create",
  "target.cell.commit",
  "target.cell.delete",
  "target.cell.reorder",
])

const GENESIS_KINDS: ReadonlySet<OutboxEventKind> = new Set<OutboxEventKind>([
  "source.cell.create",
  "target.cell.create",
  "file.create",
])

/**
 * True iff the event kind advances `cells.event_id` (the chain head). Used
 * by the reconciler to know which `event.applied` frames invalidate cell
 * projections and by validation gates to know which kinds carry `parentId`.
 */
export function isChainMutatingKind(kind: OutboxEventKind): boolean {
  return CHAIN_MUTATING_KINDS.has(kind)
}

/** True iff the event kind is a genesis event (parentId must be null). */
export function isGenesisKind(kind: OutboxEventKind): boolean {
  return GENESIS_KINDS.has(kind)
}

/** AQU-2327: what a version saved from the Station changed, for its History row. */
export interface VersionChanges {
  /** Each kind once, in the order they happened. */
  kinds: Array<"deleted" | "inserted" | "noise">
  /** The lines (cell ids) the version went on. */
  usedOn: string[]
  /** Saved over the take (Station "Save"): the take it replaced was removed in
   *  the same step, and keeps its name. Absent: saved as a new version. */
  over?: boolean
}

export const ELEVATION_HOLD_REASON = "waiting for admin verification"
