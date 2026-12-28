// Tiny per-file pub/sub so scattered audio producers (the recording modal in
// ProjectWorkspace, the TTS / clone buttons in EditorRow) can poke the
// per-file attachments read to refetch after they emit a cell.audio.* event —
// without threading a revalidate callback through every component.
//
// Mirrors the module-level coordinator pattern already used for active audio
// playback (audio-coordinator.ts) and TTS status (tts.ts).

import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"
import { getOutboxFileAudioRecords, requeueOutboxEvents } from "@/lib/sync/outbox"

type Listener = () => void

const listenersByFile = new Map<string, Set<Listener>>()

/** Subscribe to "attachments changed" pokes for one file. Returns unsubscribe. */
export function subscribeAudioAttachments(fileId: string, cb: Listener): () => void {
  let set = listenersByFile.get(fileId)
  if (!set) {
    set = new Set()
    listenersByFile.set(fileId, set)
  }
  set.add(cb)
  return () => {
    const s = listenersByFile.get(fileId)
    if (!s) return
    s.delete(cb)
    if (s.size === 0) listenersByFile.delete(fileId)
  }
}

/** Notify subscribers that a file's audio attachments changed. */
export function notifyAudioAttachmentsChanged(fileId: string): void {
  listenersByFile.get(fileId)?.forEach((cb) => {
    try {
      cb()
    } catch {
      // a failing listener must not block the others
    }
  })
}

// ── Optimistic overlay channel ────────────────────────────────────────────
// A producer (recording modal, TTS, take select, trim, delete) enqueues a
// cell.audio.* event to the outbox, which returns *before* the server projects
// it. A plain notify→refetch therefore reads stale state and the UI reverts.
// Producers hand the intended result to this channel; readers paint it at once
// and keep re-applying it over every fetch until the server catches up.
//
// SUB-48 — the overlay's lifetime is anchored to the OUTBOX, not a wall clock.
// The flusher backs off to 60s and background tabs throttle timers, so an
// event can legitimately sit queued for minutes; a wall-clock TTL made freshly
// recorded takes evaporate from the screen while they were perfectly safe on
// disk. Phases:
//   binding  — injected; the event id hasn't arrived yet (emit still pending).
//              Bounded by UNBOUND_TTL_MS so a never-emitted overlay can't
//              pin a lie forever.
//   queued   — bound to an event id that is still in the outbox. NEVER expires:
//              this device owns that change until it is delivered.
//   settled  — the event has left the outbox (delivered, or quarantined).
//              Lives SETTLED_GRACE_MS longer to cover the projection/read lag,
//              then yields to server truth.

/**
 * Which slot of a cell a clip occupies. At most one clip per (cell, slot) is
 * selected, enforced by the projection's sibling-deselect.
 *
 * AQU-646: an OPEN string, not a two-value union. `cell_audio.slot` is
 * unconstrained TEXT and always has been, and extra target-audio tracks address
 * their takes by using the track's own id as the slot — so the set of legal
 * values is no longer knowable at compile time. The two well-known values are
 * `"recording"` (mic/upload takes, and the imported source clip, which are told
 * apart by the audioId seeding convention instead) and `"generatedVoice"`.
 *
 * Because this is now a plain string, the compiler no longer catches a
 * hard-coded `"recording"` written where a variable slot belongs. Read the
 * clip's own slot, or take it as an argument; never infer it.
 */
export type AudioSlot = string

export type ShadowPhase = "binding" | "queued" | "settled"

interface ShadowCore {
  /** Stable identity for late binding / removal, independent of array order. */
  key: number
  eventId: string | null
  phase: ShadowPhase
  /** Anchor for the phase's deadline: inject time while `binding`, and reset
   *  to "now" at the moment a fetch first observes the event left the outbox. */
  graceStartedAt: number
  /**
   * AQU-1978: the lane this overlay was made in, learned from the event it is
   * bound to (`learnShadowLanes`): that event's tag, `''` being the former
   * default lane; `null` for a shared write (an import's programme audio);
   * `undefined` until the event is known. A read paints only its own lane's
   * overlays (`shadowInLane`) — before this, a take still waiting to sync in
   * Spanish showed in every lane the editor was switched to.
   */
  lane?: string | null
}

