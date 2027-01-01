import { describe, it, expect, afterEach, vi } from "vitest"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { OrgProvider } from "@/context/OrgContext"
import { ThemeModeProvider } from "@/branding/ThemeMode"
import { FontSizeProvider, FONT_SIZE_STORAGE_KEY } from "@/branding/FontSize"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { Preferences, PreferencesDialog } from "./Preferences"
import { SessionExpiredBanner } from "@/components/SessionExpiredBanner"
import { clearSessionExpired, notifySessionExpired } from "@/lib/errors/session-expired-signal"
import { getTranslatorProfile } from "@/lib/translator-profile"

// AQU-1277: OrgProvider loads the project directory via
// fetchAccessibleProjectsResult, which catches its own network errors. Unmocked
// it reached production identity for real while the tests stayed green.
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  fetchAccessibleProjectsResult: vi.fn(async () => ({ ok: true as const, projects: [] })),
}))

const authState = vi.hoisted(() => ({ signedIn: true, loading: false }))
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: authState.signedIn ? { jwt: "jwt", username: "wendi", createdAt: "x" } : null, loading: authState.loading }),
}))
const accounts = vi.hoisted(() => ({ active: null as { jwt: string; username: string } | null }))
vi.mock("@/hooks/useAccounts", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/useAccounts")>()
  return { ...actual, useAccounts: () => {
    const real = actual.useAccounts()
    return accounts.active ? { ...real, active: accounts.active } : real
  } }
})
vi.mock("@/lib/frontier/orgs", () => ({ listMyOrgs: vi.fn(async () => []) }))
vi.mock("@/components/AccountSwitcher", () => ({ AccountSwitcher: () => null }))
vi.mock("@/hooks/useAnalyticsConsent", () => ({
  useAnalyticsConsent: () => ({ enabled: true, setEnabled: vi.fn() }),
  useAnalyticsEnabled: () => true,
}))
vi.mock("@/hooks/useDockRailPosition", () => ({
  useDockRailPosition: () => ({ position: "left", setPosition: vi.fn() }),
}))
vi.mock("@/components/settings/PersonalProviderSection", () => ({
  PersonalProviderSection: () => <div>provider section</div>,
}))

afterEach(() => {
  authState.signedIn = true
  authState.loading = false
  vi.clearAllMocks()
  window.localStorage.clear()
  document.documentElement.classList.remove("dark")
  document.documentElement.style.removeProperty("font-size")
})

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <I18nProvider>
        <ThemeModeProvider>
          <FontSizeProvider>
            <OrgProvider>
              <Routes>
                <Route path="/preferences" element={<Preferences />} />
                <Route path="/preferences/:section" element={<Preferences />} />
              </Routes>
            </OrgProvider>
          </FontSizeProvider>
        </ThemeModeProvider>
      </I18nProvider>
    </MemoryRouter>,
  )
}

