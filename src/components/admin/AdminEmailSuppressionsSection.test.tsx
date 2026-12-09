/**
 * AdminEmailSuppressionsSection: lists the addresses we stopped mailing, says
 * why in plain words, and lets one through again only after the admin is told
 * that a Cloudflare-blocked address will bounce straight back unless they
 * clear it in Cloudflare too.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, waitFor, fireEvent } from "@testing-library/react"
import { AdminEmailSuppressionsSection } from "./AdminEmailSuppressionsSection"

vi.mock("@/lib/frontier/admin", () => ({
  getAdminEmailSuppressions: vi.fn(),
  clearAdminEmailSuppression: vi.fn(),
}))
import * as api from "@/lib/frontier/admin"

const blocked = {
  email: "helpdesk@desk.co",
  reason: "suppressed",
  detail: "Cannot send emails to this recipient.",
  lastSender: "noreply@support.aquilla.app",
  lastSubject: "[Aquilla support] Org / Project",
  firstFailedAt: "2026-11-17T19:48:41Z",
  lastFailedAt: "2026-12-09T04:59:46Z",
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.getAdminEmailSuppressions).mockResolvedValue([blocked])
  vi.mocked(api.clearAdminEmailSuppression).mockResolvedValue()
})
afterEach(() => vi.unstubAllGlobals())

describe("AdminEmailSuppressionsSection", () => {
  it("shows each address with a plain reason and the mail that failed", async () => {
    render(<AdminEmailSuppressionsSection jwt="t" />)
    expect(await screen.findByText("helpdesk@desk.co")).toBeTruthy()
    expect(screen.getByText(/Cloudflare blocks this address/)).toBeTruthy()
    expect(screen.getByText(/\[Aquilla support\] Org \/ Project/)).toBeTruthy()
  })

  it("warns about Cloudflare's own block before allowing, then reloads the list", async () => {
    const confirm = vi.fn<(message?: string) => boolean>(() => true)
    vi.stubGlobal("confirm", confirm)
    render(<AdminEmailSuppressionsSection jwt="t" />)
    fireEvent.click(await screen.findByRole("button", { name: "Allow helpdesk@desk.co again" }))
    expect(String(confirm.mock.calls[0]![0])).toMatch(/Cloudflare dashboard/)
    await waitFor(() => expect(api.clearAdminEmailSuppression).toHaveBeenCalledWith("t", "helpdesk@desk.co"))
    expect(api.getAdminEmailSuppressions).toHaveBeenCalledTimes(2)
  })

  it("does nothing when the admin cancels", async () => {
    vi.stubGlobal("confirm", vi.fn(() => false))
    render(<AdminEmailSuppressionsSection jwt="t" />)
    fireEvent.click(await screen.findByRole("button", { name: "Allow helpdesk@desk.co again" }))
    expect(api.clearAdminEmailSuppression).not.toHaveBeenCalled()
  })

  it("says so when nothing is blocked", async () => {
    vi.mocked(api.getAdminEmailSuppressions).mockResolvedValue([])
    render(<AdminEmailSuppressionsSection jwt="t" />)
    expect(await screen.findByText(/Every address is being mailed/)).toBeTruthy()
  })
})
