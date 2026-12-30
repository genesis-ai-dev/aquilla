// A made-up sample project for the phone app: the World English Bible (public domain) as the source, translated
// into Orrin, a made-up language (orrin.ts). No partner material. People are made up too.
//
// Psalms 1 has a line in every state, like the mock-up's Psalms 1. Psalms 2 is finished. Psalms 23 is untranslated
// (the empty chapter). Psalms 119 is a long chapter for checking that scrolling stays smooth: its 176 lines reuse
// the other chapters' verses, so its words are not the real Psalm 119.

import type { Chapter, FileInfo, Line, OtherBible, Person, ProjectData, Version } from './types'
import { toOrrin } from './orrin'

const PS1 = [
  "Blessed is the man who doesn't walk in the counsel of the wicked, nor stand on the path of sinners, nor sit in the seat of scoffers;",
  "but his delight is in Yahweh's law. On his law he meditates day and night.",
  'He will be like a tree planted by the streams of water, that produces its fruit in its season, whose leaf also does not wither. Whatever he does shall prosper.',
  'The wicked are not so, but are like the chaff which the wind drives away.',
  'Therefore the wicked shall not stand in the judgment, nor sinners in the congregation of the righteous.',
  'For Yahweh knows the way of the righteous, but the way of the wicked shall perish.',
]

const PS2 = [
  'Why do the nations rage, and the peoples plot a vain thing?',
  "The kings of the earth take a stand, and the rulers take counsel together, against Yahweh, and against his Anointed, saying,",
  "“Let’s break their bonds apart, and cast their cords from us.”",
  'He who sits in the heavens will laugh. The Lord will have them in derision.',
  'Then he will speak to them in his anger, and terrify them in his wrath:',
  '“Yet I have set my King on my holy hill of Zion.”',
  'I will tell of the decree: Yahweh said to me, “You are my son. Today I have become your father.',
  'Ask of me, and I will give the nations for your inheritance, the uttermost parts of the earth for your possession.',
  "You shall break them with a rod of iron. You shall dash them in pieces like a potter's vessel.”",
  'Now therefore be wise, you kings. Be instructed, you judges of the earth.',
  'Serve Yahweh with fear, and rejoice with trembling.',
  'Give sincere homage to the Son, lest he be angry, and you perish on the way, for his wrath will soon be kindled. Blessed are all those who take refuge in him.',
]

const PS23 = [
  'Yahweh is my shepherd: I shall lack nothing.',
  'He makes me lie down in green pastures. He leads me beside still waters.',
  "He restores my soul. He guides me in the paths of righteousness for his name's sake.",
  'Even though I walk through the valley of the shadow of death, I will fear no evil, for you are with me. Your rod and your staff, they comfort me.',
  'You prepare a table before me in the presence of my enemies. You anoint my head with oil. My cup runs over.',
  "Surely goodness and loving kindness shall follow me all the days of my life, and I will dwell in Yahweh's house forever.",
]

// King James Version (public domain), as an "Other Bible" kept on the phone
const KJV: Record<string, string[]> = {
  ps1: [
    'Blessed is the man that walketh not in the counsel of the ungodly, nor standeth in the way of sinners, nor sitteth in the seat of the scornful.',
    'But his delight is in the law of the LORD; and in his law doth he meditate day and night.',
    'And he shall be like a tree planted by the rivers of water, that bringeth forth his fruit in his season; his leaf also shall not wither; and whatsoever he doeth shall prosper.',
    'The ungodly are not so: but are like the chaff which the wind driveth away.',
    'Therefore the ungodly shall not stand in the judgment, nor sinners in the congregation of the righteous.',
    'For the LORD knoweth the way of the righteous: but the way of the ungodly shall perish.',
  ],
  ps23: [
    'The LORD is my shepherd; I shall not want.',
    'He maketh me to lie down in green pastures: he leadeth me beside the still waters.',
    "He restoreth my soul: he leadeth me in the paths of righteousness for his name's sake.",
    'Yea, though I walk through the valley of the shadow of death, I will fear no evil: for thou art with me; thy rod and thy staff they comfort me.',
    'Thou preparest a table before me in the presence of mine enemies: thou anointest my head with oil; my cup runneth over.',
    'Surely goodness and mercy shall follow me all the days of my life: and I will dwell in the house of the LORD for ever.',
  ],
}