describe("Preferences", () => {
  it("index shows General controls inline, then nav rows for nested sections", () => {
    renderAt("/preferences")
    expect(screen.getByRole("heading", { name: "Preferences" })).toBeInTheDocument()
    // AQU-2261: Recording and Notifications follow you across devices now, so
    // the page no longer says its preferences stay on this device.
    expect(screen.getByText("Personal preferences that apply to you across all projects.")).toBeInTheDocument()
    expect(screen.getByText("General")).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Theme" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "App font size" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "UI language" })).toBeInTheDocument()
    expect(screen.getByRole("switch", { name: "Share usage data" })).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /Appearance/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /^Language$/ })).not.toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /Privacy/ })).not.toBeInTheDocument()

    const rows: [RegExp, string][] = [
      [/Workspace/, "/preferences/workspace"],
      [/Translator profile/, "/preferences/profile"],
      [/AI provider keys/, "/preferences/provider-keys"],
      [/On-device AI models/, "/preferences/local-models"],
      [/Usage/, "/preferences/usage"],
    ]
    for (const [name, href] of rows) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href)
    }
  })

  it("redirects the retired Appearance detail route to the index", () => {
    renderAt("/preferences/appearance")
    expect(screen.getByRole("heading", { name: "Preferences" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Theme" })).toBeInTheDocument()
  })

  it("redirects the retired Language detail route to the index", () => {
    renderAt("/preferences/language")
    expect(screen.getByRole("heading", { name: "Preferences" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "UI language" })).toBeInTheDocument()
  })

  it("redirects the retired Privacy detail route to the index", () => {
    renderAt("/preferences/privacy")
    expect(screen.getByRole("heading", { name: "Preferences" })).toBeInTheDocument()
    expect(screen.getByRole("switch", { name: "Share usage data" })).toBeInTheDocument()
    // AQU-2263: the one Share usage data setting, as onboarding shows it.
    expect(screen.getByTestId("share-usage-data")).toBeInTheDocument()
  })

  it("workspace settings use a right-side layout select and confirm switch", () => {
    renderAt("/preferences/workspace")
    expect(screen.getByRole("heading", { name: "Workspace" })).toBeInTheDocument()
    expect(screen.getByLabelText("Editor sidebar tab layout")).toBeInTheDocument()
    expect(screen.getByRole("switch", { name: /Confirm before replacing a translation/i })).toBeInTheDocument()
    expect(screen.queryByRole("tab", { name: /Left rail/i })).not.toBeInTheDocument()
  })

  it("translator profile renders one settings row per field", () => {
    renderAt("/preferences/profile")
    expect(screen.getByRole("heading", { name: "Translator profile" })).toBeInTheDocument()
    // AQU-2263: named for what it does, so it no longer shares a name with the project setting.
    expect(screen.getByLabelText("The assistant answers me in")).toBeInTheDocument()
    expect(screen.getByLabelText("Age")).toBeInTheDocument()
    expect(screen.getByLabelText("Other relevant information")).toBeInTheDocument()
    expect(screen.queryByText("Profile fields")).not.toBeInTheDocument()
  })

  it("renders the personal provider section on its detail route", () => {
    renderAt("/preferences/provider-keys")
    expect(screen.getByText("provider section")).toBeInTheDocument()
  })

  it("renders Appearance controls inline on the preferences index", async () => {
    renderAt("/preferences")
    const trigger = screen.getByRole("combobox", { name: "Theme" })
    expect(trigger).toBeInTheDocument()
    expect(screen.queryByRole("tab", { name: "System" })).not.toBeInTheDocument()
    expect(screen.queryByText("Accent color")).not.toBeInTheDocument()

    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole("option", { name: "Dark" }))
    expect(window.localStorage.getItem("aquilla-theme")).toBe("dark")
    expect(document.documentElement).toHaveClass("dark")
  })

  it("offers a UI-language select with an accessible name distinct from the chrome switcher", async () => {
    renderAt("/preferences")
    // AppShell also mounts a global chrome switcher (finding 8), so this page
    // has TWO language controls on screen at once. A screen reader announcing
    // the same name twice with nothing to tell them apart is the bug — so each
    // control must have its own accessible name. Settings uses a Select
    // (combobox); chrome keeps the globe button.
    const trigger = await screen.findByRole("combobox", { name: "UI language" })
    expect(trigger).toBeInTheDocument()

    expect(screen.queryAllByRole("button", { name: "Language" })).toHaveLength(0)
    expect(screen.queryAllByRole("combobox", { name: "Language" })).toHaveLength(0)
    expect(screen.getAllByRole("combobox", { name: "UI language" })).toHaveLength(1)
    expect(screen.getAllByRole("button", { name: "Quick language switch" })).toHaveLength(1)

    // The picker must list endonyms, not English names — a Burmese speaker
    // looking for their language will not scan for the word "Burmese".
    await userEvent.click(trigger)
    expect(await screen.findByRole("option", { name: /မြန်မာ/ })).toBeInTheDocument()
  })

  // AQU-2260 (Sam, Oct 29, option 2B): the UI language list grows with the
  // app's catalogs, so it gets a search box. A reader can find their language
  // by its own name or by its English one.
  it("the UI language list has a search box that narrows it, by either name", async () => {
    const user = userEvent.setup()
    renderAt("/preferences")
    await user.click(await screen.findByRole("combobox", { name: "UI language" }))
    const search = await screen.findByRole("combobox", { name: "Search the list" })
    await user.type(search, "fran")
    expect(await screen.findByRole("option", { name: "Français" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "English" })).not.toBeInTheDocument()
    await user.clear(search)
    await user.type(search, "burmese")
    expect(await screen.findByRole("option", { name: /မြန်မာ/ })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "Français" })).not.toBeInTheDocument()
  })

  it("shows Default app font size for a fresh user and scales the root immediately", async () => {
    renderAt("/preferences")
    const trigger = screen.getByRole("combobox", { name: "App font size" })
    expect(trigger).toHaveTextContent("Default")
    expect(document.documentElement.style.fontSize).toBe("")

    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole("option", { name: "Large" }))
    expect(window.localStorage.getItem(FONT_SIZE_STORAGE_KEY)).toBe("large")
    expect(document.documentElement.style.fontSize).toBe("18px")

    await userEvent.click(screen.getByRole("combobox", { name: "App font size" }))
    await userEvent.click(await screen.findByRole("option", { name: "Default" }))
    expect(window.localStorage.getItem(FONT_SIZE_STORAGE_KEY)).toBe("default")
    expect(document.documentElement.style.fontSize).toBe("")
  })

  it("applies Small and Extra Large root sizes from the General card", async () => {
    renderAt("/preferences")
    const trigger = screen.getByRole("combobox", { name: "App font size" })

    await userEvent.click(trigger)
    await userEvent.click(await screen.findByRole("option", { name: "Small" }))
    expect(document.documentElement.style.fontSize).toBe("14px")

    await userEvent.click(screen.getByRole("combobox", { name: "App font size" }))
    await userEvent.click(await screen.findByRole("option", { name: "Extra large" }))
    expect(window.localStorage.getItem(FONT_SIZE_STORAGE_KEY)).toBe("extra-large")
    expect(document.documentElement.style.fontSize).toBe("20px")
  })
})

