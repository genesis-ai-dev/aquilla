// Event envelope + per-kind payload types for the AD-2 / AD-9 event log.
//
// Cell-level event kinds carry a `source.` or `target.` prefix so role-policy
// can gate on the kind alone (`source.*` requires admin / import-bot; `target.*`
// requires contributor+). Source-vs-target on the same `cell_id` are
// independent chains because they live in separate files (`file_id` differs);
// pairing across the two chains is implicit via the shared `cell_id`.
//
// Every event carries `parent_id` — the prior winning event on this cell's
// `(project_id, file_id, cell_id)` chain. NULL only for genesis events
// (`source.cell.create` / `target.cell.create`). The projection's first-child-
// of-parent rule (AD-2) reads this column to decide whether to advance the
// `cells.event_id` head or leave the event as a stale sibling in history.
//
// Adding a new EventKind requires:
//   1. A row in EventPayloads.
//   2. A REQUIRED_ROLE entry in role-policy.ts.
//   3. A dispatch.ts case.
//   4. (If it mutates the projection) a handler in handlers/.
// TypeScript's exhaustiveness check enforces (1)–(3).

/** Mirrors `RenderingStatus` in src/lib/terminology/types.ts. */
export type TermRenderingStatusPayload = 'preferred' | 'admitted' | 'forbidden'

/** Mirrors `TermRendering` in src/lib/terminology/types.ts. */
export interface TermRenderingPayload {
  rendering: string
  status: TermRenderingStatusPayload
  /** `lanes.id`. Absent means the project's `legacy_tag === ''` lane. */
  laneId?: string
}

/** Mirrors `Concept['status']` in src/lib/terminology/types.ts. */
export type ConceptStatusPayload = 'active' | 'draft' | 'deprecated'

/** Mirrors `TermMatchOptions` in src/lib/terminology/types.ts. */
export interface TermMatchOptionsPayload {
  foldMarks?: boolean
  affixes?: boolean
  forms?: string[]
  excludedForms?: string[]
}

/** Mirrors `ConceptPronunciation` in src/lib/terminology/model.ts. */
export interface ConceptPronunciationPayload {
  phonetic?: string
  audioId?: string
}

/** Mirrors `ConceptExternalIds` in src/lib/terminology/model.ts (AQU-1693). */
export interface ConceptExternalIdsPayload {
  acai?: string
}

export type EventKind =
  // Source-side cell events (importer / admin only).
  | 'source.cell.create'
  | 'source.cell.commit'
  | 'source.cell.delete'
  | 'source.cell.reorder'
  // Versioned, metadata-only backfill. Does not advance the source text chain.
  | 'source.cell.metadata.patch'
  // Anchor-only repair (migration reconciliation, AQU-931). Non-chain-mutating —
  // moves ONLY cells.anchor_cell_id on the source row; never advances
  // cells.event_id (the AD-9 staleness comparison depends on the source head
  // moving only when content changes) and replays unconditionally on rebuild.
  | 'source.cell.reanchor'
  // AQU-1422: park (or un-park) one cell. Non-chain-mutating and reversible —
  // moves ONLY cells.hidden_at on the shared source row. Deliberately NOT a
  // reuse of source.cell.delete, which hard-deletes the projection row: the
  // whole point is that the source text, every lane's translation, recordings,
  // comments and validations survive and come back on show. Hiding is per CELL,
  // not per lane, which is why one source-side kind covers every language.
  | 'source.cell.visibility.set'
  // AQU-1767 phase 2: put back a cell a `source.cell.delete` removed — its
  // rows, translations, validations, takes, links and comments — from the
  // archive that delete's projection wrote. Non-chain-mutating (the row does
  // not exist, so there is no head to extend); the undo of "Remove row".
  | 'source.cell.restore'
  // Target-side cell events (translator).
  | 'target.cell.create'
  | 'target.cell.commit'
  | 'target.cell.delete'
  | 'target.cell.reorder'
  // Validation (reviewer-level).
  | 'cell.validate'
  | 'cell.unvalidate'
  // QA rule waivers (contributor-level). Non-chain-mutating — they record a
  // per-(cell, rule) dismissal of a QA infraction; they don't move cells.event_id.
  | 'cell.waive'
  | 'cell.unwaive'
  // Cell audio attachments (contributor-level). Metadata only; bytes in R2.
  // Non-chain-mutating — they don't move cells.event_id.
  | 'cell.audio.attach'
  | 'cell.audio.select'
  | 'cell.audio.remove'
  | 'cell.audio.rename'
  // Set a clip's playback trim window. Its own event because `attach` USED to
  // own the trim columns, and every re-attach that wasn't about trimming (word
  // timings, a duration heal) wiped them: "no opinion" and "cleared" were both
  // expressed as an absent field. See the payload doc below.
  | 'cell.audio.trim'
  // AQU-2327: a take's volume and fades — data on the clip, like the trim.
  | 'cell.audio.gain'
  // AQU-2664: the loudness a take is evened out to — its OWN stage, before
  // the take's volume and fades; it never writes them.
  | 'cell.audio.even'
  | 'cell.audio.place'
  // AQU-1767: cut one dub piece in two at a point in its own audio. Both
  // pieces share the bytes, stay on the same row, and start unvalidated.
  | 'cell.audio.cut'
  // AQU-2492: undo a cut — join the two pieces back into the take, and give
  // it back the approvals it had before the cut. See the payload doc below.
  | 'cell.audio.uncut'
  // Backfill a measured duration onto a take that predates duration capture.
  // Fills only a NULL duration_ms — never selects, never touches url/slot/
  // trims (a re-attach would re-select the clip and plain-assign trims).
  | 'cell.audio.measure'
  // Audio validation (reviewer-level). Non-chain-mutating — approves/withdraws
  // approval of a cell's selected clip; does not move cells.event_id. Distinct
  // from cell.validate, which is text-side (cells.validated / cell_validators).
  | 'cell.audio.validate'
  | 'cell.audio.unvalidate'
  // File lifecycle.
  | 'file.create'
  // File label rename (contributor-level). Non-chain-mutating — updates the
  // file's display name on the existing row; does not move cells.event_id.
  | 'file.rename'
  // Soft-delete a file (project_lead+). Non-chain-mutating — stamps
  // `files.deleted_at`; cells and audio are retained. R2 wipe is deferred.
  | 'file.delete'
  // Restore a soft-deleted file (project_lead+). Non-chain-mutating — clears
  // `files.deleted_at`. Cells and audio remain intact throughout.
  | 'file.restore'
  | 'file.revision'
  // Comments (non-chain-mutating; contributor-level).
  | 'comment.create'
  | 'comment.edit'
  | 'comment.delete'
  | 'comment.resolve'
  // Terminology concepts (non-chain-mutating; project-level).
  //
  // Concepts USED to live in the project_settings JSON blob, where every add
  // PATCHed the whole `terminology` array rebuilt from the writer's stale
  // snapshot — two people adding terms in the same minute silently destroyed
  // each other's entries (observed live, 2026-09-04 demo: five attendees added
  // terms, one survived). On the event log each write names ONE concept, so a
  // concurrent add can no longer overwrite an array it never read.
  //
  // Project-level like `assignment.*`: the envelope carries `__project__` as
  // fileId for auth/routing, and the concept id rides the payload.
  | 'term.create'
  | 'term.update'
  | 'term.delete'
  // Review-queue transitions. Separate kinds (rather than a `term.update` with
  // a status field) so the audit log distinguishes "someone edited this term"
  // from "someone approved it" — the approval trail is the point.
  | 'term.approve'
  | 'term.reject'
  // Back-translations (non-chain-mutating; contributor-level).
  // Does NOT move cells.event_id; does NOT affect validations or endorsements.
  | 'cell.backtranslation.set'
  // AQU-1408 §1: a hand-corrected statistical gloss. Its own kind rather than
  // a flag on the BT event because the two are different readings of the same
  // commit and must both be addressable — see db/postgres/migrations/0184_cell_glosses.sql.
  | 'cell.gloss.set'
  // Assignments (project-level, non-chain-mutating; project-lead+). Carry a
  // fileId on the envelope for auth/routing like comments, but their scope is
  // project-level — resolved into assignment_cells from the payload.
  | 'assignment.create'
  | 'assignment.reassign'
  | 'assignment.unassign'
  // AD-9 source-link lifecycle. Non-chain-mutating; project-level. Emitted by
  // auth-worker on link-source and detach-source. The payload carries
  // `sourceProjectId` (non-null = link established; null = link cleared /
  // detached). sync-worker receives this via the shared events table and uses
  // it to invalidate any cached upstream-resolution in the stale-source route.
  | 'project.link-source'
  // AQU-438: Cast/character label assignment. Non-chain-mutating (does NOT move
  // cells.event_id). Writes cast_name into cells.metadata JSONB without touching
  // target text. Contributor-level — a PM/project-lead labels cells for voice actors.
  | 'cast.assign'
  // AQU-2408: a hand-typed label on a cell. Non-chain-mutating (does NOT move
  // cells.event_id). Writes `cellLabel` into the SOURCE row's metadata JSONB
  // without touching text. Metadata, never a speaker or a voice — see
  // docs/decisions/0007-cell-labels-are-metadata-never-cast.md.
  | 'cell.label.set'
  // Timeline editor: retime a cell (move/stretch). Non-chain-mutating — updates
  // start_ms/end_ms on both the source and target rows without moving cells.event_id.
  | 'cell.retime'
  | 'cell.lane.retime'
  // Timeline editor: set/clear a file's core video URL (timeline preview master
  // clock), stored in files.meta JSON. Non-chain-mutating; file-level.
  | 'file.video.set'
  // Pre-merge round: the file's audio timing mode (Original vs Free), stored
  // in files.meta JSON. A FILE-level distinction — the video link it interacts
  // with is per-file too. Non-chain-mutating; maintainer floor (structural,
  // same clearance as project settings).
  | 'file.timing.set'
  // A file's own Delivers, over its language's (question 276, Sam, Dec 10),
  // stored in files.meta JSON. Non-chain-mutating; project lead floor, like the
  // language's Delivers choice and the file's timing.
  | 'file.delivers.set'
  // The other files of the project this file shows beside its own lines, as
  // read-only reference rows (References panel, "Add a reference"), stored in
  // files.meta JSON as the whole list. One-way; the import-made anchor
  // (anchorFileId) is separate. Non-chain-mutating; project lead floor.
  | 'file.references.set'
  // The timebase correction a file's line times carry (Sam, Dec 11): the
  // 24-against-23.976 fix "Import an audio VTT" recorded at import, now also
  // made when a file is linked with a reference. Stored at
  // files.meta.aquillaImport.audioVtt.timebase, the same place the import
  // wrote it; null removes it (Undo). Non-chain-mutating; the floor of a line
  // retime, raised with it while the timings are locked (timing-authority).
  | 'file.timebase.set'
  // Sidebar folder / corpus group for a file, stored in files.meta JSON.
  // Non-chain-mutating; contributor-level — same class as file.rename (label
  // cleanup), not track structure. Null clears the file back to Ungrouped.
  | 'file.corpus.set'
  | 'file.extension.set'
  // AQU-1569: the file's hand-placed position within its sidebar group,
  // stored in files.meta JSON. Non-chain-mutating; project-lead floor — it
  // relayouts the sidebar for every member, the file.video.set rationale.
  // Null clears it back to the automatic name-derived order.
  | 'file.reorder'
  // Stage 1 (first-class timeline tracks): one track's presentation overrides
  // — rename, reorder, group, or the whole record of a user-added track —
  // stored in files.meta JSON under `trackOverrides`. Non-chain-mutating;
  // maintainer floor (track structure is file structure).
  //
  // DORMANT on arrival: the write path ships complete and tested, but nothing
  // emits this kind until stage 3 puts renaming and adding tracks in the UI.
  // Shipping the pipeline first means stage 3 is a UI change, not a migration.
  | 'file.track.set'
  // AQU-2308: a hand-set milestone — a named start->end range of cells in one
  // file — upserted by id, and removed by id. File-scoped and
  // NON-CHAIN-MUTATING by construction: no parentId, and the projection
  // touches only `file_milestones`, never a cell row. That is what makes
  // setting a division cost nothing: no lane's translation goes stale, no
  // cell's head advances, no source-changed marker appears anywhere.
  //
  // Maintainer floor, for the file.track.set reason rather than the
  // file.rename one: a division relayouts the navigator for every
  // collaborator who opens the file.
  | 'file.milestone.set'
  | 'file.milestone.remove'
  // Stage 4: one edge between a SUBTITLE cell and an AUDIO CUE, the two cue
  // lists an episode ships with. Many-to-many — a sentence the subtitles keep
  // whole may be performed as two heard lines, and one heard line may cover
  // several subtitle rows — so clusters are whatever the edges connect and
  // there is no group object. Non-chain-mutating; contributor-level.
  //
  // Written in bulk ONCE by the auto-linker at audio-VTT import, and after
  // that only by hand. Deliberately never recomputed: recomputing would
  // silently undo every manual correction on the next import.
  | 'cell.link.set'
  // AQU-777: per-cell file attachments (screenshots / reference images).
  // Non-chain-mutating; contributor-level. The bytes are PUT to R2 (see
  // sync-worker/src/cell-attachments.ts) BEFORE the event is emitted, so a
  // projected row always points at an object that exists.
  | 'cell.attachment.add'
  | 'cell.attachment.remove'
  // AQU-476: live source links — mirror engine. Server-emitted only (the
  // mirror sync engine in link-sync.ts; never a client outbox kind). Mirror
  // events replicate an ordering the UPSTREAM already arbitrated, so they
  // carry parentId: null and are EXEMPT from CHAIN_MUTATING_KINDS / the
  // chain-claims gate (see event-projection.ts) — applied instead behind a
  // monotonic `payload.upstream.seq > cells.upstream_seq` guard in the
  // projection SQL itself. See the linked-projects design spec §4.
  | 'source.cell.mirror'
  // Downstream `files` row for an upstream file created post-seed. Same
  // server-only, non-chain-mutating status as source.cell.mirror.
  | 'file.mirror'
  // Audit-trail record of a non-empty mirror batch (an empty fold advances
  // `projects.source_link_cursor` directly with no event). No cells
  // projection — purely a history record for the review panel (AQU-478).
  | 'link.cursor.advance'
  // AQU-478: "accept upstream change as-is" — reviewer(300)+ asserts a
  // translation still stands against the new source. Non-chain-mutating:
  // the chain head does NOT move, so validations/endorsements survive
  // (deliberate — spec §7). Guarded: the projection only applies when the
  // target row's CURRENT event_id still equals `expectedTargetEventId`, so
  // a translator's concurrent re-commit makes this a no-op instead of
  // clobbering a fresher pin (the route reports skips for bulk repin).
  | 'target.cell.repin'

