import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
// ExportDialog: the headline action is "download your file back" — the active
// file's ORIGINAL format with current translations injected (USFM/DOCX/PPTX
// via the server side-car, structured re-serialization for md/txt/subtitles/
// CAT formats). Converting to a different format lives in a collapsed
// "Export to another format" section (format radio + scope + advanced).
//
// For non-USFM formats, project scope uses useProjectCells to load every file
// with bounded concurrency and buildProjectZip to produce a zip.
//
// AQU-253 (revised): when org policy forbids export, the dialog renders an
// explicit permission gate (with a link to the roles & permissions help page)
// instead of silently closing/hiding — users must be able to see WHY they
// can't export.
//
// AQU-437: Filename control — editable base name with optional timestamp/lang
// tag appended at export time. The chosen name drives the downloaded filename
// for both single-file and project-scope exports.
//
// AQU-439: Voice filter — when cells have cast assignments (metadata.cast_name),
// a "Voice" filter appears letting users export only one voice's cells across
// all camera angles.

import { ExtensionExports } from "@/components/tools/ExtensionExports"
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, type ComponentType } from "react"
import { flushSync } from "react-dom"
import { Download, AlertTriangle, CheckCircle2, ChevronRight, Info } from "lucide-react"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { formatNumber, useFormat } from "@/lib/i18n/format"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { RichMessage } from "@/lib/i18n/RichMessage"
import type { MessageKey } from "@/lib/i18n/messages/en"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { SegmentTabs } from "@/components/ui/tabs"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import { Spinner } from "@/components/ui/spinner"
import { Input } from "@/components/ui/input"
import { downloadBlob as downloadExportBlob } from "@/lib/export/export-service"
import { pickZipFile, type ZipSink } from "@/lib/export/zip-stream"
import { collectInlineStyleWarnings, type ExportFidelityWarning } from "@/lib/export/fidelity"
import { chapterFilenameSuffix, chapterLabelForCell, chapterNumbersByLabel, listChapterLabels } from "@/lib/export/chapter-scope"
import {
  DEFAULT_EXPORT_CONTENT_MODE,
  dropHiddenCells,
  hasHiddenCells,
  hiddenRoundTripRemovals,
  scopeCellsForExport,
  scopeRoundTripCells,
  validatedOnly as isValidatedOnlyMode,
  type ExportContentMode,
} from "@/lib/export/validation-scope"
import { isTakeValidated } from "@/lib/sync/cell-audio-read-types"
import { audioLineLabels } from "@/lib/export/audio-line-labels"
import type { SkippedClip } from "@/lib/export/as-heard/render"
import { trackVolumeOverrides, withTrackVolumes } from "@/lib/audio/track-volume"
import { monoMeterHeldCount, withMonoLoudness } from "@/lib/export/mono-loudness"
import { AudioFormatOption, DEFAULT_EXPORT_AUDIO_FORMAT, shownAudioFormat, useOfferedAudioFormats } from "./AudioFormatOption"
import { MonoLoudnessOption } from "@/components/MonoLoudnessOption"
import { EpisodeExportOptions } from "@/components/EpisodeExportOptions"
import { downloadSourceFile, downloadProjectZip, fetchSourceSidecar, fetchRemovedCells } from "@/lib/sync/source-export"
import { exportPlainTextStructured } from "@/lib/export/exporters/plaintext"
import { exportMarkdownStructured } from "@/lib/export/exporters/markdown"
import { exportHtml, isBibleBookFile } from "@/lib/export/exporters/html"
import { exportTsv } from "@/lib/export/exporters/tsv"
import { exportCsv } from "@/lib/export/exporters/csv"
import { exportXliff12Structured } from "@/lib/export/exporters/xliff12-structured"
import { exportTmxStructured } from "@/lib/export/exporters/tmx-structured"
import { exportVtt } from "@/lib/export/exporters/vtt"
import { exportSrt } from "@/lib/export/exporters/srt"
import { exportPlainTextDump } from "@/lib/export/exporters/plain-text-dump"
import { buildProjectZip } from "@/lib/export/project-zip-export"
import { buildHtmlProjectZip } from "@/lib/export/exporters/html-project"
import type { TextExportFormat } from "@/lib/export/project-zip-export"
import { toast } from "@/components/ui/toast"

// AQU-2488 / AQU-2489 (Nov 9): the format module's plain sentences for a
// format it cannot write. Its own small file, so the module itself stays out
// of this window's bundle until an export runs.
import { CANNOT_WRITE_KEYS, type CannotWriteReason } from "@/lib/export/audio-format/support-reasons"
import { estimateEpisodeExport, previewAudioByCharacter, previewExtraStems } from "@/lib/export/audio-by-character"
import { previewAudioByChapter } from "@/lib/export/audio-chapter"
import { exportMetadataCsv } from "@/lib/export/exporters/metadata-csv"
import { injectSdbhXml } from "@/lib/parsers/sdbh"
import { useProjectCells } from "@/hooks/useProjectCells"
import {
  hasExportMemory,
  readExportMemory,
  writeExportMemory,
  type ExportDialogMemory,
  type ExportSection,
  type SubtitleTarget,
} from "@/lib/export/export-dialog-memory"
import type { CellData } from "@/hooks/useCells"
import { partnerIdmlExportOptionsFor } from "@/lib/partners/registry"
import type {
  PartnerIdmlExportOption,
  PartnerIdmlExportPanelProps,
  PartnerIdmlExportTransform,
} from "@/lib/partners/types"
import { isDefaultTrackSlot } from "@/lib/timeline/track-slots"
import type { TimelineTrack } from "@/lib/timeline/tracks"
import type { AudioTimingMode } from "@/lib/parsers/types"
import { asHeardTracks, buildAsHeardList, exportTimingOf, unapprovedLineIds } from "@/lib/export/as-heard/list"
import { asHeardCharacterOf } from "@/lib/export/audio-by-character"
import { isSubtitleImportFile } from "@/lib/parsers/types"
import type { CharacterResolution, ProjectTtsSettings } from "@/lib/parsers/types"
import {
  CURRENT_IDML_FORMAT_COPY,
  idmlFormatCopy,
  idmlOrgEligible,
} from "@/lib/idml/release-gate"
import { idmlTelemetryProperties } from "@/lib/idml/telemetry"
import { hasPackageLocators } from "@/lib/export/import-locators"
import { errorText } from "@/lib/errors/user-error"

export type ExportFormat = "usfm" | "txt" | "md" | "html" | "json" | "tsv" | "csv" | "xlf" | "tmx" | "vtt" | "srt" | "audio-by-character" | "audio-episode" | "audio-by-line" | "audio-chapter" | "character-sheets" | "project-report" | "docx" | "docx-lines" | "pdf" | "pptx" | "idml" | "plain-text-dump" | "metadata-csv" | "sdbh-xml"
export type ExportScope = "file" | "project"
type AudioMode = "audio-by-character" | "audio-episode" | "audio-by-line" | "audio-chapter"

interface FormatOption {
  id: ExportFormat
  labelKey: MessageKey
  ext: string
  descriptionKey: MessageKey
  lossy: boolean
}

// AQU-832: label/description are catalog keys, not English strings — this
// table is module-level, evaluated once before any I18nProvider exists, so
// it cannot call t() itself. Resolved at render time by the format list below.
const BASE_FORMAT_OPTIONS: FormatOption[] = [
  {
    id: "usfm",
    labelKey: "importExport.format.usfm.label",
    ext: ".SFM",
    descriptionKey: "importExport.format.usfm.description",
    lossy: false,
  },
  {
    // AQU-233: DOCX export with paragraph/heading structure preserved.
    // Only shown for files imported as .docx.
    id: "docx",
    labelKey: "importExport.format.docx.label",
    ext: ".docx",
    descriptionKey: "importExport.format.docx.description",
    lossy: false,
  },
  {
    // AQU-2551 (question 54): a new Word document written from the lines, for
    // a file with no uploaded .docx to write into (a PDF source, and any
    // other). Offered wherever the round-trip Word export is not.
    id: "docx-lines",
    labelKey: "importExport.format.docxLines.label",
    ext: ".docx",
    descriptionKey: "importExport.format.docxLines.description",
    lossy: true,
  },
  {
    // AQU-2680 (question 54): the same lines as a PDF, from the browser's own
    // print window ("Save as PDF"); offered beside "New Word document".
    id: "pdf",
    labelKey: "importExport.format.pdfPrint.label",
    ext: ".pdf",
    descriptionKey: "importExport.format.pdfPrint.description",
    lossy: true,
  },
  {
    // AQU-152a: PPTX export with slide/shape/paragraph structure preserved.
    // Only shown for files imported as .pptx (activeFileType).
    id: "pptx",
    labelKey: "importExport.format.pptx.label",
    ext: ".pptx",
    descriptionKey: "importExport.format.pptx.description",
    lossy: false,
  },
  {
    // IDML v2 export remains experimental until the Adobe validation gate.
    // Only shown for files imported as .idml (activeFileType).
    id: "idml",
    labelKey: CURRENT_IDML_FORMAT_COPY.label,
    ext: ".idml",
    descriptionKey: CURRENT_IDML_FORMAT_COPY.description,
    lossy: false,
  },
  {
    // SDBH lexicon round-trip: translations reinjected into the MARBLE XML
    // edition, keyed by LEXID. Only shown when the project has SDBH files.
    id: "sdbh-xml",
    labelKey: "importExport.format.sdbhXml.label",
    ext: ".XML",
    descriptionKey: "importExport.format.sdbhXml.description",
    lossy: false,
  },
  {
    // AQU-525: JSON round-trip. Translations go back in by JSON path, so only
    // the keys picked at import change. Only shown for files imported as JSON.
    id: "json",
    labelKey: "importExport.format.json.label",
    ext: ".json",
    descriptionKey: "importExport.format.json.description",
    lossy: false,
  },
  {
    id: "txt",
    labelKey: "importExport.format.txt.label",
    ext: ".txt",
    descriptionKey: "importExport.format.txt.description",
    lossy: true,
  },
  {
    id: "md",
    labelKey: "importExport.format.md.label",
    ext: ".md",
    descriptionKey: "importExport.format.md.description",
    lossy: true,
  },
  {
    // AQU-2182: a USFM book as one readable, self-contained web page (chapter
    // index, numbered verses, section headings) — what Codex's "Export as
    // HTML" gave reviewers and printers. Only shown for a Bible book
    // (offersHtmlPage).
    id: "html",
    labelKey: "importExport.format.html.label",
    ext: ".html",
    descriptionKey: "importExport.format.html.description",
    lossy: true,
  },
  {
    id: "tsv",
    labelKey: "importExport.format.tsv.label",
    ext: ".tsv",
    descriptionKey: "importExport.format.tsv.description",
    lossy: true,
  },
  {
    id: "csv",
    labelKey: "importExport.format.csv.label",
    ext: ".csv",
    descriptionKey: "importExport.format.csv.description",
    lossy: true,
  },
  {
    id: "xlf",
    labelKey: "importExport.format.xlf.label",
    ext: ".xlf",
    descriptionKey: "importExport.format.xlf.description",
    lossy: false,
  },
  {
    id: "tmx",
    labelKey: "importExport.format.tmx.label",
    ext: ".tmx",
    descriptionKey: "importExport.format.tmx.description",
    lossy: true,
  },
  {
    id: "srt",
    labelKey: "importExport.format.srt.label",
    ext: ".srt",
    descriptionKey: "importExport.format.srt.description",
    lossy: true,
  },
  {
    id: "vtt",
    labelKey: "importExport.format.vtt.label",
    ext: ".vtt",
    descriptionKey: "importExport.format.vtt.description",
    lossy: true,
  },
  {
    id: "audio-by-character",
    labelKey: "importExport.format.audioByCharacter.label",
    ext: ".zip",
    descriptionKey: "importExport.format.audioByCharacter.description",
    lossy: false,
  },
  {
    // The same placement as by character, on ONE track: a single mono WAV
    // the length of the episode. Sits beside it because it is its sibling.
    id: "audio-episode",
    labelKey: "importExport.format.audioEpisode.label",
    ext: ".wav",
    descriptionKey: "importExport.dialog.audioEpisodeModeHint",
    lossy: false,
  },
  {
    id: "character-sheets",
    labelKey: "importExport.format.characterSheets.label",
    ext: ".xlsx",
    descriptionKey: "importExport.format.characterSheets.description",
    lossy: false,
  },
  {
    id: "project-report",
    labelKey: "importExport.format.projectReport.label",
    ext: ".html",
    descriptionKey: "importExport.format.projectReport.description",
    lossy: false,
  },
  {
    id: "audio-by-line",
    labelKey: "importExport.format.audioByLine.label",
    ext: ".zip",
    descriptionKey: "importExport.format.audioByLine.description",
    lossy: false,
  },
  {
    // AQU-1201: verse recordings concatenated into one file per chapter.
    id: "audio-chapter",
    labelKey: "importExport.format.audioChapter.label",
    ext: ".wav",
    descriptionKey: "importExport.format.audioChapter.description",
    lossy: false,
  },
  // Advanced-only option — not shown in the main format list.
  {
    id: "plain-text-dump",
    labelKey: "importExport.format.plainTextDump.label",
    ext: ".txt",
    descriptionKey: "importExport.format.plainTextDump.description",
    lossy: true,
  },
  // AQU-441: Metadata/cast spreadsheet — listed in Advanced section.
  {
    id: "metadata-csv",
    labelKey: "importExport.format.metadataCsv.label",
    ext: ".csv",
    descriptionKey: "importExport.format.metadataCsv.description",
    lossy: false,
  },
]

/**
 * FileType → the ExportFormat that reproduces the file in its own format.
 * usfm/docx/pptx round-trip through the original bytes (server side-car);
 * the rest re-serialize from structure. Types absent here (ebible, helloao,
 * obs, sdbh, audio, video) have no single-file native download.
 */
const NATIVE_EXPORT_BY_FILE_TYPE: Partial<Record<string, ExportFormat>> = {
  usfm: "usfm",
  docx: "docx",
  pptx: "pptx",
  idml: "idml",
  md: "md",
  txt: "txt",
  json: "json",
  vtt: "vtt",
  srt: "srt",
  xliff: "xlf",
  tmx: "tmx",
  csv: "csv",
  tsv: "tsv",
}

/** The formats that write the translation into the client's own uploaded
 *  package (`fetchSourceSidecar`) rather than building a file from the cells.
 *  Without that upload they cannot run. AQU-2211. */
const ROUND_TRIP_EXPORT_FORMATS: ReadonlySet<ExportFormat> = new Set<ExportFormat>([
  "usfm",
  "docx",
  "pptx",
  "idml",
  "json",
])

export interface ExportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * AQU-253 (b fix): whether org policy allows export. When this flips false
   * while the dialog is open (e.g. an owner raises the floor mid-session), the
   * dialog auto-closes so the user isn't left in an inconsistent state.
   * Defaults to true for non-org contexts.
   */
  canExport?: boolean
  /** Cells for the currently active file. */
  cells: CellData[]
  /**
   * The cells that actually CARRY RECORDINGS, when they are not the ones above.
   *
   * Since stage 4 takes live on the audio-cue sibling, not on the subtitle
   * rows — so the per-character export was grouping ~650 rows that have no
   * audio at all and writing a valid, empty, 22-byte zip. Absent ⇒ `cells`,
   * which is every arrangement without an audio-cue track.
   */
  /** The cells that carry the recordings — the audio-cue sibling where there
   *  is one. MUST be the attachment-merged view: a raw cell read has no
   *  `selectedAudioId` and no attachments, so it looks take-less. */
  audioCells?: CellData[]
  /** Name the character for a cell the way the timeline and recorder do — via
   *  the links, so it works whichever character sheet was imported. */
  resolveCharacterName?: (cell: CellData) => string | null
  /**
   * AQU-646 stage 4: the file's timeline tracks.
   *
   * Two jobs. The per-line export enumerates them to write a folder each; and
   * their mere EXISTENCE decides whether the by-character option carries its
   * "these are not included" notice — Sam's rule is about tracks having been
   * added, not about whether anybody has recorded onto them yet.
   */
  timelineTracks?: readonly TimelineTrack[]
  projectId: string
  projectName: string
  /** The active file's id, used for USFM file-scope export. */
  activeFileId: string | null
  /** The active file's display name. */
  activeFileName: string | null
  /**
   * The active file's import type (FileType: "usfm" | "docx" | "pptx" | "md" |
   * "txt" | …). Drives the primary "Download <file>" action — the file's own
   * format is the default export. `null`/unknown types get no primary download
   * and open the format list instead.
   */
  activeFileType?: string | null
  /**
   * AQU-2211: whether the active file's original upload is on the server
   * (`hasOriginalSource` on the file record — a `file_source_blobs` row). The
   * round-trip formats (USFM, Word, PowerPoint, IDML, JSON) write the
   * translation INTO that upload, so without it they cannot work and are not
   * offered: a file migrated from Codex now carries its real type ("docx",
   * "usfm") but no original (AQU-991). `undefined` means not known — the
   * formats are offered as before.
   */
  activeFileHasOriginalSource?: boolean
  /** All project files — used only for project-scope USFM zip. */
  projectFiles: { id: string; name: string; type: string }[]
  /**
   * The subtitle files the project report walks, each paired with its hidden
   * audio-cue sibling and what that sibling's import recorded about drift.
   *
   * A separate prop rather than a richer `projectFiles`: that one is a plain
   * id/name/type list used by half the dialog and by a dozen tests, and this is
   * the only export that needs to know siblings exist.
   */
  reportFiles?: { id: string; name: string; siblingId?: string | null; timebase?: { fromFps?: string; toFps?: string; scale: number } | null }[]
  /** What has been settled in the character check drawer. The project report
   *  reads these; the corrected sheets no longer need them — a resolution has
   *  already written its winner onto the cells themselves. */
  characterResolutions?: Record<string, CharacterResolution>
  /**
   * The audio-cue sibling's file name, when this file has one.
   *
   * Its ABSENCE is the load-bearing part. `audioCells` falls back to the
   * active file's own cells when there is no sibling, so an "audio VTT" choice
   * offered without checking this would silently re-export the subtitles under
   * a different name. Presence is what says the two files are really two.
   */
  audioSiblingName?: string | null
  /**
   * COMEANDSEE batch 2 (D9, board 83): what the open file delivers. A file
   * that delivers Audio opens on its Audio card; a first-ever opening opens
   * on the card of what the file delivers. Absent: today's opening.
   */
  delivers?: "text" | "audio" | "text_and_audio" | null
  /**
   * Who is looking. The dialog remembers its last selection per project AND
   * per user (Sam, 2026-08-20), so two people sharing a machine do not
   * inherit each other's last click.
   */
  currentUsername?: string
  sourceLanguage?: string
  targetLanguage?: string
  /** Storage lane for the active target. Distinct from its display language. */
  targetLang?: string
  /** AQU-2539: the active target's BCP 47 code ("fr-FR"), when one is known.
   *  The Word export sets it as the proofing language and applies French
   *  spacing for French. `targetLanguage` above is freeform ("French"). */
  targetLanguageCode?: string | null
  /** Project TTS settings including cast assignments and voice library.
   *  Required for "audio-by-character" export; safe to omit for other formats. */
  ttsSettings?: ProjectTtsSettings
  /**
   * AQU-2488 (Sam, Nov 9): the file's own Timing choice. An export is what
   * Play plays, so every audio export is written in it (E2). Absent reads as
   * Follows source, the default a file starts on.
   */
  timingMode?: AudioTimingMode
  /**
   * AQU-2488 (Sam, Nov 9): the linked film's length, in seconds, when the
   * file has one. Following its source, the file's clock is the film's, so a
   * Mix and its Stems run the film's full length, not to the last line.
   * AQU-2488 (second review, Nov 9): the length the file stores
   * (`uploadedFilmLengthSec`), never the film player's; null when it stores
   * none (a film linked from the web).
   */
  filmLengthSec?: number | null
  /** AQU-2488 (second review, Nov 9): the file has a film linked, whether or
   *  not its length is known. */
  filmLinked?: boolean
  getToken: (fileId: string) => Promise<string | null>
  /** Organization identifier used for internal/beta rollout allowlists. */
  orgId?: string
  /** Builds a repaired IDML copy of the file being exported. The original file is not modified. */
  onRepairIdmlCopy?: (args: {
    fileId: string
    fileName: string
    onProgress?: (label: string) => void
  }) => Promise<{ name: string; unmatched: number }>
  /**
   * Places the file's translations into its IDML style runs — the pass a
   * re-import runs (`alignReimportedIdmlFile`). Offered when an InDesign export
   * stops on translations that are not in the runs yet: a file a source link
   * mirrored before it carried the IDML contract was translated as plain text.
   */
  onPlaceIdmlTranslations?: (args: {
    fileId: string
    fileName: string
    onProgress?: (done: number, total: number) => void
  }) => Promise<{
    /** Validated lines placed as markup only: still validated. */
    keptValidated: number
    /** Lines saved as commits: drafts to check. */
    drafts: number
    /** Lines left for the editor's Align styles action. */
    manual: number
  }>
  /**
   * `onPlaceIdmlTranslations` will keep validated lines validated (a project
   * lead, on the default lane). False: every placed line becomes a draft, and
   * the dialog says so before the button is pressed.
   */
  idmlPlacementKeepsValidation?: boolean
  /**
   * AQU-654: count of outstanding (non-waived) LQA/validation "health"
   * infractions on the active file. Export NEVER hard-blocks on these — the
   * only export gate is org policy (`canExport`). When there are outstanding
   * infractions we surface a calm, non-blocking note so users understand the
   * flags won't stop the download (the reported bug was users believing these
   * "HTML/validation health errors" blocked export). Defaults to 0.
   */
  outstandingInfractionCount?: number
  /** Lines of the active file with no translation at all (the "Empty
   *  translation" check), said apart from the other flags. Defaults to 0. */
  untranslatedLineCount?: number
  /**
   * AQU-965: the project's required number of audio validators
   * (`readValidationCountAudio`) — the same number the line's audio check
   * compares against, so the dialog's count of unvalidated lines and the
   * gutter's ticks answer one question. Defaults to 1, the floor every audio
   * surface already applies.
   */
  audioValidationRequirement?: number
  /**
   * Take the viewer to one line that has no validated take.
   *
   * On a dubbing file this is a HEARD LINE in the audio-cue sibling, where the
   * recordings live — so the handler seats it on the timeline as well as
   * trying the dialogue table. Absent, the count is still shown and simply
   * does not offer the jump.
   */
  onJumpToAudioLine?: (cellId: string) => void
}

