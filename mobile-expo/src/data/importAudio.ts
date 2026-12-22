// Area 9, importing recordings (m-io-rec-match, q-pick: "by the name, then by order; each shows how it was matched,
// with Change before anything is added"). Pure, so it is tested without a phone.
//   - By chapter and verse in the name: "Ruth 1-9.mp3", "RUT_01_09.wav", "1.9 take 2.m4a".
//   - Else by a number in the name: verse N of the only chapter, or the Nth line of the file in order.
//   - Else left out (the person can Change it).
// Two recordings on one line: the one without "take N" (or the first) plays; the others are added as takes.

export type RecLine = { id: string; chapter: number; verse: number; label: string }

export type RecMatch = {
  name: string
  lineId?: string
  how: 'name' | 'number' | 'chosen' | 'none'
  /** "take 2" in the name: a second take of its line. */
  takeNo?: number
}

const takeOf = (base: string) => {
  const m = /\btake[\s_-]*(\d+)\b/i.exec(base)
  return m ? Number(m[1]) : undefined
}

export function matchRecordings(names: string[], lines: RecLine[]): RecMatch[] {
  const byCv = new Map(lines.map((l) => [`${l.chapter}:${l.verse}`, l]))
  const chapters = new Set(lines.map((l) => l.chapter))
  return names.map((name) => {
    const base = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/\btake[\s_-]*\d+\b/i, ' ')
    const takeNo = takeOf(name.replace(/\.[a-z0-9]{2,5}$/i, ''))
    // chapter and verse: two numbers side by side, the last such pair in the name
    const pairs = [...base.matchAll(/(\d{1,3})\s*[-_.:\s]\s*0*(\d{1,3})(?!\d)/g)]
    for (const m of pairs.reverse()) {
      const line = byCv.get(`${Number(m[1])}:${Number(m[2])}`)
      if (line) return { name, lineId: line.id, how: 'name' as const, takeNo }
    }
    const nums = [...base.matchAll(/\d+/g)].map((m) => Number(m[0]))
    const n = nums[nums.length - 1]
    if (n !== undefined) {
      if (chapters.size === 1) {
        const line = lines.find((l) => l.verse === n)
        if (line) return { name, lineId: line.id, how: 'number' as const, takeNo }
      }
      const line = lines[n - 1]
      if (line) return { name, lineId: line.id, how: 'number' as const, takeNo }
    }
    return { name, how: 'none' as const, takeNo }
  })
}

/** Lines that got more than one recording, each with the index of the one that plays by default. */
export function clashes(matches: RecMatch[]): { lineId: string; items: number[]; plays: number }[] {
  const by = new Map<string, number[]>()
  matches.forEach((m, i) => {
    if (m.lineId) by.set(m.lineId, [...(by.get(m.lineId) ?? []), i])
  })
  const out: { lineId: string; items: number[]; plays: number }[] = []
  for (const [lineId, items] of by) {
    if (items.length < 2) continue
    const plain = items.find((i) => matches[i]!.takeNo === undefined || matches[i]!.takeNo === 1)
    out.push({ lineId, items, plays: plain ?? items[0]! })
  }
  return out
}

/** "Matched by chapter and verse in the name" and the rest, for the Check step. */
export function howWords(m: RecMatch): string {
  return m.how === 'name' ? 'Matched by chapter and verse in the name' : m.how === 'number' ? 'Matched by the number in the name' : m.how === 'chosen' ? 'Chosen by you' : 'No line found: Change to choose one'
}
