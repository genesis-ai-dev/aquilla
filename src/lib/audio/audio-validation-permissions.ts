// AQU-490: turning a cell's audio into the takes the validation control draws,
// with the project's policy already applied.
//
// ONE adapter, because five surfaces mount that control — the gutter, the take
// block, the recorder's take list, the timeline chip and the voice panel — and
// each of them asking "may I validate this?" in its own words is how the five
// end up disagreeing. The server asks the same question again in route.ts and
// is the actual authority; this exists so the UI does not offer a vote that is
// about to be refused, and can say why.
import type { ProjectRecord } from "@/lib/parsers/types"
import type { AudioValidationTake } from "@/components/cell/AudioValidationControl"
import {
  pieceGroupOf,
  selectedDubTakes,
  type AudioAttachmentOut,
  type CellAudioEntry,
} from "@/lib/sync/cell-audio-read-types"
// AQU-1571: one floor table for text and audio, as the server keeps one.
import { VALIDATION_ROLE_FLOOR } from "@/lib/review/text-validation-policy"
import { canPerform, requiredRoleFor } from "@/lib/sync/role-policy"
import { pieceNames } from "@/lib/audio/take-groups"
import { roleNameKey, type RoleT } from "@/lib/frontier/roles"

/**
 * The shape every surface actually holds: a row of the editor's `CellData`,
 * whose attachments are keyed BY audio id rather than carrying one.
 *
 * Converting here rather than at five call sites keeps the difference between
 * the wire shape and the editor's shape in one place — and it is a real
 * difference, not a formality: the key is the id, so a converter that forgot
 * to put it back would produce takes the control could name but never vote on.
 */
export interface CellLikeAudio {
  // Deliberately permissive on nullability: the editor's CodexCellAttachment
  // spells an absent voice `undefined` and the wire's AudioAttachmentOut
  // spells it `null`, and both are valid inputs here. Narrowing to one would
  // force a cast at whichever call site held the other.
  attachments?: Record<string, {
    slot?: string
    label?: string | null
    voiceId?: string | null
    role?: "dub" | "source"
    validatorCount?: number
    validators?: string[]
    /** AQU-2296: username → when they validated this take (ms). */
    validatorDecidedTs?: Record<string, number>
    /** AQU-2733: which of `validators` is the recorder's automatic vote. */
    autoValidators?: string[]
    recordedBy?: string | null
    /** AQU-1767: the take a piece was cut from, and where it starts in the clip. */
    pieceOf?: string | null
    trimStartMs?: number | null
    isDeleted?: boolean
  }>
  selectedBySlot?: Record<string, string>
  selectedAudioId?: string | null
  selectedGeneratedVoiceAudioId?: string | null
}

export function audioEntryFromCell(cell: CellLikeAudio | undefined): CellAudioEntry | undefined {
  if (!cell?.attachments) return undefined
  const attachments: Record<string, AudioAttachmentOut> = {}
  for (const [audioId, att] of Object.entries(cell.attachments)) {
    // AQU-1767: a removed piece is not one of the line's takes any more.
    if (att.isDeleted) continue
    attachments[audioId] = {
      audioId,
      url: "",
      slot: att.slot ?? "recording",
      mimeType: null,
      voiceId: att.voiceId ?? null,
      referenceAudioId: null,
      durationMs: null,
      label: att.label ?? null,
      // AQU-1767: carried so a cut take's pieces are found and ordered — every
      // piece is a take this line's approval is measured over.
      trimStartMs: att.trimStartMs ?? null,
      trimEndMs: null,
      ...(att.pieceOf ? { pieceOf: att.pieceOf } : {}),
      ...(att.role ? { role: att.role } : {}),
      ...(att.validatorCount != null ? { validatorCount: att.validatorCount } : {}),
      ...(att.validators ? { validators: att.validators } : {}),
      // AQU-2296: the stamps ride with the names, or the popover has names
      // and no dates — which is how it shipped the first time.
      ...(att.validatorDecidedTs ? { validatorDecidedTs: att.validatorDecidedTs } : {}),
      // AQU-2733: so every surface can tell your automatic vote from your own.
      ...(att.autoValidators ? { autoValidators: att.autoValidators } : {}),
      ...(att.recordedBy !== undefined ? { recordedBy: att.recordedBy } : {}),
    }
  }
  return {
    attachments,
    selectedBySlot: cell.selectedBySlot,
    selectedAudioId: cell.selectedAudioId ?? null,
    selectedGeneratedVoiceAudioId: cell.selectedGeneratedVoiceAudioId ?? null,
    audioTimings: {},
  }
}

