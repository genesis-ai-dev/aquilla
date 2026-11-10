/**
 * summary-prompts.ts — the user-message prompts the "Summarize book/chapter"
 * buttons send to the translation agent.
 *
 * Kept tiny and pure so they're easy to test and tweak. The agent already
 * receives the focused file/cell context and the translator profile (system
 * prompt), so these only state scope + the slide's four-part structure
 * (Key Meaning / Important Insights / Application / Translation Notes).
 */

import { fileHasSections, type FileType } from "@/lib/parsers/types"

const STRUCTURE = [
  "- Key Meaning — what this passage means",
  "- Important Insights — the key points to understand",
  "- Application — how it connects to my context as the translator",
  "- Translation Notes — things to watch when translating it",
].join("\n")

const RESOURCES =
  "Use the available vetted Bible reference resources where they help, and tailor the summary to my translator profile."

export function bookSummaryPrompt(bookName: string): string {
  return `Summarize the book of ${bookName} for me as the translator. ${RESOURCES}\n\nStructure it as:\n${STRUCTURE}`
}

export function chapterSummaryPrompt(chapterRef: string): string {
  return `Summarize ${chapterRef} for me as the translator. ${RESOURCES}\n\nStructure it as:\n${STRUCTURE}`
}

/** What the chat dock's Summarize buttons offer for the open file. */
export interface BibleSummaryTarget {
  /** The open book's name (drives "Summarize book"). */
  bookName: string
  /** The focused verse's chapter, "GEN 1:1" → "GEN 1"; null with no verse focused. */
  chapterRef: string | null
}

/**
 * The Summarize book/chapter offer for the open file, or null for a file that
 * is not a Bible book. A "Bible file" is one the app's Scripture-content check
 * counts (`fileHasSections`: a USFM, eBible, helloao or Codex book, or an
 * import whose lines carry verse addresses), or one whose focused cell has a
 * canonical ref.
 *
 * AQU-2497 (review, Nov 9): never by its `corpusMarker`, which is where the
 * sidebar keeps the folder a file sits in: a sermon VTT in "Series 1" was
 * offered "Summarize book". The same check as the media view's starting
 * layout (`isScriptureBook`).
 */
export function bibleSummaryFor(
  file: { name: string; type: string; hasScriptureContent?: boolean } | null | undefined,
  focusedCellCanonicalRef: string | null,
): BibleSummaryTarget | null {
  if (!file) return null
  const isScripture =
    fileHasSections({ type: file.type as FileType, hasScriptureContent: file.hasScriptureContent }) ||
    Boolean(focusedCellCanonicalRef)
  if (!isScripture) return null
  const chapterRef = focusedCellCanonicalRef ? focusedCellCanonicalRef.split(":")[0].trim() : null
  return { bookName: file.name, chapterRef }
}
