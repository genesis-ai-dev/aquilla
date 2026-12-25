import { afterEach, describe, expect, it, vi } from "vitest"
import type { ConnectivitySource } from "./connectivity"
import { createServerReachability, webviewReachesServer } from "./server-reachability"

function fakeProbe(initial: boolean | null) {
  let value = initial
  const listeners = new Set<(online: boolean | null) => void>()
  const source: ConnectivitySource = {
    current: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return {
    source,
    set(next: boolean | null) {
      if (next === value) return
      value = next
      for (const listener of listeners) listener(next)
    },
  }
}

/** A web view check whose answers the test hands out one at a time. */
function fakeCheck() {
  const pending: Array<(reachable: boolean) => void> = []
  const check = vi.fn(() => new Promise<boolean>((resolve) => { pending.push(resolve) }))
  return {
    check,
    async answer(reachable: boolean) {
      const resolve = pending.shift()
      if (!resolve) throw new Error("no check is out")
      resolve(reachable)
      await Promise.resolve()
      await Promise.resolve()
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("createServerReachability", () => {
  it("passes online and unknown through without checking", () => {
    const probe = fakeProbe(null)
    const { check } = fakeCheck()
    const reachability = createServerReachability(probe.source, check)
    expect(reachability.current()).toBeNull()
    probe.set(true)
    expect(reachability.current()).toBe(true)
    expect(check).not.toHaveBeenCalled()
  })

  it("keeps the last reading until the web view confirms an offline one", async () => {
    const probe = fakeProbe(true)
    const web = fakeCheck()
    const reachability = createServerReachability(probe.source, web.check)
    const seen: Array<boolean | null> = []
    reachability.subscribe((online) => seen.push(online))
    expect(reachability.current()).toBe(true)

    probe.set(false)
    // Never unknown in between: past the boot wait that reads as "not
    // offline" and would send an expired session to sign-in.
    expect(reachability.current()).toBe(true)
    await web.answer(false)
    expect(reachability.current()).toBe(false)
    expect(seen).toEqual([false])
  })

  it("marks each stretch of offline readings with its own episode", async () => {
    const probe = fakeProbe(true)
    const web = fakeCheck()
    const reachability = createServerReachability(probe.source, web.check)
    expect(reachability.offlineEpisode()).toBeNull()

    probe.set(false)
    // Not offline until the web view confirms it.
    expect(reachability.offlineEpisode()).toBeNull()
    await web.answer(false)
    const first = reachability.offlineEpisode()
    expect(first).not.toBeNull()
    expect(first?.since).toBeTypeOf("number")

    probe.set(true)
    expect(reachability.offlineEpisode()).toBeNull()
    probe.set(false)
    await web.answer(false)
    const second = reachability.offlineEpisode()
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
  })

  it("stays unknown at launch until the web view confirms an offline probe", async () => {
    const probe = fakeProbe(null)
    const web = fakeCheck()
    const reachability = createServerReachability(probe.source, web.check)
    expect(reachability.current()).toBeNull()
    probe.set(false)
    expect(reachability.current()).toBeNull()
    await web.answer(false)
    expect(reachability.current()).toBe(false)
  })

  it("reads online when the web view reaches the server the probe can't (TLS-inspecting proxy)", async () => {
    const probe = fakeProbe(false)
    const web = fakeCheck()
    const reachability = createServerReachability(probe.source, web.check)
    expect(reachability.current()).toBeNull()
    await web.answer(true)
    expect(reachability.current()).toBe(true)
  })

  it("re-checks while the probe stays offline, so a real outage under a wrong probe is noticed", async () => {
    vi.useFakeTimers()
    const probe = fakeProbe(false)
    const web = fakeCheck()
    const reachability = createServerReachability(probe.source, web.check, 1_000)
    const seen: Array<boolean | null> = []
    reachability.subscribe((online) => seen.push(online))
    await web.answer(true)
    expect(reachability.current()).toBe(true)

    vi.advanceTimersByTime(1_000)
    await web.answer(false)
    expect(reachability.current()).toBe(false)
    expect(seen).toEqual([true, false])
  })

  it("stops checking once the probe leaves offline, and drops a check that lands late", async () => {
    vi.useFakeTimers()
    const probe = fakeProbe(false)
    const web = fakeCheck()
    const reachability = createServerReachability(probe.source, web.check, 1_000)
    reachability.current()
    probe.set(true)
    await web.answer(false)
    expect(reachability.current()).toBe(true)
    vi.advanceTimersByTime(5_000)
    expect(web.check).toHaveBeenCalledTimes(1)
  })
})

describe("webviewReachesServer", () => {
  it("counts any answer as reachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })))
    await expect(webviewReachesServer("https://api.example/identity")).resolves.toBe(true)
  })

  it("counts a network error as unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch") }))
    await expect(webviewReachesServer("https://api.example/identity")).resolves.toBe(false)
  })

  it("gives up on a stalled network after the timeout", async () => {
    vi.useFakeTimers()
    vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => new Promise((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
    })))
    const result = webviewReachesServer("https://api.example/identity", 5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(result).resolves.toBe(false)
  })
})
