// Client mirror of the sync-worker's GET /api/v1/projects/:p/files/:f/audio-attachments
// response (sync-worker/src/events/cell-audio-read-route.ts).

import { GENERATED_VOICE_SLOT, RECORDING_SLOT } from "@/lib/timeline/track-slots"
import type { GainPoint } from "@/lib/audio/volume-line"
import { inTakeOrder, isCardTake } from "./piece-order"

export interface AudioAttachmentOut {
  audioId: string
  url: string
  /** AQU-646: an OPEN string, matching the server's own type for this field.
   *  `cell_audio.slot` is unconstrained TEXT; an extra target-audio track
   *  addresses its takes by its own track id. Well-known: "recording",
   *  "generatedVoice". */
  slot: string
  mimeType: string | null
  voiceId: string | null
  referenceAudioId: string | null
  durationMs: number | null
  /** AQU-646 round 8: the take's PERMANENT display name ("Take 3" or a user
   *  rename). Never derived from list position; null on legacy takes until
   *  the strip backfills. */
  label?: string | null
  /** Non-destructive playback trim window into the clip, in ms (null = clip edge). */
  trimStartMs: number | null
  trimEndMs: number | null
  /**
   * AQU-646 stage 3: where this take sits against its line, in ms from the
   * line's own start. Negative is legal (a take that leads its line) and `0` is
   * a real placement.
   *
   * NULL MEANS "NEVER PLACED BY HAND", not "placed at zero" — readers fall back
   * to the cell's own `target_offset_ms`, which stays the permanent home for
   * every take made before this column existed.
   */
  targetOffsetMs?: number | null
  /**
   * AQU-2267: where this take sits FOLLOWING THE RECORDINGS, measured the same
   * way from its line's start in that layout. NULL = no place of its own there:
   * that timing reads `targetOffsetMs`, as every take before AQU-2267 does.
   */
  recordingsOffsetMs?: number | null
  /** AQU-2327 (0193): the clip's volume (dB) and fades (ms); absent = none. */
  gainDb?: number | null
  fadeInMs?: number | null
  fadeOutMs?: number | null
  /** AQU-2668 (0233): the clip's volume line; absent = flat at `gainDb`. */
  gainPoints?: GainPoint[] | null
  /** AQU-2664 (0211): the recording's loudness (LUFS) and true peak (dBTP),
   *  measured once; and the target it is evened out to. Absent = none. */
  loudnessLufs?: number | null
  truePeakDb?: number | null
  /** The window of the recording the reading measured, ms. */
  loudnessFromMs?: number | null
  loudnessToMs?: number | null
  evenTargetLufs?: number | null
  /** SUB-48: set by the optimistic overlay while this clip's event is still
   *  sitting in the outbox — i.e. saved on this device but not yet at the
   *  server. Never sent by the server; UI renders a "saving…" hint from it so
   *  a queued take is visibly safe rather than mysteriously present. */
  pendingSync?: true
  /** AQU-924: set by the optimistic overlay when this clip's attach event was
   *  QUARANTINED (403) or exhausted its retry budget. The clip's bytes are in
   *  R2 and the event is still durable in the outbox, but the server has no
   *  attachment for it and won't get one without user action. Never sent by the
   *  server. The overlay deliberately keeps painting the take so it can be seen
   *  and retried — dropping it was silent data loss (the take vanished on the
   *  next read, and again on reload). Mutually exclusive with `pendingSync`. */
  syncFailed?: true
  /**
   * AQU-490: how many people have validated THIS take, and who.
   *
   * Both OPTIONAL, for the reason `selectedBySlot` is: a client running
   * against a worker that predates them must read as "nobody has validated
   * anything" rather than as a crash or an empty take list. Absent is the
   * pre-AQU-490 state, which is what every number in the product said anyway.
   *
   * The COUNT is what gets compared to the project's threshold. `validators`
   * is for the hover list and for working out whether the current viewer is
   * among them — the server sends no per-viewer bit on purpose, so that one
   * response stays valid for everyone reading the same file.
   */
  validatorCount?: number
  validators?: string[]
  /**
   * AQU-2296: username → when that person validated this take (server clock,
   * ms). Optional for the same reason `validators` is — a worker that predates
   * it must read as "no stamps known", which the popover draws as a name with
   * no date line rather than an "Invalid Date".
   */
  validatorDecidedTs?: Record<string, number>
  /**
   * AQU-2733: which of `validators` is the recorder's vote the app cast for
   * them when the take was made — not a person's verdict, so the transcript
   * check does not count it. Absent: none (or a worker that predates it).
   */
  autoValidators?: string[]
  /**
   * 'dub' is somebody's translation of this line. 'source' is the shared
   * programme audio an import attached — it sits SELECTED in the recording
   * slot on every cell of a media file, so "selected" alone can never mean "a
   * dub exists here". Absent reads as 'dub', matching every pre-0096 row.
   */
  role?: "dub" | "source"
  /**
   * Who recorded it, for the self-validation rule. NULL/absent is UNKNOWN and
   * must never be treated as a match for the current viewer — a take whose
   * attach event is gone would otherwise become unvalidatable by everybody on
   * a project with self-validation off.
   */
  recordedBy?: string | null
  /**
   * AQU-1767: the take this one was CUT from (its piece group's root), or
   * null/absent for a whole take and for a cut's first piece. Group key =
   * `pieceOf ?? audioId`; when one piece is selected, every live piece of its
   * group is — see `selectedPieceIds`.
   */
  pieceOf?: string | null
  /** 0186 (two-step transcription): what ASR heard, kept through corrections. */
  asrText?: string | null
  asrModel?: string | null
  /** AQU-2698: the model that made this take's audio (an ElevenLabs model id).
   *  Absent for a recording, another engine's take, or one made before 0227. */
  voiceModel?: string | null
  /** Provenance of an AI cleanup while the transcript is still the AI's. */
  transcriptAi?: { model: string; at: number; changes: number } | null
  /** AQU-2733: whose words the transcript is: true when a person saved
   *  them, false when a transcription or an AI cleanup wrote them, absent when
   *  unknown (written before migration 0217). */
  transcriptByPerson?: boolean
  /** AQU-2266: a LangQuest card's place in its version — the smaller plays
   *  first (piece-order.ts). Absent on every other take. */
  cardTs?: number
}

