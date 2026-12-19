import { test, expect, orgRoute } from "../../helpers/multi-user"
import { ensureAuthState, injectAdditionalSession, injectSessions } from "../../helpers/auth"
import { AccountSwitcherPage } from "../../helpers/page-objects/AccountSwitcher"
import { seedUser } from "../../helpers/seed"
import {
  jwtFor,
  openSeededProject,
  readSeededFileEvents,
  readProjectedCells,
  readCellHistory,
  seedProjectWithFile,
} from "../../helpers/seed-project"

/**
 * AccountSwitcher dropdown — sidebar username button.
 *
 * The workspace sidebar (and org sidebar) has a button showing the current
 * username with a ChevronsUpDown icon. Clicking it opens a dropdown with:
 *   - Current user entry
 *   - "Preferences" link
 *   - "Add another account…" button
 *
 * This spec navigates to the org home and verifies the account switcher
 * renders and the dropdown opens.
 */
test("account switcher dropdown opens with session info", async ({ alice }) => {
  const seeded = await seedProjectWithFile(await jwtFor("alice"), {
    name: `Preferences modal ${Date.now()}`,
  })
  await openSeededProject(alice, seeded)
  // The AccountSwitcher renders as a button showing the username.
  // Alice is seeded as "alice".
  const switcher = new AccountSwitcherPage(alice)
  await switcher.openMenu("alice")
  const accountBtn = alice.getByRole("button", { name: /Account menu: alice/i })

  // Dropdown opens showing the active account.
  await expect(alice.getByText(/alice/i).first()).toBeVisible({ timeout: 3_000 })

  // "Add another account…" button is visible.
  await expect(
    alice.getByRole("menuitem", { name: /Add another account/i })
  ).toBeVisible({ timeout: 3_000 })

  // Preferences opens over the current app route, so changing a personal
  // setting does not tear down the workspace behind it.
  const preferencesItem = alice.getByRole("menuitem", { name: /Preferences/i })
  await expect(preferencesItem).toBeVisible({ timeout: 3_000 })
  const backgroundUrl = alice.url()
  await preferencesItem.click()
  await expect(alice).toHaveURL(/\/preferences$/)
  const preferencesDialog = alice.getByTestId("preferences-dialog")
  await expect(preferencesDialog).toBeVisible()
  await expect(preferencesDialog.locator("h1").filter({ hasText: "Preferences" })).toBeVisible()

  await preferencesDialog.getByRole("link", { name: /Workspace/i }).click()
  await expect(alice).toHaveURL(/\/preferences\/workspace$/)
  await expect(preferencesDialog.getByRole("heading", { name: "Workspace" })).toBeVisible()

  await preferencesDialog.getByRole("button", { name: "Close" }).click()
  await expect(alice).toHaveURL(backgroundUrl)
  await expect(preferencesDialog).not.toBeVisible()
  await expect(accountBtn).toBeVisible()
})

test("logging out promotes another signed-in account", async ({ alice }) => {
  // Alice is already the active session from the fixture. Merge bob in the
  // same way the working cross-tab spec does — overwriting the envelope
  // while the org page is live can lose the extra account to an in-flight
  // session-store write, so the menu never lists bob.
  const bobSession = await ensureAuthState("bob")
  await alice.goto(orgRoute(alice))
  await injectAdditionalSession(alice, bobSession)

  await new AccountSwitcherPage(alice).logOutCurrentAccount("alice", "bob")

  // handleLogout is async: wait until alice is gone and bob is active. Still on
  // alice's org URL, OrgRouteGate shows not-found (no account switcher) — that
  // flip is the signal the IDB promote finished before we navigate away.
  await expect(alice.getByRole("heading", { name: /Organization not found/i })).toBeVisible({
    timeout: 10_000,
  })

  await alice.goto("/orgs/all")

  await expect(alice.getByRole("button", { name: /Account menu: bob/i })).toBeVisible({
    timeout: 10_000,
  })
})

