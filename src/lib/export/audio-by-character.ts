// Client-side export: one track per character, every take sitting at its own
// place on the timeline, zipped.
//
// WHAT THIS USED TO BE, and why it changed (Sam, 2026-08-18: "what it is right
// now is definitely not sufficient for what it's supposed to be"). It used to
// CONCATENATE each character's takes — forty minutes of Nicodemus glued end to
// end, with no way to tell which line is which or where any of it belongs.
// That is not a dubbing deliverable; it is an audio scrapbook.
//
// The shape it should have had already existed in codex-editor
// (`src/exportHandler/characterAudioExporter.ts`), which builds each character
// on a bed of silence with every clip delayed to its cell's start time, starts
// every file at 0:00 so they drop into a DAW already aligned, and trims to that
// character's last spoken line. This is that, minus ffmpeg: we have no binary
// in a browser, so the placement happens in PCM — which costs nothing, because
// every clip is already decoded to mono at the same 48 kHz codex renders at.
//
// Memory is the one real constraint ffmpeg saved them from. A character who
// speaks once at minute forty still implies a forty-minute track, so characters
// are rendered ONE AT A TIME, straight into 16-bit, and handed to the zip as a
// Blob before the next begins.
//
// Pure functions (grouping, preview, placement) are unit-testable in happy-dom.
// The orchestrator takes an injected decode/fetch so tests can supply fakes;
// production wires real Web Audio + sync-worker fetch.

import { applyClipLevelPcm, exportGainDb, guardPeak, levelFields } from "@/lib/export/clip-level"
import JSZip from "jszip"
import { resolvePcmWindow } from "@/lib/audio/pcm-window"
import type { CellData } from "@/hooks/useCells"
import type { ProjectTtsSettings } from "@/lib/parsers/types"
import { assignedCastVoiceId, resolveCastVoice } from "@/lib/audio/voices"
import { targetChipGeom } from "@/lib/timeline/lane-timing"
import { encodeWavPcm16Chunks, quantisePcm16, type Pcm16Chunk } from "@/lib/audio/wav-encode"
import { parseFrontierAudioUrl } from "@/lib/audio/upload"
import { TARGET_RATE } from "@/lib/audio/decode-mono"
import { isInternalIdName, stripInternalIds } from "./internal-id-names"
import { defaultTrackTakeId, isSilencedForExport } from "./audio-validation-scope"

export interface CharacterClip {
  cellId: string
  audioId: string
  /** frontier-audio:// URL on the chosen attachment. */
  url: string
  /**
   * Where this take belongs on the episode's timeline, in seconds.
   *
   * null means the cell has no start time — an untimed line, which CANNOT be
   * placed. It is counted and reported rather than dropped in silence or, as
   * the old concatenating export did, glued on somewhere it does not belong.
   */
  startSec: number | null
  /** The cue's own end, when it has one. Used only to decide where a
   *  character's track stops. */
  endSec: number | null
  /**
   * Where the line sits in the document, counted over the cells as they are
   * read. (AQU-2811)
   *
   * Only a TIE-BREAK, and only for the unsynced episode mix: two lines cued at
   * the same second have to be laid down in a defined order, and "whichever
   * character the grouping happened to reach first" is not one. A clip shared
   * by several cells keeps the earliest, which is the cell that also gave it
   * its `startSec`.
   */
  documentIndex: number
  /** The attachment's own length, when it knows it. Lets the unsynced episode
   *  estimate say how long the file will run before anything is decoded. */
  durationMs?: number | null
  /**
   * This cell's window into the clip, in ms (2026-08-27).
   *
   * Carried because the mix must contain what the timeline PLAYS: `startSec`
   * is the audible start, so laying the whole recording there put every take
   * late by its head trim — and `take-margins.ts` gives essentially every
   * recorded take one at birth. It is also what distinguishes two cells that
   * share one imported clip: same `audioId`, different slice.
   */
  trimStartMs?: number | null
  trimEndMs?: number | null
  /** AQU-2327: the take's volume and fades, applied as the timeline plays them. */
  gainDb?: number | null
  /** AQU-2664 (review M3): its track's volume, apart from the take's (−∞ = silence). */
  trackGainDb?: number | null
  fadeInMs?: number | null
  fadeOutMs?: number | null
}

export interface CharacterGroup {
  /** Stable identity for the group — the resolved character name when there is
   *  one, else the voice id. */
  key: string
  /** What the character is CALLED. This is what names the file in the zip. */
  name: string
  color?: string
  clips: CharacterClip[]
}

