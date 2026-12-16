import type { EventKind } from './types'

// Numeric role levels matching auth-worker's role hierarchy
// (auth-worker/src/services/project-permissions.ts's ROLE_NAMES).
// 100-gaps for future extensibility (e.g. inserting a 350 between
// REVIEWER and CONTRIBUTOR if a workflow ever needs it).
export const ROLE = {
  VIEWER: 100,
  COMMENTER: 200,
  REVIEWER: 300,
  CONTRIBUTOR: 400,
  PROJECT_LEAD: 500,
  MAINTAINER: 600,
  OWNER: 700,
} as const

/**
 * Source of truth for "who can do what" — per AD-2's prefixed-kind design.
 *
 *   source.*  — emitted only by the importer (acting under an admin's
 *               authority) or by an owner who is reshaping source files.
 *               PROJECT_LEAD is the minimum because re-importing a source
 *               affects every downstream linked target (AD-9).
 *
 *   target.*  — translator-level writes. CONTRIBUTOR (400) and above.
 *
 *   cell.validate / cell.unvalidate — REVIEWER (300) and above.
 *
 *   file.create — structural change; PROJECT_LEAD so stray contributors
 *                 can't sprinkle file rows during normal editing.
 *
 * Adding a new EventKind triggers a TypeScript exhaustiveness error here
 * until a row is added — the type system enforces explicit role coverage.
 */