export type OptimisticShadow = ShadowCore &
  (
    | {
        kind: "attach"
        att: AudioAttachmentOut
        /** Only the NEWEST shadow per slot claims that slot's selection — an
         *  older select superseded by a later one keeps its attachment visible
         *  but must never resurrect its selection once the newer one lands. */
        claimsSelection: boolean
        /** AQU-2540: an EDIT of a take the read already holds (a trim, a move,
         *  a volume change, a cut): the fields it changed. Readers paint only
         *  these over the live take, so a newer change to its other fields (a
         *  colleague's rename, your own volume change) shows while it saves.
         *  Absent: the whole take (a new take, a re-attach). */
        fields?: readonly AttachmentEditField[]
      }
    | { kind: "remove"; audioId: string; slot: AudioSlot }
    /** The slot is left with nothing selected (2026-09-28). The takes stay;
     *  only the slot's selection empties. */
    | { kind: "deselect"; slot: AudioSlot }
    /** AQU-2654: the WORDS on a take changed (speech recognition answered, a
     *  transcript was corrected, cleaned up or cleared). A patch over the
     *  clip the read already holds: it adds no clip and chooses none, the way
     *  the `wordsOnly` re-attach it stands for does. */
    | { kind: "words"; audioId: string; words: AudioWordsPatch }
    /** AQU-2733: one person's vote on a take changed — given, withdrawn, made
     *  their own from the automatic one, or (an Undo) put back automatic. A
     *  patch over the clip the read already holds, like `words`. */
    | { kind: "vote"; audioId: string; username: string; vote: AudioVote }
  )

/** A person's vote on a take, as the vote overlay states it. */
export type AudioVote = "none" | "auto" | "mine"

/** The take's votes with `username`'s set to `vote` — what the projection of
 *  that vote event makes true. Everyone else's votes are left alone. */
export function withAudioVote<T extends {
  validators?: string[]
  validatorCount?: number
  autoValidators?: string[]
}>(att: T, username: string, vote: AudioVote): T {
  const validators = att.validators ?? []
  const had = validators.includes(username)
  const others = validators.filter((n) => n !== username)
  const nextValidators = vote === "none" ? others : had ? validators : [...validators, username]
  const count = Math.max(att.validatorCount ?? 0, validators.length)
  const nextCount = Math.max(0, count + (vote === "none" ? (had ? -1 : 0) : had ? 0 : 1))
  const autoOthers = (att.autoValidators ?? []).filter((n) => n !== username)
  const nextAuto = vote === "auto" ? [...autoOthers, username] : autoOthers
  const { autoValidators: _auto, ...rest } = att
  return {
    ...(rest as T),
    validators: nextValidators,
    validatorCount: nextCount,
    ...(nextAuto.length > 0 ? { autoValidators: nextAuto } : {}),
  }
}

/** `username`'s vote on a take as a read holds it. */
export function audioVoteOf(
  att: { validators?: readonly string[] | null; autoValidators?: readonly string[] | null } | null | undefined,
  username: string,
): AudioVote {
  if (!att || !(att.validators ?? []).includes(username)) return "none"
  return (att.autoValidators ?? []).includes(username) ? "auto" : "mine"
}

/**
 * What a words-only re-attach changes on a take. A field left out is a field
 * the write leaves alone (the server keeps `asr_text` through an attach with no
 * `asr`); `timings` and `transcriptAi` are always written by such an attach, so
 * every caller states them.
 */
export interface AudioWordsPatch {
  /** The transcript's word timings, as sent. `[]` clears the transcript. */
  timings: readonly AudioWordTiming[]
  /** What ASR heard. `""` is a clear. */
  asrText?: string
  asrModel?: string
  /** The AI-cleanup mark; `null` when this write removes it. */
  transcriptAi: { model: string; at: number; changes: number } | null
  /** AQU-2733: whose words these are (a person's save true, any other words
   *  false), as the projection will store them. */
  transcriptByPerson?: boolean
}

/** A word timing as the read hands it back (`CellAudioEntry.audioTimings`). */
export interface AudioWordTiming {
  word: string
  start: number
  end: number
  t0: number
  t1: number
}

/** AQU-2540: a field of a take an edit can change. */
export type AttachmentEditField = Exclude<keyof AudioAttachmentOut, "audioId" | "slot" | "pendingSync" | "syncFailed">

/** The edit's fields of `att`, and only those. */
export function pickEditFields(att: AudioAttachmentOut, fields: readonly AttachmentEditField[]): Partial<AudioAttachmentOut> {
  const out: Partial<AudioAttachmentOut> = {}
  for (const f of fields) (out as Record<string, unknown>)[f] = att[f]
  return out
}

/** How long an overlay outlives its event's departure from the outbox. */
export const SETTLED_GRACE_MS = 12_000
/** How long an overlay that never learned its event id may survive. */
export const UNBOUND_TTL_MS = 15_000

type OptimisticListener = (cellId: string, shadow: OptimisticShadow) => void

const optimisticByFile = new Map<string, Set<OptimisticListener>>()
/** fileId → cellId → shadows, in chronological order (replay order matters:
 *  delete-then-rerecord must compose to "the new take"). */
const shadowsByFile = new Map<string, Map<string, OptimisticShadow[]>>()
let nextShadowKey = 1

