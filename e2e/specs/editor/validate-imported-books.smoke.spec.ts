import { randomUUID } from "node:crypto"
import { test, expect } from "../../helpers/multi-user"
import { jwtFor, mintSyncToken, readProjectedCells, seedProjectWithFile } from "../../helpers/seed-project"
import { readProjectLanes } from "../../helpers/frontier-api"

test("validates complete and partial books together and opens the remaining cell", async ({ alice }) => {
  const jwt = await jwtFor("alice")
  const { projectId } = await seedProjectWithFile(jwt)
  const lane = (await readProjectLanes(jwt, projectId)).find(item => item.role === "target")!
  const base = process.env.E2E_SYNC_BASE ?? `http://${process.env.VITE_SYNC_WORKER_HOST ?? "127.0.0.1:8788"}`
  const books = []
  for (const bookCode of ["GEN", "EXO"]) {
    const fileId = randomUUID()
    const token = await mintSyncToken(jwt, projectId, fileId)
    const cells = [1, 2].map(n => ({
      id: randomUUID(), cellId: randomUUID(), value: `Verse ${bookCode} ${n}`,
      sequenceIndex: n - 1, canonicalRef: `${bookCode} 1:${n}`,
    }))
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
    const response = await alice.request.post(`${base}/import`, { headers, data: {
      projectId, fileId, file: { id: randomUUID(), name: bookCode, role: "source", fileType: "usfm", kind: "usfm", bookCode },
      cells, targets: cells.slice(0, bookCode === "GEN" ? 2 : 1).map(cell => ({
        id: randomUUID(), cellId: cell.cellId, parentId: cell.id, value: `Translation of ${cell.value}`,
      })), targetLang: lane.legacyTag ?? "", complete: true, clientTs: Date.now(),
    } })
    expect(response.ok(), await response.text()).toBe(true)
    books.push({ projectId, fileId, cells })
  }
  await alice.setViewportSize({ width: 1100, height: 480 })
  await alice.addInitScript(id => localStorage.setItem(`aquilla.setupAutoShown.${id}`, "1"), projectId)
  await alice.goto(`/project/${projectId}/editor/file/${books[0].fileId}`)
  await alice.getByTestId("workspace-more-menu").click()
  await alice.getByText("Validate books…", { exact: true }).click()
  const modal = alice.getByRole("dialog", { name: "Validate books" })
  await modal.getByRole("checkbox", { name: "Books", exact: true }).click()
  await expect(modal.getByRole("status")).toContainText("(3)")
  await expect(modal.getByText("1/2 translated · 1 eligible")).toBeVisible()
  const button = modal.getByRole("button", { name: "Validate books" })
  await expect(button).toBeInViewport({ ratio: 1 })
  await button.click()
  for (const [i, book] of books.entries()) {
    await expect.poll(async () => (await readProjectedCells(jwt, book, "target")).filter(cell => cell.validated).length)
      .toBe(i === 0 ? 2 : 1)
  }
  await alice.getByRole("button", { name: "Go to cell" }).click()
  await expect(alice).toHaveURL(new RegExp(books[1].fileId))
  await expect(alice.locator(`[data-cell-id="${books[1].cells[1].cellId}"]`).first()).toBeInViewport()
})