export const REQUIRED_ROLE: Record<EventKind, number> = {
  // Source-side: importer (owner / admin path), or PROJECT_LEAD+ for
  // direct re-imports. The import-bot service account is provisioned at
  // OWNER level out of band.
  //
  // AQU-1068: create/delete/reorder sit at COMMENTER — reorder included
  // because it is the chain bookkeeping riding every add and remove batch.
  //
  // SINCE 2026-09-09 THIS IS THE ONLY SERVER FLOOR ON THESE THREE KINDS, and
  // that is deliberate. The project's `cellEditingFloor` tier used to be
  // checked in authorize.ts on top of it; it is now a PRODUCT rule enforced
  // where the buttons are drawn, because enforcing it here silently refused
  // audio-cue re-import, DCS upstream import and diarization — three flows
  // that emit these kinds through the user's own outbox. See the long note in
  // authorize.ts. What survives at the perimeter is the rule that protects the
  // client's file: a delete needs MAINTAINER unless the cell is one a person
  // added by hand here.
  //
  // LOWERED FROM CONTRIBUTOR (Matthew's review, approved by Sam 2026-09-08)
  // when the tier list grew Commenter and Reviewer rungs; at CONTRIBUTOR those
  // two rungs were unreachable by construction, which is a setting that lies.
  //
  // The external API surface does not consult this table for these three kinds
  // at all: `emitEventsFloor` (external/commands-emit-events.ts) hard-codes
  // PROJECT_LEAD for create/delete/reorder, and since the tier check went away
  // that hard-coded floor is now the ONLY thing holding integrations above
  // this line. There is a test pinning it for exactly that reason.
  'source.cell.create': ROLE.COMMENTER,
  // AQU-2647: the LOWEST rung sourceTextFloor can admit. The tier in force
  // (default Maintainer) is enforced in authorize.ts, the same way a static
  // floor of Project Lead used to refuse a contributor before the setting
  // could allow one. Hide sits on the same rung: it is the same decision.
  'source.cell.commit': ROLE.CONTRIBUTOR,
  'source.cell.delete': ROLE.COMMENTER,
  'source.cell.reorder': ROLE.COMMENTER,
  'source.cell.metadata.patch': ROLE.PROJECT_LEAD,
  'source.cell.reanchor': ROLE.PROJECT_LEAD,
  // AQU-1422 / AQU-2647: hiding a cell takes it out of translation and out of
  // every export for everyone. It shares sourceTextFloor with source.cell.commit
  // (authorize.ts). The static floor is Contributor, the lowest that setting
  // can admit — not the create/delete/reorder trio at Commenter, which stays
  // low because re-import, DCS repair and diarization emit those through a
  // user's own outbox.
  'source.cell.visibility.set': ROLE.CONTRIBUTOR,
  // AQU-1767 phase 2: undoing a removal. The floor matches the delete it
  // reverses; authorize.ts adds the real rule — only the person who removed the
  // cell, or a maintainer, may put it back, and never through the external API.
  'source.cell.restore': ROLE.COMMENTER,

  // Target-side: translator commits.
  'target.cell.create': ROLE.CONTRIBUTOR,
  'target.cell.commit': ROLE.CONTRIBUTOR,
  'target.cell.delete': ROLE.CONTRIBUTOR,
  'target.cell.reorder': ROLE.CONTRIBUTOR,

  // Validation gate.
  'cell.validate': ROLE.REVIEWER,
  'cell.unvalidate': ROLE.REVIEWER,

  // QA waivers: a translator dismissing a (often false-positive) rule flag on
  // their own cell is normal editing flow, so contributor-level like target.*.
  'cell.waive': ROLE.CONTRIBUTOR,
  'cell.unwaive': ROLE.CONTRIBUTOR,

  // Cell audio: translator-level, like target.* edits.
  'cell.audio.attach': ROLE.CONTRIBUTOR,
  'cell.audio.select': ROLE.CONTRIBUTOR,
  'cell.audio.remove': ROLE.CONTRIBUTOR,
  'cell.audio.rename': ROLE.CONTRIBUTOR,
  'cell.audio.trim': ROLE.CONTRIBUTOR,
  // AQU-2327: a take's volume and fades need what trimming it needs.
  'cell.audio.gain': ROLE.CONTRIBUTOR,
  // AQU-2664: whoever may set a take's volume may even it out.
  'cell.audio.even': ROLE.CONTRIBUTOR,
  'cell.audio.place': ROLE.CONTRIBUTOR,
  // AQU-1767: cutting a take needs exactly what trimming it needs (Sam, 2026-10-12).
  'cell.audio.cut': ROLE.CONTRIBUTOR,
  // AQU-2492: undoing a cut needs what cutting it needed.
  'cell.audio.uncut': ROLE.CONTRIBUTOR,
  'cell.audio.measure': ROLE.CONTRIBUTOR,

  // AQU-777: per-cell file attachments. Same floor as the other per-cell blob
  // write (cell.audio.attach) — attaching a reference image is editing the
  // cell's working context, not commenting on it. Mirrored client-side in
  // src/lib/sync/role-policy.ts.
  'cell.attachment.add': ROLE.CONTRIBUTOR,
  'cell.attachment.remove': ROLE.CONTRIBUTOR,

  // AQU-646 (Sam, 2026-08-18): RAISED from CONTRIBUTOR to PROJECT_LEAD.
  // The stage-4 reasoning — "pairing a subtitle line with the audio cue that
  // performs it is ordinary dubbing work" — turned out to be wrong about who
  // does it. The client's own process settles the pairings BEFORE handing off,
  // and the translators and dubbers who receive the file are exactly the
  // contributors who must not be able to re-cut them: a changed link silently
  // moves which line a recording belongs to, for everyone.
  'cell.link.set': ROLE.PROJECT_LEAD,
  // AQU-508: approving/withdrawing approval of a cell's audio is a review
  // action — reviewer(300)+, mirroring the text-side cell.validate gate.
  //
  // AQU-1571: THIS IS ONLY THE FLOOR, for both validate pairs. The project's
  // policy — role floor, named validators, self-validation (against the take's
  // recorder for audio, the cell's last editor for text) — and the maintainer
  // bar on removing somebody else's vote are enforced on top of it in
  // events/route.ts, on every write path. An audit that reads this table alone
  // will conclude they are client-side only; one did.
  'cell.audio.validate': ROLE.REVIEWER,
  'cell.audio.unvalidate': ROLE.REVIEWER,

  // file.create is a structural change.
  'file.create': ROLE.PROJECT_LEAD,

  // file.rename is label cleanup ("apply friendly names"), part of normal
  // editing flow — contributor-level, like target.* / cell.waive. It mutates
  // an existing row's display name, not the project's file inventory.
  'file.rename': ROLE.CONTRIBUTOR,
  // Sidebar folder label — same class as file.rename (grouping, not inventory).
  'file.corpus.set': ROLE.CONTRIBUTOR,
  // Smart Extensions apiRev 7: an extension's tags/kind/meta on a file. Same
  // floor as creating the file (the extension's write:files scope).
  'file.extension.set': ROLE.PROJECT_LEAD,
  // AQU-1569: NOT the contributor floor its file.corpus.set neighbour sits at.
  // A corpus marker moves one file into a folder; a reorder rewrites the
  // sidebar every member of the project reads, which is the same "project
  // setup, not an edit" argument that put file.video.set at PROJECT_LEAD.
  'file.reorder': ROLE.PROJECT_LEAD,

  // file.delete/file.restore are structural changes (soft-delete tombstone).
  // Require PROJECT_LEAD (500) — same as file.create and source.* imports.
  'file.delete': ROLE.PROJECT_LEAD,
  'file.restore': ROLE.PROJECT_LEAD,
  // AQU-2459: server-emitted by the revisions route only (same floor as the
  // route's own check); dispatch refuses it from POST /events regardless.
  'file.revision': ROLE.PROJECT_LEAD,

  // Comments: any commenter+ can write, edit, delete, or resolve their own
  // comment. Server-side ownership enforcement (only the author can edit/delete
  // their own comment) is done in the projector; the role gate is just the
  // minimum bar to participate. Mutating SOMEONE ELSE'S comment is gated
  // separately by FOREIGN_COMMENT_ROLE below (AQU-999).
  'comment.create': ROLE.COMMENTER,
  'comment.edit': ROLE.COMMENTER,
  'comment.delete': ROLE.COMMENTER,
  'comment.resolve': ROLE.COMMENTER,

  // Terminology: CONTRIBUTOR is the floor to PARTICIPATE — it buys you a
  // suggestion (`term.create` with status 'draft'), which compiles to no rules
  // and binds nobody. Every BINDING write (approving, editing, deleting, or
  // creating an already-active term) has the org's configured
  // `termbaseEditMinRole` put back on top of this in authorize.ts — the same
  // conditional-raise shape `source.cell.create` uses for allowLineCreation.
  // Reading this table alone will therefore UNDERSTATE the real floor; see
  // termbase-authority.ts.
  'term.create': ROLE.CONTRIBUTOR,
  'term.update': ROLE.CONTRIBUTOR,
  'term.delete': ROLE.CONTRIBUTOR,
  'term.approve': ROLE.CONTRIBUTOR,
  'term.reject': ROLE.CONTRIBUTOR,

  // Back-translations: writing a BT is a translator-level action (contributor+).
  // Viewing BTs is gated only at the read route (viewer+); the write event
  // is contributor-level matching target.* for consistency.
  'cell.backtranslation.set': ROLE.CONTRIBUTOR,

  // AQU-1408 §1: correcting the statistical gloss is the same act as writing a
  // back-translation at a different grain, so it sits on the same rung. The
  // ticket asks for "any contributor, not only an admin" — contributor(400) is
  // that floor, and matches cell.backtranslation.set above.
  'cell.gloss.set': ROLE.CONTRIBUTOR,

  // Assignments: a manager (project_lead+) assigns work to members. Reassign
  // and unassign are the same managerial authority.
  'assignment.create': ROLE.PROJECT_LEAD,
  'assignment.reassign': ROLE.PROJECT_LEAD,
  'assignment.unassign': ROLE.PROJECT_LEAD,

  // AD-9: project.link-source is authored by auth-worker on behalf of a
  // project_lead+ actor. The sync-worker accepts it read-only (no client
  // route writes this kind directly); guard at PROJECT_LEAD to match the
  // auth-worker gate.
  'project.link-source': ROLE.PROJECT_LEAD,

  // AQU-438: cast.assign is a metadata-only label written by a PM or project
  // lead who is assigning voice actors to cells.
  //
  // AQU-646 (Sam, 2026-08-18): RAISED from CONTRIBUTOR to PROJECT_LEAD. The
  // original note already said "written by a PM or project lead" — the floor
  // just sat a rung below the people it described. Importing a character sheet
  // rewrites the speaker on hundreds of cells at once, which is project setup,
  // not translation.
  //
  // AQU-646 (Sam, 2026-08-20): RAISED AGAIN, to MAINTAINER. Characters are one
  //   person's job here — the client's producer owns the sheets, and she holds
  //   maintainer. Nobody below her reconciles the two sheets against each other,
  //   so the resolve drawer this event also backs has an audience of one and does
  //   not need a lower floor to stay reachable.
  // 
  //   KNOWN CONSEQUENCE, accepted deliberately: `cast.assign` also carries the
  //   older CSV label round-trip (AQU-438 — download a template, fill in a
  //   `cast_name` column, re-upload), which has no UI role gate of its own. That
  //   flow now needs maintainer too. It surfaces as the panel's inline error rather
  //   than a crash, because the client mirror throws before anything reaches the
  //   durable outbox.
  'cast.assign': ROLE.MAINTAINER,
  // AQU-2408: a hand-typed cell label is metadata, not casting. PROJECT_LEAD is
  // the lowest rung the project's `cellLabelFloor` setting can admit; the
  // setting itself (maintainer unless set otherwise) is enforced where the
  // Label field is drawn, exactly like `cellEditingFloor`. See
  // docs/decisions/0007-cell-labels-are-metadata-never-cast.md.
  'cell.label.set': ROLE.PROJECT_LEAD,

  // Timeline editor: retiming a cell (move/stretch) is a translator-level edit.
  'cell.retime': ROLE.CONTRIBUTOR,
  'cell.lane.retime': ROLE.CONTRIBUTOR,
  // Timeline editor: linking a core video to a file.
  //
  // AQU-646 (Sam, 2026-08-18): RAISED from CONTRIBUTOR to PROJECT_LEAD. The
  // file.rename analogy does not hold — a rename changes a label, this changes
  // the FOOTAGE every collaborator times, records and reviews against. It is
  // part of setting a project up, and it is one field away from pointing a
  // whole team at the wrong episode.
  'file.video.set': ROLE.PROJECT_LEAD,
  // The timing mode changes how the whole file lays out and plays for
  // everyone. AQU-2204 (Sam, Oct 26): project lead and above choose it, per
  // file ("Follows source" / "Follows recordings"); it was the shared-settings
  // maintainer floor it had when it lived in Project Settings.
  'file.timing.set': ROLE.PROJECT_LEAD,
  // COMEANDSEE slice 2 (Q84): a lead switches a Dub to Text and audio — the
  // same floor as the language's own Delivers choice and the file's timing.
  'file.delivers.set': ROLE.PROJECT_LEAD,
  // A file's added references draw rows on its timeline for everyone who
  // opens it: shared layout, the floor of the file's timing.
  'file.references.set': ROLE.PROJECT_LEAD,
  // Sam, Dec 11: written with the line retimes of a timebase correction, so
  // the floor of `cell.retime`, raised with it while the timings are locked
  // (timing-authority.ts).
  'file.timebase.set': ROLE.CONTRIBUTOR,
  // Track structure IS file structure: renaming, reordering or regrouping a
  // track relayouts the timeline for every collaborator who opens the file —
  // the same rationale that put file.timing.set at this floor. Deliberately
  // NOT the floors file.rename (contributor) and file.video.set (project
  // lead) sit at; those are normal editing flow, this changes the shared layout.
  'file.track.set': ROLE.MAINTAINER,

  // AQU-2308 / AQU-2309: setting, renaming, resizing or removing a hand-set
  // milestone. A division relayouts the navigator for every collaborator who
  // opens the file, so it is shared layout rather than normal editing flow.
  // PROJECT_LEAD is the lowest rung the project's milestoneFloor can admit.
  // The tier itself — maintainer unless the project opens it — is applied on
  // the events route (db/shared/milestone-floor.ts), which is what rejects a
  // lead's write from a page that has not picked up a raised floor.
  'file.milestone.set': ROLE.PROJECT_LEAD,
  'file.milestone.remove': ROLE.PROJECT_LEAD,

  // AQU-476: mirror-engine kinds are server-emitted only (link-sync.ts calls
  // buildEventProjectionStmts directly in-process). The floor below is
  // nominal: a role floor cannot say "no client", so authorize() refuses
  // these kinds outright — see SERVER_ONLY_KINDS at the foot of this file.
  'source.cell.mirror': ROLE.MAINTAINER,
  'file.mirror': ROLE.MAINTAINER,
  'link.cursor.advance': ROLE.MAINTAINER,

  // AQU-478: repin ("accept upstream change as-is") asserts translation
  // correctness against a new source — same authority bar as validating,
  // per the design spec §12 permissions table. Bulk repin is gated higher
  // (project_lead 500) at the route/UI layer, not here — a single repin's
  // event-kind floor stays reviewer.
  'target.cell.repin': ROLE.REVIEWER,
}