/** Subscribe to optimistic overlay changes for one file. Returns unsubscribe. */
export function subscribeOptimisticAudioAttachment(
  fileId: string,
  cb: OptimisticListener,
): () => void {
  let set = optimisticByFile.get(fileId)
  if (!set) {
    set = new Set()
    optimisticByFile.set(fileId, set)
  }
  set.add(cb)
  return () => {
    const s = optimisticByFile.get(fileId)
    if (!s) return
    s.delete(cb)
    if (s.size === 0) optimisticByFile.delete(fileId)
  }
}

function broadcast(fileId: string, cellId: string, shadow: OptimisticShadow): void {
  optimisticByFile.get(fileId)?.forEach((cb) => {
    try {
      cb(cellId, shadow)
    } catch {
      // a failing listener must not block the others
    }
  })
}

function cellMap(fileId: string): Map<string, OptimisticShadow[]> {
  let byCell = shadowsByFile.get(fileId)
  if (!byCell) {
    byCell = new Map()
    shadowsByFile.set(fileId, byCell)
  }
  return byCell
}

/** Late-bind an event id once its emit resolves (no-op if the shadow is gone). */
function bindShadowEvent(fileId: string, key: number, eventId: string): void {
  const byCell = shadowsByFile.get(fileId)
  if (!byCell) return
  for (const list of byCell.values()) {
    const shadow = list.find((s) => s.key === key)
    if (!shadow) continue
    if (shadow.phase === "binding") {
      shadow.eventId = eventId
      shadow.phase = "queued"
    }
    return
  }
}

function dropShadowByKey(fileId: string, key: number): boolean {
  const byCell = shadowsByFile.get(fileId)
  if (!byCell) return false
  for (const [cellId, list] of byCell) {
    const i = list.findIndex((s) => s.key === key)
    if (i === -1) continue
    const next = [...list.slice(0, i), ...list.slice(i + 1)]
    if (next.length === 0) byCell.delete(cellId)
    else byCell.set(cellId, next)
    return true
  }
  return false
}

/**
 * Wire an overlay to the event that will make it real. Callers that already
 * awaited their emit pass the id; callers that paint BEFORE awaiting (so the
 * UI moves with zero latency) pass the emit promise itself. A rejected emit
 * means the change never happened — the overlay is dropped and readers are
 * poked so server truth wins.
 */
function attachEventBinding(
  fileId: string,
  shadow: OptimisticShadow,
  eventId?: string | Promise<string>,
): void {
  if (typeof eventId === "string") {
    shadow.eventId = eventId
    shadow.phase = "queued"
    return
  }
  if (!eventId) return // stays `binding`; UNBOUND_TTL_MS bounds the exposure
  void eventId.then(
    (id) => bindShadowEvent(fileId, shadow.key, id),
    () => {
      if (dropShadowByKey(fileId, shadow.key)) notifyAudioAttachmentsChanged(fileId)
    },
  )
}

/**
 * `pendingSync` / `syncFailed` are VIEW flags the reader stamps onto the copy it
 * paints. They must never be stored on an overlay: callers routinely re-inject
 * an attachment they read back out of the merged view (the takes strip hands the
 * take it is displaying straight to `circle`), and a stored flag would keep
 * claiming "saving…" — or, post-AQU-924, "couldn't save" — long after the event
 * was delivered. The reader re-derives both from the outbox on every fetch.
 */
function withoutViewFlags(att: AudioAttachmentOut): AudioAttachmentOut {
  if (!att.pendingSync && !att.syncFailed) return att
  const { pendingSync: _pending, syncFailed: _failed, ...rest } = att
  return rest
}

/** Optimistically surface a just-created/selected attachment for one cell.
 *
 * `opts.claimSelection: false` paints the attachment's data without touching
 * which take is active — for metadata-only updates (the duration measure
 * backfill), where promoting an arbitrary take would be a real bug.
 *
 * A non-claiming inject is also deliberately NON-DESTRUCTIVE, because it can
 * land in the middle of a long batch while the user is doing things:
 *   - it never cancels a pending DELETE of the same clip (a metadata write is
 *     no reason to resurrect a take the user just removed);
 *   - it never supersedes a live intent for the same clip — it stamps its
 *     fields onto that intent instead, so a selection or trim made mid-batch
 *     keeps its claim and its own values.
 * A claiming inject keeps the original supersede-outright semantics: it
 * represents a NEW user intent, which really should win.
 *
 * AQU-2492 (review, Nov 9), finding 1: `opts.revive` is a non-claiming paint
 * of a clip THIS write brings back — the Redo of a cut names the piece its
 * Undo removed. It is a user intent like a claiming one: it supersedes the
 * pending delete of that clip and any older paint of it, and claims nothing.
 */
