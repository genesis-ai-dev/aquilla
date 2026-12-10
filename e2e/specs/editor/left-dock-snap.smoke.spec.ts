import { test, expect } from "../../helpers/multi-user"
import { jwtFor, openSeededProject, seedProjectWithFile } from "../../helpers/seed-project"

test("dragging the dock closes it and reopens it at a usable width", async ({ alice }) => {
  const project = await seedProjectWithFile(await jwtFor("alice"))
  await openSeededProject(alice, project)
  const dock = alice.locator("#shell-dock")
  const divider = dock.locator("xpath=following-sibling::*[1]")
  async function dragTo(x: number) {
    const rect = await divider.boundingBox()
    if (!rect) throw new Error("Missing dock divider")
    const y = rect.y + rect.height / 2
    await alice.mouse.move(rect.x + rect.width / 2, y)
    await alice.mouse.down()
    await alice.mouse.move(x, y, { steps: 16 })
    await alice.mouse.up()
  }
  await dragTo(55)
  await expect.poll(async () => Math.round((await dock.boundingBox())!.width)).toBe(48)
  await dragTo(155)
  await expect.poll(async () => Math.round((await dock.boundingBox())!.width)).toBe(200)
})
