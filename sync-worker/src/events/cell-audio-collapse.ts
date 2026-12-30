// AQU-646: turning `cell_audio` rows into the per-cell shape the client reads.
//
// SPLIT OUT OF THE ROUTE, and not only for tidiness: this is the one piece of
// logic the client and the server have to agree about exactly — which slot a
// take is in, and which take in each slot is the active one — and the route
// around it needs a `AquillaDb` binding, an auth check and a `Request`. Pulling
// the HTTP handler into a client-side contract test would drag the worker's
// ambient globals into the client's build; this module is pure data in, pure
// data out, so both sides can import it.
//
// THE COLLAPSE IS WHERE A SELECTION CAN BE LOST. Before `selectedBySlot` it was
// an if/else over two slot literals with no fallthrough, so a take selected on
// an extra target-audio track arrived with its slot intact and was pointed at
// by nothing at all.

import { isCardAudioId } from '../../../db/shared/audio-id'
import { parseStoredLine, type GainPointPayload } from './volume-line'

interface AudioRowRaw {
  cell_id: string
  audio_id: string
  slot: string
  url: string
  mime_type: string | null
  voice_id: string | null
  reference_audio_id: string | null
  duration_ms: number | null
  label: string | null
  trim_start_ms: number | null
  trim_end_ms: number | null
  target_offset_ms: number | null
  /** AQU-2267 (0189). Optional, like the AQU-490 fields below, so a row built
   *  by hand need not know it; absent reads as NULL. */
  recordings_offset_ms?: number | null
  /** AQU-2327 (0193): the clip's volume and fades. Optional, absent = none. */
  gain_db?: number | null
  fade_in_ms?: number | null
  fade_out_ms?: number | null
  /** AQU-2664 (0211): loudness, true peak, evened-out target. Optional, absent = none. */
  loudness_lufs?: number | null
  true_peak_db?: number | null
  loudness_from_ms?: number | string | null
  loudness_to_ms?: number | string | null
  even_target_lufs?: number | null
  /** AQU-2668 (0233): the take's volume line, JSON text. Optional, absent = none. */
  gain_points_json?: string | null
  timings_json: string | null
  selected: number
  created_ts: number
  // AQU-490. Optional so a caller that builds rows by hand (the client-side
  // contract test does) need not know about them; absent reads as an
  // unvalidated dub with no recorder, which is what every pre-0096 row is.
  validator_count?: number | null
  role?: string | null
  created_by?: string | null
  /** Who has validated THIS take, newest vote first. Joined in by the route. */
  validators?: string[]
  /** AQU-2296: username → the server clock of that person's vote, as the
   *  route's `jsonb_object_agg(...)::text`. Absent on a hand-built row. */
  validator_decided_ts?: string | Record<string, unknown> | null
  /** AQU-2733: which of `validators` is the recorder's automatic vote from
   *  when the take was made. Absent on a hand-built row. */
  auto_validators?: string[] | string | null
  /** AQU-1767: the take this row was cut from (its group's root), or null. */
  piece_of?: string | null
  /** 0186: what ASR heard, and the AI-cleanup provenance (JSON text). */
  asr_text?: string | null
  asr_model?: string | null
  transcript_ai?: string | null
  /** AQU-2733: whose words the transcript is; NULL before 0217. */
  transcript_by_person?: boolean | string | null
  /** AQU-2698: the model that made the take's audio; NULL when unknown. */
  voice_model?: string | null
}