export function injectOptimisticAudioAttachment(
  fileId: string,
  cellId: string,
  incoming: AudioAttachmentOut,
  eventId?: string | Promise<string>,
  opts?: { claimSelection?: boolean; revive?: boolean },
): void {
  const claimSelection = opts?.claimSelection ?? true
  const attachment = withoutViewFlags(incoming)
  const byCell = cellMap(fileId)
  const list = byCell.get(cellId) ?? []

  if (!claimSelection && !opts?.revive) {
    // The user's delete outranks a metadata write — drop this paint entirely.
    if (list.some((s) => s.kind === "remove" && s.audioId === attachment.audioId)) return
    const live = list.find(
      (s) => s.kind === "attach" && s.att.audioId === attachment.audioId && s.att.slot === attachment.slot,
    )
    if (live && live.kind === "attach") {
      // Merge onto the live intent: keep ITS values (a mid-batch trim/select),
      // take only the measured duration this inject exists to deliver.
      live.att = { ...live.att, durationMs: attachment.durationMs }
      attachEventBinding(fileId, live, eventId)
      broadcast(fileId, cellId, live)
      return
    }
  }

  const kept = list.filter(
    (s) =>
      // Same clip + slot: this injection supersedes the older one outright.
      !(s.kind === "attach" && s.att.audioId === attachment.audioId && s.att.slot === attachment.slot) &&
      // A pending delete of this very clip is contradicted by re-attaching it.
      !(s.kind === "remove" && s.audioId === attachment.audioId),
  )
  if (claimSelection) {
    // Older intents in this slot keep their attachment but surrender the claim.
    for (const s of kept) {
      if (s.kind === "attach" && s.att.slot === attachment.slot) s.claimsSelection = false
    }
  }
  // A new selection in a slot outranks an earlier "nothing selected" there.
  const unblocked = claimSelection
    ? kept.filter((s) => !(s.kind === "deselect" && s.slot === attachment.slot))
    : kept
  const shadow: OptimisticShadow = {
    key: nextShadowKey++,
    eventId: null,
    phase: "binding",
    graceStartedAt: Date.now(),
    kind: "attach",
    att: attachment,
    claimsSelection: claimSelection,
  }
  byCell.set(cellId, [...unblocked, shadow])
  attachEventBinding(fileId, shadow, eventId)
  broadcast(fileId, cellId, shadow)
}

/**
 * Optimistically resize a clip's trim window, so a dragged edge moves under the
 * pointer instead of waiting on flush + refetch.
 *
 * The partner of `cell.audio.trim`, and it mirrors that event's restraint: it
 * paints the two trim fields and NOTHING else — no selection claim above all.
 * Trimming used to ride a re-attach, whose projection sets `selected = 1`, so
 * trimming a non-selected generated-voice clip quietly promoted it over the
 * real take. `base` is the attachment as it should now read (the caller has it
 * in hand already — it had to look it up to know the clip's url and slot).
 */
export function injectOptimisticAudioTrim(
  fileId: string,
  cellId: string,
  base: AudioAttachmentOut,
  eventId?: string | Promise<string>,
  /** AQU-2540: the fields this edit changes; see {@link injectOptimisticAudioEdit}. */
  fields?: readonly AttachmentEditField[],
): void {
  if (fields) {
    injectOptimisticAudioEdit(fileId, cellId, base, fields, eventId)
    return
  }
  const attachment = withoutViewFlags(base)
  const byCell = cellMap(fileId)
  const list = byCell.get(cellId) ?? []

  // A pending delete outranks a trim — resizing a take the user just removed is
  // no reason to paint it back.
  if (list.some((s) => s.kind === "remove" && s.audioId === attachment.audioId)) return

  // A live intent for this clip keeps its own values and its claim; only the
  // window this call exists to deliver is stamped on. (Mirrors the merge in
  // the non-claiming attach path above.)
  const live = list.find((s) => s.kind === "attach" && s.att.audioId === attachment.audioId)
  if (live && live.kind === "attach") {
    live.att = {
      ...live.att,
      trimStartMs: attachment.trimStartMs,
      trimEndMs: attachment.trimEndMs,
      // AQU-2664: and a reading measured just after the take was made, so it
      // plays evened out at once (only when this overlay carries one).
      ...(attachment.evenTargetLufs !== undefined ? { evenTargetLufs: attachment.evenTargetLufs } : {}),
      ...(attachment.loudnessLufs != null
        ? {
            loudnessLufs: attachment.loudnessLufs,
            truePeakDb: attachment.truePeakDb,
            loudnessFromMs: attachment.loudnessFromMs,
            loudnessToMs: attachment.loudnessToMs,
          }
        : {}),
    }
    attachEventBinding(fileId, live, eventId)
    broadcast(fileId, cellId, live)
    return
  }

  const shadow: OptimisticShadow = {
    key: nextShadowKey++,
    eventId: null,
    phase: "binding",
    graceStartedAt: Date.now(),
    kind: "attach",
    att: attachment,
    claimsSelection: false,
  }
  byCell.set(cellId, [...list, shadow])
  attachEventBinding(fileId, shadow, eventId)
  broadcast(fileId, cellId, shadow)
}