export interface AudioValidationPolicy {
  /** The viewer's project role level, or null for a local/git project. */
  roleLevel: number | null
  username: string
}

export interface TakeBlock {
  /** May the viewer validate audio anywhere in this project? */
  canValidate: boolean
  /** Why not — a translated string, or null when they can. */
  reason: "role" | "allowlist" | null
}

/**
 * The project-wide half of the question: role floor (the server's Reviewer
 * floor for an audio vote, or the project's minimum if higher), then the
 * named-validator allowlist. Neither depends on which take is being looked
 * at, so it is resolved once per project rather than once per take.
 */
/**
 * The lowest role that may cast an audio vote here. AQU-2588: the higher of
 * the event's own floor (Reviewer, which the server applies to every audio
 * vote) and the project's minimum. The project's alone left a project with no
 * minimum offering Approve to a Viewer, whose press the server then refused.
 * One function, so the check and the sentence naming it cannot disagree.
 */
export function audioVoteFloor(
  project: Pick<ProjectRecord, "validationRoleFloorAudio"> | null | undefined,
): number {
  const floorName = project?.validationRoleFloorAudio
  return Math.max(
    requiredRoleFor("cell.audio.validate") ?? 0,
    (floorName ? VALIDATION_ROLE_FLOOR[floorName] : undefined) ?? 0,
  )
}

export function audioValidationScope(
  project: Pick<ProjectRecord, "validationRoleFloorAudio" | "validationNamedUsersAudio">,
  policy: AudioValidationPolicy,
): TakeBlock {
  // A local or git project has no role ladder at all; everything is allowed,
  // exactly as it is for text.
  if (policy.roleLevel !== null) {
    if (policy.roleLevel < audioVoteFloor(project)) {
      return { canValidate: false, reason: "role" }
    }
  }
  const allowlist = project.validationNamedUsersAudio
  if (allowlist && allowlist.length > 0 && !allowlist.includes(policy.username)) {
    return { canValidate: false, reason: "allowlist" }
  }
  return { canValidate: true, reason: null }
}

/**
 * May the viewer validate THIS take, given the project-wide answer?
 *
 * The extra question is self-validation, and it turns on who RECORDED the
 * take — not who last touched it. `recordedBy` is absent on takes whose attach
 * event is gone, and absent is UNKNOWN: it must never match the viewer, or
 * turning self-validation off would lock everybody out of exactly the oldest
 * recordings.
 */
export function canValidateTake(
  take: Pick<AudioAttachmentOut, "recordedBy">,
  project: Pick<ProjectRecord, "allowSelfValidationAudio">,
  scope: TakeBlock,
  username: string,
): { canValidate: boolean; reason: "role" | "allowlist" | "self" | null } {
  if (!scope.canValidate) return { canValidate: false, reason: scope.reason }
  if (project.allowSelfValidationAudio === false) {
    const recorder = take.recordedBy
    if (recorder != null && recorder !== "" && recorder === username) {
      return { canValidate: false, reason: "self" }
    }
  }
  return { canValidate: true, reason: null }
}

/**
 * The takes the control draws for one cell, policy applied.
 *
 * `reasonText` translates the refusal; callers pass their `t`. Returning the
 * reason as a tag rather than a string keeps this module free of i18n, which
 * is what lets it be tested as a pure function.
 */
