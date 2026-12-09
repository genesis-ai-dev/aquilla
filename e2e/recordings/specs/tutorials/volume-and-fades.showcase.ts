import { expect } from "@playwright/test"
import { openMediaView, uploadSampleRecordings } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("volume-and-fades", async (t) => {
  const { page, show } = t
  const take = page.getByRole("button", { name: /^Take Play this clip/ }).first()

  await t.say("intro")

  await t.say("open", async () => {
    await show.click(take, { button: "right" })
    const edit = page.getByRole("menuitem", { name: /Edit in the Station/ })
    await expect(edit).toBeVisible()
    await show.click(edit, { ms: 380 })
    await show.click(page.getByTestId("dock-full-lr"), { ms: 380 })
    await expect(page.getByTestId("station-lane")).toBeVisible()
  })

  const lane = page.getByTestId("station-lane")
  const readout = page.getByTestId("station-volume")

  await t.say("volume", async () => {
    const laneBox = (await lane.boundingBox())!
    const center = { x: laneBox.x + laneBox.width * 0.5, y: laneBox.y + laneBox.height * 0.5 }
    await show.point(center)
    await page.mouse.move(center.x, center.y)
    await expect(readout).toBeVisible()

    // Drag the volume line up visibly with the Showcase cursor following.
    const line = page.getByTestId("station-volume-line")
    const lb = (await line.boundingBox())!
    const lx = laneBox.x + laneBox.width * 0.4
    const startY = lb.y + lb.height / 2
    const endY = startY - laneBox.height * 0.14
    await show.point({ x: lx, y: startY })
    await page.mouse.move(lx, startY, { steps: 6 })
    await page.mouse.down()
    await page.mouse.move(lx, endY, { steps: 14 })
    await show.point({ x: lx, y: endY })
    await page.mouse.up()
    await expect(readout).not.toHaveText("0 dB")
  })

  await t.say("fade", async () => {
    const laneBox = (await lane.boundingBox())!
    // Fade in: move visible cursor onto top-left knob and drag inward.
    const knob = page.getByTestId("station-fade-in")
    const kb = (await knob.boundingBox())!
    const inStart = { x: kb.x + kb.width / 2, y: kb.y + kb.height / 2 }
    const inEnd = { x: kb.x + laneBox.width * 0.15, y: inStart.y }
    await show.point(inStart)
    await page.mouse.move(inStart.x, inStart.y)
    await page.mouse.down()
    await page.mouse.move(inEnd.x, inEnd.y, { steps: 6 })
    await page.mouse.up()
    await expect(knob).toHaveAccessibleName(/\d/)

    // Fade out: move visible cursor onto top-right knob and drag inward (no phantom snap).
    const outKnob = page.getByTestId("station-fade-out")
    const ob = (await outKnob.boundingBox())!
    const outStart = { x: ob.x + ob.width / 2, y: ob.y + ob.height / 2 }
    const outEnd = { x: ob.x - laneBox.width * 0.14, y: outStart.y }
    await show.point(outStart)
    await page.mouse.move(outStart.x, outStart.y)
    await page.mouse.down()
    await page.mouse.move(outEnd.x, outEnd.y, { steps: 6 })
    await page.mouse.up()
  })

  await t.say("outro", async () => {
    const laneBox = (await lane.boundingBox())!
    await show.point({ x: laneBox.x + laneBox.width * 0.5, y: laneBox.y + laneBox.height * 0.72 })
  })
}, {
  setup: async (page) => {
    await uploadSampleRecordings(page)
    await openMediaView(page)
  },
})