test("inactive account outbox drains with its own JWT while another account is active", async ({ alice }) => {
  test.setTimeout(120_000)
  const aliceSession = await ensureAuthState("alice")
  const bobSession = await ensureAuthState("bob")
  const seeded = await seedProjectWithFile(aliceSession.jwt, {
    name: `Inactive outbox owner ${Date.now()}`,
  })

  await alice.goto("/orgs/all")
  await injectSessions(alice, [aliceSession, bobSession], "bob")
  await expect(alice.getByRole("button", { name: /Account menu: bob/i })).toBeVisible()

  const eventId = crypto.randomUUID()
  const renamedFile = `alice-inactive-${eventId.slice(0, 8)}.md`
  const delivered = alice.waitForResponse((response) => {
    if (response.request().method() !== "POST" || new URL(response.url()).pathname !== "/events") {
      return false
    }
    try {
      const body = response.request().postDataJSON() as { events?: Array<{ id?: string }> }
      return body.events?.some((event) => event.id === eventId) ?? false
    } catch {
      return false
    }
  }, { timeout: 30_000 })

  await alice.evaluate(async ({ eventId, projectId, fileId, renamedFile }) => {
    const open = indexedDB.open("aquilla-cqrs-outbox", 3)
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains("outbox")) {
        const store = open.result.createObjectStore("outbox", { keyPath: "id" })
        store.createIndex("enqueuedAt", "enqueuedAt", { unique: false })
      }
    }
    await new Promise<void>((resolve, reject) => {
      open.onsuccess = () => resolve()
      open.onerror = () => reject(open.error)
    })
    const db = open.result
    const tx = db.transaction("outbox", "readwrite")
    tx.objectStore("outbox").put({
      id: eventId,
      enqueuedAt: Date.now(),
      attempts: 0,
      lastAttemptAt: null,
      lastError: null,
      status: "pending",
      ownerKey: "alice",
      event: {
        id: eventId,
        schemaVersion: 1,
        kind: "file.rename",
        projectId,
        fileId,
        parentId: null,
        // Deliberately hostile client metadata: the sync-worker must author
        // from Alice's verified token, never this field or active Bob.
        author: "bob",
        payload: { name: renamedFile },
        clientTs: Date.now(),
      },
    })
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, {
    eventId,
    projectId: seeded.projectId,
    fileId: seeded.fileId,
    renamedFile,
  })

  const response = await delivered
  expect(response.ok(), await response.text()).toBe(true)
  await expect.poll(async () => {
    const event = (await readSeededFileEvents(
      aliceSession.jwt,
      seeded.projectId,
      seeded.fileId,
    )).find((candidate) => candidate.id === eventId)
    return event ? { kind: event.kind, author: event.author, payload: event.payload } : null
  }, {
    timeout: 30_000,
    message: "Alice's inactive outbox event should reach the real event log under Alice's identity",
  }).toEqual({
    kind: "file.rename",
    author: "alice",
    payload: { name: renamedFile },
  })
})

