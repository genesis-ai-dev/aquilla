import { expect, type Browser, type Page } from "@playwright/test"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { resetBackend } from "../e2e/helpers/seed"
import { ensureAuthState, injectSession, type PersistedSession } from "../e2e/helpers/auth"
import {
  seedProjectWithFile, readProjectedCells, mintSyncToken,
  type ProjectedCellRow, type SeededProject,
} from "../e2e/helpers/seed-project"
import { addProjectMember, createProjectLane, ROLE } from "../e2e/helpers/frontier-api"
import { postIdempotentJson } from "../e2e/helpers/idempotent-request"
import { OUTBOX_SCHEMA_VERSION } from "../src/lib/sync/outbox-types"
import { v7 as uuidv7 } from "uuid"
import type { FindReplaceContract } from "./find-replace-oracle"
import type { ValidationContract } from "./validation-oracle"
import { assertOwnedStack, verifyEdit, type EditContract } from "./outcome"
import { readTargetLane } from "./target-lane"

const directory = path.dirname(fileURLToPath(import.meta.url))

/**
 * Complete real Bible chapter USFM fixture (Psalm 134, 3 verses PSA 134:1–3).
 * Keeping the chapter to 3 verses keeps the editor under Jev's ~100-action
 * observation window (~72 controls) even when dropdown menus or popovers open.
 */
export const PRACTICE_FIXTURE_PATH = path.join(directory, "fixtures/psalm-134.usfm")
export const PRACTICE_FIRST_REF = "PSA 134:1"
export const PRACTICE_FIRST_SOURCE =
  "Behold, bless the Lord, all you servants of the Lord, who stand by night in the house of the Lord!"
export const PRACTICE_LAST_REF = "PSA 134:3"
export const PRACTICE_LAST_SOURCE =
  "May the Lord bless you from Zion, he who made heaven and earth."

/**
 * Clean Swahili Psalm 134 translations for pre-translated journeys (validation,
 * retraction, and find-and-replace). "Bwana" appears in verses 1 and 3 only,
 * giving find-and-replace an exact 2-matched / 1-unmatched contract without
 * triggering stray digit lint warnings.
 */
export const PRACTICE_FIND_TERM = "Bwana"
export const PRACTICE_TRANSLATIONS = [
  "Tazama, mhimidini Bwana, enyi watumishi wote, mnaosimama nyumbani mwake wakati wa usiku.",
  "Inueni mikono yenu patakatifuni, mkimbariki Muumba wenu.",
  "Bwana akubariki toka Sayuni, yeye aliyeziumba mbingu na nchi.",
] as const

export async function prepareEdit() {
  assertOwnedStack(process.env)
  await resetBackend()
  const session = await ensureAuthState("alice")
  const collaborator = await ensureAuthState("bob")
  const runId = randomUUID()
  const seeded = await seedProjectWithFile(session.jwt, {
    name: `Smart QA ${runId.slice(0, 8)}`,
    fixturePath: PRACTICE_FIXTURE_PATH,
  })
  // Practice project mirrors a real multi-lane, multi-member workspace:
  // English source -> Swahili (primary target lane) + French (second target lane),
  // with `bob` added as a collaborator across both lanes.
  await createProjectLane(session.jwt, seeded.projectId, {
    name: "French",
    language: "French",
    code: "fr",
  })
  await addProjectMember(session.jwt, seeded.projectId, collaborator.username, ROLE.CONTRIBUTOR)

  const contract: EditContract = {
    cellId: seeded.cellIds[0],
    expected: `The correction survives. ${runId.slice(0, 8)}`,
    baseline: await readProjectedCells(session.jwt, seeded),
  }
  return { session, collaborator, seeded, contract, runId }
}

export function editorUrl(seeded: SeededProject): string {
  return `/project/${seeded.projectId}/editor/file/${seeded.fileId}`
}

export function targetSurface(page: Page, cellId: string) {
  return page.locator(`[data-cell-id="${cellId}"] [data-cell-type="target"]`).first()
}

