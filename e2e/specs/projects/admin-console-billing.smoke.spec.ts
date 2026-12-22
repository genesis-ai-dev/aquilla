import {
  jwtFor,
  openSeededProject,
  readProjectedCells,
  seedProjectWithFile,
} from "../../helpers/seed-project"
import { seedUser } from "../../helpers/seed"
import { createHmac } from "node:crypto"
import {
  capturedEmailFiles,
  capturedEmailTexts,
} from "../../helpers/captured-email"
import { BillingSettingsPage } from "../../helpers/page-objects/BillingSettings"
import { test, expect } from "../../helpers/multi-user"

// Independent Node implementation: don't import Worker-only types into the SPA build.
const totp = async (secret: string, step: number) => {
  const bits = [...secret]
    .map((c) =>
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
        .indexOf(c)
        .toString(2)
        .padStart(5, "0"),
    )
    .join("")
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const digest = createHmac("sha1", key).update(counter).digest()
  return String(
    (digest.readUInt32BE(digest[19] & 15) & 0x7fffffff) % 1000000,
  ).padStart(6, "0")
}

/**
 * Admin console → Platform → Billing.
 *
 * Does not complete Stripe Checkout or mutate a live catalog. It asserts a
 * platform admin can open the Billing sub-tab and see the Field Plan catalog
 * plus the org metering table.
 */
test("admin platform billing shows Field Plan catalog", async ({ alice }) => {
  await alice.goto("/admin")
  await expect(
    alice.getByText(/Orgs|Users|Active projects/i).first(),
  ).toBeVisible({ timeout: 10_000 })

  await alice.getByRole("tab", { name: /^Platform$/i }).click()
  await alice.getByRole("tab", { name: /^Billing$/i }).click()
  await expect(alice.getByTestId("admin-billing")).toBeVisible({
    timeout: 10_000,
  })
  await expect(
    alice.getByRole("heading", { name: /Plan catalog/i }),
  ).toBeVisible()
  await expect(alice.getByTestId("save-field-plan")).toBeVisible()
  await expect(alice.getByTestId("admin-billing-orgs")).toBeVisible()
})

test("admin weekly capacity persists and reaches the owning organization billing view", async ({
  alice,
}) => {
  const billing = new BillingSettingsPage(alice)
  await billing.setWeeklyAllowance(alice.orgId, 1000)
  await alice.reload()
  // The tab, sub-tab and search live in the URL, so the reload reopens this row.
  await expect(alice.getByLabel("Search name, owner or org id…")).toHaveValue(
    String(alice.orgId),
  )
  await expect(
    alice.getByTestId(`weekly-allowance-${alice.orgId}`),
  ).toHaveValue("1000")
  await billing.openWorkspace(alice.orgId)
  await expect(alice.getByTestId("ai-meter")).toContainText("0%")
  await expect(alice.getByTestId("billing-workspace")).toContainText(
    "covered access",
  )
})

test("admin authenticator enrollment keeps email until activation and supports recovery removal", async ({
  alice,
}) => {
  await alice.goto("/admin?tab=platform&platform=security")
  await alice
    .getByRole("button", { name: "Verify and set up authenticator" })
    .click()
  const oldMail = new Set(await capturedEmailFiles())
  await alice.getByRole("button", { name: "Email me a code" }).click()
  // Miniflare captures email locally; exercise the real delivery path. The
  // mail folder may not exist until this email lands, so the poll reads
  // through the helper, which treats a missing folder or file as "no mail yet".
  let emailCode = ""
  await expect
    .poll(
      async () => {
        for (const text of await capturedEmailTexts(oldMail)) {
          const match = text.match(
            /Your Aquilla admin console access code is (\d{6})\./,
          )
          if (match) emailCode = match[1]
        }
        return emailCode
      },
      { message: "admin verification email with a 6-digit code" },
    )
    .not.toBe("")
  await alice.getByLabel("Verification code", { exact: true }).fill(emailCode)
  const seed = alice.locator("section.ph-no-capture code")
  await expect(seed).toBeVisible()
  await alice
    .getByLabel("Authenticator code", { exact: true })
    .fill(
      await totp((await seed.textContent())!, Math.floor(Date.now() / 30000)),
    )
  await alice.getByRole("button", { name: "Confirm authenticator" }).click()
  const recovery = alice.locator("section.ph-no-capture pre")
  await expect(recovery).toBeVisible()
  const recoveryCodes = (await recovery.textContent())!.split("\n")
  const recoveryCode = recoveryCodes[0]
  await expect(
    alice.getByRole("button", { name: "Enable authenticator app" }),
  ).toBeDisabled()
  await alice.getByLabel("I have saved my recovery codes").check()
  await alice.getByRole("button", { name: "Enable authenticator app" }).click()
  // Activation invalidates the email elevation, even on the local dev stack.
  await expect(
    alice.getByRole("heading", { name: "Admin verification required" }),
  ).toBeVisible()
  await expect(
    alice.getByRole("button", { name: "Email me a code" }),
  ).toHaveCount(0)
  await alice.getByRole("button", { name: "Use a recovery code" }).click()
  await alice.getByLabel("Recovery code", { exact: true }).fill(recoveryCode)
  await alice.getByRole("button", { name: "Verify recovery code" }).click()
  await expect(
    alice.getByText("Authenticator app is on", { exact: true }),
  ).toBeVisible()
  await expect(
    alice.getByLabel("Authenticator code", { exact: true }),
  ).toHaveCount(0)
  await alice
    .getByRole("button", { name: "Turn off authenticator app", exact: true })
    .click()
  await expect(alice.getByRole("alert")).toContainText(
    "Make sure you can receive email",
  )
  await expect(alice.locator('[data-slot="input-otp-slot"]')).toHaveCount(6)
  await alice.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(
    alice.getByText("Authenticator app is on", { exact: true }),
  ).toBeVisible()
  await alice
    .getByRole("button", { name: "Turn off authenticator app", exact: true })
    .click()
  await alice.getByRole("button", { name: "Use a recovery code" }).click()
  await alice
    .getByLabel("Recovery code", { exact: true })
    .fill(recoveryCodes[1])
  await alice
    .getByRole("button", { name: "Turn off and use email codes" })
    .click()
  await expect(
    alice.getByRole("button", { name: "Verify and set up authenticator" }),
  ).toBeVisible()
})

