import { test, expect } from "../../helpers/multi-user"
import { Workspace } from "../../helpers/page-objects/Workspace"
import { ensureAuthState } from "../../helpers/auth"
import { bootstrapSharedProject, ROLE } from "../../helpers/frontier-api"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { v4 as uuid } from "uuid"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SAMPLE_MD = path.resolve(__dirname, "../../fixtures/sample.md")

/**
 * AQU-633 (part C fix) — the rose "reason" banner surfaces a validate 403.
 *
 * With allowSelfValidation=false, editing must not auto-validate the
 * contributor's own work, and the toggle is disabled. A validation already
 * queued when the owner changes the rule can still reach the server. Hold
 * that request until the new rule is saved, then check the real rejection,
 * reverted state, retained record and explanatory banner.
 */
test("AQU-633: a self-validate 403 surfaces the reason banner (not a silent revert)", async ({
  alice,
  bob,
}) => {
  test.setTimeout(120_000)
  // ── 1. Alice creates a shared project and adds bob as CONTRIBUTOR(400) ──────
  const aliceSession = await ensureAuthState("alice")
  const projectId = uuid()
  const name = `AQU633 ${Date.now()}`
  await bootstrapSharedProject(aliceSession.jwt, {
    id: projectId,
    name,
    collaboratorUsername: "bob",
    collaboratorRole: ROLE.CONTRIBUTOR,
  })

  // Alice imports the file (skip the "Set translation direction" gate for
  // server-created projects, per the cross-user-validate spec).
  await alice.goto(`/project/${projectId}/editor`)
  await alice.evaluate(
    (id) => localStorage.setItem(`aquilla.importDirectionSkipped.${id}`, "true"),
    projectId,
  )
  const aliceWs = new Workspace(alice)
  await aliceWs.importFile(SAMPLE_MD)
  await aliceWs.openFileBySubstring("sample")
  await aliceWs.waitForEditor()
  const fileId = alice.url().match(/\/file\/([^/?#]+)/)?.[1]
  expect(fileId, "imported file id should be present in the editor URL").toBeTruthy()

  // ── 2. Alice (owner) turns OFF allow-self-validation and saves ──────────────
  await alice.goto(`/project/${projectId}/settings/validation`)
  // Base UI Switch: #allow-self-validation is the hidden <input>; the visible,
  // clickable control is the sibling role="switch" carrying aria-checked.
  const selfSwitch = alice.getByRole("switch").first()
  await expect(selfSwitch).toBeVisible({ timeout: 10_000 })
  // AQU-2262: no Save bar; the switch saves as it is flipped.
  async function setSelfValidation(allowed: boolean) {
    if ((await selfSwitch.getAttribute("aria-checked")) === String(allowed)) return
    const savePatch = alice.waitForResponse(
      (r) =>
        /\/api\/v2\/projects\/[^/]+\/settings/.test(r.url()) &&
        (r.request().method() === "PATCH" || r.request().method() === "PUT"),
      { timeout: 15_000 },
    )
    await selfSwitch.click()
    const patchResp = await savePatch
    expect(patchResp.status(), "settings PATCH should persist").toBeLessThan(300)
    await expect(selfSwitch).toHaveAttribute("aria-checked", String(allowed))
  }
  await setSelfValidation(false)

  // ── 3. Bob edits while self-validation is disabled ─────────────────────────
  // Navigate directly to the imported file and let Workspace's editor and
  // target-commit response waits provide the readiness boundaries. This avoids
  // `networkidle` and elapsed-time guesses on slower machines.
  await bob.goto(`/project/${projectId}/editor/file/${fileId}`)
  const bobWs = new Workspace(bob)
  await bobWs.waitForEditor()
  const translation = "Bob’s translation of cell zero"
  await bobWs.editCell(0, translation)

  // The edit itself must remain unvalidated. The focused unit test covers the
  // negative emit decision; this assertion verifies the corresponding UI state.
  const bobToggle = bobWs.validationToggle(0)
  await bobWs.cellRow(0).hover()
  await expect(bobToggle).toHaveAttribute("aria-pressed", "false")
  await expect(bobToggle).toBeDisabled()

  // Enable the action before queuing it. The editor correctly blocks it
  // once it knows about the restriction.
  await setSelfValidation(true)
  await bob.reload()
  await bobWs.waitForEditor()
  await bobWs.cellRow(0).hover()
  await expect(bobToggle).toBeEnabled()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  await bob.route(/\/events$/, async route => {
    if (route.request().postData()?.includes("cell.validate")) await gate
    await route.continue()
  })
  const sending = bob.waitForRequest(r =>
    r.url().endsWith("/events") && r.method() === "POST" &&
    (r.postData()?.includes("cell.validate") ?? false),
  )
  let validation
  try {
    const [request] = await Promise.all([sending, bobToggle.click()])
    validation = request
    await setSelfValidation(false)
  } finally {
    release()
  }
  const resp = await validation.response()
  if (!resp) throw new Error("The queued validation did not reach the server")
  const body = await resp.json()
  console.log(`[AQU-633] explicit validate → POST /events ${resp.status()}:`, JSON.stringify(body))

  // Wire-level: the server rejected the self-validate with the expected reason.
  expect(body.rejected?.length ?? 0, "server should reject the self-validate").toBeGreaterThan(0)
  expect(body.rejected[0].status).toBe(403)
  expect(body.rejected[0].reason).toMatch(/self-validation is not allowed/i)

  // ── 5. The cell does NOT stay validated (flip-then-revert) ──────────────────
  await bobWs.cellRow(0).hover()
  await expect(bobToggle).toHaveAttribute("aria-pressed", "false", { timeout: 15_000 })

  // ── 6. THE FIX (C): the rose banner surfaces the reason, not a silent revert ─
  // Copy lives in forbidden-copy.ts (past tense — SUB-8): "1 change wasn't
  // saved — validating your own translation wasn't allowed …"
  const banner = bob.getByText(/wasn't saved|weren't saved/i)
  await expect(banner).toBeVisible({ timeout: 15_000 })
  await expect(banner).toContainText(/validating your own translation wasn't allowed/i)
  expect(await bobWs.readTargetText(0)).toBe(translation)
  const retained = await bob.evaluate(id => new Promise((resolve, reject) => {
    const open = indexedDB.open("aquilla-cqrs-outbox")
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      const row = db.transaction("outbox").objectStore("outbox").get(id)
      row.onsuccess = () => resolve(row.result)
      row.onerror = () => reject(row.error)
      db.close()
    }
  }), body.rejected[0].id)
  expect(retained).toMatchObject({ status: "failed", lastError: { status: 403 }, event: { kind: "cell.validate" } })
})
