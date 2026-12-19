import "fake-indexeddb/auto"
import { afterEach, expect, it, vi } from "vitest"
import { resetOutboxConnectionForTests, verifyDeviceOutbox } from "@/lib/sync/outbox"
import { verifyLocalBoot } from "./verify-local-boot"

const { head, read, query } = vi.hoisted(() => ({ head: vi.fn(), read: vi.fn(), query: vi.fn() }))
vi.mock("./store", () => ({ getOfflineStore: async () => ({ query }), whenOfflineStoreVerified: head }))
vi.mock("./generation-guard", () => ({ opfsGenerationMarker: { read } }))
vi.mock("./schema", () => ({ OFFLINE_DATA_GENERATION: 7, tables: { eventQueue: { select: vi.fn() } } }))

afterEach(async () => {
  await resetOutboxConnectionForTests()
  vi.resetAllMocks()
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
})

it("waits through a slow rebuild, allowing unsent local edits without a server", async () => {
  let resolveHead!: () => void
  head.mockReturnValue(new Promise<void>(resolve => { resolveHead = resolve }))
  query.mockReturnValue([{ id: "e", status: "failed" }])
  read.mockResolvedValue(7)
  const verification = verifyLocalBoot()
  await vi.waitFor(() => expect(head).toHaveBeenCalled())
  expect(query).not.toHaveBeenCalled()
  resolveHead()
  await verification
  expect(read).toHaveBeenCalledOnce()
})

it.each([null, 6, 8])("does not confirm generation %s", async generation => {
  query.mockReturnValue([])
  read.mockResolvedValue(generation)
  await expect(verifyLocalBoot()).rejects.toThrow("generation")
})

it("rejects invalid local queue rows", async () => {
  query.mockReturnValue([{ id: "e", status: "unknown" }])
  await expect(verifyLocalBoot()).rejects.toThrow("queue")
})

it("scans other owners by primary key without modifying their rows", async () => {
  await verifyDeviceOutbox()
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("aquilla-cqrs-outbox")
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    const row = { ownerKey: "other", id: "edit", event: { id: "edit" }, status: "pending", enqueuedAt: 1 }
    db.transaction("outbox", "readwrite").objectStore("outbox").put(row)
    await verifyDeviceOutbox()
    const corrupt = { ...row, enqueuedAt: undefined }
    db.transaction("outbox", "readwrite").objectStore("outbox").put(corrupt)
    await expect(verifyDeviceOutbox()).rejects.toThrow("outbox")
    const request = db.transaction("outbox").objectStore("outbox").get("edit")
    await new Promise<void>(resolve => { request.onsuccess = () => resolve() })
    expect(request.result).toEqual(corrupt)
  } finally {
    db.close()
  }
})
