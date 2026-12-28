import { test, expect } from "../../helpers/multi-user"
import { ensureAuthState } from "../../helpers/auth"
import { Dashboard } from "../../helpers/page-objects/Dashboard"
import { LivingMemory } from "../../helpers/page-objects/LivingMemory"

/**
 * AQU-765: synced projects can now be renamed from Settings — the name field
 * is editable for maintainer+ and persists through the server rename endpoint
 * (PATCH /api/v2/projects/:id), the source of truth every surface reads.
 * Other general settings save alongside in the same pass.
 *
 * Entry: project Overview (`/projects/:id`) → header "Project settings" gear
 * → `/project/:id/settings` (then General).
 */
test("project settings renames the project and edits a lane language", async ({ alice }) => {
  const dash = new Dashboard(alice)
  await dash.goto()

  const originalName = `Settings ${Date.now()}`
  await dash.createProject({ name: originalName, source: "en", target: "fr" })

  // After createProject we are at /projects/:id. Extract project id from URL.
  await alice.waitForURL(/\/projects\/[^/]+$/, { timeout: 5_000 })
  const projectId = alice.url().match(/\/projects\/([^/]+)$/)?.[1]
  expect(projectId).toBeTruthy()

  // Overview header gear → project settings (same discovery path as managers).
  const settingsLink = alice.getByRole("link", { name: "Project settings" })
  await expect(settingsLink).toBeVisible({ timeout: 10_000 })
  await settingsLink.click()
  await alice.waitForURL(new RegExp(`/project/${projectId}/settings`), { timeout: 10_000 })
  await expect(alice.getByTestId("project-settings-dialog")).toBeVisible()

  // Index → General (name / languages live there).
  const generalLink = alice.getByRole("link", { name: /General/i })
  const nameInput = alice.locator("#pname")
  await expect(generalLink.or(nameInput).first()).toBeVisible({ timeout: 10_000 })
  if (!(await nameInput.isVisible())) {
    await generalLink.click()
  }

  await expect(nameInput).toBeVisible({ timeout: 10_000 })
  await expect(nameInput).toHaveValue(originalName, { timeout: 5_000 })
  // The creator holds maintainer+, so the field is editable (AQU-765).
  await expect(nameInput).toBeEnabled()

  // AQU-538: the Languages section (target-lane registry) renders in the same
  // General group as the rest of this test's assertions — one cheap check
  // that it's present. Full add/switch/translate journey lives in
  // add-target-language.spec.ts (full suite, too long for the smoke budget).
  await expect(alice.locator("#section-languages")).toBeVisible({ timeout: 5_000 })

  const renamedName = `${originalName} renamed`
  await nameInput.fill(renamedName)

  // Name-only. Language is a lane row, edited below, so this save does not
  // touch the settings blob (and must not depend on the settings-save race).
  // AQU-2262: no Save bar; the name saves when you leave the field.
  const renamed = alice.waitForResponse(
    (r) => new URL(r.url()).pathname === `/api/v2/projects/${projectId}`
      && r.request().method() === "PATCH",
    { timeout: 15_000 },
  )
  await nameInput.press("Tab")
  expect((await renamed).ok(), "the rename should save").toBe(true)
  // AQU-501: the General pane is expressed via `?section=general`, so match
  // the path prefix rather than anchoring on end-of-string.
  await expect(alice).toHaveURL(new RegExp(`/project/${projectId}/settings(?:/|\\?|$)`), { timeout: 10_000 })
  await expect(nameInput).toHaveValue(renamedName, { timeout: 5_000 })

  // The rename must have landed on the server row, not just local state —
  // reload and confirm the settings page hydrates the new name back.
  await alice.reload()
  await expect(alice.locator("#pname")).toHaveValue(renamedName, { timeout: 10_000 })

  // AQU-1594: source language moved off Project Info onto the source lane.
  // AQU-2168: the Languages table shows it as one line with "Change", which
  // opens the lane's Name / Language / Code fields with Save.
  await expect(alice.getByTestId("source-language-line")).toBeVisible({ timeout: 10_000 })
  const changeSource = alice.getByTestId("source-language-change")
  await expect(changeSource).toBeEnabled()
  await changeSource.click()
  const sourceEditor = alice.locator('[data-testid^="lane-edit-"]')
  const sourceLanguage = sourceEditor.getByLabel(/^Language$/i)
  await expect(sourceLanguage).toBeVisible({ timeout: 10_000 })
  const laneSaved = alice.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      /\/lanes\/[^/]+$/.test(response.url()) &&
      response.ok(),
  )
  await sourceLanguage.fill("English (US)")
  await sourceEditor.locator('[data-testid^="lane-save-"]').click()
  await laneSaved
  await alice.reload()
  await expect(alice.getByTestId("source-language-line")).toContainText("English (US)", { timeout: 10_000 })

  // AQU-825: Knowledge Base originals cross SPA → auth-worker → Postgres + R2.
  // Exercise the real upload, rehydrate it after navigation, read the server-
  // extracted content, and delete it. AQU-932 moved the Knowledge Base to the
  // standalone Living Memory surface (/project/:id/memory/knowledge).
  const memory = new LivingMemory(alice)
  const knowledgeName = `style-${Date.now()}.md`
  const knowledgeText = "Use formal language for every translated heading."
  await memory.openKnowledge(projectId!)
  await memory.uploadKnowledgeDocument(knowledgeName, knowledgeText)

  await alice.reload()
  const knowledgeDialog = await memory.openKnowledgeDocument(knowledgeName)
  await expect(knowledgeDialog.getByText(knowledgeText)).toBeVisible({ timeout: 10_000 })
  await knowledgeDialog.getByRole("button", { name: "Close" }).click()
  await memory.deleteKnowledgeDocument(knowledgeName)
})


