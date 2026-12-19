import { afterEach, describe, expect, it, vi } from "vitest"
import {
  __resetUpdateSpaceForTests,
  evaluateUpdateSpace,
  getUpdateSpace,
  isSameUpdateSpace,
  ORIGIN_VOLUME_ID,
  peakBytesByVolume,
  publishUpdateSpace,
  readOriginVolume,
  recheckUpdateSpace,
  subscribeUpdateSpace,
  UPDATE_WRITE_RESERVE_BYTES,
  updatesMayProceedUnattended,
  type UpdateSpace,
  type VolumeCost,
  type VolumeReport,
} from "./update-space"

const MB = 1024 * 1024

afterEach(() => {
  __resetUpdateSpaceForTests()
  vi.restoreAllMocks()
})

/**
 * The ticket's worked example: an update needing 350 MB on a volume with 120 MB
 * free must report a 230 MB shortfall. The reserve is part of the 350, so the
 * declared phases come to 350 − reserve.
 */
const NEEDED = 350 * MB
const declaredBytes = NEEDED - UPDATE_WRITE_RESERVE_BYTES
const costs: readonly VolumeCost[] = [
  { volumeId: "bundles", phase: "download", bytes: declaredBytes / 2 },
  { volumeId: "bundles", phase: "extract", bytes: declaredBytes / 2 },
]

function volume(freeBytes: number | null, id = "bundles", label = "Macintosh HD"): VolumeReport {
  return { id, label, freeBytes }
}

describe("peakBytesByVolume", () => {
  it("sums the remaining phases on each volume and charges the write reserve once", () => {
    const peak = peakBytesByVolume([
      { volumeId: "bundles", phase: "download", bytes: 100 * MB },
      { volumeId: "bundles", phase: "extract", bytes: 200 * MB },
      { volumeId: "data", phase: "migrate", bytes: 10 * MB },
    ])
    expect(peak.get("bundles")).toBe(300 * MB + UPDATE_WRITE_RESERVE_BYTES)
    expect(peak.get("data")).toBe(10 * MB + UPDATE_WRITE_RESERVE_BYTES)
  })

  it("drops phases already finished, so a recheck between phases narrows the estimate", () => {
    const all = peakBytesByVolume(costs, "download")
    const afterDownload = peakBytesByVolume(costs, "extract")
    expect(all.get("bundles")).toBe(NEEDED)
    expect(afterDownload.get("bundles")).toBe(declaredBytes / 2 + UPDATE_WRITE_RESERVE_BYTES)
    expect(afterDownload.get("bundles")).toBeLessThan(all.get("bundles") ?? 0)
  })

  it("charges nothing to a volume with no costs", () => {
    expect(peakBytesByVolume([]).size).toBe(0)
  })
})