/** AQU-1767: the piece group a take belongs to — its root's id. */
export function pieceGroupOf(att: Pick<AudioAttachmentOut, "pieceOf"> | undefined, audioId: string): string {
  return att?.pieceOf ?? audioId
}

/**
 * AQU-1767: every live piece of the group the slot's selection belongs to, in
 * CLIP order (by where each piece starts in the audio). A take that was never
 * cut answers with just itself, so a caller can always loop over this instead
 * of reading the one pointer.
 *
 * Works on either read shape — the server's per-file entry or a merged
 * `CellData` — because both carry `attachments` keyed by id with `slot`.
 */
export function selectedPieceIds(
  attachments:
    | Record<
        string,
        {
          pieceOf?: string | null
          slot?: string
          trimStartMs?: number | null
          isDeleted?: boolean
          url?: string
          referenceAudioId?: string | null
          cardTs?: number
        }
      >
    | undefined,
  selectedId: string | null | undefined,
): string[] {
  if (!selectedId || !attachments) return []
  const picked = attachments[selectedId]
  if (!picked) return []
  const group = pieceGroupOf(picked, selectedId)
  const ids = Object.entries(attachments)
    .filter(([id, a]) => !a.isDeleted && a.slot === picked.slot && pieceGroupOf(a, id) === group)
    .map(([id]) => id)
  if (!ids.includes(selectedId)) ids.push(selectedId)
  // AQU-2266: a LangQuest version's cards in card order (piece-order.ts).
  return inTakeOrder(ids.map((id) => [id, attachments[id]] as const)).map(([id]) => id)
}

/**
 * AQU-2266: the pieces of `audioId`'s take that share its clock, in clip
 * order. For a take someone cut, all of them; for a LangQuest version, whose
 * cards are separate recordings, this card alone (or the parts it was cut
 * into). Whatever measures one piece against another asks this.
 */
export function recordingPieceIds(
  attachments: Parameters<typeof selectedPieceIds>[0],
  audioId: string | null | undefined,
): string[] {
  const ids = selectedPieceIds(attachments, audioId)
  if (!audioId || !attachments || !isCardTake(ids.map((id) => [id, attachments[id]] as const))) return ids
  return ids.filter((id) => attachments[id]?.url === attachments[audioId]?.url)
}

