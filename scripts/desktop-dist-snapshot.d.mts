/** One archivable entry's published path, e.g. "assets/app-chunk-x.js". */
export interface DesktopDistReport {
  schemaVersion: number
  generatedAt: string
  /** The build the snapshot was taken from, relative to cwd. */
  source: string
  /** Where the snapshot landed, relative to cwd. */
  snapshot: string
  fileCount: number
  /** Total uncompressed bytes of the snapshot's files. */
  bytes: number
  files: string[]
}

export interface TreeSummary {
  fileCount: number
  bytes: number
  files: string[]
}

export interface ArchiveComparison {
  /** Tree members the archive left out — a lazy chunk a browser check cannot catch. */
  missing: string[]
  /** Archive members the tree does not have — retained browser history. */
  extra: string[]
  ok: boolean
}

export interface SnapshotOptions {
  distDir: string
  outDir?: string
  now?: Date
  log?: Pick<Console, "log">
}

export const DESKTOP_DIST_DIR: string
export const SNAPSHOT_SCHEMA_VERSION: number

export function reportPathFor(outDir: string): string
export function treeFiles(dir: string): string[]
export function treeSummary(dir: string): TreeSummary
export function parseTarMembers(stdout: string): string[]
export function compareTreeToArchive(input: { files: string[]; members: string[] }): ArchiveComparison
export function snapshotDesktopDist(options: SnapshotOptions): DesktopDistReport
