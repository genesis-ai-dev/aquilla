// Worker-safe parse core for DOM-free import formats.
//
// Every parser reachable from here is pure string/regex work — NO DOMParser,
// no `window`, no `document` — so this module can run inside a Web Worker. The
// XML-based formats (docx, pptx, xliff, tmx, usx) stay on the main thread
// because their parsers depend on the Window-only `DOMParser`; routing them
// here would throw "DOMParser is not defined". See parseFile() in ../import.ts
// for the main-thread split.
//
// `usfmSectionToStrings` lives here (moved from import.ts) so the worker bundle
// never pulls in import.ts and its DOM-bound parser imports.

import { v7 as uuidv7 } from "uuid"
import { extractPlaintextStrings } from "./plaintext"
import { extractMarkdownStrings } from "./markdown"
import { parseObsStories } from "./obs"
import {
  extractVttStrings,
  extractSrtStrings,
  repairShortFormCueTimestamps,
} from "./subtitle"
import { parseCsvBilingual } from "./csv-bilingual"
import { parseUsfmLossless } from "./usfm-lossless"
import { projectUsfmCellText } from "./usfm-content-only"
import { extractJsonStrings } from "./json-i18n"
import { extractPoStrings } from "./po"
import { extractPropertiesStrings } from "./properties"
import { extractSbvStrings } from "./sbv"
import type {
  CellUnit,
  ParsedTextFileResult,
  SubtitleCueRepair,
  TranslatableString,
} from "./core-types"
import { checkUsfmStructure, type UsfmStructureFinding } from "./usfm-structure-check"
import { detectFramesAsHundredths } from "./frame-timecode"
import { isKnownBookCode } from "../file-labeling/bible-book-names"

/** DOM-free file types handled by this module (and therefore the parse worker). */
export type TextParseFileType = "txt" | "md" | "json" | "po" | "properties" | "obs" | "vtt" | "srt" | "sbv" | "csv" | "tsv" | "usfm"

/** Set form for routing decisions in parseFile(). DOM-bound formats (docx,
 *  pptx, xliff, tmx) are intentionally absent — they need the main thread. */
export const TEXT_PARSE_FILE_TYPES: ReadonlySet<string> = new Set<TextParseFileType>([
  "txt",
  "md",
  "json",
  "po",
  "properties",
  "obs",
  "vtt",
  "srt",
  "sbv",
  "csv",
  "tsv",
  "usfm",
])

export interface TextParseRequest {
  fileType: TextParseFileType
  /** File text. For `usfm` this is already-USFM — any USX→USFM conversion (which
   *  needs DOMParser) happens on the main thread before the request is sent. */
  text: string
  /** Display name (file name) — used for result naming and OBS story refs. */
  name: string
  /** USFM only: when true, exclude book-name/title/TOC + intro-block front
   *  matter from the emitted cells (per-project opt-out, AQU-634). Default:
   *  false (import front matter). */
  excludeFrontMatter?: boolean
  /** txt/md only: what one cell is (AQU-1720). `paragraph` emits one cell per
   *  non-empty paragraph with no sentence split and no length cap — the unit a
   *  dubbing project generates one voice clip for. Default: `sentence`. */
  cellUnit?: CellUnit
}

