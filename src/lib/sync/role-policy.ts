/**
 * CLIENT MIRROR of sync-worker/src/events/role-policy.ts.
 *
 * The server is authoritative — it gates every event with `requiredRoleFor`
 * and returns 403 when the caller's role is too low. This mirror lets the
 * client refuse to *enqueue* an event the user provably can't perform, so a
 * guaranteed-403 never enters the durable outbox and wedges the queue (the
 * "impossible to arrive at" half of the outbox-wedge fix).
 *
 * Keep this table in lock-step with the server's REQUIRED_ROLE. If they drift,
 * the only cost is a redundant 403 (server still enforces) — never a security
 * hole — but drift defeats the point, so update both together.
 */

import { laneScopeTags } from "@/lib/lanes/scope-ids"
import { READ_WALL_MAINTAINER, type LaneIdentity } from "@/lib/lanes/read-wall"

export const ROLE = {
  VIEWER: 100,
  COMMENTER: 200,
  REVIEWER: 300,
  CONTRIBUTOR: 400,
  PROJECT_LEAD: 500,
  MAINTAINER: 600,
  OWNER: 700,
} as const

/** Minimum role level required to emit each event kind. Mirrors the server. */
const REQUIRED_ROLE: Record<string, number> = {
  // AQU-1068: create/delete/reorder sit at COMMENTER because this table is
  // the LOWEST reachable floor, not the operative one. Reorder is in the set
  // because it is the chain bookkeeping RIDING every add and remove
  // (handleAddLine/handleRemoveLine batch it in), and a floor that refused it
  // silently killed the whole batch.
  //
  // The project's `cellEditingFloor` decides who is actually offered these
  // actions, and since 2026-09-09 it decides it HERE — in the client's
  // affordances (cell-editing-gate.ts and its callers) rather than at the
  // server perimeter, which now enforces only one rule: a delete needs
  // MAINTAINER unless the cell is one a person added by hand. This table's own
  // rule applies unchanged: only block what is PROVABLY insufficient, and no
  // rank at or above the tier's lowest rung is — the tier decides, and this
  // table cannot see it.
  //
  // LOWERED FROM CONTRIBUTOR (Matthew's review, approved by Sam 2026-09-08)
  // in lock-step with the server, when the tier list grew Commenter and
  // Reviewer rungs. Leaving it at CONTRIBUTOR here would have been the worse
  // half of a drift: the server would admit a commenter's insert and this
  // mirror would refuse to enqueue it, so the button would do nothing at all
  // and never even produce the 403 that explains why.
  "source.cell.create": ROLE.COMMENTER,
  // AQU-2647: Contributor is the lowest rung sourceTextFloor can admit, in
  // lock-step with the server. The tier in force (default Maintainer) is what
  // actually decides; this mirror only stops a rank the setting can never allow.
  "source.cell.commit": ROLE.CONTRIBUTOR,
  "source.cell.delete": ROLE.COMMENTER,
  "source.cell.reorder": ROLE.COMMENTER,
  // AQU-1422 / AQU-2647: hiding a cell shares sourceTextFloor with a source
  // edit. The static floor matches source.cell.commit (Contributor). It is not
  // the create/delete/reorder trio at Commenter.
  //
  // THE MIRROR MATTERS HERE PARTICULARLY: this module fails OPEN on an unknown
  // kind, so a missing row would let a viewer's outbox enqueue a hide that the
  // server then 403s — the row would vanish optimistically and come back on
  // reload, which reads as data loss rather than as a refusal.
  "source.cell.visibility.set": ROLE.CONTRIBUTOR,
  // In lock-step with the server (sync-worker role-policy.ts): rewriting a
  // cell's markup under its translation is a lead's call.
  "source.cell.metadata.patch": ROLE.PROJECT_LEAD,
  // AQU-1767 phase 2: undo of a removal; the server adds "only who removed it, or a maintainer".
  "source.cell.restore": ROLE.COMMENTER,

  "target.cell.create": ROLE.CONTRIBUTOR,
  "target.cell.commit": ROLE.CONTRIBUTOR,
  "target.cell.delete": ROLE.CONTRIBUTOR,
  "target.cell.reorder": ROLE.CONTRIBUTOR,

  "cell.validate": ROLE.REVIEWER,
  "cell.unvalidate": ROLE.REVIEWER,

  "cell.waive": ROLE.CONTRIBUTOR,
  "cell.unwaive": ROLE.CONTRIBUTOR,

  "cell.audio.attach": ROLE.CONTRIBUTOR,
  "cell.audio.select": ROLE.CONTRIBUTOR,
  "cell.audio.remove": ROLE.CONTRIBUTOR,
  "cell.audio.rename": ROLE.CONTRIBUTOR,
  "cell.audio.trim": ROLE.CONTRIBUTOR,
  // AQU-2327: volume and fades need what a trim needs.
  "cell.audio.gain": ROLE.CONTRIBUTOR,
  "cell.audio.even": ROLE.CONTRIBUTOR,
  "cell.audio.place": ROLE.CONTRIBUTOR,
  // AQU-1767: cutting a take needs exactly what trimming it needs (Sam, 2026-10-12).
  "cell.audio.cut": ROLE.CONTRIBUTOR,
  // AQU-2492: undoing a cut needs what cutting it needed.
  "cell.audio.uncut": ROLE.CONTRIBUTOR,
  // AQU-646: project lead, not contributor. The pairings are settled during
  // setup and handed off; a contributor re-cutting one silently moves which
  // line a recording belongs to, for everyone.
  "cell.link.set": ROLE.PROJECT_LEAD,
  "cell.audio.measure": ROLE.CONTRIBUTOR,
  // AQU-490: REVIEWER, unlike every audio kind above it. Recording a take is
  // translator work; signing one off is review work, so these two sit with
  // cell.validate rather than with their audio neighbours.
  //
  // Listing them is not cosmetic: `canPerform` FAILS OPEN on a kind it does
  // not know, so without these a commenter's vote would sail into the outbox
  // to be 403'd by the server — the control muted for nobody and the write
  // rejected for everyone below the floor.
  "cell.audio.validate": ROLE.REVIEWER,
  "cell.audio.unvalidate": ROLE.REVIEWER,

  // AQU-777: attaching reference images to a cell is editing the cell's working
  // context, so it sits on the CONTRIBUTOR floor alongside the other per-cell
  // blob write (cell.audio.attach) rather than the COMMENTER one. Removal
  // carries the same floor — the issue asks for "a user with edit access".
  // Mirrored server-side in sync-worker/src/events/role-policy.ts.
  "cell.attachment.add": ROLE.CONTRIBUTOR,
  "cell.attachment.remove": ROLE.CONTRIBUTOR,

  "file.create": ROLE.PROJECT_LEAD,
  "file.rename": ROLE.CONTRIBUTOR,
  "file.corpus.set": ROLE.CONTRIBUTOR,
  "file.extension.set": ROLE.PROJECT_LEAD,
  // AQU-1569: a reorder changes the sidebar for EVERY member of the project,
  // so it sits with file.video.set ("project setup, not an edit") rather than
  // with the contributor-level file.rename / file.corpus.set, which change one
  // file's own label. Mirrored server-side in sync-worker role-policy.ts.
  "file.reorder": ROLE.PROJECT_LEAD,
  "file.delete": ROLE.PROJECT_LEAD,
  "file.restore": ROLE.PROJECT_LEAD,
  // AQU-2308 / AQU-2309: hand-set milestones. PROJECT_LEAD is the static
  // floor — the lowest rung the project's milestoneFloor can admit. The tier
  // itself (maintainer unless opened) is canSetMilestones, not this table.
  // This mirror matters more than it looks: `canPerform` fails OPEN on a kind
  // it has never heard of (see the AQU-646 note below), so without these two
  // rows the cell menu would offer "Set a new milestone…" to a contributor
  // and the server's 403 would be the only thing stopping them.
  "file.milestone.set": ROLE.PROJECT_LEAD,
  "file.milestone.remove": ROLE.PROJECT_LEAD,

  // These are the SELF floors — the bar to touch your own comment. Acting on
  // someone else's carries a second, higher floor; see FOREIGN_COMMENT_ROLE.
  // Terminology: CONTRIBUTOR buys a SUGGESTION (`term.create` status 'draft').
  // Every binding write additionally needs the org's `termbaseEditMinRole`,
  // which only the server can resolve — this client table is the optimistic
  // floor, and the server is the authority (sync-worker termbase-authority.ts).
  "term.create": ROLE.CONTRIBUTOR,
  "term.update": ROLE.CONTRIBUTOR,
  "term.delete": ROLE.CONTRIBUTOR,
  "term.approve": ROLE.CONTRIBUTOR,
  "term.reject": ROLE.CONTRIBUTOR,
  "comment.create": ROLE.COMMENTER,
  "comment.edit": ROLE.COMMENTER,
  "comment.delete": ROLE.COMMENTER,
  "comment.resolve": ROLE.COMMENTER,

  "cell.backtranslation.set": ROLE.CONTRIBUTOR,
  // AQU-1408 §1: correcting the gloss is the same act at a different grain.
  "cell.gloss.set": ROLE.CONTRIBUTOR,

  "assignment.create": ROLE.PROJECT_LEAD,
  "assignment.reassign": ROLE.PROJECT_LEAD,
  "assignment.unassign": ROLE.PROJECT_LEAD,

  // Timeline editor (mirrors server).
  "cell.retime": ROLE.CONTRIBUTOR,
  "cell.lane.retime": ROLE.CONTRIBUTOR,
  // AQU-646: the linked film is what the whole team times, records and reviews
  // against — project setup, not an edit.
  "file.video.set": ROLE.PROJECT_LEAD,
  // AQU-646: MISSING FROM THIS MIRROR until 2026-08-18, which is why the
  // character-import button appeared for everyone — `canPerform` fails open on
  // a kind it has never heard of, so the UI's own gate always said yes and the
  // server's 403 was the only thing stopping anyone.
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
  "cast.assign": ROLE.MAINTAINER,
  // AQU-2408: a hand-typed cell label is metadata, not casting. Project lead is
  // the LOWEST rung the project's `cellLabelFloor` tier can admit; the tier
  // itself (maintainer unless set otherwise) is enforced where the Label field
  // is drawn (src/lib/cell-label-gate.ts), like `cellEditingFloor`.
  "cell.label.set": ROLE.PROJECT_LEAD,
  // AQU-2204 (Sam, Oct 26): project lead and above choose what a file's
  // timeline follows ("Follows source" / "Follows recordings"), per file, for
  // everyone on it. Was maintainer (the Project Settings clearance it came from).
  "file.timing.set": ROLE.PROJECT_LEAD,
  // COMEANDSEE slice 2 (Q84): a lead switches what a Dub delivers — the floor
  // of the language's own Delivers choice and the file's timing.
  "file.delivers.set": ROLE.PROJECT_LEAD,
  // A file's added references draw rows on its timeline for everyone.
  "file.references.set": ROLE.PROJECT_LEAD,
  // Sam, Dec 11: written with a timebase correction's line retimes, so the
  // floor of cell.retime (raised with it while the timings are locked).
  "file.timebase.set": ROLE.CONTRIBUTOR,
  // Track structure IS file structure: a rename or reorder relayouts the
  // timeline for everyone who opens the file, so it sits with file.timing.set
  // rather than with file.rename (contributor) and file.video.set (project lead).
  "file.track.set": ROLE.MAINTAINER,

  // AQU-478: repin ("accept upstream change as-is") — same authority bar
  // as validating (spec §12). Bulk repin is gated higher (project_lead 500)
  // in the review-panel UI itself, not here.
  "target.cell.repin": ROLE.REVIEWER,
}

