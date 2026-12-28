import { expect, type Page } from "@playwright/test"
import { startOn } from "../../tutorials/setup"
import { tutorial } from "../../tutorials/tutorial"

/**
 * Rewrite loopback invite URLs (http://127.0.0.1:6173/join/...) to the
 * production origin (https://aquilla.app/join/...) before they paint, so the
 * tutorial video never leaks a localhost address.
 */
async function maskLoopbackInviteUrls(page: Page): Promise<void> {
  await page.evaluate(() => {
    const LOCAL_JOIN = /https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/join\//g
    const scrub = () => {
      for (const el of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
        if (LOCAL_JOIN.test(el.value)) {
          el.value = el.value.replace(LOCAL_JOIN, "https://aquilla.app/join/")
        }
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.textContent && LOCAL_JOIN.test(node.textContent)) {
          node.textContent = node.textContent.replace(LOCAL_JOIN, "https://aquilla.app/join/")
        }
      }
    }
    scrub()
    new MutationObserver(scrub).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    })
  })
}

tutorial("invite-people", async (t) => {
  const { page, show } = t
  await maskLoopbackInviteUrls(page)

  const addMember = page.getByRole("button", { name: "Add a member" })
  await t.say("intro")

  await t.say("open", async (beat) => {
    await beat.at(0.52)
    await show.click(addMember)
  })

  await t.say("add", async (beat) => {
    const username = page.getByPlaceholder("Aquilla username")
    await show.click(username, { ms: 560, hoverMs: 140, settleMs: 120 })
    await username.pressSequentially("tomas", { delay: 32 })
    const match = page.getByRole("checkbox", { name: /tomas\.reyes/ }).or(page.getByText("tomas.reyes")).first()
    await expect(match).toBeVisible()
    await beat.at(0.55)
    await show.click(match, { menu: true })
    // Close the suggestions dropdown cleanly so the summary and Add button are clear.
    await show.click(page.getByRole("dialog").getByText(/^Grant access from your organization/), { ms: 460, hoverMs: 100, settleMs: 120 })
  })

  await t.say("lanes", async (beat) => {
    await show.point(page.getByText("Only selected language lanes"))
    const sentence = page.getByText(/will join as a Contributor on John — Plainspeak Draft/).first()
    await beat.at(0.32)
    await show.zoomTo(sentence, { scale: 1.25 })
    await beat.at(0.74)
    const add = page.getByRole("button", { name: /^Add — / })
    await show.click(add)
    await expect(page.getByRole("cell", { name: /tomas\.reyes/ }).or(page.getByText("tomas.reyes")).first()).toBeVisible({ timeout: 15_000 })
  })

  await t.say("link", async (beat) => {
    await show.zoomReset({ ms: 650 })
    await show.click(addMember, { ms: 540, hoverMs: 160, settleMs: 180 })
    const linkTab = page.getByRole("tab", { name: "Invite link" })
    await expect(linkTab).toBeVisible()
    await beat.at(0.32)
    await show.click(linkTab, { menu: true, ms: 500, hoverMs: 260, settleMs: 180 })
    await beat.at(0.55)
    await show.point(page.getByText("Link expires"), { ms: 480 })
    await beat.at(0.72)
    const create = page.getByRole("button", { name: /^Create invite link/ })
    await show.click(create, { ms: 520, hoverMs: 180, settleMs: 180 })
    await expect(page.locator("input[readonly]").or(page.getByText(/https:\/\/aquilla\.app\/join\//)).first()).toBeVisible({ timeout: 10_000 })
  })

  await t.say("cap", async () => {
    const copy = page.getByRole("button", { name: /Copy/i }).first()
    if (await copy.isVisible().catch(() => false)) {
      await show.point(copy, { hover: true })
    }
  })
}, { setup: startOn("/project/demo-john/settings/members", (page) => page.getByRole("button", { name: "Add a member" }).waitFor()) })