export interface CharacterPreview {
  key: string
  name: string
  color?: string
  /** Lines this export will write: a recording AND, where the deliverable
   *  lays takes on a timeline, a place to put it. See `PreviewAudioOptions`. */
  clipCount: number
  /** Lines belonging to this character with NOTHING recorded yet. The reason
   *  this preview exists: a character who is entirely unrecorded should be
   *  visible BEFORE the export, not discovered by opening the zip. */
  missingCount: number
  /** Lines with a recording but no start time. The timeline mix cannot place
   *  these, so there they are NOT in `clipCount`; a by-line export writes them
   *  anyway (without a timestamp), so there they are in both. */
  untimedCount: number
  /** Sum of known attachment durations; null when any clip lacks durationMs. */
  totalDurationMs: number | null
}

/** Pick the best-available audio for a cell: recording slot first, else
 *  generated-voice slot. Returns null when the cell has no usable audio.
 *  AQU-2148: "usable" is the point — a slot whose selected take was removed
 *  falls through to the other rather than resolving to a dead id and dropping
 *  the line out of the deliverable. See `defaultTrackTakeId`. */
function bestAudioId(cell: CellData): string | null {
  return defaultTrackTakeId(cell)
}

/**
 * What to call a line that nobody has cast. (AQU-646, 2026-08-20)
 *
 * `resolveCastVoice` falls back to the project's built-in Narrator for any
 * cell with no assignment, so every unlabeled line used to collect under a
 * character called **Narrator** — in the export preview, in the project report
 * Anna files per episode, and in a delivered track named `..._NARRATOR.wav`.
 * In a document about who says what, that reads as a character somebody cast,
 * and Sam flagged it on the first real report: there is no Narrator in this
 * episode.
 *
 * The label and the file-name key are separate on purpose. `characterKey()`
 * would turn the display label into `no_character_assigned`, which is a
 * mouthful in a folder of forty tracks; `NO_CHARACTER` sorts and reads better
 * beside `JESUS` and `NICODEMUS`.
 */
export const UNNAMED_CHARACTER_LABEL = "(no character assigned)"
export const UNNAMED_CHARACTER_KEY = "NO_CHARACTER"

/**
 * The character this line belongs to, and the key that groups it.
 *
 * "Nobody has cast this" is decided by the absence of an EXPLICIT assignment,
 * never by the resolved voice being the Narrator. The Narrator is editable in
 * place — a project that renames it and genuinely uses it as a character would
 * otherwise have every one of its lines filed under "no character assigned",
 * which is the same class of lie in the opposite direction.
 */
export function characterIdentity(
  cell: CellData,
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
): { key: string; name: string; color?: string } {
  const named = resolveName?.(cell)?.trim() || null
  if (named) {
    const voice = resolveCastVoice(settings, cell, cell.ttsSettings?.voiceId)
    return { key: named, name: named, ...(voice.color ? { color: voice.color } : {}) }
  }
  const explicit = assignedCastVoiceId(settings, cell) ?? cell.ttsSettings?.voiceId
  if (!explicit) return { key: UNNAMED_CHARACTER_KEY, name: UNNAMED_CHARACTER_LABEL }
  const voice = resolveCastVoice(settings, cell, cell.ttsSettings?.voiceId)
  // AQU-1461: A VOICE NAMED BY ITS ID IS NOT A CAST CHARACTER. The New voice
  // modal requires a name, but `voices` is persisted project JSON that imports,
  // other clients and the Agent API all write — so an id can arrive here, and it
  // used to travel straight into `..._a89dec11-d60e-48c1-….wav`. Reusing the
  // uncast label rather than inventing a third one keeps the GROUPING keyed on
  // `voice.id`, so two id-named voices stay two tracks, and lands the delivered
  // file on `NO_CHARACTER` — the name this export already uses for a line with
  // no character to put there.
  if (isInternalIdName(voice.name) || voice.name.trim() === "") {
    return { key: voice.id, name: UNNAMED_CHARACTER_LABEL, ...(voice.color ? { color: voice.color } : {}) }
  }
  return { key: voice.id, name: voice.name, ...(voice.color ? { color: voice.color } : {}) }
}

/**
 * Who a clip belongs to, named the way the rest of the app names them.
 *
 * WHY THIS IS A PARAMETER. Grouping used to go straight to `resolveCastVoice`,
 * which reads `castAssignments`. That is right when the AUDIO character sheet
 * was imported — it writes assignments for cue ids — and silently wrong when
 * only the SUBTITLE sheet was, because a cue then has no assignment of its own
 * and every take collapses into one default-voice group. The caller passes a
 * resolver that goes through the links (`lib/timeline/cue-character.ts`), which
 * is exactly what the chip strip and the recorder already do, so the zip agrees
 * with what was on screen.
 */
export type ResolveCharacterName = (cell: CellData) => string | null

