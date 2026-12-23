import { formatDateTime } from '@/lib/i18n/format'
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { Link, MemoryRouter, Route, Routes } from "react-router-dom"
import { OrgProvider } from "@/context/OrgContext"
import { OrgSettingsBilling } from "./OrgSettingsBilling"
import { getOrgBilling, getBillingOffers } from "@/lib/sync/billing"
import { getBillingWorkspace, startWorkspaceBillingPortal, type BillingWorkspace } from "@/lib/sync/billing-workspace"
import { billingOfferLabels } from "../../../db/shared/billing-offers"
import type { OrgBilling } from "@/lib/sync/billing"

vi.mock("@/pages/settings/OrgSettingsShell", () => ({
  OrgSettingsShell: ({ children }: { children: React.ReactNode }) => children,
}))
// AQU-1277: OrgSidebar's useOrgSettings fetches /api/v2/orgs/:id/settings.
// fetchOrgSettings swallows its own failures and returns null, so unmocked it
// silently hit production identity while the tests still passed. null is what
// these tests already observed, so behaviour here is unchanged.
// AQU-1277: OrgProvider loads the project directory via
// fetchAccessibleProjectsResult, which catches its own network errors. Unmocked
// it reached production identity for real while the tests stayed green.
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  fetchAccessibleProjectsResult: vi.fn(async () => ({ ok: true as const, projects: [] })),
}))

vi.mock("@/lib/sync/org-settings", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/org-settings")>()),
  fetchOrgSettings: vi.fn(async () => null),
}))

vi.mock("@/components/AccountSwitcher", () => ({ AccountSwitcher: () => null }))
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "jwt", username: "wendi", createdAt: "x" }, loading: false }),
}))
vi.mock("@/lib/frontier/orgs", () => ({
  listMyOrgs: vi.fn(async () => [{ id: 1, name: "Come and See", role: { level: 700, name: "owner" } }, { id: 2, name: "Other workspace", role: { level: 700, name: "owner" } }]),
  renameOrg: vi.fn(async () => {}),
}))
vi.mock("@/lib/sync/billing", () => ({
  getOrgBilling: vi.fn(),
  getBillingOffers: vi.fn(),
  startBillingCheckout: vi.fn(),
  startBillingPortal: vi.fn(),
}))

// AQU-1357: partial mock — see src/lib/sync/cloud-projects-mock-guard.test.ts.
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  fetchAccessibleProjectsResult: vi.fn(async () => ({ ok: true, projects: [] })),
}))

vi.mock("@/lib/sync/billing-workspace", () => ({
  getBillingWorkspace: vi.fn(),
  startWorkspaceBillingPortal: vi.fn(),
}))

const mockGet = vi.mocked(getOrgBilling)
const emptyWorkspace: BillingWorkspace = { orgId: 1, name: "Come and See", scope: null,
  eligibility: { reason: "scope_unconfirmed", offers: [] }, entitlement: null,
  usagePercent: null, checkoutEnabled: false }
function paidWorkspace(offer: keyof typeof billingOfferLabels, orgId = 1): BillingWorkspace {
  return { ...emptyWorkspace, orgId, scope: offer.startsWith('team') ? 'team' : 'personal',
    eligibility: { reason: 'already_subscribed', offers: [] },
    entitlement: { offer, scope: offer.startsWith('team') ? 'team' : 'personal', billingInterval: 'year',
      priceVersion: 'baseline', entitlementVersion: '2026-09-weekly',
      usagePeriodStart: '2026-09-11T12:00:00.000Z', usagePeriodEnd: '2026-09-18T12:00:00.000Z' } }
}

const unpaid: OrgBilling = {
  plan: "explore",
  status: "none",
  periodStart: null,
  periodEnd: null,
  wordsUsed: 1200,
  trailingYearWords: 1200,
  addonPacks: 0,
  includedWords: 10_000,
  allowanceWords: 10_000,
  remainingWords: 8_800,
  hardCapWords: null,
  talkToUs: false,
  creditsUsed: 12,
  allowanceCredits: 100,
  remainingCredits: 88,
  includedCredits: 100,
  wordsPerCredit: 100,
  canSubscribe: true,
  canBuyAddon: false,
  canManage: false,
  checkoutEnabled: false,
  stripeConfigured: true,
  fieldPlan: {
    name: "Field Plan",
    intervalDays: 28,
    priceCents: 50_000,
    includedWords: 100_000,
    addonWords: 100_000,
    addonPriceCents: 20_000,
    talkToUsWordsPerYear: 25_000_000,
    wordsPerCredit: 100,
    exploreCreditsPerCycle: 100,
    fieldCreditsPerCycle: 1_000,
    addonCredits: 1_000,
    enterpriseCreditsPerLanguagePerYear: 10_000,
  },
}