export interface AttachmentOut {
  audioId: string
  url: string
  slot: string
  mimeType: string | null
  voiceId: string | null
  referenceAudioId: string | null
  durationMs: number | null
  /** AQU-646 round 8: the take's permanent display name. */
  label: string | null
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
  targetOffsetMs: number | null
  /**
   * AQU-2267: where this take sits FOLLOWING THE RECORDINGS, measured the same
   * way as `targetOffsetMs` (its place following the source) from its line's
   * start in that layout. NULL = no place of its own there: that timing reads
   * `targetOffsetMs`, as every take placed before the column existed does.
   */
  recordingsOffsetMs: number | null
  /** AQU-2327: present only when set — volume in dB, fades in ms. */
  gainDb?: number
  fadeInMs?: number
  fadeOutMs?: number
  /** AQU-2664: present only when set — LUFS, dBTP, LUFS. */
  loudnessLufs?: number
  truePeakDb?: number
  /** The window the reading measured, ms (to absent = the end). */
  loudnessFromMs?: number
  loudnessToMs?: number
  evenTargetLufs?: number
  /** AQU-2668: present only when the take has a volume line — points on its
   *  recording's clock; then `gainDb` is the line's average (older copies). */
  gainPoints?: GainPointPayload[]
  /**
   * AQU-490: how many people have validated this take, and who.
   *
   * The count is denormalized onto cell_audio and `validators` is joined from
   * cell_audio_validators, so the two always agree — but the COUNT is the one
   * to compare against a threshold. A viewer works out "have I validated
   * this?" by looking for themselves in `validators`; the server deliberately
   * does not send a per-viewer bit, because that would make this response
   * uncacheable across the people looking at the same file.
   */
  validatorCount: number
  validators: string[]
  /**
   * AQU-2296: username → when that person validated this take (server clock,
   * ms). A name missing from it has no known stamp — the popover then shows
   * the name with no date line rather than an "Invalid Date".
   */
  validatorDecidedTs: Record<string, number>
  /**
   * AQU-2733: which of `validators` is the recorder's vote the app cast for
   * them when the take was made, not one a person gave. Sent only when there
   * is one. The transcript check leaves those out.
   */
  autoValidators?: string[]
  /**
   * 'dub' — somebody's translation of this line. 'source' — the shared
   * programme audio an import attached, which sits SELECTED on every cell of a
   * media file and is therefore never counted, never validated, and never
   * auto-validated. See migration 0096.
   */
  role: "dub" | "source"
  /**
   * Who recorded it, for the self-validation rule. NULL is UNKNOWN — a take
   * whose attach event is gone, or a project the rollout has not reached — and
   * must never be treated as a match for the current viewer.
   */
  recordedBy: string | null
  /**
   * AQU-1767: the take this one was CUT from — its piece group's root — or
   * null for a whole take and for a cut's first piece (which IS the root).
   * Group key = `pieceOf ?? audioId`. Selection is per group: when one piece
   * of a group is selected, every live piece of it is.
   */
  pieceOf: string | null
  /**
   * 0186 (two-step transcription): what ASR heard for this clip, kept through
   * corrections, and the model that heard it. Null for clips transcribed
   * before the column existed.
   */
  asrText: string | null
  asrModel: string | null
  /** AQU-2698: the model that made this take's audio. Absent when unknown. */
  voiceModel?: string
  /** Provenance of an AI cleanup while the transcript is still the AI's. */
  transcriptAi: { model: string; at: number; changes: number } | null
  /** AQU-2733: true when a person saved the transcript's words, false when a
   *  transcription or an AI cleanup wrote them. Absent when unknown (written
   *  before 0217). */
  transcriptByPerson?: boolean
  /** AQU-2266: a LangQuest card's place in its version — the smaller plays
   *  first. Sent only for a version of several pieces. */
  cardTs?: number
}

/**
 * AQU-2266: every row a LangQuest version has had, removed ones too. A card
 * replaced by a new recording (the Station's Save), or cut and its first part
 * deleted, is a newer row that must still play in its card's place, and only
 * the removed row says where that was.
 */
export interface CardLineageRow {
  cell_id: string
  audio_id: string
  url: string
  reference_audio_id: string | null
  piece_of: string | null
  created_ts: number
}

const groupKeyOf = (r: Pick<AudioRowRaw, 'cell_id' | 'audio_id' | 'piece_of'>): string =>
  `${r.cell_id}\u0000${r.piece_of ?? r.audio_id}`
const isCardRow = (r: Pick<AudioRowRaw, 'audio_id' | 'piece_of' | 'reference_audio_id'>): boolean =>
  isCardAudioId(r.audio_id) || isCardAudioId(r.piece_of) || isCardAudioId(r.reference_audio_id)

