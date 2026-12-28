import { type Page, expect } from "@playwright/test"
export class AgentConnectionPage {
  private readonly page: Page
  constructor(page: Page) { this.page = page }
  async review(url: string) {
    await this.page.goto(url)
    await this.page.getByRole("button", { name: "Review request" }).click()
    await expect(this.page.getByText("Agent name: E2E agent", { exact: true })).toBeVisible({ timeout: 30_000 })
  }
  async chooseProject(name: string) {
    await this.page.getByRole("combobox", { name: "Project" }).click()
    await this.page.getByRole("option", { name, exact: true }).click()
  }
  async authorize(code: string) {
    await this.page.getByRole("checkbox", { name: `I started this request and the code ${code} matches the code shown by my agent.` }).check()
    await this.page.getByRole("button", { name: "Authorize agent", exact: true }).click()
    await expect(this.page.getByRole("status")).toContainText("Access approved")
  }
  /** From the approved page: open API tokens and take the approval back. */
  async revokeUncollected(agentName: string, screenshotPath: string) {
    await this.page.locator('a[href*="/preferences/api-tokens"]').click()
    await expect(this.page.getByText("Approved, not collected yet", { exact: true })).toBeVisible({ timeout: 30_000 })
    const row = this.page.getByRole("listitem").filter({ hasText: agentName })
    await this.page.screenshot({ path: screenshotPath, fullPage: true })
    await row.getByRole("button", { name: "Revoke", exact: true }).click()
    await this.page.getByRole("button", { name: "Revoke connection", exact: true }).click()
    await expect(this.page.getByText("Approved, not collected yet", { exact: true })).toBeHidden()
  }
  async reviewOAuth(url: string) {
    await this.page.goto(url)
    await expect(this.page.getByRole("checkbox", { name: "All current organizations", exact: true })).toBeVisible({ timeout: 30_000 })
  }
  async chooseAllCurrentOrganizations() {
    await this.page.getByRole("checkbox", { name: "All current organizations", exact: true }).check()
  }
  async excludeOrganization(name: string) {
    await this.page.getByRole("checkbox", { name, exact: true }).uncheck()
  }
  async allowOAuth() {
    const decision = this.page.waitForResponse(response =>
      response.url().includes("/api/v2/mcp-oauth/decision") && response.request().method() === "POST")
    await this.page.getByRole("button", { name: "Allow access", exact: true }).click()
    expect((await decision).status()).toBe(200)
  }

}
