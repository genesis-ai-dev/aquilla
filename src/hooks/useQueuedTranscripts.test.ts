// AQU-2523: the "Transcribe all" count's read of this device's transcripts.
import { act, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { OutboxRecord } from "@/lib/sync/outbox"

const outbox = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  records: [] as unknown[],
  peek: vi.fn(),
  inFull: vi.fn(),
}))
vi.mock("@/lib/sync/outbox", () => ({
  peekOutboxShared: outbox.peek,
  getOutboxFileAudioRecords: outbox.inFull,
  subscribeToOutbox: (l: () => void) => { outbox.listeners.add(l); return () => outbox.listeners.delete(l) },
}))

import { useQueuedTranscripts } from "./useQueuedTranscripts"
import { DELIVERED_HOLD_MS, __resetDeliveredTranscriptsForTests, noteAcceptedTranscripts, queuedTranscriptKey } from "@/lib/audio/queued-transcripts"

const record = (cellId: string, fileId = "f1"): OutboxRecord => ({
  id: cellId, enqueuedAt: 1, attempts: 0, lastAttemptAt: null, lastError: null, status: "pending",
  event: { id: cellId, kind: "cell.audio.attach", projectId: "p1", fileId, cellId, payload: { audioId: `a-${cellId}`, transcription: "hola" } },
}) as unknown as OutboxRecord
const changed = () => act(() => { for (const l of outbox.listeners) l() })
const key = (id: string) => queuedTranscriptKey(id, `a-${id}`)

beforeEach(() => {
  __resetDeliveredTranscriptsForTests()
  outbox.records = []
  outbox.peek.mockReset().mockImplementation(async () => outbox.records)
  outbox.inFull.mockReset().mockImplementation(async () => outbox.records)
})
afterEach(() => { vi.useRealTimers() })

describe("useQueuedTranscripts", () => {
  it("reads once for a burst of saves, not once a save", async () => {
    const { result } = renderHook(() => useQueuedTranscripts("p1", "f1"))
    await waitFor(() => expect(outbox.peek).toHaveBeenCalledTimes(1))
    outbox.records = [record("m1")]
    for (let i = 0; i < 10; i += 1) changed()
    await waitFor(() => expect(result.current.text.has(key("m1"))).toBe(true))
    expect(outbox.peek).toHaveBeenCalledTimes(2)
  })

  it("never has two reads going, and reads again for what changed during one", async () => {
    let answer: (r: unknown[]) => void = () => {}
    outbox.peek.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    const { result } = renderHook(() => useQueuedTranscripts("p1", "f1"))
    changed()
    changed()
    expect(outbox.peek).toHaveBeenCalledTimes(1)
    outbox.records = [record("m1")]
    await act(async () => answer([]))
    await waitFor(() => expect(result.current.text.has(key("m1"))).toBe(true))
    expect(outbox.peek).toHaveBeenCalledTimes(2)
  })

  it("reads this file's records in full when the queue is longer than the shared read", async () => {
    outbox.peek.mockResolvedValue(Array.from({ length: 2000 }, (_, i) => record(`x${i}`, "other")))
    outbox.inFull.mockResolvedValue([record("m1")])
    const { result } = renderHook(() => useQueuedTranscripts("p1", "f1"))
    await waitFor(() => expect(result.current.text.has(key("m1"))).toBe(true))
  })

  it("lets a delivered transcript go when its hold runs out", async () => {
    vi.useFakeTimers()
    const { result } = renderHook(() => useQueuedTranscripts("p1", "f1"))
    await act(async () => { noteAcceptedTranscripts([record("m1").event]); await vi.advanceTimersByTimeAsync(500) })
    expect(result.current.text.has(key("m1"))).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(DELIVERED_HOLD_MS + 1000) })
    expect(result.current.text.size).toBe(0)
  })

  it("forgets the last file's when the file changes, and stops on unmount", async () => {
    outbox.records = [record("m1")]
    const { result, rerender, unmount } = renderHook(({ f }) => useQueuedTranscripts("p1", f), { initialProps: { f: "f1" } })
    await waitFor(() => expect(result.current.text.size).toBe(1))
    rerender({ f: "f2" })
    await waitFor(() => expect(result.current.text.size).toBe(0))
    unmount()
    expect(outbox.listeners.size).toBe(0)
  })
})
