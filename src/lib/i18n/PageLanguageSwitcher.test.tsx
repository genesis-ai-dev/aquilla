// AQU-3025. WHY: someone who opens a login, invite or shared link in a language
// they cannot read has no app chrome, so the page itself must offer the switch.
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import userEvent from "@testing-library/user-event"
import { BrandProvider } from "@/branding/BrandProvider"
import { AuthPage } from "@/components/auth/AuthPage"
import "@/test-utils/all-catalogs"
import { I18nProvider } from "./I18nProvider"
import { LOCALE_STORAGE_KEY } from "./store"

// Every page that opens without the app chrome. AuthPage covers login, reset
// password and both join pages.
const PAGES = import.meta.glob<string>(
  [
    "/src/components/auth/AuthPage.tsx",
    "/src/pages/Signup.tsx",
    "/src/components/VerifyEmailPage.tsx",
    "/src/components/AccessLinkPage.tsx",
    "/src/components/checking/CheckingPage.tsx",
    "/src/pages/ConnectAgent.tsx",
    "/src/pages/OAuthConsent.tsx",
    "/src/pages/ApproveChangeset/ApproveChangeset.tsx",
    "/src/pages/BillingSelection.tsx",
    "/src/pages/NotFound.tsx",
  ],
  { query: "?raw", import: "default", eager: true },
)

beforeEach(() => window.localStorage.setItem(LOCALE_STORAGE_KEY, "en"))
afterEach(() => window.localStorage.clear())

describe("PageLanguageSwitcher", () => {
  it("is on every page people open signed out or from a link", () => {
    expect(Object.keys(PAGES)).toHaveLength(10)
    for (const [path, source] of Object.entries(PAGES)) expect(source, path).toContain("<PageLanguageSwitcher />")
  })

  it("names the current language and switches from a signed-out page", async () => {
    const user = userEvent.setup()
    render(
      <BrandProvider><MemoryRouter><I18nProvider>
        <AuthPage><p>card</p></AuthPage>
      </I18nProvider></MemoryRouter></BrandProvider>,
    )
    await user.click(screen.getByRole("button", { name: /English/ }))
    await user.click(await screen.findByRole("menuitemradio", { name: /Français/ }))
    expect(await screen.findByRole("button", { name: /Français/ })).toBeInTheDocument()
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("fr")
  })
})
