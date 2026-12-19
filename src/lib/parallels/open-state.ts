// Parallels panel: whether it is open, per project, on this device. Stored and
// read the way the document preview's flag is (document-preview/open-state.ts),
// so the workspace holds no state of its own for it.

import { useSyncExternalStore } from "react"

const OPEN_STORAGE_KEY_PREFIX = "aquilla:parallels:"

const listeners = new Set<() => void>()

function openStateKey(projectId: string): string {
  return `${OPEN_STORAGE_KEY_PREFIX}${projectId}:open`
}

export function readParallelsOpen(projectId: string): boolean {
  try {
    return window.localStorage.getItem(openStateKey(projectId)) === "true"
  } catch {
    return false
  }
}

export function writeParallelsOpen(projectId: string, value: boolean): void {
  try {
    window.localStorage.setItem(openStateKey(projectId), value ? "true" : "false")
  } catch {
    // localStorage may be unavailable — the panel then cannot be opened.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Whether this project's Parallels panel is open. False without a project. */
export function useParallelsOpen(projectId: string | null | undefined): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (projectId ? readParallelsOpen(projectId) : false),
    () => false,
  )
}