/**
 * Required role for a kind, or null when the kind is unknown to this mirror.
 * Returning null (rather than a default) keeps us fail-OPEN: an unmapped kind
 * is allowed through to the server, which stays authoritative. We never block
 * an action the mirror simply hasn't heard of.
 */
export function requiredRoleFor(kind: string): number | null {
  return REQUIRED_ROLE[kind] ?? null
}

/**
 * Whether a caller at `roleLevel` may emit `kind`.
 *
 * Fail-open by design: returns true when the role is unknown (null/undefined)
 * or the kind is unmapped. We only ever return false when we have a concrete
 * role AND a concrete requirement AND the role is below it — i.e. a 403 is
 * certain. This guard exists to prevent guaranteed-poison events, not to
 * replace server authorization.
 */
export function canPerform(kind: string, roleLevel: number | null | undefined): boolean {
  if (roleLevel == null) return true
  const required = requiredRoleFor(kind)
  if (required == null) return true
  return roleLevel >= required
}

/**
 * AQU-1565 follow-up: marking a clip as the file's SOURCE audio (the shared
 * programme recording every media row plays) is setting up the file, not
 * recording a line, so it sits with the source-side import writes at Project
 * Lead rather than with an ordinary take's CONTRIBUTOR floor. A payload
 * condition the per-kind table above cannot express, so it has its own
 * check. Mirrored server-side in sync-worker/src/events/authorize.ts.
 */
