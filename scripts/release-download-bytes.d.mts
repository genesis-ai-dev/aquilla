/** Types for scripts/release-download-bytes.mjs (AQU-2994). */

export interface TreeEntry {
  /** Published path relative to the tree root, e.g. "assets/app-chunk-x.js". */
  path: string
  bytes: number
  gzip: number
  /** sha256 of the file's bytes; null when the file could not be read. */
  sha: string | null
  /** sha256 after hashed asset references inside it are normalized; null when unreadable. */
  normalizedSha: string | null
  unreadable: boolean
}

export interface Tree {
  root: string
  files: Map<string, TreeEntry>
  unreadable: string[]
  present: boolean
}

export interface ClassifiedTrees {
  identical: TreeEntry[]
  changed: TreeEntry[]
  added: TreeEntry[]
  removed: TreeEntry[]
  renamed: (TreeEntry & { from: string })[]
}

export interface TreeStatus {
  dir: string
  present: boolean
  complete: boolean
  fileCount: number
  unreadable: string[]
}

export interface EntrySummary {
  file: string
  present: boolean
  files: string[]
  gzip: number
  bytes: number
}

export interface DownloadReport {
  schemaVersion: number
  generatedAt: string
  comparison: "exact"
  baseline: TreeStatus
  candidate: TreeStatus
  full: { fileCount: number; bytes: number; gzip: number }
  incremental: {
    reusedFiles: number
    changedFiles: number
    addedFiles: number
    removedFiles: number
    renamedFiles: number
    gzip: number
    bytes: number
    executableFiles: number
    executableGzip: number
    changedUrls: string[]
    renames: { from: string; to: string; gzip: number }[]
    removedUrls: string[]
  }
  entry: EntrySummary
  /** Diagnostic estimate, never subtracted from `incremental`. */
  referenceOnly: { estimate: true; note: string; files: number; gzip: number }
}

export const REPORT_SCHEMA_VERSION: number
export const EXECUTABLE_EXTENSIONS: Set<string>
export const METADATA_PATHS: Set<string>

export function isExecutableAsset(relativePath: string): boolean
export function treeFiles(dir: string): string[]
export function gzipBytes(buffer: Buffer): number
export function hashBytes(buffer: Buffer): string
export function normalizeHashedReferences(buffer: Buffer): Buffer
export function readTree(dir: string): Tree
export function compareTrees(input: { baseline: Tree; candidate: Tree }): ClassifiedTrees
export function referenceOnlyMatches(input: { baseline: Tree; transferred: TreeEntry[] }): TreeEntry[]
export function entrySummary(tree: Tree, entryFile?: string): EntrySummary
export function measureDownload(options: {
  baselineDir: string
  candidateDir: string
  entryFile?: string
  now?: Date
}): DownloadReport
export function metadataOnlyViolations(report: DownloadReport): string[]
export function assertBaselineOutsideInputTree(input: { baselineDir: string; inputRoot: string }): void
export function formatReportMarkdown(report: DownloadReport): string
export function runCli(
  argv: string[],
  options?: { log?: Pick<Console, "log">; env?: NodeJS.ProcessEnv },
): { report: DownloadReport; violations: string[]; ok: boolean }