export const SAMPLE_ME = 'alice'

export const SAMPLE_PEOPLE: Person[] = [
  { id: 'alice', name: 'alice', role: 'maintainer' },
  { id: 'carol', name: 'carol', role: 'maintainer' },
  { id: 'bob', name: 'bob', role: 'contributor' },
  { id: 'vera', name: 'vera', role: 'viewer' },
]

const DAY = 24 * 60 * 60 * 1000

/** Swaps two neighbouring words, to make an earlier version that differs a little. */
function variant(text: string, seed: number): string {
  const words = text.split(' ')
  if (words.length < 4) return text
  const i = 1 + (seed % (words.length - 2))
  const a = words[i]!
  words[i] = words[i + 1]!
  words[i + 1] = a
  return words.join(' ')
}

type Seed = {
  state: 'validated' | 'translated' | 'ai' | 'empty' | 'partial'
  comments?: number
  validatedBy?: string
}

function makeLine(chapterId: string, verse: number | undefined, source: string, seed: Seed, now: number, n: number): Line {
  const id = `${chapterId}.${verse ?? 'h'}`
  const full = toOrrin(source)
  let target = ''
  if (seed.state === 'validated' || seed.state === 'translated' || seed.state === 'ai') target = full
  if (seed.state === 'partial') {
    // Typed most of the way: the editor will offer the last words in grey
    const words = full.split(' ')
    target = words.slice(0, Math.max(1, words.length - 3)).join(' ')
  }
  const history: Version[] = []
  if (target !== '') {
    const isAi = seed.state === 'ai'
    history.push({ id: `${id}.v3`, text: target, author: isAi ? 'ai' : SAMPLE_ME, at: now - (isAi ? 2 * DAY : DAY) })
    if (!isAi) {
      history.push({ id: `${id}.v2`, text: variant(full, n), author: 'carol', at: now - 2 * DAY })
      history.push({ id: `${id}.v1`, text: variant(full, n + 3), author: 'ai', at: now - 3 * DAY })
    }
  }
  const comments =
    seed.comments === 1
      ? [
          { id: `${id}.c1`, author: 'carol', at: now - 2 * DAY, text: 'Should this be "hon dela" (his delight) or "dela hon" (delight of his)? The Hebrew puts delight first.' },
          { id: `${id}.c2`, author: 'alice', at: now - DAY, text: 'Keeping it as it is; it sounds more natural read aloud.' },
        ]
      : []
  return {
    id,
    chapterId,
    kind: verse === undefined ? 'heading' : 'verse',
    verse,
    source,
    target,
    isAiDraft: seed.state === 'ai',
    validations: seed.state === 'validated' ? [{ by: seed.validatedBy ?? 'carol', at: now - DAY }] : [],
    comments,
    commentsResolved: false,
    history,
    isHidden: false,
    rev: 1,
  }
}

function chapter(fileId: string, number: number, verses: string[], seeds: (n: number) => Seed, now: number, heading?: string) {
  const id = `ps${number}`
  const lines: Line[] = []
  if (heading) lines.push(makeLine(id, undefined, heading, { state: 'validated' }, now, 0))
  verses.forEach((text, i) => lines.push(makeLine(id, i + 1, text, seeds(i + 1), now, i)))
  const ch: Chapter = {
    id,
    fileId,
    number,
    title: `Psalms ${number}`,
    targetTitle: `${toOrrin('Psalms')} ${number}`,
    lineIds: lines.map((l) => l.id),
  }
  return { ch, lines }
}