export const SOURCE_AUDIO_ATTACH_FLOOR: number = ROLE.PROJECT_LEAD

/** Same fail-open contract as `canPerform`: an unknown role is let through. */
export function canAttachSourceAudio(roleLevel: number | null | undefined): boolean {
  return roleLevel == null || roleLevel >= SOURCE_AUDIO_ATTACH_FLOOR
}

/**
 * AQU-2664 (Sam, Nov 19): may this person move a track's volume fader? A
 * `file.track.set` that sets ONLY `volumeDb` is held to a take's volume floor
 * (`cell.audio.gain`); every other track setting keeps `file.track.set`'s.
 * Mirrors sync-worker/src/events/track-editing-authority.ts `trackPatchRoleFloor`.
 */
export function canSetTrackVolume(roleLevel: number | null | undefined): boolean {
  return canPerform("cell.audio.gain", roleLevel)
}

/**
 * The kind whose floor an event is held to. A `file.track.set` whose patch
 * sets only `volumeDb` is held to `cell.audio.gain`'s (the fader); every other
 * event to its own kind's. Mirrors the server's `trackPatchRoleFloor`, so the
 * app never refuses a volume move the server would take (AQU-2798, Dec 1: a
 * contributor's film slider was refused here before it was ever sent).
 */
export function floorKindFor(kind: string, payload: unknown): string {
  if (kind !== "file.track.set") return kind
  const patch = typeof payload === "object" && payload !== null ? (payload as { patch?: unknown }).patch : undefined
  const keys = typeof patch === "object" && patch !== null && !Array.isArray(patch) ? Object.keys(patch) : []
  return keys.length > 0 && keys.every((k) => k === "volumeDb") ? "cell.audio.gain" : kind
}