export function audioValidationTakes(
  entry: CellAudioEntry | undefined,
  project: Pick<
    ProjectRecord,
    "validationRoleFloorAudio" | "validationNamedUsersAudio" | "allowSelfValidationAudio"
  >,
  policy: AudioValidationPolicy,
  reasonText: (reason: "role" | "allowlist" | "self") => string,
): AudioValidationTake[] {
  if (!entry) return []
  const scope = audioValidationScope(project, policy)
  // AQU-2588: taking back your own vote is the event's role floor and nothing
  // else, as on the server (route.ts applies the project's minimum, its named
  // list and self-validation to casting a vote only). Project-wide, like the
  // scope, so it is resolved once.
  const canWithdraw = canPerform("cell.audio.unvalidate", policy.roleLevel)
  // AQU-1767: a piece goes by its take's name, numbered by where it sits.
  const names = pieceNames(Object.values(entry.attachments))
  const selected = selectedDubTakes(entry)
  // Slice 3A: which of them are pieces of a cut take (a group with more than
  // one member), so a surface can keep each piece's approval its own.
  const groupSize = new Map<string, number>()
  for (const take of selected) {
    const group = pieceGroupOf(take, take.audioId)
    groupSize.set(group, (groupSize.get(group) ?? 0) + 1)
  }
  return selected.map((take) => {
    const verdict = canValidateTake(take, project, scope, policy.username)
    const group = pieceGroupOf(take, take.audioId)
    return {
      audioId: take.audioId,
      ...((groupSize.get(group) ?? 0) > 1 ? { pieceOf: group } : {}),
      label: names.get(take.audioId) ?? take.label ?? null,
      slot: take.slot,
      validatorCount: take.validatorCount ?? 0,
      validators: take.validators ?? [],
      validatorDecidedTs: take.validatorDecidedTs ?? {},
      ...(take.autoValidators?.length ? { autoValidators: take.autoValidators } : {}),
      isGenerated: Boolean(take.voiceId),
      canValidate: verdict.canValidate,
      ...(verdict.reason ? { blockedReason: reasonText(verdict.reason) } : {}),
      canWithdraw,
    }
  })
}

/**
 * Your vote on a take: none, the automatic one the app cast for you when you
 * recorded it (AQU-2733), or one you gave yourself. The automatic one shows as
 * your approval, but it is not your verdict, so every approve control treats
 * it as not yet given: a press turns it into your own approval instead of
 * taking it away, and a batch approve replaces it.
 */
export type MyTakeVote = "none" | "auto" | "mine"

export function myTakeVote(
  take: { validators?: readonly string[] | null; autoValidators?: readonly string[] | null } | null | undefined,
  username: string,
): MyTakeVote {
  if (!take || !(take.validators ?? []).includes(username)) return "none"
  return (take.autoValidators ?? []).includes(username) ? "auto" : "mine"
}

/**
 * Whether the viewer may vote on ONE take, and whether they have: what the
 * timeline's right-click menu asks of the chip it opened on. A piece of a cut
 * take answers for itself alone (decision 7, replacing Sam's 2026-10-15 ruling
 * that a piece answered for its whole take). A take the line does not measure
 * (not selected, or the source clip) takes no vote.
 *
 * `voted` is a vote you gave yourself; your automatic vote on your own fresh
 * take is `auto` instead (AQU-2733), so "Approve" is still offered and turns
 * it into yours.
 *
 * `canVote` is whether the press the menu would offer is allowed: taking the
 * vote back when they have one (`canWithdraw`), casting one when they have not
 * (`canValidate`). AQU-2588: it used to be `canValidate` for both, which hid
 * "Remove approval" from a Reviewer below a higher project minimum, or on
 * their own recording after self-validation was turned off — removals the
 * server accepts.
 *
 * AQU-2585: a take the line measures but the viewer may not vote on says why
 * (`refusal`), so the menu greys the item with that reason instead of hiding
 * it: the project's audio floor or named validators, no self-approval
 * (`reasonText` translates them), or, before those pass, a file outside the
 * viewer's assignment (`outOfScope`, already translated), which refuses a
 * removal as well as a vote. `voted` stays the truth either way, so a refused
 * removal is greyed as "Remove", not as "Approve".
 */
