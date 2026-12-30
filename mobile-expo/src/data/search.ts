// Search and find-and-replace over the lines on the phone. Pure functions: they read lines and return results
// as runs of text, so a result card can mark the matched words (NitroUI's Text has no inline spans, so the card
// draws each run as its own word box).

import type { Chapter, Line } from './types'
import { lineRef } from './types'

export type SearchOptions = {
  matchCase: boolean
  wholeWord: boolean
  /** "Pattern": the query is a regular expression. */
  pattern: boolean
  field: 'both' | 'source' | 'target'
}

export type Run = { text: string; kind: 'plain' | 'match' | 'removed' | 'added' }

export type SearchResult = { lineId: string; ref: string; field: 'source' | 'target'; runs: Run[] }

export type Replacement = { lineId: string; ref: string; runs: Run[]; newText: string }

// Letters (Latin with accents) and digits. Kept to a plain class: Hermes' RegExp support for \p{…} varies.
const WORD_CHAR = '[A-Za-z0-9\\u00C0-\\u024F\']'

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Builds the matcher, or undefined for an empty or broken pattern (a half-typed pattern is not an error). */
export function matcher(query: string, o: Pick<SearchOptions, 'matchCase' | 'wholeWord' | 'pattern'>): RegExp | undefined {
  if (query === '') return undefined
  let body = o.pattern ? query : escape(query)
  if (o.wholeWord) body = `(?<!${WORD_CHAR})(?:${body})(?!${WORD_CHAR})`
  try {
    return new RegExp(body, `g${o.matchCase ? '' : 'i'}`)
  } catch {
    return undefined
  }
}

/** Cuts long text to the words around the first match, like "…ni sigue el camino de los malvados…". */
function runsAround(text: string, re: RegExp, context = 48): Run[] | undefined {
  re.lastIndex = 0
  const spans: [number, number][] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1
      continue
    }
    spans.push([m.index, m.index + m[0].length])
  }
  if (spans.length === 0) return undefined
  const start = Math.max(0, spans[0]![0] - context)
  const end = Math.min(text.length, spans[spans.length - 1]![1] + context)
  const cutStart = start === 0 ? 0 : text.indexOf(' ', start) + 1 || start
  const cutEnd = end === text.length ? end : text.lastIndexOf(' ', end) > spans[spans.length - 1]![1] ? text.lastIndexOf(' ', end) : end
  const runs: Run[] = []
  if (cutStart > 0) runs.push({ text: '…', kind: 'plain' })
  let at = cutStart
  for (const [a, b] of spans) {
    if (b <= cutStart || a >= cutEnd) continue
    if (a > at) runs.push({ text: text.slice(at, a), kind: 'plain' })
    runs.push({ text: text.slice(Math.max(a, at), b), kind: 'match' })
    at = b
  }
  if (at < cutEnd) runs.push({ text: text.slice(at, cutEnd), kind: 'plain' })
  if (cutEnd < text.length) runs.push({ text: '…', kind: 'plain' })
  return runs
}

export function search(lines: { line: Line; chapter: Chapter }[], query: string, o: SearchOptions): SearchResult[] {
  const re = matcher(query, o)
  if (!re) return []
  const out: SearchResult[] = []
  for (const { line, chapter } of lines) {
    const ref = lineRef(chapter, line)
    if (o.field !== 'source') {
      const runs = runsAround(line.target, re)
      if (runs) out.push({ lineId: line.id, ref, field: 'target', runs })
    }
    if (o.field !== 'target') {
      const runs = runsAround(line.source, re)
      if (runs) out.push({ lineId: line.id, ref, field: 'source', runs })
    }
  }
  return out
}

/** Keeps the case of the word being replaced: "señor" → "dios", "Señor" → "Dios", "SEÑOR" → "DIOS". */
export function matchCaseOf(found: string, replacement: string): string {
  if (found === found.toUpperCase() && found !== found.toLowerCase()) return replacement.toUpperCase()
  if (found[0] && found[0] === found[0].toUpperCase() && found[0] !== found[0].toLowerCase()) {
    return replacement[0] ? replacement[0].toUpperCase() + replacement.slice(1) : replacement
  }
  return replacement
}

/** Each translation that would change, with the removed words and the added words as runs. */
export function previewReplace(
  lines: { line: Line; chapter: Chapter }[],
  find: string,
  replaceWith: string,
  o: Pick<SearchOptions, 'matchCase' | 'wholeWord' | 'pattern'> & { preserveCase: boolean },
): Replacement[] {
  const re = matcher(find, o)
  if (!re) return []
  const out: Replacement[] = []
  for (const { line, chapter } of lines) {
    re.lastIndex = 0
    if (!re.test(line.target)) continue
    re.lastIndex = 0
    const runs: Run[] = []
    let at = 0
    let newText = ''
    let m: RegExpExecArray | null
    while ((m = re.exec(line.target)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex += 1
        continue
      }
      const plain = line.target.slice(at, m.index)
      const added = o.preserveCase ? matchCaseOf(m[0], replaceWith) : replaceWith
      if (plain) runs.push({ text: plain, kind: 'plain' })
      runs.push({ text: m[0], kind: 'removed' })
      if (added) runs.push({ text: added, kind: 'added' })
      newText += plain + added
      at = m.index + m[0].length
    }
    const rest = line.target.slice(at)
    if (rest) runs.push({ text: rest, kind: 'plain' })
    newText += rest
    out.push({ lineId: line.id, ref: lineRef(chapter, line), runs, newText })
  }
  return out
}