/**
 * AQU-1000 — CLIENT MIRROR of the server's foreign-comment floors.
 *
 * `REQUIRED_ROLE` above is only half the comment policy. Every comment
 * mutation carries a SECOND floor that applies when the target comment was
 * written by somebody else: the server re-checks `author_id` against the
 * caller's username at the `/events` perimeter (`sync-worker/src/events/
 * route.ts`) and again on the external Agent API emit path
 * (`sync-worker/src/external/emit-events-engine.ts`), and 403s below this bar.
 *
 * The client mirrored only the static table, so the UI offered Resolve /
 * Close-with-reply / Reopen on threads the server was always going to refuse.
 * Because `useComments.resolveThread` flips `resolved` optimistically, the
 * thread visibly closed and then sprang back open — a promise the system
 * never intended to keep. Mirroring the foreign floor is what lets the UI
 * decide honestly, per thread, before it offers the control.
 *
 * `comment.resolve` sits at CONTRIBUTOR because closing a thread is
 * bookkeeping, not a rewrite of anyone's words: the body is untouched and the
 * act is reversible by reopening. `comment.edit` / `comment.delete` mutate
 * what another person actually said, so they stay at MAINTAINER.
 *
 * DEPENDENCY: the CONTRIBUTOR floor for foreign resolve is AQU-999's change
 * to the server (both write paths). Until that lands, the server still
 * enforces MAINTAINER here and a contributor's foreign resolve is refused —
 * so keep these two in lock-step, exactly as the mirror's header demands.
 */
/**
 * AQU-1002: CLIENT MIRROR of sync-worker/src/events/comment-floors.ts.
 *
 * The org-configurable half of comment policy. `createMinRole` is the bar to
 * open a thread or reply; `resolveMinRole` is the bar to resolve/reopen a
 * thread somebody ELSE opened (a thread's author always keeps the static
 * COMMENTER floor on their own thread, whatever the org sets).
 *
 * Same lock-step obligation as the tables above: the server re-resolves these
 * from `org_settings` on every write, so drift costs a redundant 403 rather
 * than a security hole — but it defeats the point, so update both together.
 */
