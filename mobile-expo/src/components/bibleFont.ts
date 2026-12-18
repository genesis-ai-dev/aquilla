// Literata covers Latin (with Vietnamese and most European letters), Greek and Cyrillic, but not the African Latin
// letters (ɛ ɔ ɖ ɓ ɗ ƙ and the rest of Latin Extended-B / IPA). A line with any of them would mix two typefaces
// letter by letter, so the whole line is set in the phone's own serif instead (review, Dec 15).

import { Platform, type TextStyle } from 'react-native'
import { outsideLiterata } from '../data/literata'

const PHONE_SERIF: TextStyle = { fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif' }

/** A style that swaps Literata for the phone's serif when the text has letters Literata lacks; else nothing. */
export function bibleFont(text: string | undefined): TextStyle | undefined {
  return outsideLiterata(text) ? PHONE_SERIF : undefined
}
