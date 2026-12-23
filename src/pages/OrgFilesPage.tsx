import { useCallback, useRef, useState, type ChangeEvent } from "react"
import { Archive, Plus } from "lucide-react"
import {
  effectiveProjectIds,
  type OrgFileDiffSummary,
  type OrgFileNodeDto,
  type OrgFileVersionDto,
} from "../../shared/org-files"
import { AppShell } from "@/components/AppShell"
import { OrgBreadcrumb } from "@/components/org/OrgBreadcrumb"
import { OrgSidebar } from "@/components/org/OrgSidebar"
import { ConnectFolderDialog } from "@/components/org/files/ConnectFolderDialog"
import { FolderSettingsDialog } from "@/components/org/files/FolderSettingsDialog"
import { OrgFileDiffDialog } from "@/components/org/files/OrgFileDiffDialog"
import {
  OrgFilePreviewDialog,
  type OrgFilePreviewMode,
} from "@/components/org/files/OrgFilePreviewDialog"
import { OrgFilesTree } from "@/components/org/files/OrgFilesTree"
import { computeOrgFileVersionDiff } from "@/components/org/files/org-file-diff"
import {
  collectOrgFilesForProjectLink,
  syncOrgFilesToProject,
} from "@/components/org/files/org-file-project-link"
import {
  createOrgFolder,
  fetchOrgFileContent,
  moveOrgFileNode,
  replaceOrgFileVersion,
  setOrgFileArchived,
  setOrgFileProjectUse,
  updateOrgFolderSettings,
  uploadOrgFile,
} from "@/components/org/files/org-files-api"
import { useOrgFileMove } from "@/components/org/files/useOrgFileMove"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { LoadingPanel } from "@/components/ui/loading-overlay"
import { Page, PageHeader } from "@/components/ui/page"
import { toast } from "@/components/ui/toast"
import { useOrgFiles } from "@/hooks/useOrgFiles"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatCount } from "@/lib/i18n/format"

