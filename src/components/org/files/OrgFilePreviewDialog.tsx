import { useEffect, useMemo, useState, type ComponentProps } from "react"
import { Download } from "lucide-react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import type { OrgFileNodeDto, OrgFileProjectDto } from "../../../../shared/org-files"
import { ExportPreviewPane } from "@/components/bible-document/ExportPreviewPane"
import { ReadingPreviewPane } from "@/components/bible-document/ReadingPreviewPane"
import { DocumentPreviewFrame } from "@/components/document-preview/DocumentPreviewFrame"
import { ProjectChip } from "@/components/org/files/ProjectChip"
import {
  exportCellsToPlainPreview,
  exportRemovedToRecords,
  parseOrgFileBytesToPreviewData,
} from "@/components/org/files/org-file-diff"
import {
  fetchOrgFileContent,
  fetchOrgFileExportPreview,
} from "@/components/org/files/org-files-api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { CellData } from "@/hooks/useCells"
import {
  buildClientUsfmPlan,
  parsePreviewSource,
  renderUsfmPreview,
  type UsfmPreview,
} from "@/lib/bible-document/export-plan"
import {
  buildPreviewDocument,
  documentPreviewKind,
  type DocumentPreviewKind,
} from "@/lib/document-preview/build"
import { downloadBlob } from "@/lib/export/export-service"
import { buildHtmlPage } from "@/lib/export/exporters/html"
import { useT } from "@/lib/i18n/I18nProvider"

export type OrgFilePreviewMode =
  | { kind: "source"; versionNumber?: number }
  | { kind: "project"; projectId: string }

type PreviewViewTab = "roundtrip" | "plain"

const EMPTY_UNSAVED = new Map<string, string>()

function MarkdownImagePlaceholder({ alt }: { alt?: string }) {
  const t = useT()
  return (
    <span className="inline-block rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
      {alt
        ? t("workspace.chatMarkdown.imageAlt", { alt })
        : t("workspace.chatMarkdown.image")}
    </span>
  )
}

