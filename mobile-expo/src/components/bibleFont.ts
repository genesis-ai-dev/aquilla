// The Bible text's typeface for screens (data/bibleType.ts, q325). Every piece of Bible text keeps its font-serif*
// class (Literata) and adds bible.font(text, face) over it; line heights go through bible.line(px), so they tighten a
// touch when Preferences → Match interface sets the Bible text in the interface's sans.
//
// Literata covers Latin (with Vietnamese and most European letters), Greek and Cyrillic, but not the African Latin
// letters (ɛ ɔ ɖ ɓ ɗ ƙ and the rest of Latin Extended-B / IPA). A line with any of them would mix two typefaces
// letter by letter, so the whole line is set in the phone's own serif (or sans) instead (review, Dec 15).

import { useSyncExternalStore } from 'react'
import { Platform, type TextStyle } from 'react-native'
import { bibleFace, bibleLine, type BibleFace } from '../data/bibleType'
import { useApp } from '../state/app'

const PHONE = { serif: Platform.OS === 'ios' ? 'Georgia' : 'serif', sans: Platform.OS === 'ios' ? 'System' : 'sans-serif' }

export type BibleType = {
  /** Preferences → Match interface is on: the Bible text is in Geist. */
  sans: boolean
  font: (text: string | undefined, face?: BibleFace) => TextStyle | undefined
  line: (px: number) => number
}

const SERIF: BibleType = { sans: false, font: (text, face = 'text') => bibleFace(false, face, text, PHONE), line: (px) => bibleLine(false, px) }
const SANS: BibleType = { sans: true, font: (text, face = 'text') => bibleFace(true, face, text, PHONE), line: (px) => bibleLine(true, px) }

/** The Bible text's font and line heights; re-renders when Match interface changes. */
export function useBibleType(): BibleType {
  const { session } = useApp()
  const sans = useSyncExternalStore(session.subscribe, () => !!session.prefs.matchInterface)
  return sans ? SANS : SERIF
}
