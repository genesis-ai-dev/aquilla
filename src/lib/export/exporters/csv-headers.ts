// The header row of every CSV/TSV file the app writes with the spreadsheet
// formula guard (csv-safety.ts). Each exporter writes its header from here,
// and the import side recognises "one of our files" by these same rows
// (isOurExportHeader), so the two cannot drift apart (AQU-1311, q124).
//
// All are fixed English column names on purpose: these files are filtered and
// read by position in spreadsheets. Not listed: the people-and-access CSV,
// whose header is translated into the viewer's language, and the analysis
// report, which opens with title rows instead of a header. Their apostrophes
// are kept on import, as for any file that is not one of ours.

/** File export, CSV and TSV (csv.ts, tsv.ts). */
export const BILINGUAL_CSV_HEADER = ["id", "source", "target"] as const

/** Voice and camera metadata export (metadata-csv.ts). */
export const METADATA_CSV_HEADER = ["cell_ref", "voice", "camera_state"] as const

/** Glossary / terminology export (terminology/csv.ts). */
export const GLOSSARY_CSV_HEADER = ["sourceTerm", "rendering", "status", "notes"] as const

/** Per-file progress export (progress/progress-csv.ts). */
export const PROGRESS_CSV_HEADER = ["File", "Filled", "Approved", "Total cells", "Word count"] as const

/** Plan board export (progress/plan-csv.ts). */
export const PLAN_CSV_HEADER = [
  "Unit",
  "Status",
  "Target date",
  "Marked done",
  "Marked done by",
  "Translated %",
  "Validated %",
  "Audio recorded %",
  "Audio validated %",
  "Last activity",
] as const

/** Comments export (comments/comments-csv.ts). */
export const COMMENTS_CSV_HEADER = [
  "Project",
  "File",
  "Reference",
  "Scope",
  "Thread",
  "Message",
  "Reply to",
  "Author",
  "Created",
  "Updated",
  "Resolved",
  "Deleted",
  "Comment",
] as const

/** Per-line audio export's manifest, one track, as exports before AQU-2488
 *  wrote it (still recognised, so an older zip's list reads back). */
export const AUDIO_MANIFEST_HEADER = ["file", "line", "character", "start", "end", "start_seconds", "end_seconds", "cell_id"] as const

/** …and when that archive had a folder per track. */
export const AUDIO_MANIFEST_FOLDERED_HEADER = ["file", "track", "line", "character", "start", "end", "start_seconds", "end_seconds", "cell_id"] as const

/** AQU-2488: every audio export's manifest.csv (export/as-heard/write.ts,
 *  `manifestCsv`): the `track` column when the files are in a folder per
 *  track, `also_lines` on a Clips export. */
export function audioManifestHeader(layout: { trackColumn?: boolean; alsoLines?: boolean }): string[] {
  return [
    "file", ...(layout.trackColumn ? ["track"] : []), "line", "character", "start", "end", "start_seconds", "end_seconds",
    "source_start", "source_end", "source_start_seconds", "source_end_seconds", "cell_id",
    "reference", "piece", "take", "approved", "note", ...(layout.alsoLines ? ["also_lines"] : []),
  ]
}

/** AQU-2488: the audio exports' shared-lines.csv. */
export const AUDIO_SHARED_LINES_HEADER = ["line", "cell_id", "file", "note"] as const

/** AQU-2488: the audio exports' not-exported.csv. */
export const AUDIO_NOT_EXPORTED_HEADER = ["line", "character", "reason", "track", "reference", "take", "cell_id"] as const

/** Every header above: a file whose first row is one of these is ours. */
export const OUR_EXPORT_HEADERS: ReadonlyArray<readonly string[]> = [
  BILINGUAL_CSV_HEADER,
  METADATA_CSV_HEADER,
  GLOSSARY_CSV_HEADER,
  PROGRESS_CSV_HEADER,
  PLAN_CSV_HEADER,
  COMMENTS_CSV_HEADER,
  AUDIO_MANIFEST_HEADER,
  AUDIO_MANIFEST_FOLDERED_HEADER,
  ...[false, true].flatMap((trackColumn) => [false, true].map((alsoLines) => audioManifestHeader({ trackColumn, alsoLines }))),
  AUDIO_SHARED_LINES_HEADER,
  AUDIO_NOT_EXPORTED_HEADER,
]