export function takeVoteState(
  entry: CellAudioEntry | undefined,
  project: Parameters<typeof audioValidationTakes>[1],
  policy: AudioValidationPolicy,
  audioId: string,
  opts: {
    reasonText?: (reason: "role" | "allowlist" | "self") => string
    outOfScope?: string | null
  } = {},
): { canVote: boolean; voted: boolean; auto: boolean; refusal?: string } {
  const take = audioValidationTakes(entry, project, policy, opts.reasonText ?? (() => ""))
    .find((x) => x.audioId === audioId)
  if (!take) return { canVote: false, voted: false, auto: false }
  const mine = myTakeVote(take, policy.username)
  const voted = mine === "mine"
  const auto = mine === "auto"
  // A refused removal is only ever the role floor, which the cast's own
  // reason (`blockedReason`, the role's) already names.
  const allowed = voted ? take.canWithdraw : take.canValidate
  const refusal = !allowed ? take.blockedReason : opts.outOfScope ?? undefined
  if (!allowed || refusal) return { canVote: false, voted, auto, ...(refusal ? { refusal } : {}) }
  return { canVote: true, voted, auto }
}

/** Where a take a line's audio check stands for LIVES: the row's own cell, or
 *  the heard line (a cue in the audio-cue sibling) that performs the line. */
export interface TakeOwner {
  fileId: string
  cellId: string
}

export interface LineValidation {
  takes: AudioValidationTake[]
  /** audioId → the cell a vote on that take is cast against. */
  ownerOf: ReadonlyMap<string, TakeOwner>
}

type OwnedCell = CellLikeAudio & { id: string; fileId: string }

/** The line's own dub track before added ones, as the timeline stacks them. */
function mainTrackFirst(takes: AudioValidationTake[]): AudioValidationTake[] {
  const main = (take: AudioValidationTake) => take.slot === "recording" || take.slot === "generatedVoice"
  return [...takes.filter(main), ...takes.filter((take) => !main(take))]
}

/**
 * The takes a LINE's audio check stands for, and where each one lives.
 *
 * In a dubbing file a subtitle line's recordings are not on it: they hang off
 * the heard lines that perform it — cues in the hidden audio-cue sibling. A
 * check that read the row alone therefore found nothing: every subtitle line
 * said "No audio to validate", and a vote cast on the heard line's take in the
 * Recording tab never showed on it (Sam, 2026-09-30). So a line's set is its
 * own selected takes plus, for every heard line performing it, that heard
 * line's selected take(s) — each named by what the heard line says (`nameOf`),
 * so the hover list can tell two parts of one line apart — and `ownerOf` says
 * which cell a vote on each goes to.
 *
 * Takes on more than one track are named by their track AND their own name —
 * "Target audio · Take 1", "Track · Take 1" — since every track numbers its
 * own takes and two "Take 1"s told the reader nothing (Sam, 2026-09-30).
 * `trackNameOf` names the track a take sits on, as the timeline does.
 *
 * A heard line nobody has recorded yet (a line split across two, one of them
 * done) joins the set as an UNRECORDED member. It can take no vote, and it
 * keeps the line from reading fully validated — a row must never read
 * validated while part of it is silent without saying so (the dubbing rule
 * of 2026-09-20).
 *
 * With no heard lines this is `audioValidationTakes` on the row, every
 * owner the row itself.
 */
