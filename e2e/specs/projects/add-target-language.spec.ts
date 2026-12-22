/**
 * AQU-538 (slice 2) — add a target language → switch lane → translate per lane.
 *
 * Full-suite journey (not smoke — settings drill-down + import + two rounds
 * of cell editing is too long for the <2min smoke budget). Single-user: only
 * alice is needed (no cross-user collaboration in this flow), so this uses
 * the `alice`-only fixture from `../../helpers/multi-user`, which is the
 * established convention for single-actor journeys in this repo (resetBackend
 * + auth is handled by the `alice` fixture itself — see multi-user.ts). No
 * spec in the suite actually uses a bare `@playwright/test` import with its
 * own `beforeEach`/`resetBackend()`; every "single-user" journey, including
 * this one, is written as an alice-only multi-user test.
 *
 * Flow:
 *   1. Create a project (source en, target fr), import a small file.
 *   2. Translate cell 0 in the default lane.
 *   3. Assert the lane switcher renders at one lane (AQU-1601) and offers Add lane.
 *   4. Open Settings → Languages, add lane "es"; opt the project into
 *      Autopilot under Experimental (AQU-1246 — off for a new project).
 *   5. Back in the workspace, switch to "es".
 *   6. Cell 0's target is EMPTY; Autopilot remains available on the open lane.
 *   7. Type Spanish text, commit (targetLang: "es" on the wire).
 *   8. Switch back to the first lane ("fr", AQU-1594) — the original French
 *      text is intact.
 *   9. Switch to "es" again — the Spanish text is intact.
 *
 * AQU-602 / AQU-1601: the lane switcher is the TARGET language tag in the
 * editor's column header. A maintainer sees it at one lane, with "Manage language lanes…".
 * The earlier `overlaySettings()` blocker (targetLanes not merged onto the
 * workspace `project` record) is resolved — see `src/hooks/useProject.ts`
 * (`assign("targetLanes", …)`).
 */

import path from "node:path"
import { fileURLToPath } from "node:url"
import { test, expect } from "../../helpers/multi-user"
import { Dashboard } from "../../helpers/page-objects/Dashboard"
import { Workspace } from "../../helpers/page-objects/Workspace"
import { ProjectSettings } from "../../helpers/page-objects/ProjectSettings"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SAMPLE_MD = path.resolve(__dirname, "../../fixtures/sample.md")

test("add target language, switch lane, translate independently per lane", async ({ alice }) => {
  test.setTimeout(120_000)

  const dash = new Dashboard(alice)
  await dash.goto()
  const name = `LaneJourney ${Date.now()}`
  await dash.createProject({ name, source: "en", target: "fr" })
  await dash.openProject(name)

  const ws = new Workspace(alice)
  await ws.importFile(SAMPLE_MD)
  await ws.openFileBySubstring("sample")
  await ws.waitForEditor()

  // Translate cell 0 in the first (fr) lane.
  const frenchText = `Bonjour e2e ${Date.now()}`
  await ws.editCell(0, frenchText)
  await expect(ws.cellRow(0)).toContainText(frenchText, { timeout: 5_000 })

  // One lane still shows the switcher, naming that lane and offering Add lane
  // (AQU-1601). Alice owns the project, so she is a lane manager.
  await expect(ws.laneSwitcher()).toBeVisible({ timeout: 10_000 })
  await ws.laneSwitcher().click()
  await expect(alice.getByTestId("add-lane")).toBeVisible()
  await alice.keyboard.press("Escape")

  // Add a second target lane ("es") from Project Settings → Languages.
  const settings = new ProjectSettings(alice)
  await settings.openSettings()
  await settings.addTargetLanguage("es")
  // AQU-1246: a project shows no Autopilot surface until it opts in. Opt in
  // here so the run control can be checked on each lane below.
  await settings.optInToAutopilot()
  await settings.backToEditor()

  // Back in the workspace: the second lane is in the switcher.
  await ws.openFileBySubstring("sample")
  await ws.waitForEditor()
  await expect(ws.laneSwitcher()).toBeVisible({ timeout: 10_000 })

  // Switch to "es" — cell 0's target is empty (lanes are independent; no
  // Spanish translation has been committed yet). Autopilot follows the open
  // lane, so Run Autopilot stays available.
  await ws.switchLane("es")
  expect(await ws.readActiveLane()).toBe("es")
  expect(await ws.readTargetText(0)).toBe("")
  await expect(alice.getByRole("button", { name: "Run Autopilot" })).toBeVisible()

  // Translate cell 0 in the "es" lane.
  const spanishText = `Hola e2e ${Date.now()}`
  await ws.editCell(0, spanishText)
  await expect(ws.cellRow(0)).toContainText(spanishText, { timeout: 5_000 })

  // Switch back to the first lane — the original French text is intact,
  // untouched by the "es" edit. That lane is tagged "fr", the project's
  // target language, not "" (AQU-1594).
  await ws.switchLane("fr")
  expect(await ws.readActiveLane()).toBe("fr")
  await expect(ws.cellRow(0)).toContainText(frenchText, { timeout: 5_000 })
  expect(await ws.readTargetText(0)).not.toContain(spanishText)
  await expect(alice.getByRole("button", { name: "Run Autopilot" })).toBeVisible()

  // Switch to "es" again — the Spanish text persisted.
  await ws.switchLane("es")
  await expect(ws.cellRow(0)).toContainText(spanishText, { timeout: 5_000 })
  await expect(alice.getByRole("button", { name: "Run Autopilot" })).toBeVisible()

  // Reload and re-check BOTH lanes from the server projection. The in-memory
  // optimistic shadow satisfied the assertions above even when the server had
  // dead-lettered the es commit (the unqualified chain-slot regression behind
  // the "saved but empty lane cell" bug) — only a fresh load proves the lane
  // writes actually projected.
  await alice.reload()
  await ws.waitForEditor()
  if ((await ws.readActiveLane()) !== "es") await ws.switchLane("es")
  await expect(ws.cellRow(0)).toContainText(spanishText, { timeout: 10_000 })
  await ws.switchLane("fr")
  await expect(ws.cellRow(0)).toContainText(frenchText, { timeout: 10_000 })
})
