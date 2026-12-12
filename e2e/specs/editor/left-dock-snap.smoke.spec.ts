import { test, expect } from "../../helpers/multi-user"
import { jwtFor, openSeededProject, seedProjectWithFile } from "../../helpers/seed-project"

test("the dock snaps both ways and keeps resizing until the pointer is released", async ({ alice }) => {
  const project = await seedProjectWithFile(await jwtFor("alice"))
  await openSeededProject(alice, project)
  const dock = alice.locator("#shell-dock")
  const divider = dock.locator("xpath=following-sibling::*[1]")
  const width = async () => Math.round((await dock.boundingBox())!.width)
  async function beginDrag() {
    const rect = await divider.boundingBox()
    if (!rect) throw new Error("Missing dock divider")
    const y = rect.y + rect.height / 2
    await alice.mouse.move(rect.x + rect.width / 2, y)
    await alice.mouse.down()
    return y
  }
  async function move(x: number, y: number, expectedWidth: number) {
    await alice.mouse.move(x, y, { steps: 12 })
    await expect.poll(width).toBe(expectedWidth)
  }

  const y = await beginDrag()
  await move(55, y, 48)
  await move(155, y, 200)
  await move(340, y, 340)
  await move(55, y, 48)
  await alice.mouse.up()

  const railY = await beginDrag()
  await move(155, railY, 200)
  await move(320, railY, 320)
  await alice.mouse.up()

  // WebKit's ephemeral context may show a storage warning over the title bar.
  const storageWarning = alice.getByText("Private browsing is restricting local storage.", { exact: false })
  if (await storageWarning.isVisible()) {
    await storageWarning.locator("xpath=../..").getByRole("button", { name: "Dismiss" }).click()
  }
  await dock.getByRole("button", { name: "Hide sidebar panel", exact: true }).click()
  await expect.poll(width).toBe(48)
  await dock.getByRole("button", { name: "Expand sidebar", exact: true }).click()
  await expect.poll(width).toBe(320)
})