export interface CommentFloors {
  createMinRole: number
  resolveMinRole: number
}

/** Floors in force when the org has expressed no preference. Matches the
 *  server's DEFAULT_COMMENT_FLOORS exactly: the pre-AQU-1002 behaviour. */
export const DEFAULT_COMMENT_FLOORS: CommentFloors = {
  createMinRole: ROLE.COMMENTER,
  resolveMinRole: ROLE.CONTRIBUTOR,
}

/**
 * AQU-1002: read the floors off a project record, defaulting each
 * independently. The single-project endpoint sends them; the list endpoint and
 * older servers do not, and a local/git-imported project has no org at all —
 * every one of those cases falls back to the stock defaults, which is the
 * behaviour that shipped before this setting existed.
 *
 * Out-of-ladder values are ignored rather than clamped, matching the server's
 * `coerceFloor`: a misconfigured floor is a no-op, never a lockout.
 */
export function commentFloorsFrom(project: {
  commentCreateMinRole?: number | null
  commentResolveMinRole?: number | null
} | null | undefined): CommentFloors {
  const pick = (raw: number | null | undefined, fallback: number): number => {
    if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback
    if (raw < ROLE.VIEWER || raw > ROLE.OWNER) return fallback
    return raw
  }
  return {
    createMinRole: pick(project?.commentCreateMinRole, DEFAULT_COMMENT_FLOORS.createMinRole),
    resolveMinRole: pick(project?.commentResolveMinRole, DEFAULT_COMMENT_FLOORS.resolveMinRole),
  }
}

export const FOREIGN_COMMENT_ROLE: Record<string, number> = {
  "comment.resolve": ROLE.CONTRIBUTOR,
  "comment.edit": ROLE.MAINTAINER,
  "comment.delete": ROLE.MAINTAINER,
}

/**
 * Minimum role to act on a comment kind that somebody ELSE authored, or null
 * when the kind carries no foreign floor (fail-open, as `requiredRoleFor`).
 */
export function foreignRoleFor(kind: string): number | null {
  return FOREIGN_COMMENT_ROLE[kind] ?? null
}

/**
 * AQU-1000: the floor that actually applies to `kind` for this caller on this
 * comment — the self floor when they wrote it, the (higher) foreign floor when
 * they did not. Returns null when nothing is provably required, matching
 * `requiredRoleFor`'s fail-open contract.
 *
 * `isOwnComment` is deliberately a caller-supplied boolean rather than a pair
 * of usernames: the drawer compares a thread's root author, the Comments page
 * compares a record's `authorId`, and both already hold the session username.
 */
export function effectiveCommentRoleFor(
  kind: string,
  isOwnComment: boolean,
  floors: CommentFloors = DEFAULT_COMMENT_FLOORS,
): number | null {
  const self = requiredRoleFor(kind)

  // AQU-1002: the org's configurable floors take part as RAISES on top of the
  // static table, never as reductions below it — `Math.max` throughout. The
  // client gate's rule is unchanged: only ever refuse what the server would
  // provably refuse, so a floor the client hasn't loaded yet can only make the
  // UI more permissive, never wrongly closed.
  if (kind === 'comment.create') {
    return self == null ? floors.createMinRole : Math.max(self, floors.createMinRole)
  }

  if (isOwnComment) return self

  // Resolving somebody else's thread is the configurable one; edit/delete keep
  // their static FOREIGN_COMMENT_ROLE maintainer floor.
  const foreign =
    kind === 'comment.resolve' ? floors.resolveMinRole : foreignRoleFor(kind)
  if (foreign == null) return self
  if (self == null) return foreign
  return Math.max(self, foreign)
}

/**
 * AQU-1000: whether `roleLevel` may perform `kind` on a comment, accounting
 * for who wrote it.
 *
 * Fail-open on an unknown role (null = a local / git-imported project with no
 * sync role), same contract as `canPerform` — we only ever return false when a
 * 403 is certain, because the server remains the security boundary. The point
 * here is honesty in the UI, not enforcement.
 */
