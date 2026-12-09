import { expect, type Page } from "@playwright/test"
import { Workspace } from "../../../helpers/page-objects/Workspace"
import { clickOutsideTarget } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

/** The demo organization's second project: a Kreyòl team that translates the French draft. */
const CHAIN_PROJECT = "demo-jean-kreyol"
const UPSTREAM_PROJECT = "demo-john"

/** Open a project's editor from its overview page. */
async function openProject(page: Page, id: string): Promise<void> {
  await page.goto(`/project/${id}`)
  await page.getByRole("button", { name: "Open project" }).click()
}

tutorial("link-a-source", async (t) => {
  const { page, show } = t
  const ws = new Workspace(page)

  // Pre-open the upstream project in a background tab so editing it later is
  // instant and causes zero frozen dead air on camera.
  const upstream = await page.context().newPage()
  const upstreamReady = (async () => {
    await openProject(upstream, UPSTREAM_PROJECT)
    const editor = upstream.locator('[data-showcase="editor.source"]').first()
    const opened = await editor.waitFor({ state: "visible", timeout: 6_000 }).then(() => true, () => false)
    if (!opened) {
      await upstream.locator('[data-showcase="sidebar.file"]').filter({ hasText: "John 1" }).first().click()
      await editor.waitFor({ state: "visible", timeout: 20_000 })
    }
  })()

  await t.say("intro")

  await t.say("when", async () => {
    await show.point(page.getByText("Jean — Kreyòl Draft").first())
  })

  await t.say("open", async (beat) => {
    const importButton = page.getByRole("button", { name: /^Import$/ }).first()
    await show.click(importButton)
    const fromProject = page.getByRole("button", { name: /^From another project/ })
    await expect(fromProject).toBeVisible()
    await beat.at(0.5)
    await show.click(fromProject, { menu: true })
  })

  const dialog = page.getByRole("dialog").first()
  await t.say("choose", async (beat) => {
    const picker = dialog.getByRole("combobox", { name: "Source project" })
    await show.click(picker, { ms: 560 })
    const option = page.getByRole("option", { name: /Plainspeak/ }).first()
    await expect(option).toBeVisible()
    await beat.at(0.24)
    await show.click(option, { menu: true, ms: 500, hoverMs: 260, settleMs: 180 })
    const targets = dialog.getByText("One of its targets").first()
    await beat.at(0.5)
    await show.click(targets, { ms: 540, hoverMs: 200, settleMs: 180 })
    await beat.at(0.76)
    await show.point(dialog.getByText("Which of its translations?").first(), { ms: 540 })
  })

  await t.say("review", async (beat) => {
    await show.click(page.getByRole("button", { name: /^Review what will be added/ }))
    const confirm = page.getByText(/^Link to John — Plainspeak Draft\?/)
    await expect(confirm).toBeVisible()
    // Smoothly scroll down inside the dialog to Link source project before clicking.
    await beat.at(0.45)
    await show.click(page.getByRole("button", { name: "Link source project" }))
  })

  await t.say("linked", async () => {
    const firstSource = page.getByText(/^Au commencement était la Parole/).first()
    const john = page.locator('[data-showcase="sidebar.file"]').filter({ hasText: "John 1" }).first()
    await Promise.race([
      firstSource.waitFor({ state: "visible", timeout: 25_000 }),
      john.waitFor({ state: "visible", timeout: 25_000 }),
    ])
    if (!(await firstSource.isVisible())) {
      await show.click(john)
    }
    await expect(firstSource).toBeVisible({ timeout: 20_000 })
    const rename = page.getByText(/apply friendly names\?/)
    if (await rename.isVisible().catch(() => false)) {
      await page.getByRole("button", { name: "Dismiss" }).filter({ visible: true }).first().click()
    }
    const row = ws.cellRow(1)
    const targetCell = row.locator('[data-cell-type="target"]').first()
    await show.click(targetCell, { real: false, ms: 560, hoverMs: 140 })
    await ws.activateTargetCell(1)
    await page.keyboard.type("Li te la nan kòmansman an avèk Bondye.", { delay: 12 })
    await clickOutsideTarget(row)
  })

  const revised = page.getByText("Elle était au commencement auprès de Dieu.").first()
  const marker = page.getByRole("button", { name: "Source changed since last revision" }).first()

  await t.say("upstream", async () => {
    await show.point(page.getByText(/^Elle était au commencement/).first())
    await upstreamReady
    const upstreamWs = new Workspace(upstream)
    await upstreamWs.activateTargetCell(1)
    await upstream.keyboard.press("ControlOrMeta+a")
    await upstream.keyboard.type("Elle était au commencement auprès de Dieu.")
    await upstreamWs.blurEditor()
    await upstream.close()
    await expect(marker).toBeVisible({ timeout: 30_000 })
  })

  await t.say("stale", async () => {
    await show.zoomTo(marker, { scale: 1.32 })
    await show.point(marker)
    await expect(revised).toBeVisible({ timeout: 30_000 })
  })
}, {
  setup: async (page) => {
    await openProject(page, CHAIN_PROJECT)
    await expect(page.getByText("No files yet")).toBeVisible({ timeout: 20_000 })
  },
})