describe("evaluateUpdateSpace", () => {
  it("names the volume and the additional bytes required (350 MB needed, 120 MB free → 230 MB)", () => {
    const space = evaluateUpdateSpace(costs, [volume(120 * MB)])
    expect(space).toEqual({
      kind: "short",
      volume: "Macintosh HD",
      requiredBytes: NEEDED,
      freeBytes: 120 * MB,
      shortfallBytes: 230 * MB,
    })
    expect(updatesMayProceedUnattended(space)).toBe(false)
  })

  it("is ready again once the capacity returns, with no other input changing", () => {
    expect(evaluateUpdateSpace(costs, [volume(120 * MB)]).kind).toBe("short")
    const after = evaluateUpdateSpace(costs, [volume(NEEDED)])
    expect(after).toEqual({ kind: "ready" })
    expect(updatesMayProceedUnattended(after)).toBe(true)
  })

  it("treats exactly enough room as enough", () => {
    expect(evaluateUpdateSpace(costs, [volume(NEEDED)]).kind).toBe("ready")
    expect(evaluateUpdateSpace(costs, [volume(NEEDED - 1)])).toMatchObject({ shortfallBytes: 1 })
  })

  it("defers on a reported volume whose capacity cannot be read", () => {
    const space = evaluateUpdateSpace(costs, [volume(null)])
    expect(space).toEqual({ kind: "unknown", volume: "Macintosh HD" })
    expect(updatesMayProceedUnattended(space)).toBe(false)
  })

  it("defers on a capacity that is reported but not a finite number", () => {
    expect(evaluateUpdateSpace(costs, [volume(Number.NaN)]).kind).toBe("unknown")
    expect(evaluateUpdateSpace(costs, [volume(Number.POSITIVE_INFINITY)]).kind).toBe("unknown")
  })

  it("does not gate a volume the platform never reported, so an older shell keeps updating", () => {
    expect(evaluateUpdateSpace(costs, []).kind).toBe("ready")
    expect(evaluateUpdateSpace(costs, [volume(1, "data", "Data")]).kind).toBe("ready")
  })

  it("warns about the worst volume, and prefers a known shortfall to an unsizeable volume", () => {
    const space = evaluateUpdateSpace(
      [
        { volumeId: "bundles", phase: "download", bytes: 100 * MB },
        { volumeId: "data", phase: "migrate", bytes: 400 * MB },
      ],
      [volume(0, "bundles", "System"), volume(0, "data", "Data")],
    )
    expect(space).toMatchObject({ kind: "short", volume: "Data" })

    const mixed = evaluateUpdateSpace(costs, [volume(0, "bundles", "System"), volume(null, "data", "Data")])
    expect(mixed).toMatchObject({ kind: "short", volume: "System" })
  })

  it("picks the same volume every time when two are equally bad", () => {
    const volumes = [volume(0, "b-second", "Second"), volume(0, "a-first", "First")]
    const even: readonly VolumeCost[] = [
      { volumeId: "a-first", phase: "download", bytes: MB },
      { volumeId: "b-second", phase: "download", bytes: MB },
    ]
    const first = evaluateUpdateSpace(even, volumes)
    expect(first).toMatchObject({ volume: "First" })
    expect(evaluateUpdateSpace(even, [...volumes].reverse())).toEqual(first)
  })

  describe("a full disk injected at each phase", () => {
    const perPhase: readonly VolumeCost[] = [
      { volumeId: "bundles", phase: "download", bytes: 100 * MB },
      { volumeId: "bundles", phase: "extract", bytes: 200 * MB },
      { volumeId: "bundles", phase: "install", bytes: 50 * MB },
      { volumeId: "data", phase: "migrate", bytes: 30 * MB },
    ]

    it.each(["download", "extract", "install", "migrate"] as const)("defers at %s and names the volume", (phase) => {
      const space = evaluateUpdateSpace(perPhase, [volume(0), volume(0, "data", "Data")], phase)
      expect(space.kind).toBe("short")
      expect(space).toHaveProperty("volume")
    })

    it("still reserves room for the journal and recovery writes once every phase is paid for", () => {
      // Nothing left to write but the reserve: a volume with no slack is still
      // refused, which is what keeps a journal write from being truncated.
      const space = evaluateUpdateSpace(perPhase, [volume(0, "data", "Data")], "migrate")
      expect(space).toMatchObject({ kind: "short", requiredBytes: 30 * MB + UPDATE_WRITE_RESERVE_BYTES })
    })
  })
})

