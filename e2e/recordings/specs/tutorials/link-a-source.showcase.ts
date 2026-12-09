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

  await t.say("open", async () => {
    const importButton = page.getByRole("button", { name: /^Import$/ }).first()
    await show.click(importButton)
    const fromProject = page.getByRole("button", { name: /^From another project/ })
    await expect(fromProject).toBeVisible()
    await show.click(fromProject, { ms: 380 })
  })

  await t.say("choose", async () => {
    const dialog = page.getByRole("dialog").first()
    const picker = dialog.getByRole("combobox", { name: "Source project" })
    await show.click(picker)
    await show.click(page.getByRole("option", { name: /Plainspeak/ }).first(), { ms: 350 })
    const targets = dialog.getByText("One of its targets").first()
    await show.click(targets, { ms: 380 })
    await show.point(dialog.getByText("Which of its translations?").first())
  })

  await t.say("review", async () => {
    await show.click(page.getByRole("button", { name: /^Review what will be added/ }))
    const confirm = page.getByText(/^Link to John — Plainspeak Draft\?/)
    await expect(confirm).toBeVisible()
    await show.click(page.getByRole("button", { name: "Link source project" }), { ms: 380 })
  })

  await t.say("linked", async () => {
    const firstSource = page.getByText(/^Au commencement était la Parole/).first()
    const john = page.locator('[data-showcase="sidebar.file"]').filter({ hasText: "John 1" }).first()
    await Promise.race([
      firstSource.waitFor({ state: "visible", timeout: 25_000 }),
      john.waitFor({ state: "visible", timeout: 25_000 }),
    ])
    if (!(await firstSource.isVisible())) {
      await show.click(john, { ms: 380 })
    }
    await expect(firstSource).toBeVisible({ timeout: 20_000 })
    const rename = page.getByText(/apply friendly names\?/)
    if (await rename.isVisible().catch(() => false)) {
      await page.getByRole("button", { name: "Dismiss" }).filter({ visible: true }).first().click()
    }
    await ws.activateTargetCell(1)
    await page.keyboard.type("Li te la nan kòmansman an avèk Bondye.", { delay: 10 })
    await clickOutsideTarget(ws.cellRow(1))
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
    await t.closeUp(marker, async () => {
      await show.point(marker)
      await expect(revised).toBeVisible({ timeout: 30_000 })
    }, 1.4)
  })
}, {
  setup: async (page) => {
    await openProject(page, CHAIN_PROJECT)
    await expect(page.getByText("No files yet")).toBeVisible({ timeout: 20_000 })
  },
})