/** Is it a card, or made from one: cleaned, re-voiced, then cleaned again? */
function madeFromCard(rows: readonly AudioRowRaw[]): (r: AudioRowRaw) => boolean {
  const byId = new Map(rows.map((r) => [`${r.cell_id}\u0000${r.audio_id}`, r]))
  return (r) => {
    const seen = new Set<AudioRowRaw>()
    for (let at: AudioRowRaw | undefined = r; at && !seen.has(at);
      at = at.reference_audio_id ? byId.get(`${at.cell_id}\u0000${at.reference_audio_id}`) : undefined) {
      if (isCardRow(at)) return true
      seen.add(at)
    }
    return false
  }
}

/** The versions whose card order the live rows alone can't tell (their ids). */
export function cardGroupsNeedingLineage(rows: readonly AudioRowRaw[]): string[] {
  const out = new Set<string>()
  const ofCard = madeFromCard(rows)
  for (const r of rows) if (r.piece_of && !isCardAudioId(r.audio_id) && ofCard(r)) out.add(r.piece_of)
  return [...out]
}

/** Each live piece of a LangQuest version → when its CARD was stored. */
function cardPlaces(rows: readonly AudioRowRaw[], lineage: readonly CardLineageRow[]): Map<AudioRowRaw, number> {
  const ofCard = madeFromCard(rows)
  const groups = new Map<string, { live: AudioRowRaw[]; known: Map<string, CardLineageRow | AudioRowRaw>; card: boolean }>()
  for (const r of rows) {
    const key = groupKeyOf(r)
    let g = groups.get(key)
    if (!g) groups.set(key, (g = { live: [], known: new Map(), card: false }))
    g.live.push(r)
    g.known.set(r.audio_id, r)
    g.card ||= ofCard(r)
  }
  for (const r of lineage) groups.get(groupKeyOf(r))?.known.set(r.audio_id, r)
  const out = new Map<AudioRowRaw, number>()
  for (const { live, known, card } of groups.values()) {
    if (!card || live.length < 2) continue
    // The first row of each recording: a cut's second part shares its card's.
    const firstOf = new Map<string, CardLineageRow | AudioRowRaw>()
    for (const r of known.values()) {
      const first = firstOf.get(r.url)
      if (!first || Number(r.created_ts) < Number(first.created_ts)) firstOf.set(r.url, r)
    }
    for (const row of live) {
      // Back from a replacement to the card it replaced.
      let at = firstOf.get(row.url)!
      const seen = new Set<string>([at.url])
      for (;;) {
        const from = at.reference_audio_id ? known.get(at.reference_audio_id) : undefined
        if (!from || seen.has(from.url)) break
        seen.add(from.url)
        at = firstOf.get(from.url)!
      }
      out.set(row, Number(at.created_ts))
    }
  }
  return out
}

function parseTranscriptAi(raw: string | null | undefined): AttachmentOut["transcriptAi"] {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<NonNullable<AttachmentOut["transcriptAi"]>>
    return typeof v.model === "string" && typeof v.at === "number" && typeof v.changes === "number"
      ? { model: v.model, at: v.at, changes: v.changes }
      : null
  } catch {
    return null
  }
}

/**
 * `ARRAY_AGG` comes back as a real array through some drivers and as Postgres's
 * own literal — `{ana,bo}`, or `{}` when empty — through others. Measured on
 * the live dev worker it was the literal, so a reader doing
 * `validators.includes(me)` on it would be asking a STRING whether it contains
 * a substring: false for "ana" and true for "a", which is worse than useless.
 *
 * Normalised here rather than at the readers, because there are five of them.
 */
function normalizeValidators(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string")
  if (typeof raw !== "string") return []
  const inner = raw.trim().replace(/^\{/, "").replace(/\}$/, "")
  if (inner === "") return []
  // Usernames cannot contain a comma or a quote, so a plain split is enough;
  // the quotes Postgres adds around awkward values are stripped anyway.
  return inner.split(",").map((v) => v.trim().replace(/^"|"$/g, "")).filter(Boolean)
}