/**
 * Optimistically move ONE take against the line it performs. (AQU-646 stage 3)
 *
 * The twin of `injectOptimisticAudioTrim` above, for `cell.audio.place`, and it
 * exists for the same reason: the chip has to stay where it was dropped while
 * the write is in flight, or it springs back for the duration of a round trip.
 *
 * `null` is a REAL value here — "clear the placement" — so the field is stamped
 * on unconditionally rather than only when set.
 */
export function injectOptimisticAudioPlace(
  fileId: string,
  cellId: string,
  base: AudioAttachmentOut,
  eventId?: string | Promise<string>,
): void {
  // AQU-2540: a move changes the take's two places and nothing else.
  injectOptimisticAudioEdit(fileId, cellId, base, PLACE_FIELDS, eventId)
}

/** AQU-2540: the fields a move changes (AQU-2267: both places). */
const PLACE_FIELDS: readonly AttachmentEditField[] = ["targetOffsetMs", "recordingsOffsetMs"]

/**
 * AQU-2540: ONE RULE for every edit of a take the read already holds — a
 * trim, a move, a volume change, an even-out, a cut. What is drawn while the
 * edit saves holds only what that edit changed, over the live take: the
 * overlay is the edit's `fields` of `base`. Before, it was the whole take as
 * it read when the edit was made, and for up to the grace after the save it
 * hid every newer change to the take's other fields (a colleague's rename,
 * move or volume change; your own volume change, which Undo then read as
 * changed by someone else; a cut's new name and approvals).
 *
 * Edits of the same take while one is still saving go into ONE overlay, its
 * fields the union, the newest value of each winning: two overlays of the
 * same take, each a whole take, were what made a second quick trim snap back
 * to the first.
 *
 * A pending delete outranks an edit. A live whole-take overlay (a take this
 * device has just made) takes the edit's fields and stays whole.
 */
export function injectOptimisticAudioEdit(
  fileId: string,
  cellId: string,
  base: AudioAttachmentOut,
  fields: readonly AttachmentEditField[],
  eventId?: string | Promise<string>,
): void {
  const attachment = withoutViewFlags(base)
  const byCell = cellMap(fileId)
  const list = byCell.get(cellId) ?? []
  if (list.some((s) => s.kind === "remove" && s.audioId === attachment.audioId)) return
  const patch = pickEditFields(attachment, fields)
  const live = list.find((s) => s.kind === "attach" && s.att.audioId === attachment.audioId)
  if (live && live.kind === "attach") {
    live.att = { ...live.att, ...patch }
    if (live.fields) live.fields = [...new Set([...live.fields, ...fields])]
    // Follow the newest edit's event (the outbox sends in order): bound to
    // the first one, the overlay ended the grace after it left, while this
    // edit was still waiting (review).
    if (eventId) {
      live.eventId = null
      live.phase = "binding"
      live.graceStartedAt = Date.now()
    }
    attachEventBinding(fileId, live, eventId)
    broadcast(fileId, cellId, live)
    return
  }
  const shadow: OptimisticShadow = {
    key: nextShadowKey++,
    eventId: null,
    phase: "binding",
    graceStartedAt: Date.now(),
    kind: "attach",
    att: attachment,
    claimsSelection: false,
    fields: [...fields],
  }
  byCell.set(cellId, [...list, shadow])
  attachEventBinding(fileId, shadow, eventId)
  broadcast(fileId, cellId, shadow)
}

/**
 * Optimistically hide a just-deleted clip. Also neutralises any live attach
 * overlay for the same clip — without this, deleting a take you just recorded
 * left its attach overlay painting the take back for the rest of its lifetime
 * ("I deleted it and it came back / it won't delete").
 */
export function injectOptimisticAudioRemove(
  fileId: string,
  cellId: string,
  audioId: string,
  slot: AudioSlot,
  eventId?: string | Promise<string>,
): void {
  const byCell = cellMap(fileId)
  const list = byCell.get(cellId) ?? []
  const kept = list.filter(
    (s) =>
      !(s.kind === "attach" && s.att.audioId === audioId) &&
      !(s.kind === "remove" && s.audioId === audioId),
  )
  const shadow: OptimisticShadow = {
    key: nextShadowKey++,
    eventId: null,
    phase: "binding",
    graceStartedAt: Date.now(),
    kind: "remove",
    audioId,
    slot,
  }
  byCell.set(cellId, [...kept, shadow])
  attachEventBinding(fileId, shadow, eventId)
  broadcast(fileId, cellId, shadow)
}

/**
 * Optimistically empty a slot's selection (2026-09-28) — the takes stay listed,
 * nothing in the slot is selected. Supersedes an earlier deselect of the same
 * slot, and an older attach in the slot surrenders its selection claim, exactly
 * as it would to a newer select.
 */