describe("the one warning", () => {
  it("starts unchecked, which defers rather than letting the first mount through", () => {
    expect(getUpdateSpace()).toEqual({ kind: "unchecked" })
    expect(updatesMayProceedUnattended(getUpdateSpace())).toBe(false)
  })

  it("rewrites the same warning in place instead of raising a second one", () => {
    const seen: UpdateSpace[] = []
    subscribeUpdateSpace((space) => seen.push(space))

    const short = (freeBytes: number): UpdateSpace => ({
      kind: "short",
      volume: "Macintosh HD",
      requiredBytes: NEEDED,
      freeBytes,
      shortfallBytes: NEEDED - freeBytes,
    })

    publishUpdateSpace(short(120 * MB))
    // An unchanged recheck notifies nobody — the line just stays up.
    publishUpdateSpace(short(120 * MB))
    publishUpdateSpace(short(120 * MB))
    expect(seen).toHaveLength(1)

    // The user deletes something: the same warning now shows the smaller gap.
    publishUpdateSpace(short(200 * MB))
    expect(seen).toHaveLength(2)
    expect(getUpdateSpace()).toMatchObject({ shortfallBytes: NEEDED - 200 * MB })

    publishUpdateSpace({ kind: "ready" })
    expect(seen).toHaveLength(3)
    expect(getUpdateSpace()).toEqual({ kind: "ready" })
  })

  it("treats any two ready readings as the same reading", () => {
    expect(isSameUpdateSpace({ kind: "ready" }, { kind: "ready" })).toBe(true)
    expect(isSameUpdateSpace({ kind: "unchecked" }, { kind: "unchecked" })).toBe(true)
    expect(isSameUpdateSpace({ kind: "unchecked" }, { kind: "ready" })).toBe(false)
    expect(isSameUpdateSpace({ kind: "ready" }, { kind: "unknown", volume: "Data" })).toBe(false)
    expect(isSameUpdateSpace({ kind: "unknown", volume: "Data" }, { kind: "unknown", volume: "System" })).toBe(false)
  })

  it("stops notifying an unsubscribed listener", () => {
    const listener = vi.fn()
    subscribeUpdateSpace(listener)()
    publishUpdateSpace({ kind: "unknown", volume: "Data" })
    expect(listener).not.toHaveBeenCalled()
  })
})

describe("recheckUpdateSpace", () => {
  it("publishes what it found and hands the readiness back to the caller", async () => {
    const space = await recheckUpdateSpace(async () => [volume(120 * MB)], costs)
    expect(space).toMatchObject({ kind: "short", shortfallBytes: 230 * MB })
    expect(getUpdateSpace()).toEqual(space)
  })

  it("clears the warning by itself once the user frees enough, with no retry and nothing reclaimed", async () => {
    let freeBytes = 120 * MB
    const readVolumes = vi.fn(async () => [volume(freeBytes)])

    expect(updatesMayProceedUnattended(await recheckUpdateSpace(readVolumes, costs))).toBe(false)
    freeBytes = 500 * MB
    // The same check, unchanged and un-prompted: this is the whole resume path.
    expect(updatesMayProceedUnattended(await recheckUpdateSpace(readVolumes, costs))).toBe(true)
    expect(getUpdateSpace()).toEqual({ kind: "ready" })
    // Reading capacity is the only thing a recheck does; it never frees anything.
    expect(readVolumes).toHaveBeenCalledTimes(2)
  })

  it("does not loop or throw when the reporter fails, and does not call the failure a full disk", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const space = await recheckUpdateSpace(async () => {
      throw new Error("statvfs failed")
    }, costs)
    expect(space).toEqual({ kind: "ready" })
  })

  it("survives a reporter that answers with nothing at all", async () => {
    const space = await recheckUpdateSpace(
      async () => undefined as unknown as readonly VolumeReport[],
      costs,
    )
    expect(space).toEqual({ kind: "ready" })
  })
})

describe("readOriginVolume", () => {
  function stubStorage(estimate: (() => Promise<StorageEstimate>) | null): void {
    vi.stubGlobal("navigator", estimate ? { storage: { estimate } } : {})
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("reports the origin's free quota", async () => {
    stubStorage(async () => ({ usage: 40 * MB, quota: 100 * MB }))
    expect(await readOriginVolume("app storage")).toEqual({
      id: ORIGIN_VOLUME_ID,
      label: "app storage",
      freeBytes: 60 * MB,
    })
  })

  it("never reports a negative remainder", async () => {
    stubStorage(async () => ({ usage: 120 * MB, quota: 100 * MB }))
    expect(await readOriginVolume("app storage")).toMatchObject({ freeBytes: 0 })
  })

  it("reports the volume with no capacity when the estimate makes no sense", async () => {
    stubStorage(async () => ({ usage: 1, quota: 0 }))
    expect(await readOriginVolume("app storage")).toMatchObject({ freeBytes: null })
  })

  it("reports no volume at all where the Storage API is absent, so updates are not deferred forever", async () => {
    stubStorage(null)
    expect(await readOriginVolume("app storage")).toBeNull()
  })

  it("defers unattended work if a supported estimate fails", async () => {
    stubStorage(async () => {
      throw new Error("denied")
    })
    expect(await readOriginVolume("app storage")).toMatchObject({ freeBytes: null })
  })
})
