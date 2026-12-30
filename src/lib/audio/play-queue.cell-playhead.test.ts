import { describe, expect, it, afterEach } from "vitest"
import type { CellData } from "@/hooks/useCells"
import { renderHook } from "@testing-library/react"
import { __setQueuePlaybackForTests, useQueueWordTime } from "./play-queue"

const line = (id: string) => ({ id, fileId: "f1", original: "", translated: "", medium: "text" }) as unknown as CellData

afterEach(() => {
  __setQueuePlaybackForTests({ cellId: null, currentTime: 0, playing: false })
})

describe("useQueueWordTime", () => {
  it("reports Play All's clock only for the cell that is sounding", () => {
    __setQueuePlaybackForTests({ cellId: "line-2", currentTime: 0.4, playing: true })
    const playing = renderHook(() => useQueueWordTime(line("line-2")))
    const other = renderHook(() => useQueueWordTime(line("line-1")))
    expect(playing.result.current).toBe(0.4)
    expect(other.result.current).toBeNull()

    __setQueuePlaybackForTests({ cellId: "line-2", currentTime: 1.1, playing: true })
    playing.rerender()
    expect(playing.result.current).toBe(1.1)
  })

  it("drops the clock when Play All pauses", () => {
    __setQueuePlaybackForTests({ cellId: "line-2", currentTime: 0.4, playing: true })
    const { result, rerender } = renderHook(() => useQueueWordTime(line("line-2")))
    __setQueuePlaybackForTests({ cellId: "line-2", currentTime: 0.4, playing: false })
    rerender()
    expect(result.current).toBeNull()
  })
})