export function groupAudioByCharacter(
  cells: CellData[],
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
): CharacterGroup[] {
  const order: string[] = []
  const byKey = new Map<string, CharacterGroup>()

  for (const [documentIndex, cell] of cells.entries()) {
    const audioId = bestAudioId(cell)
    if (!audioId) continue
    const attachment = cell.attachments?.[audioId]
    if (!attachment?.url) continue
    // AQU-965: validated-only withdrew this take. Leaving it out IS silence in
    // place here — every clip is laid on a silent track at its own timeline
    // second (`placeClips`), so the line falls quiet and every other take in
    // the character's track keeps the position it had — which is what makes
    // the stems drop into a DAW still aligned. A withdrawn take at the very
    // END of a character's part shortens the trailing silence (its cue window
    // leaves `trackDurationSec` with it); every stem still starts at 0:00, so
    // nothing earlier moves.
    if (isSilencedForExport(attachment)) continue
    // The NAME is the identity when we have one: two cells sharing a character
    // belong together even if they resolved to different voices. A line nobody
    // cast is its own group — see `characterIdentity`.
    const identity = characterIdentity(cell, settings, resolveName)
    const key = identity.key
    let group = byKey.get(key)
    if (!group) {
      group = { key, name: identity.name, ...(identity.color ? { color: identity.color } : {}), clips: [] }
      byKey.set(key, group)
      order.push(key)
    }
    // ONE CLIP, ONE PLACE. A combined "voice together" generation is attached
    // to every cell it covers under the same id, and the old export pushed it
    // once per cell — so a line recorded together with three others was
    // concatenated three times. Placed on a timeline that would be three copies
    // stacked on themselves. The earliest covering cue is where it starts.
    // …but a shared clip is only ONE place when the cells play the SAME slice
    // of it. An imported media file is attached to many cues under one id with
    // a different trim window each (`attach-media.ts`), and those are
    // genuinely different audio — collapsing them exported one cue's slice for
    // all of them (2026-08-27).
    const trimStartMs = attachment.trimStartMs ?? null
    const trimEndMs = attachment.trimEndMs ?? null
    // AQU-981: a range uploaded as one file gives each line it covers a take
    // of its own over the SAME url, so the clip is known by the bytes it plays
    // as well as by its id.
    const existing = group.clips.find((c) =>
      sameClipSlice(c, { audioId, url: attachment.url, trimStartMs, trimEndMs }),
    )
    // WHERE THE TAKE SITS, NOT WHERE ITS LINE STARTS. (AQU-646 stage 4)
    //
    // This is the MIX deliverable — every clip laid on silence at its timeline
    // second — so reading the cell's start meant a chip somebody dragged came
    // out of the zip at the position it used to have, and the mix disagreed
    // with the timeline on screen. `targetChipGeom` is the resolver the lane
    // itself draws with (the take's own `targetOffsetMs`, falling back to the
    // cell's for takes made before there was anywhere else to put one), so the
    // two now agree by construction.
    //
    // Falls back to the cell when geometry cannot be resolved — an untimed
    // line has no section to place against, and that case is already handled
    // downstream by counting it as unplaceable.
    const geom = targetChipGeom(cell, attachment)
    const startSec = geom?.start ?? cell.startTime ?? null
    // THE CUE'S WINDOW, NOT THE TAKE'S OWN END (Sam, 2026-08-27).
    //
    // `trackDurationSec` runs a character's track to whichever is later: where
    // the audio stops, or where the last line it speaks was supposed to end.
    // The first half it computes itself from the placed audio, so this field is
    // only ever the second half — which is what the doc on `endSec` has always
    // said and what the code stopped supplying when it began reading
    // `geom.end`, the take's own audible end. Handing the take's end to both
    // halves made the comparison meaningless, and on a clip shared by several
    // cues (whose trim window can be minutes into a long import) it ran the
    // track minutes past the episode in silence.
    const endSec = cell.endTime ?? null
    if (existing) {
      if (startSec != null && (existing.startSec == null || startSec < existing.startSec)) {
        existing.startSec = startSec
      }
      if (endSec != null && (existing.endSec == null || endSec > existing.endSec)) {
        existing.endSec = endSec
      }
      continue
    }
    group.clips.push({
      cellId: cell.id, audioId, url: attachment.url, startSec, endSec, trimStartMs, trimEndMs,
      documentIndex, durationMs: attachment.durationMs ?? null,
      ...levelFields(attachment),
    })
  }
  return order.map((k) => byKey.get(k)!)
}

/** The fields that say WHICH AUDIO, PLAYED HOW — enough to tell two cells
 *  sharing one clip from two cells playing different slices of it. */
interface ClipSlice {
  audioId: string
  url: string
  trimStartMs?: number | null
  trimEndMs?: number | null
}

