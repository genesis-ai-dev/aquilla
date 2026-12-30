// AQU-2086: the audio-id convention, shared by the SPA recorder and the Agent
// API's LinkMedia compile step.
//
// A take's id embeds the id it was SEEDED with, verbatim between hyphens:
//
//   audio-{seed}-{timestamp}-{random}
//
// The SPA reads that seed back out (`audioIdSeededWith`) as the one O(1)
// provenance signal it has per attachment: the imported SOURCE clip of a media
// file is seeded with the FILE id, every dub take with the CELL id. The Target
// track, the source-clip resolver, the recorder's takes list and the export
// scope all turn on it, so a take minted any other way is not a dub to them.
// LinkMedia used to attach the artifact's bare UUID, which is why an audio
// clip linked through the Agent API never sounded on the Target track even
// once it was in the right lane. Minting through this module is what keeps
// externally attached audio and recorded audio one kind of thing.
//
// Pure: no DOM, no Workers bindings, so both packages can import it.

/** The characters R2 object names dislike (":" etc.) are normalised; the seed
 *  is capped so a long cell id cannot push the object name past R2's limit. */
export function normaliseAudioIdSeed(seed: string): string {
  return seed.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64)
}

/**
 * Build a stable audio id in the desktop format: `audio-{seed}-{timestamp}-{random}`.
 * Seed a dub take with its CELL id and an imported source clip with its FILE id —
 * `audioIdSeededWith` depends on exactly that.
 */
export function buildAudioId(seed: string, card?: number | null): string {
  const ts = Date.now()
  const rnd = Math.random().toString(36).slice(2, 11)
  return `audio-${normaliseAudioIdSeed(seed)}-${ts}-${card == null ? "" : `card${card}x`}${rnd}`
}

/**
 * AQU-2266: which card of its version a piece made here is (the version's
 * first piece is card 0 and has no number). A cleaned or re-voiced version is
 * stored piece by piece, so its order must be readable from each piece alone:
 * before the read lists them all, and from a server that does not state it.
 */
export function cardNumberOf(audioId: string): number | null {
  const m = /-\d+-card(\d+)x[a-z0-9]*(?:\.[a-z0-9]+)?$/i.exec(audioId)
  return m ? Number(m[1]) : null
}

/**
 * SUB-29 (AQU-646): was this audioId seeded with `id` when built? `buildAudioId`
 * embeds its seed verbatim for uuid ids (the normaliser only touches chars R2
 * dislikes), so provenance is readable back out. Relies on the seed convention
 * above staying stable — change `buildAudioId`'s seeding and this breaks.
 */
export function audioIdSeededWith(audioId: string | undefined, id: string): boolean {
  if (!audioId || !id) return false
  return audioId.includes(`-${normaliseAudioIdSeed(id)}-`)
}

/**
 * AQU-2266: is this one CARD of a LangQuest version (`langquestAudioId`), or
 * does it stand for one? LangQuest writes a version as one take whose pieces
 * are its cards, and each card is its own recording — so a card's trim says
 * nothing about where it comes in the take, and its place in the version does.
 */
export function isCardAudioId(audioId: string | null | undefined): boolean {
  return audioId?.startsWith("lq-") ?? false
}
