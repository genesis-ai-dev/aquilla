import { Workspace } from "../../helpers/page-objects/Workspace"
import { test, expect } from "../../helpers/multi-user"
import { addProjectMember, createProjectLane, ROLE } from "../../helpers/frontier-api"
import { jwtFor, seedProjectWithFile, openSeededProject } from "../../helpers/seed-project"

test("jump to Bob switches lane and briefly highlights his exact target", async ({ alice, bob }) => {
  const jwt = await jwtFor("alice")
  const seeded = await seedProjectWithFile(jwt, { name: "Collaborator lane jump" })
  await addProjectMember(jwt, seeded.projectId, "bob", ROLE.MAINTAINER)
  const lane = await createProjectLane(jwt, seeded.projectId, { name: "German", language: "German", code: "de" })
  await openSeededProject(alice, seeded)
  await bob.goto(`/project/${seeded.projectId}/editor/file/${seeded.fileId}?lane=${lane.id}`)
  const germanTag = lane.legacyTag ?? ""
  await expect(bob.getByTestId("lane-switcher")).toHaveAttribute("data-active-lane", germanTag)
  await expect(alice.getByTestId("lane-switcher")).not.toHaveAttribute("data-active-lane", germanTag)
  const cellId = seeded.cellIds[1]
  const target = `[data-cell-id="${cellId}"] [data-showcase="editor.target"]`
  await new Workspace(bob).activateTargetCell(1)
  await expect.poll(() => bob.locator(target).evaluate(el => el.contains(document.activeElement))).toBe(true)
  const collaborator = alice.getByRole("button", { name: /bob.*German/i })
  await expect(collaborator).toBeVisible()
  const rowBadge = alice.locator(`[data-cell-id="${cellId}"] [data-cell-presence]`)
  await expect(rowBadge).toHaveCount(0)
  await collaborator.click()
  await alice.getByLabel("1 online").getByRole("button", { name: /German.*editing/i }).click()
  await expect(alice.locator(target)).toHaveAttribute("data-row-flash", "")
  await expect(alice.locator(target)).toBeInViewport()
  await expect(alice.locator(target)).toHaveCSS("animation-name", "codex-search-flash")
  await expect(alice.getByTestId("lane-switcher")).toHaveAttribute("data-active-lane", germanTag)
  await expect(alice.locator(target)).not.toHaveAttribute("data-row-flash", "", { timeout: 4000 })
  await expect(alice.locator(target)).toHaveCSS("animation-name", "none")
  await expect(rowBadge).toBeVisible()
})