export function injectOptimisticAudioDeselect(
  fileId: string,
  cellId: string,
  slot: AudioSlot,
  eventId?: string | Promise<string>,
): void {
  const byCell = cellMap(fileId)
  const list = byCell.get(cellId) ?? []
  const kept = list.filter((s) => !(s.kind === "deselect" && s.slot === slot))
  for (const s of kept) {
    if (s.kind === "attach" && s.att.slot === slot) s.claimsSelection = false
  }
  const shadow: OptimisticShadow = {
    key: nextShadowKey++,
    eventId: null,
    phase: "binding",
    graceStartedAt: Date.now(),
    kind: "deselect",
    slot,
  }
  byCell.set(cellId, [...kept, shadow])
  attachEventBinding(fileId, shadow, eventId)
  broadcast(fileId, cellId, shadow)
}

/**
 * AQU-2654: optimistically put a take's new words on screen — what the
 * words-only `cell.audio.attach` just queued will make true. Readers patch the
 * one cell they already hold, so a transcript save does not wait on the flush
 * and a re-read of the whole file to be seen.
 *
 * It claims no selection and paints no "saving" badge on the take: the take
 * itself is saved, only words about it are in flight. A newer write to the
 * same take supersedes an older one but keeps what the older one stated and
 * the newer one leaves alone (a cleanup queued behind the transcription it
 * cleans up must not un-hear the take while both are still queued).
 */
export function injectOptimisticAudioWords(
  fileId: string,
  cellId: string,
  audioId: string,
  words: AudioWordsPatch,
  eventId?: string | Promise<string>,
): void {
  const byCell = cellMap(fileId)
  const list = byCell.get(cellId) ?? []
  // A take this device is deleting gets no words painted back onto it.
  if (list.some((s) => s.kind === "remove" && s.audioId === audioId)) return
  const older = list.find((s) => s.kind === "words" && s.audioId === audioId)
  const shadow: OptimisticShadow = {
    key: nextShadowKey++,
    eventId: null,
    phase: "binding",
    graceStartedAt: Date.now(),
    kind: "words",
    audioId,
    words: older?.kind === "words" ? { ...older.words, ...words } : words,
  }
  byCell.set(cellId, [...list.filter((s) => s !== older), shadow])
  attachEventBinding(fileId, shadow, eventId)
  broadcast(fileId, cellId, shadow)
}

/**
 * AQU-2733: optimistically show a vote on a take — what the queued
 * `cell.audio.validate` / `cell.audio.unvalidate` will make true. "N words
 * differ", the row's dot and the Recording tab's dot read the take's votes off
 * this store, so a person's approve has to silence them the moment it is
 * pressed, not when the server answers (offline: whenever that is). A newer
 * vote by the same person on the same take supersedes the older one.
 */
export function injectOptimisticAudioVote(
  fileId: string,
  cellId: string,
  audioId: string,
  username: string,
  vote: AudioVote,
  eventId?: string | Promise<string>,
): void {
  const byCell = cellMap(fileId)
  const list = byCell.get(cellId) ?? []
  if (list.some((s) => s.kind === "remove" && s.audioId === audioId)) return
  const shadow: OptimisticShadow = {
    key: nextShadowKey++,
    eventId: null,
    phase: "binding",
    graceStartedAt: Date.now(),
    kind: "vote",
    audioId,
    username,
    vote,
  }
  byCell.set(cellId, [
    ...list.filter((s) => !(s.kind === "vote" && s.audioId === audioId && s.username === username)),
    shadow,
  ])
  attachEventBinding(fileId, shadow, eventId)
  broadcast(fileId, cellId, shadow)
}

/** The live overlay map for a file (cellId → shadows). Readers may prune it. */
export function getOptimisticShadows(fileId: string): Map<string, OptimisticShadow[]> {
  return shadowsByFile.get(fileId) ?? new Map()
}

/** True when this file has any overlay still waiting on its event. */
export function fileHasLiveShadowEvents(fileId: string): boolean {
  const byCell = shadowsByFile.get(fileId)
  if (!byCell) return false
  for (const list of byCell.values()) {
    for (const s of list) if (s.phase !== "settled") return true
  }
  return false
}

/**
 * Move every `queued` overlay whose event is no longer in the outbox into its
 * grace window. Write-once per shadow, so concurrent readers converge instead
 * of restarting each other's clocks. Returns true if anything transitioned.
 */
export function markShadowsSettled(
  fileId: string,
  absentEventIds: ReadonlySet<string>,
  now: number,
): boolean {
  const byCell = shadowsByFile.get(fileId)
  if (!byCell || absentEventIds.size === 0) return false
  let changed = false
  for (const list of byCell.values()) {
    for (const s of list) {
      if (s.phase !== "queued" || !s.eventId) continue
      if (!absentEventIds.has(s.eventId)) continue
      s.phase = "settled"
      s.graceStartedAt = now
      changed = true
    }
  }
  return changed
}

/** Drop every overlay for a file (used by tests). */
export function clearOptimisticShadows(fileId: string): void {
  shadowsByFile.delete(fileId)
}