/** AQU-2073: how many line pills the unvalidated-audio note shows before "+N more". */
const UNVALIDATED_LINE_PILLS_SHOWN = 8

const EMPTY_EXPORT_CELLS: CellData[] = []

function profileIdFromCells(cells: readonly CellData[]): string | null {
  for (const cell of cells) {
    const metadata = cell.metadata
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) continue
    const profileId = (metadata as { aquillaImport?: { profileId?: unknown } }).aquillaImport?.profileId
    if (typeof profileId === "string" && profileId.length > 0) return profileId
  }
  return null
}

/**
 * AQU-2437: the primary "Download <name>.<ext>" button carries the file name,
 * which can run to sixty characters. The shared button style forbids wrapping
 * (`whitespace-nowrap`), so a long name made the button wider than its card
 * and handed the dialog body a horizontal scrollbar. The label wraps on its
 * own and the button grows taller instead: `py-1.75` keeps a one-line label at
 * the same 36px as `size="lg"`, and `items-start` + `mt-0.5` on the icon keep
 * it on the first line rather than floating between two.
 */
const WRAPPING_DOWNLOAD_BUTTON = "h-auto w-full items-start justify-center py-1.75"
/** `wrap-anywhere`, so a name with no spaces still breaks instead of overflowing. */
const WRAPPING_DOWNLOAD_LABEL = "min-w-0 whitespace-normal wrap-anywhere"

/**
 * AQU-2488 / AQU-2489 (review, Nov 9): an audio export refused by its file
 * format, in plain words. Matched by name and code rather than by class, so
 * the format module stays out of this dialog's bundle until an export runs.
 */
/** A reason the format module gives for a format it cannot write. */
function isCannotWriteReason(reason: string | undefined): reason is CannotWriteReason {
  return reason === "no-audio-encoder" || reason === "no-aac-encoder" || reason === "no-webassembly"
    || reason === "webassembly-blocked" || reason === "encoder-unavailable"
}

function audioFormatRefusal(e: unknown, t: ReturnType<typeof useT>, locale: string): string | null {
  if (!e || typeof e !== "object") return null
  const err = e as { name?: string; code?: string; seconds?: number; maxSeconds?: number; formatName?: string; shortName?: string; reason?: string }
  const hours = (s: number) => formatNumber(s / 3600, locale, { maximumFractionDigits: 1 })
  if (err.name === "ExportTooLongError" && err.seconds != null && err.maxSeconds != null) {
    return t("importExport.status.audioTooLong", { hours: hours(err.seconds), maxHours: hours(err.maxSeconds), format: err.formatName ?? "" })
  }
  if (err.name !== "AudioFormatError") return null
  switch (err.code) {
    // AQU-2488 / AQU-2489 (Nov 9, sam/export-formats merged): the MP3
    // encoder's own refusals — its file could not be loaded (offline), or a
    // policy forbids it to run — in the plain sentence for the reason.
    case "cannot-load":
      return t(CANNOT_WRITE_KEYS[isCannotWriteReason(err.reason) ? err.reason : "encoder-unavailable"])
    // AQU-2488 / AQU-2489 (second review, Nov 9): the format's own short
    // name (`audioFileType`), never "M4A" for whatever could not be written.
    case "cannot-write":
      if (err.reason === "encoder-unavailable" || err.reason === "webassembly-blocked" || err.reason === "no-webassembly") {
        return t(CANNOT_WRITE_KEYS[err.reason])
      }
      return t("importExport.status.audioCannotWrite", { format: err.shortName ?? err.formatName ?? "" })
    case "write-failed":
      return t("importExport.status.audioWriteFailed")
    case "encode-failed":
      return t("importExport.status.audioEncodeFailed")
    default:
      return null
  }
}