// ── Comment scope ─────────────────────────────────────────────────────────

/**
 * Discriminated union for where a comment is anchored. Adding a new variant
 * (e.g. {kind:"project"}) requires no grammar migration — just a new union
 * member here and a corresponding branch in the projector.
 */
export type CommentScope =
  | { kind: 'cell'; fileId: string; cellId: string }
  | { kind: 'file'; fileId: string }
  | { kind: 'project' }

export interface AiDraftProvenance {
  model: string
  provider: string
  promptVersion: string
  exampleIds: string[]
  /** Source/target of examples placed in the prompt (#946 reload). */
  exampleTexts?: Array<{ cellId: string; source: string; target: string }>
  generatedAt: number
  mode: 'single' | 'batch' | 'paragraph' | 'agent' | 'read' | 'align-styles'
  projectState: {
    sourceLanguage: string
    targetLanguage: string
    approvedExampleCount: number
    evidenceCoverage?: number
    evidenceWeight?: number
  }
  /**
   * AQU-2628 / AQU-2642: set when the lane's orthography rewrote a drafted
   * cell on its way to the changeset — how many words the rules changed and
   * how many approved exceptions protected a word from them. Absent when the
   * project records no orthography, or the draft was already written in it.
   * Mirrors the field the app path stamps (src/lib/sync/outbox-types.ts).
   */
  orthography?: { wordsConverted: number; exceptionsApplied: number }
}

/** AQU-1673: where an imported proposal's text came from. Stamped on the
 *  `target.cell.commit` a staged import compiles to (see `imported_origin`). */
export interface ImportedOriginProvenance {
  /** Display name of the uploaded file the value was read out of. */
  fileName: string
  /** Epoch ms at which the import was staged. */
  importedAt: number
}

/** Longest `fileName` accepted on import provenance. Generous enough for real
 *  upload names, bounded so provenance can never carry a payload. */
export const IMPORTED_ORIGIN_FILENAME_MAX = 256

