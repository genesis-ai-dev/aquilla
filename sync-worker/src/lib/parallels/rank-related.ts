// AQU-2995 follow-up: the verses of a project that share the most distinctive
// wording with a given verse, ranked with BM25.
//
// `find-parallels` used to answer only for near word-for-word repeats (Psalm 18
// and 2 Samuel 22). Most verses have none, so the panel was usually empty:
// Genesis 1:1 repeats nowhere, yet "the generations of the heavens and of the
// earth when they were created" (Genesis 2:4) is plainly the verse to read
// beside it.
//
// The terms BM25 ranks on are the character n-grams of `../text/char-ngrams`,
// the unit example retrieval compares text by, and not words: a script with no
// spaces between words has no words to split on, and "heaven" and "heavens"
// are different words but nearly the same n-grams. A rare n-gram ("rma" in
// "firmament") weighs far more than a common one (" th").
//
// Pure functions only. Deterministic: ties keep corpus order.

import { forEachNgram, normalizeForNgrams, normalizeWithOffsets } from "../text/char-ngrams"

const K1 = 1.2
const B = 0.75

export interface RelatedHit {
  /** Index into the documents the index was built from. */
  doc: number
  /** BM25 score over the verse's score against itself. (0, 1]. */
  relevance: number
  /** Where the shared wording is in the HIT's text: half-open ranges of its
   *  NFC form, in order, never overlapping. */
  sharedSpans: [number, number][]
}

export interface RelatedIndex {
  /** The closest documents to document `doc`, best first, never itself. */
  related(doc: number, limit: number, skip?: (other: number) => boolean): RelatedHit[]
}

/** Below this share of the verse's own score a hit is noise. */
export const RELATED_FLOOR = 0.15
/** Above this many verses, n-grams in over a tenth of them are not walked. */
const LARGE_CORPUS = 640
/** A hit must share this many of the verse's n-grams, or three in ten of them
 *  for a short verse: one shared short word is not a parallel. */
const MIN_SHARED_NGRAMS = 6
/** A shared n-gram is marked when it weighs at least this share of the pair's
 *  most distinctive shared n-gram. */
const MARKED_MIN_WEIGHT = 0.4
/** A run of letters is a word, marked whole when most of it is shared, unless
 *  it is this long or in a script written without spaces between words: that
 *  is a phrase, and is marked stretch by stretch. */
const LONGEST_WORD = 24
const WORD_SHARED_SHARE = 0.6
/** "I", "a", "of": too short to be what two verses have in common. */
const SHORTEST_MARKED_WORD = 3
const UNSPACED_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u

/**
 * The parts of `text` made of the n-grams in `keep`, as ranges of its NFC form.
 */