describe("PreferencesDialog", () => {
  it("renders the shared preferences UI in a route-backed modal and closes to its origin", async () => {
    const backgroundLocation = {
      pathname: "/project/p1/editor",
      search: "",
      hash: "",
      state: null,
      key: "editor",
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter
        initialIndex={1}
        initialEntries={[
          backgroundLocation,
          {
            pathname: "/preferences",
            state: { backgroundLocation, preferencesModalDepth: 1 },
          },
        ]}
      >
        <I18nProvider>
          <ThemeModeProvider>
            <FontSizeProvider>
              <OrgProvider>
                <Routes>
                  <Route path="/project/:id/editor" element={<div data-testid="editor-background" />} />
                  <Route path="/preferences" element={<PreferencesDialog />} />
                  <Route path="/preferences/:section" element={<PreferencesDialog />} />
                </Routes>
              </OrgProvider>
            </FontSizeProvider>
          </ThemeModeProvider>
        </I18nProvider>
      </MemoryRouter>
      </QueryClientProvider>,
    )

    const dialog = screen.getByTestId("preferences-dialog")
    expect(dialog).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 1, name: "Preferences" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Theme" })).toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "App font size" })).toHaveTextContent("Default")

    const scroller = screen.getByTestId("preferences-index-scroll")
    scroller.scrollTop = 640
    fireEvent.scroll(scroller)
    await userEvent.click(screen.getByRole("link", { name: /Translator profile/i }))
    expect(screen.queryByTestId("preferences-index-scroll")).toBeNull()
    await userEvent.click(screen.getByRole("button", { name: "Preferences" }))
    expect(screen.getByTestId("preferences-index-scroll").scrollTop).toBe(640)

    await userEvent.click(screen.getByRole("button", { name: /close/i }))
    expect(screen.getByTestId("editor-background")).toBeInTheDocument()
    expect(screen.queryByTestId("preferences-dialog")).not.toBeInTheDocument()
  })
})

// AQU-2812: the window covers the app-wide banner, so an expired session left
// "Log in again" in sight and out of reach.
describe("PreferencesDialog with an expired session", () => {
  afterEach(() => {
    accounts.active = null
    clearSessionExpired()
    vi.unstubAllGlobals()
  })

  it("offers Log in again inside the window, which opens the login over it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "session_expired" }), { status: 401 })))
    accounts.active = { jwt: "jwt", username: "wendi" }
    render(
      <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/preferences/login-methods"]}>
        <I18nProvider>
          <ThemeModeProvider>
            <FontSizeProvider>
              <OrgProvider>
                <SessionExpiredBanner />
                <Routes>
                  <Route path="/preferences/:section" element={<PreferencesDialog />} />
                </Routes>
              </OrgProvider>
            </FontSizeProvider>
          </ThemeModeProvider>
        </I18nProvider>
      </MemoryRouter>
      </QueryClientProvider>,
    )
    act(() => notifySessionExpired("jwt"))

    const preferences = screen.getByTestId("preferences-dialog")
    expect(within(preferences).getByText(/Your session expired\./)).toBeInTheDocument()
    // The app-wide banner is under the window: only the window's own is in reach.
    expect(screen.getAllByRole("button", { name: "Log in again" })).toHaveLength(1)
    await userEvent.click(within(preferences).getByRole("button", { name: "Log in again" }))
    expect(await screen.findByRole("dialog", { name: "Log in to Aquilla" })).toBeInTheDocument()
    expect(preferences).toBeInTheDocument()

    act(() => clearSessionExpired())
    expect(within(preferences).queryByText(/Your session expired\./)).toBeNull()
  })
})

