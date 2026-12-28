import { readFile } from "node:fs/promises"
import path from "node:path"
import { test, expect } from "../../helpers/multi-user"
import { commitTargetServerSide, jwtFor, mintSyncToken, seedProjectWithFile } from "../../helpers/seed-project"
import { ProjectSettings } from "../../helpers/page-objects/ProjectSettings"

test("a public chapter follows translation edits and revocation", async ({ alice, request }) => {
  const jwt = await jwtFor("alice")
  const project = await seedProjectWithFile(jwt, { fixturePath: path.resolve("e2e/fixtures/sample.usfm") })
  // The fixture starts with a title followed by Genesis 1:1 and 1:2.
  await commitTargetServerSide(jwt, project, project.cellIds[1], "Mwanzo", "alice")
  // Stub the external service boundary only. The real UI queues the
  // comment, and the authenticated worker must persist it on the right cell.
  const comlink = await readFile(path.resolve("node_modules/comlink/dist/umd/comlink.js"), "utf8")
  await alice.route("https://auth.ao.bot/iframe.html", route => route.fulfill({
    contentType: "text/html",
    body: `<script>${comlink}
    window.onmessage = ({ data }) => {
      if (data.type !== "init_port") return
      Comlink.expose(class {
        setUseCustomUI() {}
        addLoginUICallback(callback) { this.callback = callback }
        createPublicRecordKey(name, policy) {
          if (policy !== "subjectless") throw new Error()
          return new Promise(resolve => {
            this.finish = resolve
            this.callback({ page: "enter_address" })
          })
        }
        provideEmailAddress(address, accepted) {
          if (accepted && address === "publisher@example.test") this.callback({ page: "check_address" })
        }
        provideCode(code) {
          if (code === "123456") this.finish({ success: true, recordKey: "vRK2.dGVhbQ==.cmV2aWV3.subjectless" })
        }
      }, data.port)
    }</script>`,
  }))
  await alice.route("**/published/*/notes", route => route.fulfill({ json: [{
    id: "test-note", fileId: project.fileId, cellId: project.cellIds[1], ref: "GEN 1:1",
    html: "<p>Check this verse</p>", replyTo: null,
  }] }))
  const link = await new ProjectSettings(alice).publishBible(project.projectId, "Test Bible")
  const catalogue = new URL(link.searchParams.get("translation")!)
  expect(catalogue.hostname).toMatch(/^(127\.0\.0\.1|localhost)$/)
  const { translations } = await (await request.get(catalogue.href)).json()
  const chapter = new URL(translations[0].id + "/GEN/1.json", catalogue).href
  expect(await (await request.get(chapter)).text()).toContain("Mwanzo")
  await commitTargetServerSide(jwt, project, project.cellIds[2], "Dunia", "alice")
  expect(await (await request.get(chapter)).text()).toContain("Dunia")
  await alice.getByRole("button", { name: "Show chapter and verse loads" }).click()
  await expect(alice.getByText("Verses served · 3")).toBeVisible()
  await alice.getByRole("button", { name: /show review link/i }).click()
  await alice.getByLabel("Email for your Seed Bible account").fill("publisher@example.test")
  await alice.getByRole("checkbox", { name: /accept the CasualOS/ }).check()
  await alice.getByRole("button", { name: "Send verification code" }).click()
  await alice.getByLabel("Verification code from your email").fill("123456")
  await alice.getByRole("button", { name: "Verify and create review link" }).click()
  await expect(alice.getByLabel("Shared review link")).toHaveValue(/annotationRecordKey=vRK2/)
  await alice.getByRole("checkbox", { name: /Import new verse notes/ }).check()
  const auth = await mintSyncToken(jwt, project.projectId, project.fileId)
  const comments = new URL("/api/v1/projects/" + project.projectId + "/comments", catalogue)
  await expect.poll(async () => {
    const response = await request.get(comments.href, { headers: { Authorization: "Bearer " + auth } })
    expect(response.ok()).toBe(true)
    return (await response.json()).comments
  }).toEqual([expect.objectContaining({
    cellId: project.cellIds[1], fileId: project.fileId, body: "Seed Bible · GEN 1:1\nCheck this verse",
  })])
  await alice.getByRole("button", { name: "Stop publishing" }).click()
  await expect.poll(async () => (await request.get(chapter)).status()).toBe(404)
})
