// Which letters Literata (assets/fonts) can't draw: the African Latin letters (ɛ ɔ ɖ ɓ ɗ ƙ and the rest of Latin
// Extended-B / IPA). Literata does cover Latin with Vietnamese, Greek and Cyrillic.

const OUTSIDE_LITERATA =
  /[ƀ-ƎƐ-ƑƓ-ƟƢ-ƮƱ-ǃǝ-ǥǨ-ǩǬ-ǹȜ-ȩȮ-ȯȴ-ȶȸ-ɐɒ-ɘɚ-ɠɢ-ʯ]/

/** The text has letters Literata lacks. */
export function outsideLiterata(text: string | undefined): boolean {
  return !!text && OUTSIDE_LITERATA.test(text)
}
