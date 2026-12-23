import type { ProjectRecord, FileReference } from "@/lib/parsers/types"
import { getBookName, bookCodeFromFileName } from "./bible-book-names"
import { getTestament } from "@/lib/codex-editor/bible-books"

export interface RenameSuggestion {
  fileId: string
  currentName: string
  suggestedName: string
  currentCorpus?: string
  suggestedCorpus?: string
  source: "bible-book" | "season-episode" | "numbered-family"
}

function stripExt(name: string): string {
  const dot = name.lastIndexOf(".")
  return dot > 0 ? name.slice(0, dot) : name
}

function detectBibleBook(file: FileReference): RenameSuggestion | null {
  if (file.type !== "usfm" && file.type !== "ebible") return null

  // The stem-to-code rule lives in bible-book-names so the sidebar grouping
  // can apply the same rule to migrated files (AQU-1084).
  const codeMatch = bookCodeFromFileName(file.name)
  if (!codeMatch) return null

  const name = getBookName(codeMatch)!
  const corpus = getTestament(codeMatch)!

  // Friendly label already applied. Don't re-prompt just because a corpus
  // folder is missing — grouping is persisted separately on the file.
  if (file.name === name) return null

  return {
    fileId: file.id,
    currentName: file.name,
    suggestedName: name,
    currentCorpus: file.corpusMarker,
    // Drop a no-op corpus change (e.g. "OT → OT") so it isn't listed as a
    // change the user must review (AQU-374).
    suggestedCorpus: corpus === file.corpusMarker ? undefined : corpus,
    source: "bible-book",
  }
}

function detectSeasonEpisode(file: FileReference): RenameSuggestion | null {
  if (file.type !== "vtt" && file.type !== "srt") return null
  const stem = stripExt(file.name)
  let season: number | null = null
  let episode: number | null = null

  const sxEx = stem.match(/[Ss](\d{1,2})[Ee](\d{1,3})/)
  if (sxEx) {
    season = parseInt(sxEx[1], 10)
    episode = parseInt(sxEx[2], 10)
  } else {
    // Match a bare 3-4 digit run (not part of a longer digit sequence)
    const bare = stem.match(/(?<!\d)(\d{3,4})(?!\d)/)
    if (bare) {
      const digits = bare[1]
      if (digits.length === 3) {
        season = parseInt(digits[0], 10)
        episode = parseInt(digits.slice(1), 10)
      } else {
        // 4 digits: SS EE
        season = parseInt(digits.slice(0, 2), 10)
        episode = parseInt(digits.slice(2), 10)
      }
    }
  }

  if (season == null || episode == null || season === 0) return null

  const suggestedName = `Season ${season} \u00b7 Episode ${episode}`
  const suggestedCorpus = `Season ${season}`

  if (file.name === suggestedName && file.corpusMarker === suggestedCorpus) return null

  return {
    fileId: file.id,
    currentName: file.name,
    suggestedName,
    currentCorpus: file.corpusMarker,
    suggestedCorpus: file.corpusMarker === suggestedCorpus ? undefined : suggestedCorpus,
    source: "season-episode",
  }
}

function detectNumberedFamily(files: FileReference[]): RenameSuggestion[] {
  interface Entry { file: FileReference; stem: string; num: string }
  const parsed: Entry[] = []

  for (const file of files) {
    const stem = stripExt(file.name)
    const m = stem.match(/^(.+?)[-_\s]?(\d+)$/)
    if (!m) continue
    const base = m[1].trim().replace(/[-_\s]+$/, "")
    if (!base) continue
    parsed.push({ file, stem: base, num: m[2] })
  }

  const byStem = new Map<string, Entry[]>()
  for (const e of parsed) {
    const key = e.stem.toLowerCase()
    const arr = byStem.get(key) ?? []
    arr.push(e)
    byStem.set(key, arr)
  }

  const out: RenameSuggestion[] = []
  for (const [, group] of byStem) {
    if (group.length < 2) continue
    const width = Math.max(...group.map((g) => g.num.length), 2)
    for (const e of group) {
      const padded = e.num.padStart(width, "0")
      if (e.file.name === padded && e.file.corpusMarker === e.stem) continue
      out.push({
        fileId: e.file.id,
        currentName: e.file.name,
        suggestedName: padded,
        currentCorpus: e.file.corpusMarker,
        suggestedCorpus: e.file.corpusMarker === e.stem ? undefined : e.stem,
        source: "numbered-family",
      })
    }
  }
  return out
}