/** The reviewer's own sign-off control on one row, as the editor renders it. */
export function validationButton(page: Page, cellId: string) {
  return page.locator(`[data-cell-id="${cellId}"] button[data-showcase="cell.validation"]`).first()
}

export async function authenticatedPage(
  browser: Browser, session: PersistedSession, seeded: SeededProject,
) {
  const context = await browser.newContext({
    baseURL: process.env.E2E_BASE_URL,
    viewport: { width: 1280, height: 900 },
  })
  try {
    const page = await context.newPage()
    await page.goto("/")
    await injectSession(page, session)
    // This is fixture setup, matching the existing smoke helper.
    await page.evaluate((id) => localStorage.setItem(`aquilla.setupAutoShown.${id}`, "1"), seeded.projectId)
    return { page, context }
  } catch (error) {
    await context.close()
    throw error
  }
}

export async function verifyInFreshSession(
  browser: Browser,
  fixture: Awaited<ReturnType<typeof prepareEdit>>,
  inputObserved: boolean,
) {
  const { session, seeded, contract } = fixture
  let rows = await readProjectedCells(session.jwt, seeded)
  const deadline = Date.now() + 10_000
  // Poll an authoritative API. Expiry records the failed contract; transport
  // errors throw and become inconclusive, never a fabricated product failure.
  while (inputObserved && Date.now() < deadline
    && !rows.some((row) => row.cellId === contract.cellId
      && row.side === "target" && row.value === contract.expected)) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    rows = await readProjectedCells(session.jwt, seeded)
  }
  const { context, page } = await authenticatedPage(browser, session, seeded)
  try {
    await page.goto(editorUrl(seeded))
    const surface = targetSurface(page, contract.cellId)
    await expect(surface).toBeVisible({ timeout: 30_000 })
    // Presence cursors are siblings of the text, not part of its value.
    const freshVisible = await surface.locator("[data-target-read-view] > [data-ph-mask], .ProseMirror").first().innerText()
    return { ...verifyEdit(contract, rows, freshVisible.trim(), inputObserved), rows, freshVisible }
  } finally {
    await context.close()
  }
}

/**
 * Seed a translation on every target row through the same POST /events
 * boundary the SPA writes to. A reviewer's sign-off or find-and-replace
 * journey needs a file that is already translated.
 */
export async function seedTargetTranslations(
  session: PersistedSession, seeded: SeededProject,
): Promise<ProjectedCellRow[]> {
  const sources = await readProjectedCells(session.jwt, seeded, "source")
  const token = await mintSyncToken(session.jwt, seeded.projectId, seeded.fileId)
  // Name the target lane: a lane-less target write is refused (AQU-1899).
  const lane = await readTargetLane(session.jwt, seeded.projectId)
  const events = seeded.cellIds.map((cellId, index) => ({
    id: uuidv7(),
    schemaVersion: OUTBOX_SCHEMA_VERSION,
    kind: "target.cell.commit",
    projectId: seeded.projectId,
    fileId: seeded.fileId,
    cellId,
    // The source chain head is this first target commit's parent; a wrong
    // parent would be accepted and logged as a stale sibling instead.
    parentId: sources.find((row) => row.cellId === cellId)?.eventId ?? null,
    author: session.username,
    payload: { value: PRACTICE_TRANSLATIONS[index] ?? `Tafsiri ya aya ${index + 1}.`, ...lane },
    clientTs: Date.now(),
  }))
  const response = await postIdempotentJson({
    url: `http://${process.env.VITE_SYNC_WORKER_HOST}/events`,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: { events },
    operation: "seed target translations",
  })
  const { rejected } = await response.json() as { rejected: unknown[] }
  if (rejected.length > 0) throw new Error(`Seeded translations were rejected: ${JSON.stringify(rejected)}`)
  const rows = await readProjectedCells(session.jwt, seeded)
  if (rows.filter((row) => row.side === "target" && row.value).length !== seeded.cellIds.length) {
    throw new Error("Seeded translations did not project")
  }
  return rows
}

