/**
 * AQU-2956 — the walk is the Comments list, carried into the editor.
 *
 * A French language advisor on the BibleProject call asked to step through a
 * file's comments without going back to the list between each one. These are
 * the rules that make "Comment 3 of 20" honest: the set and the order are the
 * list's (filters included), the ends stop rather than wrap, and a comment that
 * is not on the walk has no position at all.
 */
import { describe, it, expect } from "vitest"
import type { CommentRecord } from "@/lib/sync/comments-read-types"
import {
  buildCommentWalk,
  commentWalkPosition,
  stepCommentWalk,
  walkIndexOf,
} from "./comment-walk"

function root(
  commentId: string,
  over: Partial<CommentRecord> = {},
): CommentRecord {
  return {
    commentId,
    projectId: "proj-1",
    scopeKind: "cell",
    fileId: "file-1",
    cellId: `cell-${commentId}`,
    parentCommentId: null,
    body: "looks good",
    resolved: false,
    authorId: "fitia",
    authorLabel: "Fitia",
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    ...over,
  }
}

describe("buildCommentWalk (AQU-2956)", () => {
  it("keeps the order it was given — the list's sort is the walk's order", () => {
    const walk = buildCommentWalk([root("c3"), root("c1"), root("c2")])
    expect(walk.map((stop) => stop.commentId)).toEqual(["c3", "c1", "c2"])
  })

  it("carries the cell each comment hangs on, so a step can open it", () => {
    expect(buildCommentWalk([root("c1", { fileId: "file-7", cellId: "GEN 1:1" })])).toEqual([
      { fileId: "file-7", cellId: "GEN 1:1", commentId: "c1", memberIds: ["c1"] },
    ])
  })

  it("is exactly the roots handed to it — a filtered list makes a filtered walk", () => {
    // The caller passes `displayedRoots`, so "only Fitia's comments" is already
    // decided upstream; the walk must not widen it back out.
    const displayed = [root("c1", { authorId: "fitia" }), root("c4", { authorId: "fitia" })]
    const walk = buildCommentWalk(displayed)
    expect(walk).toHaveLength(2)
    expect(commentWalkPosition(walk, "c4")).toEqual({ index: 2, total: 2 })
  })

  it("drops a thread with no cell to open", () => {
    const walk = buildCommentWalk([
      root("c1"),
      root("project-level", { fileId: null, cellId: null }),
      root("c2"),
    ])
    expect(walk.map((stop) => stop.commentId)).toEqual(["c1", "c2"])
  })

  it("drops a thread whose file is gone, rather than promising a dead stop", () => {
    const walk = buildCommentWalk(
      [root("c1", { fileId: "file-1" }), root("c2", { fileId: "deleted-file" })],
      new Map(),
      (fileId) => fileId === "file-1",
    )
    expect(walk.map((stop) => stop.commentId)).toEqual(["c1"])
  })

  it("counts a thread's replies as standing on that thread's stop", () => {
    // The list lets a reader click a reply (AQU-1259), which focuses the reply
    // rather than the root. They are still on thread 2 of 2, not nowhere.
    const walk = buildCommentWalk(
      [root("c1"), root("c2")],
      new Map([["c2", [root("reply-9", { parentCommentId: "c2" })]]]),
    )
    expect(walk[1].memberIds).toEqual(["c2", "reply-9"])
    expect(commentWalkPosition(walk, "reply-9")).toEqual({ index: 2, total: 2 })
    // …and a step from the reply moves to the next THREAD, not the next reply.
    expect(stepCommentWalk(walk, "reply-9", -1)?.commentId).toBe("c1")
  })
})

describe("walkIndexOf / commentWalkPosition (AQU-2956)", () => {
  const walk = buildCommentWalk([root("c1"), root("c2"), root("c3")])

  it("reports a 1-based position out of the walk's length", () => {
    expect(commentWalkPosition(walk, "c1")).toEqual({ index: 1, total: 3 })
    expect(commentWalkPosition(walk, "c3")).toEqual({ index: 3, total: 3 })
  })

  it("has no position for a comment that is not on the walk", () => {
    // A thread opened from its cell's comment badge, or a walk from another
    // list: showing "Comment 1 of 3" here would misreport where the reader is.
    expect(walkIndexOf(walk, "someone-elses-comment")).toBe(-1)
    expect(commentWalkPosition(walk, "someone-elses-comment")).toBeNull()
  })

  it("has no position with no focused comment and none on an empty walk", () => {
    expect(commentWalkPosition(walk, null)).toBeNull()
    expect(commentWalkPosition([], "c1")).toBeNull()
  })

  it("still gives a single comment a position", () => {
    expect(commentWalkPosition(buildCommentWalk([root("only")]), "only")).toEqual({
      index: 1,
      total: 1,
    })
  })
})

describe("stepCommentWalk (AQU-2956)", () => {
  const walk = buildCommentWalk([root("c1"), root("c2"), root("c3")])

  it("moves forward and back one stop", () => {
    expect(stepCommentWalk(walk, "c2", 1)?.commentId).toBe("c3")
    expect(stepCommentWalk(walk, "c2", -1)?.commentId).toBe("c1")
  })

  it("stops at both ends instead of wrapping", () => {
    expect(stepCommentWalk(walk, "c3", 1)).toBeNull()
    expect(stepCommentWalk(walk, "c1", -1)).toBeNull()
  })

  it("cannot be stepped from a comment that is not on the walk", () => {
    expect(stepCommentWalk(walk, "unknown", 1)).toBeNull()
    expect(stepCommentWalk(walk, null, 1)).toBeNull()
  })

  it("walks the whole list end to end, visiting each comment once", () => {
    const seen: string[] = ["c1"]
    let current = "c1"
    for (;;) {
      const next = stepCommentWalk(walk, current, 1)
      if (!next) break
      current = next.commentId
      seen.push(current)
    }
    expect(seen).toEqual(["c1", "c2", "c3"])
  })
})
