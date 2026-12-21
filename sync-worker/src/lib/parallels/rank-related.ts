// AQU-2995 follow-up: the verses of a project that share the most distinctive
// wording with a given verse, ranked with BM25.
//
// `find-parallels` used to answer only for near word-for-word repeats (Psalm 18
// and 2 Samuel 22). Most verses have none, so the panel was usually empty:
// Genesis 1:1 repeats nowhere, yet "the generations of the heavens and of the
// earth when they were created" (Genesis 2:4) is plainly the verse to read
// beside it. BM25 ranks by the words two verses share, weighting a rare word
// ("firmament") far above a common one ("and"), so every verse gets its
// closest few.
//
// Pure functions only. Deterministic: ties keep corpus order.

const K1 = 1.2
const B = 0.75

/** Scripts written without spaces between words: their runs are split into
 *  overlapping pairs of characters, the usual stand-in for words there. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const WORD = /[\p{L}\p{M}\p{N}]+/gu

/** A verse's terms, lower-cased: words, or character pairs where the script
 *  has no word spaces. Inline markup is dropped first. */
export function termsOf(text: string): string[] {
  const plain = text.replace(/<[^>]*>/g, " ").normalize("NFKC").toLowerCase()
  const out: string[] = []
  for (const run of plain.match(WORD) ?? []) {
    if (!UNSPACED.test(run)) {
      out.push(run)
      continue
    }
    const chars = [...run]
    if (chars.length === 1) out.push(run)
    for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i] + chars[i + 1])
  }
  return out
}

export interface RelatedHit {
  /** Index into the documents the index was built from. */
  doc: number
  /** BM25 score over the verse's score against itself. (0, 1]. */
  relevance: number
  /** The terms the two verses share, most distinctive first. */
  sharedTerms: string[]
}

export interface RelatedIndex {
  /** The closest documents to document `doc`, best first, never itself. */
  related(doc: number, limit: number, skip?: (other: number) => boolean): RelatedHit[]
}

/** A shared term is reported when it weighs at least this share of the
 *  pair's most distinctive shared term (the top two always are). */
const SHARED_TERM_MIN_WEIGHT = 0.35
/** How many shared terms a hit reports. */
const MAX_SHARED_TERMS = 8
/** Below this share of the verse's own score a hit is noise. */
export const RELATED_FLOOR = 0.15
/** Above this many verses, terms in over a tenth of them are not walked. */
const LARGE_CORPUS = 640

/**
 * Index `texts` once; `related(i, n)` then ranks the rest against text `i`.
 *
 * In a large corpus a term found in over a tenth of the verses is left out of
 * the ranking: its weight is close to nothing and its posting list is the
 * longest to walk. A hit must share at least two of the verse's terms (one,
 * when the verse has only one or two) and reach `RELATED_FLOOR`.
 */
export function buildRelatedIndex(texts: readonly string[]): RelatedIndex {
  const count = texts.length
  const frequencies: Map<string, number>[] = []
  const lengths = new Float64Array(count)
  // term → [doc, tf, doc, tf, …]
  const postings = new Map<string, number[]>()
  let total = 0
  for (let doc = 0; doc < count; doc++) {
    const tf = new Map<string, number>()
    const terms = termsOf(texts[doc])
    for (const term of terms) tf.set(term, (tf.get(term) ?? 0) + 1)
    frequencies.push(tf)
    lengths[doc] = terms.length
    total += terms.length
    for (const [term, n] of tf) {
      const list = postings.get(term)
      if (list) list.push(doc, n)
      else postings.set(term, [doc, n])
    }
  }
  const average = count > 0 ? total / count : 0
  // Only a large corpus leaves terms out, and only for speed: BM25 already
  // gives a term in every verse next to no weight. In a small project (one
  // book, a few chapters) "earth" can be in a third of the verses and still be
  // what two verses have in common, so nothing is left out there.
  const commonAbove = count > LARGE_CORPUS ? Math.ceil(count * 0.1) : Number.POSITIVE_INFINITY
  const documentFrequency = (term: string): number => (postings.get(term)?.length ?? 0) / 2
  const idf = (term: string): number => {
    const df = documentFrequency(term)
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
      const own = frequencies[doc]
      if (!own || limit <= 0) return []
      const terms = [...own.keys()].filter((term) => documentFrequency(term) <= commonAbove)
      if (terms.length === 0) return []
      let self = 0
      for (const other of touched) {
        scores[other] = 0
        shared[other] = 0
      }
      touched.length = 0
      for (const term of terms) {
        const termIdf = idf(term)
        self += termIdf * weight(own.get(term) ?? 1, lengths[doc])
        const list = postings.get(term) ?? []
        for (let i = 0; i < list.length; i += 2) {
          const other = list[i]
          if (other === doc) continue
          if (shared[other] === 0) touched.push(other)
          scores[other] += termIdf * weight(list[i + 1], lengths[other])
          shared[other]++
        }
      }
      if (self <= 0) return []
      const needed = terms.length >= 3 ? 2 : 1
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
        const theirs = frequencies[other]
        // Only the words that carry the match: "and" and "the" are shared by
        // every pair of verses and marking them would mark nothing.
        const common = terms
          .filter((term) => theirs.has(term))
          .sort((x, y) => idf(y) - idf(x) || (x < y ? -1 : x > y ? 1 : 0))
        const strongest = common.length > 0 ? idf(common[0]) : 0
        const sharedTerms = common
          .filter((term, index) => index < 2 || idf(term) >= strongest * SHARED_TERM_MIN_WEIGHT)
          .slice(0, MAX_SHARED_TERMS)
        return { doc: other, relevance: Math.min(1, Math.round((score / self) * 1000) / 1000), sharedTerms }
      })
    },
  }
}