// AQU-2259: "User → Username" in each project's settings was a person's own
// setting, so it lives here now. Signed out, edits carry this name.
describe("Preferences — name when signed out (AQU-2259)", () => {
  it("is on the General card and remembered on this device", async () => {
    renderAt("/preferences")
    const input = await screen.findByLabelText("Name when signed out")
    expect(input.closest("#pref-author-name")).not.toBeNull()
    await userEvent.type(input, "Ana")
    // AQU-2262: a typing field saves when you leave it, never half-typed.
    expect(window.localStorage.getItem("aq.local-author-name.v1")).toBeNull()
    await userEvent.tab()
    expect(window.localStorage.getItem("aq.local-author-name.v1")).toBe("Ana")
    expect(await screen.findByTestId("save-status-authorName")).toHaveTextContent("Saved")
  })
})

// AQU-2262: the translator profile saves as you change it, a field at a time,
// when you leave the field or pause, and says "Saved" beside it.
describe("Preferences — translator profile saves as you change it (AQU-2262)", () => {
  it("saves a field when you leave it, not on every keystroke", async () => {
    renderAt("/preferences/profile")
    const age = screen.getByLabelText("Age")
    await userEvent.type(age, "34")
    expect(getTranslatorProfile().age ?? "").toBe("")
    await userEvent.tab()
    expect(getTranslatorProfile().age).toBe("34")
    expect(await screen.findByTestId("save-status-profile-age")).toHaveTextContent("Saved")
  })

  it("saves the longer note when you leave it, keeping its new lines", async () => {
    renderAt("/preferences/profile")
    const other = screen.getByLabelText(/other relevant information/i)
    await userEvent.type(other, "Line one{Enter}Line two")
    expect(getTranslatorProfile().otherInfo ?? "").toBe("")
    await userEvent.tab()
    expect(getTranslatorProfile().otherInfo).toBe("Line one\nLine two")
  })
})


// AQU-2264: the recorder's and the timeline's preferences get a page of their
// own, reached from the General card, like Workspace.
describe("Preferences — Recording (AQU-2264)", () => {
  it("has a Recording row on the General card that says where its settings live", () => {
    renderAt("/preferences")
    const row = screen.getByRole("link", { name: /^Recording/ })
    expect(row).toHaveAttribute("href", "/preferences/recording")
    // Signed in here (useFrontierSession is mocked with a session above).
    expect(row).toHaveTextContent("Follows you")
  })

  it("opens the recorder's and the timeline's settings on its own page", () => {
    renderAt("/preferences/recording")
    expect(screen.getByRole("heading", { name: "Recording" })).toBeInTheDocument()
    expect(screen.getByTestId("recording-prefs-scope").closest("p")).toHaveTextContent(
      "How the recorder and the timeline work for you. They follow you:",
    )
    expect(screen.getByRole("tablist", { name: "Countdown" })).toBeInTheDocument()
    expect(screen.getByRole("switch", { name: "Countdown beep" })).toBeInTheDocument()
    expect(screen.getByRole("switch", { name: "Follow playhead" })).toBeInTheDocument()
    expect(screen.getByRole("switch", { name: "Snap to neighboring edges" })).toBeInTheDocument()
  })
})


describe("signed-out account preferences", () => {
  it.each(["login-methods", "notifications", "usage", "connected-orgs", "api-tokens"])("replaces %s with guidance", slug => {
    authState.signedIn = false
    renderAt(`/preferences/${slug}`)
    expect(screen.getByText("Log in to manage your account")).toBeVisible()
    expect(screen.queryByRole("button", { name: "Log in" })).not.toBeInTheDocument()
    expect(screen.queryByText("Manage how you log in to your Aquilla account.")).not.toBeInTheDocument()
  })
  it("does not show a login prompt before session hydration finishes", () => {
    authState.signedIn = false
    authState.loading = true
    renderAt("/preferences/login-methods")
    expect(screen.queryByText("Log in to manage your account")).not.toBeInTheDocument()
  })
  it("keeps local preferences usable while signed out", () => {
    authState.signedIn = false
    renderAt("/preferences/profile")
    expect(screen.queryByText("Log in to manage your account")).not.toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Translator profile" })).toBeVisible()
  })
})