/**
 * AQU-2940: a project's voices and its cast are rows, and an edit to one of
 * them is sent on its own (`POST /api/v2/projects/:id/settings/tts`) instead
 * of re-sending the whole voice settings. Auth-worker → Postgres → the app's
 * settings read.
 *
 * This is here, and not only in the worker tests, because of where the first
 * bug escaped: the worker suites run on PGlite, which sends a JSON parameter
 * as the string it is given. The production driver stringifies it again, so
 * every row statement failed on a real database and the first voice rename
 * answered 409 with nothing stored. Only a run through the real stack sees
 * that, so each kind of row write goes through it once here.
 */
test("a voice edit and a cast change are stored one item at a time and read back by the app", async ({ alice }) => {
  const dash = new Dashboard(alice)
  await dash.goto()
  await dash.createProject({ name: `Voices ${Date.now()}`, source: "en", target: "fr" })
  await alice.waitForURL(/\/projects\/[^/]+$/, { timeout: 5_000 })
  const projectId = alice.url().match(/\/projects\/([^/]+)$/)?.[1]
  expect(projectId).toBeTruthy()

  const { jwt } = await ensureAuthState("alice")
  const base = process.env.VITE_FRONTIER_BASE ?? "http://127.0.0.1:8787"
  const url = `${base}/api/v2/projects/${projectId}/settings`
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` }

  interface Tts {
    voices?: Array<{ id: string; name: string }>
    castAssignments?: Record<string, string>
    lineDelivery?: Record<string, unknown>
  }
  const read = async (): Promise<{ version: number; settings: { ttsSettings?: Tts } }> => {
    const r = await fetch(url, { headers })
    expect(r.ok, `settings read: HTTP ${r.status}`).toBe(true)
    return (await r.json()) as { version: number; settings: { ttsSettings?: Tts } }
  }
  const edit = async (ops: unknown[]): Promise<{ version: number; changed: boolean }> => {
    const r = await fetch(`${url}/tts`, { method: "POST", headers, body: JSON.stringify({ ops }) })
    expect(r.status, `voice edit: ${await r.clone().text()}`).toBe(200)
    return (await r.json()) as { version: number; changed: boolean }
  }

  const narrator = { id: "e2e-narrator", name: "E2E Narrator", provider: "inworld", voiceName: "Dennis" }
  const mary = { id: "e2e-mary", name: "Mary", provider: "inworld", voiceName: "Dennis" }
  const peter = { id: "e2e-peter", name: "Peter", provider: "inworld", voiceName: "Dennis" }

  // A whole-value save, as a client from before this change (and the Agent
  // API) still sends. The server splits it into rows. The open app writes a
  // new project's settings too, so a 409 here is that race: read again and
  // save again, as the app's own client does.
  await expect(async () => {
    const start = await read()
    const saved = await fetch(url, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        settings: {
          ...start.settings,
          ttsSettings: { voices: [narrator, mary], castAssignments: { "line-1": "e2e-narrator", "line-2": "e2e-mary" } },
        },
        ifMatchVersion: start.version,
      }),
    })
    expect(saved.ok, `whole save: HTTP ${saved.status}`).toBe(true)
  }).toPass({ timeout: 15_000 })
  const afterSave = await read()
  expect(afterSave.settings.ttsSettings?.voices?.map((v) => v.name)).toEqual(["E2E Narrator", "Mary"])

  // One rename. The request carries that voice and nothing else, and no
  // version: an edit to one row is not a compare-and-swap of the document.
  const renamed = await edit([{ op: "voice.put", voice: { ...mary, name: "Mary of Magdala" } }])
  expect(renamed.changed).toBe(true)
  expect(renamed.version).toBeGreaterThan(afterSave.version)

  // The other kinds of row write: add a voice and reorder the library, cast
  // a new line, recast a line, drop a line, and a value that is an object.
  await edit([
    { op: "voice.put", voice: peter },
    { op: "voices.order", ids: ["e2e-peter", "e2e-narrator", "e2e-mary"] },
    { op: "entry.put", map: "castAssignments", key: "line-3", value: "e2e-peter" },
    { op: "entry.put", map: "castAssignments", key: "line-1", value: "e2e-mary" },
    { op: "entry.delete", map: "castAssignments", key: "line-2" },
    { op: "entry.put", map: "lineDelivery", key: "line-3", value: { style: "whisper" } },
  ])
  await edit([{ op: "voice.delete", id: "e2e-narrator" }])

  const stored = (await read()).settings.ttsSettings
  expect(stored?.voices?.map((v) => v.name)).toEqual(["Peter", "Mary of Magdala"])
  expect(stored?.castAssignments).toEqual({ "line-1": "e2e-mary", "line-3": "e2e-peter" })
  expect(stored?.lineDelivery).toEqual({ "line-3": { style: "whisper" } })

  // Sending the same edit again changes nothing and bumps no version, so a
  // client may re-send what it is not sure landed.
  expect((await edit([{ op: "voice.put", voice: { ...mary, name: "Mary of Magdala" } }])).changed).toBe(false)

  // And the app reads the library from the same rows. This browser never
  // made the edits, so it holds no copy of its own to show instead.
  await alice.goto(`/project/${projectId}/editor`)
  await alice.getByRole("button", { name: "Voices", exact: true }).click()
  await expect(alice.getByText("Mary of Magdala", { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(alice.getByText("Peter", { exact: true })).toBeVisible()
  await expect(alice.getByText("E2E Narrator", { exact: true })).toHaveCount(0)
})
