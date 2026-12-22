import { test, expect } from "../../helpers/multi-user"
import { jwtFor, seedProjectWithFile, openSeededProject } from "../../helpers/seed-project"
import { waitForProjectSyncReady } from "../../helpers/project-sync"

test("an expired lazy chunk does not replace an active translation or a queued edit", async ({ alice }) => {
  const seeded = await seedProjectWithFile(await jwtFor("alice"), { name: "Stale tab " + Date.now() })
  const sync = waitForProjectSyncReady(alice, seeded.projectId)
  const ws = await openSeededProject(alice, seeded)
  await sync
  const value = "Retain 九 café"
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await alice.route(/\/events$/, async route => {
    if (route.request().method() === "POST") await gate
    await route.continue()
  })
  let navigations = 0
  alice.on("framenavigated", frame => { if (frame === alice.mainFrame()) navigations++ })
  async function expire(name: string) {
    await alice.evaluate(key => {
      const payload = new Error("Failed to fetch dynamically imported module: /assets/" + key + ".js")
      window.dispatchEvent(Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload }))
    }, name)
  }
  const queued = () => alice.evaluate(async () => {
    return new Promise<number>((resolve, reject) => {
      const request = indexedDB.open("aquilla-cqrs-outbox")
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const rows = db.transaction("outbox").objectStore("outbox").count()
        rows.onsuccess = () => resolve(rows.result)
        rows.onerror = () => reject(rows.error)
        db.close()
      }
    })
  })
  try {
    await ws.activateTargetCell(0)
    await ws.replaceActiveTargetText(0, value)
    await expire("editor")
    await ws.blurEditor()
    await expect.poll(() => ws.readTargetText(0)).toBe(value)
    await expect.poll(queued).toBeGreaterThan(0)
    await expire("export")
    await expect.poll(queued).toBeGreaterThan(0)
    release()
    await expect.poll(queued).toBe(0)
    expect(navigations).toBe(0)
    expect(await alice.evaluate(() => sessionStorage.getItem("aq:chunk-reload-attempted"))).toBeNull()
    const ready = waitForProjectSyncReady(alice, seeded.projectId)
    await alice.reload()
    await ready
    await ws.waitForEditor(seeded.cellIds[0])
    await expect.poll(() => ws.readTargetText(0)).toBe(value)
  } finally {
    release()
    await alice.unrouteAll({ behavior: "wait" })
  }
})
