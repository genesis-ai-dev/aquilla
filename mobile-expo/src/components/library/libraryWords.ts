// The Library's plain logic and words (the NitroUI app's screens/library/LibraryScreen.tsx and librarySheets.tsx),
// kept apart from the screens so bun tests can check them: the two filters, what the search matches, "On Psalms 1:1
// and 2 more", finding a line to place a recording on, and what a line plays now.

import type { LibraryRecording, LibraryVoice } from '../../data/audio'
import { lineRef, type Chapter, type Line } from '../../data/types'

export type KindFilter = 'everything' | 'voices' | 'recordings'
export type PlacedFilter = 'any' | 'on' | 'off'
export type LibraryFilters = { kind: KindFilter; placed: PlacedFilter }

export const KIND_WORDS: Record<KindFilter, string> = { everything: 'Everything', voices: 'Voices', recordings: 'Recordings' }
export const PLACED_WORDS: Record<PlacedFilter, string> = { any: 'On a line or not', on: 'On a line', off: 'Not on a line yet' }

/** Making speech and making voices: rows that keep their place and say why they don't open on a phone. */
export const SERVER_VOICES = 'Making speech and making voices run on Aquilla’s voice service, which isn’t on phones yet.'

export const ONLY_CONTRIBUTORS = 'Placing a recording on a line is for Contributors and up.'

export function filterVoices(voices: LibraryVoice[], f: LibraryFilters, query: string): LibraryVoice[] {
  if (f.kind === 'recordings') return []
  const q = query.trim().toLowerCase()
  return voices.filter((v) => !q || `${v.name} ${v.role ?? ''} ${v.language}`.toLowerCase().includes(q))
}

/** Recordings the filters and search let through; `byName` names who made one, `placed` says whether it is on a line. */
export function filterRecordings(recordings: LibraryRecording[], f: LibraryFilters, query: string, byName: (id: string) => string, placed: (id: string) => boolean): LibraryRecording[] {
  if (f.kind === 'voices') return []
  const q = query.trim().toLowerCase()
  return recordings.filter((r) => {
    if (q && !`${r.name} ${byName(r.by)}`.toLowerCase().includes(q)) return false
    return f.placed === 'any' || (f.placed === 'on') === placed(r.id)
  })
}

/** What the Recordings list says when it is empty. */
export function emptyWords(f: LibraryFilters, query: string): string {
  if (query.trim()) return 'No recording matches.'
  if (f.placed === 'on') return 'No recording is on a line yet.'
  if (f.placed === 'off') return 'Every recording is on a line.'
  return 'Nothing here yet. Add records one, or brings a file from this phone.'
}

/** "Psalms 1:1", "Psalms 1:1 and 2 more", or undefined when it is on no line. `refs` are the lines' references in order. */
export function usedWords(refs: string[]): string | undefined {
  if (refs.length === 0) return undefined
  return refs.length === 1 ? refs[0] : `${refs[0]} and ${refs.length - 1} more`
}

/** "Recording, Dec 14 3:05 PM": the name a new Library recording starts with. */
export function newRecordingName(now: Date): string {
  return `Recording, ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
}

/** The most lines a search shows. */
export const FIND_LIMIT = 40

/**
 * Place on a line: with words, the verses whose "1:3" reference or text (either language) matches, across the
 * chapters given, the first 40; with none, the verses of `chapterId`.
 */
export function findLines(chapters: { chapter: Chapter; lines: Line[] }[], chapterId: string, query: string): Line[] {
  const q = query.trim().toLowerCase()
  if (!q) return chapters.find((c) => c.chapter.id === chapterId)?.lines.filter((l) => l.kind === 'verse') ?? []
  const out: Line[] = []
  for (const { chapter, lines } of chapters) {
    for (const l of lines) {
      if (l.kind !== 'verse') continue
      const ref = `${chapter.number}:${l.verse}`
      if (ref === q || `${l.source} ${l.target}`.toLowerCase().includes(q)) out.push(l)
      if (out.length >= FIND_LIMIT) return out
    }
  }
  return out
}

/** The label above the found lines: "The first 40 lines", "3 lines", "1 line", or the chapter's title. */
export function foundLabel(count: number, query: string, chapterTitle: string): string {
  if (!query.trim()) return chapterTitle
  return `${count === FIND_LIMIT ? 'The first 40' : count} ${count === 1 ? 'line' : 'lines'}`
}

/** What plays on a line now, in words: "Plays now: Take 1 by Bob, approved". */
export function playsNowWords(take: { name: string; by: string } | undefined, approved: boolean, personName: (id: string) => string): string {
  if (!take) return 'Nothing recorded yet'
  return `Plays now: ${take.name} by ${take.by === 'ai' ? 'an AI voice' : personName(take.by)}${approved ? ', approved' : ''}`
}

/** "Psalms 1:3", or a fallback when the line or its chapter has gone. */
export function refOf(chapter: Chapter | undefined, line: Line | undefined, fallback = 'a line'): string {
  return chapter && line ? lineRef(chapter, line) : fallback
}

/**
 * What a Library recording plays from: its file on this phone, else the server's address when it can be streamed as
 * it is. A `frontier-audio://` address needs a line's file token, which a Library recording doesn't have.
 */
export function librarySource(r: { file?: string; url?: string }): string | undefined {
  if (r.file) return r.file
  if (r.url && !r.url.startsWith('frontier-audio://')) return r.url
  return undefined
}

/** The Library's key in the one player, so a card knows its own playback. */
export const libKey = (id: string) => `lib|${id}`
