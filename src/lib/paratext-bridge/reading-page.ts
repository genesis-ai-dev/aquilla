// One Paratext book file as a page to read: the same typeset page the Bible
// reading preview and the Web page export use, built from the bytes on disk.
// Pure, and read-only by construction: nothing here knows how to write.

import { parseUsfmLossless } from "../parsers/usfm-lossless"
import { buildHtmlPage, type HtmlExportCell } from "../export/exporters/html"
import { decodeUtf8Strict } from "./units"

/** Running headers and table-of-contents names repeat the title; a reader
 *  wants the title once. */
const REPEATED_TITLE = /^(?:h\d?|toca?\d)$/

export interface ReadingPage {
  html: string
  /** False when the file holds verse numbers but no text yet. */
  hasText: boolean
}

export function buildReadingPage(bytes: Uint8Array, opts: { fileName: string; rightToLeft: boolean }): ReadingPage {
  const doc = parseUsfmLossless(decodeUtf8Strict(bytes))
  const cells = [
    ...doc.verses.map((v) => ({
      at: v.markerStart,
      cell: { type: "verse", group: v.ref, translated: v.text, paragraphStart: v.paragraphStart, paragraphMarker: v.paragraphMarker },
    })),
    ...doc.headings.filter((h) => !REPEATED_TITLE.test(h.marker)).map((h) => ({
      at: h.markerStart,
      cell: { type: h.kind, group: h.ref, translated: h.text },
    })),
  ]
    .sort((a, b) => a.at - b.at)
    .map(({ cell }): HtmlExportCell => ({ ...cell, original: "" }) as HtmlExportCell)
  return {
    html: buildHtmlPage(cells, { fileName: opts.fileName, embedded: true, dir: opts.rightToLeft ? "rtl" : undefined }),
    hasText: doc.verses.some((v) => v.text.trim() !== ""),
  }
}
