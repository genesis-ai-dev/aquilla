import { type Page, type Locator, expect } from "@playwright/test"

/**
 * Page object for the project settings route ("/project/:id/settings").
 *
 * Settings is a two-level index → group → sections drill-down
 * (`ProjectSettings.tsx`'s `SETTINGS_GROUPS`, `/settings/<groupId>`). The
 * Languages section (`LanguagesSection.tsx`, `id="section-languages"`,
 * AQU-538 slice 2) lives in the "General" group alongside Project info /
 * Bible data / User.
 */
export class ProjectSettings {
  private readonly page: Page

  constructor(page: Page) {
    this.page = page
  }

  async publishBible(projectId: string, name: string): Promise<URL> {
    const page = this.page
    await page.goto("/project/" + projectId + "/settings/experimental")
    const toggle = page.getByRole("switch", { name: /Public Bible links/ })
    await expect(toggle).toBeVisible({ timeout: 30000 })
    await toggle.click()
    await expect(page.getByRole("radio", { name: "Entire Bible" })).toBeChecked()
    // The journey publishes text nobody has approved.
    await page.getByRole("checkbox", { name: "Approved verses only" }).uncheck()
    await page.getByLabel("Bible name", { exact: true }).fill(name)
    await page.getByRole("button", { name: "Publish", exact: true }).click()
    const link = page.getByLabel("Seed Bible link for " + name)
    await expect(link).toBeVisible()
    return new URL(await link.inputValue())
  }

  /**
   * Navigate from the open workspace ("/project/:id/editor") into Settings →
   * General, where the Languages section renders. Mirrors the header Settings
   * cog flow already exercised by `workspace-settings-navigate.smoke.spec.ts`.
   */
  async openSettings(): Promise<void> {
    const settingsBtn = this.page.getByRole("button", { name: /^Settings$/i })
    await expect(settingsBtn).toBeVisible({ timeout: 10_000 })
    await settingsBtn.click()
    await this.page.waitForURL(/\/project\/[^/]+\/settings/, { timeout: 10_000 })

    // Lands on the settings index — drill into "General", which holds Languages.
    // A deep-link to /settings/general already has the section. Wait for
    // whichever state hydrates; do not reload in a loop (that never lets the
    // index finish rendering under shard load).
    // NavRow accessible name is "General {projectName}" (title + hint).
    const generalLink = this.page.getByRole("link", { name: /^General\b/ })
    const section = this.page.locator("#section-languages")
    await expect(generalLink.or(section).first()).toBeVisible({ timeout: 15_000 })
    if (!(await section.isVisible())) {
      await generalLink.click()
    }
    await expect(section).toBeVisible({ timeout: 10_000 })
  }

  /**
   * A language's own row in the Languages table. Only those rows carry
   * `lane-identity-row-<id>`; the table also holds a header row and the
   * "Delivers" help line (AQU-2260), whose sentence contains short tags
   * such as "es", so a text filter over every row matches two elements.
   */
  private laneRow(tag: string): Locator {
    return this.page
      .getByTestId("target-lanes-list")
      .locator("[data-testid^='lane-identity-row-']")
      .filter({ hasText: tag })
  }

  async enableTimelineTracks(projectId: string): Promise<void> {
    await this.page.goto(`/project/${projectId}/settings/audio-media`)
    const setting = this.page.getByTestId("settings-allow-track-editing")
    await expect(setting).toBeVisible({ timeout: 10_000 })
    // AQU-2214: the box now reads ON while the project follows the default, so
    // this helper pins an EXPLICIT project-level yes rather than flipping the
    // switch. It stays in the specs that need track editing because an
    // explicit choice is what they are actually asserting against, and because
    // an org that turns the default off must not silently disarm them.
    // AQU-1768: a project follows the organization's default until it sets its
    // own, and the box stays locked to the organization's value until then.
    // AQU-2262: there is no Save bar; each pick saves as it is made.
    const source = this.page.getByTestId("allow-track-editing-source")
    if (!/Set for this project/.test((await source.textContent()) ?? "")) {
      const pinned = this.settingsSave()
      await source.click()
      await this.page.getByRole("option", { name: "Set for this project" }).click()
      expect((await pinned).ok(), "pinning track editing to this project should save").toBe(true)
    }
    await expect(setting).toBeEnabled()
    if (!(await setting.isChecked())) {
      const ticked = this.settingsSave()
      await setting.click()
      expect((await ticked).ok(), "ticking track editing should save").toBe(true)
    }
    await expect(setting).toBeChecked()
  }

  /** The next write of the project's settings (AQU-2262: settings save as they change). */
  private settingsSave() {
    return this.page.waitForResponse(
      (r) => /\/api\/v2\/projects\/[^/]+\/settings/.test(r.url())
        && (r.request().method() === "PATCH" || r.request().method() === "PUT"),
      { timeout: 15_000 },
    )
  }

  /** Add a target lane via the Languages section's "Add language lane" form. */
  async addTargetLanguage(tag: string): Promise<void> {
    const open = this.page.getByTestId("add-lane-open")
    if (await open.isVisible()) await open.click()
    const input = this.page.getByTestId("add-target-lang-input")
    await expect(input).toBeVisible({ timeout: 10_000 })
    await input.fill(tag)
    await this.page.getByTestId("add-target-lang-btn").click()
    await expect(this.laneRow(tag)).toBeVisible({ timeout: 10_000 })
  }