export function canMutateComment(
  kind: string,
  roleLevel: number | null | undefined,
  isOwnComment: boolean,
  floors: CommentFloors = DEFAULT_COMMENT_FLOORS,
): boolean {
  if (roleLevel == null) return true
  const required = effectiveCommentRoleFor(kind, isOwnComment, floors)
  if (required == null) return true
  return roleLevel >= required
}

/**
 * AQU-581: the caller's own lane-delegate grant — the org's
 * `allowScopedLaneAssignment` setting plus the caller's own lane/file scopes
 * (AQU-553). Passed as one object so the two halves can never drift apart at
 * a call site: the setting alone grants nothing, and scopes alone grant
 * nothing.
 */
export interface LaneDelegateGrant {
  allowScopedLaneAssignment: boolean
  scopes: ReadonlyArray<{ kind: "lane" | "file"; value: string }>
}

/**
 * The lane values a delegate grant covers — empty when it grants nothing
 * (setting off, or the caller carries no lane scopes). Exported so the assign
 * UI can restrict its lane picker to exactly these, rather than offering a
 * lane the submit check would then refuse.
 */
export function laneDelegateLanes(grant: LaneDelegateGrant | undefined): string[] {
  if (!grant?.allowScopedLaneAssignment) return []
  return grant.scopes.filter((s) => s.kind === "lane").map((s) => s.value)
}

/** True when the grant confers assignment authority in at least one lane. */
function isLaneDelegate(grant: LaneDelegateGrant | undefined): boolean {
  return laneDelegateLanes(grant).length > 0
}

/**
 * AQU-496: whether the assign-work UI (AssignModal / AssignWork) should be
 * offered at all, given the caller's role and the org's `allowSelfAssignment`
 * setting. AQU-581 adds a second way in: a lane-scoped delegate. Mirrors the
 * carve-outs enforced server-side in `sync-worker/src/events/authorize.ts` —
 * UX gate only, never the security boundary; the server re-checks
 * independently on every `assignment.create`.
 *
 * A caller at the org's assignmentMinRole can open it for any assignee.
 * Below that floor, CONTRIBUTOR+ can open it only under one of the org's two
 * carve-outs — and opening is not submitting either way:
 * `canSubmitAssignment` narrows a self-assigner to themselves, and a lane
 * delegate to the lanes their grant names.
 */
export function canOpenAssignUi(
  roleLevel: number | null | undefined,
  allowSelfAssignment: boolean,
  assignmentMinRole: number = ROLE.PROJECT_LEAD,
  laneDelegate?: LaneDelegateGrant,
): boolean {
  if (roleLevel == null) return false
  if (roleLevel >= assignmentMinRole) return true
  if (roleLevel < ROLE.CONTRIBUTOR) return false
  return allowSelfAssignment || isLaneDelegate(laneDelegate)
}

/**
 * AQU-496 / AQU-581: whether `roleLevel` may submit `assignment.create`
 * assigning `assigneeUserId` in lane `lane`. Callers at assignmentMinRole may
 * assign anyone, anywhere. Below-floor callers get in one of two ways,
 * mirroring the two server carve-outs in
 * `sync-worker/src/events/authorize.ts`:
 *
 *   1. AQU-496 self-assign — `assigneeUserId === callerUserId`, while the org
 *      has `allowSelfAssignment` on.
 *   2. AQU-581 lane delegate — assigning ANYONE, but only in a lane the org
 *      scoped this caller to, and only while `allowScopedLaneAssignment` is
 *      on. `lane` is the assignment's target-language lane ('' = default);
 *      omitting it means the default lane, matching the server's read of an
 *      absent `payload.targetLang`.
 *
 * UX gate only — the server re-checks independently on every event.
 */
export function canSubmitAssignment(
  roleLevel: number | null | undefined,
  allowSelfAssignment: boolean,
  callerUserId: number | null | undefined,
  assigneeUserId: number,
  assignmentMinRole: number = ROLE.PROJECT_LEAD,
  laneDelegate?: LaneDelegateGrant,
  lane: string = "",
): boolean {
  if (roleLevel == null) return false
  if (roleLevel >= assignmentMinRole) return true
  if (roleLevel < ROLE.CONTRIBUTOR) return false
  if (allowSelfAssignment && callerUserId != null && callerUserId === assigneeUserId) return true
  return laneDelegateLanes(laneDelegate).includes(lane)
}

