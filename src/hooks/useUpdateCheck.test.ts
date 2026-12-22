import { probeChunkHost } from "@/lib/chunk-reload"
import { observeDeployment } from "@/lib/release-hints"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import {
  __setUpdateAvailableForTests,
  __startUpdatePollingForTests,
  isNewBuildPublished,
  useUpdateCheck,
} from "./useUpdateCheck"
import {
  BUILD_META_NAMES,
  __resetServedBuildIdentityForTests,
} from "@/lib/build-identity"

const RUNNING_DIGEST = "a".repeat(64)
const NEXT_DIGEST = "b".repeat(64)

/** Stamp the document the way a build does (scripts/content-digest.ts). */
function serveDocument(values: Partial<Record<keyof typeof BUILD_META_NAMES, string>>) {
  for (const [key, name] of Object.entries(BUILD_META_NAMES)) {
    const value = values[key as keyof typeof BUILD_META_NAMES]
    if (value === undefined) continue
    const meta = document.createElement("meta")
    meta.setAttribute("name", name)
    meta.setAttribute("content", value)
    document.head.appendChild(meta)
  }
  __resetServedBuildIdentityForTests()
}

// AQU-2654: the update poll only feeds an indicator. A hidden tab skips it and
// catches up once when it is shown again.
describe("useUpdateCheck — the poll pauses in a hidden tab", () => {
  let stop: () => void
  let hidden = false
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ sha: "abc1234" }))
  const versionChecks = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith("/version.json")).length

  beforeEach(() => {
    vi.useFakeTimers()
    hidden = false
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden)
    fetchMock.mockClear()
    vi.stubGlobal("fetch", fetchMock)
    serveDocument({ sha: "abc1234" })
    stop = __startUpdatePollingForTests()
    fetchMock.mockClear() // ignore the launch check
  })
  afterEach(() => {
    stop()
    document.head.querySelectorAll("meta[name^='aq-']").forEach((el) => el.remove())
    __resetServedBuildIdentityForTests()
    __setUpdateAvailableForTests(false)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const show = (visible: boolean) => {
    hidden = !visible
    document.dispatchEvent(new Event("visibilitychange"))
  }

  it("shares the live version request with stale-route recovery without caching success", async () => {
    // The launch request started in beforeEach. A race in the same tick
    // must not make a second request.
    window.dispatchEvent(new Event("offline"))
    window.dispatchEvent(new Event("online"))
    expect(await probeChunkHost()).toBe(true)
    expect(versionChecks()).toBe(1)
    expect(await probeChunkHost()).toBe(true)
    expect(versionChecks()).toBe(2)
  })

  it("checks every minute while visible", async () => {
    await vi.advanceTimersByTimeAsync(59_999)
    expect(versionChecks()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(versionChecks()).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(versionChecks()).toBe(2)
  })

  it("checks on a fast reconnect without waiting for the fallback", async () => {
    window.dispatchEvent(new Event("offline"))
    window.dispatchEvent(new Event("online"))
    window.dispatchEvent(new Event("online"))
    expect(versionChecks()).toBe(1)
  })

  it("coalesces hints, polls a minute after the early check and stops on unmount", async () => {
    await vi.advanceTimersByTimeAsync(45_000)
    vi.spyOn(Math, "random").mockReturnValue(0.5)
    observeDeployment("001122aabbcc")
    observeDeployment("001122aabbcc")
    observeDeployment("001122aabbee")
    expect(versionChecks()).toBe(0)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(versionChecks()).toBe(1)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(versionChecks()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(versionChecks()).toBe(2)
    observeDeployment("001122aabbff")
    stop()
    observeDeployment("001122aabbdd")
    await vi.advanceTimersByTimeAsync(60_000)
    expect(versionChecks()).toBe(2)
  })

  it("sends nothing while hidden, then checks once on return", async () => {
    show(false)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(versionChecks()).toBe(0)
    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(versionChecks()).toBe(1)
    // The catch-up is one check, not one per skipped tick.
    show(false)
    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(versionChecks()).toBe(1)
  })

  it("a short absence that skipped no tick adds no request on return", async () => {
    await vi.advanceTimersByTimeAsync(10_000)
    show(false)
    await vi.advanceTimersByTimeAsync(30_000)
    show(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(versionChecks()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000 - 40_000)
    expect(versionChecks()).toBe(1)
  })
})

/**
 * AQU-2993 — a release that only restamped the build identity has a new commit
 * and byte-identical assets. Comparing commits told every open tab to reload
 * for nothing; the content digest is what the comparison is for.
 */
describe("useUpdateCheck — what counts as a new build", () => {
  const running = { sha: "abc1234", contentHash: RUNNING_DIGEST }

  it("a metadata-only release is not a new build", () => {
    expect(isNewBuildPublished(running, { sha: "def5678", contentHash: RUNNING_DIGEST })).toBe(false)
  })

  it("changed content is a new build, even at the same commit", () => {
    expect(isNewBuildPublished(running, { sha: "abc1234", contentHash: NEXT_DIGEST })).toBe(true)
  })

  it.each([
    ["publishes no digest at all (a deploy from before this change)", { sha: "def5678" }],
    ["publishes a placeholder a failed stamp left behind", { sha: "def5678", contentHash: "__AQ_CONTENT_HASH__" }],
    ["publishes a malformed digest", { sha: "def5678", contentHash: "not-a-digest" }],
  ])("falls back to the commit when version.json %s", (_label, published) => {
    expect(isNewBuildPublished(running, published)).toBe(true)
    // Same commit, no usable digest: nothing to report, exactly as before.
    expect(isNewBuildPublished(running, { ...published, sha: "abc1234" })).toBe(false)
  })

  it("falls back to the commit when the running document carries no digest", () => {
    const legacy = { sha: "abc1234", contentHash: null }
    expect(isNewBuildPublished(legacy, { sha: "def5678", contentHash: NEXT_DIGEST })).toBe(true)
    expect(isNewBuildPublished(legacy, { sha: "abc1234", contentHash: NEXT_DIGEST })).toBe(false)
  })

  it("an empty version.json reports nothing rather than everything", () => {
    expect(isNewBuildPublished(running, {})).toBe(false)
  })
})

/**
 * The composition of the two halves: what a build stamps into the document and
 * what it publishes in version.json, through the poller that compares them
 * (AGENTS.md testing rule 12).
 */
describe("useUpdateCheck — a metadata-only release reaches the poller as nothing", () => {
  let stop: () => void
  const respond = (body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)))

  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(document, "hidden", "get").mockReturnValue(false)
  })
  afterEach(() => {
    stop()
    document.head.querySelectorAll("meta[name^='aq-']").forEach((el) => el.remove())
    __resetServedBuildIdentityForTests()
    __setUpdateAvailableForTests(false)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const poll = async () => {
    stop = __startUpdatePollingForTests()
    await vi.advanceTimersByTimeAsync(60_000)
  }

  it("raises no indicator for a new commit with the same content", async () => {
    serveDocument({ sha: "abc1234", contentHash: RUNNING_DIGEST })
    respond({ sha: "def5678", branch: "release/2026/12/19", contentHash: RUNNING_DIGEST })
    await poll()
    expect(renderHook(() => useUpdateCheck()).result.current).toBe(false)
  })

  it("raises the indicator once the content really changes", async () => {
    serveDocument({ sha: "abc1234", contentHash: RUNNING_DIGEST })
    respond({ sha: "def5678", contentHash: NEXT_DIGEST })
    await poll()
    expect(renderHook(() => useUpdateCheck()).result.current).toBe(true)
  })
})