/**
 * AQU-1767 (Sam, 2026-10-15): how far a piece of a split take may be trimmed
 * back OUT, in ms on the recording's clock. A cut edge reaches as far as the
 * neighbouring piece's edge as it stands now and never over it, so two pieces
 * never play the same audio. The limit follows the neighbour as it is
 * trimmed, and goes with it when it is deleted. An outer edge (the first
 * piece's start, the last piece's end) answers null: the recording's own end.
 * Moving a piece is not limited by any of this.
 */
export function pieceTrimLimitsMs(
  attachments:
    | Record<
        string,
        {
          pieceOf?: string | null
          slot?: string
          trimStartMs?: number | null
          trimEndMs?: number | null
          isDeleted?: boolean
          url?: string
          referenceAudioId?: string | null
          cardTs?: number
        }
      >
    | undefined,
  audioId: string,
): { minStartMs: number | null; maxEndMs: number | null } {
  const self = attachments?.[audioId]
  const ids = recordingPieceIds(attachments, audioId)
  const i = ids.indexOf(audioId)
  if (!attachments || !self || i < 0) return { minStartMs: null, maxEndMs: null }
  const prev = i > 0 ? attachments[ids[i - 1]] : undefined
  const next = i < ids.length - 1 ? attachments[ids[i + 1]] : undefined
  return {
    // A previous piece that runs to the recording's end already overlaps this
    // one: leave no room rather than hand it more.
    minStartMs: prev ? (prev.trimEndMs ?? self.trimStartMs ?? 0) : null,
    maxEndMs: next ? (next.trimStartMs ?? 0) : null,
  }
}

/** A take counts toward validation only if somebody dubbed it. */
export function isDubTake(att: Pick<AudioAttachmentOut, "role">): boolean {
  return (att.role ?? "dub") === "dub"
}

/** Votes on one take, tolerating a worker that predates the field. */
export function takeValidatorCount(att: Pick<AudioAttachmentOut, "validatorCount">): number {
  return Math.max(0, Number(att.validatorCount ?? 0) || 0)
}

/** Has `username` validated this take? A blank username is never a match. */
export function hasValidatedTake(
  att: Pick<AudioAttachmentOut, "validators">,
  username: string,
): boolean {
  if (!username) return false
  return (att.validators ?? []).includes(username)
}

export interface CellAudioEntry {
  attachments: Record<string, AudioAttachmentOut>
  /**
   * The active clip in EVERY slot, keyed by slot. (AQU-646 stage 3)
   *
   * Extra target-audio tracks address their takes by their own track id, so the
   * two named pointers below cannot express a selection on one. They remain as
   * PURE PROJECTIONS of this map — the server derives them from it rather than
   * assigning them alongside, which is what stops the two shapes drifting.
   *
   * OPTIONAL, and deliberately so: a client running against a worker that
   * predates this field still gets the two pointers, and `slotSelections()`
   * rebuilds the map from them. Requiring it would make a version skew during
   * a rollout look like every take vanishing.
   */
  selectedBySlot?: Record<string, string>
  /** Active clip in the "recording" slot. A projection of `selectedBySlot`. */
  selectedAudioId: string | null
  /** Active clip in the "generatedVoice" slot. Also a projection. */
  selectedGeneratedVoiceAudioId: string | null
  /** Whisper word timings by audioId. */
  audioTimings: Record<string, unknown>
}

export interface FileAudioAttachmentsResponse {
  cells: Record<string, CellAudioEntry>
}

/**
 * A cell's selections keyed by slot, however the server chose to express them.
 *
 * Prefers the map; falls back to rebuilding one from the two named pointers,
 * which is what a worker predating `selectedBySlot` sends. Callers get one
 * shape and never have to know which they were handed.
 */
export function slotSelections(
  entry: Pick<CellAudioEntry, "selectedBySlot" | "selectedAudioId" | "selectedGeneratedVoiceAudioId">,
): Record<string, string> {
  if (entry.selectedBySlot) return entry.selectedBySlot
  const rebuilt: Record<string, string> = {}
  if (entry.selectedAudioId) rebuilt["recording"] = entry.selectedAudioId
  if (entry.selectedGeneratedVoiceAudioId) rebuilt["generatedVoice"] = entry.selectedGeneratedVoiceAudioId
  return rebuilt
}

/**
 * AQU-490: the takes a cell's audio validation is measured over — the selected
 * one in every slot, minus the imported source clip.
 *
 * ONE definition, because five surfaces ask this question (the gutter, the
 * take block, the recorder's take list, the timeline chip, the voice panel)
 * and the server asks it again in SQL. If any of them derived it differently,
 * the editor and the plan board would disagree about the same line.
 */
