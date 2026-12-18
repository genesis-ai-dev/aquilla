// The Bible text's typeface (q325, Sam Dec 18), split the way the Claude app splits its answers from its interface:
// the Bible text (source and translation on every card, line headings, the editor, Reading view, the in-place card)
// is serif, Literata; everything else is the interface's sans, Geist. Preferences → Match interface (off by default)
// sets the Bible text in Geist too, like Claude's "Response font: Match interface". Home's greeting and the big
// chapter title are display titles and stay serif either way (font-display); they don't come through here.
//
// Lines sit a little closer in sans: about 24 dp per line against 25.6 for serif at the same size (the Claude study,
// work.sptc.dev/linear-study/, last section), so a sans line height is the serif one × 24 / 25.6.
// Plain TypeScript (tests/bibleType.test.ts); components/bibleFont.ts gives screens the hook.

import { outsideLiterata } from './literata'

/** Which Literata face a piece of Bible text uses: plain source, the translation, a heading's translation, a heading's source. */
export type BibleFace = 'regular' | 'text' | 'strong' | 'italic'

export type FontStyle = { fontFamily?: string; fontWeight?: '600'; fontStyle?: 'italic' }

/** The phone's own faces, for a line whose letters Literata lacks (data/literata.ts). */
export type PhoneFaces = { serif: string; sans: string }

export const SANS_LINE_RATIO = 24 / 25.6

/** A Bible text line height: the serif one as it is, a touch tighter in sans. */
export function bibleLine(sans: boolean, px: number): number {
  return sans ? Math.round(px * SANS_LINE_RATIO) : px
}

/**
 * The style that goes over a Bible text's font-serif* class. Serif: nothing, unless the text has letters Literata
 * lacks, then the whole line in the phone's serif, in the face's weight and slant (so it never mixes two typefaces).
 * Sans: Geist, semibold for the strong face and slanted for the italic one (Literata has a font file for each; Geist
 * takes a weight); a line with letters Literata lacks goes to the phone's sans, as the serif one goes to the phone's
 * serif.
 */
export function bibleFace(sans: boolean, face: BibleFace, text: string | undefined, phone: PhoneFaces): FontStyle | undefined {
  const outside = outsideLiterata(text)
  if (!sans && !outside) return undefined
  // Weight and slant only where Literata had a face for them: a class's own italic or font-semibold still shows
  const style: FontStyle = { fontFamily: !sans ? phone.serif : outside ? phone.sans : 'Geist' }
  if (face === 'strong') style.fontWeight = '600'
  if (face === 'italic') style.fontStyle = 'italic'
  return style
}
