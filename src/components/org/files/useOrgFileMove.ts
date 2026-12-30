import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react"
import {
  computeMoveProjectDiff,
  refuseMove,
  type MoveRefusal,
  type OrgFileNodeDto,
  type OrgFileProjectDto,
} from "../../../../shared/org-files"
import { toast } from "@/components/ui/toast"
import { useT, type TFunction } from "@/lib/i18n/I18nProvider"
import { orgSourceProviderLabel } from "./org-files-labels"

export interface OrgDragState {
  id: string
  x: number
  y: number
  /** Folder ID, `null` for org root, or `undefined` when outside the tree. */
  to: string | null | undefined
}

export function formatMoveRefusal(t: TFunction, refusal: MoveRefusal): string {
  if (refusal.reason === "cycle") {
    return t("org.files.refuse.cycle")
  }
  const source = orgSourceProviderLabel(t, refusal.provider)
  if (refusal.reason === "connected_child") {
    return t("org.files.refuse.connectedChild", { source })
  }
  return t("org.files.refuse.connectedTarget", { source })
}

function projectNameList(
  ids: readonly string[],
  projectsById: ReadonlyMap<string, OrgFileProjectDto>,
): string {
  return ids.map((id) => projectsById.get(id)?.name ?? id).join(", ")
}

export function formatMoveSuccessToast(
  t: TFunction,
  placeName: string,
  addedIds: readonly string[],
  lostIds: readonly string[],
  projectsById: ReadonlyMap<string, OrgFileProjectDto>,
): string {
  if (addedIds.length > 0 && lostIds.length > 0) {
    return t("org.files.movedBoth", {
      place: placeName,
      added: projectNameList(addedIds, projectsById),
      lost: projectNameList(lostIds, projectsById),
    })
  }
  if (addedIds.length > 0) {
    return t("org.files.movedNowUsed", {
      place: placeName,
      projects: projectNameList(addedIds, projectsById),
    })
  }
  if (lostIds.length > 0) {
    return t("org.files.movedNoLongerUsed", {
      place: placeName,
      projects: projectNameList(lostIds, projectsById),
    })
  }
  return t("org.files.moved", { place: placeName })
}

