// Messages between the page and the paged preview's worker.
//
// The worker holds the package, its layout and the width cache for as long as
// the preview is open. The page holds what only it can: the fonts, and so the
// answer to "how wide is this word". That makes the channel two-way: the page
// calls the worker, and while a call is running the worker may ask the page to
// measure text.

import type { PagedPatch } from "./document"
import type { MeasureAnswer, MeasureAsk, PagedChanged, PagedLayout, PagedOpened, PagedPages } from "./engine"

export type PagedWorkerCall =
  | { readonly method: "open"; readonly bytes: ArrayBuffer }
  | { readonly method: "compose"; readonly patches: readonly PagedPatch[]; readonly fontsChanged: boolean }
  | { readonly method: "patch"; readonly patches: readonly PagedPatch[] }
  | { readonly method: "pages"; readonly indexes: readonly number[] }
  | { readonly method: "locate"; readonly key: string }

export interface PagedWorkerResults {
  open: PagedOpened
  compose: PagedLayout
  patch: PagedChanged
  pages: PagedPages
  locate: number
}

export type PagedWorkerRequest =
  | ({ readonly type: "call"; readonly id: number } & PagedWorkerCall)
  | { readonly type: "measured"; readonly id: number; readonly answer: MeasureAnswer }
  | { readonly type: "measure-failed"; readonly id: number; readonly message: string }

export type PagedWorkerResponse =
  | { readonly type: "result"; readonly id: number; readonly result: PagedWorkerResults[keyof PagedWorkerResults] }
  | { readonly type: "error"; readonly id: number; readonly message: string }
  | { readonly type: "measure"; readonly id: number; readonly ask: MeasureAsk }