export function sharedSpans(text: string, keep: ReadonlySet<number>): [number, number][] {
  const spans: [number, number][] = []
  if (keep.size === 0) return spans
  const normalized = normalizeWithOffsets(text)
  const chars = normalized.text
  const covered = new Uint8Array(chars.length)
  const startsHere = new Uint8Array(chars.length)
  forEachNgram(chars, (key, start, length) => {
    if (!keep.has(key)) return
    startsHere[start] = 1
    for (let i = start; i < start + length; i++) covered[i] = 1
  })
  const push = (from: number, to: number) => {
    const start = normalized.start[from]
    const end = normalized.end[to - 1]
    if (end <= start) return
    const last = spans[spans.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else spans.push([start, end])
  }
  let i = 0
  while (i < chars.length) {
    if (chars[i] === " ") {
      i++
      continue
    }
    let end = i
    while (end < chars.length && chars[end] !== " ") end++
    if (end - i <= LONGEST_WORD && !UNSPACED_SCRIPT.test(chars.slice(i, end))) {
      if (end - i < SHORTEST_MARKED_WORD) {
        i = end
        continue
      }
      let count = 0
      for (let k = i; k < end; k++) count += covered[k]
      // The word must also begin the same way: "went" is not "firmament"
      // for sharing its last letters.
      const sameStart = startsHere[i] === 1 || (i > 0 && startsHere[i - 1] === 1)
      if (sameStart && count / (end - i) >= WORD_SHARED_SHARE) push(i, end)
    } else {
      let from = -1
      for (let k = i; k <= end; k++) {
        const on = k < end && covered[k] === 1
        if (on && from < 0) from = k
        if (!on && from >= 0) {
          if (k - from >= 2) push(from, k)
          from = -1
        }
      }
    }
    i = end
  }
  return spans
}

/** n-gram → how many times it is in `text`. */
function ngramCounts(text: string): Map<number, number> {
  const counts = new Map<number, number>()
  forEachNgram(normalizeForNgrams(text), (key) => {
    counts.set(key, (counts.get(key) ?? 0) + 1)
  })
  return counts
}

/**
 * Index `texts` once; `related(i, n)` then ranks the rest against text `i`.
 *
 * In a large corpus an n-gram found in over a tenth of the verses is left out
 * of the ranking: its weight is close to nothing and its posting list is the
 * longest to walk. In a small project (one book, a few chapters) nothing is
 * left out: there "earth" can be in a third of the verses and still be what
 * two verses have in common.
 *
 * The index is the posting lists and one length per text, nothing per
 * (text, n-gram): a whole Bible is some four million of those, and the route
 * keeps the index between requests. A text's own n-grams are read again from
 * the text when it is asked about.
 */
export function buildRelatedIndex(texts: readonly string[]): RelatedIndex {
  const count = texts.length
  const lengths = new Float64Array(count)
  // n-gram → [doc, tf, doc, tf, …] while reading, then packed.
  const reading = new Map<number, number[]>()
  let total = 0
  for (let doc = 0; doc < count; doc++) {
    let length = 0
    for (const [key, n] of ngramCounts(texts[doc])) {
      length += n
      const list = reading.get(key)
      if (list) list.push(doc, n)
      else reading.set(key, [doc, n])
    }
    lengths[doc] = length
    total += length
  }
  // Packed: five bytes a posting instead of two boxed numbers.
  const postings = new Map<number, { docs: Int32Array; counts: Uint8Array }>()
  for (const [key, list] of reading) {
    const docs = new Int32Array(list.length / 2)
    const counts = new Uint8Array(list.length / 2)
    for (let i = 0; i < docs.length; i++) {
      docs[i] = list[2 * i]
      counts[i] = Math.min(255, list[2 * i + 1])
    }
    postings.set(key, { docs, counts })
  }
  reading.clear()
  const average = count > 0 ? total / count : 0
  const commonAbove = count > LARGE_CORPUS ? Math.ceil(count * 0.1) : Number.POSITIVE_INFINITY
  const documentFrequency = (key: number): number => postings.get(key)?.docs.length ?? 0
  const idf = (key: number): number => {
    const df = documentFrequency(key)
    return Math.log(1 + (count - df + 0.5) / (df + 0.5))
  }
  const weight = (tf: number, length: number): number =>
    (tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * length) / (average || 1)))

  // Reused across calls: one slot per document, and the slots a call touched.
  const scores = new Float64Array(count)
  const shared = new Uint16Array(count)
  const touched: number[] = []

  return {
    related(doc, limit, skip) {
      if (doc < 0 || doc >= count || limit <= 0) return []
      const own = ngramCounts(texts[doc])
      const terms = [...own.keys()].filter((key) => documentFrequency(key) <= commonAbove)
      if (terms.length === 0) return []
      let self = 0
      for (const other of touched) {
        scores[other] = 0
        shared[other] = 0
      }
      touched.length = 0
      const weights = new Map<number, number>()
      for (const key of terms) {
        const keyIdf = idf(key)
        weights.set(key, keyIdf)
        self += keyIdf * weight(own.get(key) ?? 1, lengths[doc])
        const list = postings.get(key)
        if (!list) continue
        for (let i = 0; i < list.docs.length; i++) {
          const other = list.docs[i]
          if (other === doc) continue
          if (shared[other] === 0) touched.push(other)
          scores[other] += keyIdf * weight(list.counts[i], lengths[other])
          shared[other]++
        }
      }
      if (self <= 0) return []
      const needed = Math.max(2, Math.min(MIN_SHARED_NGRAMS, Math.ceil(terms.length * 0.3)))
      const ranked: [number, number][] = []
      for (const other of touched) {
        const score = scores[other]
        if (shared[other] < needed) continue
        if (score / self < RELATED_FLOOR) continue
        if (skip?.(other)) continue
        ranked.push([other, score])
      }
      ranked.sort((x, y) => y[1] - x[1] || x[0] - y[0])
      return ranked.slice(0, limit).map(([other, score]) => {
        // Only the n-grams that carry the match: " th" is shared by every
        // pair of verses and marking it would mark nothing.
        const theirs = ngramCounts(texts[other])
        let strongest = 0
        for (const key of terms) if (theirs.has(key)) strongest = Math.max(strongest, weights.get(key) ?? 0)
        const keep = new Set<number>()
        for (const key of terms) {
          if (theirs.has(key) && (weights.get(key) ?? 0) >= strongest * MARKED_MIN_WEIGHT) keep.add(key)
        }
        return {
          doc: other,
          relevance: Math.min(1, Math.round((score / self) * 1000) / 1000),
          sharedSpans: sharedSpans(texts[other], keep),
        }
      })
    },
  }
}