  /** Remove a target lane (click the row's trash icon, then confirm). */
  async removeTargetLanguage(tag: string): Promise<void> {
    await this.page.getByTestId(`remove-lane-${tag}`).click()
    await this.page.getByRole("button", { name: /^Confirm remove$/i }).click()
    await expect(this.laneRow(tag)).not.toBeVisible({ timeout: 10_000 })
  }

  /** Navigate back to the project's workspace editor. */
  async backToEditor(): Promise<void> {
    const editorBtn = this.page.getByRole("button", { name: /^Editor$/i })
    if (await editorBtn.isVisible()) {
      await editorBtn.click()
    } else {
      const current = new URL(this.page.url())
      const returnTo = current.searchParams.get("return")
      await this.page.goto(returnTo || `/project/${this.projectIdFromCurrentUrl()}/editor`)
    }
    await this.page.waitForURL(/\/project\/[^/]+\/editor(?:\/file\/[^/]+)?(?:\?|$)/, { timeout: 10_000 })
  }

  /** Project id from `/project/:id/...` or `/projects/:id`. */
  projectIdFromCurrentUrl(): string {
    const match = this.page.url().match(/\/project(?:s)?\/([^/?#]+)/)
    if (!match?.[1]) throw new Error(`No project id in ${this.page.url()}`)
    return match[1]
  }

  /** Open Settings → Members (`/project/:id/settings/members`). */
  async openMembers(projectId: string): Promise<void> {
    await this.page.goto(`/project/${projectId}/settings/members`)
    await expect(this.page.getByTestId("settings-members-section")).toBeVisible({ timeout: 10_000 })
    await expect(this.page.getByRole("button", { name: /^Add a member$/i })).toBeVisible({ timeout: 10_000 })
  }

  /** Open the Add a member dialog (members + invite-link tabs). */
  async openAddMemberDialog(projectId: string): Promise<Locator> {
    await this.openMembers(projectId)
    await this.page.getByRole("button", { name: /^Add a member$/i }).click()
    // AQU-1352 §3.9: the header names the scope ("Add people to Org › Project")
    // once it has loaded, and reads "Add a member" until then.
    const dialog = this.page.getByRole("dialog", { name: /Add a member|Add people to/i })
    await expect(dialog).toBeVisible({ timeout: 5_000 })
    return dialog
  }

  /** Open Add a member → Invite link (replacement for the old Share panel). */
  async openInviteLinkTab(projectId: string): Promise<Locator> {
    const dialog = await this.openAddMemberDialog(projectId)
    await dialog.getByRole("tab", { name: /^Invite link$/i }).click()
    return dialog
  }

  /**
   * Open Settings as the route-modal over the project overview
   * ("/projects/:id" → settings cog). The overview stays mounted underneath
   * (App.tsx `backgroundLocation`) — the situation AQU-1103's live-flag
   * contract is about: a device-local toggle flipped here must reach the
   * overview without a reload.
   */
  async openFromOverview(): Promise<Locator> {
    await this.page.getByTestId("overview-project-settings").click()
    const dialog = this.page.getByTestId("project-settings-dialog")
    await expect(dialog).toBeVisible({ timeout: 10_000 })
    return dialog
  }

  /**
   * Settings index → Experimental → "Show Autopilot controls" ON. Asserts the
   * AQU-1103 default on the way: the device-local flag is OFF until someone
   * opts in here. Same DOM on the full page and in the modal.
   */
  async enableAutopilotControls(): Promise<void> {
    await this.page.getByRole("link", { name: /^Experimental\b/ }).click()
    const flagSwitch = this.page.getByRole("switch", { name: "Show Autopilot controls" })
    await expect(flagSwitch).toBeVisible({ timeout: 10_000 })
    await expect(flagSwitch).not.toBeChecked()
    await flagSwitch.click()
    await expect(flagSwitch).toBeChecked()
  }

  /**
   * Settings index → Experimental → "Try Autopilot" ON, from any settings
   * page of the project. Since AQU-1246 the opt-in is project-wide and stored
   * on the server, and a project that has not opted in shows no Autopilot
   * surface anywhere, so this waits for the settings write before returning.
   */
  async optInToAutopilot(): Promise<void> {
    await this.page.goto(`/project/${this.projectIdFromCurrentUrl()}/settings`)
    await this.page.getByRole("link", { name: /^Experimental\b/ }).click()
    const optIn = this.page.getByRole("switch", { name: "Try Autopilot" })
    await expect(optIn).toBeVisible({ timeout: 10_000 })
    await expect(optIn).not.toBeChecked()
    const saved = this.settingsSave()
    await optIn.click()
    expect((await saved).ok(), "opting the project into Autopilot should save").toBe(true)
    await expect(optIn).toBeChecked()
  }

  /** Dismiss the settings modal; the background route comes back via history. */
  async closeDialog(): Promise<void> {
    await this.page.keyboard.press("Escape")
    await expect(this.page.getByTestId("project-settings-dialog")).toBeHidden({ timeout: 10_000 })
  }
}
