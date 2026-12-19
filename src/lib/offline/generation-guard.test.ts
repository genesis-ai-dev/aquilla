import { describe, expect, it, vi } from "vitest"
import { claimOfflineGeneration, NewerOfflineDataError, type GenerationMarker } from "./generation-guard"

function memoryMarker(initial: number | null): GenerationMarker & { value: number | null; writes: number } {
  const marker = {
    value: initial,
    writes: 0,
    read: async () => marker.value,
    write: async (generation: number) => {
      marker.writes += 1
      marker.value = generation
    },
  }
  return marker
}

describe("claimOfflineGeneration", () => {
  it("claims a device that has no marker yet", async () => {
    const marker = memoryMarker(null)
    await claimOfflineGeneration(marker, 2)
    expect(marker.value).toBe(2)
  })

  it("raises an older marker to this build's generation", async () => {
    const marker = memoryMarker(1)
    await claimOfflineGeneration(marker, 2)
    expect(marker.value).toBe(2)
  })

  it("leaves a matching marker alone", async () => {
    const marker = memoryMarker(2)
    await claimOfflineGeneration(marker, 2)
    expect(marker.writes).toBe(0)
  })

  it("refuses data a newer build wrote, without lowering the marker", async () => {
    const marker = memoryMarker(3)
    await expect(claimOfflineGeneration(marker, 2)).rejects.toBeInstanceOf(NewerOfflineDataError)
    await expect(claimOfflineGeneration(marker, 2)).rejects.toMatchObject({ storedGeneration: 3, buildGeneration: 2 })
    expect(marker.value).toBe(3)
    expect(marker.writes).toBe(0)
  })

  it("refuses to open when the marker can't be read, without overwriting it", async () => {
    // Unreadable, but may be a newer build's claim.
    const marker = memoryMarker(3)
    marker.read = async () => {
      throw new Error("garbage")
    }
    await expect(claimOfflineGeneration(marker, 2)).rejects.toThrow("garbage")
    expect(marker.value).toBe(3)
    expect(marker.writes).toBe(0)
  })

  it("refuses to open when the marker can't be written", async () => {
    const marker = memoryMarker(null)
    marker.write = async () => {
      throw new Error("quota")
    }
    await expect(claimOfflineGeneration(marker, 2)).rejects.toThrow("quota")
  })

  it("reconciles an ambiguous close without a second write", async () => {
    const marker = memoryMarker(1)
    marker.write = vi.fn(async generation => {
      marker.value = generation
      throw new DOMException("interrupted", "AbortError")
    })
    await claimOfflineGeneration(marker, 2)
    expect(marker.write).toHaveBeenCalledOnce()
  })

  it("will not retry over a newer writer", async () => {
    const marker = memoryMarker(1)
    marker.write = vi.fn(async () => {
      marker.value = 3
      throw new DOMException("busy", "UnknownError")
    })
    await expect(claimOfflineGeneration(marker, 2)).rejects.toBeInstanceOf(NewerOfflineDataError)
    expect(marker.write).toHaveBeenCalledOnce()
  })

  it("automatically retries transient reads and bounds persistent failures", async () => {
    vi.useFakeTimers()
    try {
      const marker = memoryMarker(2)
      const busy = new DOMException("locked", "NoModificationAllowedError")
      const read = vi.spyOn(marker, "read").mockRejectedValueOnce(busy)
      const success = claimOfflineGeneration(marker, 2)
      await vi.runAllTimersAsync()
      await success
      expect(read).toHaveBeenCalledTimes(2)
      read.mockClear().mockRejectedValue(busy)
      const failed = expect(claimOfflineGeneration(marker, 2)).rejects.toBe(busy)
      await vi.runAllTimersAsync()
      await failed
      expect(read).toHaveBeenCalledTimes(4)
      expect(marker.writes).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
