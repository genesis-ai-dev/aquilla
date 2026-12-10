/**
 * What the migration reads from a Codex project. The reading itself is done
 * with Node's file system in `scripts/partner-integrations/biblica/codex-migration/`;
 * everything in this folder works on these shapes and runs anywhere the app does.
 */

import type { CodexNotebookFile } from "@/lib/codex-editor/types"

export interface CodexFilePair {
  /** Basename shared by the `.source` and `.codex` notebooks. */
  readonly stem: string
  readonly source: CodexNotebookFile
  readonly target?: CodexNotebookFile
  readonly displayName: string
  readonly originalName: string
  readonly originalHash: string
  readonly textDirection?: "ltr" | "rtl"
}

export interface CodexProject {
  readonly dir: string
  /** Codex's own project id, which namespaces every id this migration derives. */
  readonly legacyId: string
  readonly name: string
  readonly sourceLanguageTag?: string
  readonly targetLanguageTag?: string
  readonly pairs: readonly CodexFilePair[]
  /** `.project/comments.json`, unparsed. */
  readonly comments?: unknown
  readonly git?: { readonly head: string; readonly dirtyFiles: number; readonly remote?: string }
}

/** The InDesign package a Codex notebook was imported from, found by its sha256. */
export interface OriginalPackage {
  readonly path: string
  readonly name: string
  readonly sha256: string
  readonly bytes: Uint8Array
}