beforeEach(() => {
  localStorage.clear()
  mockGet.mockReset()
  vi.mocked(getBillingWorkspace).mockReset()
  vi.mocked(getBillingWorkspace).mockResolvedValue(emptyWorkspace)
  vi.mocked(getBillingOffers).mockResolvedValue({ available: false, priceVersion: null,
    entitlementVersion: null, usageInterval: "week", checkoutEnabled: false, offers: [] })
})
afterEach(() => vi.clearAllMocks())

function renderBilling(path = "/orgs/1/settings/billing") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <OrgProvider>
        <Link to="/orgs/2/settings/billing">Switch workspace</Link>
        <Routes>
          <Route path="/orgs/:orgId/settings/billing" element={<OrgSettingsBilling />} />
        </Routes>
      </OrgProvider>
    </MemoryRouter>,
  )
}

describe("OrgSettingsBilling", () => {
  it.each(Object.entries(billingOfferLabels))('shows the recorded %s plan without legacy usage or prices', async (offer, label) => {
    vi.mocked(getBillingWorkspace).mockResolvedValue(paidWorkspace(offer as keyof typeof billingOfferLabels))
    renderBilling()
    expect(await screen.findByTestId('billing-plan')).toHaveTextContent(label)
    expect(screen.getByText('Billed annually.')).toBeVisible()
    expect(screen.getByText('Your workspace’s plan, billing, and AI usage.')).toBeVisible()
    expect(document.body.textContent).not.toMatch(/agent credits|Explore \/ Field/)
    expect(screen.getByTestId('billing-usage')).toHaveTextContent('every seven days from your plan’s activation')
    expect(screen.getByTestId('billing-usage')).not.toHaveTextContent('rolling seven-day')
    expect(screen.queryByTestId('manage-billing')).toBeNull()
    expect(mockGet).not.toHaveBeenCalled()
    expect(getBillingWorkspace).toHaveBeenCalledTimes(1)
  })
  it('shows an unavailable state instead of claiming Free or insufficient permissions', async () => {
    vi.mocked(getBillingWorkspace).mockRejectedValueOnce(new Error('offline'))
    renderBilling()
    expect(await screen.findByRole('alert')).toHaveTextContent('Billing details are unavailable. Try again; your access stays unchanged.')
    expect(screen.queryByTestId('billing-plan')).toBeNull()
    expect(mockGet).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Retry billing' }))
    mockGet.mockResolvedValue(unpaid)
    expect(await screen.findByTestId('billing-plan')).toHaveTextContent('Free')
    // A retry that succeeds must clear the failure, not leave it beside the plan.
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('discards an older workspace response after navigation', async () => {
    let resolve!: (workspace: BillingWorkspace) => void
    vi.mocked(getBillingWorkspace).mockImplementationOnce(() => new Promise(r => { resolve = r }))
      .mockResolvedValueOnce(paidWorkspace('team', 2))
    renderBilling()
    await waitFor(() => expect(getBillingWorkspace).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('link', { name: 'Switch workspace' }))
    expect(await screen.findByTestId('billing-plan')).toHaveTextContent('Team')
    expect(screen.getByText('Billed annually.')).toBeVisible()
    // The stale workspace bills monthly; applying it would change the description.
    const stale = paidWorkspace('team')
    stale.entitlement!.billingInterval = 'month'
    await act(async () => { resolve(stale) })
    expect(screen.getByTestId('billing-plan')).toHaveTextContent('Team')
    expect(screen.getByText('Billed annually.')).toBeVisible()
    expect(screen.queryByText('Billed monthly.')).toBeNull()
    expect(mockGet).not.toHaveBeenCalled()
  })

  it("shows the current Free plan and safe new-plan comparison", async () => {
    mockGet.mockResolvedValueOnce(unpaid)
    renderBilling()
    expect(await screen.findByTestId("billing-plan")).toHaveTextContent("Free")
    expect(await screen.findByRole("link", { name: "Discuss your rollout" })).toBeDefined()
    expect(screen.queryByTestId("subscribe-field-plan")).toBeNull()
    expect(screen.getByTestId("billing-usage").textContent).toMatch(/rolling seven-day/)
    expect(screen.getByRole("link", { name: "Check covered access" }).getAttribute("href")).toContain("ETEN%20affiliate")
    expect(screen.queryByText(/4 weeks|4-week|\$500|\$200/)).toBeNull()
  })

  // The notice is stored as a catalog key and translated at render (AQU-1401),
  // so a dropped t() would show the raw key to someone back from Stripe.
  it.each([
    ["success", "Checkout completed. Your plan updates after payment is confirmed."],
    ["cancel", "Checkout canceled."],
    ["rehearsal", "Test checkout returned. Refresh billing to check payment confirmation."],
  ])("announces a %s checkout return in catalog copy, not a message key", async (checkout, notice) => {
    mockGet.mockResolvedValueOnce(unpaid)
    renderBilling(`/orgs/1/settings/billing?checkout=${checkout}`)
    expect(await screen.findByText(notice)).toBeVisible()
    expect(document.body.textContent).not.toContain("billing.checkout.")
  })

  it("shows portal but no unavailable add-on purchases on an active Field Plan", async () => {
    mockGet.mockResolvedValueOnce({
      ...unpaid,
      plan: "field",
      status: "active",
      wordsUsed: 80_000,
      allowanceWords: 100_000,
      remainingWords: 20_000,
      includedWords: 100_000,
      creditsUsed: 800,
      allowanceCredits: 1_000,
      remainingCredits: 200,
      includedCredits: 1_000,
      canSubscribe: false,
      canBuyAddon: true,
      canManage: true,
    })
    renderBilling()
    expect(await screen.findByTestId("manage-billing")).toBeDefined()
    expect(screen.queryByTestId("buy-word-addon")).toBeNull()
    expect(screen.getByTestId("billing-plan").textContent).toMatch(/Field Plan/i)
  })
  it("offers covered Field organizations contact without a Stripe portal", async () => {
    mockGet.mockResolvedValueOnce({ ...unpaid, plan: "field", status: "active", canManage: false })
    renderBilling()
    expect(await screen.findByTestId("billing-plan")).toHaveTextContent("Field Plan")
    expect(screen.queryByTestId("manage-billing")).toBeNull()
    expect(screen.queryByTestId("subscribe-field-plan")).toBeNull()
    expect(screen.getByRole("link", { name: "Check covered access" })).toBeDefined()
  })
  it("keeps new purchases unavailable even if the legacy checkout flag is enabled", async () => {
    mockGet.mockResolvedValueOnce({ ...unpaid, checkoutEnabled: true })
    renderBilling()
    expect(await screen.findByTestId("billing-plan")).toHaveTextContent("Free")
    expect(await screen.findByText(/Plan prices are temporarily unavailable/)).toBeDefined()
    expect(screen.queryByRole("button", { name: /Upgrade to Field/ })).toBeNull()
  })
})

it.each(['payment_grace', 'payment_failed', 'paid_period_ended', 'paid'] as const)(
  'renders authoritative %s access without changing the subscription or showing ledger units', async reason => {
    const workspace = paidWorkspace('team')
    const paid = reason === 'paid' || reason === 'payment_grace'
    workspace.entitlement!.access = { offer: paid ? 'team' : 'free', reason,
      paidThrough: '2026-10-01T00:00:00.000Z', cancelAtPeriodEnd: reason === 'paid',
      ...(reason === 'payment_grace' ? { graceEndsAt: '2026-10-08T00:00:00.000Z' } : {}) }
    vi.mocked(getBillingWorkspace).mockResolvedValue(workspace)
    renderBilling()
    const access = await screen.findByTestId('billing-access')
    expect(access).toHaveTextContent(reason === 'payment_grace' ? 'Stripe will retry your card'
      : reason === 'payment_failed' ? 'Payment failed.'
      : reason === 'paid_period_ended' ? 'Your paid period has ended.' : 'Paid access continues through')
    // During the past-due grace Team stays on; only after it does the copy name Free.
    if (paid) expect(access).not.toHaveTextContent('Free')
    else expect(access).toHaveTextContent('Free')
    if (reason === 'payment_grace') expect(access).toHaveTextContent(formatDateTime('2026-10-08T00:00:00.000Z'))
    expect(access).not.toHaveTextContent(/credits|25|50/)
    expect(screen.getByTestId('billing-plan')).toHaveTextContent('Team')
    expect(mockGet).not.toHaveBeenCalled()
  },
)

it('routes native paid billing to the workspace portal and preserves access on failure', async () => {
  vi.mocked(getBillingWorkspace).mockResolvedValue({ ...paidWorkspace('team'), portalEnabled: true })
  vi.mocked(startWorkspaceBillingPortal).mockRejectedValueOnce(new Error('Portal temporarily unavailable'))
  renderBilling()
  fireEvent.click(await screen.findByRole('button', { name: 'Manage billing' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Portal temporarily unavailable')
  expect(startWorkspaceBillingPortal).toHaveBeenCalledWith('jwt', 1)
  expect(screen.getByText('Use Manage billing to update this workspace’s subscription in Stripe.')).toBeVisible()
  expect(screen.queryByText(/Changes will be available when billing management is ready/)).toBeNull()
  expect(screen.getByTestId('billing-plan')).toHaveTextContent('Team')
  expect(screen.getByRole('button', { name: 'Manage billing' })).toBeEnabled()
  expect(getBillingOffers).not.toHaveBeenCalled()
})

it('explains a portal failure that carries no message in catalog copy', async () => {
  vi.mocked(getBillingWorkspace).mockResolvedValue({ ...paidWorkspace('team'), portalEnabled: true })
  vi.mocked(startWorkspaceBillingPortal).mockRejectedValueOnce('network down')
  renderBilling()
  fireEvent.click(await screen.findByRole('button', { name: 'Manage billing' }))
  expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't open Stripe billing.")
  expect(screen.getByRole('button', { name: 'Manage billing' })).toBeEnabled()
})

// AQU-1524: a settings card has no padding of its own — only its rows supply the
// inset — so content dropped straight into one starts at the card border, left of
// its own heading. This walks up from each piece of content and fails if the card
// edge is reached before anything supplies the inset.
function insetInsideCard(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.getAttribute('data-slot') === 'settings-card') return false
    if (node.classList.contains('px-4')) return true
  }
  return false
}

describe('AQU-1524 billing card inset', () => {
  it('insets Workspace billing, Compare new plans and AI usage content instead of leaving it on the card border', async () => {
    mockGet.mockResolvedValue(unpaid)
    renderBilling()
    await screen.findByTestId('billing-plan')

    // Workspace billing: the explanatory paragraphs, not just the name/type row.
    const workspace = screen.getByTestId('billing-workspace')
    expect(insetInsideCard(screen.getByText(/Confirm this workspace’s type with support/))).toBe(true)
    expect(insetInsideCard(screen.getByText(/uses this workspace’s allowance/))).toBe(true)
    expect(workspace.querySelector('[data-slot="settings-block"]')).not.toBeNull()

    // Compare new plans: intro, billing-period select, status line, footer.
    expect(insetInsideCard(screen.getByText(/Compare personal and shared team capacity/))).toBe(true)
    expect(insetInsideCard(screen.getByRole('combobox', { name: 'Plan billing period' }))).toBe(true)
    expect(insetInsideCard(await screen.findByText(/Plan prices are temporarily unavailable/))).toBe(true)
    expect(insetInsideCard(screen.getByText(/New plans reset AI capacity every seven days/))).toBe(true)
    // …and they share the plan rows' left edge.
    expect(insetInsideCard(screen.getByText('Enterprise'))).toBe(true)

    // AI usage: every paragraph and the capacity link.
    expect(insetInsideCard(screen.getByTestId('billing-usage'))).toBe(true)
    expect(insetInsideCard(screen.getByRole('link', { name: 'Discuss AI capacity' }))).toBe(true)
  })

  it('sizes Refresh billing to its label rather than stretching it across the column', async () => {
    mockGet.mockResolvedValue(unpaid)
    renderBilling()
    const refresh = await screen.findByRole('button', { name: 'Refresh billing' })
    // The surrounding column is `flex flex-col`, so a flex child stretches unless
    // it opts out — the button must not span the full page column.
    expect(refresh.className).toContain('self-start')
  })
})