// Payload shape per event kind. Using an interface (not Record) so that
// EventPayloads[K] gives type-safe lookups without `as` casts.
export interface EventPayloads {
  // ── Source-side ────────────────────────────────────────────────────────
  'source.cell.create': {
    cellId: string
    anchorCellId?: string | null
    value: string
    valueHtml?: string
    type?: string
    canonicalRef?: string
    metadata?: Record<string, unknown>
    startMs?: number
    endMs?: number
    // Timeline-segment-model (Scope A) — set at create, not overwritten later.
    medium?: string
    sequenceIndex?: number
    transcription?: string
    cameraState?: string
  }
  'source.cell.commit': {
    value?: string
    valueHtml?: string
    /** Aquilla Tools: an extension's source edit (verified server-side). */
    tool_origin?: { origin: 'tool'; toolId: string; version: number; codeHash: string }
    /** AQU-847 / AQU-646: corrected source text for a MEDIA section. An
     *  imported media cell's `value` is the import filename, so the user's
     *  edit lands here — the field `effectiveSourceText` (and therefore export
     *  and AI) reads. The stored `value` is left untouched; the chain head
     *  still advances, so targets go stale. */
    transcription?: string
  }
  'source.cell.delete': {
    /** Slice 13: the undo of "make rows from a recording" names the line's
     *  creating event (recording-line-authority.ts). */
    undoOfEventId?: string
  }
  'source.cell.reorder': {
    anchorCellId: string | null
  }
  'source.cell.reanchor': {
    /** The cell this cell should follow; null re-heads it (anchor chain start). */
    anchorCellId: string | null
  }
  'source.cell.metadata.patch': {
    /** Payload contract version; v1 is the only supported patch shape. */
    version: 1
    /** Shallow JSON merge into cells.metadata. Existing unrelated keys survive. */
    metadata: Record<string, unknown>
    /** Optional canonical protected source HTML produced by the v2 upgrader. */
    valueHtml?: string
    /** Optional canonical current target HTML; text/history stay untouched. */
    targetHtml?: string
    /**
     * The same markup-only write for ONE lane, pinned to the translation it was
     * built from: it lands only while `editEventId` is still the target's head,
     * so markup worked out from an older reading never covers a newer edit.
     * The lane is `laneId` / `targetLang` below. A separate field from
     * `targetHtml` on purpose: a server that does not know it writes nothing,
     * where a lane beside `targetHtml` would be ignored and the default lane
     * overwritten.
     */
    targetMarkup?: { html: string; editEventId: string }
    /** The lane `targetMarkup` addresses, as on `target.cell.commit`. */
    targetLang?: string
    laneId?: string
  }
  'source.cell.visibility.set': {
    /** true parks the cell (stamps hidden_at), false brings it back (NULL). */
    hidden: boolean
  }
  /**
   * AQU-1767 phase 2: undo a removal. Restores the cell from
   * `removed_cell_archive` — the state the removal took, as it was — and only
   * while no live source row exists for it. `deleteEventId` names the removal
   * to undo; absent, the cell's newest unrestored removal is used (a removal
   * the outbox had to re-send under a new id is still found).
   *
   * Takes, links and comments come back only where the removal itself took
   * them and nobody has changed them since. The removal's chain claim is
   * released, so the restored cell's head can move again.
   */
  'source.cell.restore': {
    deleteEventId?: string
  }

