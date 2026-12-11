export function idmlEditableSlotText(
  slots: readonly string[],
  editableSlotIndexes: readonly number[],
): string {
  return editableSlotIndexes.map((index) => slots[index] ?? "").join("")
}

export function idmlPlainMatchesTranslation(actual: string, expected: string): boolean {
  return actual.replace(/\n+$/g, "") === expected.replace(/\n+$/g, "")
}

export function chooseIdmlHtmlMatchingTranslation(
  currentHtml: string,
  reflowedHtml: string,
  currentText: string,
  reflowedText: string,
  translation: string,
): string {
  if (idmlPlainMatchesTranslation(reflowedText, translation)) return reflowedHtml
  if (idmlPlainMatchesTranslation(currentText, translation)) return currentHtml
  return reflowedHtml
}

export function idmlTargetHoldsTranslationLite(html: string | undefined): boolean {
  if (!html?.trim()) return false
  const withoutLocked = html.replace(
    /<span\b[^>]*\bcontenteditable="false"[^>]*>[\s\S]*?<\/span>/gi,
    "",
  )
  if (/<br\b/i.test(withoutLocked)) return true
  return withoutLocked.replace(/<[^>]+>/g, "").replace(/\u200b/g, "").trim().length > 0
}