export function useOrgFileMove({
  nodes,
  projects,
  enabled,
  onPersistMove,
  onBeforeDragStart,
}: {
  nodes: readonly OrgFileNodeDto[]
  projects: readonly OrgFileProjectDto[]
  enabled: boolean
  onPersistMove: (nodeId: string, toParentId: string | null) => Promise<void>
  onBeforeDragStart?: () => void
}) {
  const t = useT()
  const [drag, setDrag] = useState<OrgDragState | null>(null)
  const nodesRef = useRef(nodes)
  const projectsRef = useRef(projects)
  const enabledRef = useRef(enabled)
  const draggedRef = useRef(false)
  const stopDragRef = useRef<(() => void) | null>(null)
  const executeMoveRef = useRef<
    ((id: string, toParentId: string | null, isUndo?: boolean) => Promise<void>) | null
  >(null)

  useEffect(() => {
    nodesRef.current = nodes
  }, [nodes])

  useEffect(() => {
    projectsRef.current = projects
  }, [projects])

  useEffect(() => {
    enabledRef.current = enabled
  }, [enabled])

  useEffect(() => {
    return () => {
      stopDragRef.current?.()
    }
  }, [])

  const wasDragged = useCallback(() => draggedRef.current, [])

  const executeMove = useCallback(
    async (id: string, toParentId: string | null, isUndo = false) => {
      const currentNodes = nodesRef.current
      const node = currentNodes.find((n) => n.id === id)
      if (!node || node.parentId === toParentId) return

      const refusal = refuseMove(currentNodes, id, toParentId)
      if (refusal) {
        toast.add({
          type: "info",
          title: formatMoveRefusal(t, refusal),
        })
        return
      }

      const previousParentId = node.parentId
      const simulatedAfter: OrgFileNodeDto[] = [
        { ...node, parentId: toParentId },
        ...currentNodes.filter((n) => n.id !== id),
      ]
      const orderedIds = projectsRef.current.map((p) => p.id)
      const diff = computeMoveProjectDiff(
        currentNodes,
        simulatedAfter,
        id,
        orderedIds,
      )
      const projectsById = new Map(projectsRef.current.map((p) => [p.id, p]))
      const destName = toParentId
        ? (currentNodes.find((n) => n.id === toParentId)?.name ?? t("nav.dock.filesTab"))
        : t("nav.dock.filesTab")

      try {
        await onPersistMove(id, toParentId)
        if (!isUndo) {
          toast.add({
            type: "success",
            timeout: 10_000,
            title: formatMoveSuccessToast(
              t,
              destName,
              diff.added,
              diff.lost,
              projectsById,
            ),
            actionProps: {
              children: t("editor.history.undoThis"),
              onClick: () => {
                void executeMoveRef.current?.(id, previousParentId, true)
              },
            },
          })
        }
      } catch {
        toast.add({
          type: "error",
          title: t("org.files.moveFailed", { name: node.name }),
        })
      }
    },
    [onPersistMove, t],
  )

  useEffect(() => {
    executeMoveRef.current = executeMove
  }, [executeMove])

  const move = useCallback(
    (id: string, toParentId: string | null) => {
      void executeMove(id, toParentId, false)
    },
    [executeMove],
  )

  const handleRowPointerDown = useCallback(
    (id: string, event: ReactPointerEvent<HTMLElement>) => {
      if (!enabledRef.current || event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (target?.closest("[data-nodrag]")) return

      const isTouch = event.pointerType === "touch"
      const x0 = event.clientX
      const y0 = event.clientY
      const fromGrip = Boolean(target?.closest("[data-grip]"))
      let active = false
      let x = x0
      let y = y0

      const resolveDropTarget = (): string | null | undefined => {
        const el = document.elementFromPoint(x, y)
        const row = el?.closest("[data-row]")
        if (!row) {
          return el?.closest("[data-root]") ? null : undefined
        }
        const rowId = row.getAttribute("data-row")
        const targetNode = nodesRef.current.find((n) => n.id === rowId)
        if (!targetNode) return undefined
        return targetNode.kind === "folder" && targetNode.id !== id
          ? targetNode.id
          : targetNode.parentId
      }

      const updateDrag = () => {
        setDrag({ id, x, y, to: resolveDropTarget() })
      }

      const startDrag = () => {
        if (active) return
        active = true
        onBeforeDragStart?.()
        updateDrag()
      }

      const timer = window.setTimeout(startDrag, 350)

      const cleanup = () => {
        window.clearTimeout(timer)
        window.removeEventListener("pointermove", onPointerMove)
        window.removeEventListener("pointerup", onPointerUp)
        window.removeEventListener("pointercancel", onCancel)
        window.removeEventListener("touchmove", onTouchMove)
        window.removeEventListener("keydown", onKeyDown)
        stopDragRef.current = null
      }

      const onPointerMove = (moveEvent: PointerEvent) => {
        x = moveEvent.clientX
        y = moveEvent.clientY
        const movedFar = Math.hypot(x - x0, y - y0) > 5
        if (active) {
          updateDrag()
        } else if (movedFar) {
          if (isTouch && !fromGrip) {
            cleanup()
          } else {
            startDrag()
          }
        }
      }

      const onPointerUp = () => {
        cleanup()
        if (!active) return
        draggedRef.current = true
        window.setTimeout(() => {
          draggedRef.current = false
        }, 0)
        const to = resolveDropTarget()
        setDrag(null)
        if (to === undefined) return
        void executeMove(id, to, false)
      }

      const onCancel = () => {
        cleanup()
        setDrag(null)
      }

      const onTouchMove = (touchEvent: TouchEvent) => {
        if (active || fromGrip) {
          touchEvent.preventDefault()
        }
      }

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === "Escape") {
          onCancel()
        }
      }

      stopDragRef.current?.()
      stopDragRef.current = cleanup
      window.addEventListener("pointermove", onPointerMove)
      window.addEventListener("pointerup", onPointerUp)
      window.addEventListener("pointercancel", onCancel)
      window.addEventListener("touchmove", onTouchMove, { passive: false })
      window.addEventListener("keydown", onKeyDown)
    },
    [executeMove, onBeforeDragStart],
  )

  const ghost = (() => {
    if (!drag) return null
    const draggedNode = nodes.find((n) => n.id === drag.id)
    if (!draggedNode) return null
    const refusal =
      drag.to !== undefined ? refuseMove(nodes, drag.id, drag.to) : null
    const targetNode = drag.to ? nodes.find((n) => n.id === drag.to) : null
    let hint = t("org.files.drag.dropOnFolder")
    if (drag.to !== undefined) {
      if (refusal) {
        hint = formatMoveRefusal(t, refusal)
      } else if (draggedNode.parentId === drag.to) {
        hint = t("org.files.drag.alreadyHere")
      } else {
        hint = t("org.files.drag.moveTo", {
          name: targetNode ? targetNode.name : t("nav.dock.filesTab"),
        })
      }
    }
    return {
      name: draggedNode.name,
      hint,
      x: drag.x,
      y: drag.y,
    }
  })()

  return {
    drag,
    ghost,
    wasDragged,
    move,
    handleRowPointerDown,
  }
}
