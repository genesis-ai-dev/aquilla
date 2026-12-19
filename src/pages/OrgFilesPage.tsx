import { useCallback, useRef, useState, type ChangeEvent } from "react"
import { Plus } from "lucide-react"
import type { OrgFileNodeDto } from "../../shared/org-files"
import { AppShell } from "@/components/AppShell"
import { OrgBreadcrumb } from "@/components/org/OrgBreadcrumb"
import { OrgSidebar } from "@/components/org/OrgSidebar"
import { ConnectFolderDialog } from "@/components/org/files/ConnectFolderDialog"
import { FolderSettingsDialog } from "@/components/org/files/FolderSettingsDialog"
import { OrgFilesTree } from "@/components/org/files/OrgFilesTree"
import {
  createOrgFolder,
  moveOrgFileNode,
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
import { useT } from "@/lib/i18n/I18nProvider"

export function OrgFilesPage() {
  const t = useT()
  const state = useOrgFiles()
  const [query, setQuery] = useState("")
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({})
  const [expandedAll, setExpandedAll] = useState<Record<string, boolean>>({})
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [connectOpen, setConnectOpen] = useState(false)
  const [settingsFolderId, setSettingsFolderId] = useState<string | null>(null)
  const [moveMenuNodeId, setMoveMenuNodeId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const ready = state.status === "ready" ? state : null
  const nodes = ready?.data.nodes ?? []
  const projects = ready?.data.projects ?? []
  const canManage = ready?.data.canManage ?? false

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

  const settingsFolder: OrgFileNodeDto | null =
    settingsFolderId != null
      ? (nodes.find((n) => n.id === settingsFolderId) ?? null)
      : null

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

          {state.status === "loading" && <LoadingPanel />}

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

          {ready && nodes.length === 0 && !creatingFolder && (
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
          )}

          {ready && (nodes.length > 0 || creatingFolder) && (
            <div className="flex flex-col gap-4">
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

              <OrgFilesTree
                nodes={nodes}
                projects={projects}
                query={query}
                canManage={canManage}
                openFolders={openFolders}
                expandedAll={expandedAll}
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
              />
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
        </Page>
      }
    />
  )
}