/** Seed a single `cell.validate` event on a translated cell through POST /events. */
export async function seedCellValidation(
  session: PersistedSession,
  seeded: SeededProject,
  cellId: string,
  editEventId: string,
): Promise<ProjectedCellRow[]> {
  const token = await mintSyncToken(session.jwt, seeded.projectId, seeded.fileId)
  const lane = await readTargetLane(session.jwt, seeded.projectId)
  const events = [{
    id: uuidv7(),
    schemaVersion: OUTBOX_SCHEMA_VERSION,
    kind: "cell.validate",
    projectId: seeded.projectId,
    fileId: seeded.fileId,
    cellId,
    parentId: null,
    author: session.username,
    payload: { editEventId, ...lane },
    clientTs: Date.now(),
  }]
  const response = await postIdempotentJson({
    url: `http://${process.env.VITE_SYNC_WORKER_HOST}/events`,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: { events },
    operation: "seed cell validation",
  })
  const { rejected } = await response.json() as { rejected: unknown[] }
  if (rejected.length > 0) throw new Error(`Seeded validation was rejected: ${JSON.stringify(rejected)}`)
  const rows = await readProjectedCells(session.jwt, seeded)
  const validated = rows.find((row) => row.side === "target" && row.cellId === cellId)?.validated
  if (!validated) throw new Error("Seeded validation did not project")
  return rows
}

/** A reviewer starts from a fully translated, wholly unvalidated Psalm 134 file. */
export async function prepareValidation() {
  const fixture = await prepareEdit()
  const baseline = await seedTargetTranslations(fixture.session, fixture.seeded)
  if (baseline.some((row) => row.validated)) throw new Error("Fixture is not unvalidated")
  return {
    ...fixture,
    contract: {
      // Sign off on the last verse (PSA 23:6), so reaching the first control is not enough.
      cellId: fixture.seeded.cellIds[fixture.seeded.cellIds.length - 1],
      author: fixture.session.username,
      baseline,
    } satisfies ValidationContract,
  }
}

/** A reviewer starts from a fully translated Psalm 134 file with PSA 134:3 already signed off by them. */
export async function prepareRetractValidation() {
  const fixture = await prepareEdit()
  const translated = await seedTargetTranslations(fixture.session, fixture.seeded)
  const cellId = fixture.seeded.cellIds[fixture.seeded.cellIds.length - 1]
  const targetRow = translated.find((row) => row.side === "target" && row.cellId === cellId)
  if (!targetRow) throw new Error("Missing seeded target row for validation retraction")
  const baseline = await seedCellValidation(fixture.session, fixture.seeded, cellId, targetRow.eventId)
  return {
    ...fixture,
    contract: {
      cellId,
      author: fixture.session.username,
      baseline,
    } satisfies ValidationContract,
  }
}

/** A translator starts from a fully translated Psalm 134 file where 2 of 3 verses contain PRACTICE_FIND_TERM. */
export async function prepareFindReplace() {
  const fixture = await prepareEdit()
  const baseline = await seedTargetTranslations(fixture.session, fixture.seeded)
  const matchedCellIds = fixture.seeded.cellIds.filter((cellId) => {
    const row = baseline.find((item) => item.side === "target" && item.cellId === cellId)
    return Boolean(row?.value.includes(PRACTICE_FIND_TERM))
  })
  if (matchedCellIds.length !== 2) {
    throw new Error(`Expected exactly 2 verses matching ${PRACTICE_FIND_TERM}, found ${matchedCellIds.length}`)
  }
  return {
    ...fixture,
    contract: {
      findTerm: PRACTICE_FIND_TERM,
      replaceTerm: `Mwenyezi-${fixture.runId.slice(0, 6)}`,
      matchedCellIds,
      baseline,
    } satisfies FindReplaceContract,
  }
}