export function selectedDubTakes(entry: CellAudioEntry): AudioAttachmentOut[] {
  const selections = slotSelections(entry)
  const dubAt = (slot: string): AudioAttachmentOut | undefined => {
    const audioId = selections[slot]
    if (!audioId) return undefined
    const att = entry.attachments[audioId]
    return att && isDubTake(att) ? att : undefined
  }
  // AQU-1767: a cut take is several selected pieces, and each is validated on
  // its own — so each one is a take this question is measured over (the
  // server's progress MIN already counts every selected dub row).
  const piecesOf = (att: AudioAttachmentOut): AudioAttachmentOut[] =>
    selectedPieceIds(entry.attachments, att.audioId)
      .map((id) => entry.attachments[id])
      .filter((a): a is AudioAttachmentOut => a != null && isDubTake(a))

  const out: AudioAttachmentOut[] = []
  // Keyed by audioId, because the same take appearing under two slots would
  // otherwise be counted twice: the fraction's denominator would double, a
  // click would emit the same vote twice, and the popover would render a
  // duplicate key. No producer does that today — the server keeps one
  // selection per slot — but the optimistic overlay writes a take's new slot
  // without clearing its old one, which is one slot-move away from it
  // (adversarial review, 2026-09-22).
  const seen = new Set<string>()
  const push = (att: AudioAttachmentOut) => {
    if (seen.has(att.audioId)) return
    seen.add(att.audioId)
    out.push(att)
  }
  for (const slot of Object.keys(selections)) {
    // The two default-track slots are handled together below.
    if (slot === RECORDING_SLOT || slot === GENERATED_VOICE_SLOT) continue
    const att = dubAt(slot)
    if (att) for (const piece of piecesOf(att)) push(piece)
  }

  // ONE TAKE PER TRACK, and the default track is the only one that needs
  // saying so: it owns TWO slots, `recording` and `generatedVoice`, while
  // every added track owns exactly one. Only one of the two ever sounds —
  // `resolveTargetAudio` prefers the recording slot and falls through to the
  // voice — so counting both made a line with a real take AND a leftover
  // generated voice ask to be validated twice on one track. Sam hit it on a
  // two-track line reading "of 3" with only two chips to show for it
  // (2026-09-21). This is that resolution restated over the read shape, which
  // is what keeps the two from drifting.
  const defaultTrack = dubAt(RECORDING_SLOT) ?? dubAt(GENERATED_VOICE_SLOT)
  if (defaultTrack) for (const piece of piecesOf(defaultTrack)) push(piece)
  return out
}

/**
 * How validated a cell's audio is: the MINIMUM vote count across its selected
 * dub takes, or null when it has none.
 *
 * The minimum is Sam's rule — every track holding a selected take must be
 * validated — reduced to one number, so "is this cell done at N?" is a single
 * comparison. It is also exactly what the server buckets into the progress
 * histogram, so the gutter and the board cannot disagree.
 *
 * NULL MEANS NOT RECORDED, which is a different state from recorded and
 * unvalidated. Returning 0 for it would make an empty line indistinguishable
 * from one nobody has listened to yet, and would put cells in the denominator
 * that can never reach the numerator.
 */
export function cellAudioVotes(entry: CellAudioEntry): number | null {
  const takes = selectedDubTakes(entry)
  if (takes.length === 0) return null
  let min = Infinity
  for (const take of takes) min = Math.min(min, takeValidatorCount(take))
  return min
}

/**
 * Is ONE take validated at `threshold`?
 *
 * The single comparison behind every "validated" an audio surface draws: the
 * line's control reads a take as `full` by it, `isCellAudioValidated` applies
 * it to the weakest of a line's takes, and (AQU-965) the export's
 * validated-only scope decides by it which takes may ship. Extracted so those
 * three cannot drift apart on the `Math.max(1, …)` floor — a project whose
 * threshold is 0 still needs one vote before anything counts as validated.
 */
export function isTakeValidated(
  att: Pick<AudioAttachmentOut, "validatorCount">,
  threshold: number,
): boolean {
  return takeValidatorCount(att) >= Math.max(1, threshold)
}

/** Is this cell's audio validated at `threshold`? False when not recorded. */
export function isCellAudioValidated(entry: CellAudioEntry, threshold: number): boolean {
  const votes = cellAudioVotes(entry)
  return votes != null && isTakeValidated({ validatorCount: votes }, threshold)
}
