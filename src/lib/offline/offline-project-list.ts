// Desktop: the projects one account can open on this device with no connection
// — the offline org pages list these in place of the server directory.
import { useCallback, useRef, useSyncExternalStore } from "react"
import type { Store } from "@livestore/livestore"
import { readProjectSnapshot } from "./project-snapshot"
import { isProjectUnavailable, subscribeProjectAccess } from "./project-access"
import { tables, type schema } from "./schema"

export interface OfflineProjectListItem {
  id: string
  name: string
  orgId: number | null
  syncedAt: Date | null
}

/**
 * Downloaded projects `owner` can open offline: ready, and holding a snapshot
 * stored for that account — a project another account downloaded on this
 * device has nothing to build the workspace from (project-snapshot.ts).
 */
export function listOfflineProjects(store: Store<typeof schema>, owner: string): OfflineProjectListItem[] {
  const ready = store.query(tables.offlineProjects.select().where({ status: "ready" }))
  const items: OfflineProjectListItem[] = []
  for (const { projectId, syncedAt } of ready) {
    // A known refusal takes precedence over a cached download. Keep its
    // queued edits intact so a later access grant can resume sync.
    if (isProjectUnavailable(projectId)) continue
    const snapshot = readProjectSnapshot(store, projectId, owner)
    if (!snapshot || snapshot.archivedAt || snapshot.isActive === false) continue
    const row = store.query(tables.projects.select().where({ id: projectId }).first())
    const storedOrgId = row?.orgId ? Number(row.orgId) : NaN
    items.push({
      id: projectId,
      name: row?.name || snapshot.name || projectId,
      orgId: Number.isFinite(storedOrgId) ? storedOrgId : (snapshot.orgId ?? null),
      syncedAt: syncedAt ?? row?.syncedAt ?? null,
    })
  }
  return items.sort((a, b) => a.name.localeCompare(b.name))
}

const NONE: OfflineProjectListItem[] = []

/** {@link listOfflineProjects}, kept current as downloads finish or are removed. */
export function useOfflineProjectList(
  store: Store<typeof schema> | null,
  owner: string | null,
): OfflineProjectListItem[] {
  // useSyncExternalStore calls getSnapshot on every render and wants the same
  // array back until something changed. Listing reads every ready project's
  // row and snapshot, so it runs once per store change — `version` counts
  // those — not once per render; an unchanged list keeps the previous array.
  const version = useRef(0)
  const last = useRef<{ version: number; store: typeof store; owner: string | null; key: string; items: OfflineProjectListItem[] }>({
    version: -1, store: null, owner: null, key: "[]", items: NONE,
  })
  // Both tables feed the list: `offline_projects` for which are ready,
  // `projects` for names, org and the owner's snapshot (written after the
  // download when the owner wasn't known yet) — so `projects` is watched whole,
  // snapshot column included.
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!store) return () => {}
      // React re-reads the snapshot right after subscribing; a change between
      // the first render and now must not be answered from the cache.
      version.current += 1
      const changed = () => {
        version.current += 1
        onChange()
      }
      const unsubscribes = [
        subscribeProjectAccess(changed),
        store.subscribe(tables.offlineProjects.select(), changed),
        store.subscribe(tables.projects.select(), changed),
      ]
      return () => { for (const unsubscribe of unsubscribes) unsubscribe() }
    },
    [store],
  )
  const getSnapshot = useCallback(() => {
    const prev = last.current
    if (prev.version === version.current && prev.store === store && prev.owner === owner) return prev.items
    const items = store && owner ? listOfflineProjects(store, owner) : NONE
    const key = JSON.stringify(items)
    last.current = { version: version.current, store, owner, key, items: key === prev.key ? prev.items : items }
    return last.current.items
  }, [store, owner])
  return useSyncExternalStore(subscribe, getSnapshot)
}
