import { useMemo, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import {
  ChevronRight,
  FileText,
  Folder,
  GripVertical,
  Lock,
  SlidersHorizontal,
} from "lucide-react"
import {
  ancestors,
  connectedAncestor,
  moveDestinations,
  refuseMove,
  type OrgFileNodeDto,
  type OrgFileProjectDto,
  type OrgFileVersionDto,
} from "../../../../shared/org-files"
import { OrgFileRowDetails } from "@/components/org/files/OrgFileRowDetails"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { AppTooltip } from "@/components/ui/tooltip"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { formatCount, formatRelativeTime } from "@/lib/i18n/format"
import { cn } from "@/lib/utils"
import { orgSourceProviderLabel } from "./org-files-labels"
import { UseInProjectsPopover } from "./UseInProjectsPopover"
import type { OrgDragState } from "./useOrgFileMove"

type FlatRow =
  | {
      kind: "node"
      node: OrgFileNodeDto
      depth: number
      isOpen: boolean
      nodeAncestors: OrgFileNodeDto[]
      movable: boolean
    }
  | {
      kind: "more"
      parentId: string
      depth: number
      remainingCount: number
    }

export function OrgFilesTree({
  jwt,
  orgId,
  nodes,
  projects,
  query,
  canManage,
  openFolders,
  expandedAll,
  expandedFileId,
  creatingFolder,
  drag,
  moveMenuNodeId,
  preloadedVersionsByNode,
  onMoveMenuNodeIdChange,
  wasDragged,
  onRowPointerDown,
  onToggleFolder,
  onToggleFile,
  onShowAllInFolder,
  onToggleProject,
  onOpenSettings,
  onReconnect,
  onMoveTo,
  onCreateFolder,
  onCancelCreateFolder,
  onPreviewSource,
  onPreviewProjectExport,
  onReplaceFile,
  onArchiveToggle,
  onOpenDiff,
}: {
  jwt: string
  orgId: number
  nodes: readonly OrgFileNodeDto[]
  projects: readonly OrgFileProjectDto[]
  query: string
  canManage: boolean
  openFolders: Readonly<Record<string, boolean>>
  expandedAll: Readonly<Record<string, boolean>>
  expandedFileId: string | null
  creatingFolder: boolean
  drag: OrgDragState | null
  moveMenuNodeId: string | null
  preloadedVersionsByNode?: Readonly<Record<string, readonly OrgFileVersionDto[]>>
  onMoveMenuNodeIdChange: (nodeId: string | null) => void
  wasDragged: () => boolean
  onRowPointerDown: (id: string, event: ReactPointerEvent<HTMLElement>) => void
  onToggleFolder: (folderId: string) => void
  onToggleFile: (fileId: string) => void
  onShowAllInFolder: (folderId: string) => void
  onToggleProject: (nodeId: string, projectId: string, enabled: boolean) => void
  onOpenSettings: (folderId: string) => void
  onReconnect: (folderId: string) => void
  onMoveTo: (nodeId: string, toParentId: string | null) => void
  onCreateFolder: (name: string) => Promise<void>
  onCancelCreateFolder: () => void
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
  const q = query.trim().toLowerCase()

  const rows = useMemo(() => {
    const keepIds = new Set<string>()
    if (q) {
      for (const n of nodes) {
        if (n.name.toLowerCase().includes(q)) {
          keepIds.add(n.id)
          for (const anc of ancestors(nodes, n.id)) {
            keepIds.add(anc.id)
          }
        }
      }
    }

    const out: FlatRow[] = []
    const walk = (parentId: string | null, depth: number) => {
      const kids = nodes.filter(
        (n) => n.parentId === parentId && (!q || keepIds.has(n.id)),
      )
      const cut =
        parentId != null && !q && !expandedAll[parentId] && kids.length > 10
          ? 8
          : kids.length

      for (const n of kids.slice(0, cut)) {
        const isOpen = q ? true : Boolean(openFolders[n.id])
        const nodeAncestors = ancestors(nodes, n.id)
        const movable = canManage && !connectedAncestor(nodes, n.id) && !q
        out.push({
          kind: "node",
          node: n,
          depth,
          isOpen,
          nodeAncestors,
          movable,
        })
        if (n.kind === "folder" && isOpen) {
          walk(n.id, depth + 1)
        }
      }

      if (cut < kids.length && parentId != null) {
        out.push({
          kind: "more",
          parentId,
          depth,
          remainingCount: kids.length - cut,
        })
      }
    }

    walk(null, 0)
    return out
  }, [canManage, expandedAll, nodes, openFolders, q])

  const dragRefusal =
    drag && drag.to !== undefined ? refuseMove(nodes, drag.id, drag.to) : null
  const draggedNode = drag ? (nodes.find((n) => n.id === drag.id) ?? null) : null
  const isRootTarget =
    Boolean(drag) &&
    drag?.to === null &&
    draggedNode?.parentId !== null &&
    dragRefusal == null

  return (
    <div
      data-root="1"
      className={cn(
        "rounded-lg border border-border bg-card p-1",
        isRootTarget && "ring-2 ring-inset ring-primary/60",
      )}
    >
      <ul role="tree" aria-label={t("nav.dock.filesTab")} className="flex flex-col">
        {creatingFolder && (
          <NewFolderRow
            onCancel={onCancelCreateFolder}
            onCreate={onCreateFolder}
          />
        )}

        {rows.map((row): ReactNode => {
          if (row.kind === "more") {
            return (
              <li
                key={`more:${row.parentId}`}
                className="flex min-h-10 items-center rounded-md hover:bg-accent/40"
                style={{ paddingInlineStart: `${60 + row.depth * 20}px` }}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2 font-normal text-muted-foreground hover:text-foreground"
                  onClick={() => onShowAllInFolder(row.parentId)}
                >
                  {t("common.listShowMore", {
                    count: formatCount(row.remainingCount, locale),
                  })}
                </Button>
              </li>
            )
          }

          const { node, depth, isOpen, nodeAncestors, movable } = row
          const isBeingDragged = drag?.id === node.id
          const isFileExpanded = node.kind === "file" && expandedFileId === node.id
          const isArchived = node.archivedAt != null
          const isFolderDropTarget =
            Boolean(drag) &&
            drag?.to === node.id &&
            node.kind === "folder" &&
            dragRefusal == null
          const places =
            moveMenuNodeId === node.id ? moveDestinations(nodes, node.id) : []

          return (
            <li
              key={node.id}
              role="treeitem"
              aria-expanded={node.kind === "folder" ? isOpen : isFileExpanded}
              data-row={node.id}
              onPointerDown={(event) => onRowPointerDown(node.id, event)}
              className="flex flex-col"
            >
              <div
                className={cn(
                  "group/row relative flex min-h-10 items-center gap-1.5 rounded-md pe-2 select-none hover:bg-accent/40 focus-within:bg-accent/40",
                  isFolderDropTarget && "bg-primary/10 ring-2 ring-inset ring-primary/60",
                  isBeingDragged && "opacity-45",
                  isArchived && "opacity-65",
                )}
                style={{ paddingInlineStart: `${18 + depth * 20}px` }}
              >
                {movable && (
                  <DropdownMenu
                    open={moveMenuNodeId === node.id}
                    onOpenChange={(open) => {
                      if (open && wasDragged()) return
                      onMoveMenuNodeIdChange(open ? node.id : null)
                    }}
                  >
                    <DropdownMenuTrigger
                      data-grip="1"
                      aria-label={t("org.files.moveLabel", { name: node.name })}
                      render={
                        <button
                          type="button"
                          className="absolute inline-flex h-8 w-5 cursor-grab items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 hover:bg-accent focus-visible:opacity-100 data-popup-open:opacity-100 [@media(hover:none)]:opacity-100"
                          style={{ insetInlineStart: `${1 + depth * 20}px` }}
                          onClick={(event) => {
                            event.stopPropagation()
                          }}
                        />
                      }
                    >
                      <GripVertical className="size-3.5" aria-hidden />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      data-nodrag="1"
                      className="min-w-52"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>{t("org.files.moveTo")}</DropdownMenuLabel>
                        {places.length === 0 ? (
                          <DropdownMenuItem disabled>
                            {t("org.files.noOtherFolders")}
                          </DropdownMenuItem>
                        ) : (
                          places.map((dest) => (
                            <DropdownMenuItem
                              key={dest.id ?? "root"}
                              onClick={() => {
                                onMoveMenuNodeIdChange(null)
                                onMoveTo(node.id, dest.id)
                              }}
                            >
                              {dest.name ?? t("nav.dock.filesTab")}
                            </DropdownMenuItem>
                          ))
                        )}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}

                {node.kind === "folder" ? (
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => {
                      if (!wasDragged()) onToggleFolder(node.id)
                    }}
                    className="flex min-h-10 min-w-0 items-center gap-2 rounded px-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform",
                        isOpen ? "rotate-90" : "rtl:rotate-180",
                      )}
                      aria-hidden
                    />
                    <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate text-sm font-normal text-foreground">
                      {node.name}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-expanded={isFileExpanded}
                    onClick={() => {
                      if (!wasDragged()) onToggleFile(node.id)
                    }}
                    className="flex min-h-10 min-w-0 items-center gap-2 rounded px-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronRight
                      className={cn(
                        "size-3.5 shrink-0 text-muted-foreground transition-transform",
                        isFileExpanded ? "rotate-90" : "rtl:rotate-180",
                      )}
                      aria-hidden
                    />
                    <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate text-sm text-foreground">{node.name}</span>
                    {node.versionNumber > 1 && (
                      <Badge variant="soft" className="ms-0.5">
                        v{node.versionNumber}
                      </Badge>
                    )}
                    {isArchived && (
                      <Badge variant="outline" className="ms-0.5">
                        {t("org.files.archivedBadge")}
                      </Badge>
                    )}
                  </button>
                )}

                {node.sourceProvider && (
                  <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                    {orgSourceProviderLabel(t, node.sourceProvider)}
                  </span>
                )}

                {node.adminsOnly && (
                  <AppTooltip content={t("org.files.adminsOnly")}>
                    <span
                      role="img"
                      aria-label={t("org.files.adminsOnly")}
                      className="inline-flex shrink-0 text-muted-foreground"
                    >
                      <Lock className="size-3.5" aria-hidden />
                    </span>
                  </AppTooltip>
                )}

                {canManage && node.kind === "folder" && node.sourceProvider && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("org.files.folderSettings")}
                    data-nodrag="1"
                    onClick={(event) => {
                      event.stopPropagation()
                      onOpenSettings(node.id)
                    }}
                    className="size-7 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                  >
                    <SlidersHorizontal className="size-3.5" aria-hidden />
                  </Button>
                )}

                {node.sourceProvider && node.sourceStatus === "lost" && (
                  <span
                    data-nodrag="1"
                    className="inline-flex items-center gap-2 text-[13px] whitespace-nowrap text-destructive"
                  >
                    <span>{t("org.files.lostConnection")}</span>
                    {canManage && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-[13px] text-foreground"
                        onClick={(event) => {
                          event.stopPropagation()
                          onReconnect(node.id)
                        }}
                      >
                        {t("langquest.wizard.reconnect")}
                      </Button>
                    )}
                  </span>
                )}

                <span className="flex-1" />

                <UseInProjectsPopover
                  node={node}
                  ancestors={nodeAncestors}
                  projects={projects}
                  wasDragged={wasDragged}
                  onToggleProject={onToggleProject}
                />

                {node.kind === "file" && (
                  <span className="hidden min-w-20 shrink-0 text-end text-[13px] text-muted-foreground sm:inline">
                    {formatRelativeTime(node.updatedAt, locale)}
                  </span>
                )}
              </div>

              {isFileExpanded && (
                <OrgFileRowDetails
                  jwt={jwt}
                  orgId={orgId}
                  node={node}
                  nodes={nodes}
                  projects={projects}
                  canManage={canManage}
                  preloadedVersions={preloadedVersionsByNode?.[node.id]}
                  onPreviewSource={onPreviewSource}
                  onPreviewProjectExport={onPreviewProjectExport}
                  onReplaceFile={onReplaceFile}
                  onArchiveToggle={onArchiveToggle}
                  onOpenDiff={onOpenDiff}
                />
              )}
            </li>
          )
        })}

        {rows.length === 0 && !creatingFolder && (
          <li className="px-3 py-3 text-sm text-muted-foreground">
            {t("org.files.noMatches")}
          </li>
        )}
      </ul>
    </div>
  )
}