// Sam, Dec 11 (Come and See): an episode often has two cue files, its Dub (the
// lines to voice) and its Subtitles. Named the same, the files list can't tell
// them apart, so an episode's name says which one it is when the file's name
// hints at it. No file is special (Dec 8): this reads names only.
//   - A Dub's name tends to say it is for audio: "dub", "audio", "voice",
//     "timestamps", "speaker" ("singlespeaker").
//   - A Subtitles file's name says so ("sub", "subs", "subtitles", "captions",
//     "cc", "sdh") or, beside a Dub of the same episode, says nothing at all:
//     the plain one is the subtitles.
// Two files are never offered the same name (Sam, Dec 11: at its simplest, a
// "(1)" after the second): any that would still be named alike, or like a
// file already there, get "(1)", "(2)"… in the order the files are listed.
const DUB_WORDS = new Set(["dub", "dubs", "dubbed", "dubbing", "audio", "voice", "voices", "voiceover", "vo", "lipsync", "timestamps", "timestamp", "timings", "speaker", "speakers"])
const SUB_WORDS = new Set(["sub", "subs", "subtitle", "subtitles", "subtitled", "caption", "captions", "cc", "sdh", "forced"])

export type CueFileKind = "dub" | "subtitles"

/** What a cue file's name says it is, if anything. */
export function cueKindFromName(name: string): CueFileKind | null {
  const words = stripExt(name).toLowerCase().split(/[^a-z]+/).filter(Boolean)
  const dub = words.some((w) => DUB_WORDS.has(w) || w.endsWith("speaker") || w.endsWith("speakers"))
  const sub = words.some((w) => SUB_WORDS.has(w))
  if (dub === sub) return null
  return dub ? "dub" : "subtitles"
}

const KIND_LABEL: Record<CueFileKind, string> = { dub: "Dub", subtitles: "Subtitles" }

function nameEpisodeKinds(episodes: RenameSuggestion[], files: readonly FileReference[]): RenameSuggestion[] {
  const byName = new Map<string, RenameSuggestion[]>()
  for (const s of episodes) {
    const g = byName.get(s.suggestedName) ?? []
    g.push(s)
    byName.set(s.suggestedName, g)
  }
  const named: RenameSuggestion[] = []
  for (const group of byName.values()) {
    const kinds = group.map((s) => cueKindFromName(s.currentName))
    const plain = kinds.filter((k) => k === null).length
    // The one plain file beside the other kind is that other kind's partner.
    if (group.length > 1 && plain === 1) {
      const hinted = new Set(kinds.filter((k): k is CueFileKind => k !== null))
      if (hinted.size === 1) {
        const other: CueFileKind = hinted.has("dub") ? "subtitles" : "dub"
        kinds[kinds.indexOf(null)] = other
      }
    }
    group.forEach((s, n) => {
      const k = kinds[n]
      named.push(k ? { ...s, suggestedName: `${s.suggestedName} \u00b7 ${KIND_LABEL[k]}` } : s)
    })
  }
  // Never two alike: not among the suggestions, nor with a file that keeps its name.
  const renamed = new Set(named.map((s) => s.fileId))
  const taken = new Set(files.filter((f) => !renamed.has(f.id)).map((f) => f.name))
  const order = new Map(episodes.map((s, n) => [s.fileId, n]))
  named.sort((a, b) => order.get(a.fileId)! - order.get(b.fileId)!)
  return named.map((s) => {
    const name = freeName(s.suggestedName, taken)
    taken.add(name)
    return name === s.suggestedName ? s : { ...s, suggestedName: name }
  })
}

/** The app's one rule for alike names: the name itself when free, else the
 *  first of "name (1)", "name (2)", … that no file in `taken` has. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  let free = name
  for (let n = 1; taken.has(free); n++) free = `${name} (${n})`
  return free
}

export function detectSuggestions(project: ProjectRecord): RenameSuggestion[] {
  const out: RenameSuggestion[] = []
  const episodes: RenameSuggestion[] = []
  const claimed = new Set<string>()

  for (const file of project.files) {
    try {
      const bible = detectBibleBook(file)
      if (bible) { out.push(bible); claimed.add(file.id); continue }
      const se = detectSeasonEpisode(file)
      if (se) { episodes.push(se); claimed.add(file.id); continue }
    } catch (e) {
      console.warn(`[detect] error on file ${file.id}:`, e)
    }
  }

  try {
    out.push(...nameEpisodeKinds(episodes, project.files))
  } catch (e) {
    console.warn(`[detect] episode kinds error:`, e)
  }

  const remainder = project.files.filter((f) => !claimed.has(f.id))
  try {
    out.push(...detectNumberedFamily(remainder))
  } catch (e) {
    console.warn(`[detect] numbered-family error:`, e)
  }

  return out
}