/**
 * Are these two clips the same audio playing the same slice?
 *
 * AQU-981 / 2026-08-27, extracted here (AQU-2811) because the rule is needed
 * twice: within a character while grouping, and again ACROSS characters when
 * the whole episode collapses onto one track. The id alone is not enough — a
 * range uploaded as one file gives every line it covers a take of its own over
 * the same url — and the id alone is too much: an imported media file is
 * attached to many cues under one id with a different trim window each, and
 * those are genuinely different audio.
 */
export function sameClipSlice(a: ClipSlice, b: ClipSlice): boolean {
  return (
    (a.audioId === b.audioId || a.url === b.url) &&
    (a.trimStartMs ?? null) === (b.trimStartMs ?? null) &&
    (a.trimEndMs ?? null) === (b.trimEndMs ?? null)
  )
}

/**
 * ONE CLIP, ONE PLACE — across characters, not just within one. (AQU-2811)
 *
 * `groupAudioByCharacter` already collapses a shared clip inside a character's
 * own track, which is all the per-character zip needs: each track is written
 * on its own, so a clip reaching two characters is one clip on each of two
 * separate files. The full-episode mix flattens those tracks onto ONE, and
 * there the same two copies land on top of each other at the same second and
 * SUM — the client hears the line spoken twice over itself (Living on the
 * Edge, 2026-12-01).
 *
 * That happens whenever a "Voice together" clip, or a range uploaded as one
 * file, covers cells cast to different characters: the clip carries no slice
 * to tell them apart, so every covering cell plays the whole thing. Collapsing
 * on the flattened list fixes it for the mix without touching the per-track
 * deliverable, and it keeps the merge rule the grouping already used — the
 * earliest covering cue is where it starts, the latest is where its window
 * ends.
 */
export function mergeSharedClips(clips: readonly CharacterClip[]): CharacterClip[] {
  const out: CharacterClip[] = []
  for (const clip of clips) {
    const existing = out.find((c) => sameClipSlice(c, clip))
    if (!existing) {
      out.push({ ...clip })
      continue
    }
    if (clip.startSec != null && (existing.startSec == null || clip.startSec < existing.startSec)) {
      existing.startSec = clip.startSec
      existing.documentIndex = clip.documentIndex
    }
    if (clip.endSec != null && (existing.endSec == null || clip.endSec > existing.endSec)) {
      existing.endSec = clip.endSec
    }
  }
  return out
}

/**
 * Who is in this export, and — the part that matters — who ISN'T.
 *
 * Scans EVERY cell that resolves to a character, recorded or not, which is the
 * lesson from codex-editor's preview. Grouping alone can only describe what
 * will be written, so a character with no takes at all simply vanished from the
 * list; you found out by opening the zip and noticing someone missing. Here a
 * character with nothing recorded appears with a count of zero, before the
 * export runs.
 */
export interface PreviewAudioOptions {
  /**
   * Does the deliverable being previewed need every take to sit on a timeline?
   *
   * True (the default) for the by-character mix, which lays each take on
   * silence at its own second and so has nowhere to put a line with no start
   * time. False for the by-line export, which copies an untimed take across
   * as it is — the same preview used to tell a Bible book with a recording on
   * every verse that "nothing is recorded yet", because no verse has a start
   * time and so no take counted.
   */
  needsTiming?: boolean
}

export function previewAudioByCharacter(
  cells: CellData[],
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
  options: PreviewAudioOptions = {},
): CharacterPreview[] {
  const needsTiming = options.needsTiming ?? true
  const order: string[] = []
  const byKey = new Map<string, CharacterPreview>()
  const durationsKnown = new Map<string, boolean>()
  // Placed clips are deduped, so the counts have to be too — a combined take
  // covering four cells is ONE thing to export, not four.
  const countedClips = new Map<string, Set<string>>()

  for (const cell of cells) {
    const identity = characterIdentity(cell, settings, resolveName)
    const key = identity.key
    let row = byKey.get(key)
    if (!row) {
      row = {
        key,
        name: identity.name,
        ...(identity.color ? { color: identity.color } : {}),
        clipCount: 0,
        missingCount: 0,
        untimedCount: 0,
        totalDurationMs: 0,
      }
      byKey.set(key, row)
      order.push(key)
      durationsKnown.set(key, true)
      countedClips.set(key, new Set())
    }

    const audioId = bestAudioId(cell)
    const attachment = audioId ? cell.attachments?.[audioId] : undefined
    if (!audioId || !attachment?.url) {
      row.missingCount += 1
      continue
    }
    const seen = countedClips.get(key)!
    // AQU-981: a range's lines each hold their own id over one url — one clip.
    if (seen.has(audioId) || seen.has(attachment.url)) continue
    seen.add(audioId)
    seen.add(attachment.url)

    if (cell.startTime == null) {
      row.untimedCount += 1
      if (needsTiming) continue
    }
    row.clipCount += 1
    const dur = attachment.durationMs
    if (dur == null) durationsKnown.set(key, false)
    else if (row.totalDurationMs != null) row.totalDurationMs += dur
  }

  // The uncast lines go LAST. They are not a character, so they do not belong
  // in the middle of a cast list sorted by first appearance — and a reader
  // scanning for a name should not have to step over them.
  const ordered = [
    ...order.filter((k) => k !== UNNAMED_CHARACTER_KEY),
    ...order.filter((k) => k === UNNAMED_CHARACTER_KEY),
  ]
  return ordered.map((k) => {
    const row = byKey.get(k)!
    return { ...row, totalDurationMs: durationsKnown.get(k) ? row.totalDurationMs : null }
  })
}