/**
 * AQU-608: whether the editor's TARGET-tag lane switcher is interactive for
 * `roleLevel`. Switching the active translation lane is a maintainer-and-above
 * affordance — every role below maintainer (translators/reviewers/leads) stays
 * in the lane they're on and sees the target-language tag as a static pill, not
 * a dropdown.
 *
 * This is a pure client-side UI gate: selecting a lane emits no event and hits
 * no server endpoint, so there is no server mirror to keep in lock-step. It is
 * intentionally stricter than any event role bar in this file. Fail-CLOSED (an
 * unknown/absent role never gets the switcher) precisely because there is no
 * server backstop here — unlike `canPerform`, which fails open because the
 * server re-checks.
 */
export function canSwitchLanes(roleLevel: number | null | undefined): boolean {
  return roleLevel != null && roleLevel >= ROLE.MAINTAINER
}

/**
 * The lanes a member below maintainer may open and switch between: their own
 * lane scopes (AQU-553), in the project's lane order. AQU-608 kept the lane
 * switcher from everyone below MAINTAINER so a translator stays on the lane
 * their assignment opens — but a member the org has LIMITED to certain lanes
 * then opened on the default lane, often the one lane outside their limit,
 * with no way to reach their own. A lane coordinator (AQU-581) could hand out
 * Spanish chapters yet not open the Spanish lane to look at them.
 *
 * `null` when the AQU-608 rule stands unchanged: a MAINTAINER+ (every lane,
 * via `canSwitchLanes`), or a member with no lane scopes (their assigned
 * lane). A project lead with lane scopes is limited to those lanes. A scope
 * naming no lane the project has yields `[]`: nothing to move to.
 */
