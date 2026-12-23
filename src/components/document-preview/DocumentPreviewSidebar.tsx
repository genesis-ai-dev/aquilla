// The document preview panel: a Word or PowerPoint file laid out as the
// document it is, or an InDesign file as its pages (PagedIdmlPreview) or as
// its text in reading order, with the translation typed so far in place of the
// source, beside the editor's table.
//
// Word, PowerPoint and InDesign-as-text show the file an export writes now,
// built in the browser from the stored original (useDocumentPreview) and drawn
// by a rendering library (lib/document-preview/renderers.ts). InDesign-as-pages
// sets the same text into the package's own page layout without exporting.

import { useState } from "react"
import { FileSearch, X } from "lucide-react"
import { RightSidebarPanel } from "@/components/RightSidebarPanel"
import { Button } from "@/components/ui/button"
import type { CellData } from "@/hooks/useCells"
import type { DocumentPreviewKind } from "@/lib/document-preview/build"
import { usePagedPreviewPrefs, writePagedPreviewPrefs } from "@/lib/document-preview/paged-view"
import { useT } from "@/lib/i18n/I18nProvider"
import { DocumentPreviewFrame } from "./DocumentPreviewFrame"
import { PagedIdmlPreview } from "./PagedIdmlPreview"
import { useDocumentPreview } from "./useDocumentPreview"

export interface DocumentPreviewSidebarProps {
  kind: DocumentPreviewKind
  projectId: string
  fileId: string
  /** Names the file on the organization's Fonts page, beside the fonts it needs. */
  fileName?: string
  /** The organization whose uploaded fonts an InDesign file's pages are set in. */
  orgId?: number | null
  lane?: string
  targetLanguage?: string | null
  cells: CellData[]
  /** True until the store holds the whole file. */
  cellsLoading: boolean
  getToken: (fileId: string) => Promise<string | null>
  /** The cell the editor is on. An InDesign file's pages follow it. */
  activeCellId?: string | null
  /** Take the editor to a cell: a line of it was clicked on a page. */
  onJumpToCell?: (cellId: string) => void
  onClose: () => void
}

export function DocumentPreviewSidebar(props: DocumentPreviewSidebarProps) {
  const { kind, onClose } = props
  const t = useT()
  const prefs = usePagedPreviewPrefs()
  const pages = kind === "idml" && prefs.mode === "pages"

  return (
    <RightSidebarPanel
      storageKey="document-preview"
      defaultWidth={520}
      minWidth={320}
      maxWidth={1100}
      className="hidden sm:flex"
      resizeLabel={t("documentPreview.resize")}
    >
      <section aria-label={t("common.preview")} className="flex h-full w-full flex-col border-s bg-card text-sm" data-testid="document-preview-panel">
        <div className="flex items-center justify-between gap-2 border-b p-2">
          <div className="flex min-w-0 items-center gap-1.5 font-medium">
            <FileSearch className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span>{t("common.preview")}</span>
          </div>
          <div className="flex items-center gap-1">
            {kind === "idml" ? (
              <div role="group" aria-label={t("documentPreview.mode.label")} className="flex items-center gap-0.5" data-testid="document-preview-mode">
                {(["pages", "text"] as const).map((mode) => (
                  <Button
                    key={mode}
                    type="button"
                    variant={prefs.mode === mode ? "secondary" : "ghost"}
                    size="xs"
                    aria-pressed={prefs.mode === mode}
                    onClick={() => writePagedPreviewPrefs({ mode })}
                  >
                    {t(mode === "pages" ? "documentPreview.mode.pages" : "documentPreview.mode.text")}
                  </Button>
                ))}
              </div>
            ) : null}
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t("documentPreview.hide")} onClick={onClose} className="text-muted-foreground">
              <X />
            </Button>
          </div>
        </div>
        {pages ? (
          <PagedIdmlPreview
            projectId={props.projectId}
            fileId={props.fileId}
            fileName={props.fileName}
            orgId={props.orgId}
            lane={props.lane}
            cells={props.cells}
            cellsLoading={props.cellsLoading}
            getToken={props.getToken}
            activeCellId={props.activeCellId}
            onJumpToCell={props.onJumpToCell}
            prefs={prefs}
          />
        ) : (
          <ExportedDocumentPreview {...props} />
        )}
      </section>
    </RightSidebarPanel>
  )
}

/** The file an export writes now, drawn whole. Mounted only while it is the view shown: it exports on every edit. */
function ExportedDocumentPreview(props: DocumentPreviewSidebarProps) {
  const { kind } = props
  const t = useT()
  const state = useDocumentPreview(props)
  const [renderFailed, setRenderFailed] = useState(false)

  const waiting = state.status === "loading"
  const message =
    state.status === "forbidden" ? t("documentPreview.forbidden")
      : state.status === "missing" ? t("documentPreview.missing")
        : state.status === "error" ? t("documentPreview.error")
          : renderFailed ? t("documentPreview.renderError")
            : waiting ? t("common.loading")
              : null

  return (
    <>
      <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">
        {t(kind === "docx" ? "documentPreview.hint.docx" : kind === "pptx" ? "documentPreview.hint.pptx" : "documentPreview.hint.idml")}
        {state.status === "ready" && state.updating ? (
          <span role="status" className="ms-2 text-xs font-normal text-muted-foreground">{t("documentPreview.updating")}</span>
        ) : null}
      </p>
      {state.status === "ready" && state.behind && !state.updating ? (
        <p role="status" className="border-b bg-muted/40 px-3 py-1.5 text-xs text-foreground" data-testid="document-preview-behind">
          {t("documentPreview.behind")}
        </p>
      ) : null}
      {state.status === "ready" && state.approximated > 0 ? (
        <p className="border-b px-3 py-1.5 text-xs text-muted-foreground" data-testid="document-preview-approximated">
          {t("documentPreview.approximated", { count: state.approximated })}
        </p>
      ) : null}
      {message ? (
        <p role="status" aria-busy={waiting} className="p-4 text-sm text-muted-foreground">{message}</p>
      ) : null}
      {state.status === "ready" ? (
        <div className={renderFailed ? "hidden" : "min-h-0 flex-1"}>
          <DocumentPreviewFrame
            kind={kind}
            bytes={state.bytes}
            title={t("documentPreview.frameTitle")}
            onRenderError={setRenderFailed}
          />
        </div>
      ) : null}
    </>
  )
}