export function OrgFilesPage() {
  const { t, locale } = useI18n()
  const { session } = useFrontierSession()
  const [showArchived, setShowArchived] = useState(false)
  const state = useOrgFiles({ includeArchived: showArchived })
  const [query, setQuery] = useState("")
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({})
  const [expandedAll, setExpandedAll] = useState<Record<string, boolean>>({})
  const [expandedFileId, setExpandedFileId] = useState<string | null>(null)
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [settingsFolderId, setSettingsFolderId] = useState<string | null>(null)
  const [moveMenuNodeId, setMoveMenuNodeId] = useState<string | null>(null)
  const [previewTarget, setPreviewTarget] = useState<{
    nodeId: string
    mode: OrgFilePreviewMode
  } | null>(null)
  const [diffTarget, setDiffTarget] = useState<{
    node: OrgFileNodeDto
    versions: readonly OrgFileVersionDto[]
    targetVersion: number
  } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const ready = state.status === "ready" ? state : null
  const nodes = ready?.data.nodes ?? []
  const projects = ready?.data.projects ?? []
  const canManage = ready?.data.canManage ?? false
  const archivedCount = ready?.data.archivedCount ?? 0

  const handleBeforeDragStart = useCallback(() => {
    setMoveMenuNodeId(null)
  }, [])

  const handlePersistMove = useCallback(
    async (nodeId: string, toParentId: string | null) => {
      if (!ready) return
      const snapshot = ready.data.nodes
      ready.setPayload((prev) => {
        const moved = prev.nodes.find((n) => n.id === nodeId)
        if (!moved) return prev
        return {
          ...prev,
          nodes: [
            { ...moved, parentId: toParentId },
            ...prev.nodes.filter((n) => n.id !== nodeId),
          ],
        }
      })
      if (toParentId) {
        setOpenFolders((prev) => ({ ...prev, [toParentId]: true }))
      }
      try {
        const updated = await moveOrgFileNode(
          ready.jwt,
          ready.orgId,
          nodeId,
          toParentId,
        )
        ready.setPayload((prev) => ({
          ...prev,
          nodes: prev.nodes.map((n) => (n.id === nodeId ? updated : n)),
        }))
      } catch (err) {
        ready.setPayload((prev) => ({ ...prev, nodes: snapshot }))
        throw err
      }
    },
    [ready],
  )

  const { drag, ghost, wasDragged, move, handleRowPointerDown } = useOrgFileMove({
    nodes,
    projects,
    enabled: Boolean(ready) && canManage && !query.trim(),
    onPersistMove: handlePersistMove,
    onBeforeDragStart: handleBeforeDragStart,
  })

  const openUploadPicker = () => {
    fileInputRef.current?.click()
  }

  const handleFileInputChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ""
    if (!ready || selected.length === 0) return

    for (const file of selected) {
      try {
        const created = await uploadOrgFile(ready.jwt, ready.orgId, file)
        ready.setPayload((prev) => ({
          ...prev,
          nodes: [created, ...prev.nodes],
        }))
        toast.add({
          type: "success",
          title: t("org.files.uploadSuccess", { name: created.name }),
        })
      } catch {
        toast.add({
          type: "error",
          title: t("org.files.uploadFailed", { name: file.name }),
        })
      }
    }
  }

  const handleCreateFolder = async (name: string) => {
    if (!ready) return
    const created = await createOrgFolder(ready.jwt, ready.orgId, { name })
    ready.setPayload((prev) => ({
      ...prev,
      nodes: [created, ...prev.nodes],
    }))
    setCreatingFolder(false)
  }

  const handleToggleProject = async (
    nodeId: string,
    projectId: string,
    enabled: boolean,
  ) => {
    if (!ready) return
    const snapshot = ready.data.nodes
    ready.setPayload((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => {
        if (n.id !== nodeId) return n
        const uses = enabled
          ? Array.from(new Set([...n.uses, projectId]))
          : n.uses.filter((pid) => pid !== projectId)
        return { ...n, uses }
      }),
    }))
    try {
      const serverUses = await setOrgFileProjectUse(
        ready.jwt,
        ready.orgId,
        nodeId,
        projectId,
        enabled,
      )
      ready.setPayload((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.id === nodeId ? { ...n, uses: serverUses } : n,
        ),
      }))
      if (enabled) {
        const filesToLink = collectOrgFilesForProjectLink(ready.data.nodes, nodeId)
        if (filesToLink.length > 0) {
          const project = ready.data.projects.find((p) => p.id === projectId)
          const projectLabel = project?.name ?? projectId
          const author = session?.username?.trim() || "org-admin"
          const syncResult = await syncOrgFilesToProject({
            jwt: ready.jwt,
            orgId: ready.orgId,
            projectId,
            projectName: project?.name,
            author,
            files: filesToLink,
          })
          if (syncResult.failed.length > 0) {
            toast.add({
              type: "error",
              title: t("org.files.linkToProjectFailed", {
                files: syncResult.failed.join(", "),
              }),
            })
          } else if (syncResult.linked > 0) {
            toast.add({
              type: "success",
              title:
                syncResult.linked === 1 && filesToLink.length === 1
                  ? t("org.files.linkedToProject", {
                      file: filesToLink[0].name,
                      project: projectLabel,
                    })
                  : t("org.files.linkedManyToProject", {
                      count: formatCount(syncResult.linked, locale),
                      project: projectLabel,
                    }),
            })
          }
        }
      }
    } catch {
      ready.setPayload((prev) => ({ ...prev, nodes: snapshot }))
      toast.add({
        type: "error",
        title: t("org.files.projectToggleFailed"),
      })
    }
  }

  const handleUpdateSettings = async (
    folderId: string,
    patch: { saveBack?: boolean; adminsOnly?: boolean },
  ) => {
    if (!ready) return
    const snapshot = ready.data.nodes
    ready.setPayload((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === folderId ? { ...n, ...patch } : n)),
    }))
    try {
      const updated = await updateOrgFolderSettings(
        ready.jwt,
        ready.orgId,
        folderId,
        patch,
      )
      ready.setPayload((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === folderId ? updated : n)),
      }))
    } catch {
      ready.setPayload((prev) => ({ ...prev, nodes: snapshot }))
      toast.add({
        type: "error",
        title: t("org.files.settings.saveFailed"),
      })
    }
  }

  const handleReconnect = async (folderId: string) => {
    if (!ready) return
    const folder = ready.data.nodes.find((n) => n.id === folderId)
    try {
      const updated = await updateOrgFolderSettings(
        ready.jwt,
        ready.orgId,
        folderId,
        { reconnect: true },
      )
      ready.setPayload((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === folderId ? updated : n)),
      }))
      if (folder) {
        toast.add({
          type: "success",
          title: t("org.files.reconnected", { name: folder.name }),
        })
      }
    } catch {
      toast.add({
        type: "error",
        title: t("org.files.settings.saveFailed"),
      })
    }
  }

  const handleReplaceFile = async (nodeId: string, file: File) => {
    if (!ready) return
    const existing = ready.data.nodes.find((n) => n.id === nodeId)
    if (!existing) return

    let diffSummary: OrgFileDiffSummary | null
    try {
      const [prevBytes, nextBytes] = await Promise.all([
        fetchOrgFileContent(ready.jwt, ready.orgId, nodeId),
        file.arrayBuffer(),
      ])
      const computed = await computeOrgFileVersionDiff(
        prevBytes,
        existing.name,
        nextBytes,
        file.name,
      )
      diffSummary = computed.summary
    } catch {
      diffSummary = null
    }

    try {
      const result = await replaceOrgFileVersion(
        ready.jwt,
        ready.orgId,
        nodeId,
        file,
        diffSummary,
      )
      ready.setPayload((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === nodeId ? result.node : n)),
      }))
      const summary = result.version.diffSummary
      toast.add({
        type: "success",
        title: summary
          ? t("org.files.replaceSuccessSummary", {
              version: result.version.versionNumber,
              name: result.node.name,
              added: summary.added,
              updated: summary.updated,
              removed: summary.removed,
            })
          : t("org.files.replaceSuccess", {
              version: result.version.versionNumber,
              name: result.node.name,
            }),
      })
    } catch {
      toast.add({
        type: "error",
        title: t("org.files.replaceFailed", { name: existing.name }),
      })
    }
  }

  const handleArchiveToggle = async (nodeId: string, archived: boolean) => {
    if (!ready) return
    const existing = ready.data.nodes.find((n) => n.id === nodeId)
    const displayName = existing?.name ?? fileFallback(t)
    try {
      const updated = await setOrgFileArchived(
        ready.jwt,
        ready.orgId,
        nodeId,
        archived,
      )
      ready.setPayload((prev) => {
        const nextCount = Math.max(0, prev.archivedCount + (archived ? 1 : -1))
        const nextNodes =
          archived && !showArchived
            ? prev.nodes.filter((n) => n.id !== nodeId)
            : prev.nodes.map((n) => (n.id === nodeId ? updated : n))
        return {
          ...prev,
          archivedCount: nextCount,
          nodes: nextNodes,
        }
      })
      if (archived && !showArchived && expandedFileId === nodeId) {
        setExpandedFileId(null)
      }
      if (archived) {
        toast.add({
          type: "success",
          title: t("org.files.archivedToast", { name: displayName }),
          actionProps: {
            children: t("editor.history.undoThis"),
            onClick: () => {
              void handleArchiveToggle(nodeId, false)
            },
          },
        })
      } else {
        ready.reload()
        toast.add({
          type: "success",
          title: t("org.files.restoredToast", { name: displayName }),
        })
      }
    } catch {
      toast.add({
        type: "error",
        title: t("org.files.archiveFailed", { name: displayName }),
      })
    }
  }

  const settingsFolder: OrgFileNodeDto | null =
    settingsFolderId != null
      ? (nodes.find((n) => n.id === settingsFolderId) ?? null)
      : null

  const previewNode: OrgFileNodeDto | null =
    previewTarget != null
      ? (nodes.find((n) => n.id === previewTarget.nodeId) ?? null)
      : null

  const orderedProjectIds = projects.map((p) => p.id)

  const ghostLeft =
    ghost && typeof window !== "undefined"
      ? Math.max(8, Math.min(ghost.x + 14, window.innerWidth - 290))
      : 0

  const addAction =
    ready && canManage ? (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button">
              <Plus aria-hidden />
              {t("common.add")}
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onClick={openUploadPicker}>
            {t("importExport.landing.upload.title")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setCreatingFolder(true)}>
            {t("org.access.tree.newFolder")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setConnectOpen(true)}>
            {t("org.files.connectFolder")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null

  const hasToolbar =
    Boolean(ready) &&
    (nodes.length > 0 || archivedCount > 0 || showArchived)

  return (
    <AppShell
      sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb section={t("nav.dock.filesTab")} />}
      statusBar={null}
      main={
        <Page size="wide">
          <PageHeader
            title={t("nav.dock.filesTab")}
            inset={false}
            actions={addAction}
          />

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="sr-only"
            onChange={(event) => {
              void handleFileInputChange(event)
            }}
          />

          {state.status === "loading" && <LoadingPanel lineClassName="p-0" />}

          {state.status === "forbidden" && (
            <div className="rounded-lg border border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
              {t("org.files.forbidden")}
            </div>
          )}

          {state.status === "error" && (
            <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-card px-6 py-12 text-center">
              <p className="text-sm text-muted-foreground">
                {t("org.files.loadError")}
              </p>
              <Button type="button" variant="outline" onClick={state.reload}>
                {t("auth.join.tryAgain")}
              </Button>
            </div>
          )}

          {ready && (
            <div className="flex flex-col gap-4">
              {hasToolbar && (
                <div className="flex flex-wrap items-center gap-3">
                  {nodes.length > 0 && (
                    <Input
                      type="search"
                      aria-label={t("org.files.searchPlaceholder")}
                      placeholder={t("org.files.searchPlaceholder")}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      className="h-8 w-full max-w-96 bg-card"
                    />
                  )}
                  {(archivedCount > 0 || showArchived) && (
                    <Button
                      type="button"
                      variant={showArchived ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => setShowArchived((prev) => !prev)}
                    >
                      <Archive className="size-3.5" aria-hidden />
                      {t("org.files.showArchived", {
                        count: formatCount(archivedCount, locale),
                      })}
                    </Button>
                  )}
                </div>
              )}

              {nodes.length === 0 && !creatingFolder ? (
                <div className="flex flex-col items-center gap-1.5 rounded-lg border border-border bg-card px-6 py-16 text-center">
                  <h2 className="font-heading text-base leading-6 font-medium text-foreground">
                    {t("org.files.emptyTitle")}
                  </h2>
                  <p className="mb-3.5 max-w-[380px] text-sm text-muted-foreground">
                    {t("org.files.emptyBody")}
                  </p>
                  {canManage && (
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button type="button" onClick={openUploadPicker}>
                        {t("importExport.landing.upload.title")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setConnectOpen(true)}
                      >
                        {t("org.files.connectFolder")}
                      </Button>
                    </div>
                  )}
                </div>
              ) : (
                <OrgFilesTree
                  jwt={ready.jwt}
                  orgId={ready.orgId}
                  nodes={nodes}
                  projects={projects}
                  query={query}
                  canManage={canManage}
                  openFolders={openFolders}
                  expandedAll={expandedAll}
                  expandedFileId={expandedFileId}
                  creatingFolder={creatingFolder}
                  drag={drag}
                  moveMenuNodeId={moveMenuNodeId}
                  onMoveMenuNodeIdChange={setMoveMenuNodeId}
                  wasDragged={wasDragged}
                  onRowPointerDown={handleRowPointerDown}
                  onToggleFolder={(folderId) =>
                    setOpenFolders((prev) => ({
                      ...prev,
                      [folderId]: !prev[folderId],
                    }))
                  }
                  onToggleFile={(fileId) =>
                    setExpandedFileId((prev) => (prev === fileId ? null : fileId))
                  }
                  onShowAllInFolder={(folderId) =>
                    setExpandedAll((prev) => ({ ...prev, [folderId]: true }))
                  }
                  onToggleProject={(nodeId, projectId, enabled) => {
                    void handleToggleProject(nodeId, projectId, enabled)
                  }}
                  onOpenSettings={setSettingsFolderId}
                  onReconnect={(folderId) => {
                    void handleReconnect(folderId)
                  }}
                  onMoveTo={move}
                  onCreateFolder={handleCreateFolder}
                  onCancelCreateFolder={() => setCreatingFolder(false)}
                  onPreviewSource={(nodeId, versionNumber) =>
                    setPreviewTarget({
                      nodeId,
                      mode: { kind: "source", versionNumber },
                    })
                  }
                  onPreviewProjectExport={(nodeId, projectId) =>
                    setPreviewTarget({
                      nodeId,
                      mode: { kind: "project", projectId },
                    })
                  }
                  onReplaceFile={handleReplaceFile}
                  onArchiveToggle={handleArchiveToggle}
                  onOpenDiff={(node, versions, targetVersion) =>
                    setDiffTarget({ node, versions, targetVersion })
                  }
                />
              )}
            </div>
          )}

          {ghost && (
            <div
              aria-hidden="true"
              className="pointer-events-none fixed z-50 max-w-[280px] rounded-lg border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg"
              style={{
                left: `${ghostLeft}px`,
                top: `${ghost.y + 12}px`,
              }}
            >
              <div className="truncate font-medium">{ghost.name}</div>
              <div className="text-[13px] text-muted-foreground">{ghost.hint}</div>
            </div>
          )}

          <FolderSettingsDialog
            folder={settingsFolder}
            nodes={nodes}
            onOpenChange={(open) => {
              if (!open) setSettingsFolderId(null)
            }}
            onUpdateSettings={(folderId, patch) => {
              void handleUpdateSettings(folderId, patch)
            }}
          />

          <ConnectFolderDialog open={connectOpen} onOpenChange={setConnectOpen} />

          {ready && previewTarget && previewNode && (
            <OrgFilePreviewDialog
              jwt={ready.jwt}
              orgId={ready.orgId}
              node={previewNode}
              projects={projects}
              activeProjectIds={effectiveProjectIds(
                nodes,
                previewNode.id,
                orderedProjectIds,
              )}
              initialMode={previewTarget.mode}
              onClose={() => setPreviewTarget(null)}
            />
          )}

          {ready && diffTarget && (
            <OrgFileDiffDialog
              jwt={ready.jwt}
              orgId={ready.orgId}
              node={diffTarget.node}
              versions={diffTarget.versions}
              initialTargetVersion={diffTarget.targetVersion}
              onClose={() => setDiffTarget(null)}
            />
          )}
        </Page>
      }
    />
  )
}

function fileFallback(t: (key: "common.file") => string): string {
  return t("common.file")
}
