import { expect, it, vi } from "vitest"
import { fetchIdentity } from "./network-hints"
import { watchNetworkHints } from "./network-observer"

it("reports transitions and identity results without consuming application responses", async () => {
  const report = vi.fn()
  const stop = watchNetworkHints(report)
  const request = vi.fn()
  vi.stubGlobal("fetch", request)
  try {
    window.dispatchEvent(new Event("offline"))
    window.dispatchEvent(new Event("online"))
    const response = Response.json({ ok: true })
    request.mockResolvedValueOnce(response).mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockRejectedValueOnce(new TypeError("disconnected")).mockRejectedValueOnce(new Error("cancelled"))
    expect(await fetchIdentity("/identity", {})).toBe(response)
    expect(response.bodyUsed).toBe(false)
    await fetchIdentity("/identity", {})
    await expect(fetchIdentity("/identity", {})).rejects.toThrow("disconnected")
    await expect(fetchIdentity("/identity", { signal: AbortSignal.abort() })).rejects.toThrow("cancelled")
    stop()
    window.dispatchEvent(new Event("online"))
    expect(report.mock.calls.flat()).toEqual(["network", "network", "success", "failure", "failure"])
  } finally { stop(); vi.unstubAllGlobals() }
})

it("preserves identity responses when the desktop bridge fails", async () => {
  const stop = watchNetworkHints(() => { throw new Error("closed") })
  const response = Response.json({ ok: true })
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response))
  try {
    expect(await fetchIdentity("/identity", {})).toBe(response)
  } finally { stop(); vi.unstubAllGlobals() }
})

it("coalesces transport failures across projects without treating cancellations or HTTP errors as offline", async () => {
  const { observedSyncFetch } = await import("../sync/connection-activity")
  const report = vi.fn()
  const stop = watchNetworkHints(report)
  try {
    await observedSyncFetch("/events", {}, async () => new Response("", { status: 503 }))
    await observedSyncFetch("/events", {}, async () => { throw new DOMException("closed", "AbortError") }).catch(() => {})
    expect(report).not.toHaveBeenCalled()
    const dropped = () => observedSyncFetch("/events", {}, async () => { throw new TypeError("lost") }).catch(() => {})
    await Promise.all([dropped(), dropped(), dropped()])
    expect(report.mock.calls.flat()).toEqual(["sync-failure"])
    window.dispatchEvent(new Event("online"))
    await dropped()
    expect(report.mock.calls.flat()).toEqual(["sync-failure", "network", "sync-failure"])
  } finally { stop() }
})