/**
 * AQU-1978: the lane a `cell.audio.*` event writes in, as its payload says:
 * the tag (`''` when it names none — the former default lane, which every
 * audio emitter spells by omission), or `null` for the shared programme audio
 * an import declares (`role: "source"`), which belongs to every lane. An event
 * naming its lane only by id cannot be mapped to a tag here: `undefined`.
 */
export function audioEventLane(payload: unknown): string | null | undefined {
  const p = (payload ?? {}) as { targetLang?: unknown; laneId?: unknown; role?: unknown }
  if (p.role === "source") return null
  if (typeof p.targetLang === "string") return p.targetLang
  if (typeof p.laneId === "string" && p.laneId !== "") return undefined
  return ""
}

/**
 * AQU-1978: stamp each overlay with the lane of the event it is bound to, read
 * off that event's outbox record. Write-once: the event is fixed once bound,
 * and a record that has left the outbox can no longer be read, so the lane is
 * kept from the first sighting. Records without an event (or for no overlay
 * here) are ignored.
 */
export function learnShadowLanes(
  fileId: string,
  records: readonly { id: string; event?: { payload?: unknown } | null }[],
): void {
  const byCell = shadowsByFile.get(fileId)
  if (!byCell || records.length === 0) return
  const laneByEvent = new Map<string, string | null>()
  for (const record of records) {
    if (!record.event) continue
    const lane = audioEventLane(record.event.payload)
    if (lane !== undefined) laneByEvent.set(record.id, lane)
  }
  if (laneByEvent.size === 0) return
  for (const list of byCell.values()) {
    for (const s of list) {
      if (s.lane !== undefined || !s.eventId || !laneByEvent.has(s.eventId)) continue
      s.lane = laneByEvent.get(s.eventId)!
    }
  }
}

/**
 * AQU-1978: does this overlay belong on a read of `lane`?
 *
 *   - a read of every lane (`undefined`) shows every overlay, as before;
 *   - the shared programme audio's own clip data (a trim, a placement) is the
 *     same row in every lane, so it shows everywhere — but choosing it as a
 *     lane's take (an overlay that claims the slot) is that lane's choice;
 *   - an overlay whose lane is not known yet shows, as before: it was made in
 *     the lane on screen moments ago;
 *   - otherwise only on its own lane's read. `''` matches `''`, so an old
 *     project's default lane is unchanged.
 */
export function shadowInLane(shadow: OptimisticShadow, lane: string | undefined): boolean {
  if (lane === undefined) return true
  if (shadow.kind === "attach" && shadow.att.role === "source" && !shadow.claimsSelection) return true
  if (shadow.lane === undefined || shadow.lane === null) return true
  return shadow.lane === lane
}

// ── Rehydration from the durable outbox (fortify round) ─────────────────────
// This registry is memory-only, but the outbox it anchors to survives reloads
// — so a still-queued attach used to VANISH from the takes strip and timeline
// after a refresh until the flusher delivered it (minutes, in backoff),
// breaking SUB-48's "a recording stays on screen until it is actually saved".
// On a file's first read of the session, rebuild the shadows from the queued
// events themselves; the existing queued-phase lifecycle then takes over.
//
// AQU-924: this rebuilds from every UNDELIVERED record — `failed` (quarantined /
// retry-exhausted) as well as `pending`. Rehydrating only the pending ones was
// half the silent-data-loss bug: an upload whose attach had been quarantined was
// skipped here, so after a reload the cell showed no take at all rather than a
// take that needs attention. The reader paints those as `syncFailed`.

const rehydratedFiles = new Set<string>()

/** @internal — tests. */
export function __resetShadowRehydrationForTests(): void {
  rehydratedFiles.clear()
}

/**
 * AQU-924: put a clip's stuck `cell.audio.*` events back on the queue.
 *
 * The retry surface a user needs for a failed take is ON THE TAKE, not buried in
 * the outbox inspector — they know "this recording didn't save", not which event
 * id carries it. Resolves the clip's undelivered records by `audioId` and revives
 * every `failed` one back to `pending`.
 *
 * Feedback is immediate without reaching the flusher: the bus poke here makes the
 * reader re-derive the clip's state, so the badge flips from "not saved" to
 * "saving" on the click. The send itself rides the flusher's normal cycle (it
 * cannot be nudged from here — `flushNow` lives behind OutboxProvider, which the
 * takes strip is not guaranteed to sit inside), which is honest: "saving" is
 * exactly what a requeued record is doing.
 *
 * Returns the number of records requeued, so the caller can tell a real retry
 * from a no-op (e.g. the record was discarded from the inspector meanwhile).
 */
