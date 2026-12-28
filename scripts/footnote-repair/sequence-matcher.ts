// Ratcliff/Obershelp ratio, matching difflib.SequenceMatcher(None, a, b).ratio()
// including autojunk on sequences of 200+ elements. Used only to decide whether
// an older note is still "present" and whether a copy's verse wording matches.

function codePoints(s: string): string[] {
  return Array.from(s)
}

function ratioFromMatches(matches: number, length: number): number {
  if (!length) return 1
  return (2 * matches) / length
}

/**
 * Similarity in [0, 1]. Identical strings are 1. Both empty is 1.
 * Elements are Unicode code points, so one emoji is one element, as in Python.
 */
export function sequenceRatio(a: string, b: string): number {
  const left = codePoints(a)
  const right = codePoints(b)
  const matches = matchingSize(left, right)
  return ratioFromMatches(matches, left.length + right.length)
}

function matchingSize(a: string[], b: string[]): number {
  const b2j = new Map<string, number[]>()
  for (let i = 0; i < b.length; i++) {
    const elt = b[i]!
    const list = b2j.get(elt)
    if (list) list.push(i)
    else b2j.set(elt, [i])
  }
  if (b.length >= 200) {
    const ntest = Math.floor(b.length / 100) + 1
    for (const [elt, idxs] of [...b2j]) {
      if (idxs.length > ntest) b2j.delete(elt)
    }
  }

  const blocks: Array<[number, number, number]> = []
  const queue: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]]
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!
    const [i, j, k] = longestMatch(a, b, b2j, alo, ahi, blo, bhi)
    if (k) {
      blocks.push([i, j, k])
      if (alo < i && blo < j) queue.push([alo, i, blo, j])
      if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi])
    }
  }
  blocks.sort((p, q) => p[0] - q[0] || p[1] - q[1])

  let i1 = 0
  let j1 = 0
  let k1 = 0
  let total = 0
  for (const [i2, j2, k2] of blocks) {
    if (i1 + k1 === i2 && j1 + k1 === j2) {
      k1 += k2
    } else {
      if (k1) total += k1
      i1 = i2
      j1 = j2
      k1 = k2
    }
  }
  if (k1) total += k1
  return total
}

function longestMatch(
  a: string[],
  b: string[],
  b2j: Map<string, number[]>,
  alo: number,
  ahi: number,
  blo: number,
  bhi: number,
): [number, number, number] {
  let besti = alo
  let bestj = blo
  let bestsize = 0
  let j2len = new Map<number, number>()
  for (let i = alo; i < ahi; i++) {
    const newj2len = new Map<number, number>()
    const indexes = b2j.get(a[i]!) ?? []
    for (const j of indexes) {
      if (j < blo) continue
      if (j >= bhi) break
      const k = (j2len.get(j - 1) ?? 0) + 1
      newj2len.set(j, k)
      if (k > bestsize) {
        besti = i - k + 1
        bestj = j - k + 1
        bestsize = k
      }
    }
    j2len = newj2len
  }
  while (besti > alo && bestj > blo && a[besti - 1] === b[bestj - 1]) {
    besti -= 1
    bestj -= 1
    bestsize += 1
  }
  while (besti + bestsize < ahi && bestj + bestsize < bhi && a[besti + bestsize] === b[bestj + bestsize]) {
    bestsize += 1
  }
  return [besti, bestj, bestsize]
}
