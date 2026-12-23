// AQU-3025. WHY: this page ends on its error, so someone who switches language
// to read it must get the sentence itself in their language, not only the title.
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { CATALOGS } from "@/test-utils/all-catalogs"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { LOCALE_STORAGE_KEY } from "@/lib/i18n/store"
import { VerifyEmailPage } from "./VerifyEmailPage"

beforeEach(() => window.localStorage.setItem(LOCALE_STORAGE_KEY, "en"))
afterEach(() => { window.localStorage.clear(); vi.unstubAllGlobals() })

it("changes the error's language with the switcher", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 410 })))
  const user = userEvent.setup()
  render(<MemoryRouter initialEntries={["/verify-email?token=x"]}><I18nProvider><VerifyEmailPage /></I18nProvider></MemoryRouter>)
  await screen.findByRole("button", { name: /English/ })
  await user.click(screen.getByRole("button", { name: /English/ }))
  await user.click(await screen.findByRole("menuitemradio", { name: /Français/ }))
  expect(await screen.findByText(String(CATALOGS.fr["auth.verifyEmail.verificationFailed"]))).toBeInTheDocument()
})