test("Verify to sync approves the existing authenticator and delivers the held edit and validation", async ({
  alice,
}) => {
  const jwt = await jwtFor("alice")
  const seeded = await seedProjectWithFile(jwt, { name: "Admin verification" })
  const identity = process.env.VITE_FRONTIER_BASE ?? "http://127.0.0.1:8787"
  const headers = { Authorization: `Bearer ${jwt}` }
  const security = async (path: string, data: object) => {
    const r = await alice.request.post(
      `${identity}/api/v2/auth/security/${path}`,
      { headers, data },
    )
    expect(r.ok(), await r.text()).toBe(true)
    return r.json()
  }
  await security("password-proof", { password: seedUser("alice").password })
  const { secret, generation } = await security("setup", {})
  const step = Math.floor(Date.now() / 30000)
  await security("confirm", { generation, code: await totp(secret, step - 1) })
  await security("complete", { generation, savedRecoveryCodes: true })

  // Local Workers waive platform elevation before first enrollment. Emulate
  // the hosted read-only mint until the Worker confirms the real approval.
  await alice.route("**/api/v2/sync-token", async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    const status = await alice.request.get(`${identity}/api/v2/admin/totp`, {
      headers,
    })
    if (res.ok() && !(await status.json()).accountLinked) {
      await route.fulfill({
        response: res,
        json: {
          ...body,
          role: { level: 100, name: "viewer", source: "platform" },
        },
      })
    } else await route.fulfill({ response: res })
  })
  const ws = await openSeededProject(alice, seeded)
  const value = "Queued admin translation"
  await ws.activateTargetCell(0)
  await alice.keyboard.type(value)
  await ws.blurEditor()
  await expect(
    alice.getByText("Waiting for admin verification", { exact: true }).first(),
  ).toBeVisible()
  expect(
    (await readProjectedCells(jwt, seeded, "target")).some(
      (c) => c.value === value,
    ),
  ).toBe(false)
  await alice.getByRole("button", { name: "Verify to sync" }).first().click()
  const oldMail = new Set(await capturedEmailFiles())
  await alice.getByRole("button", { name: "Email me a code" }).click()
  let emailCode = ""
  await expect
    .poll(async () => {
      for (const mail of await capturedEmailTexts(oldMail)) {
        const match = mail.match(
          /Your Aquilla admin console access code is (\d{6})\./,
        )
        if (match) emailCode = match[1]
      }
      return emailCode
    })
    .not.toBe("")
  await alice.getByLabel("Verification code", { exact: true }).fill(emailCode)
  await expect(
    alice.getByText("Enter the 6-digit code from your account authenticator."),
  ).toBeVisible()
  await alice
    .getByLabel("Verification code", { exact: true })
    .fill(await totp(secret, Math.floor(Date.now() / 30000)))
  await expect
    .poll(
      async () =>
        (await readProjectedCells(jwt, seeded, "target")).find(
          (c) => c.cellId === seeded.cellIds[0],
        ),
      { timeout: 30000 },
    )
    .toMatchObject({ value, validated: true })
  await expect(
    alice.getByRole("button", { name: "Verify to sync" }),
  ).toHaveCount(0)
})