/** A decoded take and the second it belongs at. */
export interface PlacedClip {
  pcm: Float32Array
  startSec: number
  /** AQU-2327: the take was raised above its recorded level, so its own
   *  peaks go through the peak guard even where nothing overlaps it. */
  raised?: boolean
}

/** Silence after the last take, so a lossy encoder or a player's fade cannot
 *  clip the final syllable. codex-editor pads by the same 250ms. */
export const TRACK_TAIL_PAD_SEC = 0.25

/**
 * Where a character's track has to end.
 *
 * The later of what was RECORDED and what the cue WINDOW asked for, plus the
 * pad. codex-editor clamps to the cue window instead (ffmpeg's
 * `amix duration=first`), which silently truncates a take that overran its
 * line — and losing recorded audio to save a second of silence is the wrong
 * trade in a deliverable someone is going to mix.
 */
export function trackDurationSec(
  clips: readonly { startSec: number; lengthSec: number; endSec?: number | null }[],
): number {
  let end = 0
  for (const c of clips) {
    const recorded = c.startSec + c.lengthSec
    const window = c.endSec != null && c.endSec > c.startSec ? c.endSec : 0
    end = Math.max(end, recorded, window)
  }
  return end > 0 ? end + TRACK_TAIL_PAD_SEC : 0
}

/** The two things the unsynced mix needs of a take: where its cue put it, and
 *  how long it actually runs. */
export interface SequenceableClip {
  startSec: number
  lengthSec: number
  /** Tie-break for two takes cued at the same second. */
  documentIndex?: number
}

/**
 * Push each take later until nothing overlaps anything. (AQU-2811)
 *
 * THE UNSYNCED DELIVERABLE. The episode mix lays every take at its own cue and
 * sums what collides, because that is what a synced dub is: the dubbed line
 * belongs where the English line was, and two characters speaking together is
 * real in this material (AQU-2650). But a translated line is routinely LONGER
 * than the line it replaces, so a take that overruns its slot plays over the
 * start of the next one — and a client who only wants clean audio, with no
 * obligation to the English timing, hears two voices talking over each other
 * (Living on the Edge, 2026-12-01: Arabic "Real God", one of them at ~1:49).
 *
 * So: keep each take at its cue where it fits, and where it does not, start it
 * the moment the take before it ends. Lines that never collided do not move at
 * all, which is why this is preferred over gluing every take end to end — the
 * pauses the episode was paced with survive, and only an actual overrun costs
 * anything. An overrun cascades: pushing one line can push the next, and the
 * next.
 *
 * Ordered by cue, then by document position, so the result does not depend on
 * which character the grouping reached first.
 */
export function sequenceWithoutOverlap<T extends SequenceableClip>(clips: readonly T[]): T[] {
  const ordered = [...clips].sort(
    (a, b) => a.startSec - b.startSec || (a.documentIndex ?? 0) - (b.documentIndex ?? 0),
  )
  let cursor = 0
  return ordered.map((clip) => {
    const startSec = Math.max(clip.startSec, cursor)
    cursor = startSec + clip.lengthSec
    return { ...clip, startSec }
  })
}

/**
 * Lay takes onto one silent track at their own timeline positions.
 *
 * THE HEART OF THE EXPORT. Every file starts at 0:00 — not at the character's
 * first line — because that is what makes the tracks drop into a DAW already
 * aligned with each other and with the film. The silence between lines is the
 * point, not waste.
 *
 * 16-bit out rather than float: it halves the peak allocation on a track that
 * can run to a hundred million samples, and the export encodes to 16-bit
 * anyway. Quantised through `quantisePcm16` so an exported take and a live one
 * of the same audio land on identical samples.
 *
 * Overlaps SUM and saturate, which is what a mixer does and what ffmpeg's
 * `amix … normalize=0` does. Two characters talking over each other is real in
 * this material; the alternative — last writer wins — would delete one of them.
 */
