import { extractUsfmFootnotes } from "./extract"
import type { FootnoteMarkerStyle } from "./types"

export const FOOTNOTE_MARKER_STYLE_STORAGE_PREFIX = "aquilla:footnoteMarkerStyle:"

export function readFootnoteMarkerStylePreference(projectId: string): FootnoteMarkerStyle | null {
  try {
    const raw = localStorage.getItem(FOOTNOTE_MARKER_STYLE_STORAGE_PREFIX + projectId)
    return raw === "lettered" || raw === "numbered" ? raw : null
  } catch {
    return null
  }
}

export function writeFootnoteMarkerStylePreference(
  projectId: string,
  style: FootnoteMarkerStyle,
): void {
  try {
    localStorage.setItem(FOOTNOTE_MARKER_STYLE_STORAGE_PREFIX + projectId, style)
  } catch {
    // Storage unavailable (private mode / quota exceeded) — fall back to store inference.
  }
}

export function footnoteMarkerStyleFromCaller(caller: string | undefined): FootnoteMarkerStyle {
  const trimmed = caller?.trim().toLowerCase() ?? ""
  return /^[a-z]+$/.test(trimmed) ? "lettered" : "numbered"
}

export function countNumericFootnotes(text: string): number {
  if (!text.includes("\\f")) return 0
  return extractUsfmFootnotes(text).filter((footnote) => {
    const caller = footnote.caller.trim()
    return caller === "" || caller === "+" || caller === "-" || /^\d+$/.test(caller)
  }).length
}

export function countLetteredFootnotes(text: string): number {
  if (!text.includes("\\f")) return 0
  return extractUsfmFootnotes(text).filter((footnote) => {
    const caller = footnote.caller.trim().toLowerCase()
    return /^[a-z]+$/.test(caller)
  }).length
}

export interface ResolveDefaultFootnoteMarkerStyleInput {
  explicitStyle?: FootnoteMarkerStyle
  explicitCaller?: string
  savedPreference: FootnoteMarkerStyle | null
  cellLetterCount: number
  cellNumericCount: number
  chapterLetterOffset: number
  chapterNumericOffset: number
  fileTargetFootnoteStyle: FootnoteMarkerStyle | null
}

/**
 * Resolves which marker style the Add Footnote dialog starts on.
 *
 * Precedence:
 * 1. Explicit caller/style from the action (e.g., copying a source footnote).
 * 2. The translator's last chosen style for this project (persisted across
 *    chapters, files, and reloads in localStorage).
 * 3. Existing target footnotes in the current cell/chapter, then across the
 *    file — so opening a fresh session on a scripture file that already uses
 *    lettered footnotes in chapter 1 still defaults to Lettered ("a") in
 *    chapter 2.
 * 4. Default to "numbered".
 */
export function resolveDefaultFootnoteMarkerStyle({
  explicitStyle,
  explicitCaller,
  savedPreference,
  cellLetterCount,
  cellNumericCount,
  chapterLetterOffset,
  chapterNumericOffset,
  fileTargetFootnoteStyle,
}: ResolveDefaultFootnoteMarkerStyleInput): FootnoteMarkerStyle {
  if (explicitStyle) return explicitStyle
  if (explicitCaller) return footnoteMarkerStyleFromCaller(explicitCaller)
  if (savedPreference) return savedPreference

  const chapterLettered = cellLetterCount + chapterLetterOffset
  const chapterNumbered = cellNumericCount + chapterNumericOffset
  if (chapterLettered > 0 && chapterNumbered === 0) return "lettered"
  if (chapterNumbered > 0 && chapterLettered === 0) return "numbered"
  if (chapterLettered > 0 && chapterLettered >= chapterNumbered) return "lettered"

  if (fileTargetFootnoteStyle) return fileTargetFootnoteStyle
  return "numbered"
}
