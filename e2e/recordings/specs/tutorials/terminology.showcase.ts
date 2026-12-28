import { expect, type Page } from "@playwright/test"
import { Workspace } from "../../../helpers/page-objects/Workspace"
import { clickOutsideTarget } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

/** Where a word sits on screen, inside the first element matching `selector`. */
async function wordBox(page: Page, selector: string, word: string) {
  const box = await page.evaluate(([selector, word]) => {
    const root = document.querySelector(selector)
    if (!root) return null
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(word) ?? -1
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + word.length)
      const r = range.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }
    return null
  }, [selector, word] as const)
  if (!box) throw new Error(`terminology: "${word}" not on screen`)
  return box
}

tutorial("terminology", async (t) => {
  const { page, show } = t
  const ws = new Workspace(page)

  await t.say("intro")

  await t.say("select", async (beat) => {
    // Select "Word" in verse 1's source, as a reader would: a drag across it.
    const w = await wordBox(page, '[data-showcase="editor.source"]', "Word")
    const y = w.y + w.height / 2
    await show.point({ x: w.x + 1, y })
    await page.mouse.move(w.x + 1, y)
    await page.mouse.down()
    await page.mouse.move(w.x + w.width - 1, y, { steps: 10 })
    await page.mouse.up()
    const addTo = page.getByRole("button", { name: "Add to terminology" }).first()
    await expect(addTo).toBeVisible()
    await beat.at(0.55)
    await show.click(addTo, { menu: true })
  })

  await t.say("render", async (beat) => {
    const rendering = page.getByRole("textbox", { name: "Rendering for new concept" })
    await expect(rendering).toBeVisible()
    await show.click(rendering, { ms: 560, hoverMs: 140, settleMs: 120 })
    await rendering.pressSequentially("Parole", { delay: 30 })
    await beat.at(0.62)
    await show.click(page.getByRole("button", { name: "Add term" }).last())
  })

  const term = page.locator('[data-showcase="editor.source"]').getByRole("button", { name: "Word" }).first()
  // Zoom in once on the marked term and stay calmly zoomed in through `missed`.
  await t.say("marked", async () => {
    await expect(term).toBeVisible({ timeout: 10_000 })
    await show.zoomTo(term, { scale: 1.3 })
    const box = await term.boundingBox()
    if (box) {
      await show.point({ x: box.x + box.width / 2, y: box.y + box.height + 14 })
    }
  })

  await t.say("missed", async () => {
    // A translation of verse 1 that uses another word for it.
    const row = ws.cellRow(0)
    const targetCell = row.locator('[data-cell-type="target"]').first()
    await show.click(targetCell, { real: false, ms: 560, hoverMs: 140 })
    await ws.activateTargetCell(0)
    await page.keyboard.press("ControlOrMeta+a")
    await page.keyboard.type("Au commencement était le Verbe, et le Verbe était avec Dieu, et le Verbe était Dieu.", { delay: 8 })
    await clickOutsideTarget(row)
    await expect(targetCell).toContainText("le Verbe")
    const box = await term.boundingBox()
    if (box) {
      // Keep cursor below the amber underline so the underline stays clear.
      await show.point({ x: box.x + box.width / 2, y: box.y + box.height + 14 })
    }
  })

  // Ease smoothly back out as we open the Terminology page in the sidebar.
  await t.say("page", async (beat) => {
    await show.zoomReset()
    await beat.at(0.45)
    const terminologyLink = page.getByText("Terminology", { exact: true }).first()
    await show.click(terminologyLink)
    await expect(page.getByText("Parole").first()).toBeVisible()
  })
})
