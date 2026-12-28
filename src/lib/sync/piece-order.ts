// AQU-2266: the order a take's pieces play in — one answer for every reader.
//
// A take someone CUT is one recording in pieces, so its pieces come in the
// order they start in that recording. (A piece the Station saved over has a
// recording of its own, made on the same clock, so the same rule holds.)
//
// A LangQuest version is the other kind: each card is its OWN recording,
// starting at its own zero, and the cards play in the order LangQuest gave
// them. The first card is the take and the rest are its pieces. A trim says
// nothing about a card's place, so cards go by when they were stored: the
// attachments read lists them so, and states it (`cardTs`) where a card was
// since cut or replaced. A card cut in two stays in its card's place, its
// parts in clip order.

import { isCardAudioId } from "../../../db/shared/audio-id"

export interface OrderablePiece {
  pieceOf?: string | null
  referenceAudioId?: string | null
  url?: string
  trimStartMs?: number | null
  /** The card's place in its version: the smaller plays first. */
  cardTs?: number
}

const isCardPiece = (id: string, att: OrderablePiece | undefined): boolean =>
  att?.cardTs != null || isCardAudioId(id) || isCardAudioId(att?.pieceOf) || isCardAudioId(att?.referenceAudioId)

/** Are these pieces of one take the cards of a LangQuest version, each on its own clock? */
export function isCardTake(pieces: readonly (readonly [id: string, att: OrderablePiece | undefined])[]): boolean {
  if (pieces.length < 2 || !pieces.some(([id, att]) => isCardPiece(id, att))) return false
  const url = pieces[0][1]?.url
  return pieces.some(([, att]) => att?.url !== url)
}

const trimStart = (att: OrderablePiece | undefined): number => att?.trimStartMs ?? 0

/**
 * One take's pieces in the order they play. `pieces` are its live pieces as
 * the read lists them; ties keep that order, except that `tie` may settle them
 * for a take that was cut.
 */
export function inTakeOrder<P extends readonly [id: string, att: OrderablePiece | undefined]>(
  pieces: readonly P[],
  tie: (a: P, b: P) => number = () => 0,
): P[] {
  if (!isCardTake(pieces)) return [...pieces].sort((a, b) => trimStart(a[1]) - trimStart(b[1]) || tie(a, b))
  // A card's place: as the read states it, on it or on another part of the
  // same card (one just cut here), else where its recording is first listed.
  const stated = new Map<string | undefined, number>()
  const listed = new Map<string | undefined, number>()
  pieces.forEach(([, att], i) => {
    if (att?.cardTs != null) stated.set(att.url, Math.min(stated.get(att.url) ?? Infinity, att.cardTs))
    if (!listed.has(att?.url)) listed.set(att?.url, i)
  })
  const ts = (att: OrderablePiece | undefined) => stated.get(att?.url) ?? Infinity
  return [...pieces].sort(([, a], [, b]) => {
    const [x, y] = [ts(a), ts(b)]
    if (x !== y) return x < y ? -1 : 1
    return listed.get(a?.url)! - listed.get(b?.url)! || trimStart(a) - trimStart(b)
  })
}
