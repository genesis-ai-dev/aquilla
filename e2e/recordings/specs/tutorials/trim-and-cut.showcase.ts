import { expect } from "@playwright/test"
import { openMediaView, uploadSampleRecordings } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

tutorial("trim-and-cut", async (t) => {
  const { page, show } = t
  const take = page.getByRole("button", { name: /^Take Play this clip/ }).first()

  await t.say("intro")

  await t.say("open", async (beat) => {
    await show.click(take, { button: "right" })
    const edit = page.getByRole("menuitem", { name: /Edit in the Station/ })
    await expect(edit).toBeVisible()
    // Let the context menu read clearly before clicking Edit in the Station.
    await beat.at(0.45)
    await show.click(edit, { menu: true })
    // Give the Station the whole area, so its waveform is big enough to work on.
    await show.click(page.getByTestId("dock-full-lr"), { ms: 560, hoverMs: 160, settleMs: 180 })
    await expect(page.getByRole("button", { name: /^Drag to trim the start/ })).toBeVisible()
  })

  const startFlag = page.getByRole("button", { name: /^Drag to trim the start/ })
  const endFlag = page.getByRole("button", { name: /^Drag to trim the end/ })
  const wave = page.getByRole("group", { name: /^Drag across the recording/ })

  const drag = async (from: { x: number; y: number }, toX: number) => {
    await show.point(from, { ms: 560 })
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(toX, from.y, { steps: 8 })
    await page.mouse.up()
  }

  await t.say("trim", async () => {
    const box = (await wave.boundingBox())!
    const s = (await startFlag.boundingBox())!
    const e = (await endFlag.boundingBox())!
    await drag({ x: s.x + s.width / 2, y: s.y + s.height / 2 }, s.x + s.width / 2 + box.width * 0.08)
    await drag({ x: e.x + e.width / 2, y: e.y + e.height / 2 }, e.x + e.width / 2 - box.width * 0.08)
  })

  await t.say("cut", async (beat) => {
    const box = (await wave.boundingBox())!
    const mid = box.y + box.height * 0.6
    await drag({ x: box.x + box.width * 0.42, y: mid }, box.x + box.width * 0.58)
    const del = page.getByRole("button", { name: /^Delete this/ })
    await expect(del).toBeVisible()
    await beat.at(0.62)
    await show.click(del, { menu: true })
  })

  await t.say("wait", async (beat) => {
    await beat.at(0.45)
    const undo = page.getByRole("button", { name: /^Undo (your last change to this recording|the last unsaved change)/ })
    await show.point(undo, { hover: true })
  })

  await t.say("save", async (beat) => {
    await beat.at(0.22)
    const save = page.getByRole("button", { name: /^Save/ }).filter({ visible: true }).first()
    await show.click(save)
  })
}, {
  setup: async (page) => {
    await uploadSampleRecordings(page)
    await openMediaView(page)
  },
})
