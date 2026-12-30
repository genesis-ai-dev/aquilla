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
// attachments read lists them so, and states it (`cardTs`), also where a card
// was since cut or replaced. A version made from another here (cleaned,
// re-voiced) has the card's number in each piece's id. A card cut in two stays in its card's place, its
// parts in clip order.

import { cardNumberOf, isCardAudioId } from "../../../db/shared/audio-id"

export interface OrderablePiece {
  pieceOf?: string | null
  referenceAudioId?: string | null
  url?: string
  trimStartMs?: number | null
  /** The card's place in its version: the smaller plays first. */
  cardTs?: number
}

const isCardPiece = (id: string, att: OrderablePiece | undefined): boolean =>
  att?.cardTs != null || cardNumberOf(id) != null || isCardAudioId(id) || isCardAudioId(att?.pieceOf) || isCardAudioId(att?.referenceAudioId)

/** Are these pieces of one take the cards of a LangQuest version, each on its own clock? */
export function isCardTake(pieces: readonly (readonly [id: string, att: OrderablePiece | undefined])[]): boolean {
  if (pieces.length < 2 || !pieces.some(([id, att]) => isCardPiece(id, att))) return false
  const url = pieces[0][1]?.url
  return pieces.some(([, att]) => att?.url !== url)
}

const trimStart = (att: OrderablePiece | undefined): number => att?.trimStartMs ?? 0

type Pieces = readonly (readonly [id: string, att: OrderablePiece | undefined])[]

/**
 * Where each card's recording plays, by its url: the read's word when it
 * covers EVERY recording (its times say nothing beside a piece it has not
 * listed yet), else the numbers in the ids, else the order LangQuest's own
 * cards are listed in. Null when none of these covers them all: an older
 * server listing a replaced card by when it was replaced.
 */
function cardPlaces(pieces: Pieces): Map<string | undefined, number> | null {
  const by = (placeOf: (piece: Pieces[number], i: number) => number | null | undefined) => {
    const out = new Map<string | undefined, number>()
    pieces.forEach((piece, i) => {
      const at = placeOf(piece, i)
      if (at != null) out.set(piece[1]?.url, Math.min(out.get(piece[1]?.url) ?? Infinity, at))
    })
    return pieces.every(([, att]) => out.has(att?.url)) ? out : null
  }
  return by(([, att]) => att?.cardTs)
    ?? by(([id, att]) => cardNumberOf(id) ?? (att?.pieceOf || isCardAudioId(id) ? null : 0))
    ?? by(([id], i) => (isCardAudioId(id) ? i : null))
}

/** Can the order these pieces play in be told? What stores or exports a take
 *  asks, so a version is never written in the wrong order. */
export const takeOrderKnown = (pieces: Pieces): boolean => !isCardTake(pieces) || cardPlaces(pieces) != null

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
  const listed = new Map<string | undefined, number>()
  pieces.forEach(([, att], i) => { if (!listed.has(att?.url)) listed.set(att?.url, i) })
  const place = cardPlaces(pieces) ?? listed
  return [...pieces].sort(([, a], [, b]) =>
    place.get(a?.url)! - place.get(b?.url)! || listed.get(a?.url)! - listed.get(b?.url)! || trimStart(a) - trimStart(b))
}