const markdownPreviewComponents: ComponentProps<typeof ReactMarkdown>["components"] = {
  h1: ({ children }) => (
    <h1 className="font-heading mt-6 mb-3 border-b border-border pb-1.5 text-2xl font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="font-heading mt-5 mb-2.5 text-xl font-semibold tracking-tight text-foreground first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="font-heading mt-4 mb-2 text-lg font-semibold text-foreground first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="font-heading mt-3.5 mb-1.5 text-base font-semibold text-foreground first:mt-0">
      {children}
    </h4>
  ),
  h5: ({ children }) => (
    <h5 className="font-heading mt-3 mb-1 text-sm font-semibold text-foreground first:mt-0">
      {children}
    </h5>
  ),
  h6: ({ children }) => (
    <h6 className="font-heading mt-3 mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase first:mt-0">
      {children}
    </h6>
  ),
  p: ({ children }) => <p className="my-2.5 text-sm leading-6 text-foreground first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-2.5 list-disc space-y-1 ps-6 text-sm leading-6 text-foreground">{children}</ul>,
  ol: ({ children }) => <ol className="my-2.5 list-decimal space-y-1 ps-6 text-sm leading-6 text-foreground">{children}</ol>,
  li: ({ children }) => <li>{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-s-2 border-border ps-3 text-sm text-muted-foreground italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-border" />,
  code: ({ children, className }) => (
    <code className={className ? `font-mono text-xs ${className}` : "rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground"}>
      {children}
    </code>
  ),
  pre: ({ children }) => (
    <pre className="my-3 overflow-x-auto rounded-md border border-border bg-muted/50 p-3 font-mono text-xs leading-6 text-foreground">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-sm text-foreground">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="border-b border-border bg-muted/40">{children}</thead>,
  tbody: ({ children }) => <tbody className="divide-y divide-border">{children}</tbody>,
  tr: ({ children }) => <tr>{children}</tr>,
  th: ({ children }) => <th className="px-3 py-1.5 text-start font-medium">{children}</th>,
  td: ({ children }) => <td className="px-3 py-1.5 align-top">{children}</td>,
  a: ({ href, children }) => (
    <a
      href={href && /^(https?:|mailto:)/i.test(href) ? href : undefined}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary underline underline-offset-2 hover:opacity-80"
    >
      {children}
    </a>
  ),
  img: ({ alt }) => <MarkdownImagePlaceholder alt={alt} />,
}

function MarkdownDocumentPreview({ markdown }: { markdown: string }) {
  return (
    <article
      data-testid="markdown-roundtrip-preview"
      className="mx-auto max-w-3xl text-foreground"
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownPreviewComponents}>
        {markdown}
      </ReactMarkdown>
    </article>
  )
}

interface LoadedPreviewState {
  key: string
  status: "ready" | "error"
  fileName: string
  fileType: string | null
  docKind: DocumentPreviewKind | null
  roundTripBytes: ArrayBuffer | null
  roundTripBehind: boolean
  roundTripApproximated: number
  usfmPreview: UsfmPreview | null
  textPreview: string | null
  cells: CellData[]
  targetLanguage: string | null
  linked: boolean
  translatedCount: number
  totalCount: number
  projectName: string | null
}

async function buildProjectTextRoundTrip(
  fileType: string | null,
  cells: CellData[],
): Promise<string | null> {
  if (cells.length === 0) return null
  if (fileType === "md") {
    const { exportMarkdownStructured } = await import("@/lib/export/exporters/markdown")
    return await exportMarkdownStructured(cells).text()
  }
  if (fileType === "srt") {
    const { exportSrt } = await import("@/lib/export/exporters/srt")
    return await exportSrt(cells).text()
  }
  if (fileType === "vtt") {
    const { exportVtt } = await import("@/lib/export/exporters/vtt")
    return await exportVtt(cells, undefined).text()
  }
  if (fileType === "csv") {
    const { exportCsv } = await import("@/lib/export/exporters/csv")
    return await exportCsv(cells).text()
  }
  if (fileType === "tsv") {
    const { exportTsv } = await import("@/lib/export/exporters/tsv")
    return await exportTsv(cells).text()
  }
  const { exportPlainText } = await import("@/lib/export/exporters/plaintext")
  return await exportPlainText(cells).text()
}

export function OrgFilePreviewDialog({
  jwt,
  orgId,
  node,
  projects,
  activeProjectIds,
  initialMode,
  onClose,
}: {
  jwt: string
  orgId: number
  node: OrgFileNodeDto
  projects: readonly OrgFileProjectDto[]
  activeProjectIds: readonly string[]
  initialMode: OrgFilePreviewMode
  onClose: () => void
}) {
  const t = useT()
  const [mode, setMode] = useState<OrgFilePreviewMode>(initialMode)
  const [viewTab, setViewTab] = useState<PreviewViewTab>("roundtrip")
  const [frameErrorKey, setFrameErrorKey] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<LoadedPreviewState | null>(null)

  const projectsUsingFile = useMemo(() => {
    const set = new Set(activeProjectIds)
    if (initialMode.kind === "project") set.add(initialMode.projectId)
    return projects.filter((p) => set.has(p.id))
  }, [activeProjectIds, initialMode, projects])

  const targetSelectValue =
    mode.kind === "source" ? "__source__" : `project:${mode.projectId}`
  const loadKey =
    mode.kind === "source"
      ? `${node.id}:source:${mode.versionNumber ?? node.versionNumber}`
      : `${node.id}:project:${mode.projectId}`

  useEffect(() => {
    let cancelled = false

    void (async () => {
      try {
        if (mode.kind === "source") {
          const version = mode.versionNumber
          const bytes = await fetchOrgFileContent(jwt, orgId, node.id, version)
          if (cancelled) return
          const parsed = await parseOrgFileBytesToPreviewData(bytes, node.name)
          if (cancelled) return

          const docKind = documentPreviewKind(parsed.fileType)
          let usfmPreview: UsfmPreview | null = null
          if (parsed.fileType === "usfm" && parsed.rawText) {
            const doc = parsePreviewSource(parsed.rawText)
            if (doc.verses.length > 0) {
              usfmPreview = renderUsfmPreview(doc, buildClientUsfmPlan([]))
            }
          }

          setLoaded({
            key: loadKey,
            status: "ready",
            fileName: node.name,
            fileType: parsed.fileType,
            docKind,
            roundTripBytes: docKind ? bytes : null,
            roundTripBehind: false,
            roundTripApproximated: 0,
            usfmPreview,
            textPreview:
              !docKind && !usfmPreview ? parsed.rawText : null,
            cells: parsed.cells,
            targetLanguage: null,
            linked: true,
            translatedCount: 0,
            totalCount: parsed.cells.length,
            projectName: null,
          })
          return
        }

        const exportData = await fetchOrgFileExportPreview(
          jwt,
          orgId,
          node.id,
          mode.projectId,
        )
        if (cancelled) return

        // Try fetching the org source blob for package/USFM round-trip reconstruction;
        // if absent, fall back cleanly to plain/text preview.
        let sourceBytes: ArrayBuffer | null = null
        try {
          sourceBytes = await fetchOrgFileContent(jwt, orgId, node.id)
        } catch {
          sourceBytes = null
        }
        if (cancelled) return

        const effectiveType =
          exportData.fileType ??
          (await parseOrgFileBytesToPreviewData(
            sourceBytes ?? new ArrayBuffer(0),
            node.name,
          )).fileType
        const docKind = documentPreviewKind(effectiveType)

        let cells = exportCellsToPlainPreview(
          exportData.cells,
          exportData.fileId ?? node.id,
        )
        if (!exportData.linked && sourceBytes) {
          const parsedSource = await parseOrgFileBytesToPreviewData(sourceBytes, node.name)
          cells = parsedSource.cells
        }
        if (cancelled) return

        let roundTripBytes: ArrayBuffer | null = null
        let roundTripBehind = false
        let roundTripApproximated = 0
        let usfmPreview: UsfmPreview | null = null
        let textPreview: string | null = null

        if (docKind && sourceBytes) {
          if (!exportData.linked) {
            roundTripBytes = sourceBytes
          } else {
            try {
              const built = await buildPreviewDocument(docKind, sourceBytes, cells, {
                removedCells: exportRemovedToRecords(exportData.removedCells),
                targetLanguage: exportData.targetLanguage,
              })
              roundTripBytes = built.bytes
              roundTripApproximated = built.approximated
            } catch {
              roundTripBytes = sourceBytes
              roundTripBehind = true
            }
          }
        } else if (effectiveType === "usfm" && sourceBytes) {
          const raw = new TextDecoder("utf-8", { fatal: false }).decode(sourceBytes)
          const doc = parsePreviewSource(raw)
          if (doc.verses.length > 0) {
            const removedRefs = exportData.removedCells
              .map((r) => r.canonicalRef)
              .filter((r): r is string => Boolean(r))
            usfmPreview = renderUsfmPreview(
              doc,
              buildClientUsfmPlan(cells, removedRefs),
            )
          }
        } else if (exportData.linked) {
          textPreview = await buildProjectTextRoundTrip(effectiveType, cells)
        } else if (sourceBytes) {
          const parsedSource = await parseOrgFileBytesToPreviewData(sourceBytes, node.name)
          textPreview = parsedSource.rawText
        }

        if (cancelled) return
        setLoaded({
          key: loadKey,
          status: "ready",
          fileName: node.name,
          fileType: effectiveType,
          docKind,
          roundTripBytes,
          roundTripBehind,
          roundTripApproximated,
          usfmPreview,
          textPreview,
          cells,
          targetLanguage: exportData.targetLanguage,
          linked: exportData.linked,
          translatedCount: exportData.translatedCount,
          totalCount: exportData.totalCount,
          projectName: exportData.projectName,
        })
      } catch {
        if (!cancelled) {
          setLoaded({
            key: loadKey,
            status: "error",
            fileName: node.name,
            fileType: null,
            docKind: null,
            roundTripBytes: null,
            roundTripBehind: false,
            roundTripApproximated: 0,
            usfmPreview: null,
            textPreview: null,
            cells: [],
            targetLanguage: null,
            linked: false,
            translatedCount: 0,
            totalCount: 0,
            projectName: null,
          })
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [jwt, loadKey, mode, node.id, node.name, node.versionNumber, orgId])

  const current = loaded?.key === loadKey ? loaded : null
  const frameRenderFailed = frameErrorKey === loadKey
  const isMarkdown = current?.fileType === "md" && current.textPreview != null
  const hasRoundTrip = Boolean(
    current?.docKind && current.roundTripBytes != null,
  ) || Boolean(current?.usfmPreview) || current?.textPreview != null
  const hasPlain = Boolean(current && (isMarkdown || current.cells.length > 0))

  const activeTab: PreviewViewTab =
    viewTab === "plain" && hasPlain
      ? "plain"
      : hasRoundTrip
        ? "roundtrip"
        : hasPlain
          ? "plain"
          : "roundtrip"

  const handleDownload = async () => {
    if (!current || current.status !== "ready") return
    if (activeTab === "plain" && isMarkdown && current.textPreview != null) {
      const stem = node.name.replace(/\.[^.]+$/, "") || node.name
      downloadBlob(
        new Blob([current.textPreview], { type: "text/plain;charset=utf-8" }),
        `${stem}.txt`,
      )
      return
    }
    if (activeTab === "plain" && hasPlain) {
      const html = buildHtmlPage(current.cells, {
        fileName: node.name,
        lang: current.targetLanguage,
      })
      const stem = node.name.replace(/\.[^.]+$/, "") || node.name
      downloadBlob(new Blob([html], { type: "text/html;charset=utf-8" }), `${stem}.html`)
      return
    }
    if (current.roundTripBytes) {
      downloadBlob(new Blob([current.roundTripBytes]), node.name)
      return
    }
    if (current.usfmPreview) {
      downloadBlob(
        new Blob([current.usfmPreview.text], { type: "text/plain;charset=utf-8" }),
        node.name,
      )
      return
    }
    if (current.textPreview != null) {
      downloadBlob(
        new Blob([current.textPreview], {
          type: isMarkdown ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8",
        }),
        node.name,
      )
      return
    }
    const raw = await fetchOrgFileContent(
      jwt,
      orgId,
      node.id,
      mode.kind === "source" ? mode.versionNumber : undefined,
    )
    downloadBlob(new Blob([raw]), node.name)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="flex h-[85vh] flex-col sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle className="truncate">{node.name}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 border-b border-border pb-3">
          <Select
            value={targetSelectValue}
            onValueChange={(value) => {
              if (!value) return
              if (value === "__source__") {
                setMode({
                  kind: "source",
                  versionNumber:
                    initialMode.kind === "source"
                      ? initialMode.versionNumber
                      : undefined,
                })
              } else if (value.startsWith("project:")) {
                setMode({
                  kind: "project",
                  projectId: value.slice("project:".length),
                })
              }
            }}
          >
            <SelectTrigger size="sm" aria-label={t("org.files.preview.targetLabel")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__source__">
                {t("org.files.preview.sourceVersion", {
                  version:
                    mode.kind === "source" && mode.versionNumber != null
                      ? mode.versionNumber
                      : node.versionNumber,
                })}
              </SelectItem>
              {projectsUsingFile.map((p) => (
                <SelectItem key={p.id} value={`project:${p.id}`}>
                  <span className="inline-flex items-center gap-2">
                    <ProjectChip project={p} />
                    <span>{t("org.files.preview.projectExport", { project: p.name })}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {hasRoundTrip && hasPlain && (
            <Tabs
              value={activeTab}
              onValueChange={(value) =>
                setViewTab(value === "plain" ? "plain" : "roundtrip")
              }
            >
              <TabsList aria-label={t("org.files.preview.modeLabel")}>
                <TabsTrigger value="roundtrip">
                  {t("org.files.preview.roundTrip")}
                </TabsTrigger>
                <TabsTrigger value="plain">
                  {t("org.files.preview.plain")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          )}

          {mode.kind === "project" && current?.status === "ready" && (
            <>
              {current.linked ? (
                <Badge variant="soft">
                  {t("org.files.preview.translatedProgress", {
                    translated: current.translatedCount,
                    total: current.totalCount,
                  })}
                </Badge>
              ) : (
                <Badge variant="outline">
                  {t("org.files.preview.notLinkedYet", {
                    project: current.projectName ?? "",
                  })}
                </Badge>
              )}
            </>
          )}

          <span className="flex-1" />

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!current || current.status !== "ready"}
            onClick={() => void handleDownload()}
          >
            <Download className="size-3.5" aria-hidden />
            {t("org.files.download")}
          </Button>
        </div>

        <DialogBody className="flex min-h-0 flex-1 flex-col overflow-hidden pt-2">
          {!current && (
            <p role="status" aria-busy="true" className="p-4 text-sm text-muted-foreground">
              {t("common.loading")}
            </p>
          )}

          {current?.status === "error" && (
            <p role="alert" className="p-4 text-sm text-destructive">
              {t("org.files.preview.error")}
            </p>
          )}

          {current?.status === "ready" && current.roundTripBehind && activeTab === "roundtrip" && (
            <p role="status" className="mb-2 rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs text-foreground">
              {t("documentPreview.behind")}
            </p>
          )}

          {current?.status === "ready" && current.roundTripApproximated > 0 && activeTab === "roundtrip" && (
            <p className="mb-2 text-xs text-muted-foreground">
              {t("documentPreview.approximated", {
                count: current.roundTripApproximated,
              })}
            </p>
          )}

          {current?.status === "ready" && activeTab === "roundtrip" && current.docKind && current.roundTripBytes && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border">
              {frameRenderFailed ? (
                <p className="p-4 text-sm text-muted-foreground">
                  {t("documentPreview.renderError")}
                </p>
              ) : (
                <DocumentPreviewFrame
                  kind={current.docKind}
                  bytes={current.roundTripBytes}
                  title={t("documentPreview.frameTitle")}
                  onRenderError={(failed) =>
                    setFrameErrorKey(failed ? loadKey : null)
                  }
                />
              )}
            </div>
          )}

          {current?.status === "ready" && activeTab === "roundtrip" && !current.docKind && current.usfmPreview && (
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-card p-4">
              <ExportPreviewPane
                state={{ status: "ready", preview: current.usfmPreview }}
                activeRef={null}
              />
            </div>
          )}

          {current?.status === "ready" && activeTab === "roundtrip" && !current.docKind && !current.usfmPreview && current.textPreview != null && (
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-card p-6">
              {isMarkdown ? (
                <MarkdownDocumentPreview markdown={current.textPreview} />
              ) : (
                <pre className="font-mono text-xs leading-6 whitespace-pre-wrap break-words text-foreground">
                  {current.textPreview}
                </pre>
              )}
            </div>
          )}

          {current?.status === "ready" && activeTab === "roundtrip" && !hasRoundTrip && !hasPlain && (
            <p className="p-4 text-sm text-muted-foreground">
              {t("org.files.preview.unsupported")}
            </p>
          )}

          {current?.status === "ready" && activeTab === "plain" && isMarkdown && current.textPreview != null && (
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-card p-4">
              <pre
                data-testid="markdown-plain-preview"
                className="font-mono text-xs leading-6 whitespace-pre-wrap break-words text-foreground"
              >
                {current.textPreview}
              </pre>
            </div>
          )}

          {current?.status === "ready" && activeTab === "plain" && !isMarkdown && hasPlain && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border border-border">
              <ReadingPreviewPane
                cells={current.cells}
                unsaved={EMPTY_UNSAVED}
                fileName={node.name}
                lang={current.targetLanguage}
                activeRef={null}
              />
            </div>
          )}
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
