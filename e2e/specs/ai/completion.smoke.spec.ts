import { fileURLToPath } from "node:url"
import { test, expect } from "../../helpers/multi-user"
import { updateProjectSettings } from "../../helpers/frontier-api"
import { applyUserProviderOverride } from "../../helpers/mock-llm-server"
import { jwtFor, openSeededProject, readProjectedCells, seedProjectWithFile } from "../../helpers/seed-project"

/**
 * Verify the sparkle-button → mock LLM flow.
 *
 * We bypass the project-settings UI entirely by writing the project's
 * completionSettings directly into IDB. This sidesteps a real bug in
 * ProjectSettings.tsx (a useEffect re-syncs `endpoint` from store after
 * every save, racing UI fill→blur→click) and tests only what this spec
 * is meant to verify: when configured to point at a custom OpenAI-
 * compatible endpoint, the sparkle button populates a target cell with
 * the LLM's response and records the AI-draft provenance server-side.
 *
 * IDB layout: db "codex" v4, store "projects" keyed by id.
 */
test("sparkle button fills target cell from mock LLM (config injected via IDB)", async ({ alice }) => {
  test.setTimeout(90_000)
  const seeded = await seedProjectWithFile(await jwtFor("alice"), { name: `AI ${Date.now()}` })
  const ws = await openSeededProject(alice, seeded)

  // Point the per-device LLM override at the mock server. getUserProviderOverride()
  // is checked first in complete() AND now in useCompletion (so isConfigured is
  // correct). useProject reads from the server, not IDB, so IDB writes are ignored.
  const llmBase = process.env.VITE_LLM_BASE_URL ?? ""
  expect(llmBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  await applyUserProviderOverride(alice, alice.username, `${llmBase}/v1`)

  // Reload so React reads the patched project state.
  await alice.reload()
  await ws.waitForEditor()

  const setup = await ws.openAiSetupFromFirstCell()
  await expect(setup.getByRole("button", { name: /Personal override/i })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await ws.confirmAiSetup()

  await ws.clickSparkleOnFirstCell()

  // Mock LLM's default response is "Traducción de prueba".
  await expect(
    ws.cellRow(0).locator('[data-cell-type="target"]'),
  ).toContainText("Traducción de prueba", { timeout: 15_000 })
  // AQU-1041 removed the visible AI-draft tag — the cell header renders the
  // same as a human-typed draft (RTL: EditorTable.aiDraftBadge.test.tsx).
  // The provenance must still cross the stack: the sparkle commit carries
  // ai_suggestion and the sync-worker projects it as aiDrafted on the row,
  // which bulk-validate eligibility and the org AI-drafted stat read.
  await expect
    .poll(async () => {
      const cells = await readProjectedCells(await jwtFor("alice"), seeded, "target")
      return cells.find((c) => c.cellId === seeded.cellIds[0])?.aiDrafted ?? false
    }, { timeout: 15_000, intervals: [500, 1_000] })
    .toBe(true)

  // Individual review is the approval boundary for an AI draft. The button
  // must visibly acknowledge the click immediately while the validator
  // projection catches up, then remain pressed after the server round-trip.
  await ws.validateCell(0)
  await expect(
    ws.validationToggle(0),
  ).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 })
})

test("Draft all persists one ten-cell model package in one events request", async ({ alice }) => {
  test.setTimeout(90_000)
  const seeded = await seedProjectWithFile(await jwtFor("alice"), {
    name: `AI batch ${Date.now()}`,
    fixturePath: fileURLToPath(new URL("../../fixtures/ten-cells.md", import.meta.url)),
  })
  const ws = await openSeededProject(alice, seeded)

  const llmBase = process.env.VITE_LLM_BASE_URL ?? ""
  expect(llmBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  await applyUserProviderOverride(alice, alice.username, `${llmBase}/v1`)
  await alice.reload()
  await ws.waitForEditor()

  const packagePost = alice.waitForRequest((request) => {
    if (request.method() !== "POST") return false
    if (new URL(request.url()).pathname !== "/events") return false
    try {
      const body = request.postDataJSON() as {
        events?: Array<{ kind?: string }>
      }
      return body.events?.filter((event) => event.kind === "target.cell.commit")
        .length === 10
    } catch {
      return false
    }
  }, { timeout: 30_000 })

  await ws.draftAllEmptyCells()

  const request = await packagePost
  const body = request.postDataJSON() as {
    events: Array<{
      cellId?: string
      kind?: string
      payload?: { ai_suggestion?: boolean }
    }>
  }
  const commits = body.events.filter((event) => event.kind === "target.cell.commit")
  expect(commits).toHaveLength(10)
  expect(new Set(commits.map((event) => event.cellId)).size).toBe(10)
  expect(commits.every((event) => event.payload?.ai_suggestion === true)).toBe(true)

  await expect.poll(async () => {
    const cells = await readProjectedCells(await jwtFor("alice"), seeded, "target")
    return cells.filter((cell) => cell.aiDrafted).length
  }, { timeout: 30_000, intervals: [500, 1_000] }).toBe(10)
})

test("sparkle button sends matching knowledge-base passages to the model when enabled", async ({ alice }) => {
  test.setTimeout(90_000)
  const jwt = await jwtFor("alice")
  const seeded = await seedProjectWithFile(jwt, { name: `AI KB ${Date.now()}` })
  const frontierBase = process.env.VITE_FRONTIER_BASE ?? "http://127.0.0.1:8787"

  const upload = await fetch(
    `${frontierBase}/api/v2/projects/${encodeURIComponent(seeded.projectId)}/knowledge`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "x-doc-name": encodeURIComponent("guide.md"),
      },
      body: "Always render Heading as ASSEMBLYX.",
    },
  )
  expect(upload.status).toBe(201)
  await updateProjectSettings(jwt, seeded.projectId, { knowledgeBaseEnabled: true })

  const ws = await openSeededProject(alice, seeded)
  const llmBase = process.env.VITE_LLM_BASE_URL ?? ""
  expect(llmBase).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  await applyUserProviderOverride(alice, alice.username, `${llmBase}/v1`)

  await alice.reload()
  await ws.waitForEditor()

  const draftingContextResponse = alice.waitForResponse(
    (res) =>
      res.request().method() === "POST"
      && new URL(res.url()).pathname.endsWith("/knowledge/drafting-context"),
    { timeout: 15_000 },
  )
  const completionRequest = alice.waitForRequest(
    (req) =>
      req.method() === "POST"
      && new URL(req.url()).pathname.endsWith("/v1/chat/completions"),
    { timeout: 15_000 },
  )

  await ws.clickSparkleOnFirstCell()

  const kbRes = await draftingContextResponse
  expect(kbRes.status()).toBe(200)
  const kbBody = (await kbRes.json()) as { snippets: Array<{ docName: string; snippet: string }> }
  expect(kbBody.snippets).toEqual([
    expect.objectContaining({ docName: "guide.md", snippet: expect.stringContaining("ASSEMBLYX") }),
  ])

  const llmReq = await completionRequest
  const llmBody = llmReq.postDataJSON() as { messages: Array<{ role: string; content: string }> }
  const systemMessage = llmBody.messages.find((m) => m.role === "system")?.content ?? ""
  expect(systemMessage).toContain("Reference passages from this project's uploaded documents")
  expect(systemMessage).toContain("ASSEMBLYX")

  await expect(
    ws.cellRow(0).locator('[data-cell-type="target"]'),
  ).toContainText("Traducción de prueba", { timeout: 15_000 })
})
