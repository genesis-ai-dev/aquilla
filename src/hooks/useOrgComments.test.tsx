import { renderHook, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useOrgComments } from "./useOrgComments"

afterEach(() => vi.unstubAllGlobals())

describe("org comments", () => {
  it("follows org cursors and retains file labels from both pages", async () => {
    const page = (id: string, nextCursor: string | null) => Response.json({
      comments: [{ projectId: "p1", commentId: id }], failedProjects: ["Frozen"],
      projects: [{ id: "p1", name: "Project", files: [{ id, name: id }] }], nextCursor,
    })
    const fetcher = vi.fn().mockResolvedValueOnce(page("one", "next")).mockResolvedValueOnce(page("two", null))
    vi.stubGlobal("fetch", fetcher)
    const hook = renderHook(() => useOrgComments({ orgId: 1, jwt: "jwt" }))
    await waitFor(() => expect(hook.result.current.comments).toHaveLength(2))
    expect(fetcher.mock.calls.map(([url]) => new URL(url, "http://localhost").pathname)).toEqual(
      Array(2).fill(expect.stringMatching(/\/api\/v2\/orgs\/1\/comments$/)),
    )
    expect(fetcher.mock.calls[1][0]).toContain("cursor=next")
    expect(hook.result.current.projects[0].files.map(f => f.id)).toEqual(["one", "two"])
    expect(hook.result.current.failedProjects).toEqual(["Frozen"])
  })

  it("reports a failed read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 403 })))
    const hook = renderHook(() => useOrgComments({ orgId: 1, jwt: "jwt" }))
    await waitFor(() => expect(hook.result.current.error).toBeTruthy())
  })

  it("waits for an org and a session", () => {
    const fetcher = vi.fn()
    vi.stubGlobal("fetch", fetcher)
    renderHook(() => useOrgComments({ orgId: null, jwt: "jwt" }))
    renderHook(() => useOrgComments({ orgId: 1, jwt: null }))
    expect(fetcher).not.toHaveBeenCalled()
  })
})
