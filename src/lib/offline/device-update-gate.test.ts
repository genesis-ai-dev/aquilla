import "fake-indexeddb/auto"
import { uploadCellAudio } from "@/lib/audio/upload"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { deviceReadyForUpdate } from "./device-update-gate"
import { holdDesktopUpdate, trackUpdateInput } from "./update-blockers"
import { clearJournal, readJournal } from "@/lib/sync/outbox-recovery"
import { peekOutboxBatch, removeOutboxEvents, deviceOutboxIdle, resetOutboxConnectionForTests, setActiveOutboxOwner } from "@/lib/sync/outbox"

vi.mock("@/lib/audio/bulk-upload/engine", () => ({ isBulkUploadRunning: () => false }))
vi.mock("@/lib/completion/batch-completion", () => ({ getCompletionBatchProgress: () => null }))

const store = () => ({
  syncStatus: () => ({ isSynced: true }),
  query: vi.fn().mockReturnValueOnce(0).mockReturnValueOnce([]).mockReturnValueOnce(0).mockReturnValueOnce([]),
}) as unknown as Parameters<typeof deviceReadyForUpdate>[0]

beforeEach(async () => {
  localStorage.clear()
  await resetOutboxConnectionForTests()
  await new Promise<void>((resolve, reject) => {
    const d = indexedDB.deleteDatabase("aquilla-cqrs-outbox")
    d.onsuccess = () => resolve()
    d.onerror = () => reject(d.error)
  })
})
afterEach(async () => {
  await resetOutboxConnectionForTests()
  localStorage.clear()
})

it("checks other accounts and ownerless rows without revealing or modifying them", async () => {
  setActiveOutboxOwner("B")
  expect(await deviceReadyForUpdate(store())).toBe(true)
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("aquilla-cqrs-outbox")
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    for (const ownerKey of ["A", null, undefined]) {
      db.transaction("outbox", "readwrite").objectStore("outbox").put({ id: "edit", ownerKey, status: "failed" })
      expect(await deviceReadyForUpdate(store())).toBe(false)
      expect(await deviceOutboxIdle()).toBe(false)
      db.transaction("outbox", "readwrite").objectStore("outbox").delete("edit")
      expect(await deviceOutboxIdle()).toBe(true)
    }
  } finally { db.close() }
})

it("does not replay or clear a damaged journal to obtain permission", async () => {
  const key = "aquilla:outbox-recovery:batch:v1:old"
  localStorage.setItem(key, "bad")
  expect(await deviceReadyForUpdate(store())).toBe(false)
  expect(localStorage.getItem(key)).toBe("bad")
})

it("blocks composing text, overlapping operations and a write during the async check", async () => {
  const stop = trackUpdateInput()
  try {
    document.dispatchEvent(new Event("compositionstart"))
    expect(await deviceReadyForUpdate(store())).toBe(false)
    document.dispatchEvent(new Event("compositionend"))
    const first = holdDesktopUpdate()
    const second = holdDesktopUpdate()
    first()
    first()
    expect(await deviceReadyForUpdate(store())).toBe(false)
    second()
    const checking = deviceReadyForUpdate(store())
    document.dispatchEvent(new Event("input"))
    expect(await checking).toBe(false)
    expect(await deviceReadyForUpdate(store())).toBe(true)
  } finally { stop() }
})

it("fails closed on an unreadable database, missing store or account change", async () => {
  expect(await deviceReadyForUpdate(null)).toBe(false)
  const check = deviceOutboxIdle()
  setActiveOutboxOwner("another")
  expect(await check).toBe(false)
  const spy = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(() => { throw Error("blocked") })
  try { expect(await deviceReadyForUpdate(store())).toBe(false) } finally { spy.mockRestore() }
})

it("keeps damaged entries through normal startup while recovering valid neighbors", async () => {
  const prefix = "aquilla:outbox-recovery:v1:"
  const batch = "aquilla:outbox-recovery:batch:v1:"
  const row = {
    id: "ok", ownerKey: "A", status: "pending", enqueuedAt: 1,
    event: { id: "ok", clientTs: 1, kind: "target.cell.commit", payload: { value: "saved" } },
  }
  const held = {
    [prefix + "cut"]: '{"id":',
    [prefix + "wrong"]: JSON.stringify(row),
    [batch + "partial"]: JSON.stringify([{ ...row, id: "child", event: { ...row.event, id: "child" } }, null]),
    [batch + "read-error"]: JSON.stringify([row]),
  }
  for (const [key, raw] of Object.entries(held)) localStorage.setItem(key, raw)
  localStorage.setItem(prefix + row.id, JSON.stringify(row))
  const storage = localStorage
  const getItem = vi.fn((key: string) => {
    if (key === batch + "read-error") throw Error("unavailable")
    return storage.getItem(key)
  })
  vi.stubGlobal("localStorage", new Proxy(storage, {
    get(target, prop) {
      if (prop === "getItem") return getItem
      const value = Reflect.get(target, prop)
      return typeof value === "function" ? value.bind(target) : value
    },
  }))
  try {
    setActiveOutboxOwner("A")
    expect(await peekOutboxBatch(10)).toEqual([row])
    expect(getItem).toHaveBeenCalledWith(batch + "read-error")
  } finally { vi.unstubAllGlobals() }
  expect(localStorage.getItem(prefix + row.id)).toBeNull()
  for (const [key, raw] of Object.entries(held)) expect(localStorage.getItem(key)).toBe(raw)
  await removeOutboxEvents([row.id])
  expect(await deviceReadyForUpdate(store())).toBe(false)
})

it("retains a journal rewritten while earlier records were being recovered", async () => {
  const key = "aquilla:outbox-recovery:v1:edit"
  localStorage.setItem(key, JSON.stringify({
    id: "edit", status: "pending", ownerKey: "A", enqueuedAt: 1,
    event: { id: "edit", kind: "target.cell.commit", clientTs: 1, payload: { value: "saved" } },
  }))
  const journal = await readJournal()
  expect(journal.records).toHaveLength(1)
  localStorage.setItem(key, "newer bytes")
  clearJournal(journal.keys)
  expect(localStorage.getItem(key)).toBe("newer bytes")
  expect(await deviceReadyForUpdate(store())).toBe(false)
})

it("holds overlapping uploads even without a mounted editor and releases failed requests", async () => {
  const stops: (() => void)[] = []
  const start = () => uploadCellAudio({
    projectId: "p", fileId: "f", audioId: "clip", ext: "wav", blob: new Blob(["audio"]),
    getSyncToken: () => new Promise<string>((_, reject) => stops.push(() => reject(new Error("cancelled")))),
  }).catch((error: Error) => error.message)
  const a = start()
  const b = start()
  try {
    expect(await deviceReadyForUpdate(store())).toBe(false)
    stops[0]()
    expect(await a).toBe("cancelled")
    expect(await deviceReadyForUpdate(store())).toBe(false)
  } finally {
    stops.forEach(stop => stop())
    await Promise.all([a, b])
  }
  expect(await deviceReadyForUpdate(store())).toBe(true)
})