export function lineValidationTakes<C extends OwnedCell>(
  cell: OwnedCell,
  heardLines: ReadonlyArray<{ cell: C; hasTake: boolean }> | null | undefined,
  project: Pick<
    ProjectRecord,
    "validationRoleFloorAudio" | "validationNamedUsersAudio" | "allowSelfValidationAudio"
  >,
  policy: AudioValidationPolicy,
  reasonText: (reason: "role" | "allowlist" | "self" | "unrecorded") => string,
  nameOf: (cue: C) => string,
  trackNameOf: (owner: OwnedCell, slot: string) => string,
  /** The app's own "Take N" in the reader's language: joined into a longer
   *  label here, it can no longer be recognised where the label is shown. */
  takeNameOf: (label: string | null) => string | null = (label) => label,
): LineValidation {
  const takes: AudioValidationTake[] = []
  const ownerOf = new Map<string, TakeOwner>()
  const add = (owner: OwnedCell, take: AudioValidationTake) => {
    if (ownerOf.has(take.audioId)) return
    ownerOf.set(take.audioId, { fileId: owner.fileId, cellId: owner.id })
    takes.push(take)
  }
  // "Track · Take 1", or just the track for a take with no name of its own.
  const onTrack = (owner: OwnedCell, take: AudioValidationTake) =>
    [trackNameOf(owner, take.slot), takeNameOf(take.label)].filter(Boolean).join(" · ")
  const own = mainTrackFirst(audioValidationTakes(audioEntryFromCell(cell), project, policy, reasonText))
  for (const take of own) {
    add(cell, own.length > 1 ? { ...take, label: onTrack(cell, take) } : take)
  }
  for (const { cell: cue, hasTake } of heardLines ?? []) {
    const name = nameOf(cue)
    if (!hasTake) {
      add(cue, {
        audioId: `unrecorded:${cue.id}`,
        label: name,
        slot: "recording",
        validatorCount: 0,
        validators: [],
        isGenerated: false,
        canValidate: false,
        blockedReason: reasonText("unrecorded"),
        canWithdraw: false,
        unrecorded: true,
      })
      continue
    }
    const heard = mainTrackFirst(audioValidationTakes(audioEntryFromCell(cue), project, policy, reasonText))
    for (const take of heard) {
      // A heard line with takes on more than one track: its words, then which
      // track and which take, or the two would read the same.
      const label = heard.length > 1 ? `${name} · ${onTrack(cue, take)}` : name
      add(cue, { ...take, label })
    }
  }
  return { takes, ownerOf }
}

/**
 * The refusal, as a sentence. Every surface needs the same ones, so the
 * mapping lives here rather than in five lambdas that could drift apart.
 *
 * AQU-2585 (browser pass, Nov 27): a project rule names itself, read from
 * the same settings `audioValidationScope` checks: the role floor names the
 * lowest role that may validate, and the named-validator list says that only
 * the people the project's settings name may. Both used to say only "Audio
 * validation unavailable", which left the person nowhere to go.
 *
 * The role named is the floor the check applies (`audioVoteFloor`): with no
 * project minimum, or one this client cannot read, that is Reviewer
 * (AQU-2588), so a Viewer or Commenter is told who validates. Only a level
 * with no name keeps the plain sentence.
 */
export function audioBlockedReason(
  t: RoleT,
  project: Pick<ProjectRecord, "validationRoleFloorAudio"> | null | undefined,
): (reason: "role" | "allowlist" | "self" | "unrecorded") => string {
  const floorKey = roleNameKey(audioVoteFloor(project))
  return (reason) => reason === "self"
    ? t("editor.audioValidation.ownRecordingTooltip")
    : reason === "unrecorded"
      ? t("editor.audioValidation.partNotRecordedTooltip")
      : reason === "allowlist"
        ? t("editor.audioValidation.namedValidatorsOnlyTooltip")
        : floorKey
          ? t("editor.audioValidation.roleFloorTooltip", { role: t(floorKey, { count: 2 }) })
          : t("editor.audioValidation.unavailableTooltip")
}
