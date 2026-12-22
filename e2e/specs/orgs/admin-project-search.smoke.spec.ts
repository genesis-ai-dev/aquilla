import { test, expect } from "../../helpers/multi-user"
import { createOrg } from "../../helpers/frontier-api"
import { jwtFor, seedProjectWithFile } from "../../helpers/seed-project"

test("platform admin can find a project in another owner's workspace", async ({ alice, bob }) => {
  const jwt = await jwtFor(bob.username)
  const org = await createOrg(jwt, "Search verification workspace")
  await seedProjectWithFile(jwt, { orgId: org.id, name: "Test Paratext Project 1" })
  await alice.goto("/orgs/all")
  const panel = alice.getByTestId("projects-panel")
  await panel.getByPlaceholder("Search projects…").fill("Test Paratext")
  const row = panel.getByRole("row").filter({ hasText: "Test Paratext Project 1" })
  await expect(row).toBeVisible()
  await expect(row).toContainText("Search verification workspace")
})