export function placeClips(
  clips: readonly PlacedClip[],
  durationSec: number,
  rate: number,
): Pcm16Chunk {
  const total = Math.max(0, Math.round(durationSec * rate))
  const track = new Int16Array(total)
  if (total === 0) return track
  for (const clip of clips) {
    const offset = Math.round(Math.max(0, clip.startSec) * rate)
    if (offset >= total) continue
    const n = Math.min(clip.pcm.length, total - offset)
    for (let i = 0; i < n; i += 1) {
      const at = offset + i
      // AQU-2327: where takes SUM, or a take was raised, the peak guard
      // (as the playback mixer has) rather than a hard clip. A take on its
      // own at its recorded level lands on exactly the samples a live take
      // does — the guard never touches it. (Two loud takes must still never
      // wrap round to the opposite sign.)
      const under = track[at]
      const sample =
        under === 0 && !clip.raised
          ? quantisePcm16(clip.pcm[i])
          : quantisePcm16(guardPeak(under / 32768 + clip.pcm[i]))
      track[at] = sample > 32767 ? 32767 : sample < -32768 ? -32768 : sample
    }
  }
  return track
}

// ─── Orchestrator ────────────────────────────────────────────────────────────

/** Filesystem-safe character key (mirrors codex-editor's sanitization). */
export function characterKey(name: string): string {
  return name.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "unnamed"
}

/**
 * The file-name segment for a character, given the name shown on screen.
 *
 * Only differs from `characterKey` for the uncast lines, whose display label
 * would otherwise sanitise into `_no_character_assigned_` → a long, ugly
 * mouthful in a folder of forty tracks. `NO_CHARACTER` reads beside `JESUS`.
 */
export function characterFileKey(name: string): string {
  if (name === UNNAMED_CHARACTER_LABEL) return UNNAMED_CHARACTER_KEY
  // AQU-1461: an id that rode in on part of a name loses the id and keeps the
  // rest; a name that is nothing BUT an id has no readable part, so it lands on
  // the same key as an uncast line rather than on `characterKey`'s "unnamed",
  // which would read as a deliberate cast member called "unnamed".
  const readable = stripInternalIds(name)
  return readable.trim() === "" ? UNNAMED_CHARACTER_KEY : characterKey(readable)
}

export interface ExportAudioArgs {
  cells: CellData[]
  settings: ProjectTtsSettings | undefined
  projectId: string
  langCode: string
  /** The episode, for the entry names: `<file>_<lang>_<Character>.wav`.
   *  codex-editor's scheme, and it matters — a dubber ends up with tracks from
   *  several episodes in one folder. */
  fileBase?: string
  /** Fetch raw bytes for one clip. Production passes a closure over
   *  fetchCellAudio + the file's sync token. */
  fetchBytes: (args: { projectId: string; fileId: string; audioId: string; ext: string }) => Promise<Uint8Array>
  /** Decode bytes → mono PCM at TARGET_RATE. Production passes decodeToMono48k;
   *  tests pass a fake. */
  decode: (bytes: Uint8Array) => Promise<Float32Array>
  onProgress?: (done: number, total: number) => void
  resolveName?: ResolveCharacterName
  /**
   * The whole episode as ONE mono WAV instead of a track per character
   * (Wendi, 2026-11-17: one file, the length of the episode, every line in
   * its place). Same placement, same takes — every character's clips simply
   * land on one track, and the blob that comes back is that WAV, not a zip.
   */
  singleTrack?: boolean
  /**
   * Never let two takes sound at once: push a line later rather than mix it
   * into the one before (AQU-2811, `sequenceWithoutOverlap`).
   *
   * Only meaningful with `singleTrack`. The per-character zip is stems for a
   * mixing desk, and moving a take off its cue there would hand someone tracks
   * that no longer line up with each other or with the film — the thing the
   * whole deliverable exists to do.
   */
  noOverlap?: boolean
  /** Stops the export between takes. The promise rejects with the signal's
   *  AbortError, and nothing is downloaded. */
  signal?: AbortSignal
}

/**
 * How long each take costs to fetch and decode, in seconds. Measured on two
 * real episodes (545 and 963 takes, 265 s and 481 s, 2026-11-17). An estimate
 * for a person deciding whether to wait, nothing more.
 */
export const EXPORT_SECONDS_PER_TAKE = 0.5

export interface EpisodeExportEstimate {
  /** Takes that will be placed. */
  clips: number
  /** How long the file will run. */
  durationSec: number
  /** Size of the WAV: 16-bit mono at TARGET_RATE, uncompressed. */
  bytes: number
  /** Roughly how long the export takes. */
  exportSec: number
}

