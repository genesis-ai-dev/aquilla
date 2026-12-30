// AQU-2956: stepping through comments one by one.
//
// A reviewer working a file's comments used to have to go back to the Comments
// list between every one: open the list, click a thread, read it, back to the
// list, click the next. The list already knows the order and the set — its
// filters and sort decide both — but that knowledge died the moment the click
// navigated into the editor, because a comment link carries only the one
// comment it points at.
//
// A *walk* is that ordered set, snapshotted when the reader leaves the list, so
// the drawer they land in can say "Comment 3 of 20" and move to 4 without a
// trip back. It is a position in a list, not a filter of its own: the stops are
// whatever the list was showing, in the order it was showing them, and a new
// click from a re-filtered list simply replaces the walk.

import type { CommentRecord } from "@/lib/sync/comments-read-types"

/** One reachable stop on a walk: the thread, and the cell it hangs on. */
export interface CommentWalkStop {
  fileId: string
  cellId: string
  /** The root comment a step opens — the same comment the list row opens. */
  commentId: string
  /**
   * Every comment id that counts as standing on this stop: the root and its
   * replies. The list lets a reader click a reply directly (AQU-1259), which
   * focuses that reply rather than the root, and a reader who did that is still
   * on this thread — so the stepper has to recognise them as being here instead
   * of vanishing.
   */
  memberIds: readonly string[]
}

export type CommentWalk = readonly CommentWalkStop[]

/**
 * Snapshot the displayed thread list as a walk.
 *
 * `roots` must already be filtered and sorted — pass exactly what the list is
 * rendering, so the walk inherits the author / participant / show-resolved
 * filters rather than re-deriving them.
 *
 * `repliesByParent` is the list's own reply index; it only fills each stop's
 * `memberIds`, and leaving it out costs nothing but the reply-click case.
 *
 * Stops the reader could not actually be taken to are dropped: a thread with no
 * `fileId`/`cellId`, and one whose file is gone (`isNavigable`, the list's own
 * tombstone check). Offering a Next that lands nowhere is worse than a shorter
 * count — the count exists to promise the step will work.
 */
export function buildCommentWalk(
  roots: readonly CommentRecord[],
  repliesByParent: ReadonlyMap<string, CommentRecord[]> = new Map(),
  isNavigable: (fileId: string) => boolean = () => true,
): CommentWalkStop[] {
  const stops: CommentWalkStop[] = []
  for (const root of roots) {
    if (!root.fileId || !root.cellId) continue
    if (!isNavigable(root.fileId)) continue
    const replies = repliesByParent.get(root.commentId) ?? []
    stops.push({
      fileId: root.fileId,
      cellId: root.cellId,
      commentId: root.commentId,
      memberIds: [root.commentId, ...replies.map((reply) => reply.commentId)],
    })
  }
  return stops
}

/**
 * Where `commentId` sits on the walk, or `-1` when it is not on it.
 *
 * A miss is the normal case for a thread opened from its cell's comment badge
 * rather than from the list, and for a walk left over from a different file.
 * Callers show no stepper at all then — an orphan "Comment 1 of 20" would be a
 * lie about where the reader is.
 */
export function walkIndexOf(walk: CommentWalk, commentId: string | null | undefined): number {
  if (!commentId) return -1
  return walk.findIndex((stop) => stop.memberIds.includes(commentId))
}

/**
 * The stop `delta` places along the walk from `commentId`, or `null` at either
 * end (and when `commentId` is not on the walk). Returning null — rather than
 * clamping — is what disables the button: the last comment's Next must stop,
 * not quietly re-open the comment already on screen.
 */
export function stepCommentWalk(
  walk: CommentWalk,
  commentId: string | null | undefined,
  delta: number,
): CommentWalkStop | null {
  const index = walkIndexOf(walk, commentId)
  if (index === -1) return null
  return walk[index + delta] ?? null
}

/**
 * The reader's position for display: a 1-based `index` and the walk's `total`,
 * or `null` when there is no position to show. A walk of one is still a
 * position ("Comment 1 of 1"), because it tells a reader who stepped there that
 * the list held nothing further.
 */
export function commentWalkPosition(
  walk: CommentWalk,
  commentId: string | null | undefined,
): { index: number; total: number } | null {
  const index = walkIndexOf(walk, commentId)
  if (index === -1) return null
  return { index: index + 1, total: walk.length }
}