export async function retryFailedAudioSync(
  projectId: string,
  fileId: string,
  cellId: string,
  audioId: string,
): Promise<number> {
  const records = await getOutboxFileAudioRecords(projectId, fileId)
  const stuck = records
    .filter((r) => r.status === "failed" && r.event.cellId === cellId)
    .filter((r) => (r.event.payload as { audioId?: unknown } | null)?.audioId === audioId)
    .map((r) => r.id)
  if (stuck.length === 0) return 0
  await requeueOutboxEvents(stuck)
  notifyAudioAttachmentsChanged(fileId)
  return stuck.length
}

export async function rehydrateShadowsFromOutbox(projectId: string, fileId: string): Promise<void> {
  const key = `${projectId}/${fileId}`
  if (rehydratedFiles.has(key)) return
  rehydratedFiles.add(key)
  const records = await getOutboxFileAudioRecords(projectId, fileId)
  for (const record of records) {
    const event = record.event
    const cellId = event.cellId
    if (!cellId) continue
    const payload = (event.payload ?? {}) as Record<string, unknown>
    if (event.kind === "cell.audio.attach") {
      const audioId = payload.audioId
      const url = payload.url
      const slot = payload.slot
      if (typeof audioId !== "string" || typeof url !== "string") continue
      // AQU-2426 (review, Nov 9): a words-only re-attach adds no clip and
      // chooses none, so it has nothing to show while it is queued.
      if (payload.wordsOnly === true) continue
      // ANY non-empty slot. (AQU-646 stage 3)
      //
      // This used to accept only the two well-known names, which meant a
      // QUEUED attach on an extra target track was dropped here — so a take
      // recorded offline onto track 2 vanished from the timeline on reload and
      // did not come back until the flusher delivered it. That is precisely
      // the SUB-48 disappearance this function exists to prevent, reintroduced
      // for every slot the list did not enumerate.
      if (typeof slot !== "string" || slot === "") continue
      injectOptimisticAudioAttachment(
        fileId,
        cellId,
        {
          audioId,
          url,
          slot,
          mimeType: typeof payload.mimeType === "string" ? payload.mimeType : null,
          voiceId: typeof payload.voiceId === "string" ? payload.voiceId : null,
          referenceAudioId: typeof payload.referenceAudioId === "string" ? payload.referenceAudioId : null,
          durationMs: typeof payload.durationMs === "number" ? payload.durationMs : null,
          label: typeof payload.label === "string" ? payload.label : null,
          trimStartMs: typeof payload.trimStartMs === "number" ? payload.trimStartMs : null,
          trimEndMs: typeof payload.trimEndMs === "number" ? payload.trimEndMs : null,
        },
        record.id,
      )
    } else if (event.kind === "cell.audio.remove") {
      const audioId = payload.audioId
      if (typeof audioId !== "string") continue
      // AQU-924: only ATTACHES are rehydrated from a `failed` record. A stuck
      // remove has nothing at risk (the clip is still on the server), and
      // re-injecting it would hide that clip again on load only for the first
      // read to un-hide it — a flicker asserting a deletion that never
      // happened. Still-pending removes rehydrate as before.
      if (record.status !== "pending") continue
      // The slot isn't in the remove payload; "recording" vs "generatedVoice"
      // only matters for which selection the remove shadow clears, and the
      // read-side prune keys removes by audioId — recording covers both.
      injectOptimisticAudioRemove(fileId, cellId, audioId, "recording", record.id)
    } else if (event.kind === "cell.audio.uncut") {
      // AQU-2492: an undo of a cut removes the piece the cut made, as the
      // remove it replaces did (pending only, for the same reason).
      const pieceAudioId = payload.pieceAudioId
      if (typeof pieceAudioId !== "string" || record.status !== "pending") continue
      injectOptimisticAudioRemove(fileId, cellId, pieceAudioId, "recording", record.id)
    } else if (event.kind === "cell.audio.validate" || event.kind === "cell.audio.unvalidate") {
      // AQU-2733: a vote queued offline still shows after a reload (pending
      // only: a stuck vote is one the server never took).
      const audioId = payload.audioId
      if (typeof audioId !== "string" || record.status !== "pending") continue
      const username = typeof payload.targetUsername === "string" ? payload.targetUsername : event.author
      if (typeof username !== "string" || username === "") continue
      const vote: AudioVote = event.kind === "cell.audio.unvalidate" ? "none" : payload.auto === true ? "auto" : "mine"
      injectOptimisticAudioVote(fileId, cellId, audioId, username, vote, record.id)
    } else if (event.kind === "cell.audio.select" && payload.audioId === null) {
      // A queued "nothing selected" (2026-09-28) — pending only, like removes:
      // a stuck one asserts nothing the server holds.
      const slot = payload.slot
      if (record.status !== "pending" || typeof slot !== "string" || slot === "") continue
      injectOptimisticAudioDeselect(fileId, cellId, slot, record.id)
    }
  }
  // AQU-1978: each rebuilt overlay keeps to the lane its queued event names.
  // Without this a take queued in one lane came back after a reload painted
  // into every lane until the flusher delivered it.
  learnShadowLanes(fileId, records)
}