export function scopedLanesFor(
  roleLevel: number | null | undefined,
  scopes: ReadonlyArray<{ kind: string; value: string }> | null | undefined,
  lanes: readonly string[],
  /**
   * AQU-1607: the project's lane rows, which turn the lane ids a scope now
   * holds into the tags `lanes` is written in. Omitted (a caller with no lane
   * rows loaded yet) compares the stored value to the tag, which is what a
   * scope meant before lane ids.
   */
  laneRows?: readonly LaneIdentity[] | null,
): string[] | null {
  if (canSwitchLanes(roleLevel)) return null
  if (roleLevel != null && roleLevel >= READ_WALL_MAINTAINER) return null
  const laneScopes = (scopes ?? []).filter((s) => s.kind === "lane").map((s) => s.value)
  if (laneScopes.length === 0) return null
  const allowed = laneScopeTags(laneScopes, laneRows ?? [])
  return lanes.filter((lane) => allowed.has(lane))
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-1086: the org-configurable project-language edit floor.
//
// CLIENT MIRROR of auth-worker's DEFAULT_LANGUAGE_EDIT_MIN_ROLE /
// getLanguageEditMinRoleForProject (services/org-permissions.ts). The server
// re-resolves the floor on every language write, so this is an affordance
// value used to disable controls — never authority.
//
// The default is PROJECT_LEAD when the org has not stored a floor (AQU-984).
// A stored `languageEditMinRole`, including an explicit MAINTAINER, is kept.
// Deliberately the same default as the termbase floor (glossary-view.ts).
// ──────────────────────────────────────────────────────────────────────────

/** Floor for editing a project's languages when the org hasn't configured one. */
export const DEFAULT_LANGUAGE_EDIT_MIN_ROLE = ROLE.PROJECT_LEAD

/** Clamp an org-configured language floor to the role ladder, else the default. */
export function resolveLanguageEditFloor(minRole?: number | null): number {
  if (typeof minRole !== "number" || !Number.isFinite(minRole)) {
    return DEFAULT_LANGUAGE_EDIT_MIN_ROLE
  }
  if (minRole < 100 || minRole > 700) return DEFAULT_LANGUAGE_EDIT_MIN_ROLE
  return minRole
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-2304: the org-configurable import floor.
//
// CLIENT MIRROR of sync-worker/src/events/import-authority.ts
// (resolveImportMinRole / DEFAULT_IMPORT_MIN_ROLE) and auth-worker's
// DEFAULT_IMPORT_MIN_ROLE. The server re-resolves the floor on every
// `file.create`, so this is an affordance value — never authority.
//
// It is NOT a row in REQUIRED_ROLE above, and must not become one: that table
// is static, and this floor is per-org. `file.create`'s entry there stays
// PROJECT_LEAD (the lowest reachable bar, which the server also keeps), and
// the org's value is applied ON TOP by whoever holds the project's resolved
// policy — see `canImportSourceFiles` and src/lib/sync/project-org-policy.ts.
// A surface that asks `canPerform("file.create", …)` alone is asking the
// pre-AQU-2304 question and will offer an import the server refuses.
// ──────────────────────────────────────────────────────────────────────────

/** Floor for importing a new source file when the org hasn't configured one. */
export const DEFAULT_IMPORT_MIN_ROLE = ROLE.PROJECT_LEAD

/** Clamp an org-configured import floor to the role ladder, else the default. */
export function resolveImportFloor(minRole?: number | null): number {
  if (typeof minRole !== "number" || !Number.isFinite(minRole)) {
    return DEFAULT_IMPORT_MIN_ROLE
  }
  if (minRole < 100 || minRole > 700) return DEFAULT_IMPORT_MIN_ROLE
  return minRole
}

/**
 * Whether `roleLevel` may bring a NEW source file into the project — the
 * static `file.create` floor AND the org's configurable one, which only ever
 * raises it (`Math.max`, the same direction the comment floors take).
 *
 * Fail-open on an unknown role, exactly as `canPerform`: a local or
 * git-imported project has no sync role and no org floor to apply.
 */
export function canImportSourceFiles(
  roleLevel: number | null | undefined,
  importMinRole: number = DEFAULT_IMPORT_MIN_ROLE,
): boolean {
  if (roleLevel == null) return true
  if (!canPerform("file.create", roleLevel)) return false
  return roleLevel >= resolveImportFloor(importMinRole)
}

/**
 * The floor a denial message should name for a refused source import: the
 * higher of the static `file.create` bar and the org's. A lead refused by an
 * org at Maintainer must be told "Maintainer", not "Project lead".
 */
export function importDenialFloor(
  importMinRole: number = DEFAULT_IMPORT_MIN_ROLE,
): number {
  return Math.max(
    requiredRoleFor("file.create") ?? DEFAULT_IMPORT_MIN_ROLE,
    resolveImportFloor(importMinRole),
  )
}

// ──────────────────────────────────────────────────────────────────────────
// AQU-2476: the org-configurable export floor, for server-only downloads.
//
// CLIENT MIRROR of sync-worker/src/events/export-floor.ts. The server
// re-resolves the floor on every original download, so this is an affordance
// value — never authority.
//
// An unset, non-numeric, or off-ladder value is MAINTAINER (600), the same
// reading as the route. That is the opposite of `canExport`, which treats an
// unset floor as "no client gate" because the Export dialog's client-side
// formats really do work below it. Download original has no client-side half,
// so it has to use this resolver. Unknown-and-not-read-yet resolves like
// unset: the only answer that changes once the org's settings land is an org
// that lowered the floor.
// ──────────────────────────────────────────────────────────────────────────

/** Floor for downloading an imported original when the org hasn't configured one. */
export const DEFAULT_EXPORT_MIN_ROLE = ROLE.MAINTAINER

/** Clamp an org-configured export floor to the role ladder, else Maintainer. */
export function resolveExportFloor(minRole?: number | null): number {
  if (typeof minRole !== "number" || !Number.isFinite(minRole)) {
    return DEFAULT_EXPORT_MIN_ROLE
  }
  if (minRole < ROLE.VIEWER || minRole > ROLE.OWNER) return DEFAULT_EXPORT_MIN_ROLE
  return minRole
}

/**
 * Whether `roleLevel` may download an imported original. The org's floor,
 * defaulting to Maintainer — there is no separate static bar, and the org
 * may lower it.
 *
 * Fail-open on an unknown role, exactly as `canPerform`: a local project
 * has no sync role and no org floor to apply.
 */
export function canDownloadOriginals(
  roleLevel: number | null | undefined,
  exportMinRole?: number | null,
): boolean {
  if (roleLevel == null) return true
  return roleLevel >= resolveExportFloor(exportMinRole)
}