/** Parse one USFM book section into translatable cells (verse bodies + heading/
 *  title/intro paratext), in document order. Shared by plain-USFM import and the
 *  per-book split below. Moved verbatim from import.ts.
 *
 *  AQU-2743: cell text is the CONTENT-ONLY projection of the span, never the
 *  raw USFM. `projectUsfmCellText` is applied here — in the one function every
 *  USFM entry point goes through (the in-app "Upload files" importer, the
 *  Paratext per-book split, and the Agent API's server-side parse, which calls
 *  this module's `parseTextFormat`) — so a browser import and an API import of
 *  the same bytes produce the same cells by construction. Before this, only
 *  the server path cleaned (AQU-1283) and the browser path stored raw markers:
 *  footnotes, `\wj`, `\b`/`\li1`/`\q1` and CRLF all landed in the cell
 *  value, where agents drafting from `value` and anything that is not the
 *  SPA's display transform read them as scripture text.
 *
 *  Notes (footnotes, endnotes, crossrefs) are not dropped: they move to
 *  `metadata.usfmNotes` with their original span in `raw`, which is what the
 *  exporter re-attaches to a translated verse (AQU-1295, db/shared/usfm-notes).
 *  The raw bytes are still kept as the file's source blob, so export round-trip
 *  stays byte-identical (docs/decisions/0002) — it serializes from those bytes,
 *  not from cell text. */
export function usfmSectionToStrings(
  section: string,
  opts?: { excludeFrontMatter?: boolean },
): {
  bookId: string
  strings: TranslatableString[]
  duplicateRefs: string[]
  /** Paratext-parity structure findings for this section (AQU-1731). Computed
   *  here so BOTH USFM import paths — plain single-file and per-book Paratext
   *  project — report the same findings from one place. */
  structureFindings: UsfmStructureFinding[]
} {
  const doc = parseUsfmLossless(section, { excludeFrontMatter: opts?.excludeFrontMatter })
  const bookId = doc.bookId || "unknown"
  const seen = new Set<string>()
  const duplicateRefs: string[] = []
  for (const v of doc.verses) {
    if (seen.has(v.ref)) duplicateRefs.push(v.ref)
    else seen.add(v.ref)
  }
  const allSpans = [
    ...doc.verses.map((v) => ({
      order: v.textStart,
      ref: v.ref,
      ...projectUsfmCellText(v.text),
      section: `${bookId} ${v.chapter}`,
      type: "verse" as const,
      paragraphStart: v.paragraphStart,
      paragraphMarker: v.paragraphMarker,
    })),
    // Headings include book-name/title/TOC + intro when excludeFrontMatter is
    // false (AQU-634 default). When opted out, parseUsfmLossless already omits
    // those markers from doc.headings; in-body section headings / Psalm titles
    // remain either way.
    ...doc.headings.map((h) => ({
      order: h.textStart,
      ref: h.ref,
      ...projectUsfmCellText(h.text),
      section: h.chapter > 0 ? `${bookId} ${h.chapter}` : bookId,
      type: h.kind,
      paragraphStart: undefined as boolean | undefined,
      paragraphMarker: undefined as string | undefined,
    })),
  ].sort((a, b) => a.order - b.order)
  const strings: TranslatableString[] = allSpans.map((s) => ({
    id: uuidv7(),
    original: s.text,
    translated: "",
    context: s.ref,
    group: s.ref,
    section: s.section,
    globalReferences: [s.ref],
    type: s.type,
    ...(s.paragraphStart ? { paragraphStart: true } : {}),
    ...(s.paragraphMarker ? { paragraphMarker: s.paragraphMarker } : {}),
    ...(s.usfmNotes ? { metadata: { usfmNotes: s.usfmNotes } } : {}),
  }))
  return { bookId, strings, duplicateRefs, structureFindings: checkUsfmStructure(section) }
}

/**
 * Parse a subtitle file, repairing WebVTT's short-form cue timestamps on the
 * way in and counting what the parser still refused (AQU-2119).
 *
 * `extractVttStrings` only matches strict `HH:MM:SS.mmm`, but WebVTT permits
 * the hours-less short form (`01:03.209 --> 01:03.667`). An unmatched
 * timestamp line never opens a cue, so the payload lines under it are swallowed
 * as junk and the cue disappears WITH ITS WORDS — silent loss, not an untimed
 * row. Every other VTT path in the app already pads the text first
 * (`import/audio-vtt.ts`, `import-file-target.ts`,
 * `timeline/subtitle-source-import.ts`, `import/youtube-captions.ts`); the
 * Upload-files path reached the parser raw and lost those cues.
 *
 * SRT needs no padding — `padTimestamp` only matches a `.` fraction and SRT
 * writes `,` — so it parses the ORIGINAL text. The loose `-->` count is still
 * the honest denominator for "how many timestamp lines produced no cue", so
 * both formats report that.
 */