  // ── Target-side ────────────────────────────────────────────────────────
  //
  // AQU-538 lanes: every target-side chain-mutating payload MAY carry
  // `targetLang` — the target-language lane this event addresses. Absent or
  // '' = the file's single configured target language (the legacy/default
  // lane; every pre-lane event). The lane is part of the cells row key
  // (PRIMARY KEY …, side, target_lang) AND of the AD-2 chain slot for
  // non-default lanes (see chain-claims.ts laneQualifiedParentKey): two
  // lanes' first commits both chain on the same source head and must not
  // compete for one slot. Source-side rows/events never carry a lane.
  //
  // AQU-1612: a payload that names a lane MAY also carry `laneId`, the lane
  // row's globally unique id. Writers stamp both — `targetLang` is a frozen
  // event key that replay, the row key and the chain slot are still built
  // from, so it never goes away. One resolver reads them
  // (src/lib/lanes/event-lane.ts): the id wins where the lane rows are in
  // hand, the tag is the fallback, and an event whose two forms name
  // different lanes is REFUSED at the perimeter rather than arbitrated twice.
  'target.cell.create': {
    cellId: string
    anchorCellId?: string | null
    value: string
    valueHtml?: string
    type?: string
    startMs?: number
    endMs?: number
    // Timeline-segment-model (Scope A) — set at create, not overwritten later.
    medium?: string
    sequenceIndex?: number
    transcription?: string
    cameraState?: string
    /** AQU-538: target-language lane. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  'target.cell.commit': {
    value: string
    valueHtml?: string
    /** AQU-538: target-language lane. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /**
     * UUIDv7 of the source row's `event_id` as observed by the editor at
     * commit time. Stored on `cells.source_event_id` and used for AD-9
     * staleness derivation (`source.event_id != target.source_event_id`).
     * Null for target-owned cells with no source counterpart.
     */
    sourceEventId?: string | null
    /**
     * AQU-2459 Phase B: 122-bit content hash (`contentHashOf`) of the source
     * unit observed at commit time. Stored on `cells.source_content_hash` so
     * staleness works directly against virtual manifests (including revert-to-fresh).
     */
    sourceContentHash?: string | null
    /**
     * AQU-2997: set by an import of an existing translation. The projection
     * records one validation by the importer on this commit, in the same
     * transaction (events/import-validation.ts). The perimeter strips it when
     * the importer may not validate on this project.
     */
    validatedOnImport?: true
    /**
     * AQU-292 / AI provenance: when true, tags this commit as machine-drafted
     * (the `cell.commit.llm-accept` variant per AD-2). Set by the AI completion
     * path (useCompletion → commitCompletedCell). Human edits omit this field
     * entirely — the projection tracks `cells.ai_drafted` until a human edit
     * or validation clears it. Forward-only: historical commits without this
     * field are treated as human-authored (ai_drafted = 0).
     */
    ai_suggestion?: true
    /** Reproducibility and effort-analysis context for the original draft. */
    ai_draft?: AiDraftProvenance
    /**
     * Translation agent provenance: id of the agent_runs row whose staged
     * proposal produced this commit (always paired with ai_suggestion). Links
     * the event to the run ledger for observability and compensating-event
     * rollback. Absent on human edits and plain AI completions.
     */
    agent_run_id?: string
    /**
     * Compensating-undo provenance: set when this commit reverses an applied
     * agent draft (restores the pre-run value). Carries the undone run's id
     * for ledger rollups; never paired with ai_suggestion (the restored text
     * is human-authored). Written by the client undo path (src/lib/agent/undo.ts).
     */
    undo_of_agent_run_id?: string
    /**
     * AQU-1391 / repetition provenance: the cell whose validation propagated
     * this text to a repeated source segment. Stored verbatim and read back by
     * the client's history view; the perimeter neither requires nor enforces
     * it — propagation is an ordinary target commit that already passed the
     * contributor floor, and the tag only records where the text came from.
     */
    propagated_from_cell_id?: string
    /**
     * COMEANDSEE slice 2 (board 80 I) / pull provenance: set on the commits a
     * Dub's "Pull linked text" (and its Redo, and "Pull again") emits — the
     * Subtitles file pulled from and the exact text pulled. The projection
     * keeps `text` in `cells.pulled_text` (migration 0221); a commit whose
     * value is empty after trim clears it, and any other commit leaves it as
     * it was. Not enforced by the perimeter: a pull is an ordinary target
     * commit that already passed the contributor floor.
     */
    pulled_from?: { fileId: string; text: string }
    /**
     * AQU-186 / harmonization: when present, tags this commit as a harmonize
     * sweep event (cell.commit.harmonize variant per AD-2). The route layer
     * uses this field to enforce harmonize_min_role and to trigger the AD-14
     * endorsement-revocation cascade. Only set by the harmonize sweep path.
     */
    /**
     * Aquilla Tools (prototype): the tool that made this write. Caller-declared;
     * the sync-worker verifies it against project_tool_versions and stamps the
     * trusted envelope into events.provenance (events/tool-provenance.ts).
     */
    tool_origin?: { origin: 'tool'; toolId: string; version: number; codeHash: string }
    /** Aquilla Tools: set on the compensating events "revert since T" emits. */
    revert_of_tool?: { toolId: string; sinceMs: number }
    /**
     * AQU-1673 / import provenance: set when this commit came from a
     * translation set the user brought in as PROPOSALS (through the changeset
     * approval gate) instead of the direct-commit importer. It records WHERE
     * the text came from so a reviewer can tell an imported proposal from an
     * AI draft (which carries `ai_suggestion` + `ai_draft`) and from a
     * hand-typed edit (which carries neither).
     *
     * Deliberately NOT paired with `ai_suggestion`: imported text is somebody
     * else's human translation, so the cell must not read back as an AI draft.
     * Purely descriptive — it gates nothing and shifts no role floor, which is
     * why (unlike `ai_draft`) the caller may set it.
     */
    imported_origin?: ImportedOriginProvenance
    /** Server-minted by the Agent API's SplitCell: an agent moved these words,
     *  but a person wrote or approved them. Ignored without the server's agent
     *  provenance stamp (external/event-origin.ts `carriesHumanText`). */
    human_text?: true
    harmonize_origin?: {
      /** Stable id of the built-in check or custom rule that drove the sweep. */
      rule_or_check_id: string
      /** How the replacement was computed. */
      proposal_kind: 'cached-regex' | 'batch-regex' | 'per-cell'
      /** Optional id linking per-cell proposals back to a parent sweep session. */
      parent_proposal_id?: string
    }
  }
  'target.cell.delete': {
    /** AQU-538: target-language lane whose row is deleted. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  'target.cell.reorder': {
    anchorCellId: string | null
    /** AQU-538: target-language lane. Absent/'' = default lane. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  // ── Validation ─────────────────────────────────────────────────────────
  'cell.validate': {
    /** The target.cell.commit / target.cell.create event being validated. */
    editEventId: string
    /**
     * Aquilla Tools (prototype): the tool that made this write. Caller-declared;
     * the sync-worker verifies it against project_tool_versions and stamps the
     * trusted envelope into events.provenance (events/tool-provenance.ts).
     */
    tool_origin?: { origin: 'tool'; toolId: string; version: number; codeHash: string }
    /**
     * AQU-538: target-language lane of the validated commit. Absent/'' =
     * default lane — same convention as target.cell.commit. A user's standing
     * validation is per-lane: validating the same cell in two lanes yields two
     * cell_validators rows.
     */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  'cell.unvalidate': {
    /** The target commit event whose validation is being withdrawn. */
    editEventId: string
    /** Aquilla Tools: the tool that withdrew this validation (provenance, apiRev 2). */
    tool_origin?: { origin: 'tool'; toolId: string; version: number; codeHash: string }
    /**
     * When a maintainer is removing another user's validation, set this to
     * the username of the validator whose row should be deleted. If omitted
     * or equal to the caller's own username, the caller removes their own
     * validation (reviewer+ allowed). If set to a different username, the
     * caller must have maintainer (600) or above.
     */
    targetUsername?: string
    /**
     * AQU-538: target-language lane whose validation is withdrawn. Absent/'' =
     * default lane — same convention as target.cell.commit.
     */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  // ── QA rule waivers ────────────────────────────────────────────────────
  // `waive` dismisses a QA rule finding on a cell; `unwaive` restores it.
  // Keyed by (cell, rule, matchHash) — one row per waived finding, or one row
  // with an empty hash for a rule-wide waiver. The DELETE-on-unwaive shape
  // mirrors validators: a row exists iff that finding is waived.
  'cell.waive': {
    /** Stable id of the QA rule whose infraction is being dismissed. */
    ruleId: string
    /**
     * AQU-1740: hash of the matched text identifying ONE finding of this rule
     * on this cell (`spanMatchHash`, src/lib/rules/match-hash.ts). Omitted
     * waives the rule across the cell — the only shape that existed before
     * AQU-1740, and what every stored row predating it means. The projection
     * stores the absent case as `''` so it fits the primary key.
     */
    matchHash?: string
    /** Optional human-entered justification. */
    reason?: string
    /**
     * AQU-1462: the lane the member was working in. Omitted for the default
     * lane and for a shared write. The waiver row itself is not per-lane;
     * the tag exists so an archived lane can refuse the write.
     */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  'cell.unwaive': {
    ruleId: string
    /** AQU-1740: see `cell.waive`. The DELETE is key-exact, so omitting this
     *  lifts the rule-wide waiver and leaves per-finding ones standing. */
    matchHash?: string
    /** AQU-1462: see `cell.waive`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  // ── Cell audio ─────────────────────────────────────────────────────────
  // `attach` records (and selects) a clip in its slot; `select` switches the
  // active clip; `remove` soft-deletes one. Bytes are already in R2
  // (frontier-audio:// url) before these are emitted.
  'cell.audio.attach': {
    audioId: string
    url: string
    /** Immutable legacy history: insert unselected; leave an existing take untouched. */
    historyOnly?: boolean
    /** Audited missing-row repair; retain the original attach's creation time. */
    restoreProjectionOf?: string
    /**
     * AQU-2426 (review, Nov 9): this re-attach only adds what is known about a
     * clip already on the line (its words). It chooses nothing: no other clip
     * in the slot is deselected, in any lane, and this clip's own selected and
     * removed marks stay as they are.
     */
    wordsOnly?: boolean
    /** Open string (AQU-646): extra target tracks use the track id as the slot. */
    slot: string
    mimeType?: string
    voiceId?: string
    referenceAudioId?: string
    durationMs?: number
    /** AQU-646 round 8: the take's PERMANENT display name ("Take 3"). */
    label?: string
    /**
     * AQU-490: what this clip IS. Absent (the overwhelming majority) means a
     * dub — somebody's translation of the line, the thing that gets recorded,
     * counted and validated. `'source'` is the shared programme audio an
     * import attaches, which sits SELECTED in the recording slot of every cell
     * in a media file; without this the rule "every selected take must be
     * validated" would hold those cells hostage to somebody validating
     * untranslated source audio. Fill-only in the projection — an import
     * decides it once and a later re-attach cannot change it.
     */
    role?: 'dub' | 'source'
    /**
     * Non-destructive playback trim window into the clip, in ms — the clip's
     * BIRTH values only. The projection COALESCEs these, so an attach may SET a
     * window but can never clear one; changing or clearing a window afterwards
     * is `cell.audio.trim`. That asymmetry is load-bearing: a re-attach that
     * has nothing to do with trimming (word timings, a duration heal) sends no
     * trim fields, and those used to be plain-assigned as NULL — silently
     * wiping the window a second after it was written.
     */
    trimStartMs?: number
    trimEndMs?: number
    timings?: { word: string; t0: number; t1: number; start: number; end: number; clip?: string }[]
    /**
     * AQU-646: ASR transcript of this clip (its trim window). Only sent for
     * `medium:"media"` source segments — the projection writes it to the
     * SOURCE cell row's `transcription` column so imported audio surfaces
     * translatable source text. Riding this event keeps the write at the
     * CONTRIBUTOR floor (source.cell.* are project_lead) and avoids the
     * source.cell.create UPSERT clobbering segment fields.
     */
    transcription?: string
    /**
     * Two-step transcription (migration 0186): what ASR heard, before learned
     * corrections. Sent only by the transcription path; a correction never
     * sends it and the projection keeps the stored value.
     */
    asr?: { text: string; model: string }
    /**
     * Provenance of an AI cleanup of this clip's transcript. An attach that
     * carries new `timings` (or `transcription`) without it clears the stored
     * value: the transcript is no longer the AI's.
     */
    transcriptAi?: { model: string; at: number; changes: number }
    /**
     * AQU-2733: these `timings` are a person's own words (a transcript they
     * corrected and saved), not a transcription's. Kept in
     * `cell_audio.transcript_by_person`; an attach with words and without it
     * makes the transcript the machine's again.
     */
    byPerson?: boolean
    /**
     * AQU-2698: the model that made this take's audio (an ElevenLabs model
     * id), sent by the client when the take is made. Kept in
     * `cell_audio.voice_model`, fill-only: a re-attach never changes what made
     * the audio, and one that swaps the audio (a new url) states its own or
     * clears it.
     */
    voiceModel?: string
    /**
     * AQU-2327: a version saved from the Station (or made by its Remove noise):
     * which kinds of change it holds, each once ('deleted', 'inserted',
     * 'noise'), and the cells it went on. Read back from the event log by the
     * Station's History ("Version 2 saved: a part deleted · used on line
     * 331"); the projection ignores it — nothing about the row depends on it.
     */
    versionChanges?: { kinds: Array<'deleted' | 'inserted' | 'noise'>; usedOn: string[]; over?: boolean }
    /** AQU-1462: lane the member was working in. Omitted when the clip is shared. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /**
     * AQU-1767 (Sam, 2026-10-14): this clip is born a PIECE of the take
     * `pieceOf` (the group's root) — how "Remove noise" on a split take keeps
     * its cuts: the cleaned root is attached first, then each other piece
     * naming it. Fill-only, like `created_by`: a routine re-attach never names
     * a group, and cannot move a take into or out of one. The attach's
     * deselect spares this group, so attaching a piece never unselects its
     * siblings.
     */
    pieceOf?: string
  }
  'cell.audio.select': {
    /** The take to select — or null to leave the slot with NOTHING selected
     *  (2026-09-28). A line plays its recording-slot take whenever there is
     *  one, so switching a line with no imported source clip to its generated
     *  voice has to empty the recording slot, and there is no source clip to
     *  park it on instead. */
    audioId: string | null
    /** Open string (AQU-646): extra target tracks use the track id as the slot. */
    slot: string
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  // AQU-646 round 8: rename a take — label only, deliberately NOT a
  // re-attach (which would also re-select the clip). null clears.
  'cell.audio.rename': {
    audioId: string
    label: string | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * The clip's COMPLETE playback trim window — both ends, always stated, with
   * `null` meaning "back to the clip edge". Required-and-nullable rather than
   * optional on purpose: an absent field is what made "I have no opinion"
   * indistinguishable from "clear it", and the projection could only guess.
   * Sets nothing else — not selection, slot, url, duration or timings.
   */
  'cell.audio.trim': {
    audioId: string
    trimStartMs: number | null
    trimEndMs: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-2664: the loudness (LUFS) this take is evened out to, null = not
   * evened out — always stated. Its own stage, BEFORE the take's own volume
   * and fades (Sam, Nov 19: "I do not want normalization to override volume
   * automation"): it sets `even_target_lufs` and nothing else, so running,
   * re-running or clearing evening out never touches `gain_db`, the fades,
   * the track volume or the votes. The correction itself is worked out from
   * the target and the stored reading (src/lib/audio/take-gain.ts).
   */
  'cell.audio.even': {
    audioId: string
    evenTargetLufs: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-2327: the clip's COMPLETE level settings — its volume in dB and its
   * fades in ms — always all three stated, null meaning none (0 dB, no fade),
   * for the reason `cell.audio.trim` states both ends. Like a trim they never
   * change the recording, set nothing else, and keep the take's approvals.
   */
  'cell.audio.gain': {
    audioId: string
    gainDb: number | null
    fadeInMs: number | null
    fadeOutMs: number | null
    /**
     * AQU-2668 (Sam, Nov 19): the take's volume LINE — points `{ atMs, db }`
     * on its recording's clock, straight in dB between them
     * (events/volume-line.ts checks it). With points, they are the volume
     * and `gainDb` is their average: what an older copy plays. null or []
     * clears the line (flat at `gainDb`). ABSENT KEEPS IT: every client
     * before AQU-2668 sends none, and its fade or volume edit must not wipe
     * a line it cannot see.
     */
    gainPoints?: Array<{ atMs: number; db: number | null; curve?: number; shape?: "s" }> | null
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
   * Absence has to keep meaning exactly one thing — 'never placed by hand' —
   * which is why this cannot be a field on attach, where absence would also
   * mean 'this attach had no opinion'.
   *
   * `null` CLEARS the placement back to the line's start. Required-and-nullable
   * for the reason `cell.audio.trim` is: an optional field made 'no opinion'
   * and 'clear it' indistinguishable and cost every take its trim window once
   * already.
   */
  'cell.audio.place': {
    audioId: string
    /** Its place FOLLOWING THE SOURCE (`cell_audio.target_offset_ms`). */
    targetOffsetMs: number | null
    /**
     * AQU-2267: its place FOLLOWING THE RECORDINGS, measured the same way from
     * its line's start in that layout (`cell_audio.recordings_offset_ms`). A
     * move adds the same distance to both numbers, each held by its own
     * timing's limits, and states both here — so one event, one undo step.
     *
     * `null` and ABSENT mean the same thing: no place of its own there, so the
     * recordings timing reads `targetOffsetMs` as it always has. Absent is what
     * an older client sends, and the one place it gave is then the take's
     * place in both timings, exactly as before this field existed.
     */
    recordingsOffsetMs?: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-1767 phase 1: CUT a dub piece in two, at `atMs` — a position in the
   * clip's OWN audio (the same domain as the trim window), not in the file.
   *
   * The projection copies the piece into a new row `newAudioId` over the SAME
   * bytes (same url), windowed `[atMs, old end]`, and shortens the original to
   * `[old start, atMs]`. Both stay on this row and in this slot, both stay
   * selected exactly as the original was, and BOTH START UNVALIDATED (Sam,
   * 2026-10-12: cutting changes what a reviewer heard). The new row's
   * `piece_of` names the group's root, so selection treats the pieces as one.
   *
   * Refused (a no-op) unless the piece is live, a dub (`role = 'dub'`), has a
   * known end, and `atMs` lies at least CUT_MIN_PIECE_MS inside its window.
   * `newAudioId` is minted by the client so the step can be undone (remove it)
   * and a replay lands on the same row (ON CONFLICT DO NOTHING).
   *
   * AQU-2492 (review, Nov 9; Sam's call the same day): the approvals the
   * piece had are no longer thrown away. They are ARCHIVED with the cut
   * (`cell_audio_cut_votes`, kind 'whole') and come back when the cut is
   * undone (`cell.audio.uncut`). And a cut naming as `newAudioId` the piece
   * an undo of this very cut removed REDOES it: that piece comes back as it
   * was, with its own approvals (a removed take keeps its votes), and the
   * first piece gets back the approvals it had when the cut was undone. Only
   * the history's Redo sends that; a cut by hand mints a new piece and gets
   * nothing back.
   */
  'cell.audio.cut': {
    audioId: string
    atMs: number
    newAudioId: string
    /** The new (second) piece's permanent name. Absent = the original's. */
    newLabel?: string
    /** Optional rename of the first piece in the same step ("Take 3 · 1"). */
    firstLabel?: string
    /**
     * AQU-2668: the take's volume line split at the cut (the app's
     * `splitLineAt`): each piece's half, with a point at the cut on both.
     * Absent (an older client, or a take with no line): the first piece keeps
     * its line and the new piece gets the same line, which plays the same,
     * since the points are on the recording's clock.
     */
    firstGainPoints?: Array<{ atMs: number; db: number | null; curve?: number; shape?: "s" }> | null
    secondGainPoints?: Array<{ atMs: number; db: number | null; curve?: number; shape?: "s" }> | null
    /** Review N2: the line the halves were split from (required with them).
     *  They land only while the take still has it, so a colleague's newer
     *  line is never overwritten. */
    splitFromGainPoints?: Array<{ atMs: number; db: number | null; curve?: number; shape?: "s" }> | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * AQU-2492 (review, Nov 9; Sam's call the same day): UNDO a cut, as one
   * event (it used to be a remove, a trim and a rename, which could not
   * carry the approvals). `pieceAudioId` — the piece the cut made — is
   * removed (soft: its approvals stay on it, for a Redo); `audioId` — the
   * piece the cut was made in — gets its whole window back (both ends stated,
   * null = the clip's edge) and, with `rename`, its old name. Its approvals
   * as the first piece are archived (kind 'first'), and the approvals the
   * take had before the cut come back from the cut's archive — the voters'
   * own rows, as they were, and only while it still plays the audio they
   * were given to. Finding 3 (same review): the approvals move whenever the
   * window does, also when `pieceAudioId` was removed since (by anyone): the
   * joined take never keeps an approval given to its first half.
   *
   * AQU-2492 (review, Nov 9), finding 16: nothing at all happens unless the
   * two are the halves of one recorded cut of one take — a `cell.audio.cut`
   * in the log naming exactly this `audioId` and `pieceAudioId`, the take
   * live, the piece still in its group, on the same track and in the same
   * language. Any other pair is refused (no statement changes a row).
   */
  'cell.audio.uncut': {
    audioId: string
    pieceAudioId: string
    trimStartMs: number | null
    trimEndMs: number | null
    /** Present when the cut renamed the first piece: its old name (null = none). */
    rename?: { label: string | null }
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  /**
   * Stage 4: link or unlink ONE subtitle cell and ONE audio cue.
   *
   * The subtitle side rides the ENVELOPE (`fileId`/`cellId`), the audio cue
   * rides the payload — the same split `comment.*` uses, so per-file auth and
   * routing work without a second lookup.
   *
   * `linked` IS REQUIRED AND BOOLEAN. Unlinking is a tombstone (`linked: 0`),
   * never a deleted row and never an absent field: an absent field meaning
   * "unlinked" is the exact shape that cost us every take's trim window in
   * stage 4.5, where "clear this" and "no opinion" became indistinguishable.
   *
   * The endpoints are the projection's primary key, so re-delivering an event
   * is a no-op and a replay of the whole log lands in the same place.
   */
  'cell.link.set': {
    /** Only `text-audio` today. The pocket bin adds its own edge type later
     *  over this same table, which is why the discriminator exists now. */
    kind: 'text-audio'
    toFileId: string
    toCellId: string
    linked: boolean
    /** `auto` = the import-time linker, `manual` = a person. Kept so a later
     *  round can offer "reset the ones nobody has touched" without guessing. */
    origin: 'auto' | 'manual'
    /** The linker's score, null for a hand edit. Diagnostic only — nothing
     *  reads it to make a decision. */
    confidence: number | null
  }
  // Measured duration for a take that predates duration capture. Fills only
  // a NULL duration_ms; a repeat delivery or a race with a real re-attach is
  // a no-op, so the event is idempotent and can never overwrite fresher data.
  'cell.audio.measure': {
    audioId: string
    /** AQU-2664: may be left out (or 0) by a loudness reading whose take's
     *  length isn't known; nothing is then stored — never a 0. */
    durationMs?: number
    /** AQU-2664: the recording's integrated loudness (LUFS, -70 = silent)
     *  and true peak (dBTP), both or neither. Fill-only, like the duration. */
    loudnessLufs?: number
    truePeakDb?: number
    /** AQU-2664: the window of the recording it measured, ms (to null = the
     *  end). A reading of another window replaces the stored one. */
    loudnessFromMs?: number | null
    loudnessToMs?: number | null
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  'cell.audio.remove': {
    audioId: string
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  // AQU-490 (was AQU-508): one reviewer's vote on ONE take. A cell counts as
  // audio-validated when every SELECTED, live dub take on it has at least the
  // project's required number of votes — so a line dubbed on two tracks needs
  // both signed off, and re-recording drops the cell back until the new take
  // earns its own votes. The threshold is applied when somebody reads, never
  // stamped on the row, so changing it reprojects nothing.
  'cell.audio.validate': {
    audioId: string
    /** AQU-1462: see `cell.audio.attach`. The vote itself stays shared. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /** AQU-2733: true when the recorder's app cast this vote for a fresh take
     *  (AQU-490), not a person's verdict on the words. Absent = a person's. */
    auto?: boolean
  }
  'cell.audio.unvalidate': {
    audioId: string
    /** AQU-1462: see `cell.audio.attach`. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /**
     * AQU-490: whose vote to remove. Absent — and it always is, unless a
     * maintainer is clearing up after somebody — means the caller's own. The
     * maintainer floor for naming anyone else is enforced in route.ts, exactly
     * as it is for the text-side `cell.unvalidate`.
     */
    targetUsername?: string
  }
  // AQU-777: attach a file (primarily a screenshot) to a cell. The envelope
  // carries fileId + cellId; everything else the projection needs to render a
  // link without fetching the bytes rides here.
  'cell.attachment.add': {
    /** Client-generated uuidv7; the projection's key within the project. */
    attachmentId: string
    /** R2 object name inside the cell's file scope ("<attachmentId>.<ext>"). */
    objectName: string
    /** The user-visible file name, as picked. */
    name: string
    mimeType?: string
    sizeBytes?: number
  }
  // Soft-delete, as comment.delete does it: the row survives with deleted_at
  // stamped so a removal replays from the log.
  'cell.attachment.remove': {
    attachmentId: string
  }

  // ── File lifecycle ─────────────────────────────────────────────────────
  'file.create': {
    /** Display name for the file in the project sidebar. */
    name: string
    /** "codex" | "vtt" | "srt" | etc. — matches `files.file_type`. */
    fileType: string
    /** Stable domain semantics may differ from the parser id (for example,
     * TMX parses with `fileType=tmx` but is a translation-memory file). */
    kind?: string
    role?: string
    bookCode?: string
    sourceFileId?: string
    anchorFileId?: string
    r2Key?: string
    importFormat?: string
    parserVersion?: string
    /** ISO codes; null/undefined when unknown at import time. */
    sourceLanguage?: string
    targetLanguage?: string
    sourceTextDirection?: 'ltr' | 'rtl'
    targetTextDirection?: 'ltr' | 'rtl'
    /** Timeline-segment-model: order lens — 'time' | 'sequence'. Stored in
     *  files.meta (JSON). Absent ⇒ client treats as 'sequence'. */
    orderedBy?: string
    /** Versioned normalized-import summary persisted under files.meta. */
    importManifest?: Record<string, unknown>
    /**
     * Sidebar folder for the file — "OT"/"NT" for scripture, or a named
     * collection such as "Treasure Hunt Bible". Stored in files.meta.
     */
    corpusMarker?: string
    /**
     * Internal re-import fold snapshot. The specialized re-import route uses
     * this to make event-log rebuilds reproduce the live merged file metadata
     * exactly. Normal genesis imports omit it.
     */
    projectionMeta?: Record<string, unknown>
    /**
     * Smart Extensions apiRev 7: what an extension records about the file —
     * kind (normal/reference/data), tags, group, owner tool and its own small
     * meta. Validated by shared/tools/file-extension.ts and stored in
     * files.meta.extension.
     */
    extension?: unknown
  }
  // Rename a file's display label. Non-chain-mutating; parentId omitted.
  'file.rename': {
    /** New display name for the file in the project sidebar. */
    name: string
  }
  // Set/clear the file's sidebar corpus group, stored in files.meta JSON;
  // null clears it (Ungrouped). Contributor-level, like file.rename.
  'file.corpus.set': {
    corpusMarker: string | null
  }
  // Smart Extensions apiRev 7: replace files.meta.extension (kind, tags, group,
  // owner, meta). Null clears it. Project-lead floor, like file.create.
  'file.extension.set': {
    extension: unknown
  }
  // AQU-1569: hand-placed position within the corpus group, stored in
  // files.meta.sortIndex. Deliberately fractional — placing a file between two
  // neighbours is the midpoint of their indices, so two leads moving two
  // different files write two different rows and neither loses. Null clears.
  'file.reorder': {
    sortIndex: number | null
  }
  // Soft-delete a file. Non-chain-mutating; parentId omitted.
  // Stamps `files.deleted_at`; cells and audio are retained (R2 wipe deferred).
  'file.delete': Record<string, never>
  // Restore a soft-deleted file. Non-chain-mutating; parentId omitted.
  // Clears `files.deleted_at`. All cells and audio remain intact.
  'file.restore': Record<string, never>
  // AQU-2459: one revision of the file's source side — one parse of one
  // artifact, aligned against the previous revision (decision 0008). The unit
  // list lives in the R2 manifest; this payload is the index row. Written only
  // by the revisions route (events/revisions-route.ts), never by a client, so
  // dispatch refuses it on POST /events. Non-chain-mutating; parentId omitted.
  'file.revision': {
    revisionN: number
    parentRevisionN: number | null
    artifactSha256: string
    /** `<filterId>@<walk>` — db/shared/file-revision.ts::parseFilterStamp. */
    stamp: string
    optionsHash: string
    manifestR2Key: string
    unitCount: number
    counts: { equal: number; changed: number; moved: number; inserted: number; deleted: number }
    /** import | reimport | adopt | drive | git | dcs | langquest */
    origin: string
    /** AQU-2459 Phase B: true when source cells live solely in the R2 manifest (zero Postgres source rows). */
    sourceVirtual?: boolean
  }

  // ── Comments (non-chain-mutating) ──────────────────────────────────────
  'comment.create': {
    commentId: string // client-generated ulid
    scope: CommentScope
    body: string // markdown OK
    parentCommentId: string | null // null = top-level; non-null = reply
    // AQU-692: snapshot of the cell's target text at thread-creation time, so the
    // client can render the "Translation changed since this thread was created"
    // badge. Root threads only; null/absent = unknown baseline (no badge).
    createdForTranslated?: string | null
    // AQU-1233: the comment was written by a tool acting for the author, not by
    // the author typing it. Set SERVER-SIDE by the Agent API compile step only
    // (the external payload validator drops a caller-supplied value), so a
    // credential cannot post an unmarked comment. author_id stays the minting
    // user — this only changes the label reviewers read.
    viaAgent?: boolean
  }
  'comment.edit': {
    commentId: string
    body: string
  }
  'comment.delete': {
    commentId: string // soft-delete: sets body="" and deleted_at
  }
  'comment.resolve': {
    commentId: string // top-level only; server noops on a reply id
    resolved: boolean
  }

  // ── Terminology concepts (non-chain-mutating, project-level) ───────────
  // `conceptId` is client-generated (uuid) and is the projection's primary
  // key, so a replayed/duplicated create is an idempotent upsert rather than a
  // second concept.
  'term.create': {
    conceptId: string
    sourceTerm: string
    renderings: TermRenderingPayload[]
    /** 'draft' = suggested, awaiting review; 'active' = enforced immediately. */
    status: ConceptStatusPayload
    notes?: string
    caseSensitive?: boolean
    match?: TermMatchOptionsPayload
    /** AQU-1693: the Bible entity the concept names. */
    externalIds?: ConceptExternalIdsPayload
    /** How to say the source term. */
    pronunciation?: ConceptPronunciationPayload
  }
  // Partial patch. Only the keys present are written — absent keys keep their
  // projected value, so two people editing DIFFERENT fields of the same
  // concept both survive. `renderings` is the one exception: it is replaced
  // wholesale, because a rendering list has no stable per-item id to merge on.
  'term.update': {
    conceptId: string
    sourceTerm?: string
    renderings?: TermRenderingPayload[]
    notes?: string
    caseSensitive?: boolean
    match?: TermMatchOptionsPayload
    /** AQU-1693: replaces the links wholesale when present; `{}` unlinks. */
    externalIds?: ConceptExternalIdsPayload
    /** Replaces the pronunciation wholesale; `{}` clears it. */
    pronunciation?: ConceptPronunciationPayload
  }
  'term.delete': {
    conceptId: string // soft-delete: stamps deleted_at
  }
  'term.approve': {
    conceptId: string // draft -> active
  }
  'term.reject': {
    conceptId: string
    /** 'deprecate' keeps the row for the record; 'delete' soft-deletes it. */
    mode: 'delete' | 'deprecate'
  }

  // ── Back-translations (non-chain-mutating) ─────────────────────────────
  // `btText` is the plain-text back-translation; `btHtml` is the optional
  // rich rendering. `targetEventId` pins the BT to the target cell commit it
  // was generated from — a stale BT is one whose targetEventId no longer
  // matches cells.event_id. `polished` flags that an LLM polish pass was
  // applied (shows a "polished" badge in the UI per the ai-copilot spec).
  'cell.backtranslation.set': {
    btText: string
    btHtml?: string
    /** The target.cell.commit / target.cell.create event_id this BT was generated from. */
    targetEventId: string
    /** true = LLM-polished BT; false = statistical-only. */
    polished: boolean
    /** AQU-1462: lane whose translation this back-translation describes. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }

  // ── Statistical gloss (non-chain-mutating) ─────────────────────────────
  // AQU-1408 §1. The gloss is computed from the project's own translated
  // pairs; this event carries the text a contributor PUT IN ITS PLACE. There
  // is no `polished` flag: every row here is a human correction by
  // construction, which is also why §2 can seed the glosser from it without
  // asking who wrote it. An empty `glossText` clears the correction and falls
  // the cell back to the computed gloss.
  'cell.gloss.set': {
    glossText: string
    /** The target.cell.commit / target.cell.create event_id this gloss reads. */
    targetEventId: string
    /** Lane whose translation this gloss reads (legacy_tag; '' is the default). */
    targetLang?: string
    /** The lane row's id, when the caller has it. Must name the same lane as `targetLang`. */
    laneId?: string
  }

  // ── Assignments (project-level, non-chain-mutating) ─────────────────────
  // A manager assigns a book/chapter scope to a member. One assignment.create
  // regardless of scope size — the handler resolves `scope` into the cell set
  // from the live `cells` projection.
  'assignment.create': {
    /** Client-generated id (ulid/uuid) — the assignment's stable key. */
    assignmentId: string
    scopeKind: 'books' | 'chapters' | 'cells'
    /**
     * One entry per assigned unit. `chapter` present for 'chapters'
     * (e.g. { fileId, chapter: "GEN 1" } -> canonical_ref LIKE "GEN 1:%");
     * `cellIds` present for 'cells' (AQU-1628: exactly those source cells, the
     * ids the editor selects by); fileId-only for 'books' (all source cells in
     * the file).
     */
    scope: { fileId: string; chapter?: string; cellIds?: string[] }[]
    /** Human-readable label for the assigned scope, e.g. "Genesis 1-3". */
    scopeLabel: string
    /** Frontier user id of the assignee. */
    assigneeUserId: number
    /**
     * AQU-538 (§3.5): target-language lane this assignment is pinned to.
     * Absent/'' = the default lane (same convention as every other lane field).
     * Stored on assignments.target_lang; omitted on the wire when ''.
     */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
    /** Optional ISO date string deadline. */
    deadline?: string | null
    /** Optional instruction note. */
    note?: string | null
    /**
     * AQU-1969: what the assignment hands out. Absent = 'translate', the only
     * kind before this field existed, so every older event replays unchanged.
     * 'validate' gives the assignee only the approving; its progress counts
     * their own approvals in the scope.
     */
    kind?: 'translate' | 'validate'
  }
  'assignment.reassign': {
    assignmentId: string
    assigneeUserId: number
    /**
     * AQU-538 (§3.5): optionally re-pin the assignment to a different lane.
     * Absent (undefined) = leave the stored lane untouched — a plain reassign
     * only changes the assignee. Present (including '') = set the lane.
     */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  'assignment.unassign': {
    assignmentId: string
  }

  // ── AD-9 source-link lifecycle (project-level, non-chain-mutating) ─────────
  // Emitted by auth-worker on both link-source (sourceProjectId non-null) and
  // detach-source (sourceProjectId null). sync-worker receives this event
  // when it consumes the shared events table; it does not currently gate any
  // cell chain mutations on this event but the kind must be in the union so
  // the exhaustiveness check in dispatch.ts can handle it.
  'project.link-source': {
    /** Non-null = link established / updated. Null = link cleared (detached). */
    sourceProjectId: string | null
  }

  // ── AQU-438: Cast/character label assignment (non-chain-mutating) ──────────
  // Sets cells.metadata.cast_name WITHOUT touching target text or cells.event_id.
  // Emitted by the label import panel when a PM uploads a filled cast template.
  // Idempotent JSONB merge: repeated assigns for the same cell overwrite the
  // cast_name; clearing requires a null value.
  // AQU-439: extended with optional cameraState so angle-embedded labels
  // ("Mary Magdalene   (on)") can be split on import. The projection updates
  // cells.camera_state when cameraState is present in the payload.
  'cast.assign': {
    /**
     * The cast/character name for the voice actor. Null clears the label.
     * The projection writes this into cells.metadata as { cast_name: value }.
     */
    castName: string | null
    /**
     * AQU-439: Optional camera-angle override.
     * When present, the projection also updates cells.camera_state.
     * Null clears the column; omitting this field (undefined) is a no-op.
     *
     * AQU-646 (2026-08-20): `group` joined the three original values. The
     * client's character sheets have always distinguished a group shot from a
     * mixed one; both importers used to fold it into `mixed`, so a corrected
     * sheet could never say `Group` again. The column is plain TEXT with no
     * constraint, so nothing here needed a migration.
     */
    cameraState?: 'on' | 'mixed' | 'off' | 'group' | null
    /**
     * AQU-646: the client's own line number for this row, out of her character
     * sheet's `Line #` column. The projection merges it into cells.metadata as
     * { line_number: value }, beside cast_name and under the same per-key
     * discipline. A string: it identifies a line in her production's numbering
     * rather than counting anything, and values need not be integers.
     *
     * Omitted when her sheet had no such column. Null clears it.
     */
    lineNumber?: string | null
  }

  // AQU-2408: a hand-typed label on a cell (docs/decisions/0007). Stored as
  // cells.metadata.cellLabel on the SOURCE row — the key legacy Codex notebooks
  // already carry — so scoped search and the editor's corner label read both
  // the same way. Null removes the key. Never cast_name, never a voice.
  'cell.label.set': {
    /** The label to show on the cell. Null (or blank) removes it. */
    label: string | null
  }

  // ── Timeline editor (non-chain-mutating) ────────────────────────────────
  // Retime a cell (move/stretch). cellId rides on the envelope; the projection
  // updates start_ms/end_ms on both the source and target rows.
  'cell.retime': {
    startMs: number
    endMs: number
  }
  // AQU-646 round 6: per-LANE presentation timing (subtitle span / target-audio
  // start), merged into the source-side cell's metadata JSONB. The frozen
  // source split (start_ms/end_ms) is untouched. Per key: number sets (absolute
  // file ms), null clears back to the default, undefined = not provided.
  'cell.lane.retime': {
    subtitleStartMs?: number | null
    subtitleEndMs?: number | null
    // Round 8: the dub anchor RELATIVE to the cell's own start, so a take moves
    // with its line. May be negative. targetStartMs is the legacy absolute form
    // — still projected so historical events replay, never written any more.
    targetOffsetMs?: number | null
    targetStartMs?: number | null
    /**
     * AQU-2432 (Sam, Nov 9): the ROOM this line is given, in ms, while it has
     * no recording and its file follows its recordings — made smaller than its
     * natural length by dragging the next take earlier against it. The line's
     * own, never the dragged take's, and PER LANGUAGE: stored under a metadata
     * key that carries `targetLang` (`lineRoomMetadataKey`). ≥ 0, and 0 is a
     * real value (no room at all). Null clears it (the natural length).
     */
    recordingsRoomMs?: number | null
    /** AQU-1462: lane this presentation timing belongs to. Omitted when shared. */
    targetLang?: string
    /** AQU-1612: the lane row's id. Stamped alongside `targetLang`; both must name the same lane. */
    laneId?: string
  }
  // Set/clear a file's core video URL (timeline preview master clock), stored
  // in files.meta JSON; null clears it. File-level.
  'file.video.set': {
    coreMediaUrl: string | null
  }
  // Set/clear the file's audio timing mode, stored in files.meta JSON; null
  // clears it back to the project-level default (legacy
  // ProjectWideSettings.audioTimingMode, else "dubbing").
  'file.timing.set': {
    timingMode: 'dubbing' | 'audioFirst' | null
  }
  // COMEANDSEE slice 2: set/clear the file's own Delivers, stored in
  // files.meta JSON; null clears it (the file follows its language again).
  'file.delivers.set': {
    delivers: 'text' | 'audio' | 'text_and_audio' | null
  }
  // The file's added references: the whole list of file ids, in the order
  // they were added, stored in files.meta.references; [] removes the key.
  'file.references.set': {
    references: string[]
  }
  // The file's recorded timebase correction; null removes it.
  'file.timebase.set': {
    timebase: { fromFps?: string; toFps?: string; scale: number } | null
  }
  // Stage 1: ONE track's presentation delta, merged per-field into
  // files.meta.trackOverrides[trackId]. `patch: null` deletes the entry —
  // dropping a user-added track, or resetting a default back to pure
  // defaults. Inside a patch, null means "clear THAT override" and an absent
  // key means "leave it alone"; `kind` has no null form because a track's
  // kind is its identity. The patch is FLAT on purpose — the projection
  // strips nulls recursively (see buildFileTrackSetStmt). No emitter until
  // stage 3.
  //
  // Stage 2 adds the two ADDED kinds ('folder' / 'audio'), plus `color` (a
  // palette id, never colour values) and `sourceTrackId` (which track's cells
  // an added track lines up with, set once at creation). Both new fields have a
  // null form — clearing a colour is how you go back to the default pair.
  //
  // WHICH OPERATION AN EVENT OF THIS KIND PERFORMS IS DECIDED BY ITS PATCH, and
  // that is why authorize.ts inspects the keys: a rename and a reorder are
  // maintainer work, while creating, deleting, foldering and recolouring are
  // additionally gated on the project's allowTrackEditing setting. One kind,
  // two authority levels — see track-editing-authority.ts.
  'file.track.set': {
    trackId: string
    patch: {
      kind?: 'source-subtitles' | 'source-audio' | 'target-subtitles' | 'target-audio' | 'folder' | 'audio'
      name?: string | null
      order?: number | null
      groupId?: string | null
      color?: string | null
      sourceTrackId?: string | null
      contentFileId?: string | null
      /** AQU-2252: false makes an added track a layer (its takes set no line's
       *  length while the file follows its recordings); null clears it. */
      setsLineLengths?: boolean | null
      /** AQU-2664 (board 74): the track's volume, dB, −150…+6, or "-inf" for
       *  silence — shared and exported. null clears it back to 0 dB. A look,
       *  not a structure: an ungated key (track-editing-authority.ts), and on
       *  its own it needs only a take's volume floor (Contributor). */
      volumeDb?: number | '-inf' | null
    } | null
  }

  // AQU-2308: upsert one hand-set milestone by id. The covered cells are NOT
  // in the payload — only the two anchors are, and the navigator resolves the
  // run between them from the file's live cell order, so a cell inserted
  // inside the range is covered without a second write.
  //
  // The handler refuses a blank or whitespace-only name and an over-long one
  // (db/shared/file-milestones.ts owns that rule, shared with the dialog so
  // the two cannot disagree). It does NOT check for overlaps or for crossing a
  // file-supplied division: those need the file's derived divisions, which live
  // in the client, so the dialog refuses them and the derivation resolves any
  // that reach the store anyway (earliest start wins).
  'file.milestone.set': {
    milestoneId: string
    name: string
    startCellId: string
    endCellId: string
  }
  // AQU-2308: drop one hand-set milestone by id. Idempotent — removing one
  // that is already gone is a no-op, not an error, so a retried outbox entry
  // never wedges.
  'file.milestone.remove': {
    milestoneId: string
  }

  // ── AQU-476: live source links — mirror engine (server-emitted) ────────
  // Advances a downstream source cell to match the upstream. Full
  // create-grade shape (structural fields for a cell with no local row yet)
  // PLUS the fields source.cell.commit carries (value/valueHtml) — a mirror
  // can hit either a brand-new cell (post-seed upstream create) or an
  // existing one (upstream commit), so the projection is a full UPSERT.
  'source.cell.mirror': {
    value: string
    valueHtml?: string
    type?: string
    canonicalRef?: string
    anchorCellId?: string | null
    startMs?: number
    endMs?: number
    sequenceIndex?: number
    transcription?: string
    cameraState?: string
    medium?: string
    metadata?: Record<string, unknown>
    /**
     * AQU-1453: the upstream cell's visibility, mirrored so a downstream starts
     * from the curated source rather than from every cell the upstream lead
     * parked. Present ONLY when the sync's delta window actually contained a
     * `source.cell.visibility.set` for this cell — absent means "this mirror
     * says nothing about visibility" and the downstream's own `hidden_at` is
     * left as it is, which is what keeps an ordinary text mirror from
     * un-parking a cell as a side effect.
     */
    hidden?: boolean
    /** True = the upstream deleted this cell. Tombstone (stamp
     *  cells.tombstoned_at), never delete the downstream row. */
    deleted?: true
    /**
     * AQU-1679: this mirror JOINS a cell the project already had to the
     * upstream cell named in `upstream.cellId` (link-adopt.ts) — the "replace
     * the source in my existing file" choice. It carries the upstream's text
     * like any content mirror, and applies regardless of the row's
     * `upstream_seq`: the row may hold a seq from an earlier link to a
     * different upstream, which says nothing about this one.
     */
    adopt?: true
    /** Provenance: which upstream event/state this mirror reflects. */
    upstream: {
      projectId: string
      /**
       * The upstream's cell. The event's own `cellId` nearly always equals it;
       * on a file the project already had (AQU-1679) it does not, and the
       * projection records this one in `cells.upstream_cell_id`.
       */
      cellId: string
      eventId: string
      /** The upstream event's server_seq — the monotonic apply-guard key. */
      seq: number
      side: 'source' | 'target'
      /** Upstream lane the text was copied from (`lanes.id`). Provenance only:
       *  the downstream row is that project's own source lane. */
      laneId?: string
      contentHash: string
    }
  }
  // Downstream `files` row for an upstream file created post-seed.
  'file.mirror': {
    fileId: string
    name: string
    /** Passed through to files.meta (JSON) — same shape as file.create's
     *  language/orderedBy fields, merged rather than replacing wholesale. */
    meta?: Record<string, unknown>
    /** AQU-2345: the upstream file's type columns, so the copy reads as what
     *  it was imported as (the read side derives `fileType` as
     *  `kind ?? role ?? 'codex'`). Absent on events mirrored before this
     *  slice; the projection fills a NULL column from these and never
     *  overwrites one that is set. */
    role?: string | null
    kind?: string | null
    bookCode?: string | null
    upstream: {
      projectId: string
      eventId: string
      seq: number
    }
  }
  // Audit-trail record of one non-empty mirror sync batch. No cells
  // projection; purely a history row for the review panel (AQU-478).
  'link.cursor.advance': {
    upstreamProjectId: string
    fromSeq: number
    toSeq: number
    cellCount: number
  }

  // ── AQU-478: repin (accept upstream change as-is) ──────────────────────
  // Reviewer-level "translation still correct against the new source."
  // Updates ONLY cells.source_event_id on the target row — never value,
  // event_id, validated, or endorsement_count. Guarded by
  // expectedTargetEventId so a race with a translator's concurrent
  // target.cell.commit resolves to a no-op (the fresher pin wins) rather
  // than clobbering it. See event-projection.ts's 'target.cell.repin' case.
  'target.cell.repin': {
    /** The (now-current) source row's event_id to pin the target to. */
    sourceEventId: string
    /** AQU-2459 Phase B: the (now-current) source unit's 122-bit contentHash. */
    sourceContentHash?: string | null
    /** The target row's event_id as observed by the reviewer when they
     *  opened the review panel. The UPDATE's WHERE clause requires
     *  cells.event_id to still equal this — if a translator re-committed
     *  in the meantime, the head moved and this repin silently no-ops. */
    expectedTargetEventId: string
  }
}

export type PayloadFor<K extends EventKind> = EventPayloads[K]

/**
 * Raw event as received from the client (before authorization).
 *
 * `parentId` is REQUIRED for every cell-mutating kind except the genesis
 * `*.create` kinds (where it must be null). The dispatcher's per-kind
 * handler enforces this — the envelope type allows null/undefined for
 * `*.create` events and a string for the rest.
 */
export interface RawEvent<K extends EventKind = EventKind> {
  /** Client-generated UUIDv7. */
  id: string
  /** Bump when an existing payload shape changes; additive optional fields don't require a bump. */
  schemaVersion: number
  kind: K
  projectId: string
  /** Omitted for project-level events. */
  fileId?: string
  /** Omitted for file-level events. */
  cellId?: string
  /**
   * Prior winning event on this cell's chain. Null for genesis events
   * (`source.cell.create` / `target.cell.create`). Required for all other
   * cell-mutating kinds — the projection's AD-2 parent-chain guard reads
   * this. File-level events (`file.create`) may also be null.
   */
  parentId?: string | null
  /** Frontier username (server validates against JWT). */
  author: string
  payload: PayloadFor<K>
  /** ms since epoch. Used for human-readable history ordering; server_seq is the canonical ordering key. */
  clientTs: number
}

/**
 * JWT claims stamped on every authorized event. The sync-worker's auth.ts
 * mints similar claims for WS upgrades; this is the event-write equivalent.
 */
export interface EventClaims {
  userId: number
  username: string
  projectId: string
  /** When token is scoped to a single file. */
  fileId?: string
  /** Numeric role level (100=viewer..700=owner). */
  roleLevel: number
  /**
   * AQU-346: role-resolution source stamped at mint time. `"platform"`
   * exempts the token from the live membership re-check (ADMIN_EMAILS
   * operators have no membership rows). Absent on older tokens.
   */
  src?: string
  /**
   * AQU-2504: this is a connector SUPPORT-ACCESS write token (`src` stays
   * `"external"`). The SECOND, narrower exemption from the live membership
   * re-check: a platform admin doing support work in a customer's project has
   * no membership rows there by design, and the grant they ARE judged against —
   * the support window plus a live `platform_admins` row — is re-checked on
   * every call before the token is minted. Exempts nothing else. Absent means
   * no. See sync-worker/src/auth.ts `SyncTokenClaims.support`.
   */
  support?: boolean
}