function NewFolderRow({
  onCancel,
  onCreate,
}: {
  onCancel: () => void
  onCreate: (name: string) => Promise<void>
}) {
  const t = useT()
  const [name, setName] = useState("")
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed || saving) return
    setSaving(true)
    setFailed(false)
    try {
      await onCreate(trimmed)
    } catch {
      setFailed(true)
      setSaving(false)
    }
  }

  return (
    <li
      data-nodrag="1"
      className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-dashed border-primary/40 bg-accent/30 py-1 ps-[44px] pe-2"
    >
      <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <Input
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") void submit()
          if (event.key === "Escape") onCancel()
        }}
        placeholder={t("org.access.tree.folderName")}
        aria-label={t("org.access.tree.folderName")}
        className="h-8 min-w-40 flex-1"
      />
      <Button type="button" variant="outline" size="sm" onClick={onCancel}>
        {t("common.cancel")}
      </Button>
      <Button
        type="button"
        size="sm"
        disabled={!name.trim() || saving}
        onClick={() => void submit()}
      >
        {t("org.access.tree.createFolder")}
      </Button>
      {failed && (
        <p role="alert" className="basis-full ps-6 text-sm text-destructive">
          {t("org.files.folderFailed")}
        </p>
      )}
    </li>
  )
}