test("logout and second-user sign-in survive unavailable private storage", async ({ alice }) => {
  test.setTimeout(120_000)
  const bob = seedUser("bob")

  // Safari Private Browsing exposes OPFS but rejects getDirectory() with this
  // UnknownError. Install the same browser-level constraint before reloading
  // so every app module observes the private-storage behavior.
  await alice.context().addInitScript(() => {
    Object.defineProperty(navigator.storage, "getDirectory", {
      configurable: true,
      value: () => Promise.reject(new DOMException(
        "The operation failed for an unknown transient reason (e.g. out of memory).",
        "UnknownError",
      )),
    })
  })
  await alice.reload()

  const banners = alice.locator('[data-slot="app-banners"]')
  const header = alice.locator('[data-slot="app-shell-header"]')
  await expect(banners.getByText(/Private browsing is restricting/)).toBeVisible()
  await expect(header).toBeVisible()
  const viewport = alice.viewportSize()!
  for (const dark of [false, true]) {
    await alice.evaluate(value => document.documentElement.classList.toggle("dark", value), dark)
    for (const width of [viewport.width, 390]) {
      await alice.setViewportSize({ ...viewport, width })
      await expect.poll(async () => {
        const bar = await banners.boundingBox()
        const toolbar = await header.boundingBox()
        return !!bar && !!toolbar && toolbar.y >= bar.y + bar.height
      }).toBe(true)
      await expect.poll(() => alice.evaluate(() => document.body.scrollHeight)).toBeLessThanOrEqual(viewport.height)
    }
  }
  await alice.setViewportSize(viewport)
  await banners.getByRole("button", { name: "Dismiss" }).focus()
  await alice.keyboard.press("Enter")
  await expect.poll(async () => (await header.boundingBox())?.y).toBe(0)

  await new AccountSwitcherPage(alice).logOutCurrentAccount("alice")
  await expect(alice.getByRole("button", { name: "Log in" })).toBeVisible({ timeout: 30_000 })

  // `orgRoute(alice)` is the org-scoped gate route (`/orgs/:id`) — where a
  // single-org user lands from `/orgs/all` and then logs out. It must show the
  // same signed-out workspace, not the gate's "Organization not found" chrome.
  for (const path of [
    "/orgs/all",
    orgRoute(alice),
    "/projects/private-storage-project",
    "/project/private-storage-project/editor",
  ]) {
    await alice.goto(path)
    await expect(alice.getByText("Sign in to see your workspace")).toBeVisible({ timeout: 30_000 })
    await expect(alice.getByRole("link", { name: "Log in", exact: true })).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(path)}`,
    )
    await expect(alice.locator('[data-slot="app-shell-sidebar-footer"]')).toBeVisible()
    await expect(alice.getByRole("heading", { name: /Organization not found/i })).toHaveCount(0)
  }

  await alice.goto("/orgs/all")
  await alice.getByRole("link", { name: "Log in" }).click()

  await alice.getByLabel("Username or email").fill(bob.username)
  await alice.getByRole("textbox", { name: "Password" }).fill(bob.password)
  await alice.getByRole("button", { name: "Log in" }).click()

  await expect(alice.getByRole("button", { name: /Account menu: bob/i })).toBeVisible({
    timeout: 30_000,
  })
  await expect(alice.getByText(/couldn't safely finish switching accounts/i)).toHaveCount(0)
})

// AQU-2240: token minting may stall across a Firefox network transition.
test("offline edits drain after repeated reconnects with the same author", async ({ alice }) => {
  test.setTimeout(120_000)
  const jwt = await jwtFor("alice")
  const seeded = await seedProjectWithFile(jwt, { name: "Reconnect regression" })
  const workspace = await openSeededProject(alice, seeded)
  const values = ["First offline draft", "Second offline draft", "Final offline draft"]
  for (const value of values) {
    await alice.context().setOffline(true)
    try {
      await workspace.activateTargetCell(0)
      await workspace.replaceActiveTargetText(0, value)
      await workspace.blurEditor()
      await expect(alice.getByRole("button", { name: /changes queued for server sync/ })).toBeVisible()
    } finally { await alice.context().setOffline(false) }
    await expect.poll(async () => {
      const cells = await readProjectedCells(jwt, seeded, "target")
      return cells.find((cell) => cell.cellId === seeded.cellIds[0])?.value
    }, { timeout: 30_000 }).toBe(value)
  }
  const history = await readCellHistory(jwt, seeded, seeded.cellIds[0])
  for (const value of values) {
    const commits = history.filter((event) => event.kind === "target.cell.commit" && (event.payload as { value?: unknown }).value === value)
    expect(commits).toHaveLength(1)
    expect(commits[0].author).toBe("alice")
  }
})

// AQU-2239: the server may accept a connection and never answer.
test("logout clears local access when revocation never responds", async ({ alice }) => {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await alice.route("**/api/v2/auth/logout", async (route) => {
    await held
    await route.abort().catch(() => {})
  })
  try {
    await new AccountSwitcherPage(alice).logOutCurrentAccount("alice")
    await expect(alice.getByRole("button", { name: "Log in", exact: true })).toBeVisible({ timeout: 30_000 })
    await alice.reload()
    await expect(alice.getByText("Sign in to see your workspace")).toBeVisible()
  } finally {
    release()
    await alice.unrouteAll({ behavior: "wait" })
  }
})

// AQU-2372: the account switch remounts project resolution while disconnected.
test("offline account switch recovers the project on reconnect without Retry", async ({ alice }) => {
  const bobSession = await ensureAuthState("bob")
  const seeded = await seedProjectWithFile(bobSession.jwt, { name: "Account reconnect recovery" })
  await alice.goto("/orgs/all")
  await injectAdditionalSession(alice, bobSession)
  // Alice is the seeded platform admin; both accounts can read Bob's project.
  await openSeededProject(alice, seeded)
  await alice.context().setOffline(true)
  // Firefox's emulated offline mode can leave existing connections usable.
  // Explicitly fail project reads as native Work Offline does, so the test
  // actually exercises the unreachable state on every supported browser.
  const projectReads = "**/api/v2/projects/**"
  await alice.route(projectReads, route => route.abort("internetdisconnected"))
  try {
    await new AccountSwitcherPage(alice).openMenu("alice")
    await alice.getByRole("menuitem", { name: /bob/i }).click()
    await expect(alice.getByText("Can't reach the server — your project may still be available.")).toBeVisible()
  } finally {
    await alice.unroute(projectReads)
    await alice.context().setOffline(false)
  }
  // Deliberately no Retry or navigation: the online event must recover it.
  await expect(alice.getByRole("button", { name: "Account menu: bob" })).toBeVisible({ timeout: 30_000 })
  await expect(alice.getByText("Can't reach the server — your project may still be available.")).toHaveCount(0)
  await expect(alice.getByTestId("shell-dock").getByRole("button", { name: seeded.fileName, exact: true })).toBeVisible()
})