/** AQU-2733: present only when somebody's vote is the automatic one. */
function autoValidatorsOf(raw: unknown): { autoValidators?: string[] } {
  const names = normalizeValidators(raw)
  return names.length > 0 ? { autoValidators: names } : {}
}

/**
 * AQU-2296: `jsonb_object_agg(...)::text` → `{ username: ms }`.
 *
 * Tolerant on purpose: null/absent (no votes, or a worker that predates the
 * column) reads as an empty record, and a value that is not a finite number is
 * dropped rather than carried to the UI, where it would render as
 * "Invalid Date". A driver that hands back an already-parsed object still works.
 */
function normalizeValidatorStamps(raw: unknown): Record<string, number> {
  let parsed: unknown = raw
  if (typeof raw === "string") {
    if (raw.trim() === "") return {}
    try {
      parsed = JSON.parse(raw)
    } catch {
      return {}
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  const out: Record<string, number> = {}
  for (const [username, value] of Object.entries(parsed as Record<string, unknown>)) {
    // `Number(null)` and `Number("")` are both 0, a finite number that would
    // date the vote to 1970 — so absent and blank are rejected by value, not
    // left to the finite check.
    if (value == null || value === "") continue
    const ts = Number(value)
    if (Number.isFinite(ts) && ts > 0) out[username] = ts
  }
  return out
}

export interface CellAudioOut {
  attachments: Record<string, AttachmentOut>
  /**
   * The active clip in EVERY slot, keyed by slot. (AQU-646 stage 3)
   *
   * THIS IS THE ONLY PLACE A SELECTION COULD BE LOST, and before this field it
   * was: the two named pointers below are an `if/else if` over two literals
   * with no fallthrough, so a row selected in any third slot arrived inside
   * `attachments` with its slot intact and was pointed at by nothing. Extra
   * target-audio tracks address their takes by their own track id, so that
   * third slot is now the normal case.
   */
  selectedBySlot: Record<string, string>
  /** Active clip in the "recording" slot. A PURE PROJECTION of the map above —
   *  kept because dozens of readers use it and it is the default track's whole
   *  contract, but derived rather than assigned so the two cannot drift. */
  selectedAudioId: string | null
  /** Active clip in the "generatedVoice" slot. Also a projection. */
  selectedGeneratedVoiceAudioId: string | null
  /** Whisper word timings by audioId. */
  audioTimings: Record<string, unknown>
}

export type { AudioRowRaw }

/** Fold the file's rows into the per-cell response body. */
export function collapseCellAudioRows(
  rows: readonly AudioRowRaw[],
  /** AQU-2266: the rows of `cardGroupsNeedingLineage`'s versions. */
  lineage: readonly CardLineageRow[] = [],
): Record<string, CellAudioOut> {
  const cardTs = cardPlaces(rows, lineage)
  const cells: Record<string, CellAudioOut> = {}
  const rowsById = new Map<string, AudioRowRaw>()
  for (const r of rows) {
    let entry = cells[r.cell_id]
    if (!entry) {
      entry = {
        attachments: {},
        selectedBySlot: {},
        selectedAudioId: null,
        selectedGeneratedVoiceAudioId: null,
        audioTimings: {},
      }
      cells[r.cell_id] = entry
    }
    entry.attachments[r.audio_id] = {
      audioId: r.audio_id,
      url: r.url,
      slot: r.slot,
      mimeType: r.mime_type,
      voiceId: r.voice_id,
      referenceAudioId: r.reference_audio_id,
      durationMs: r.duration_ms,
      label: r.label,
      trimStartMs: r.trim_start_ms,
      trimEndMs: r.trim_end_ms,
      targetOffsetMs: r.target_offset_ms,
      recordingsOffsetMs: r.recordings_offset_ms ?? null,
      ...(r.gain_db != null ? { gainDb: Number(r.gain_db) } : {}),
      ...(r.fade_in_ms != null ? { fadeInMs: Number(r.fade_in_ms) } : {}),
      ...(r.fade_out_ms != null ? { fadeOutMs: Number(r.fade_out_ms) } : {}),
      ...(r.loudness_lufs != null ? { loudnessLufs: Number(r.loudness_lufs) } : {}),
      ...(r.true_peak_db != null ? { truePeakDb: Number(r.true_peak_db) } : {}),
      ...(r.loudness_from_ms != null ? { loudnessFromMs: Number(r.loudness_from_ms) } : {}),
      ...(r.loudness_to_ms != null ? { loudnessToMs: Number(r.loudness_to_ms) } : {}),
      ...(r.even_target_lufs != null ? { evenTargetLufs: Number(r.even_target_lufs) } : {}),
      ...(() => {
        const gainPoints = parseStoredLine(r.gain_points_json)
        return gainPoints ? { gainPoints } : {}
      })(),
      // AQU-490. The defaults are the pre-0096 reading of a row: no votes, a
      // dub, no known recorder. `role` is narrowed rather than cast, so a
      // value the schema's CHECK could not produce still lands on 'dub' — the
      // safe side, since 'source' is what excludes a take from being counted.
      validatorCount: Number(r.validator_count ?? 0) || 0,
      validators: normalizeValidators(r.validators),
      validatorDecidedTs: normalizeValidatorStamps(r.validator_decided_ts),
      ...autoValidatorsOf(r.auto_validators),
      role: r.role === "source" ? "source" : "dub",
      recordedBy: r.created_by ?? null,
      pieceOf: r.piece_of ?? null,
      asrText: r.asr_text ?? null,
      asrModel: r.asr_model ?? null,
      ...(r.voice_model ? { voiceModel: r.voice_model } : {}),
      ...(cardTs.has(r) ? { cardTs: cardTs.get(r)! } : {}),
      transcriptAi: parseTranscriptAi(r.transcript_ai),
      ...(r.transcript_by_person == null ? {} : { transcriptByPerson: r.transcript_by_person === true || r.transcript_by_person === 't' || r.transcript_by_person === 'true' }),
    }
    if (r.timings_json) {
      try {
        entry.audioTimings[r.audio_id] = JSON.parse(r.timings_json)
      } catch {
        // ignore malformed timings — playback degrades to no karaoke
      }
    }
    if (r.selected === 1) {
      // AQU-1767: a cut take keeps EVERY live piece selected, so a slot can
      // hold several selected rows. The pointer names the group by its EARLIEST
      // piece in the clip — "the take that plays" first — and `selectedPieces`
      // on the client expands it back to all of them. Without this the newest
      // piece (the last row in created order) would win by accident.
      const prior = entry.selectedBySlot[r.slot]
      const priorRow = prior ? rowsById.get(`${r.cell_id}\u0000${prior}`) : undefined
      // Two selected rows from DIFFERENT groups is not a state the projection
      // produces; if old data holds one, the last row still wins as before.
      const sameGroup =
        priorRow != null && (priorRow.piece_of ?? priorRow.audio_id) === (r.piece_of ?? r.audio_id)
      // AQU-2266: a LangQuest version's first piece is its first CARD.
      const [mine, theirs] = [cardTs.get(r), priorRow ? cardTs.get(priorRow) : undefined]
      const earlier = mine != null && theirs != null && mine !== theirs
        ? mine < theirs
        : Number(r.trim_start_ms ?? 0) < Number(priorRow?.trim_start_ms ?? 0)
      if (!sameGroup || earlier) {
        entry.selectedBySlot[r.slot] = r.audio_id
      }
    }
    rowsById.set(`${r.cell_id}\u0000${r.audio_id}`, r)
  }

  // The two named pointers, derived from the map rather than written beside it.
  // Assigning them in the loop above is what let the two shapes disagree; a
  // projection cannot.
  for (const entry of Object.values(cells)) {
    entry.selectedAudioId = entry.selectedBySlot["recording"] ?? null
    entry.selectedGeneratedVoiceAudioId = entry.selectedBySlot["generatedVoice"] ?? null
  }

  return cells
}
