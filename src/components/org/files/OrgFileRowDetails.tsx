import { useEffect, useRef, useState, type ChangeEvent } from "react"
import {
  Archive,
  ArchiveRestore,
  Eye,
  GitCompare,
  History,
  Upload,
} from "lucide-react"
import {
  connectedAncestor,
  effectiveProjectIds,
  formatOrgFileBytes,
  type OrgFileDiffSummary,
  type OrgFileNodeDto,
  type OrgFileProjectDto,
  type OrgFileVersionDto,
} from "../../../../shared/org-files"
import { ProjectChip } from "@/components/org/files/ProjectChip"
import { fetchOrgFileVersions } from "@/components/org/files/org-files-api"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatDateTime, formatRelativeTime } from "@/lib/i18n/format"

function DiffSummaryBadge({ summary }: { summary: OrgFileDiffSummary }) {
  const { t } = useI18n()
  if (summary.unchanged) {
    return (
      <Badge variant="soft">{t("org.files.diff.unchangedShort")}</Badge>
    )
  }
  if (summary.added === 0 && summary.updated === 0 && summary.removed === 0) {
    return (
      <Badge variant="soft">{t("org.files.diff.noTextChangesShort")}</Badge>
    )
  }
  return (
    <Badge variant="soft">
      {`+${summary.added} · ~${summary.updated} · -${summary.removed}`}
    </Badge>
  )
}

