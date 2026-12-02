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

/** Per-line audio export's manifest, one track (export/audio-per-line.ts). */
export const AUDIO_MANIFEST_HEADER = ["file", "line", "character", "start", "end", "start_seconds", "end_seconds", "cell_id"] as const

/** Per-line audio export's manifest when the archive has a folder per track. */
export const AUDIO_MANIFEST_FOLDERED_HEADER = ["file", "track", "line", "character", "start", "end", "start_seconds", "end_seconds", "cell_id"] as const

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
]
