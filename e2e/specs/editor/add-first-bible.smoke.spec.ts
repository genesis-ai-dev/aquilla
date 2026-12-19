import { fileURLToPath } from "node:url"
import { expect, test } from "../../helpers/multi-user"
import { jwtFor, openSeededProject, seedProjectWithFile } from "../../helpers/seed-project"

test("add the first Bible from the editor Source header", async ({ alice }) => {
  const project = await seedProjectWithFile(await jwtFor("alice"), {
    fixturePath: fileURLToPath(new URL("../../fixtures/sample.usfm", import.meta.url)),
  })
  const translation = { id: "BSB", name: "Berean Standard Bible", shortName: "BSB", language: "eng" }
  let catalogueRequests = 0
  await alice.route("**/api/available_translations.json", route => {
    catalogueRequests++
    return route.fulfill({ json: { translations: [translation] } })
  })
  await alice.route("**/api/BSB/GEN/*.json", route => route.fulfill({
    json: {
      translation,
      book: { id: "GEN", numberOfChapters: 2 },
      chapter: { number: 1, content: [{ type: "verse", number: 1, content: ["In the beginning"] }] },
    },
  }))
  await alice.setViewportSize({ width: 1600, height: 900 })
  await openSeededProject(alice, project)
  const add = alice.getByRole("button", { name: "Add Bible", exact: true })
  await expect(add).toBeVisible()
  expect(catalogueRequests).toBe(0)
  await add.click()
  await alice.getByRole("textbox", { name: "Search Bible versions" }).fill("BSB")
  await alice.getByRole("button", { name: /Berean Standard Bible/ }).click()
  await alice.keyboard.press("Escape")
  const header = alice.getByTestId("bible-column-header-BSB")
  await expect(header).toBeVisible()
  await alice.reload()
  await expect(header).toBeVisible()
})