/**
 * Kinds only the server writes. `link-sync.ts` builds the three mirror kinds
 * in-process and auth-worker inserts `project.link-source` itself, so none of
 * them has a legitimate caller on POST /events.
 *
 * A role floor is not enough to keep them off that route: a Maintainer's own
 * sync token clears MAINTAINER, and a posted `source.cell.mirror` would then
 * rewrite or tombstone a mirrored source cell past the live-mirror lock and
 * the project's source-text floor, and a large `upstream.seq` would make every
 * later real mirror of that cell a no-op. `authorize()` refuses the whole set
 * before any floor is read.
 *
 * `file.revision` is server-written too; dispatch.ts has refused it since
 * AQU-2459 and keeps doing so.
 */
export const SERVER_ONLY_KINDS: ReadonlySet<EventKind> = new Set<EventKind>([
  'source.cell.mirror',
  'file.mirror',
  'link.cursor.advance',
  'project.link-source',
])

export function isServerOnlyKind(kind: EventKind): boolean {
  return SERVER_ONLY_KINDS.has(kind)
}

export function requiredRoleFor(kind: EventKind): number {
  return REQUIRED_ROLE[kind]
}

/** Comment kinds whose authority floor is raised when the row belongs to
 *  someone else (the caller is not the comment's author). */