/** Psalms 2's place in the demo film, in seconds: each verse's start and end (a read-along film's timed lines). */
export function samplePs2Windows(): Record<string, [number, number]> {
  return Object.fromEntries(
    [3.5, 4.2, 5.0, 6.1, 4.4, 5.2, 4.8, 5.5, 3.9, 4.6, 4.1, 6.0].map((len, i, all) => {
      const start = 2 + all.slice(0, i).reduce((s, x) => s + x + 0.6, 0)
      return [`ps2.${i + 1}`, [Math.round(start * 10) / 10, Math.round((start + len) * 10) / 10] as [number, number]]
    }),
  )
}

/** Builds the sample project. `now` is injectable so tests are stable. */
export function makeSampleProject(now: number = Date.now()): ProjectData {
  const fileId = 'psalms'
  const ps1States: Record<number, Seed> = {
    1: { state: 'validated' },
    2: { state: 'validated', comments: 1 },
    3: { state: 'validated' },
    4: { state: 'validated' },
    5: { state: 'partial' },
    6: { state: 'ai' },
  }
  const built = [
    chapter(fileId, 1, PS1, (n) => ps1States[n]!, now, 'Two ways'),
    chapter(fileId, 2, PS2, () => ({ state: 'validated' }), now, 'The Lord’s anointed'),
    chapter(fileId, 23, PS23, () => ({ state: 'empty' }), now, 'The shepherd'),
    chapter(
      fileId,
      119,
      Array.from({ length: 176 }, (_, i) => [...PS1, ...PS2, ...PS23][i % 24]!),
      (n) => ({ state: n % 7 === 0 ? 'ai' : n % 5 === 0 ? 'translated' : n > 150 ? 'empty' : 'validated' }),
      now,
      'A long chapter (sample)',
    ),
  ]
  const chapters: Record<string, Chapter> = {}
  const lines: Record<string, Line> = {}
  for (const { ch, lines: ls } of built) {
    chapters[ch.id] = ch
    for (const l of ls) lines[l.id] = l
  }
  // Psalms 2 is the timed file: its lines carry their times, as a subtitle file's cells do
  for (const [id, [s, e]] of Object.entries(samplePs2Windows())) {
    if (lines[id]) lines[id] = { ...lines[id]!, startMs: Math.round(s * 1000), endMs: Math.round(e * 1000) }
  }
  const file: FileInfo = {
    id: fileId,
    book: 'Psalms',
    targetBook: toOrrin('Psalms'),
    sourceLanguage: 'English (WEB)',
    targetLanguage: 'Orrin',
    chapterIds: built.map((b) => b.ch.id),
    sizeBytes: 4_200_000,
  }
  const kjvVerses: Record<string, string> = {}
  KJV.ps1!.forEach((t, i) => (kjvVerses[`ps1.${i + 1}`] = t))
  KJV.ps23!.forEach((t, i) => (kjvVerses[`ps23.${i + 1}`] = t))
  const otherBibles: OtherBible[] = [
    { id: 'kjv', name: 'King James Version', language: 'English', verses: kjvVerses, sizeBytes: 4_400_000 },
    { id: 'orrin-old', name: 'Orrin Old Version (made-up)', language: 'Orrin', sizeBytes: 180_000 },
  ]
  // The sample opens line editing to Maintainers (a real project sets it in Project settings: Edit lines)
  return { id: 'sample', name: 'Bible · Orrin (sample)', people: SAMPLE_PEOPLE, files: { [fileId]: file }, chapters, lines, otherBibles, policy: { cellEditingFloor: 'maintainer' } }
}

/** The made-up "Orrin Old Version": what a download would bring, made by the same rule with words swapped. */
export function orrinOldVersion(data: ProjectData): Record<string, string> {
  const verses: Record<string, string> = {}
  let n = 0
  for (const line of Object.values(data.lines)) {
    if (line.kind === 'verse') verses[line.id] = variant(toOrrin(line.source), n++)
  }
  return verses
}
