import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/components/ui/toast", () => ({ toast: { add: vi.fn() } }))

import { getSaveData, resetSaveDataForTests, saveDataOn, setSaveData } from "./save-data"
import { noteUploadSpeed, resetUploadSpeedForTests } from "./upload-speed"
import { referencePrefetchAllowed } from "./prefetch-policy"
import { warmGate } from "@/lib/audio/warm-policy"

const MB = 1024 * 1024

beforeEach(() => {
  localStorage.clear()
  resetUploadSpeedForTests()
  resetSaveDataForTests()
})

describe("Save data (AQU-2836)", () => {
  it("is off by default, and the switch turns every slow-link check off with it", () => {
    expect(saveDataOn()).toBe(false)
    expect(referencePrefetchAllowed()).toBe(true)
    setSaveData(true)
    expect(saveDataOn()).toBe(true)
    expect(referencePrefetchAllowed()).toBe(false)
    expect(warmGate()).toEqual({ kind: "stop", reason: "metered" })
    expect(localStorage.getItem("aq.save-data.v1")).toBe("on")
  })

  it("comes on for the session after an upload under 1 Mbit/s, with one quiet note", async () => {
    const { toast } = await import("@/components/ui/toast")
    // 1 MB in 2 s is about 4 Mbit/s: fine.
    expect(noteUploadSpeed(MB, 2_000)).toBe(false)
    expect(saveDataOn()).toBe(false)
    // 1 MB in 20 s is about 0.4 Mbit/s: slow.
    expect(noteUploadSpeed(MB, 20_000)).toBe(true)
    expect(getSaveData()).toEqual({ on: true, chosen: false, auto: true })
    await vi.waitFor(() => expect(toast.add).toHaveBeenCalledTimes(1))
    // Nothing is stored: it is for this session only.
    expect(localStorage.getItem("aq.save-data.v1")).toBeNull()
  })

  it("a small upload is too short to judge the link by", () => {
    expect(noteUploadSpeed(10_000, 5_000)).toBe(false)
    expect(saveDataOn()).toBe(false)
  })

  it("the person's choice wins over the guess", () => {
    noteUploadSpeed(MB, 20_000)
    expect(saveDataOn()).toBe(true)
    setSaveData(false)
    expect(getSaveData()).toEqual({ on: false, chosen: false, auto: false })
  })
})