export type ForeignCommentKind = Extract<
  EventKind,
  'comment.edit' | 'comment.delete' | 'comment.resolve'
>

/**
 * AQU-999: authority floors for mutating a comment you did NOT author.
 *
 * These are DYNAMIC bumps on top of the static REQUIRED_ROLE floors above —
 * they apply only once the row's `author_id` is known to differ from the
 * caller. Self-mutation keeps the static COMMENTER (200) floor.
 *
 *   edit / delete — rewriting or removing another person's words is still
 *     MAINTAINER (600). Unchanged.
 *
 *   resolve — LOWERED to CONTRIBUTOR (400). Closing out a thread is thread
 *     bookkeeping, not a mutation of what anyone said: the body is untouched
 *     and the act is reversible by reopening. Translators working a file are
 *     exactly the people who settle the comments on it, so the maintainer bar
 *     made "Resolve" look broken for them — the client flipped the thread
 *     optimistically and the 403 flipped it back. Commenter (200) and
 *     Reviewer (300) still cannot resolve a thread they did not author.
 *
 * Both write paths — the /events perimeter (events/route.ts) and the external
 * Agent API emit path (external/emit-events-engine.ts) — read this table, so
 * the policy cannot drift between them.
 */
export const FOREIGN_COMMENT_ROLE: Record<ForeignCommentKind, number> = {
  'comment.edit': ROLE.MAINTAINER,
  'comment.delete': ROLE.MAINTAINER,
  'comment.resolve': ROLE.CONTRIBUTOR,
}

export function isForeignCommentKind(kind: EventKind): kind is ForeignCommentKind {
  return kind === 'comment.edit' || kind === 'comment.delete' || kind === 'comment.resolve'
}

export function requiredRoleForForeignComment(kind: ForeignCommentKind): number {
  return FOREIGN_COMMENT_ROLE[kind]
}

/** Human-readable name for a role level, for 403 reason strings. */
export function roleLabel(level: number): string {
  const match = Object.entries(ROLE).find(([, v]) => v === level)
  return match ? match[0].toLowerCase() : `role level ${level}`
}