/**
 * What the full-episode export will write, before it is run: the file is as
 * long as the last recorded line's cue, so its size is known up front.
 */
export function estimateEpisodeExport(
  cells: CellData[],
  settings: ProjectTtsSettings | undefined,
  resolveName?: ResolveCharacterName,
  opts?: { noOverlap?: boolean },
): EpisodeExportEstimate {
  const clips = mergeSharedClips(groupAudioByCharacter(cells, settings, resolveName).flatMap((g) => g.clips))
    .filter((c) => c.startSec != null)
  // The synced mix is as long as the last CUE, which needs nothing decoded.
  // The unsynced one is as long as the lines laid out end to end wherever they
  // collide (AQU-2811), so it has to know how long each take runs: the
  // attachment's own length where it has one, else the cue window it was
  // recorded against. An estimate either way — this is the number shown to
  // someone deciding whether to wait for a 300 MB download.
  const durationSec = opts?.noOverlap
    ? trackDurationSec(
        sequenceWithoutOverlap(
          clips.map((c) => ({
            startSec: c.startSec!,
            lengthSec:
              c.durationMs != null
                ? c.durationMs / 1000
                : Math.max(0, (c.endSec ?? c.startSec!) - c.startSec!),
            documentIndex: c.documentIndex,
          })),
        ).map((c) => ({ ...c, endSec: null })),
      )
    : trackDurationSec(clips.map((c) => ({ startSec: c.startSec!, lengthSec: 0, endSec: c.endSec })))
  return {
    clips: clips.length,
    durationSec,
    bytes: clips.length === 0 ? 0 : 44 + Math.round(durationSec * TARGET_RATE) * 2,
    exportSec: clips.length * EXPORT_SECONDS_PER_TAKE,
  }
}