function parseSubtitleFormat(
  fileType: "vtt" | "srt",
  text: string,
  name: string,
): ParsedTextFileResult {
  const repaired = repairShortFormCueTimestamps(text)
  const strings =
    fileType === "vtt" ? extractVttStrings(repaired.text) : extractSrtStrings(text)
  const cueRepair: SubtitleCueRepair = {
    repairedShortForm: fileType === "vtt" ? repaired.repaired : 0,
    // Never negative: a `-->` inside a NOTE block inflates the loose count
    // without the parser having refused anything.
    droppedCues: Math.max(0, repaired.cueLines - strings.length),
  }
  const clean = cueRepair.repairedShortForm === 0 && cueRepair.droppedCues === 0
  // AQU-2197: times that are frame numbers written as hundredths. Reported,
  // never fixed silently: only a person knows the file's frame rate.
  const framesAsHundredths = detectFramesAsHundredths(strings)
  return {
    name,
    strings,
    ...(clean ? {} : { cueRepair }),
    ...(framesAsHundredths ? { framesAsHundredths } : {}),
  }
}

/**
 * Parse a DOM-free import format into ParsedTextFileResult[] (assignable to
 * ImportResult[] — see types.ts). Pure and worker-safe. Mirrors the
 * corresponding branches of parseFile() exactly — the only difference is that
 * the raw text is supplied directly instead of read from a File (so this can
 * run off the main thread, and inside the sync-worker's Agent API).
 */
export function parseTextFormat(req: TextParseRequest): ParsedTextFileResult[] {
  const { fileType, text, name, excludeFrontMatter, cellUnit } = req
  switch (fileType) {
    case "txt":
      return [{ name, strings: extractPlaintextStrings(text, { cellUnit }) }]
    case "md":
      return [{ name, strings: extractMarkdownStrings(text, { cellUnit }) }]
    case "json":
      return [{ name, strings: extractJsonStrings(text) }]
    case "po":
      return [{ name, strings: extractPoStrings(text) }]
    case "properties":
      return [{ name, strings: extractPropertiesStrings(text) }]
    case "obs":
      return [{ name, strings: parseObsStories(text, name) }]
    case "vtt":
    case "srt":
      return [parseSubtitleFormat(fileType, text, name)]
    case "sbv":
      return [{ name, strings: extractSbvStrings(text) }]
    case "csv":
    case "tsv":
      return [{ name, strings: parseCsvBilingual(text, fileType === "tsv") }]
    case "usfm": {
      // Multi-book files (concatenated with \id boundaries) split here so each
      // book becomes its own result — matches Paratext convention.
      const sections = text.includes("\\id ")
        ? text.split(/(?=\\id\s)/).filter((s) => s.trim().length > 0)
        : [text]
      return sections.map((section) => {
        const { bookId, strings, structureFindings } = usfmSectionToStrings(section, {
          excludeFrontMatter,
        })
        // AQU-1731: duplicate refs used to reach a `console.warn` here and
        // nowhere else. They are now `verse-duplicate` findings alongside the
        // rest of the chapter/verse and marker checks, carried to the import
        // preview so a broken file is reported before anyone translates it.
        const normalizedBookCode = isKnownBookCode(bookId) ? bookId.toUpperCase() : undefined
        return {
          name: name === bookId ? bookId : sections.length > 1 ? bookId : name,
          strings,
          ...(normalizedBookCode ? { bookCode: normalizedBookCode } : {}),
          rawSource: section,
          rawSourceFormat: "usfm",
          ...(structureFindings.length > 0 ? { structureFindings } : {}),
        }
      })
    }
  }
}