function idmlBlob(bytes: Uint8Array, type: string): Blob {
  return new Blob(
    [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
    { type },
  )
}

function LazyPartnerIdmlExportPanel({
  option,
  ...props
}: { option: PartnerIdmlExportOption } & PartnerIdmlExportPanelProps) {
  const [Panel, setPanel] = useState<ComponentType<PartnerIdmlExportPanelProps> | null>(null)
  useEffect(() => {
    let live = true
    void option.panel().then((mod) => {
      if (live) setPanel(() => mod.default)
    })
    return () => {
      live = false
    }
  }, [option])
  if (!Panel) return null
  return <Panel {...props} />
}

export function ExportDialog({
  open,
  onOpenChange,
  canExport = true,
  cells,
  audioCells,
  resolveCharacterName,
  timelineTracks,
  projectId,
  projectName,
  activeFileId,
  activeFileName,
  activeFileType = null,
  activeFileHasOriginalSource,
  projectFiles,
  reportFiles,
  characterResolutions,
  audioSiblingName,
  delivers = null,
  currentUsername = "local",
  sourceLanguage = "und",
  targetLanguage = "und",
  targetLang = "",
  targetLanguageCode = null,
  ttsSettings,
  timingMode,
  filmLengthSec,
  filmLinked = false,
  getToken,
  orgId,
  onRepairIdmlCopy,
  onPlaceIdmlTranslations,
  idmlPlacementKeepsValidation = false,
  outstandingInfractionCount = 0,
  untranslatedLineCount = 0,
  audioValidationRequirement = 1,
  onJumpToAudioLine,
}: ExportDialogProps) {
  const analytics = useAccountAnalytics()
  const downloadBlob = useCallback((blob: Blob, filename: string) => downloadExportBlob(blob, filename, analytics), [analytics])
  const { locale } = useI18n()
  const t = useT()
  const fmt = useFormat()
  // The file's own format is the default export — "give me my file back".
  // Types without a 1:1 native exporter (ebible, obs, audio, video, sdbh, …)
  // have no primary download; the format list opens instead.
  // AQU-2211: a round-trip format needs the original upload. When the server
  // says this file has none (a file migrated from Codex), there is no primary
  // download either, and the format list opens instead.
  const roundTripAvailable = activeFileHasOriginalSource !== false
  // AQU-2551: Word is offered one way or the other: into the uploaded .docx
  // when there is one, else as a new document from the lines.
  const roundTripWord = activeFileType === "docx" && roundTripAvailable
  const nativeFormatCandidate = activeFileType ? NATIVE_EXPORT_BY_FILE_TYPE[activeFileType] ?? null : null
  const nativeFormatId =
    nativeFormatCandidate && ROUND_TRIP_EXPORT_FORMATS.has(nativeFormatCandidate) && !roundTripAvailable
      ? null
      : nativeFormatCandidate
  const effectiveIdmlCopy = idmlOrgEligible(orgId, import.meta.env)
    ? CURRENT_IDML_FORMAT_COPY
    : idmlFormatCopy({})
  const formatOptions = useMemo(() => BASE_FORMAT_OPTIONS.map((option) => (
    option.id === "idml"
      ? { ...option, labelKey: effectiveIdmlCopy.label, descriptionKey: effectiveIdmlCopy.description }
      : option
  )), [effectiveIdmlCopy.description, effectiveIdmlCopy.label])
  const nativeOption = nativeFormatId ? formatOptions.find((f) => f.id === nativeFormatId)! : null

  /**
   * AQU-1068 (2026-09-09): what a native round-trip export does with content
   * added or removed in the app, in this file, in plain words.
   *
   * Sam reversed August's decision: an added cell is ALWAYS content the client's
   * file is missing, so USFM, Word and PowerPoint now carry it. This replaced a
   * WARNING that said the opposite — and that warning was wrong twice over, so
   * the scoping below is part of the fix rather than cosmetic:
   *
   *   - It fired for every type in NATIVE_EXPORT_BY_FILE_TYPE, which includes
   *     md, txt, xliff, tmx, csv and tsv. Those render from scratch and have
   *     always included added lines (exporters/added-lines.test.ts pins it), so
   *     the warning was false on six of the ten types it reached.
   *   - InDesign cannot take an added or removed cell AT ALL — the editor
   *     refuses the actions on every IDML row — so "won't be included" described
   *     a situation that cannot arise.
   *
   * Null means say nothing: either the file has no added or removed content, or
   * the format re-renders and simply carries everything.
   */
  const structuralNote = useMemo(() => {
    if (!open || !nativeFormatId) return null
    // Word and PowerPoint place content by a per-paragraph locator recorded at
    // import. A file imported before that existed is matched BY POSITION, where
    // an inserted or dropped paragraph shifts every later one onto the wrong
    // text — so those files carry neither, and should say so.
    if (nativeFormatId === "docx" || nativeFormatId === "pptx") {
      if (!hasPackageLocators(cells)) return "importExport.dialog.structuralNoteLegacy" as const
      return nativeFormatId === "docx"
        ? ("importExport.dialog.structuralNoteDocx" as const)
        : ("importExport.dialog.structuralNotePptx" as const)
    }
    if (nativeFormatId === "usfm") return "importExport.dialog.structuralNoteUsfm" as const
    // IDML, and sdbh-xml, which addresses by LEXID and has the same problem.
    if (nativeFormatId === "idml" || nativeFormatId === "sdbh-xml") {
      return "importExport.dialog.structuralNoteUnplaceable" as const
    }
    return null
  }, [open, nativeFormatId, cells])

  /**
   * AQU-1423: what this native export does with cells PARKED here ("Hide cell",
   * AQU-1422), in plain words, and only on a file that actually has some.
   *
   * A second line rather than a rewrite of the four `structuralNote` strings
   * above, for two reasons. Added and removed content is a property of the
   * FILE's history and those notes show whenever the format is native; hiding is
   * reversible and current, so a file with nothing parked should say nothing
   * about it. And the two answers diverge: every format that can drop content
   * drops a hidden cell, but IDML cannot, and that difference is exactly what a
   * person about to hand the file to a typesetter needs told.
   *
   * Null on a rendered format (md, txt, csv, …) — those build the file from the
   * cell list, which no longer contains the hidden cell at all, so there is
   * nothing surprising to explain.
   */
  const hiddenNote = useMemo(() => {
    if (!open || !nativeFormatId) return null
    if (!hasHiddenCells(cells)) return null
    // No locators means no paragraph can be placed OR dropped, so a hidden cell
    // keeps the client's words here as well — the same answer IDML gives, for a
    // different reason, and the legacy note above already explains why.
    if ((nativeFormatId === "docx" || nativeFormatId === "pptx") && !hasPackageLocators(cells)) {
      return "importExport.dialog.hiddenNoteKeepsOriginal" as const
    }
    if (nativeFormatId === "docx" || nativeFormatId === "pptx" || nativeFormatId === "usfm") {
      return "importExport.dialog.hiddenNoteDropped" as const
    }
    // IDML, and sdbh-xml: their engines refuse structural change by design.
    if (nativeFormatId === "idml" || nativeFormatId === "sdbh-xml") {
      return "importExport.dialog.hiddenNoteKeepsOriginal" as const
    }
    return null
  }, [open, nativeFormatId, cells])

  const [format, setFormat] = useState<ExportFormat>(nativeFormatId ?? "tsv")
  const [scope, setScope] = useState<ExportScope>("file")
  const [advancedOpen, setAdvancedOpen] = useState(false)
  // "Export to another format" section — collapsed when the primary download
  // covers the common case, open when there is no native format to offer.
  // Only used on NON-dubbing files; a dubbing file's three sections share
  // `openSection` below.
  const [formatsOpen, setFormatsOpen] = useState(nativeFormatId == null)

  /**
   * Which of a dubbing file's three sections is open — and, because they share
   * ONE piece of state, the whole of the accordion behaviour. Opening any
   * section is the same act as closing the other two (Sam, 2026-08-20).
   *
   * Null is all-collapsed, which is what a first-ever open looks like.
   */
  const [openSection, setOpenSection] = useState<ExportSection | null>(null)
  /** Which file the subtitle section exports: this one, or the audio cues that
   *  were imported beside it. */
  const [subtitleTarget, setSubtitleTarget] = useState<SubtitleTarget>("subtitle")

  // The restore effect below writes all four of these, so they are declared
  // ahead of it — a setter used above its own `useState` is stale by the time it
  // fires (react-hooks/immutability).
  //
  // Two shapes of subtitle file codex-editor offers as separate formats
  // (2026-08-18). Both default off: the file this produces untouched is the
  // one it has always produced.
  const [vttCueSplitting, setVttCueSplitting] = useState(false)
  const [vttExcludeLabels, setVttExcludeLabels] = useState(false)
  /** Source above target in every cue — a review artifact, played against the
   *  picture to check the translation line by line. */
  const [vttIncludeSource, setVttIncludeSource] = useState(false)
  /** Chapter stitch only. Off keeps each chapter file to its verses. */
  const [includeChapterHeadings, setIncludeChapterHeadings] = useState(false)
  /** AQU-1575, Audio by line only: copy each take as stored, or write every
   *  take as 16-bit / 48 kHz / mono WAV for a broadcast deliverable. */
  const [lineAudioFormat, setLineAudioFormat] = useState<ExportDialogMemory["lineAudioFormat"]>("original")
  // Sam, question 93: mono loudness as heard (default) or as a meter reads it.
  const [monoLoudness, setMonoLoudness] = useState<ExportDialogMemory["monoLoudness"]>("heard")
  // AQU-2489 (Sam, Nov 9, q13 and q22): the joined audio exports' file format.
  const [audioFormat, setAudioFormat] = useState<string>(DEFAULT_EXPORT_AUDIO_FORMAT)
  // The saved id, resolved once against what this browser can write: the
  // menus show it and every audio export writes it, so a remembered M4A this
  // browser cannot write (or an id no longer offered) is today's WAV in both.
  // The memory keeps the saved id until the person changes it.
  const offeredFormats = useOfferedAudioFormats(open)
  const exportAudioFormat = shownAudioFormat(offeredFormats, audioFormat).id
  const [episodeLayout, setEpisodeLayout] = useState<ExportDialogMemory["episodeLayout"]>("timed")
  // AQU-2811: the last full-episode preview, as an object URL. Dropped (and
  // revoked) on close and when the layout changes, so what plays is never an
  // older build than the settings on screen.
  const [episodePreviewUrl, setEpisodePreviewUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!episodePreviewUrl) return
    return () => URL.revokeObjectURL(episodePreviewUrl)
  }, [episodePreviewUrl])
  useEffect(() => {
    if (!open) setEpisodePreviewUrl(null)
  }, [open])

  /** Which audio deliverable the Audio card will produce. Mix tracks, a review
   *  folder, and a chapter stitch share a card and a button rather than
   *  competing as separate entries in the format list. */
  const [audioMode, setAudioMode] = useState<AudioMode>("audio-by-character")

  // Re-derive defaults when the dialog opens on a (possibly different) file.
  //
  // Seeded FALSE rather than with `open`, so a dialog that mounts already open
  // counts as having just opened. Seeded with `open` it would skip its own
  // first opening entirely — invisible today, because the workspace keeps this
  // mounted from the start and merely toggles the prop, but it would silently
  // disable both the format reset and the remembered selection the moment
  // anyone wrapped it in `{isOpen && …}`.
  const prevOpenRef = useRef(false)
  /** Set once this opening has restored, so the save effect below cannot run
   *  before it. See there for what goes wrong without it. */
  const isDubbingFile = isSubtitleImportFile({ type: activeFileType })
  /** COMEANDSEE batch 2 (D10, board 83 B): the other subtitle format, as a
   *  card of its own under the file's own one (SRT under VTT, VTT under SRT). */
  const siblingSubtitleFormat: "vtt" | "srt" | null =
    isDubbingFile && (nativeFormatId === "vtt" || nativeFormatId === "srt") ? (nativeFormatId === "vtt" ? "srt" : "vtt") : null
  /** Every dubbing file has its Audio card, a Subtitles file with a Dub
   *  included: it delivers what it is set up to deliver (q247). */
  const showsAudioCard = true
  const restoredRef = useRef(false)
  useEffect(() => {
    if (!open) restoredRef.current = false
    if (open && !prevOpenRef.current) {
      setFormat(nativeFormatId ?? "tsv")
      setFormatsOpen(nativeFormatId == null)
      // WHAT THIS USER LAST DID IN THIS PROJECT. Restored on open rather than
      // on mount: the dialog stays mounted between openings, so mount-time
      // restoration would only ever run once per session and the second
      // opening would show stale state.
      const remembered = readExportMemory(currentUsername, projectId)
      // FIRST-EVER OPEN defaults the native-format section open, because the
      // primary "Download <name>.<ext>" button lives inside it and a dialog
      // showing nothing buried the one-click journey (caught by the
      // subtitle-voice-roundtrip e2e). This supersedes the earlier
      // "resting state is all-collapsed" rule for the first open ONLY — the
      // one-section-at-a-time rule and the per-user memory are untouched, and
      // a user who deliberately collapses everything is remembered as such,
      // which is why "no memory yet" and "remembered null" are distinguished.
      const firstEverOpen = !hasExportMemory(currentUsername, projectId)
      // COMEANDSEE batch 2 (D9, board 83): a file that delivers Audio opens
      // on its Audio card (the Dub); a first-ever opening opens on the card of
      // what the file delivers. One rule for every file.
      setOpenSection(
        isDubbingFile && delivers === "audio"
          ? "audio"
          : firstEverOpen && isDubbingFile && nativeFormatId != null
            ? "subtitle"
            : remembered.section,
      )
      // …and, nothing chosen yet, a timed file that delivers Audio exports the
      // Full episode: one file that lines up with the film (board 83 A).
      // Every other file keeps By character, the default it has always had
      // (review, Dec 7: only a subtitle-type file, which offers Full episode).
      setAudioMode(
        firstEverOpen && isDubbingFile && delivers === "audio" && cells.some((c) => c.startTime != null)
          ? "audio-episode"
          : remembered.audioMode,
      )
      setSubtitleTarget(remembered.subtitleTarget)
      setVttCueSplitting(remembered.cueSplitting)
      setVttExcludeLabels(remembered.excludeLabels)
      setVttIncludeSource(remembered.includeSource)
      setIncludeChapterHeadings(remembered.includeChapterHeadings)
      setLineAudioFormat(remembered.lineAudioFormat)
      setMonoLoudness(remembered.monoLoudness)
      setAudioFormat(remembered.audioFormat)
      setEpisodeLayout(remembered.episodeLayout)
      // The remembered format is checked against what is actually on offer —
      // ids come and go with the file type and the build, and selecting one
      // that is no longer listed would leave the radio group with no selection
      // and the Export button acting on a format nobody can see.
      // Round-trip ids (idml, docx, …) are in the catalog for every file, but
      // the fold only lists the one this file was imported as. Remembering
      // InDesign from another file in the project must not make Export read a
      // Word package as an IDML archive.
      // AQU-2551: and the two Word choices swap with the file, so a remembered
      // one is only restored where it is the one this file offers.
      // AQU-2680: the PDF goes with "New Word document".
      const otherWord = roundTripWord ? ["docx-lines", "pdf"] : ["docx"]
      const rememberedFormat = remembered.foldFormat
      const roundTripOnly = rememberedFormat === "usfm" || rememberedFormat === "docx"
        || rememberedFormat === "pptx" || rememberedFormat === "idml" || rememberedFormat === "json"
      const rememberedIsOffered = !!rememberedFormat
        && !otherWord.includes(rememberedFormat)
        && BASE_FORMAT_OPTIONS.some((f) => f.id === rememberedFormat)
        && !(roundTripOnly && (rememberedFormat !== activeFileType || !roundTripAvailable))
      if (rememberedIsOffered) {
        setFormat(rememberedFormat as ExportFormat)
      }
      restoredRef.current = true
    }
    prevOpenRef.current = open
  }, [open, nativeFormatId, currentUsername, projectId, isDubbingFile, roundTripWord, activeFileType, roundTripAvailable, showsAudioCard, delivers, cells])
  const [dumpIncludeRefs, setDumpIncludeRefs] = useState(false)

  // AQU-437: Filename control state. Default changes with scope/format.
  // The base name is editable; timestamp and language tag are optional suffixes.
  const defaultBaseName = (activeFileName ?? "export").replace(/\.[^.]+$/, "")
  const [customBaseName, setCustomBaseName] = useState<string>(defaultBaseName)
  const [appendTimestamp, setAppendTimestamp] = useState(false)
  const [appendLangTag, setAppendLangTag] = useState(false)
  /** The live export toast, so the catch-all below can turn a spinner that
   *  will never finish into the error it actually was. */
  const exportToastRef = useRef<string | null>(null)
  // The full-episode export is the one that writes hundreds of megabytes over
  // several minutes, so it asks first, and can be stopped once it is running.
  const [episodeConfirmOpen, setEpisodeConfirmOpen] = useState(false)
  // AQU-2838 (slow machines): audio by line too big for this device to hold
  // at once: its estimated size and how many parts it would come out in.
  const [lineSplitOffer, setLineSplitOffer] = useState<{ bytes: number; parts: number } | null>(null)
  const [episodeRunning, setEpisodeRunning] = useState(false)
  const exportAbortRef = useRef<AbortController | null>(null)

  // Keep the base name in sync when the active file changes (e.g. dialog reopened on a new file).
  useEffect(() => {
    setCustomBaseName((activeFileName ?? "export").replace(/\.[^.]+$/, ""))
  }, [activeFileName])

  // Keep the format in sync when the active file changes: the dialog stays
  // mounted across file switches, so the mount-time initializer above goes
  // stale — a leftover "usfm"/"docx" selection is filtered out of the radio
  // list (nothing appears selected) yet still drives handleExport down the
  // wrong side-car path for the new file.
  useEffect(() => {
    setFormat(nativeFormatId ?? "tsv")
  }, [activeFileId, nativeFormatId])

  const activeProfileId = useMemo(() => (open ? profileIdFromCells(cells) : null), [open, cells])
  const idmlExportOptions = useMemo(
    () => partnerIdmlExportOptionsFor(activeProfileId),
    [activeProfileId],
  )
  const [idmlTransform, setIdmlTransform] = useState<PartnerIdmlExportTransform | null>(null)
  const onIdmlTransformChange = useCallback((next: PartnerIdmlExportTransform | null) => {
    setIdmlTransform(next)
  }, [])
  const loadSourcePackage = useCallback(async () => {
    if (!activeFileId) throw new Error("Choose a file before checking Bible Swap compatibility.")
    const bytes = await fetchSourceSidecar({ projectId, fileId: activeFileId, getToken, targetLang })
    return new Uint8Array(bytes)
  }, [activeFileId, projectId, getToken, targetLang])
  const showIdmlExportOptions = idmlExportOptions.length > 0
    && (nativeFormatId === "idml" || format === "idml")

  // audio-by-character, vtt, docx, pptx, and plain-text-dump only support file scope.
  /**
   * Which array to export audio from.
   *
   * Taking the cue sibling when it merely EXISTS was not enough, twice over.
   * It reads as an empty array while it is still loading — a real state the
   * hook documents — and a nullish check happily exports that as "nothing to
   * export". And a file with no sibling at all carries its takes on its own
   * cells. So: take the one that demonstrably HAS a recording, and only fall
   * back when neither does.
   */
  // AQU-2488: the exports are handed EVERY line, hidden ones too. A hidden
  // line's takes never sound (as in Play), and because it is still counted, a
  // file's name does not change when another line is hidden.
  const audioLineCells = useMemo(() => {
    if (!open) return EMPTY_EXPORT_CELLS
    const hasTake = (list: CellData[] | undefined) =>
      list?.some((c) => {
        const id = c.selectedAudioId ?? c.selectedGeneratedVoiceAudioId
        if (id != null && Boolean(c.attachments?.[id]?.url)) return true
        // AQU-646 stage 4: AN ADDED TRACK'S TAKE COUNTS AS AUDIO.
        //
        // Reading only the default row's two slots meant a file whose
        // recordings live entirely on an added track looked take-less, so the
        // audio card offered nothing at all — and "per-line carries the new
        // tracks" would have been a promise you could not reach.
        return Object.entries(c.selectedBySlot ?? {}).some(
          ([slot, audioId]) =>
            !isDefaultTrackSlot(slot) && Boolean(c.attachments?.[audioId]?.url),
        )
      }) === true
    // AQU-1423: parked cells leave the audio deliverables too. Applied to the
    // RESULT rather than to each candidate, so the "which list has the takes"
    // decision above is unchanged — a file whose only recording hangs off a
    // hidden cell still picks the list that holds it, and then drops that one
    // segment, instead of silently falling through to a take-less list.
    if (hasTake(audioCells)) return audioCells!
    if (hasTake(cells)) return cells
    return audioCells ?? cells
  }, [open, audioCells, cells])
  /** The same lines with the hidden ones dropped: what the previews and the
   *  counts describe. */
  const audioSourceCells = useMemo(() => dropHiddenCells(audioLineCells), [audioLineCells])
  // AQU-2488 (Sam, Nov 9): what every audio export is written by — the file's
  // own Timing choice, and its audio tracks (every one that holds sound is
  // exported, layers included; mute and hide are never read).
  const exportTiming = exportTimingOf(timingMode)
  const exportTracks = useMemo(() => asHeardTracks(timelineTracks), [timelineTracks])
  // The film's length is the clock's, following the source only.
  const exportClockSec = exportTiming === "source" && filmLengthSec != null && filmLengthSec > 0 ? filmLengthSec : null
  // AQU-2488 (second review, Nov 9): …and when its length is not stored, the
  // window says the Mix and stems end at the last line, rather than differing
  // silently from what it would be. (AQU-2488, third review, Nov 10: a film
  // linked from the web stores none, and nor does an imported film whose
  // length could not be measured; the note says only that none is stored.)
  const filmLengthUnknown = exportTiming === "source" && filmLinked && exportClockSec == null

  /**
   * Is this a DUBBING file?
   *
   * Keyed on the import type alone (Sam, 2026-08-19), and deliberately not on
   * anything cleverer like "does it have a linked film or an audio-cue
   * sibling". Every subtitle file in this client's world is an episode being
   * dubbed, and a rule someone can state in one sentence beats an inference
   * that is right more often but explicable less often.
   *
   * Through the SHARED helper rather than a local `vtt || srt`, which is what
   * this was until 2026-08-20 — and which missed `sbv`, the exact omission
   * `isSubtitleImportFile` was written to stop repeating. An sbv episode now
   * gets the same three sections as its neighbours.
   *
   * What it changes: the featured area stops asking "what IS this file?" and
   * starts asking "what is this file FOR?". A dubbing project's deliverables
   * are its audio and its subtitles — not a TSV — so those get the top of the
   * dialog and everything else keeps its place in the fold.
   */
  // (`isDubbingFile` is declared above the restore effect, which needs it.)

  /** Who is in this file and what is recorded. Computed once: the Audio card
   *  reads the totals to decide whether it can export at all, and the preview
   *  list under it reads the same rows. */
  const audioPreview = useMemo(
    () => previewAudioByCharacter(audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks),
    [audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks],
  )
  // AQU-2488 (second review, Nov 9): the second voices' and the music
  // tracks' own files, which By character writes too; listed in the preview
  // after the characters, and counted with them.
  const extraStemsPreview = useMemo(
    () => previewExtraStems(audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks),
    [audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks],
  )
  /**
   * The same rows for the BY-LINE deliverable, which does not need a timeline.
   *
   * `audioPreview` counts only takes the by-character mix can place, so a line
   * with no start time is not in it. A Bible book is nothing but such lines —
   * a verse has no second it belongs at — and one preview serving both shapes
   * told a Luke with a recording on every verse that "nothing is recorded
   * yet". Here every recording counts, placed or not, so the Export button is
   * live whenever one exists; the export then says why any was left out.
   */
  /** AQU-2650 (review, Nov 19): the extra files Full episode would hold —
   *  the second voices' only, never a music or effects track. */
  const episodeExtraStemsPreview = useMemo(
    () => previewExtraStems(audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks.filter((tr) => !tr.layer)),
    [audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks],
  )
  const linePreview = useMemo(
    () =>
      previewAudioByCharacter(audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks, {
        needsTiming: false,
      }),
    [audioSourceCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks],
  )
  /** Recordings, with or without a start time, the second voices' and the
   *  music tracks' included (AQU-2488: a file recorded only on Voices 2). */
  const recordedTakes = useMemo(
    () => [...linePreview, ...extraStemsPreview].reduce((n, c) => n + c.clipCount, 0),
    [linePreview, extraStemsPreview],
  )
  const chapterPreview = useMemo(
    () => previewAudioByChapter(audioSourceCells, { includeChapterHeadings, tracks: exportTracks }),
    [audioSourceCells, includeChapterHeadings, exportTracks],
  )
  /**
   * AQU-646 stage 4: takes the preview above cannot see.
   *
   * AQU-2488 (review, Nov 9): the preview counts the main track and every
   * added VOICE track, as every export now carries them. What it cannot see
   * are takes on a music or effects track (By character and By chapter carry
   * those too) and takes on a track no longer on the timeline (no export
   * does). The export button stays live for them, and the note says which.
   */
  const addedTrackTakes = useMemo(() => {
    const voiceSlots = new Set(exportTracks.filter((tr) => !tr.layer).map((tr) => tr.slot))
    return audioSourceCells.reduce(
      (n, c) =>
        n +
        Object.entries(c.selectedBySlot ?? {}).filter(
          ([slot, audioId]) =>
            !isDefaultTrackSlot(slot) && !voiceSlots.has(slot) && Boolean(c.attachments?.[audioId]?.url),
        ).length,
      0,
    )
  }, [audioSourceCells, exportTracks])
  /** Recorded lines with no place: no time, in a file that follows its source. */
  const untimedTakes = useMemo(
    () => [...audioPreview, ...extraStemsPreview].reduce((n, c) => n + c.untimedCount, 0),
    [audioPreview, extraStemsPreview],
  )
  /**
   * Remember the selection, per project and per user.
   *
   * GUARDED ON THE RESTORE HAVING HAPPENED, not merely on `open`. Effects run
   * in declaration order within one commit, so on the opening render the
   * restore above only QUEUES its state updates — this would then run with the
   * previous opening's values still in state and write them straight back over
   * what was just read. The next render corrects it, so the end state was
   * right either way, but for one commit the stored memory held stale values,
   * and anything that read it in that window (a reload, another tab) got them.
   */
  useEffect(() => {
    if (!open || !restoredRef.current) return
    writeExportMemory(currentUsername, projectId, {
      section: openSection,
      audioMode,
      subtitleTarget,
      foldFormat: format,
      cueSplitting: vttCueSplitting,
      excludeLabels: vttExcludeLabels,
      includeSource: vttIncludeSource,
      includeChapterHeadings,
      lineAudioFormat,
      monoLoudness,
      episodeLayout,
      audioFormat,
    })
  }, [
    open,
    currentUsername,
    projectId,
    openSection,
    audioMode,
    subtitleTarget,
    format,
    vttCueSplitting,
    vttExcludeLabels,
    vttIncludeSource,
    includeChapterHeadings,
    lineAudioFormat,
    monoLoudness,
    episodeLayout,
    audioFormat,
  ])

  /**
   * Opening one section closes the others — the whole accordion, in one
   * function. `nowOpen` is what the browser has just done to a `<details>`.
   *
   * A CLOSE ONLY COUNTS FROM THE SECTION THAT IS ACTUALLY OPEN, and that
   * guard is the entire fix for a bug Sam hit on every single use
   * (2026-08-20): clicking a second section took two clicks, because the
   * first click appeared to do nothing but collapse the first section.
   *
   * One click fires TWO toggles. The browser opens the clicked section, this
   * records it — and then React closes the previously-open one by changing its
   * `open` prop, which makes the browser fire THAT section's toggle event too,
   * reporting `false`. Read naively, the second event says "a section was
   * closed" and resets everything to nothing-open, cancelling the section
   * that was just opened a microtask earlier. Ignoring a close from a section
   * we no longer consider open makes the echo harmless.
   *
   * Functional update rather than reading `openSection` directly, because
   * both events land before a re-render and the second would otherwise test
   * against a stale value.
   */
  const toggleSection = (id: ExportSection, nowOpen: boolean) =>
    setOpenSection((prev) => (nowOpen ? id : prev === id ? null : prev))

  /**
   * Does this file have a real audio-cue sibling to export?
   *
   * Both halves are needed. Without a NAME there is no second file and
   * `audioCells` is just this file's own cells wearing a different label;
   * without CELLS there is a sibling with nothing in it yet.
   */
  const hasAudioSibling = Boolean(audioSiblingName) && (audioCells?.length ?? 0) > 0
  /** What the subtitle section will actually export. Falls back to the
   *  subtitle rows whenever the audio choice is not available, so a remembered
   *  "audio" from a file that had a sibling cannot strand a file that has none. */
  const effectiveSubtitleTarget: SubtitleTarget =
    subtitleTarget === "audio" && hasAudioSibling ? "audio" : "subtitle"

  // AQU-2183: html does project scope too, through its own orchestrator (a zip
  // of book pages plus an index), not through buildProjectZip's one-entry-per-file shape.
  const fileOnlyFormats = ["audio-by-character", "audio-episode", "audio-by-line", "audio-chapter", "character-sheets", "vtt", "docx", "docx-lines", "pdf", "pptx", "idml", "json", "plain-text-dump"] as const
  const isFileOnlyFormat = fileOnlyFormats.includes(format as typeof fileOnlyFormats[number])
  // SDBH XML reinjection spans every lexicon file — inherently project scope.
  // The report describes a PROJECT: name consistency only means anything across
  // episodes, since MARY in one and MARY MAGDALENE in the next is invisible
  // inside either file.
  const isProjectOnlyFormat = format === "sdbh-xml" || format === "project-report"
  const effectiveScope: ExportScope = isProjectOnlyFormat ? "project" : isFileOnlyFormat ? "file" : scope

  /**
   * AQU-465: the formats a chapter can be sliced out of.
   *
   * Exactly the formats built from the in-memory cell array (the `filteredCells`
   * branch of handleExport). The package round-trip formats are deliberately
   * absent: DOCX/PPTX/IDML/JSON reinject translations into the ORIGINAL
   * document, so there is no cell array to filter, and handing back a
   * one-chapter .docx would mean rebuilding the document rather than exporting
   * it. Those stay whole-file.
   *
   * USFM is not in this list and is sliceable all the same (AQU-2561): its
   * original is plain text, so the worker cuts the chapter out of it. That is
   * a different mechanism with its own condition — see `canScopeToChapter`.
   */
  const chapterScopeFormats = ["txt", "md", "html", "docx-lines", "pdf", "tsv", "csv", "xlf", "tmx", "vtt", "srt", "plain-text-dump", "metadata-csv"] as const
  const supportsChapterScope = (fmt: ExportFormat): boolean =>
    (chapterScopeFormats as readonly string[]).includes(fmt)

  // SDBH XML export needs the original MARBLE edition as the skeleton.
  const [sdbhSkeleton, setSdbhSkeleton] = useState<File | null>(null)
  const hasSdbhFiles = projectFiles.some((f) => f.type === "sdbh")

  /** AQU-2182/AQU-2210: the Web page lays out one Bible book — the same rule
   *  that offers the Bible document layout and its reading preview. */
  const offersHtmlPage = useMemo(() => isBibleBookFile(activeFileType, cells), [activeFileType, cells])

  /**
   * What the fold offers, in what order.
   *
   * For a dubbing file the two audio exports and the subtitle round-trip are
   * FEATURED above, so they come out of this list — offering them twice invites
   * the two copies to drift, and the fold is meant to read as "everything
   * else". What is left is reordered so the things this workflow reaches for
   * come first: the other subtitle format, the corrected character sheets, the
   * metadata sheet, then the project report. Every other project is untouched
   * and keeps the original order.
   */
  const hasTimedCells = useMemo(() => open && cells.some((c) => c.startTime != null), [open, cells])
  const foldFormats = useMemo(() => {
    const visible = formatOptions.filter((f) => {
      // AQU-2211: the round-trip formats also need the file's original upload.
      if (f.id === "usfm") return activeFileType === "usfm" && roundTripAvailable
      if (f.id === "docx") return roundTripWord // AQU-233: only for docx imports
      if (f.id === "docx-lines" || f.id === "pdf") return !roundTripWord // AQU-2551, AQU-2680: where the round trip is not
      if (f.id === "pptx") return activeFileType === "pptx" && roundTripAvailable // AQU-152a: only for pptx imports
      if (f.id === "idml") return activeFileType === "idml" && roundTripAvailable // only for idml imports
      if (f.id === "json") return activeFileType === "json" && roundTripAvailable // AQU-525: only for json imports
      if (f.id === "html") return offersHtmlPage // AQU-2182/AQU-2210: a Bible book only
      if (f.id === "sdbh-xml") return hasSdbhFiles // SDBH round-trip: only for lexicon projects
      if (f.id === "plain-text-dump") return false // shown in Advanced section only
      // Lines are placed by their timestamps, so a file with none (a Bible
      // book) has nothing this could write.
      if (f.id === "audio-episode") return hasTimedCells
      return true
    })
    if (!isDubbingFile) return visible
    const featured = new Set<string>(["audio-by-character", "audio-episode", "audio-by-line", "audio-chapter", nativeFormatId ?? "", siblingSubtitleFormat ?? ""])
    const rest = visible.filter((f) => !featured.has(f.id))
    // The sibling subtitle format leads: a file imported as VTT features VTT
    // and offers SRT here, and the other way round.
    const first: string[] = [
      "character-sheets",
      "metadata-csv",
      "project-report",
    ]
    const rank = (id: string) => {
      const at = first.indexOf(id)
      return at === -1 ? first.length : at
    }
    return [...rest].sort((a, b) => rank(a.id) - rank(b.id))
  }, [activeFileType, formatOptions, hasSdbhFiles, hasTimedCells, isDubbingFile, nativeFormatId, offersHtmlPage, roundTripAvailable, roundTripWord, siblingSubtitleFormat])


  // A selected format can also vanish without a file switch (sdbh-xml is
  // offered per-project, not per-file) — fall back to the always-visible tsv.
  useEffect(() => {
    if (format === "sdbh-xml" && !hasSdbhFiles) setFormat("tsv")
  }, [format, hasSdbhFiles])

  // The fold format is remembered per project. A choice that this file does
  // not offer — a Web page remembered from Ruth, or InDesign remembered from
  // another file — must not stay selected unseen, where the footer Export
  // button would still run it.
  useEffect(() => {
    const roundTripOnly = format === "usfm" || format === "docx" || format === "pptx"
      || format === "idml" || format === "json"
    const hiddenRoundTrip = roundTripOnly && (format !== activeFileType || !roundTripAvailable)
    if (hiddenRoundTrip || (format === "html" && !offersHtmlPage)) {
      setFormat(nativeFormatId ?? "tsv")
    }
  }, [format, activeFileType, roundTripAvailable, offersHtmlPage, nativeFormatId])

  // Reset scope to "file" when switching to a file-only format.
  useEffect(() => {
    if (isFileOnlyFormat && scope === "project") {
      setScope("file")
    }
  }, [isFileOnlyFormat, scope])
  const [status, setStatus] = useState<
    | { kind: "idle" }
    | { kind: "busy"; msg: string }
    | { kind: "error"; msg: string }
    | { kind: "ok"; msg: string }
    | { kind: "ok-lossy"; msg: string; lossyVerseCount: number }
  >({ kind: "idle" })
  // AQU-2680 browser pass: the status sits at the foot of a long, scrolling
  // dialog, so whenever it is set it is brought into view, before the page
  // paints (the PDF's print window opens right after). Progress ticks of a
  // busy status don't scroll again, so a long export doesn't fight the person.
  const statusRef = useRef<HTMLDivElement>(null)
  const statusScrollKey = status.kind === "busy" ? status.kind : `${status.kind}:${"msg" in status ? status.msg : ""}`
  useLayoutEffect(() => {
    statusRef.current?.scrollIntoView?.({ block: "nearest" })
  }, [statusScrollKey])
  // Inline-style fidelity report for the last export (parity run: users must
  // see when formatting could not be carried into edited translations).
  const [fidelityWarnings, setFidelityWarnings] = useState<ExportFidelityWarning[]>([])
  const [idmlRecovery, setIdmlRecovery] = useState<{
    bytes: ArrayBuffer
    downloadName: string
  } | null>(null)
  const [repairingCopy, setRepairingCopy] = useState(false)
  // AQU-2680 re-check finding 3: what the PDF export printed, so the Word
  // file of the same lines is one click away beside the print message. Some
  // apps' built-in browsers (Gmail, Slack, X, LinkedIn, Telegram on iPhone)
  // have no print and don't say so; this is their way out.
  const [pdfWordFallback, setPdfWordFallback] = useState<{ cells: CellData[]; name: string } | null>(null)
  // Translations the failed InDesign export found outside the file's style
  // runs. Non-zero offers the placement beside the error.
  const [idmlUnplacedCount, setIdmlUnplacedCount] = useState(0)
  const [placingTranslations, setPlacingTranslations] = useState(false)

  const placeTranslations = async () => {
    if (!activeFileId || !activeFileName || !onPlaceIdmlTranslations || placingTranslations) return
    const fileName = activeFileName
    setPlacingTranslations(true)
    setStatus({ kind: "busy", msg: t("importExport.dialog.placingIdmlTranslations", { fileName }) })
    try {
      const result = await onPlaceIdmlTranslations({
        fileId: activeFileId,
        fileName,
        onProgress: (done, total) => setStatus({
          kind: "busy",
          msg: t("importExport.upload.aligningIdmlStyles", {
            fileName,
            count: fmt.count(done),
            total: fmt.count(total),
          }),
        }),
      })
      setIdmlRecovery(null)
      setIdmlUnplacedCount(0)
      setStatus({
        kind: "ok",
        msg: result.manual > 0
          ? t("importExport.dialog.placedIdmlTranslationsManual", { fileName, count: result.manual })
          : result.drafts === 0
            ? t("importExport.dialog.placedIdmlTranslationsKept", { fileName, count: result.keptValidated })
            : result.keptValidated === 0
              ? t("importExport.dialog.placedIdmlTranslations", { fileName, count: result.drafts })
              : t("importExport.dialog.placedIdmlTranslationsMixed", {
                  fileName,
                  kept: fmt.count(result.keptValidated),
                  drafts: fmt.count(result.drafts),
                }),
      })
    } catch (error) {
      setStatus({
        kind: "error",
        msg: t("importExport.dialog.placeIdmlTranslationsFailed", {
          fileName,
          message: errorText(error),
        }),
      })
    } finally {
      setPlacingTranslations(false)
    }
  }

  const repairCopy = async () => {
    if (!activeFileId || !activeFileName || !onRepairIdmlCopy || repairingCopy) return
    setRepairingCopy(true)
    setStatus({
      kind: "busy",
      msg: t("importExport.dialog.repairingIdmlCopy", { fileName: activeFileName }),
    })
    try {
      const result = await onRepairIdmlCopy({
        fileId: activeFileId,
        fileName: activeFileName,
        onProgress: (label) => setStatus({ kind: "busy", msg: label }),
      })
      setStatus({
        kind: "ok",
        msg: result.unmatched > 0
          ? t("importExport.dialog.repairIdmlCopyDoneUnmatched", {
              fileName: result.name,
              count: result.unmatched,
            })
          : t("importExport.dialog.repairIdmlCopyDone", { fileName: result.name }),
      })
    } catch (error) {
      setStatus({
        kind: "error",
        msg: errorText(error, t("importExport.dialog.repairIdmlCopyNeedsOriginal")),
      })
    } finally {
      setRepairingCopy(false)
    }
  }

  const selectedFormat = formatOptions.find((f) => f.id === format)!
  const isLossy = selectedFormat.lossy

  // AQU-439: Voice filter — collect distinct voice names from metadata.cast_name.
  // Only appears when at least one cell has a cast assignment.
  const [voiceFilter, setVoiceFilter] = useState<string>("") // "" = All voices

  /**
   * AQU-1148: which cells may contribute a translation to this export.
   *
   * Deliberately NOT remembered across opens (unlike the format/scope prefs in
   * `export-dialog-memory`): "validated only" is a claim about the file leaving
   * the app, and a remembered one silently narrows a later export somebody else
   * is doing. Each export states its own mode.
   */
  const [contentMode, setContentMode] = useState<ExportContentMode>(DEFAULT_EXPORT_CONTENT_MODE)
  const validatedOnly = isValidatedOnlyMode(contentMode)

  /** Extract the cast voice name for a cell (from metadata.cast_name). */
  function getCellVoice(cell: CellData): string {
    return typeof cell.metadata?.cast_name === "string" ? cell.metadata.cast_name : ""
  }

  const distinctVoices = useMemo(() => {
    if (!open) return []
    const names = new Set<string>()
    for (const c of cells) {
      const v = getCellVoice(c)
      if (v) names.add(v)
    }
    return Array.from(names).sort()
  }, [open, cells])

  // Same Base UI label rule as `chapterItems` below: without `items` the
  // "All voices" option ("") renders an empty trigger.
  const voiceItems = useMemo(
    () => [
      { value: "", label: t("importExport.dialog.allVoices") },
      ...distinctVoices.map((v) => ({ value: v, label: v })),
    ],
    [distinctVoices, t],
  )

  // Reset voice filter when dialog closes or cells change.
  // AQU-1148: the content mode resets with it — the dialog stays mounted
  // between opens, and a narrowed export must never be silently inherited.
  useEffect(() => {
    if (!open) {
      setVoiceFilter("")
      setContentMode(DEFAULT_EXPORT_CONTENT_MODE)
    }
  }, [open])

  /**
   * Does a cell pass the voice filter? An empty voiceFilter passes every cell.
   * AQU-2551 re-review finding 7: a predicate, so the line it drops goes
   * through scopeCellsForExport's paragraph-start carry.
   */
  function keepsVoice(c: CellData): boolean {
    return !voiceFilter || getCellVoice(c) === voiceFilter
  }

  // AQU-465: Chapter scope — the middle ground between "current file" and
  // "whole project". "" = every chapter, the same "no filter" contract the
  // voice filter uses.
  const [chapterFilter, setChapterFilter] = useState<string>("")

  const contentModeItems = useMemo(
    () => [
      { value: "current", label: t("importExport.dialog.contentModeCurrent") },
      { value: "validated-only", label: t("importExport.dialog.contentModeValidatedOnly") },
    ],
    [t],
  )

  /** The formats that write into the client's own uploaded package rather than
   *  building a file from the cells — they cannot omit a cell, so validated-only
   *  leaves the original words in place and the hint has to say so. */
  const isRoundTripFormat = format === "usfm" || format === "docx" || format === "pptx" || format === "idml"

  const validatedCellCount = useMemo(
    () => (open ? cells.filter((c) => c.status === "validated").length : 0),
    [open, cells],
  )

  /**
   * AQU-965: THE LINES THAT WOULD SHIP A TAKE NOBODY HAS SIGNED OFF.
   *
   * Read off every line of the file on purpose (a hidden one's takes never
   * sound, as in Play) — this describes the FILE, not this download, so the
   * number is the same in both content modes:
   * under "current" it is the warning the Come and See export never gave, and
   * under "validated only" it is how many lines are about to fall silent.
   */
  // AQU-2488 (review, Nov 9): counted by the export's own list, built with the
  // export's own arguments, so the warning and what "Validated translations
  // only" leaves silent are one rule: a take on a track no longer on the
  // timeline, or on a line with no place on the file's clock, is never
  // exported and never counted; a recording several lines share is approved
  // only when every one of them is. A take nobody has measured is placed only
  // once the export measures it, so its line is counted by its own approval.
  const unvalidatedAudioLines = useMemo(() => {
    if (!open) return []
    const list = buildAsHeardList({ cells: audioLineCells, timing: exportTiming, tracks: exportTracks, approvalsNeeded: audioValidationRequirement })
    const ids = new Set(unapprovedLineIds(list))
    const stateOf = new Map(list.lines.map((l) => [l.cellId, l]))
    const byId = new Map(audioLineCells.map((c) => [c.id, c]))
    for (const u of list.unmeasured) {
      const line = stateOf.get(u.cellId)
      if (!line || line.hidden || line.state === "hidden" || line.state === "not-asked") continue
      if (line.state === "no-place" && exportTiming === "source") continue
      const att = byId.get(u.cellId)?.attachments?.[u.audioId]
      if (att && !isTakeValidated(att, audioValidationRequirement)) ids.add(u.cellId)
    }
    return [...ids]
  }, [open, audioLineCells, exportTiming, exportTracks, audioValidationRequirement])
  /** AQU-2073: those lines named for the note's pills — a line's reference
   *  ("JHN 6:5"), or "L3" the way the by-line export numbers its files. */
  const unvalidatedAudioPills = useMemo(() => {
    // AQU-2488: numbered over every line, hidden ones too, as the exported
    // files are — so the pill "L3" and the file "…_L0003_…" stay the same line
    // when another line is hidden.
    const labels = audioLineLabels(audioLineCells)
    return unvalidatedAudioLines.map((id) => ({ id, label: labels.get(id) ?? id }))
  }, [audioLineCells, unvalidatedAudioLines])
  const [showAllUnvalidatedLines, setShowAllUnvalidatedLines] = useState(false)
  /**
   * AQU-2488 (review, Nov 9): WHY AN AUDIO EXPORT HAS NOTHING TO WRITE, the
   * true reason. Recordings on lines with no time (in a file that follows its
   * source) are fine and have no place: they used to be told as "could not be
   * read" or "No recordings found". And when some were not approved and others
   * failed, the message blamed only the failures.
   */
  const emptyAudioMessage = (r: { clips: number; silenced: number; skipped: number; untimed: number; notASection?: number; unreadHere?: number }): string => {
    if (r.clips === 0) return t("importExport.status.audioNoneFound")
    // AQU-2488 (fifth review, Nov 10): the two reasons a line has no place,
    // apart, as not-exported.csv says them, in either timing.
    const notASection = r.notASection ?? 0
    const reasons = [r.untimed, notASection, r.silenced, r.skipped]
    const only = (n: number) => n > 0 && n === reasons.reduce((a, b) => a + b, 0)
    if (only(r.untimed)) return t("importExport.status.audioNonePlaced", { count: r.untimed })
    if (only(notASection)) return t("importExport.status.audioNoneInSections", { count: notASection })
    if (only(r.silenced)) return t("importExport.status.audioNothingApproved", { count: r.silenced })
    // AQU-2488 (sixth review, Nov 11): By line with the WAV box ticked, when
    // every one is a recording this browser could not decode: how to get them.
    if (only(r.skipped) && r.unreadHere === r.skipped) return t("importExport.status.audioNoneReadableHere", { count: r.skipped })
    if (only(r.skipped)) return t("importExport.status.audioNoneReadable", { count: r.skipped })
    return t("importExport.status.audioNoneExportable", {
      count: r.clips, withheld: r.silenced, unreadable: r.skipped, unplaced: r.untimed + notASection,
    })
  }
  /** AQU-2488 (fifth review, Nov 10): recordings left out for want of a
   *  place, by why: on a line with no time, or on one that is not a section
   *  of the file's recording. */
  const unplacedNotes = (r: { untimed: number; notASection?: number }): string[] => [
    ...(r.untimed > 0 ? [t("importExport.status.audioLeftOutNoTime", { count: r.untimed })] : []),
    ...(r.notASection ? [t("importExport.status.audioLeftOutNotASection", { count: r.notASection })] : []),
  ]
  /** The result line of an audio export: what was exported, then what to
   *  know about it, in one sentence after it. */
  const exportedWithNotes = (exported: string, notes: readonly string[]): string =>
    notes.length > 0 ? t("importExport.status.audioExportedWithNotes", { exported, notes: notes.join("; ") }) : exported
  /** AQU-2488 (review, Nov 9): recordings that could not be read, BY NAME:
   *  each line as its file and the pills name it ("JHN 6:5", "L3"). Nothing
   *  stands in for them, so the person knows which lines are silent. */
  const namedLines = (clips: readonly { cellId: string }[]): string => {
    const labels = audioLineLabels(audioLineCells)
    const named = [...new Set(clips.map((s) => labels.get(s.cellId) ?? s.cellId))]
    return named.length > 8 ? `${named.slice(0, 8).join(", ")}, …` : named.join(", ")
  }
  const unreadableNote = (skipped: readonly { cellId: string }[]): string =>
    t("importExport.status.audioUnreadable", { count: skipped.length, lines: namedLines(skipped) })
  /** AQU-2488 (sixth review, Nov 11): By line. Recordings this browser could
   *  not decode, apart from those truly missing: with the WAV box off, copied
   *  as they were saved; with it ticked, not written, and how to get them. */
  const unreadHereNotes = (r: { skippedClips: readonly SkippedClip[]; copiedUnread?: readonly SkippedClip[] }): string[] => {
    const missing = r.skippedClips.filter((s) => !s.undecodable)
    const notConverted = r.skippedClips.filter((s) => s.undecodable)
    const copied = r.copiedUnread ?? []
    return [
      ...(missing.length > 0 ? [unreadableNote(missing)] : []),
      ...(notConverted.length > 0
        ? [t("importExport.status.audioUnreadHereNotConverted", { count: notConverted.length, lines: namedLines(notConverted) })]
        : []),
      ...(copied.length > 0 ? [t("importExport.status.audioUnreadHereCopied", { count: copied.length, lines: namedLines(copied) })] : []),
    ]
  }
  /** AQU-2488 (fifth review, Nov 10): what an export did to its sound, said
   *  here so nobody has to open manifest.csv to learn it: files of one voice
   *  turned down to fit (and by how much at most), and damaged samples
   *  silenced. Nothing when neither happened. */
  const levelNotes = (r: { turnedDown?: readonly number[]; silencedSamples?: number }): string[] => [
    ...(r.turnedDown && r.turnedDown.length > 0
      ? [t("importExport.status.audioTurnedDown", {
          count: r.turnedDown.length,
          db: formatNumber(Math.max(...r.turnedDown), locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
        })]
      : []),
    ...(r.silencedSamples ? [t("importExport.status.audioDamageSilenced", { count: r.silencedSamples })] : []),
  ]

  // AQU-2488: "Validated translations only" is the engine's "only approved
  // recordings": a take short of approval is silence in the mix and the stems
  // (so the timing holds) and has no file among the clips. The same meaning
  // in every export.
  const audioApproval = {
    onlyApproved: contentMode === "validated-only",
    approvalsNeeded: audioValidationRequirement,
  }

  // AQU-2664: every take carries its track's volume (the header's fader), so
  // the files sound like the timeline. Merged onto AQU-2488's engine: every
  // line goes in, as audioLineCells (the engine itself leaves hidden lines
  // silent and applies "Validated translations only").
  const audioExportCells = useMemo(
    // Question 93: with the meter choice, evened mono takes are stamped for the
    // one gain rule to write 3 dB hotter (export/mono-loudness.ts).
    () => withMonoLoudness(withTrackVolumes(audioLineCells, trackVolumeOverrides(timelineTracks)), monoLoudness),
    [audioLineCells, timelineTracks, monoLoudness],
  )

  // Re-check S4: evened takes the meter reading would hold back, among the
  // lines that can sound (hidden lines never do).
  const monoHeldCount = useMemo(
    () => (monoLoudness === "meter" ? monoMeterHeldCount(audioSourceCells) : 0),
    [monoLoudness, audioSourceCells],
  )

  const episodeEstimate = useMemo(
    // AQU-2650: read off the same plan the export is written from, with the
    // same arguments (the voices only; the file's timing, the film's length,
    // the approval rule).
    () =>
      open
        ? estimateEpisodeExport({
            cells: audioLineCells, settings: ttsSettings, resolveName: resolveCharacterName,
            timing: exportTiming, tracks: exportTracks, clockLengthSec: exportClockSec, ...audioApproval,
            format: exportAudioFormat,
          })
        : { clips: 0, durationSec: 0, bytes: 0, exportSec: 0 },
    [open, exportAudioFormat, audioLineCells, ttsSettings, resolveCharacterName, exportTiming, exportTracks, exportClockSec, audioApproval.onlyApproved, audioApproval.approvalsNeeded],
  )
  /** "One file, about 52 minutes long (300 MB). Preparing it usually takes about 5 minutes." */
  const episodeEstimateText =
    episodeEstimate.clips === 0
      ? null
      : t("importExport.dialog.episodeEstimate", {
          count: Math.max(1, Math.round(episodeEstimate.durationSec / 60)),
          // Whole megabytes, counted in millions of bytes as Finder and
          // Explorer count them: "284.8 MB" claims a precision an estimate
          // does not have.
          // i18n-exempt "MB" is a unit symbol
          size: `${formatNumber(Math.max(1, Math.round(episodeEstimate.bytes / 1_000_000)), locale)} MB`,
          time: t("importExport.dialog.episodeEstimateTime", {
            count: Math.max(1, Math.round(episodeEstimate.exportSec / 60)),
          }),
        })

  const chapterLabels = useMemo(() => (open ? listChapterLabels(cells) : []), [open, cells])

  // Base UI resolves the trigger's label from the root's `items`, not from
  // the mounted <SelectItem>s, and falls back to the raw value string when
  // there are none. "GEN 2" is its own label so it looked fine; "" — the
  // "All chapters" option — rendered an empty trigger.
  const chapterItems = useMemo(
    () => [
      { value: "", label: t("importExport.dialog.allChapters") },
      ...chapterLabels.map((c) => ({ value: c, label: c })),
    ],
    [chapterLabels, t],
  )

  /** AQU-2561: USFM asks the worker for a chapter by number, so it needs the
   *  labels to map onto distinct numbers. Null on a several-books-in-one file. */
  const usfmChapterNumbers = useMemo(() => chapterNumbersByLabel(chapterLabels), [chapterLabels])

  /** Only offered where it means something: a file with more than one chapter,
   *  exporting itself (not the project) through a cell-array format — or as
   *  USFM, when the worker can find the chapter by its number. */
  const canScopeToChapter =
    effectiveScope === "file" &&
    chapterLabels.length > 1 &&
    (supportsChapterScope(format) || (format === "usfm" && usfmChapterNumbers !== null))
  const activeChapter = canScopeToChapter ? chapterFilter : ""

  // Drop the chapter on close, on a file switch, and whenever the remembered
  // label is not in the current file. WITHOUT THE LAST CLAUSE a "GEN 3" left
  // over from the previous file would filter every cell away and export an
  // empty document — the same trap the format-reset effect above guards.
  useEffect(() => {
    if (!open) setChapterFilter("")
  }, [open])
  useEffect(() => {
    setChapterFilter("")
  }, [activeFileId])
  useEffect(() => {
    if (chapterFilter && !chapterLabels.includes(chapterFilter)) setChapterFilter("")
  }, [chapterFilter, chapterLabels])

  // Load cells for all project files when project scope is selected and the
  // format is a client-side one. Disabled until the user actually picks
  // project scope so we don't fan-out N fetches on dialog open.
  const projectScopeEnabled = format === "sdbh-xml" || (scope === "project" && format !== "usfm" && format !== "audio-by-character" && format !== "audio-episode" && format !== "audio-by-line" && format !== "audio-chapter" && format !== "vtt" && format !== "docx" && format !== "docx-lines" && format !== "pdf" && format !== "pptx" && format !== "json" && format !== "plain-text-dump")

  const { files: projectFileCells, isLoading: projectCellsLoading, error: projectCellsError } =
    useProjectCells({
      projectId,
      projectFiles,
      getToken,
      enabled: projectScopeEnabled,
      lane: targetLang,
    })

  /**
   * AQU-437: Build the final filename stem from the user's inputs.
   * - Starts with customBaseName (or projectName for project scope).
   * - Appends _YYYYMMDD-HHMM suffix when appendTimestamp is set.
   * - Appends _<langTag> suffix when appendLangTag is set and a language is available.
   * The caller appends the format-specific extension (.txt, .csv, etc.).
   */
  function buildExportStem(useProjectScope: boolean): string {
    const base = useProjectScope
      ? (projectName.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "project")
      : (customBaseName.trim() || "export")
    let stem = base
    if (appendTimestamp) {
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, "0")
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
      stem = `${stem}_${stamp}`
    }
    if (appendLangTag) {
      const lang = targetLanguage && targetLanguage !== "und" ? targetLanguage : sourceLanguage
      if (lang && lang !== "und") {
        stem = `${stem}_${lang}`
      }
    }
    return stem
  }

  async function handleExport(
    overrideFormat?: ExportFormat,
    opts?: {
      /**
       * Export the AUDIO CUES through the chosen subtitle exporter instead of
       * this file's own rows — the "Audio VTT" choice. The cues are a real
       * second file (see `audioSiblingName`), timed to the same film, carrying
       * the words as they were heard rather than as they were translated.
       */
       audioCues?: boolean
      /** The person has said yes to the full-episode export's confirm step. */
      confirmed?: boolean
      /** AQU-2838: audio by line over this device's budget, as the person
       *  chose: in parts, or as one file (to `lineSink` when they picked one). */
      lineChoice?: "split" | "whole"
      lineSink?: ZipSink
      /** AQU-2811: build the full episode and play it in the dialog instead of
       *  downloading it. Skips the confirm step — nothing is written to disk. */
      preview?: boolean
    },
  ) {
    if (!activeFileId) return
    if ((overrideFormat ?? format) === "audio-episode" && !opts?.confirmed && !opts?.preview && episodeEstimate.clips > 0) {
      setEpisodeConfirmOpen(true)
      return
    }
    // The primary "Download <file>" button passes the native format explicitly
    // and always targets the current file; the footer Export button uses the
    // selected radio format + scope.
    const fmt = overrideFormat ?? format
    const fmtOption = formatOptions.find((f) => f.id === fmt)!
    const runScope: ExportScope = overrideFormat
      ? "file"
      : fmt === "sdbh-xml"
        ? "project"
        : (fileOnlyFormats as readonly string[]).includes(fmt)
          ? "file"
          : scope
    setStatus({ kind: "busy", msg: t("importExport.status.exporting") })
    setFidelityWarnings([])
    setIdmlRecovery(null)
    setPdfWordFallback(null)
    setIdmlUnplacedCount(0)
    let recoverableIdmlOriginal: { bytes: ArrayBuffer; downloadName: string } | null = null
    let idmlTelemetryStartedAt: number | null = null
    try {
      if (fmt === "usfm") {
        if (runScope === "project") {
          const result = await downloadProjectZip({
            projectId,
            projectName,
            files: projectFiles,
            getToken,
            targetLang,
            // AQU-1148: only validated translations are overlaid server-side.
            validatedOnly,
            onProgress: (done, total) =>
              setStatus({ kind: "busy", msg: t("importExport.status.downloadingCount", { done, total }) }),
          })
          // Two independent counts (exported, skipped) — composed from two
          // separately-pluralized phrases instead of one template agreeing
          // with both numbers.
          const msg = result.skipped.length === 0
            ? t("importExport.status.exportedFilesCount", { count: result.exported })
            : `${t("importExport.status.exportedFilesCount", { count: result.exported })}; ${t("importExport.status.skippedOlderImports", { count: result.skipped.length })}`
          setStatus({ kind: "ok", msg })
        } else {
          // AQU-2561: one chapter, cut out of the original by the worker. As
          // in the cell-array branch below, the primary "Download <file>"
          // action (`overrideFormat`) always hands back the whole file,
          // whatever chapter the fold is showing. The label and the number
          // travel together: a label with no number is exported whole AND
          // named whole, never as a whole book under a one-chapter name.
          const chapterNumber = overrideFormat || !activeChapter ? undefined : usfmChapterNumbers?.get(activeChapter)
          const chapterLabel = chapterNumber === undefined ? "" : activeChapter
          // AQU-437: use user-chosen stem with .SFM extension.
          const stem = buildExportStem(false)
          const downloadName = `${stem}${chapterFilenameSuffix(chapterLabel)}.SFM`
          // AQU-276: read lossy-verse count from response header.
          const result = await downloadSourceFile({
            projectId,
            fileId: activeFileId,
            downloadName,
            getToken,
            targetLang,
            validatedOnly,
            ...(chapterNumber !== undefined ? { chapter: chapterNumber } : {}),
          })
          const lossyCount = result.lossyVerseCount
          if (lossyCount !== null && lossyCount > 0) {
            setStatus({
              kind: "ok-lossy",
              msg: t("importExport.status.exportedFile", { fileName: downloadName }),
              lossyVerseCount: lossyCount,
            })
          } else {
            setStatus({ kind: "ok", msg: t("importExport.status.exportedFile", { fileName: downloadName }) })
          }
        }
      } else if (fmt === "docx") {
        // AQU-233: DOCX round-trip export. Fetch the raw DOCX side-car from the
        // server, then inject translations client-side using JSZip + DOMParser.
        setStatus({ kind: "busy", msg: t("importExport.status.fetchingOriginalDocument") })
        const rawBytes = await fetchSourceSidecar({ projectId, fileId: activeFileId, getToken, targetLang })
        setStatus({ kind: "busy", msg: t("importExport.status.injectingTranslations") })
        const { exportDocx } = await import("@/lib/export/exporters/docx")
        // AQU-1068: what this file LOST. Without it a removed paragraph is
        // indistinguishable from an untranslated one, and the exporter keeps
        // the client's original words for a line somebody deliberately took
        // out. Fails soft to an empty list — never blocks the download.
        // AQU-1423: and what it has PARKED. A hidden cell's paragraph leaves
        // the document by the same mechanism, because clearing its translation
        // alone would ship the client's original words for a cell somebody
        // deliberately hid.
        const removedCells = [
          ...await fetchRemovedCells({ projectId, fileId: activeFileId, getToken }),
          ...hiddenRoundTripRemovals(cells),
        ]
        // AQU-1148: a non-validated cell keeps its place (the package is located
        // through it) but carries no translation, so the exporter leaves that
        // paragraph's original words alone — as it already does when untranslated.
        const result = await exportDocx(rawBytes, scopeRoundTripCells(cells, contentMode), {
          removedCells,
          targetLanguage: targetLanguageCode,
        })
        const baseName = buildExportStem(false) // AQU-437: user-chosen stem
        downloadBlob(result.blob, `${baseName}.docx`)
        setFidelityWarnings([
          ...result.warnings.map((w) => ({
            kind: "inline-style-simplified" as const,
            segment: w.segment,
            detail: w.detail,
          })),
          // AQU-2539: only paragraphs where a look was actually lost, by their
          // first words, with the words that lost it.
          ...(result.lostLooks ?? []).map((l) => ({
            kind: "look-lost" as const,
            segment: l.segment,
            detail: l.words.map((w) => `“${w}”`).join(", "),
          })),
          ...collectInlineStyleWarnings(cells, { formattingReportedByExporter: true }),
        ])
        const fileName = `${baseName}.docx`
        setStatus({
          kind: "ok",
          msg: result.injected === 0
            ? t("importExport.status.downloadedNoTranslations", { fileName })
            : t("importExport.status.downloadedParagraphsTranslated", { fileName, count: result.injected }),
        })
      } else if (fmt === "pptx") {
        // AQU-152a: PPTX round-trip export. Fetch the raw PPTX side-car from
        // the server, then inject translations client-side (JSZip + DOMParser),
        // mirroring the DOCX path above.
        setStatus({ kind: "busy", msg: t("importExport.status.fetchingOriginalPresentation") })
        const rawBytes = await fetchSourceSidecar({ projectId, fileId: activeFileId, getToken, targetLang })
        setStatus({ kind: "busy", msg: t("importExport.status.injectingTranslations") })
        const { exportPptx } = await import("@/lib/export/exporters/pptx")
        // See the docx branch above.
        const removedCells = [
          ...await fetchRemovedCells({ projectId, fileId: activeFileId, getToken }),
          ...hiddenRoundTripRemovals(cells),
        ]
        // AQU-1148: see the docx branch above.
        const result = await exportPptx(rawBytes, scopeRoundTripCells(cells, contentMode), { removedCells })
        const baseName = buildExportStem(false)
        downloadBlob(result.blob, `${baseName}.pptx`)
        setFidelityWarnings([
          ...result.warnings.map((w) => ({
            kind: "inline-style-simplified" as const,
            segment: w.segment,
            detail: w.detail,
          })),
          ...collectInlineStyleWarnings(cells),
        ])
        const fileName = `${baseName}.pptx`
        setStatus({
          kind: "ok",
          msg: result.injected === 0
            ? t("importExport.status.downloadedNoTranslations", { fileName })
            : t("importExport.status.downloadedParagraphsTranslated", { fileName, count: result.injected }),
        })
      } else if (fmt === "idml") {
        idmlTelemetryStartedAt = performance.now()
        // IDML v2 export is fail-closed: the shared engine proves every
        // translated locator and protected anchor before changing package bytes.
        setStatus({ kind: "busy", msg: t("importExport.status.fetchingOriginalDocument") })
        const rawBytes = await fetchSourceSidecar({ projectId, fileId: activeFileId, getToken, targetLang })
        const baseName = buildExportStem(false)
        recoverableIdmlOriginal = { bytes: rawBytes.slice(0), downloadName: `${baseName}-original.idml` }
        setStatus({ kind: "busy", msg: t("importExport.status.validatingProtectedTranslations") })
        const { exportIdml } = await import("@/lib/export/exporters/idml")
        // AQU-1148: see the docx branch above.
        const result = await exportIdml(rawBytes, scopeRoundTripCells(cells, contentMode))
        analytics.capture("idml export completed", idmlTelemetryProperties({
          cells,
          report: result.report,
          diagnostics: result.diagnostics,
          durationMs: performance.now() - idmlTelemetryStartedAt,
        }))
        const fileName = `${baseName}.idml`
        let blob = result.blob
        let msg = result.report.translated === 0
          ? t("importExport.status.downloadedIdmlUnchanged", { fileName })
          : t("importExport.status.downloadedParagraphsTranslated", { fileName, count: result.report.translated })
        // Lines only this file has, after a link replaced its source: their
        // paragraphs are not in the linked package, so they stayed out — said
        // beside the download rather than silently.
        if (result.omitted.length > 0) {
          msg = `${msg} ${t("importExport.status.idmlLinesLeftOut", {
            count: result.omitted.length,
            labels: result.omitted.slice(0, 8).map((line) => line.cellLabel).join(", "),
          })}`
        }
        if (idmlTransform) {
          setStatus({ kind: "busy", msg: idmlTransform.busyMessage })
          try {
            const swapped = await idmlTransform.apply(new Uint8Array(await result.blob.arrayBuffer()))
            blob = idmlBlob(swapped.bytes, result.blob.type)
            msg = swapped.statusMessage
          } catch (err) {
            msg = idmlTransform.failureMessage(err instanceof Error ? err.message : String(err))
          }
        }
        downloadBlob(blob, fileName)
        setStatus({ kind: "ok", msg })
      } else if (fmt === "json") {
        // AQU-525: JSON round-trip. Each cell carries its JSON path in
        // `context`, so translations are placed BY KEY: only the keys the user
        // picked at import change, and every other key, value and nesting
        // level of the original document is preserved byte-for-byte.
        //
        // A hidden or (in validated-only mode) unvalidated cell contributes no
        // translation (scopeRoundTripCells blanks it), so `exportJson` falls
        // back to that key's original value. Unlike docx/pptx this export
        // never drops the key: removing it would change the document's shape,
        // which is exactly what the importer promised to preserve.
        setStatus({ kind: "busy", msg: t("importExport.status.fetchingOriginalDocument") })
        const rawBytes = await fetchSourceSidecar({ projectId, fileId: activeFileId, getToken, targetLang })
        setStatus({ kind: "busy", msg: t("importExport.status.injectingTranslations") })
        const { exportJson } = await import("@/lib/parsers/json-i18n")
        const scoped = scopeRoundTripCells(cells, contentMode)
        // TextDecoder strips a UTF-8 BOM, which JSON.parse would otherwise reject.
        const jsonBlob = exportJson(new TextDecoder().decode(rawBytes), scoped, { keyed: true })
        const baseName = buildExportStem(false) // AQU-437: user-chosen stem
        const fileName = `${baseName}.json`
        downloadBlob(jsonBlob, fileName)
        const injected = scoped.filter((c) => c.translated.trim().length > 0).length
        setStatus({
          kind: "ok",
          msg: injected === 0
            ? t("importExport.status.downloadedNoTranslations", { fileName })
            : t("importExport.status.downloadedJsonValuesTranslated", { fileName, count: injected }),
        })
      } else if (fmt === "audio-by-character" || fmt === "audio-episode") {
        // "audio-episode" is the same export with every character on ONE
        // track: a single WAV the length of the episode, not a zip.
        const episode = fmt === "audio-episode"
        const abort = episode ? new AbortController() : null
        exportAbortRef.current = abort
        setEpisodeRunning(episode)
        // A TOAST, not just the dialog's own line (Sam, 2026-08-18). This is
        // the one export that takes real time — every take is fetched, decoded
        // and laid onto a track — and the dialog's status is only visible while
        // the dialog is. The toast means you can close it and get on with
        // something else, and still be told when the zip is ready.
        exportToastRef.current = toast.add({
          type: "loading",
          timeout: 0,
          title: episode
            ? t("importExport.status.preparingEpisodeExport")
            : t("importExport.status.preparingCharacterExport"),
          ...(abort
            ? { actionProps: { children: t("common.cancel"), onClick: () => abort.abort() } }
            : {}),
        })
        setStatus({ kind: "busy", msg: t("importExport.status.decodingAudio") })
        const { exportAudioByCharacter } = await import("@/lib/export/audio-by-character")
        const { decodeToMono48k } = await import("@/lib/audio/decode-mono")
        let lastPct = -1
        const { fetchCellAudio } = await import("@/lib/audio/upload")
        // getToken is (fileId) => Promise<string|null>; SyncTokenForFile expects
        // (projectId, fileId) — wrap it to match the fetchCellAudio signature.
        const getSyncToken = (_pid: string, fileId: string) => getToken(fileId)
        const result = await exportAudioByCharacter({
          cells: audioExportCells,
          timing: exportTiming,
          tracks: exportTracks,
          clockLengthSec: exportClockSec,
          ...audioApproval,
          singleTrack: episode,
          episodeLayout,
          signal: abort?.signal,
          resolveName: resolveCharacterName,
          settings: ttsSettings,
          projectId,
          langCode: targetLanguage || "und",
          // codex-editor's scheme: a dubber ends up with tracks from several
          // episodes in one folder, and `swh_JESUS.wav` twice over is no help.
          fileBase: defaultBaseName,
          fetchBytes: ({ projectId: pid, fileId, audioId, ext }) =>
            fetchCellAudio({ projectId: pid, fileId, audioId, ext, getSyncToken }),
          decode: decodeToMono48k,
          format: exportAudioFormat,
          onProgress: (d, tot) => {
            setStatus({ kind: "busy", msg: t("importExport.status.decodingCount", { done: d, total: tot }) })
            // Throttled to whole percentage points: an episode has hundreds of
            // takes, and re-rendering the toast for each one buys nothing a
            // person can read.
            const pct = tot > 0 ? Math.floor((d / tot) * 100) : 0
            if (pct === lastPct && d < tot) return
            lastPct = pct
            const running = exportToastRef.current
            if (running != null) {
              toast.update(running, {
                type: "loading",
                timeout: 0,
                title:
                  d < tot
                    ? t("importExport.status.decodingPercent", { pct })
                    : // Everything is decoded; what is left is rendering the
                      // last character's track and compressing, which on a
                      // long episode is where the wait actually goes.
                      episode
                      ? t("importExport.status.buildingEpisodeFile")
                      : t("importExport.status.buildingArchive"),
              })
            }
          },
        })
        // Past here there is nothing left to stop: the file is built.
        exportAbortRef.current = null
        setEpisodeRunning(false)
        if (exportToastRef.current != null) toast.update(exportToastRef.current, { actionProps: undefined })
        // REFUSE RATHER THAN DOWNLOAD NOTHING. A zip with no entries is still
        // a valid archive, and handing one over reads as success.
        if (result.characters === 0) {
          // AQU-2650 (review, Nov 19): Full episode carries the voices only. An
          // episode whose recordings are all on music or effects tracks has
          // recordings, as its preview says, and none of them is a voice.
          const msg =
            episode && result.clips === 0 && addedTrackTakes > 0
              ? t("importExport.status.episodeVoicesOnly")
              : emptyAudioMessage(result)
          setStatus({ kind: "error", msg })
          if (exportToastRef.current != null) {
            toast.update(exportToastRef.current, { type: "error", title: msg })
          } else {
            toast.add({ type: "error", title: msg })
          }
          exportToastRef.current = null
          return
        }
        if (episode && opts?.preview) {
          // AQU-2811: the same file, played here rather than downloaded.
          setEpisodePreviewUrl(URL.createObjectURL(result.blob))
          const readyMsg = t("importExport.status.episodePreviewReady")
          setStatus({ kind: "ok", msg: readyMsg })
          if (exportToastRef.current != null) {
            toast.update(exportToastRef.current, { type: "success", title: readyMsg })
          }
          exportToastRef.current = null
          return
        }
        const safe = buildExportStem(false) // AQU-437: user-chosen stem
        // AQU-2650: Full episode's one file keeps the extension its format
        // gave it (.wav, or .mp3).
        const episodeExt = result.fileName?.match(/\.[a-z0-9]+$/i)?.[0] ?? ".wav"
        downloadBlob(result.blob, episode ? `${safe}_full-episode${episodeExt}` : `${safe}_audio-by-character.zip`)
        // Say what did NOT make it, in words. An unplaceable take is not a
        // failure to read the audio — it is a line with no place in the file,
        // and the fix is in the file rather than in the export.
        const notes: string[] = []
        if (result.skipped > 0) {
          notes.push(unreadableNote(result.skippedClips))
        }
        notes.push(...unplacedNotes(result), ...levelNotes(result))
        const doneMsg = exportedWithNotes(
          episode
            ? t("importExport.status.exportedEpisodeAudio")
            : t("importExport.status.exportedCharacterTracks", { count: result.characters }),
          notes,
        )
        setStatus({ kind: "ok", msg: doneMsg })
        if (exportToastRef.current != null) {
          toast.update(exportToastRef.current, { type: "success", title: doneMsg })
        } else {
          toast.add({ type: "success", title: doneMsg })
        }
        exportToastRef.current = null
      } else if (fmt === "audio-by-line") {
        // The other shape (Sam, 2026-08-18: "a separate track for each
        // recording? With timing data?"). By default the stored bytes are
        // copied straight across, losslessly. AQU-1575: the WAV choice writes
        // every take again as 16-bit / 48 kHz / mono.
        setStatus({ kind: "busy", msg: t("importExport.status.decodingAudio") })
        const perLine = await import("@/lib/export/audio-per-line")
        // AQU-2838 (slow machines): the zip is written file by file, but an
        // iPad or phone still holds the finished zip in the tab. Past what
        // this device can hold (about 300 MB there, 2 GB on a computer), it
        // asks first: in parts, or as one file anyway. The estimate reads the
        // export's own list, with the export's own arguments.
        const lineShape = {
          cells: audioExportCells,
          timing: exportTiming,
          ...audioApproval,
          settings: ttsSettings,
          resolveName: resolveCharacterName,
          tracks: exportTracks,
          format: lineAudioFormat,
        }
        let lineParts: (string[] | null)[] = [null]
        if (!opts?.lineChoice) {
          const budget = perLine.perLineBudgetBytes()
          const bytes = perLine.estimatePerLineZipBytes(lineShape)
          const parts = bytes > budget ? perLine.splitPerLineExport(lineShape, budget).length : 1
          if (parts > 1) {
            setLineSplitOffer({ bytes, parts })
            setStatus({ kind: "idle" })
            return
          }
        } else if (opts.lineChoice === "split") {
          lineParts = perLine.splitPerLineExport(lineShape, perLine.perLineBudgetBytes())
        }
        // AQU-2838 (review, Dec 5): it can be stopped once it is running, as
        // Full episode can: from its toast, which stays when the window is
        // closed. A file the person picked is thrown away when it stops.
        const abort = new AbortController()
        exportAbortRef.current = abort
        exportToastRef.current = toast.add({
          type: "loading",
          timeout: 0,
          title: t("importExport.status.decodingAudio"),
          actionProps: { children: t("common.cancel"), onClick: () => abort.abort() },
        })
        const { fetchCellAudio } = await import("@/lib/audio/upload")
        // AQU-2327: the decoder goes along either way — a take at its own
        // volume or fades is decoded and written as WAV even when the rest
        // are copied as stored (an export contains what you hear). AQU-2488
        // (fifth review, Nov 10): and every take is decoded to be measured,
        // so the list is the same with the WAV box or without it.
        const decode = (await import("@/lib/audio/decode-mono")).decodeToMono48k
        const getSyncToken = (_pid: string, fileId: string) => getToken(fileId)
        const safeLine = buildExportStem(false)
        // AQU-2838: each part is downloaded the moment it is made and let go
        // (only its counts and notes are kept), numbered by what was
        // downloaded; the takes are measured once for every part.
        const result = await perLine.exportAudioPerLineInParts(
          {
            cells: audioExportCells,
            timing: exportTiming,
            ...audioApproval,
            resolveName: resolveCharacterName,
            // One folder per track when more than one has a recording in the
            // export (Sam, 2026-08-26); otherwise a flat zip.
            tracks: exportTracks,
            settings: ttsSettings,
            projectId,
            langCode: targetLanguage || "und",
            fileBase: defaultBaseName,
            // AQU-2560: a Bible file's takes are named by verse, not by a cast it
            // does not have. The exporter decides "is this scripture" from the
            // cells; a dubbing file is never offered the choice, so a cue whose
            // text happens to read like a reference cannot rename an episode.
            scriptureNaming: isDubbingFile ? undefined : { projectName },
            fetchBytes: ({ projectId: pid, fileId, audioId, ext }) =>
              fetchCellAudio({ projectId: pid, fileId, audioId, ext, getSyncToken }),
            format: lineAudioFormat,
            decode,
            signal: abort.signal,
          },
          lineParts,
          {
            // AQU-2838: the one file the person picked, when it is one file.
            sink: opts?.lineSink,
            run: (sink, args) => (sink ? perLine.exportAudioPerLineTo(sink, args) : perLine.exportAudioPerLine(args)),
            deliver: (blob, n) =>
              downloadBlob(blob, lineParts.length > 1 ? `${safeLine}_audio-by-line_part-${n}.zip` : `${safeLine}_audio-by-line.zip`),
            // Every take is decoded, the WAV box ticked or not (AQU-2488, fifth
            // review, Nov 10): it is measured either way.
            onProgress: (i, d, tot) => {
              const progress = t("importExport.status.decodingCount", { done: d, total: tot })
              setStatus({
                kind: "busy",
                msg: lineParts.length > 1 ? t("importExport.status.linePart", { part: i + 1, parts: lineParts.length, progress }) : progress,
              })
            },
          },
        )
        exportAbortRef.current = null
        if (result.files === 0) {
          const msg = emptyAudioMessage({ ...result, unreadHere: result.skippedClips.filter((s) => s.undecodable).length })
          setStatus({ kind: "error", msg })
          if (exportToastRef.current != null) toast.update(exportToastRef.current, { type: "error", title: msg, actionProps: undefined })
          exportToastRef.current = null
          return
        }
        const lineNotes = unreadHereNotes(result)
        lineNotes.push(...unplacedNotes(result), ...levelNotes(result))
        const lineDone = exportedWithNotes(t("importExport.status.exportedRecordings", { count: result.files }), lineNotes)
        setStatus({ kind: "ok", msg: lineDone })
        if (exportToastRef.current != null) toast.update(exportToastRef.current, { type: "success", title: lineDone, actionProps: undefined })
        exportToastRef.current = null
      } else if (fmt === "audio-chapter") {
        // AQU-1201: concatenate verse takes in order into one file per chapter.
        // The other two audio exports stay exactly as they are.
        setStatus({ kind: "busy", msg: t("importExport.status.stitchingChapterAudio") })
        const { exportAudioByChapter } = await import("@/lib/export/audio-chapter")
        const { decodeToMono48k } = await import("@/lib/audio/decode-mono")
        const { fetchCellAudio } = await import("@/lib/audio/upload")
        const getSyncToken = (_pid: string, fileId: string) => getToken(fileId)
        const result = await exportAudioByChapter({
          cells: audioExportCells,
          timing: exportTiming,
          tracks: exportTracks,
          clockLengthSec: exportClockSec,
          ...audioApproval,
          characterOf: asHeardCharacterOf(ttsSettings, resolveCharacterName),
          projectId,
          fetchBytes: ({ projectId: pid, fileId, audioId, ext }) =>
            fetchCellAudio({ projectId: pid, fileId, audioId, ext, getSyncToken }),
          decode: decodeToMono48k,
          format: exportAudioFormat,
          includeChapterHeadings,
          onProgress: (d, tot) =>
            setStatus({ kind: "busy", msg: t("importExport.status.decodingCount", { done: d, total: tot }) }),
        })
        if (result.chapters === 0) {
          const msg = emptyAudioMessage(result)
          setStatus({ kind: "error", msg })
          return
        }
        const safeChapter = buildExportStem(false)
        downloadBlob(result.blob, `${safeChapter}${result.downloadSuffix}`)
        const notes: string[] = []
        if (result.skipped > 0) {
          notes.push(unreadableNote(result.skippedClips))
        }
        notes.push(...unplacedNotes(result), ...levelNotes(result))
        setStatus({ kind: "ok", msg: exportedWithNotes(t("importExport.status.exportedAudioChapters", { count: result.chapters }), notes) })
      } else if (fmt === "character-sheets") {
        // HER OWN FILES, BACK, CORRECTED. She resolves the disagreements here
        // and her team keeps working from the spreadsheets that still contain
        // every error she fixed; this is the only export that closes that loop.
        if ((audioCells?.length ?? 0) === 0) {
          setStatus({
            kind: "error",
            msg: t("importExport.status.characterSheetsNoCues"),
          })
          return
        }
        setStatus({ kind: "busy", msg: t("importExport.status.buildingCharacterSheets") })
        const { buildCharacterSheets } = await import("@/lib/export/character-sheets")
        const sheetBlob = await buildCharacterSheets({
          textCells: cells,
          cueCells: audioCells ?? [],
        })
        const sheetName = buildExportStem(false)
        downloadBlob(sheetBlob, `${sheetName}_character-sheets.xlsx`)
        setStatus({ kind: "ok", msg: t("importExport.status.downloadedFile", { fileName: `${sheetName}_character-sheets.xlsx` }) })
      } else if (fmt === "project-report") {
        // The only export that reads the WHOLE project: every episode's cues,
        // recordings and links, four reads apiece. Sequential on purpose — a
        // fifteen-file project should not open sixty connections at once.
        const files = reportFiles ?? []
        if (files.length === 0) {
          setStatus({ kind: "error", msg: t("importExport.status.reportNoSubtitleFiles") })
          return
        }
        setStatus({ kind: "busy", msg: t("importExport.status.reportReadingProject") })
        const { runProjectReport } = await import("@/lib/export/project-report-run")
        const { renderProjectReport } = await import("@/lib/export/project-report")
        const { fetchAllFileCells } = await import("@/lib/sync/cells-read")
        const { fetchFileAudioAttachments } = await import("@/lib/sync/cell-audio-read")
        const { fetchFileCellLinks } = await import("@/lib/sync/cell-links-read")
        const run = await runProjectReport({
          projectId,
          projectName,
          files,
          settings: ttsSettings,
          ...(characterResolutions ? { resolutions: characterResolutions } : {}),
          getToken,
          fetchCells: (pid, fileId, jwt) => fetchAllFileCells(pid, fileId, jwt),
          fetchAudio: (pid, fileId, jwt) => fetchFileAudioAttachments(pid, fileId, jwt),
          fetchLinks: (pid, fileId, jwt) => fetchFileCellLinks(pid, fileId, jwt),
          onProgress: (done, total, fileName) =>
            setStatus({ kind: "busy", msg: t("importExport.status.reportReadingFile", { fileName, done, total }) }),
        })
        if (run.data.files.length === 0) {
          setStatus({
            kind: "error",
            msg: run.unreadable[0]?.reason
              ? t("importExport.status.reportNoneReadable", { count: files.length, reason: run.unreadable[0].reason })
              : t("importExport.status.reportNoneReadableNoReason", { count: files.length }),
          })
          return
        }
        // The unreadable files go INTO the document, not only into the status
        // line below — that line is gone the moment the dialog closes, and a
        // report that silently omits an episode reads as a clean bill for it.
        const html = renderProjectReport({ ...run.data, unreadable: run.unreadable })
        const reportName = buildExportStem(true)
        downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), `${reportName}.html`)
        setStatus({
          kind: "ok",
          // Two independent counts, two separately pluralized phrases.
          msg: run.unreadable.length
            ? `${t("importExport.status.reportedFiles", { count: run.data.files.length })}; ${t("importExport.status.reportFilesUnreadable", { count: run.unreadable.length })}`
            : t("importExport.status.reportedFiles", { count: run.data.files.length }),
        })
      } else if (fmt === "sdbh-xml") {
        // SDBH round-trip: reinject every translated lexicon cell into the
        // user-supplied MARBLE XML skeleton, keyed by LEXID-derived cell ids.
        if (!sdbhSkeleton) {
          setStatus({ kind: "error", msg: t("importExport.status.chooseSkeletonFirst") })
          return
        }
        if (projectCellsLoading) {
          setStatus({ kind: "busy", msg: t("importExport.status.stillLoadingCells") })
          return
        }
        if (projectCellsError) {
          setStatus({ kind: "error", msg: t("importExport.status.couldNotLoadProject", { message: projectCellsError.message }) })
          return
        }
        const byCellId = new Map<string, string>()
        for (const f of projectFileCells) {
          // AQU-1423: a parked cell contributes no translation, so the skeleton
          // keeps its own words for that sense — the answer the dialog's hidden
          // note gives for this format, whose injector cannot drop content.
          // (This branch does not apply the validated-only content mode either;
          // that predates this change and is not narrowed here.)
          for (const c of dropHiddenCells(f.cells)) {
            if (c.translated) byCellId.set(c.id, c.translated)
          }
        }
        const skeletonXml = await sdbhSkeleton.text()
        const lang = targetLanguage && targetLanguage !== "und" ? targetLanguage : undefined
        const { xml, sensesInjected, warnings } = injectSdbhXml(skeletonXml, {
          byCellId,
          languageCode: lang,
          rewriteDomainLabels: true,
        })
        if (sensesInjected === 0) {
          setStatus({ kind: "error", msg: t("importExport.status.noLexMeaningEntries") })
          return
        }
        const stem = buildExportStem(true)
        downloadBlob(new Blob([xml], { type: "application/xml" }), `${stem}.XML`)
        // Two independent counts (senses reinjected, gloss warnings) — composed
        // from two separately-authored phrases rather than one template.
        const base = t("importExport.status.reinjectedTranslations", {
          translations: formatNumber(byCellId.size, locale),
          senses: formatNumber(sensesInjected, locale),
        })
        const warnNote = warnings.length ? t("importExport.status.glossWarnings", { count: warnings.length }) : ""
        setStatus({ kind: "ok", msg: `${base}${warnNote}` })
      } else if (runScope === "project") {
        // Client-side project-scope zip: use already-loaded per-file cells.
        if (projectCellsLoading) {
          setStatus({ kind: "busy", msg: t("importExport.status.stillLoadingCells") })
          return
        }
        if (projectCellsError) {
          setStatus({ kind: "error", msg: t("importExport.status.couldNotLoadProject", { message: projectCellsError.message }) })
          return
        }
        // AQU-441: metadata-csv project scope — flatten all file cells into one sheet.
        if (fmt === "metadata-csv") {
          const allCells = scopeCellsForExport(projectFileCells.flatMap((f) => f.cells), contentMode)
          const csvBlob = exportMetadataCsv(allCells, ttsSettings)
          const safeName = buildExportStem(true)
          downloadBlob(csvBlob, `${safeName}.csv`)
          setStatus({
            kind: "ok",
            msg: t("importExport.status.downloadedMetadataCsvRows", { fileName: `${safeName}.csv`, count: allCells.length }),
          })
          return
        }
        setStatus({ kind: "busy", msg: t("importExport.status.buildingZip", { count: projectFileCells.length }) })
        // AQU-2183: html's project zip is pages plus an index, not one entry
        // per file, so it has its own builder. Cells are narrowed by the same
        // rule as every other format before it sees them.
        if (fmt === "html") {
          const htmlZip = await buildHtmlProjectZip({
            // `identityCells` stays UNSCOPED on purpose: validated-only can
            // drop every row of a book, and that book must still be listed in
            // the index rather than disappear from the project's export.
            files: projectFileCells.map((f) => ({
              ...f,
              cells: scopeCellsForExport(f.cells, contentMode),
              identityCells: f.cells,
            })),
            title: projectName,
            validatedOnly,
            lang: targetLanguageCode ?? undefined,
          })
          const htmlName = buildExportStem(true)
          downloadBlob(htmlZip.blob, `${htmlName}.zip`)
          setFidelityWarnings(projectFileCells.flatMap((f) => collectInlineStyleWarnings(f.cells)))
          // Two independent counts (books exported, files skipped), composed
          // from two separately-authored phrases rather than one template —
          // the same shape the SDBH and USFM project messages use.
          const booksMsg = t("importExport.status.exportedHtmlBooks", { count: htmlZip.booksExported })
          const skippedMsg = htmlZip.filesSkipped
            ? t("importExport.status.skippedNonBookFiles", { count: htmlZip.filesSkipped })
            : ""
          setStatus({ kind: "ok", msg: `${booksMsg}${skippedMsg}` })
          return
        }
        const zipBlob = await buildProjectZip({
          // AQU-1148: each file's cells are narrowed by the same rule the
          // single-file path uses, before any exporter sees them.
          files: projectFileCells.map((f) => ({ ...f, cells: scopeCellsForExport(f.cells, contentMode) })),
          format: fmt as TextExportFormat,
          sourceLanguage,
          targetLanguage,
        })
        const safeName = buildExportStem(true) // AQU-437: project scope uses project name + suffixes
        const ext = fmtOption.ext
        downloadBlob(zipBlob, `${safeName}${ext}.zip`)
        setFidelityWarnings(projectFileCells.flatMap((f) => collectInlineStyleWarnings(f.cells)))
        setStatus({ kind: "ok", msg: t("importExport.status.downloadedFilesCount", { count: projectFileCells.length }) })
      } else {
        // Client-side single-file exporter
        // AQU-439: apply voice filter before passing to any exporter.
        //
        // THE VOICE FILTER IS NOT APPLIED TO THE CUES. It keeps only cells
        // whose `metadata.cast_name` matches, and a cue carries one only when
        // the AUDIO character sheet was imported — so filtering here would
        // silently hand back an empty file on every project that imported only
        // the subtitle sheet.
        //
        // AQU-465: the chapter narrows the same array, after the voice. It is
        // NOT applied to the cues (they are the sibling's rows, filtered above
        // for the same reason the voice filter skips them) and not to the
        // primary "Download <file>" action — that one means "give me my file
        // back", whole, whatever chapter the fold happens to be showing.
        const chapter = overrideFormat || opts?.audioCues ? "" : activeChapter
        // AQU-1148: the content mode narrows LAST, and by OMISSION — a
        // non-validated cell never reaches the exporters' `translated ||
        // effectiveSourceText(cell)` fallback, so it cannot come back as
        // source-language filler in a validated-only file. Not applied to the
        // audio cues: cue text is the recording's own script, and audio
        // validation is a separate flag (AQU-508 / AQU-965).
        // AQU-1423: the cues get the hidden filter but NOT the content mode —
        // hiding is a property of the cell, validation is the person's choice
        // about this download, and the comment above says why the mode skips
        // them.
        const filteredCells = opts?.audioCues
          ? dropHiddenCells(audioCells ?? [])
          : scopeCellsForExport(cells, contentMode, voiceFilter || chapter
            ? (c) => keepsVoice(c) && (!chapter || chapterLabelForCell(c) === chapter)
            : undefined)
        let blob: Blob
        // `_audio` rather than the sibling's own name (`<file> · audio cues`),
        // which carries a space and a middle dot and would need sanitising
        // into something unrecognisable anyway. This matches the audio zips'
        // suffixes, so all four of this file's audio deliverables sort together.
        const baseName = buildExportStem(false)
          + chapterFilenameSuffix(chapter)
          + (opts?.audioCues ? "_audio" : "")
        const ext = fmtOption.ext
        switch (fmt) {
          case "txt":
            blob = exportPlainTextStructured(filteredCells)
            break
          case "md":
            blob = exportMarkdownStructured(filteredCells)
            break
          case "docx-lines": {
            // AQU-2551: built from the same scoped lines as the text formats.
            const { exportDocxFromLines } = await import("@/lib/export/exporters/docx-from-lines")
            // AQU-2680 browser pass: the lane's language code ("es"), never its name ("Spanish"); none when unknown.
            blob = await exportDocxFromLines(filteredCells, { lang: targetLanguageCode ?? undefined })
            break
          }
          case "pdf": {
            // AQU-2680: the print window saves the PDF; where this browser
            // cannot print, the Word file is saved instead, with how to make
            // the PDF from it. A cancel in the print window saves nothing.
            const { exportPdfOrWord } = await import("@/lib/export/pdf-or-word")
            // AQU-2680 re-check finding 5: the message is up before the
            // print window opens, as Chrome's holds the page until it closes.
            const showPrintMessage = () => {
              setStatus({ kind: "ok", msg: t("importExport.status.pdfChooseSaveAsPdf") })
              setPdfWordFallback({ cells: filteredCells, name: `${baseName}.docx` })
            }
            const result = await exportPdfOrWord(filteredCells, {
              title: baseName,
              lang: targetLanguageCode ?? undefined,
              print: { beforePrint: () => flushSync(showPrintMessage) },
            })
            setFidelityWarnings(collectInlineStyleWarnings(filteredCells))
            if (result.kind === "print") {
              showPrintMessage()
            } else {
              setPdfWordFallback(null)
              downloadBlob(result.blob, `${baseName}.docx`)
              setStatus({ kind: "ok", msg: result.notice })
            }
            return
          }
          case "html":
            // AQU-2182: scoped like the other text formats — hidden cells,
            // validated-only and the chapter range are already applied above.
            blob = exportHtml(filteredCells, {
              fileName: activeFileName,
              validatedOnly,
              lang: targetLanguageCode ?? undefined,
            })
            break
          case "tsv":
            blob = exportTsv(filteredCells)
            break
          case "csv":
            blob = exportCsv(filteredCells)
            break
          case "xlf":
            blob = exportXliff12Structured(filteredCells, sourceLanguage, targetLanguage)
            break
          case "tmx":
            blob = exportTmxStructured(filteredCells, sourceLanguage, targetLanguage)
            break
          case "vtt":
            blob = exportVtt(filteredCells, ttsSettings, {
              cueSplitting: vttCueSplitting,
              excludeLabels: vttExcludeLabels,
              // Meaningless on the cues — they have no translation to sit
              // under a source line — and the section hides the checkbox
              // there, so it must not be honoured behind the UI's back either.
              includeSource: opts?.audioCues ? false : vttIncludeSource,
              // WITHOUT THIS THE AUDIO VTT COMES OUT COMPLETELY BARE. Voice
              // tags otherwise read `settings.castAssignments`, which a cue
              // only appears in when the AUDIO character sheet was imported —
              // while the app shows names on every cue by resolving them
              // across the cue↔text links. Same resolver the audio zips use.
              ...(opts?.audioCues && resolveCharacterName
                ? { resolveName: resolveCharacterName }
                : {}),
            })
            break
          case "srt":
            blob = exportSrt(filteredCells)
            break
          case "plain-text-dump":
            blob = exportPlainTextDump(filteredCells, {
              title: activeFileName ?? undefined,
              includeRefs: dumpIncludeRefs,
            })
            break
          case "metadata-csv":
            // AQU-441: export cast/camera metadata for the current file.
            // AQU-439: voice filter applied (filteredCells already scoped).
            blob = exportMetadataCsv(filteredCells, ttsSettings)
            break
          default:
            throw new Error(`Unknown format: ${fmt}`)
        }
        downloadBlob(blob, `${baseName}${ext}`)
        setFidelityWarnings(collectInlineStyleWarnings(filteredCells))
        setStatus({ kind: "ok", msg: t("importExport.status.downloadedFile", { fileName: `${baseName}${ext}` }) })
      }
    } catch (e) {
      // AQU-2838 (review, Dec 5): an Audio by line that stopped, for any
      // reason, leaves no half-written file where the person picked one.
      await opts?.lineSink?.abort?.()
      if (recoverableIdmlOriginal) setIdmlRecovery(recoverableIdmlOriginal)
      // An InDesign export that stopped may have stopped on translations that
      // are not in the file's style runs yet. Counted here, over the same cells
      // the export read, so the error can offer the placement.
      let unplaced = 0
      if (recoverableIdmlOriginal && onPlaceIdmlTranslations) {
        try {
          const { unplacedIdmlTranslationCount } = await import("@/lib/idml/align-reimported-targets")
          unplaced = unplacedIdmlTranslationCount(scopeRoundTripCells(cells, contentMode))
        } catch {
          unplaced = 0
        }
      }
      setIdmlUnplacedCount(unplaced)
      if (idmlTelemetryStartedAt !== null) {
        analytics.capture("idml export blocked", idmlTelemetryProperties({
          cells,
          diagnostics: (
            e && typeof e === "object" && Array.isArray((e as { diagnostics?: unknown }).diagnostics)
              ? (e as { diagnostics: [] }).diagnostics
              : []
          ),
          durationMs: performance.now() - idmlTelemetryStartedAt,
        }))
      }
      const cancelled = exportAbortRef.current?.signal.aborted === true
      exportAbortRef.current = null
      setEpisodeRunning(false)
      if (cancelled) {
        // Stopped on purpose is not a failure, and must not read as one.
        const msg = t("importExport.status.exportCancelled")
        setStatus({ kind: "idle" })
        if (exportToastRef.current != null) {
          toast.update(exportToastRef.current, { type: "info", title: msg, timeout: 5000, actionProps: undefined })
          exportToastRef.current = null
        }
        return
      }
      const msg = unplaced > 0
        ? t(
            idmlPlacementKeepsValidation
              ? "importExport.dialog.idmlTranslationsNotPlacedKeep"
              : "importExport.dialog.idmlTranslationsNotPlaced",
            { count: unplaced },
          )
        : audioFormatRefusal(e, t, locale) ?? ((e as Error).message || t("importExport.status.exportFailed"))
      setStatus({ kind: "error", msg })
      // Never leave a spinning toast behind: this catch covers the whole run,
      // including the long audio export, and an orphaned loading toast sits
      // there claiming work is still happening.
      if (exportToastRef.current != null) {
        toast.update(exportToastRef.current, { type: "error", title: msg })
        exportToastRef.current = null
      }
    }
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      setStatus({ kind: "idle" })
      setFidelityWarnings([])
      setIdmlRecovery(null)
      setPdfWordFallback(null)
      setIdmlUnplacedCount(0)
    }
    onOpenChange(next)
  }

  const isBusy = status.kind === "busy"
  // AQU-519: after a successful export the dialog must make it obvious the
  // export completed and give an unmistakable way out. The success banner shows
  // the confirmation; here the footer swaps "Cancel" for a primary "Done"
  // button (and demotes "Export" to "Export again") so users aren't left
  // wondering whether anything happened. We keep the dialog open rather than
  // auto-closing so lossy/fidelity warnings stay visible.
  const isDone = status.kind === "ok" || status.kind === "ok-lossy"

  /**
   * The three shapes a subtitle file can take. Rendered in two places — on the
   * featured card for a dubbing file, in the fold for anything else that is
   * merely converting to VTT — so they are written once here rather than
   * duplicated and left to drift.
   */
  const renderVttOptions = (opts?: { showSource?: boolean }) => (
          <div className="flex flex-col gap-1.5">
            <p className="font-medium text-muted-foreground text-[10px]">{t("importExport.dialog.subtitleFileHeading")}</p>
            <label className="flex items-start gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
              <Checkbox
                className="mt-0.5"
                checked={vttCueSplitting}
                onCheckedChange={(c) => setVttCueSplitting(c === true)}
              />
              <span>
                {t("importExport.dialog.vttSplitCues")}
                <span className="block text-[10px] text-muted-foreground">
                  {t("importExport.dialog.vttSplitCuesHint")}
                </span>
              </span>
            </label>
            {/* HIDDEN when the export is the audio cues. A cue holds only the
                words as they were heard — there is no separate translation for
                a source line to sit above — so the checkbox would visibly do
                nothing, which reads as broken (Sam, 2026-08-20). */}
            {opts?.showSource !== false && (
              <label className="flex items-start gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                <Checkbox
                  className="mt-0.5"
                  checked={vttIncludeSource}
                  onCheckedChange={(c) => setVttIncludeSource(c === true)}
                />
                <span>
                  {t("importExport.dialog.vttIncludeSource")}
                  <span className="block text-[10px] text-muted-foreground">
                    {t("importExport.dialog.vttIncludeSourceHint")}
                  </span>
                </span>
              </label>
            )}
            <label className="flex items-start gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
              <Checkbox
                className="mt-0.5"
                checked={vttExcludeLabels}
                onCheckedChange={(c) => setVttExcludeLabels(c === true)}
              />
              <span>
                {t("importExport.dialog.vttExcludeLabels")}
                <span className="block text-[10px] text-muted-foreground">
                  {t("importExport.dialog.vttExcludeLabelsHint")}
                </span>
              </span>
            </label>
          </div>
  )

  /**
   * AQU-965: HOW MANY LINES WOULD SHIP A RECORDING NOBODY HAS VALIDATED —
   * before the press, not after the studio asks.
   *
   * A dubbing export went out with every line unvalidated and the dialog said
   * nothing: there was no count, and no way to find the lines. It sits with
   * the previews, so it reaches both surfaces that export audio (the Audio
   * card on a dubbing file, the format list on a scripture file), and it never
   * gates — "validated takes only" is a choice in the Content list, and this
   * is the sentence that makes that choice an informed one.
   */
  const renderUnvalidatedAudioNote = () => {
    if (unvalidatedAudioLines.length === 0) return null
    // AQU-2073 (Sam, 2026-10-20): every such line by name, each one click
    // away, instead of a "Show me" that only reached the first. A long file
    // shows the first few and "+N more", which opens the rest in place.
    const shown = showAllUnvalidatedLines
      ? unvalidatedAudioPills
      : unvalidatedAudioPills.slice(0, UNVALIDATED_LINE_PILLS_SHOWN)
    const hidden = unvalidatedAudioPills.length - shown.length
    const pillClass =
      "rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium tabular-nums " +
      "text-amber-800 hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 " +
      "dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-900/50"
    return (
      <div
        data-testid="export-audio-unvalidated-note"
        className="flex flex-col gap-1.5 text-xs leading-relaxed text-amber-700 dark:text-amber-400"
      >
        <p className="m-0">
          {t(
            validatedOnly
              ? "importExport.dialog.audioUnvalidatedOmittedNote"
              : "importExport.dialog.audioUnvalidatedNote",
            { count: unvalidatedAudioLines.length },
          )}
        </p>
        {onJumpToAudioLine && (
          <ul
            className="m-0 flex list-none flex-wrap gap-1 p-0"
            aria-label={t("importExport.dialog.audioUnvalidatedLinesAria")}
          >
            {shown.map(({ id, label }) => (
              <li key={id}>
                <button
                  type="button"
                  className={pillClass}
                  aria-label={t("importExport.dialog.audioUnvalidatedShowLine", { line: label })}
                  data-testid="export-audio-unvalidated-line"
                  onClick={() => {
                    // The dialog covers the line it is about to show.
                    onOpenChange(false)
                    onJumpToAudioLine(id)
                  }}
                >
                  {label}
                </button>
              </li>
            ))}
            {hidden > 0 && (
              <li>
                <button
                  type="button"
                  className="rounded-full px-2 py-0.5 text-[11px] font-medium text-amber-800 underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:text-amber-300"
                  data-testid="export-audio-unvalidated-more"
                  onClick={() => setShowAllUnvalidatedLines(true)}
                >
                  {t("importExport.dialog.audioUnvalidatedMore", { count: hidden })}
                </button>
              </li>
            )}
          </ul>
        )}
      </div>
    )
  }

  /**
   * Who is recorded and who is not. Lives beside whichever control is about to
   * export audio: inside the Audio card for a dubbing file, under the format
   * list everywhere else.
   */
  /** What the full-episode export will hand over, said before it is asked for. */
  const renderEpisodeEstimate = () => (
    <>
      {episodeEstimateText && (
        <p data-testid="export-episode-estimate" className="text-xs leading-relaxed text-muted-foreground">
          {episodeEstimateText}
        </p>
      )}
      <EpisodeExportOptions
        layout={episodeLayout}
        onLayoutChange={(next) => {
          setEpisodeLayout(next)
          setEpisodePreviewUrl(null)
        }}
        previewUrl={episodePreviewUrl}
        previewing={episodeRunning}
        canPreview={episodeEstimate.clips > 0}
        onPreview={() => void handleExport("audio-episode", { preview: true })}
      />
    </>
  )

  const renderCharacterPreview = () => {
          // WHICH DELIVERABLE THIS DESCRIBES. A dubbing file picks the shape on
          // the Audio card, everything else in the format list.
          // AQU-2488: By line places a take exactly as By character does (a
          // line with no time, in a file that follows its source, is left out
          // of both), so one preview describes every audio shape.
          const preview = audioPreview
          const isEpisodeChoice = (isDubbingFile ? audioMode : format) === "audio-episode"
          // WHO IS MISSING, not just who is included (codex-editor's lesson,
          // 2026-08-18). The list used to describe only what would be written,
          // so a character with nothing recorded simply was not in it — you
          // found out by opening the zip and noticing an absence.
          // AQU-2650 (review, Nov 19): Full episode carries the voices only, so
          // its preview lists a second voice's file but never a music or
          // effects track, as on dev.
          const extras = isEpisodeChoice ? episodeExtraStemsPreview : extraStemsPreview
          const recorded = [...preview, ...extras].filter((p) => p.clipCount > 0)
          // (A character whose every recorded line is on an added voice track
          // has no file of its own and nothing missing: its file is listed above.)
          const unrecorded = preview.filter((p) => p.clipCount === 0 && (p.missingCount > 0 || p.untimedCount > 0))
          const untimedTotal = preview.reduce((n, p) => n + p.untimedCount, 0)
          // Recordings exist, and not one of them has a place (AQU-2578).
          const nothingPlaceable = recorded.length === 0 && untimedTotal > 0
          return (
          <div className="flex flex-col gap-1 text-xs" data-testid="export-character-preview">
            <p className="font-medium text-muted-foreground text-[10px]">{t("importExport.dialog.characterPreviewHeading")}</p>
            {preview.length === 0 ? (
              <p className="text-muted-foreground">{t("importExport.dialog.noCharactersInFile")}</p>
            ) : (
              <>
                {/* Only the characters that will actually produce a file. An
                    episode has dozens of one-line parts nobody has recorded
                    yet, and listing them all buried the ones that matter
                    (Sam, 2026-08-18: "the preview is a little bit messy"). */}
                {recorded.map((p) => (
                  <div key={p.key} className="flex items-center gap-2">
                    {p.color && (
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: p.color }}
                        aria-hidden="true"
                      />
                    )}
                    <span className="font-medium">{p.name}</span>
                    <span className="text-muted-foreground">
                      {t("importExport.dialog.characterLineCount", { count: p.clipCount })}
                      {p.totalDurationMs != null && (
                        <> · {Math.floor(p.totalDurationMs / 60000)}:{String(Math.floor((p.totalDurationMs % 60000) / 1000)).padStart(2, "0")}</>
                      )}
                      {p.missingCount > 0 && <> · {t("importExport.dialog.stillToRecordCount", { count: p.missingCount })}</>}
                      {p.untimedCount > 0 && <> · {t("importExport.dialog.untimedClipCount", { count: p.untimedCount })}</>}
                    </span>
                  </div>
                ))}
                {/* "Nothing is recorded" is false on a file whose takes are on
                    a music or effects track, or on lines with no time (2026-08-27;
                    AQU-2488, review, Nov 9; a Bible book's verses, AQU-2578).
                    Say what is actually true. */}
                {recorded.length === 0 && (
                  <p className="text-muted-foreground" data-testid="export-nothing-to-preview">
                    {untimedTakes > 0
                      ? t("importExport.dialog.nothingPlaced", { count: untimedTakes })
                      : addedTrackTakes > 0
                      ? t("importExport.dialog.nothingOnMainTrack", { count: addedTrackTakes })
                      : t("importExport.dialog.nothingRecordedYet")}
                  </p>
                )}
                {/* The rest, folded away — still countable at a glance, still
                    openable when you want to know WHO is outstanding. */}
                {unrecorded.length > 0 && (
                  <details className="group/unrec" data-testid="export-unrecorded">
                    <summary className="cursor-pointer list-none text-muted-foreground hover:text-foreground transition-colors">
                      <span className="inline-flex items-center gap-1">
                        <ChevronRight className="h-3 w-3 rtl:-scale-x-100 group-open/unrec:rotate-90 rtl:group-open/unrec:scale-x-100" aria-hidden="true" />
                        {t("importExport.dialog.unrecordedCharacterCount", { count: unrecorded.length })}
                      </span>
                    </summary>
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5 ps-4 pt-1 text-muted-foreground">
                      {unrecorded.map((p) => (
                        <span key={p.key}>
                          {p.name}
                          <span className="text-[10px]"> ({p.missingCount})</span>
                        </span>
                      ))}
                    </div>
                  </details>
                )}
                {untimedTotal > 0 && !nothingPlaceable && (
                  <p className="text-muted-foreground">
                    {t("importExport.dialog.untimedRecordingsNote", { count: untimedTotal })}
                  </p>
                )}
              </>
            )}
          </div>
          )
  }

  /** AQU-1575: Audio by line copies each take as stored, or writes every take
   *  as the WAV a broadcast studio asks for. Same checkbox shape as the
   *  chapter stitch's heading option, and remembered with it. */
  const renderLineFormatOption = () => (
    <label className="flex items-start gap-2 text-xs text-muted-foreground">
      <Checkbox
        data-testid="export-line-audio-wav"
        checked={lineAudioFormat === "wav"}
        onCheckedChange={(c) => setLineAudioFormat(c === true ? "wav" : "original")}
      />
      <span className="flex flex-col gap-0.5">
        <span className="text-foreground">{t("importExport.dialog.lineAudioWav")}</span>
        <span>{t("importExport.dialog.lineAudioWavHint")}</span>
      </span>
    </label>
  )

  /** How many verses will be stitched, and into how many chapter files. */
  const renderChapterPreview = () => {
    const preview = chapterPreview
    return (
      <div className="flex flex-col gap-1 text-xs" data-testid="export-chapter-preview">
        <label className="flex items-start gap-2 text-muted-foreground">
          <Checkbox
            data-testid="export-include-chapter-headings"
            checked={includeChapterHeadings}
            onCheckedChange={(c) => setIncludeChapterHeadings(c === true)}
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-foreground">{t("importExport.dialog.includeChapterHeadings")}</span>
            <span>{t("importExport.dialog.includeChapterHeadingsHint")}</span>
          </span>
        </label>
        <p className="font-medium text-muted-foreground text-[10px]">{t("importExport.dialog.characterPreviewHeading")}</p>
        {preview.clipCount === 0 ? (
          <p className="text-muted-foreground">{t("importExport.dialog.nothingRecordedYet")}</p>
        ) : (
          <p className="text-muted-foreground">
            {t("importExport.dialog.chapterStitchPreview", {
              clips: preview.clipCount,
              chapters: preview.chapterCount,
            })}
          </p>
        )}
      </div>
    )
  }

  if (!open) return <Dialog open={false} onOpenChange={handleOpenChange} />

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("nav.workspaceActions.export")}</DialogTitle>
        </DialogHeader>

        {/* AQU-458: the whole body scrolls as one region (DialogBody =
            min-h-0 flex-1 overflow-y-auto) instead of nesting a fixed-height
            scroll area inside the Format fieldset. A max-h-64 inner scroll
            on just the format list got clipped by the dialog's own
            overflow-hidden + max-h-[85dvh] on short/tablet viewports, making
            the lower format options unreachable. */}
        <DialogBody className="flex flex-col gap-4">
        {!canExport ? (
          /* Permission gate (AQU-253 revised): explain the block instead of
             hiding it, and point at the roles & permissions docs. */
          <div
            role="note"
            aria-label={t("importExport.dialog.permissionRequiredAriaLabel")}
            className="flex flex-col gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-800/40 px-3 py-3 text-sm text-amber-700 dark:text-amber-300"
          >
            <span className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t("importExport.dialog.noExportPermission")}
            </span>
            <p className="text-xs leading-relaxed">
              {t("importExport.dialog.permissionExplanation")}
            </p>
            <a
              href="https://help.aquilla.app/permissions"
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium underline underline-offset-2 hover:opacity-80"
            >
              {t("importExport.dialog.permissionsLinkText")}
            </a>
          </div>
        ) : (
        <>
        {/* AQU-654: outstanding validation/health flags NEVER block export.
            Export is a basic, must-not-fail function — the only gate is org
            policy (handled above). When the active file still has flagged
            infractions, reassure the user (calmly, not as an error) that they
            can download now and resolve the flags whenever they like. */}
        {(outstandingInfractionCount > 0 || untranslatedLineCount > 0) && (
          <div
            role="note"
            aria-label={t("importExport.dialog.validationDoesNotBlockAriaLabel")}
            data-testid="export-nonblocking-health-note"
            className="flex items-start gap-2 rounded-xl border border-border/60 bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground"
          >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              {untranslatedLineCount > 0 && (
                <p data-testid="export-untranslated-note">
                  <RichMessage
                    k="importExport.dialog.untranslatedNote"
                    count={untranslatedLineCount}
                    values={{
                      count: untranslatedLineCount,
                      wontBlock: <strong>{t("importExport.dialog.wontBlockExport")}</strong>,
                    }}
                  />
                </p>
              )}
              {outstandingInfractionCount > 0 && (
                <p>
                  <RichMessage
                    k="importExport.dialog.outstandingFlagsNote"
                    count={outstandingInfractionCount}
                    values={{
                      count: outstandingInfractionCount,
                      wontBlock: <strong>{t("importExport.dialog.wontBlockExport")}</strong>,
                    }}
                  />
                </p>
              )}
            </div>
          </div>
        )}
        {/* ── What this file is FOR (dubbing files, Sam 2026-08-19) ────────
             Two cards, in the order the work happens: the audio somebody
             records, then the subtitles they record against. The old featured
             area asked only "what format was this imported as?", which gave a
             dubbing episode the same top billing for VTT that a Bible project
             gives USFM — while the exports this workflow actually delivers sat
             in the fold beside TMX. */}
        {/* Deliberately NOT gated on `effectiveScope`: that follows whatever
             format is selected down in the fold, and these two cards are about
             the FILE, not about the fold's current selection. Picking a
             project-scoped TSV below must not make the episode's own
             deliverables disappear from the top of the dialog. */}
        {isDubbingFile && (
          <div className="flex flex-col gap-1.5">
            {/* THREE SECTIONS, ONE OPEN. `<details>` rather than a Collapsible
                because it is what this dialog already uses three times over,
                and because it keeps closed content in the DOM — which means a
                half-filled filename or a scrolled list survives being
                collapsed and reopened. The accordion is entirely the shared
                `openSection` state: opening one IS closing the others. */}
            {showsAudioCard && (
            <details
              data-testid="export-audio-card"
              open={openSection === "audio"}
              onToggle={(e) => toggleSection("audio", (e.currentTarget as HTMLDetailsElement).open)}
              className="group/sec rounded-xl border border-border/60 bg-accent/30 px-3 py-2.5"
            >
              <summary className="flex cursor-pointer list-none items-baseline gap-2 select-none">
                <span
                  className="inline-block text-muted-foreground group-open/sec:rotate-90 rtl:group-open/sec:-rotate-90"
                  aria-hidden="true"
                >
                  ›
                </span>
                <span className="text-sm font-medium">{t("importExport.dialog.audioSectionTitle")}</span>
                <span className="ms-auto font-mono text-xs text-muted-foreground">.zip</span>
              </summary>
              <div className="mt-2.5 flex flex-col gap-2.5">
              <RadioGroup
                value={audioMode}
                onValueChange={(v) => setAudioMode(v as typeof audioMode)}
                className="flex flex-col gap-0.5"
                aria-label={t("importExport.dialog.audioShapeGroupAriaLabel")}
              >
                {([
                  {
                    id: "audio-by-character" as const,
                    label: t("importExport.dialog.audioCharacterModeLabel"),
                    hint: t("importExport.dialog.audioCharacterModeHint"),
                  },
                  {
                    id: "audio-episode" as const,
                    label: t("importExport.dialog.audioEpisodeModeLabel"),
                    hint: t("importExport.dialog.audioEpisodeModeHint"),
                  },
                  {
                    id: "audio-by-line" as const,
                    label: t("importExport.dialog.audioLineModeLabel"),
                    hint: t("importExport.dialog.audioLineModeHint"),
                  },
                  {
                    id: "audio-chapter" as const,
                    label: t("importExport.dialog.audioChapterModeLabel"),
                    hint: t("importExport.dialog.audioChapterModeHint"),
                  },
                ]).map((mode) => (
                  <label
                    key={mode.id}
                    className={
                      "flex items-start gap-2.5 rounded-lg px-2 py-1.5 transition-colors " +
                      (audioMode === mode.id ? "bg-background/70" : "hover:bg-accent/40")
                    }
                  >
                    <RadioGroupItem value={mode.id} className="mt-0.5 shrink-0" aria-label={mode.label} />
                    <span className="flex flex-col gap-0.5 min-w-0">
                      <span className="text-sm font-medium leading-tight">{mode.label}</span>
                      <span className="text-xs text-muted-foreground leading-relaxed">{mode.hint}</span>
                    </span>
                  </label>
                ))}
              </RadioGroup>
              {audioMode === "audio-by-line" ? renderLineFormatOption() : <AudioFormatOption formats={offeredFormats} value={audioFormat} onChange={setAudioFormat} />}
              <MonoLoudnessOption value={monoLoudness} onChange={setMonoLoudness} heldCount={monoHeldCount} />
              {audioMode === "audio-episode" && renderEpisodeEstimate()}
              {/* The preview belongs WITH the button that acts on it. */}
              {audioMode === "audio-chapter" ? renderChapterPreview() : renderCharacterPreview()}
              {audioMode !== "audio-by-line" && filmLengthUnknown && (
                <p className="text-xs leading-relaxed text-muted-foreground" data-testid="export-film-length-unknown">
                  {t("importExport.dialog.audioFilmLengthUnknown")}
                </p>
              )}
              {renderUnvalidatedAudioNote()}
              <Button
                size="lg"
                className="w-full justify-center"
                onClick={() => handleExport(audioMode)}
                // Nothing recorded means nothing to write. Better to say so on a
                // dead button than to hand someone a refusal after they press it.
                // `recordedTakes`, not `recordedLines`: a take with no start
                // time is still a recording, and by line writes it.
                disabled={!activeFileId || isBusy || (recordedTakes === 0 && addedTrackTakes === 0)}
                aria-busy={isBusy}
              >
                {isBusy ? <Spinner aria-hidden="true" /> : <Download className="h-4 w-4" aria-hidden="true" />}
                {t("importExport.dialog.exportAudio")}
              </Button>
              </div>
            </details>
            )}

            {nativeOption && (
              <details
                data-testid="export-subtitle-card"
                open={openSection === "subtitle"}
                onToggle={(e) =>
                  toggleSection("subtitle", (e.currentTarget as HTMLDetailsElement).open)
                }
                className="group/sec rounded-xl border border-border/60 bg-accent/30 px-3 py-2.5"
              >
                {/* Named for the FORMAT rather than for "Subtitles", because
                    the section now holds two different files that are both
                    subtitles: the translated ones and the heard ones (Sam,
                    2026-08-20). */}
                <summary className="flex cursor-pointer list-none items-baseline gap-2 select-none">
                  <span
                    className="inline-block text-muted-foreground group-open/sec:rotate-90 rtl:group-open/sec:-rotate-90"
                    aria-hidden="true"
                  >
                    ›
                  </span>
                  <span className="text-sm font-medium">
                    {nativeOption.id === "srt"
                      ? t("importExport.dialog.srtExportSectionTitle")
                      : t("importExport.dialog.vttExportSectionTitle")}
                  </span>
                  <span className="ms-auto font-mono text-xs text-muted-foreground">
                    {nativeOption.ext}
                  </span>
                </summary>
                <div className="mt-2.5 flex flex-col gap-2.5">
                  {/* WHICH FILE. Offered only when there really is a second
                      one: `audioCells` falls back to this file's own rows when
                      no sibling was imported, so an ungated choice would
                      re-export the subtitles under an "_audio" name. */}
                  {hasAudioSibling && (
                    <RadioGroup
                      value={effectiveSubtitleTarget}
                      onValueChange={(v) => setSubtitleTarget(v as SubtitleTarget)}
                      className="flex flex-col gap-0.5"
                      aria-label={t("importExport.dialog.subtitleTargetGroupAriaLabel")}
                    >
                      {([
                        {
                          id: "subtitle" as const,
                          label: t("importExport.dialog.subtitleTargetSubtitleLabel", { format: nativeOption.id.toUpperCase() }),
                          hint: t("importExport.dialog.subtitleTargetSubtitleHint"),
                        },
                        {
                          id: "audio" as const,
                          label: t("importExport.dialog.subtitleTargetAudioLabel", { format: nativeOption.id.toUpperCase() }),
                          hint: t("importExport.dialog.subtitleTargetAudioHint"),
                        },
                      ] as { id: SubtitleTarget; label: string; hint: string; disabled?: boolean }[]).map((choice) => (
                        <label
                          key={choice.id}
                          className={
                            "flex items-start gap-2.5 rounded-lg px-2 py-1.5 transition-colors " +
                            (choice.disabled
                              ? "cursor-not-allowed opacity-60"
                              : effectiveSubtitleTarget === choice.id
                                ? "bg-background/70"
                                : "hover:bg-accent/40")
                          }
                        >
                          <RadioGroupItem
                            value={choice.id}
                            className="mt-0.5 shrink-0"
                            aria-label={choice.label}
                            disabled={choice.disabled}
                          />
                          <span className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-sm leading-tight font-medium">{choice.label}</span>
                            {choice.hint && (
                              <span className="text-xs leading-relaxed text-muted-foreground">
                                {choice.hint}
                              </span>
                            )}
                          </span>
                        </label>
                      ))}
                    </RadioGroup>
                  )}
                  {nativeOption.id === "vtt" &&
                    renderVttOptions({ showSource: effectiveSubtitleTarget === "subtitle" })}
                  <Button
                    size="lg"
                    className={WRAPPING_DOWNLOAD_BUTTON}
                    onClick={() =>
                      handleExport(nativeOption.id, {
                        audioCues: effectiveSubtitleTarget === "audio",
                      })
                    }
                    disabled={!activeFileId || isBusy}
                    aria-busy={isBusy}
                  >
                    {isBusy ? (
                      <Spinner className="mt-0.5" aria-hidden="true" />
                    ) : (
                      <Download className="mt-0.5 h-4 w-4" aria-hidden="true" />
                    )}
                    <span className={WRAPPING_DOWNLOAD_LABEL}>
                      {t("importExport.dialog.downloadFile", {
                        fileName: `${buildExportStem(false)}${effectiveSubtitleTarget === "audio" ? "_audio" : ""}${nativeOption.ext}`,
                      })}
                    </span>
                  </Button>
                </div>
              </details>
            )}
            {siblingSubtitleFormat && (
              <details
                data-testid="export-sibling-card"
                open={openSection === "sibling"}
                onToggle={(e) => toggleSection("sibling", (e.currentTarget as HTMLDetailsElement).open)}
                className="group/sec rounded-xl border border-border/60 bg-accent/30 px-3 py-2.5"
              >
                <summary className="flex cursor-pointer list-none items-baseline gap-2 select-none">
                  <span className="inline-block text-muted-foreground group-open/sec:rotate-90 rtl:group-open/sec:-rotate-90" aria-hidden="true">›</span>
                  <span className="text-sm font-medium">
                    {t(siblingSubtitleFormat === "srt" ? "importExport.dialog.srtExportSectionTitle" : "importExport.dialog.vttExportSectionTitle")}
                  </span>
                  <span className="ms-auto font-mono text-xs text-muted-foreground">.{siblingSubtitleFormat}</span>
                </summary>
                <div className="mt-2.5 flex flex-col gap-2.5">
                  <Button
                    size="lg"
                    variant="outline"
                    className={WRAPPING_DOWNLOAD_BUTTON}
                    onClick={() => handleExport(siblingSubtitleFormat)}
                    disabled={!activeFileId || isBusy}
                    aria-busy={isBusy}
                  >
                    {isBusy ? (
                      <Spinner className="mt-0.5" aria-hidden="true" />
                    ) : (
                      <Download className="mt-0.5 h-4 w-4" aria-hidden="true" />
                    )}
                    <span className={WRAPPING_DOWNLOAD_LABEL}>
                      {t("importExport.dialog.downloadFile", { fileName: `${buildExportStem(false)}.${siblingSubtitleFormat}` })}
                    </span>
                  </Button>
                </div>
              </details>
            )}
          </div>
        )}

        {/* Primary action: download the file back in its own format. */}
        {!isDubbingFile && nativeOption && (
          <div className="flex flex-col gap-2 rounded-xl border border-border/60 bg-accent/30 px-3 py-3">
            <Button
              size="lg"
              className={WRAPPING_DOWNLOAD_BUTTON}
              onClick={() => handleExport(nativeOption.id)}
              disabled={!activeFileId || isBusy}
              aria-busy={isBusy}
            >
              {isBusy ? (
                <Spinner className="mt-0.5" aria-hidden="true" />
              ) : (
                <Download className="mt-0.5 h-4 w-4" aria-hidden="true" />
              )}
              <span className={WRAPPING_DOWNLOAD_LABEL}>
                {t("importExport.dialog.downloadFile", { fileName: `${buildExportStem(false)}${nativeOption.ext}` })}
              </span>
            </Button>
            <p className="text-xs text-muted-foreground text-center leading-relaxed">
              {t("importExport.dialog.nativeFormatHint", { label: t(nativeOption.labelKey) })}
              {nativeOption.lossy && ` ${t("importExport.dialog.someFormattingMayNotCarryOver")}`}
              {structuralNote && ` ${t(structuralNote)}`}
              {hiddenNote && ` ${t(hiddenNote)}`}
            </p>
          </div>
        )}

        {showIdmlExportOptions && (
          <div className="flex flex-col gap-3">
            {idmlExportOptions.map((option) => (
              <LazyPartnerIdmlExportPanel
                key={`${option.id}:${activeFileId ?? ""}`}
                option={option}
                disabled={isBusy}
                fileName={activeFileName}
                loadSourcePackage={loadSourcePackage}
                onTransformChange={onIdmlTransformChange}
              />
            ))}
          </div>
        )}

        {/* Everything else is a conversion — tucked behind a collapse. */}
        {/* THE THIRD SECTION on a dubbing file, and the same standalone fold it
            has always been on everything else.
            
            One element rather than two: the body below is three hundred lines
            of fieldsets, and rendering it under two different wrappers would
            mean either duplicating it or hoisting it into a variable — both of
            which put a seam through the middle of the dialog for the sake of a
            border and a heading. Only the open/close wiring differs. */}
        <details
          data-testid="export-fold"
          open={isDubbingFile ? openSection === "fold" : formatsOpen}
          onToggle={(e) => {
            const nowOpen = (e.currentTarget as HTMLDetailsElement).open
            if (isDubbingFile) toggleSection("fold", nowOpen)
            else setFormatsOpen(nowOpen)
          }}
          className={
            isDubbingFile
              ? "group rounded-xl border border-border/60 bg-accent/30 px-3 py-2.5"
              : "group"
          }
        >
          <summary
            className={
              "flex select-none list-none items-center gap-1 font-medium transition-colors hover:text-foreground " +
              (isDubbingFile ? "cursor-pointer text-sm" : "text-xs text-muted-foreground")
            }
          >
            <span
              className={
                "inline-block " +
                ((isDubbingFile ? openSection === "fold" : formatsOpen) ? "rotate-90 rtl:-rotate-90" : "rotate-0")
              }
              aria-hidden="true"
            >
              ›
            </span>
            {t("importExport.dialog.exportToAnotherFormat")}
          </summary>
          <div className="mt-2.5 flex flex-col gap-4">
        {/* Format selector */}
        <fieldset className="flex flex-col gap-1.5 min-w-0">
          <legend className="text-xs font-medium text-muted-foreground mb-1.5">
            {t("importExport.dialog.formatLegend")}
          </legend>
          <RadioGroup
            value={format}
            onValueChange={(value) => setFormat(value as ExportFormat)}
            className="flex flex-col gap-0.5"
            aria-label={t("importExport.dialog.formatGroupAriaLabel")}
          >
            {foldFormats.map((f) => (
              <label
                key={f.id}
                className={
                  "flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors " +
                  (format === f.id
                    ? "bg-accent/60 ring-1 ring-ring/20"
                    : "hover:bg-accent/40")
                }
              >
                <RadioGroupItem
                  value={f.id}
                  className="mt-0.5 shrink-0"
                  aria-label={t("importExport.dialog.formatOptionAriaLabel", { label: t(f.labelKey), ext: f.ext })}
                />
                <span className="flex flex-col gap-0.5 min-w-0">
                  <span className="text-sm font-medium leading-tight flex items-baseline gap-1.5 flex-wrap">
                    {t(f.labelKey)}
                    <span className="text-xs text-muted-foreground font-normal font-mono">{f.ext}</span>
                    {f.lossy && (
                      <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                        {t("importExport.dialog.lossyBadge")}
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground leading-relaxed">{t(f.descriptionKey)}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </fieldset>

        {/* Scope selector */}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-xs font-medium text-muted-foreground mb-1.5">
            {t("importExport.dialog.scopeLegend")}
          </legend>
          <SegmentTabs<ExportScope>
            value={effectiveScope}
            aria-label={t("importExport.dialog.scopeGroupAriaLabel")}
            className="self-start"
            options={[
              { label: t("search.dialog.scopeCurrentFile"), value: "file", disabled: isProjectOnlyFormat },
              { label: t("importExport.dialog.scopeProject"), value: "project", disabled: isFileOnlyFormat },
            ]}
            onValueChange={setScope}
          />
          {isFileOnlyFormat && (
            <p className="text-[10px] text-muted-foreground mt-0.5">
              {t("importExport.dialog.scopeNotSupportedHint")}
            </p>
          )}
          {isProjectOnlyFormat && (
            <p className="text-[10px] text-muted-foreground mt-0.5">
              {t("importExport.dialog.scopeAlwaysProjectHint")}
            </p>
          )}

          {/* SDBH XML skeleton picker — the original MARBLE edition to reinject into. */}
          {format === "sdbh-xml" && (
            <div className="mt-1.5 flex flex-col gap-1">
              <Button variant="outline" size="sm" nativeButton={false} render={<label className="self-start" />}>
                {sdbhSkeleton ? sdbhSkeleton.name : t("importExport.dialog.chooseSdbhSkeleton")}
                <input
                  type="file"
                  className="hidden"
                  accept=".xml,.XML"
                  onChange={(e) => setSdbhSkeleton(e.target.files?.[0] ?? null)}
                />
              </Button>
              <p className="text-[10px] text-muted-foreground">
                {t("importExport.dialog.sdbhSkeletonHint")}
              </p>
            </div>
          )}

          {/* Project-scope notices */}
          {/* i18n-exempt "project" is an ExportScope tag, not copy */}
          {effectiveScope === "project" && format !== "usfm" && projectCellsLoading && (
            <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <LoadingCursor />
            </div>
          )}
        </fieldset>

        {/* AQU-1148: Content — what the exported file is allowed to contain.
            Always shown: the point is that the DEFAULT stops being silent about
            mixing validated text, unreviewed drafts and source-language filler. */}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-xs font-medium text-muted-foreground mb-1.5">
            {t("importExport.dialog.contentLegend")}
          </legend>
          <Select
            value={contentMode}
            onValueChange={(v) => setContentMode((v as ExportContentMode | null) ?? DEFAULT_EXPORT_CONTENT_MODE)}
            items={contentModeItems}
          >
            <SelectTrigger
              size="sm"
              className="w-full"
              aria-label={t("importExport.dialog.contentModeAriaLabel")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {contentModeItems.map((i) => (
                  <SelectItem key={i.value} value={i.value}>{i.label}</SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <p className="text-[10px] text-muted-foreground">
            {t(
              !validatedOnly
                ? "importExport.dialog.contentModeCurrentHint"
                : isRoundTripFormat
                  ? "importExport.dialog.contentModeValidatedOnlyRoundTripHint"
                  : "importExport.dialog.contentModeValidatedOnlyHint",
            )}
          </p>
          {validatedOnly && (
            <p className="text-[10px] text-muted-foreground">
              {t("importExport.dialog.contentModeValidatedCount", {
                validated: validatedCellCount,
                count: cells.length,
              })}
            </p>
          )}
        </fieldset>

        {/* AQU-465: Chapter scope — only shown when the file has chapters to
            choose between and the format can be sliced by one */}
        {canScopeToChapter && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-xs font-medium text-muted-foreground mb-1.5">
              {t("editor.milestone.vocab.chapterPlural")}
            </legend>
            <Select
              value={chapterFilter}
              onValueChange={(v) => setChapterFilter(v ?? "")}
              items={chapterItems}
            >
              <SelectTrigger
                size="sm"
                className="w-full"
                aria-label={t("importExport.dialog.chapterFilterAriaLabel")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="">{t("importExport.dialog.allChapters")}</SelectItem>
                  {chapterLabels.map((c) => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {chapterFilter && (
              <p className="text-[10px] text-muted-foreground">
                <RichMessage
                  k="importExport.dialog.chapterFilterHint"
                  values={{ chapter: <strong>{chapterFilter}</strong> }}
                />
              </p>
            )}
          </fieldset>
        )}

        {/* AQU-439: Voice filter — only shown when cells have cast assignments */}
        {distinctVoices.length > 0 && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-xs font-medium text-muted-foreground mb-1.5">
              {t("importExport.dialog.voiceLegend")}
            </legend>
            <Select
              value={voiceFilter}
              onValueChange={(v) => setVoiceFilter(v ?? "")}
              items={voiceItems}
            >
              <SelectTrigger
                size="sm"
                className="w-full"
                aria-label={t("importExport.dialog.voiceFilterAriaLabel")}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="">{t("importExport.dialog.allVoices")}</SelectItem>
                  {distinctVoices.map((v) => (
                    <SelectItem key={v} value={v}>{v}</SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {voiceFilter && (
              <p className="text-[10px] text-muted-foreground">
                <RichMessage
                  k="importExport.dialog.voiceFilterHint"
                  values={{ voice: <strong>{voiceFilter}</strong> }}
                />
              </p>
            )}
          </fieldset>
        )}

        {/* AQU-437: Filename control — editable base name + optional suffixes */}
        <fieldset className="flex flex-col gap-1.5">
          <legend className="text-xs font-medium text-muted-foreground mb-1.5">
            {t("importExport.dialog.filenameLegend")}
          </legend>
          <div className="flex flex-col gap-2">
            {/* Base name input — disabled for project scope (project name drives it) */}
            <Input
              value={effectiveScope === "project" ? projectName.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "project" : customBaseName}
              onChange={(e) => setCustomBaseName(e.target.value)}
              disabled={effectiveScope === "project"}
              placeholder={t("importExport.dialog.filenameLegend")}
              aria-label={t("importExport.dialog.filenameAriaLabel")}
              className="h-7 text-sm font-mono"
            />
            {/* i18n-exempt "project" is an ExportScope tag, not copy */}
            {effectiveScope === "project" && (
              <p className="text-[10px] text-muted-foreground -mt-0.5">
                {t("importExport.dialog.projectScopeUsesProjectName")}
              </p>
            )}
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                <Checkbox
                  checked={appendTimestamp}
                  onCheckedChange={(c) => setAppendTimestamp(c === true)}
                />
                {t("importExport.dialog.appendTimestamp")}
              </label>
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                <Checkbox
                  checked={appendLangTag}
                  onCheckedChange={(c) => setAppendLangTag(c === true)}
                />
                {t("importExport.dialog.appendLangTag")}
              </label>
            </div>
          </div>
        </fieldset>

        {/* Subtitle shape options — on the card for a dubbing file. */}
        {!isDubbingFile && format === "vtt" && renderVttOptions()}

        {!isDubbingFile && format === "audio-by-line"
          // i18n-exempt "file" is an ExportScope tag, not copy
          && effectiveScope === "file" && renderLineFormatOption()}
        {!isDubbingFile && (format === "audio-by-character" || format === "audio-episode" || format === "audio-chapter")
          // i18n-exempt "file" is an ExportScope tag, not copy
          && effectiveScope === "file" && <AudioFormatOption formats={offeredFormats} value={audioFormat} onChange={setAudioFormat} />}
        {!isDubbingFile && (format === "audio-by-character" || format === "audio-episode" || format === "audio-by-line" || format === "audio-chapter")
          // i18n-exempt "file" is an ExportScope tag, not copy
          && effectiveScope === "file" && <MonoLoudnessOption value={monoLoudness} onChange={setMonoLoudness} heldCount={monoHeldCount} />}
        {/* Who is recorded — on the card for a dubbing file. */}
        {!isDubbingFile && (format === "audio-by-character" || format === "audio-episode" || format === "audio-by-line")
          // i18n-exempt "file" is an ExportScope tag, not copy
          && effectiveScope === "file" && renderCharacterPreview()}
        {!isDubbingFile && format === "audio-episode"
          && effectiveScope === "file" && renderEpisodeEstimate()}
        {!isDubbingFile && format === "audio-chapter"
          && effectiveScope === "file" && renderChapterPreview()}
        {/* AQU-965: the same warning on the format-list side — a scripture
            file's chapter stitch has no Audio card to carry it. */}
        {!isDubbingFile
          && (format === "audio-by-character" || format === "audio-episode" || format === "audio-by-line" || format === "audio-chapter")
          && effectiveScope === "file" && renderUnvalidatedAudioNote()}

        {/* Lossy warning banner */}
        {isLossy && (
          <div
            className="flex items-start gap-2 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-800/40 px-3 py-2.5 text-xs text-amber-700 dark:text-amber-300"
            role="note"
            aria-label={t("importExport.dialog.lossyWarningAriaLabel")}
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t("importExport.dialog.lossyWarningText")}
            </span>
          </div>
        )}

        {/* Advanced section: plain-text dump */}
        <details
          open={advancedOpen}
          onToggle={(e) => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
          className="group"
        >
          <summary className="text-xs font-medium text-muted-foreground select-none list-none flex items-center gap-1 hover:text-foreground transition-colors">
            <span
              className={
                "inline-block " +
                (advancedOpen ? "rotate-90 rtl:-rotate-90" : "rotate-0")
              }
              aria-hidden="true"
            >
              ›
            </span>
            {t("importExport.dialog.advanced")}
          </summary>
          <div className="mt-2.5 flex flex-col gap-2.5 ps-3 border-s border-border/40">
            {/* Plain-text dump — shares the `format` state with the main list
                above, but lives in its own RadioGroup wrapper since Base UI
                radios need a group ancestor. */}
            <RadioGroup
              value={format}
              onValueChange={(value) => setFormat(value as ExportFormat)}
              aria-label={t("importExport.dialog.advancedFormatsAriaLabel")}
            >
            <label
              className={
                "flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors " +
                (format === "plain-text-dump"
                  ? "bg-accent/60 ring-1 ring-ring/20"
                  : "hover:bg-accent/40")
              }
            >
              <RadioGroupItem
                value="plain-text-dump"
                className="mt-0.5 shrink-0"
                aria-label={t("importExport.dialog.formatOptionAriaLabel", { label: t("importExport.format.plainTextDump.label"), ext: ".txt" })}
              />
              <span className="flex flex-col gap-0.5 min-w-0">
                <span className="text-sm font-medium leading-tight flex items-baseline gap-1.5 flex-wrap">
                  {t("importExport.format.plainTextDump.label")}
                  <span className="text-xs text-muted-foreground font-normal font-mono">.txt</span>
                  <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold">
                    {t("importExport.dialog.lossyBadge")}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground leading-relaxed">
                  <RichMessage
                    k="importExport.dialog.plainTextDumpDetail"
                    values={{ whatThisLoses: <strong className="font-medium text-foreground/70">{t("importExport.dialog.whatThisLoses")}</strong> }}
                  />
                </span>
                {format === "plain-text-dump" && (
                  <label className="flex items-center gap-1.5 mt-1">
                    <Checkbox
                      checked={dumpIncludeRefs}
                      onCheckedChange={(checked) => setDumpIncludeRefs(checked === true)}
                    />
                    <span className="text-xs text-muted-foreground">
                      <RichMessage
                        k="importExport.dialog.prefixWithRef"
                        // i18n-exempt machine-readable USFM reference sample
                        values={{ example: <code className="font-mono">GEN 1:1</code> }}
                      />
                    </span>
                  </label>
                )}
              </span>
            </label>
            {/* AQU-441: Metadata spreadsheet — cast, camera angle, cell ref */}
            <label
              className={
                "flex items-start gap-2.5 rounded-xl px-2.5 py-2 transition-colors " +
                (format === "metadata-csv"
                  ? "bg-accent/60 ring-1 ring-ring/20"
                  : "hover:bg-accent/40")
              }
            >
              <RadioGroupItem
                value="metadata-csv"
                className="mt-0.5 shrink-0"
                aria-label={t("importExport.dialog.formatOptionAriaLabel", { label: t("importExport.format.metadataCsv.label"), ext: ".csv" })}
              />
              <span className="flex flex-col gap-0.5 min-w-0">
                <span className="text-sm font-medium leading-tight flex items-baseline gap-1.5 flex-wrap">
                  {t("importExport.format.metadataCsv.label")}
                  <span className="text-xs text-muted-foreground font-normal font-mono">.csv</span>
                </span>
                <span className="text-xs text-muted-foreground leading-relaxed">
                  {t("importExport.format.metadataCsv.description")}
                </span>
              </span>
            </label>
            </RadioGroup>
          </div>
        </details>
          </div>
        </details>

        {/* Status feedback */}
        {/* i18n-exempt "idle" is an export-status kind tag, not copy */}
        {status.kind !== "idle" && (
          <div
            ref={statusRef}
            role="status"
            aria-live="polite"
            className={
              "flex items-start gap-2 rounded-xl px-3 py-2.5 text-sm " +
              (status.kind === "error"
                ? "bg-destructive/10 text-destructive"
                : status.kind === "ok" || status.kind === "ok-lossy"
                  ? "bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-400"
                  : "bg-muted/60 text-muted-foreground")
            }
          >
            {/* i18n-exempt "busy" is an export-status kind tag, not copy */}
            {status.kind === "busy" && (
              <Spinner className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            )}
            {/* i18n-exempt "ok" is an export-status kind tag, not copy */}
            {(status.kind === "ok" || status.kind === "ok-lossy") && (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            {/* i18n-exempt "error" is an export-status kind tag, not copy */}
            {status.kind === "error" && (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="flex flex-col gap-1">
              <span>{status.msg}</span>
              {/* i18n-exempt "busy" is an export-status kind tag, not copy */}
              {status.kind === "busy" && episodeRunning && (
                <span data-testid="export-keeps-running">{t("importExport.status.exportKeepsRunning")}</span>
              )}
              {/* i18n-exempt "error" is an export-status kind tag, not copy */}
              {status.kind === "error" && idmlRecovery && (
                <span className="flex flex-wrap items-center gap-2 pt-1">
                  {idmlUnplacedCount > 0 && onPlaceIdmlTranslations && (
                    <Button
                      type="button"
                      onClick={() => { void placeTranslations() }}
                      disabled={placingTranslations}
                    >
                      {t("importExport.dialog.placeIdmlTranslations")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      downloadBlob(
                        new Blob([idmlRecovery.bytes], {
                          type: "application/vnd.adobe.indesign-idml-package",
                        }),
                        idmlRecovery.downloadName,
                      )
                    }}
                  >
                    {t("importExport.dialog.downloadOriginalUnchanged")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { void repairCopy() }}
                    disabled={!onRepairIdmlCopy || repairingCopy}
                  >
                    {t("importExport.dialog.repairByReimporting")}
                  </Button>
                </span>
              )}
              {status.kind === "ok" && pdfWordFallback && (
                <span className="pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      void (async () => {
                        const { exportDocxFromLines } = await import("@/lib/export/exporters/docx-from-lines")
                        downloadBlob(await exportDocxFromLines(pdfWordFallback.cells, { lang: targetLanguageCode ?? undefined }), pdfWordFallback.name)
                      })()
                    }}
                  >
                    {t("importExport.dialog.pdfOrDownloadWord")}
                  </Button>
                </span>
              )}
              {status.kind === "ok-lossy" && (
                <span className="flex items-start gap-1 text-amber-600 dark:text-amber-400 text-xs font-medium">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                  {t("importExport.dialog.lossyVerseCount", { count: status.lossyVerseCount })}
                </span>
              )}
            </span>
          </div>
        )}

        {/* Inline-style fidelity report: formatting the export could not keep.
            Word paragraphs that lost a look (AQU-2539) get a note of their own,
            headed in plain words; every other warning keeps the first one. */}
        {/* i18n-exempt "ok" is an export-status kind tag, not copy */}
        {(status.kind === "ok" || status.kind === "ok-lossy") && ([
          [fidelityWarnings.filter((w) => w.kind !== "look-lost"), "importExport.dialog.fidelityWarningsHeader"],
          [fidelityWarnings.filter((w) => w.kind === "look-lost"), "importExport.dialog.lookLostHeader"],
        ] as const).map(([list, header]) => list.length > 0 && (
          <div
            key={header}
            role="note"
            className="flex flex-col gap-1 rounded-xl bg-amber-50 px-3 py-2.5 text-xs text-amber-700 dark:bg-amber-950/30 dark:text-amber-400"
          >
            <span className="flex items-center gap-1 font-medium">
              <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
              {t(header, { count: list.length })}
            </span>
            <ul className="ms-4 list-disc space-y-0.5">
              {list.slice(0, 6).map((w, i) => (
                <li key={i}>
                  <span className="font-medium">{w.segment}</span>: {w.detail}
                </li>
              ))}
              {list.length > 6 && <li>{t("importExport.dialog.andMore", { count: list.length - 6 })}</li>}
            </ul>
          </div>
        ))}
        <ExtensionExports projectId={projectId} fileId={activeFileId} lane={targetLang ?? ""} getToken={getToken} onBeforeNavigate={() => handleOpenChange(false)} />
        </>
        )}
        </DialogBody>

        <DialogFooter>
          {!canExport ? (
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              {t("common.close")}
            </Button>
          ) : (
            <>
              <Button
                variant={isDone ? "default" : "outline"}
                onClick={() => handleOpenChange(false)}
                disabled={isBusy}
              >
                {isDone ? t("common.done") : t("common.cancel")}
              </Button>
              <Button
                onClick={() => handleExport()}
                disabled={!activeFileId || isBusy}
                aria-busy={isBusy}
                variant={isDone ? "outline" : "default"}
              >
                {isBusy ? (
                  <Spinner aria-hidden="true" />
                ) : (
                  <Download className="h-4 w-4" aria-hidden="true" />
                )}
                {isBusy ? t("importExport.status.exporting") : isDone ? t("importExport.dialog.exportAgain") : t("nav.workspaceActions.export")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
      <AlertDialog open={lineSplitOffer != null} onOpenChange={(next) => { if (!next) setLineSplitOffer(null) }}>
        <AlertDialogContent data-testid="export-line-split">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("importExport.dialog.lineSplitTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {lineSplitOffer &&
                t("importExport.dialog.lineSplitBody", {
                  count: lineSplitOffer.parts,
                  // i18n-exempt "MB" is a unit symbol
                  size: `${formatNumber(Math.max(1, Math.round(lineSplitOffer.bytes / 1_000_000)), locale)} MB`,
                })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <Button
              variant="outline"
              data-testid="export-line-split-whole"
              onClick={async () => {
                setLineSplitOffer(null)
                // Where the browser can, the one file is written straight to
                // disk (asked here, inside the click); elsewhere it is built
                // in the tab, as the person chose.
                const sink = await pickZipFile(`${buildExportStem(false)}_audio-by-line.zip`)
                if (sink === "cancelled") return
                void handleExport("audio-by-line", { lineChoice: "whole", lineSink: sink ?? undefined })
              }}
            >
              {t("importExport.dialog.lineSplitWhole")}
            </Button>
            <AlertDialogAction
              data-testid="export-line-split-parts"
              onClick={() => {
                setLineSplitOffer(null)
                void handleExport("audio-by-line", { lineChoice: "split" })
              }}
            >
              {lineSplitOffer && t("importExport.dialog.lineSplitParts", { count: lineSplitOffer.parts })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={episodeConfirmOpen} onOpenChange={setEpisodeConfirmOpen}>
        <AlertDialogContent data-testid="export-episode-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("importExport.dialog.episodeConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {episodeEstimateText} {t("importExport.dialog.episodeConfirmCloseNote")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setEpisodeConfirmOpen(false)
                void handleExport("audio-episode", { confirmed: true })
              }}
            >
              {t("importExport.dialog.episodeConfirmStart")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  )
}
