// An InDesign file as its pages: the page size, frames, master items and
// running headers of the package, with the text an export writes now set into
// them by the browser (lib/document-preview/paged). Drawn in the same kind of
// sandboxed frame as the other document previews.
//
// Clicking a line takes the editor to its cell, and the page of the cell the
// editor is on is kept in view. Pages that are not drawn as InDesign would draw
// them carry a flag saying why.

import { useMemo, useState } from "react"
import { BookOpen, ZoomIn, ZoomOut } from "lucide-react"
import { Link } from "react-router-dom"
import { Button } from "@/components/ui/button"
import type { CellData } from "@/hooks/useCells"
import { stepPagedZoom, writePagedPreviewPrefs, type PagedPreviewPrefs } from "@/lib/document-preview/paged-view"
import type { PagedPageNote } from "@/lib/document-preview/renderers"
import { useT } from "@/lib/i18n/I18nProvider"
import { orgSettingsPath } from "@/lib/navigation/org-paths"
import { PREVIEW_FRAME_SHELL } from "./frame-shell"
import { usePagedIdmlPreview } from "./usePagedIdmlPreview"

const NOTE_KEYS = {
  overset: "documentPreview.note.overset",
  "linked-image": "documentPreview.note.linkedImage",
  unsupported: "documentPreview.note.unsupported",
  "missing-font": "documentPreview.note.missingFont",
} as const satisfies Record<PagedPageNote, string>

/** Names shown in the missing-fonts notice; the organization's Fonts page lists the rest. */
const NAMED_FONTS = 4

export interface PagedIdmlPreviewProps {
  projectId: string
  fileId: string
  fileName?: string
  orgId?: number | null
  lane?: string
  cells: CellData[]
  cellsLoading: boolean
  getToken: (fileId: string) => Promise<string | null>
  activeCellId?: string | null
  onJumpToCell?: (cellId: string) => void
  prefs: PagedPreviewPrefs
}

export function PagedIdmlPreview(props: PagedIdmlPreviewProps) {
  const { orgId, prefs, onJumpToCell } = props
  const t = useT()
  const [doc, setDoc] = useState<Document | null>(null)
  const labels = useMemo(() => ({
    page: (name: string) => t("documentPreview.page", { name }),
    note: (note: PagedPageNote) => t(NOTE_KEYS[note]),
  }), [t])
  const state = usePagedIdmlPreview({
    doc,
    projectId: props.projectId,
    fileId: props.fileId,
    fileName: props.fileName,
    orgId,
    lane: props.lane,
    getToken: props.getToken,
    cells: props.cells,
    cellsLoading: props.cellsLoading,
    activeCellId: props.activeCellId,
    onPickCell: onJumpToCell,
    spreads: prefs.spreads,
    zoom: prefs.zoom,
    labels,
  })

  const open = state.status === "open" ? state : null
  const waiting = state.status === "loading" || (open !== null && open.phase !== "ready")
  const message =
    state.status === "forbidden" ? t("documentPreview.forbidden")
      : state.status === "missing" ? t("documentPreview.missing")
        : state.status === "error" ? t("documentPreview.error")
          : state.status === "failed" ? t("documentPreview.pagesFailed")
            : open?.phase === "composing" ? t("documentPreview.composing")
              : waiting ? t("common.loading")
                : null
  const missing = open ? open.fonts.filter((font) => font.source === "missing") : []
  const failed = message !== null && !waiting

  return (
    <>
      <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">{t("documentPreview.hint.idmlPages")}</p>
      <div className="flex items-center gap-1 border-b px-2 py-1" data-testid="document-preview-page-tools">
        <Button
          type="button"
          variant={prefs.zoom === "fit" ? "secondary" : "ghost"}
          size="xs"
          aria-pressed={prefs.zoom === "fit"}
          onClick={() => writePagedPreviewPrefs({ zoom: "fit" })}
        >
          {t("documentPreview.view.fit")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("documentPreview.view.zoomOut")}
          onClick={() => writePagedPreviewPrefs({ zoom: stepPagedZoom(prefs.zoom, -1) })}
        >
          <ZoomOut />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("documentPreview.view.zoomIn")}
          onClick={() => writePagedPreviewPrefs({ zoom: stepPagedZoom(prefs.zoom, 1) })}
        >
          <ZoomIn />
        </Button>
        <Button
          type="button"
          variant={prefs.spreads ? "secondary" : "ghost"}
          size="xs"
          aria-pressed={prefs.spreads}
          onClick={() => writePagedPreviewPrefs({ spreads: !prefs.spreads })}
        >
          <BookOpen data-icon="inline-start" />
          {t("documentPreview.view.spreads")}
        </Button>
        <span role="status" className="ms-auto truncate text-xs text-muted-foreground">
          {open?.phase === "ready"
            ? open.updating ? t("documentPreview.updating") : t("documentPreview.pageCount", { count: open.pages })
            : null}
        </span>
      </div>
      {open && open.behind > 0 && !open.updating ? (
        <p role="status" className="border-b bg-muted/40 px-3 py-1.5 text-xs text-foreground" data-testid="document-preview-behind">
          {t("documentPreview.behind")}
        </p>
      ) : null}
      {open && open.approximated > 0 ? (
        <p className="border-b px-3 py-1.5 text-xs text-muted-foreground" data-testid="document-preview-approximated">
          {t("documentPreview.approximated", { count: open.approximated })}
        </p>
      ) : null}
      {missing.length > 0 ? (
        <p className="border-b px-3 py-1.5 text-xs text-muted-foreground" data-testid="document-preview-missing-fonts">
          {t("documentPreview.missingFonts", {
            count: missing.length,
            names: missing.slice(0, NAMED_FONTS).map((font) => `${font.face.family} ${font.face.style}`).join(", ")
              + (missing.length > NAMED_FONTS ? ", …" : ""),
          })}
          {orgId != null ? (
            <>
              {" "}
              <Link to={orgSettingsPath(orgId, "fonts")} className="font-medium text-foreground underline underline-offset-2">
                {t("documentPreview.openFonts")}
              </Link>
            </>
          ) : null}
        </p>
      ) : null}
      {message ? (
        <p role="status" aria-busy={waiting} className="p-4 text-sm text-muted-foreground">{message}</p>
      ) : null}
      {/* The frame is there from the start: the engine measures words in it before any page is shown. */}
      <div className={failed ? "hidden" : "min-h-0 flex-1"}>
        <iframe
          title={t("documentPreview.frameTitle")}
          data-testid="document-preview-frame"
          sandbox="allow-same-origin"
          srcDoc={PREVIEW_FRAME_SHELL}
          className="h-full w-full border-0"
          onLoad={(event) => setDoc(event.currentTarget.contentDocument)}
        />
      </div>
    </>
  )
}
