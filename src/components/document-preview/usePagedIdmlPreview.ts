// The paged InDesign preview's data and its engine, for one frame.
//
// The original package is fetched once per file and handed to a worker, which
// keeps it as a compact layout model. After that an edit costs the changed
// cells' slot texts and the paragraphs they are in; nothing is exported and
// nothing is fetched (lib/document-preview/paged/controller.ts).
//
// Cells are handed over in an effect and compared there by identity; this
// hook reads nothing from them while rendering.

import { useEffect, useRef, useState } from "react"
import type { CellData } from "@/hooks/useCells"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import {
  createPagedPreviewController,
  type PagedPreviewController,
  type PagedPreviewStatus,
} from "@/lib/document-preview/paged/controller"
import { fidelityReport, type FidelitySample } from "@/lib/document-preview/paged/fidelity"
import type { PagedPageNote } from "@/lib/document-preview/renderers"
import { fetchOrgFontBytes, fetchOrgFonts } from "@/lib/org-fonts/api"
import { writeNeededFaces } from "@/lib/org-fonts/needed-faces"
import { normalizePartnerIdmlTargetHtml } from "@/lib/partners/registry"
import { SourceExportError, fetchSourceSidecar } from "@/lib/sync/source-export"

export type PagedIdmlPreviewState =
  /** Fetching the original. */
  | { status: "loading" }
  /** As in useDocumentPreview. `failed`: the package was read but its pages could not be set. */
  | { status: "forbidden" | "missing" | "error" | "failed" }
  | ({ status: "open" } & PagedPreviewStatus)

export interface PagedIdmlPreviewLabels {
  page: (name: string) => string
  note: (note: PagedPageNote) => string
}

interface Held {
  key: string
  controller: PagedPreviewController
}

export function usePagedIdmlPreview(args: {
  /** The preview frame's document, once the frame has loaded. */
  doc: Document | null
  projectId: string
  fileId: string
  fileName?: string
  /** The organization whose font library the pages are set in. */
  orgId?: number | null
  lane?: string
  getToken: (fileId: string) => Promise<string | null>
  /** The file's cells. Nothing is set until the whole file is here: a partial one would show source for the rest. */
  cells: CellData[]
  cellsLoading: boolean
  /** The cell the editor is on: its lines are highlighted and its page is brought into view. */
  activeCellId?: string | null
  /** A line of this cell was clicked on a page. */
  onPickCell?: (cellId: string) => void
  /** Facing pages side by side. */
  spreads: boolean
  /** `fit`: as wide as the frame; a number: that fraction of real size. */
  zoom: "fit" | number
  labels: PagedIdmlPreviewLabels
}): PagedIdmlPreviewState {
  const { doc, projectId, fileId, fileName, orgId, lane, getToken, cells, cellsLoading, activeCellId, onPickCell, spreads, zoom, labels } = args
  const { session } = useFrontierSession()
  const key = `${projectId}:${fileId}:${lane ?? ""}`
  const [state, setState] = useState<{ key: string; value: PagedIdmlPreviewState } | null>(null)
  const [held, setHeld] = useState<Held | null>(null)

  // What the engine calls back into or reads late. Kept current without restarting the engine:
  // a refreshed session token or a new callback identity must not set 260 pages again.
  const latest = useRef({ jwt: session?.jwt ?? null, onPickCell, labels, fileName })
  useEffect(() => {
    latest.current = { jwt: session?.jwt ?? null, onPickCell, labels, fileName }
  }, [session?.jwt, onPickCell, labels, fileName])

  useEffect(() => {
    if (!doc) return
    let cancelled = false
    let controller: PagedPreviewController | null = null
    void (async () => {
      let bytes: ArrayBuffer
      try {
        // `preview: true` is gated on read access to the file, not on the export floor (AQU-2930).
        bytes = await fetchSourceSidecar({ projectId, fileId, getToken, preview: true, ...(lane ? { targetLang: lane } : {}) })
      } catch (error) {
        if (cancelled) return
        const code = error instanceof SourceExportError ? error.status : undefined
        setState({ key, value: { status: code === 403 ? "forbidden" : code === 404 ? "missing" : "error" } })
        return
      }
      if (cancelled) return
      const made = createPagedPreviewController({
        doc,
        bytes,
        fonts: {
          // Without an organization or a session there is no library: the pages use what the device has.
          list: async () => {
            const { jwt } = latest.current
            return jwt && orgId != null ? (await fetchOrgFonts(jwt, orgId, projectId)).fonts : []
          },
          bytes: (font) => {
            const { jwt } = latest.current
            if (!jwt || orgId == null) return Promise.reject(new Error("no session"))
            return fetchOrgFontBytes(jwt, orgId, font.id, projectId)
          },
        },
        labels: {
          page: (name) => latest.current.labels.page(name),
          note: (note) => latest.current.labels.note(note),
        },
        normalizeTargetHtml: normalizePartnerIdmlTargetHtml,
        onStatus: (status) => {
          if (cancelled) return
          setState({ key, value: status.phase === "failed" ? { status: "failed" } : { status: "open", ...status } })
        },
        onPickCell: (cellId) => latest.current.onPickCell?.(cellId),
        // The organization's Fonts page lists what this file needs beside what is uploaded.
        onFaces: (faces) => {
          if (orgId != null) writeNeededFaces(orgId, latest.current.fileName ?? "", faces)
        },
        ...(import.meta.env.DEV
          ? { onTimings: (step, timings) => console.debug("[paged-preview]", step, timings) }
          : {}),
      })
      controller = made
      setHeld({ key, controller: made })
      if (import.meta.env.DEV) {
        // The fidelity check (lib/document-preview/paged/fidelity.ts) is run from the console.
        window.__pagedPreview = {
          pageTexts: () => made.pageTexts(),
          fidelity: async (samples: readonly FidelitySample[]) => fidelityReport(await made.pageTexts(), samples),
        }
      }
    })()
    return () => {
      cancelled = true
      controller?.destroy()
      if (import.meta.env.DEV) delete window.__pagedPreview
    }
  }, [doc, key, projectId, fileId, lane, getToken, orgId])

  const controller = held?.key === key ? held.controller : null

  useEffect(() => {
    if (controller && !cellsLoading) controller.setCells(cells)
  }, [controller, cells, cellsLoading])

  useEffect(() => {
    controller?.setView({ spreads, zoom })
  }, [controller, spreads, zoom])

  useEffect(() => {
    controller?.setActiveCell(activeCellId ?? null, true)
  }, [controller, activeCellId])

  return state?.key === key ? state.value : { status: "loading" }
}

declare global {
  interface Window {
    /** Dev builds only: the open paged preview, for the fidelity check. */
    __pagedPreview?: {
      pageTexts: () => Promise<unknown>
      fidelity: (samples: readonly FidelitySample[]) => Promise<unknown>
    }
  }
}
