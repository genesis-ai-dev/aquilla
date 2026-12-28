// AQU-2956: the live walk — the ordered comment set the reader is stepping
// through, handed from the Comments list to the editor's comments drawer.
//
// It is one module-level store rather than context because the two ends never
// share a mount: clicking a thread navigates the workspace's center surface
// from the Comments list to the editor, so the list unmounts as the drawer
// opens. Nothing is persisted — a walk is a position inside one sitting, and a
// walk restored from storage next week would offer to step through comments the
// filters no longer match.

import { useSyncExternalStore } from "react"
import type { CommentWalk, CommentWalkStop } from "@/lib/comments/comment-walk"

const EMPTY: CommentWalk = []

let walk: CommentWalk = EMPTY
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Replace the walk with the list the reader is leaving.
 *
 * Called as a comment surface navigates into the editor, with the stops it was
 * displaying. Replacing (never merging) is the point: the walk must mean "the
 * list as it was when I clicked", so re-filtering and clicking again starts a
 * new walk instead of stepping through a stale union of both.
 */
export function setCommentWalk(stops: readonly CommentWalkStop[]): void {
  walk = stops.length > 0 ? stops : EMPTY
  emit()
}

/** Forget the walk. The drawer then shows no stepper. */
export function clearCommentWalk(): void {
  if (walk === EMPTY) return
  walk = EMPTY
  emit()
}

/** Read without subscribing — for callbacks, which must not re-render. */
export function getCommentWalk(): CommentWalk {
  return walk
}

/** The current walk, re-rendering the caller when it is replaced. */
export function useCommentWalk(): CommentWalk {
  return useSyncExternalStore(subscribe, getCommentWalk, getCommentWalk)
}