export async function exportAudioByCharacter(
  args: ExportAudioArgs,
): Promise<{ blob: Blob; skipped: number; clips: number; characters: number; untimed: number }> {
  const byCharacter = groupAudioByCharacter(args.cells, args.settings, args.resolveName)
  const groups: CharacterGroup[] = args.singleTrack
    ? [{ key: "episode", name: "episode", clips: mergeSharedClips(byCharacter.flatMap((g) => g.clips)) }]
    : byCharacter
  const noOverlap = args.singleTrack === true && args.noOverlap === true
  let episode: Blob | null = null
  const zip = new JSZip()
  const usedNames = new Map<string, number>()
  const totalClips = groups.reduce((n, g) => n + g.clips.length, 0)
  let done = 0
  let skipped = 0
  let untimed = 0

  // A COMBINED generation is attached to every cell it covers under the same
  // base id — fetch and decode each unique clip ONCE, not once per cell (with
  // the WAV preference below that difference is a dozen multi-minute
  // downloads). A failure stays cached too, so retries per cell don't hammer.
  const pcmByClip = new Map<string, Promise<Float32Array | null>>()

  for (const group of groups) {
    const placed: { pcm: Float32Array; startSec: number; endSec: number | null; documentIndex: number; raised?: boolean }[] = []
    for (const clip of group.clips) {
      args.signal?.throwIfAborted()
      // An untimed line cannot be placed, so it is counted and reported — the
      // old export glued it on the end, which put words somewhere they were
      // never spoken. Decided BEFORE the fetch: a Bible book is a thousand
      // takes with no start time between them, and downloading and decoding
      // every one only to leave it out was minutes of work for a refusal.
      if (clip.startSec == null) {
        untimed++
        done++
        args.onProgress?.(done, totalClips)
        continue
      }
      const cell = args.cells.find((c) => c.id === clip.cellId)!
      const parsed = parseFrontierAudioUrl(clip.url)
      if (!parsed) { done++; args.onProgress?.(done, totalClips); continue }
      const clipKey = `${parsed.audioId}.${parsed.ext}`
      let pcmPromise = pcmByClip.get(clipKey)
      if (!pcmPromise) {
        pcmPromise = (async () => {
          // Lossless preference (meeting 2026-08-05): client-synth generated
          // voices keep the original WAV as an unattached sibling (same base
          // id, ext "wav") — exports ALWAYS prefer it, regardless of the
          // device playback pref, so the zip isn't a lossy transcode. Any
          // failure falls back to the attached bytes.
          const generated = clip.audioId === cell.selectedGeneratedVoiceAudioId
          let bytes: Uint8Array | null = null
          if (generated && parsed.ext === "webm") {
            bytes = await args
              .fetchBytes({ projectId: args.projectId, fileId: cell.fileId, audioId: parsed.audioId, ext: "wav" })
              .catch(() => null)
          }
          if (bytes == null || bytes.length === 0) {
            bytes = await args.fetchBytes({
              projectId: args.projectId, fileId: cell.fileId, audioId: parsed.audioId, ext: parsed.ext,
            })
          }
          return bytes.length > 0 ? await args.decode(bytes) : null
        })()
        pcmByClip.set(clipKey, pcmPromise)
      }
      try {
        const pcm = await pcmPromise
        if (pcm) {
          // WHAT THE TIMELINE PLAYS, not everything that was recorded. The
          // decode cache is keyed on the audio id, so one decode serves every
          // cell sharing the clip and each takes its own window out of it —
          // which is also why the slice happens HERE rather than in the cache.
          //
          // `resolvePcmWindow` is the same arithmetic the transcribe path and
          // the preview engine use, including its rule that an inverted or
          // empty window falls back to the whole clip rather than to silence.
          const win = resolvePcmWindow(pcm.length, TARGET_RATE, {
            trimStartMs: clip.trimStartMs,
            trimEndMs: clip.trimEndMs,
          })
          const kept = win.isFull ? pcm : pcm.subarray(win.start, win.end)
          // AQU-2327: its volume and fades, as the timeline plays them.
          const audible = applyClipLevelPcm(kept, TARGET_RATE, clip)
          placed.push({ pcm: audible, startSec: clip.startSec, endSec: clip.endSec, documentIndex: clip.documentIndex, ...(exportGainDb(clip) > 0 ? { raised: true } : {}) })
        }
      } catch (err) {
        console.warn(`[audio-by-character] skipping clip ${clip.audioId} (${clip.cellId}):`, err)
        skipped++
      }
      done++
      args.onProgress?.(done, totalClips)
    }
    if (placed.length === 0) continue // no placeable, decodable audio
    // The unsynced mix: nothing sounds over anything, and the file stops after
    // the last line rather than at the last CUE — a cue window reaching past
    // its own audio is a promise to the English timing, and this deliverable
    // has stopped making it (AQU-2811).
    const laid = noOverlap
      ? sequenceWithoutOverlap(
          placed.map((c) => ({ ...c, lengthSec: c.pcm.length / TARGET_RATE, endSec: null })),
        )
      : placed
    // ONE CHARACTER AT A TIME, and released before the next. A forty-minute
    // track is ~115M samples; holding every character's at once is how this
    // falls over on a real episode. The Blob may be backed by disk, the
    // Int16Array cannot be.
    const durationSec = trackDurationSec(
      laid.map((c) => ({ startSec: c.startSec, lengthSec: c.pcm.length / TARGET_RATE, endSec: c.endSec })),
    )
    const track = placeClips(laid, durationSec, TARGET_RATE)
    if (track.length === 0) continue
    const wav = encodeWavPcm16Chunks([track], TARGET_RATE)
    if (args.singleTrack) {
      episode = wav
      continue
    }
    // codex-editor's naming, plus its disambiguator for same-named cast.
    // AQU-1461: the stem is the FILE's display name, so an id in it ships in
    // every entry of the zip. Dropped rather than replaced when that is all it
    // was: the per-character name is still unambiguous without it, and the zip's
    // own name is separately editable in the dialog.
    const fileStem = args.fileBase ? stripInternalIds(args.fileBase) : ""
    const stem = fileStem.trim() ? `${characterKey(fileStem)}_` : ""
    const base = `${stem}${args.langCode}_${characterFileKey(group.name)}`
    // Keyed case-blind (2026-08-27): "JESUS" and "Jesus" are two characters to
    // this sanitiser and one filename to macOS and Windows, so without the fold
    // the second silently replaced the first on extraction. The NAME keeps its
    // case — only the uniqueness check ignores it.
    const key = base.toLowerCase()
    const seen = usedNames.get(key) ?? 0
    usedNames.set(key, seen + 1)
    const name = seen === 0 ? `${base}.wav` : `${base}_${seen + 1}.wav`
    zip.file(name, wav)
  }

  // COUNTS OUT, so the caller can tell "nothing to export" from "everything
  // failed to decode". An empty JSZip still generates a perfectly valid 22-byte
  // archive, and handing that to someone as a download is the bug this whole
  // round started from — episode 302's export looked like it worked.
  if (args.singleTrack) {
    return {
      blob: episode ?? new Blob([]),
      skipped,
      clips: totalClips,
      characters: episode ? 1 : 0,
      untimed,
    }
  }
  const characters = Object.keys(zip.files).length
  // DEFLATE on PCM that is mostly silence is worth the seconds it costs: a
  // character with three lines in an hour compresses to almost nothing.
  const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" })
  return { blob, skipped, clips: totalClips, characters, untimed }
}
