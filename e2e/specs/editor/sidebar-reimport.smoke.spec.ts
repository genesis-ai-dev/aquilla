import path from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "../../helpers/multi-user"
import { Dashboard } from "../../helpers/page-objects/Dashboard"
import { Workspace } from "../../helpers/page-objects/Workspace"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ORIGINAL = path.resolve(__dirname, "../../fixtures/sidebar-reimport-v1/genesis.usfm")
const UPDATED = path.resolve(__dirname, "../../fixtures/sidebar-reimport-v2/genesis.usfm")

test("sidebar re-import updates this file and flags the changed source", async ({ alice }) => {
  const dashboard = new Dashboard(alice)
  await dashboard.goto()
  const projectName = `Sidebar re-import ${Date.now()}`
  await dashboard.createProject({ name: projectName, source: "en", target: "fr" })
  await dashboard.openProject(projectName)

  const workspace = new Workspace(alice)
  await workspace.importFile(ORIGINAL)
  await workspace.openFileBySubstring("genesis")
  await workspace.waitForEditor()

  const index = await workspace.cellIndexBySource("The original source sentence.")
  const translated = `Traduction conservée ${Date.now()}`
  await workspace.editCell(index, translated)
  await workspace.validateCell(index)
  // AQU-2379: exercise the real obstruction, not only the menu with no tooltip.
  const fileRow = alice.locator('[data-showcase="sidebar.file"]').filter({ hasText: /genesis\.usfm/i }).first()
  const name = fileRow.getByRole("button", { name: "genesis.usfm", exact: true })
  // Exercise the obstruction only where the full-name tooltip is needed.
  // Limit the label rather than changing the dock width for the re-import.
  await name.evaluate((button) => { button.style.maxWidth = "4ch" })
  await expect.poll(() => name.evaluate((button) => button.scrollWidth > button.clientWidth)).toBe(true)
  await name.hover()
  await expect(alice.getByRole("tooltip").filter({ hasText: /genesis\.usfm/i })).toBeVisible()
  await workspace.sidebarReimportUpdate(UPDATED)

  await alice.reload()
  await workspace.openFileBySubstring("genesis")
  await workspace.waitForEditor()

  const changed = await workspace.cellIndexBySource("The updated source sentence.")
  const changedRow = workspace.cellRow(changed)
  await expect(changedRow.locator('[data-cell-type="target"]')).toContainText(translated)
  await expect(changedRow).toHaveAttribute("data-source-review", "true")
  await changedRow.hover()
  await expect(changedRow.getByTestId("validation-gutter").getByRole("button", { name: /Validate|Validated/i }).first())
    .toHaveAttribute("aria-pressed", "false")

  const inserted = await workspace.cellIndexBySource("This verse is new.")
  await expect(workspace.cellRow(inserted).locator('[data-cell-type="target"]')).not.toContainText(translated)
  await expect(workspace.cellRow(inserted)).not.toHaveAttribute("data-source-review", "true")
  // Every row, not one: after the re-import the file has two rows, and a
  // negative toContainText on a multi-element locator is a strict-mode error.
  await expect(alice.locator("[data-cell-id]").filter({ hasText: "This verse will be removed." })).toHaveCount(0)
})