export function OrgFileRowDetails({
  jwt,
  orgId,
  node,
  nodes,
  projects,
  canManage,
  preloadedVersions,
  onPreviewSource,
  onPreviewProjectExport,
  onReplaceFile,
  onArchiveToggle,
  onOpenDiff,
}: {
  jwt: string
  orgId: number
  node: OrgFileNodeDto
  nodes: readonly OrgFileNodeDto[]
  projects: readonly OrgFileProjectDto[]
  canManage: boolean
  /** Optional override used in unit tests without live fetch. */
  preloadedVersions?: readonly OrgFileVersionDto[]
  onPreviewSource: (nodeId: string, versionNumber?: number) => void
  onPreviewProjectExport: (nodeId: string, projectId: string) => void
  onReplaceFile: (nodeId: string, file: File) => Promise<void>
  onArchiveToggle: (nodeId: string, archived: boolean) => Promise<void>
  onOpenDiff: (
    node: OrgFileNodeDto,
    versions: readonly OrgFileVersionDto[],
    targetVersion: number,
  ) => void
}) {
  const { t, locale } = useI18n()
  const replaceInputRef = useRef<HTMLInputElement | null>(null)
  const [replacing, setReplacing] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [loaded, setLoaded] = useState<{
    key: string
    status: "ready" | "error"
    versions: OrgFileVersionDto[]
  } | null>(null)

  const loadKey = `${orgId}:${node.id}:${node.versionNumber}`
  useEffect(() => {
    if (preloadedVersions !== undefined) return
    let cancelled = false
    void fetchOrgFileVersions(jwt, orgId, node.id).then(
      (versions) => {
        if (!cancelled) {
          setLoaded({ key: loadKey, status: "ready", versions })
        }
      },
      () => {
        if (!cancelled) {
          setLoaded({ key: loadKey, status: "error", versions: [] })
        }
      },
    )
    return () => {
      cancelled = true
    }
  }, [jwt, loadKey, node.id, orgId, preloadedVersions])

  const versions: readonly OrgFileVersionDto[] =
    preloadedVersions !== undefined
      ? preloadedVersions
      : loaded?.key === loadKey
        ? loaded.versions
        : []
  const loadingVersions =
    preloadedVersions === undefined && loaded?.key !== loadKey
  const versionsError =
    preloadedVersions === undefined &&
    loaded?.key === loadKey &&
    loaded.status === "error"

  const isConnectedChild = connectedAncestor(nodes, node.id) != null
  const isArchived = node.archivedAt != null
  const orderedProjectIds = projects.map((p) => p.id)
  const activeProjectIds = effectiveProjectIds(nodes, node.id, orderedProjectIds)
  const projectsById = new Map(projects.map((p) => [p.id, p]))
  const activeProjects = activeProjectIds
    .map((pid) => projectsById.get(pid))
    .filter((p): p is OrgFileProjectDto => Boolean(p))

  const handleReplacePick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file || replacing) return
    setReplacing(true)
    try {
      await onReplaceFile(node.id, file)
    } finally {
      setReplacing(false)
    }
  }

  const handleArchiveClick = async () => {
    if (archiving) return
    setArchiving(true)
    try {
      await onArchiveToggle(node.id, !isArchived)
    } finally {
      setArchiving(false)
    }
  }

  return (
    <div
      data-nodrag="1"
      className="mx-3 mb-2 rounded-md border border-border bg-muted/25 p-3 text-sm"
    >
      <input
        ref={replaceInputRef}
        type="file"
        className="sr-only"
        onChange={(event) => {
          void handleReplacePick(event)
        }}
      />

      {/* Metadata + primary file actions */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 pb-3">
        <Badge variant="soft">v{node.versionNumber}</Badge>
        <span className="text-xs text-muted-foreground">
          {formatOrgFileBytes(node.byteSize)}
        </span>
        {node.updatedByName && (
          <span className="text-xs text-muted-foreground">
            {t("org.files.details.uploadedByWhen", {
              user: node.updatedByName,
              when: formatRelativeTime(node.updatedAt, locale),
            })}
          </span>
        )}
        <span className="flex-1" />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onPreviewSource(node.id)}
          >
            <Eye className="size-3.5" aria-hidden />
            {t("org.files.details.previewSource")}
          </Button>
          {canManage && !isConnectedChild && !isArchived && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={replacing}
              onClick={() => replaceInputRef.current?.click()}
            >
              <Upload className="size-3.5" aria-hidden />
              {replacing
                ? t("common.uploading")
                : t("org.files.details.replaceFile")}
            </Button>
          )}
          {canManage && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={archiving}
              onClick={() => void handleArchiveClick()}
            >
              {isArchived ? (
                <ArchiveRestore className="size-3.5" aria-hidden />
              ) : (
                <Archive className="size-3.5" aria-hidden />
              )}
              {isArchived
                ? t("common.restore")
                : t("org.files.details.archive")}
            </Button>
          )}
        </div>
      </div>

      {/* Project exports (Lane 0) */}
      <div className="mt-3 space-y-1.5">
        <div className="text-xs font-medium text-muted-foreground">
          {t("org.files.details.projectExportsHeading")}
        </div>
        {activeProjects.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("org.files.details.noProjectExports")}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {activeProjects.map((project) => (
              <div
                key={project.id}
                className="inline-flex items-center gap-2 rounded-md border border-border bg-card px-2 py-1"
              >
                <ProjectChip project={project} />
                <span className="text-xs font-medium text-foreground">
                  {project.name}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => onPreviewProjectExport(node.id, project.id)}
                >
                  {t("org.files.details.previewExport")}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Version history */}
      <div className="mt-3 border-t border-border/70 pt-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <History className="size-3.5" aria-hidden />
          <span>{t("org.files.details.versionHistoryHeading")}</span>
        </div>

        {loadingVersions && (
          <p role="status" aria-busy="true" className="text-xs text-muted-foreground">
            {t("common.loading")}
          </p>
        )}

        {versionsError && (
          <p className="text-xs text-destructive">
            {t("org.files.details.versionsError")}
          </p>
        )}

        {!loadingVersions && !versionsError && versions.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {t("org.files.details.noVersions")}
          </p>
        )}

        {!loadingVersions && versions.length > 0 && (
          <ul className="space-y-1.5">
            {versions.map((ver) => {
              const isHead = ver.versionNumber === node.versionNumber
              const canDiff = versions.length > 1 && ver.versionNumber > 1
              return (
                <li
                  key={ver.id}
                  className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-card px-2.5 py-1.5 text-xs"
                >
                  <Badge variant={isHead ? "secondary" : "outline"}>
                    v{ver.versionNumber}
                  </Badge>
                  {isHead && (
                    <span className="font-medium text-foreground">
                      {t("org.files.details.currentVersion")}
                    </span>
                  )}
                  <span className="text-muted-foreground">
                    {ver.uploadedByName}
                  </span>
                  <AppTooltip content={formatDateTime(ver.uploadedAt, locale)}>
                    <span className="text-muted-foreground">
                      {formatRelativeTime(ver.uploadedAt, locale)}
                    </span>
                  </AppTooltip>
                  <span className="text-muted-foreground">
                    {formatOrgFileBytes(ver.byteSize)}
                  </span>
                  {ver.diffSummary ? (
                    <DiffSummaryBadge summary={ver.diffSummary} />
                  ) : ver.versionNumber === 1 ? (
                    <span className="text-muted-foreground">
                      {t("org.files.details.initialVersion")}
                    </span>
                  ) : null}
                  <span className="flex-1" />
                  {canDiff && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs"
                      onClick={() =>
                        onOpenDiff(node, versions, ver.versionNumber)
                      }
                    >
                      <GitCompare className="size-3" aria-hidden />
                      {t("org.files.details.viewDiff")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    onClick={() =>
                      onPreviewSource(node.id, ver.versionNumber)
                    }
                  >
                    <Eye className="size-3" aria-hidden />
                    {t("common.preview")}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
