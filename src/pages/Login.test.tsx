import { renderWithBrand as render } from "@/test-utils/render-with-brand"
/**
 * AQU-282: Login page tests
 *
 * Covers:
 *  - Page renders username + password fields and a Log in button
 *  - Successful login navigates to /app
 *  - Already-signed-in visitors are redirected into the app
 *  - Auth error shown in the form
 *  - "Forgot password?" link switches to forgot-password mode
 *  - "Create an account" link points to /signup
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen, waitFor, fireEvent, act } from "@testing-library/react"
import { MemoryRouter, Routes, Route } from "react-router-dom"
import { Login } from "./Login"

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

const mockLogin = vi.fn()
let mockSession: { jwt: string; username: string; createdAt: string } | null = null
let mockLoading = false
let mockSessionLoadError: Error | null = null
const mockRetrySessionLoad = vi.fn(async () => {})
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({
    session: mockSession,
    loading: mockLoading,
    sessionLoadError: mockSessionLoadError,
    retrySessionLoad: mockRetrySessionLoad,
    login: mockLogin,
  }),
}))

// Mock FrontierForgotPasswordForm to avoid pulling in its own deps in unit tests.
vi.mock("@/components/git-import/FrontierForgotPasswordForm", () => ({
  FrontierForgotPasswordForm: ({ onBack }: { onBack: () => void }) => (
    <div>
      <p>Forgot password form</p>
      <button onClick={onBack}>Back to login</button>
    </div>
  ),
}))

vi.mock("@/lib/frontier/auth", () => ({
  FrontierAuthError: class FrontierAuthError extends Error {
    status: number
    constructor(message: string, status = 400) {
      super(message)
      this.status = status
    }
  },
  isJwtExpired: (jwt: string) => jwt === "expired",
}))

const navigate = vi.fn()
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fillLogin(username: string, password: string) {
  fireEvent.change(screen.getByLabelText(/username or email/i), {
    target: { value: username },
  })
  fireEvent.change(document.getElementById("login-pass")!, {
    target: { value: password },
  })
}

function submitLogin() {
  return act(async () => {
    fireEvent.submit(document.getElementById("login-form")!)
  })
}

function renderLogin(initialEntry = "/login") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/app" element={<div>App entry</div>} />
        <Route path="/projects" element={<div>Projects</div>} />
        <Route path="/preferences/api-tokens" element={<div>Token settings</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  navigate.mockReset()
  mockSession = null
  mockLoading = false
  mockSessionLoadError = null
  localStorage.removeItem("aquilla:onboardingComplete")
})

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Login page — rendering", () => {
  it("waits for the single stored-session hydration before deciding", () => {
    mockLoading = true
    renderLogin()
    expect(screen.queryByLabelText(/username or email/i)).not.toBeInTheDocument()
    expect(screen.getByRole("status")).toBeInTheDocument()
  })

  it("shows a retry state rather than assuming signed-out when storage fails", async () => {
    mockSessionLoadError = new Error("Session storage did not respond")
    renderLogin()
    expect(screen.queryByLabelText(/username or email/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: /retry/i }))
    await waitFor(() => expect(mockRetrySessionLoad).toHaveBeenCalledOnce())
  })

  it("renders username/email and password fields", () => {
    renderLogin()
    expect(screen.getByLabelText(/username or email/i)).toBeInTheDocument()
    // Use exact label text to avoid matching the 'Show password' aria-label button.
    expect(screen.getByLabelText("Password")).toBeInTheDocument()
  })

  it("renders a Log in button that stays enabled and validates on submit", async () => {
    renderLogin()
    const btn = screen.getByRole("button", { name: /^log in$/i })
    expect(btn).toBeEnabled()
    await submitLogin()
    await waitFor(() => {
      expect(screen.getByText(/username or email is required/i)).toBeInTheDocument()
    })
  })

  it("renders a 'Create an account' link pointing to /signup", () => {
    renderLogin()
    const link = screen.getByRole("link", { name: /create an account/i })
    expect(link).toHaveAttribute("href", "/signup")
  })
})

describe("Login page — already signed in", () => {
  it("redirects to /app when a hydrated valid session is present", () => {
    mockSession = { jwt: "valid", username: "alice", createdAt: "x" }
    renderLogin()
    expect(screen.getByText("App entry")).toBeInTheDocument()
    expect(screen.queryByLabelText(/username or email/i)).not.toBeInTheDocument()
  })

  it("does not treat local onboarding as proof of authentication", () => {
    localStorage.setItem("aquilla:onboardingComplete", "true")
    renderLogin()
    expect(screen.getByLabelText(/username or email/i)).toBeInTheDocument()
  })

  it("honors ?next= when already signed in", () => {
    mockSession = { jwt: "valid", username: "alice", createdAt: "x" }
    renderLogin("/login?next=%2Fprojects")
    expect(screen.getByText("Projects")).toBeInTheDocument()
  })

  it.each(["reauth", "add"])("shows the form for explicit %s intent", (intent) => {
    mockSession = { jwt: "valid", username: "alice", createdAt: "x" }
    renderLogin(`/login?${intent}=1`)
    expect(screen.getByLabelText(/username or email/i)).toBeInTheDocument()
  })

  it("shows the form when the hydrated session is expired", () => {
    mockSession = { jwt: "expired", username: "alice", createdAt: "x" }
    renderLogin("/login?reauth=1")
    expect(screen.getByLabelText(/username or email/i)).toBeInTheDocument()
  })
})

describe("Login page — success path", () => {
  it("only explains migration after the login service confirms it", async () => {
    let resolveLogin!: (session: { username: string; jwt: string }) => void
    let announceMigration!: () => void
    mockLogin.mockImplementation((
      _username: string,
      _password: string,
      options: { onMigrationRequired: () => void },
    ) => new Promise((resolve) => {
      resolveLogin = resolve
      announceMigration = options.onMigrationRequired
    }))
    renderLogin()

    fillLogin("alice", "secret")
    await submitLogin()

    expect(screen.getByRole("button", { name: "Logging in…" })).toBeDisabled()
    expect(screen.queryByRole("status")).not.toBeInTheDocument()

    act(() => announceMigration())

    expect(screen.getByRole("button", {
      name: "Setting up your account and permissions…",
    })).toBeDisabled()
    expect(screen.getByRole("status")).toHaveTextContent(
      "First-time sign-in may take a moment while we securely migrate your account.",
    )

    await act(async () => {
      resolveLogin({ username: "alice", jwt: "tok" })
    })
    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith("/app", { replace: true })
    })
  })

  it("calls login and navigates to /app on success", async () => {
    mockLogin.mockResolvedValue({ username: "alice", jwt: "tok" })
    renderLogin()

    fillLogin("alice", "secret")
    await submitLogin()

    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith(
        "alice",
        "secret",
        expect.objectContaining({
          onMigrationRequired: expect.any(Function),
        }),
      )
    })
    expect(navigate).toHaveBeenCalledWith("/app", { replace: true })
  })
})

describe("Login page — error handling", () => {
  it("shows auth error message when login fails", async () => {
    const { FrontierAuthError } = await import("@/lib/frontier/auth")
    mockLogin.mockRejectedValue(new FrontierAuthError("Invalid credentials", 401))
    renderLogin()

    fillLogin("alice", "wrong")
    await submitLogin()

    await waitFor(() => {
      expect(screen.getByText("Invalid credentials")).toBeInTheDocument()
    })
    expect(navigate).not.toHaveBeenCalled()
  })
})

describe("Login page — show/hide password", () => {
  it("toggles password visibility via the eye button", () => {
    renderLogin()
    const passInput = screen.getByLabelText("Password")
    expect(passInput).toHaveAttribute("type", "password")

    fireEvent.click(screen.getByRole("button", { name: /show password/i }))
    expect(passInput).toHaveAttribute("type", "text")

    fireEvent.click(screen.getByRole("button", { name: /hide password/i }))
    expect(passInput).toHaveAttribute("type", "password")
  })
})

describe("Login page — forgot password flow", () => {
  it("switches to forgot-password mode when link is clicked", () => {
    renderLogin()
    fireEvent.click(screen.getByRole("button", { name: /forgot password/i }))
    expect(screen.getByText("Forgot password form")).toBeInTheDocument()
  })

  it("returns to login mode from forgot-password form", () => {
    renderLogin()
    fireEvent.click(screen.getByRole("button", { name: /forgot password/i }))
    expect(screen.getByText("Forgot password form")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: /back to login/i }))
    expect(screen.getByLabelText(/username or email/i)).toBeInTheDocument()
  })
})

// AQU-293: ?next= param — post-login navigation returns to the originating route
describe("Login page — next param", () => {
  it.each([true, false])("opens token settings from a reminder email (signed in: %s)", async signedIn => {
    if (signedIn) mockSession = { jwt: "valid", username: "alice", createdAt: "x" }
    renderLogin("/login?next=%2Fpreferences%2Fapi-tokens")
    if (signedIn) {
      expect(screen.getByText("Token settings")).toBeInTheDocument()
      return
    }
    mockLogin.mockResolvedValue({ username: "alice", jwt: "tok" })
    fillLogin("alice", "secret")
    await submitLogin()
    expect(navigate).toHaveBeenCalledWith("/preferences/api-tokens", { replace: true })
  })

  it("navigates to ?next= path after successful login", async () => {
    mockLogin.mockResolvedValue({ username: "alice", jwt: "tok" })

    renderLogin("/login?next=%2Fprojects")

    fillLogin("alice", "secret")
    await submitLogin()

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith(
      "alice",
      "secret",
      expect.objectContaining({ onMigrationRequired: expect.any(Function) }),
    ))
    // Should navigate to /projects (the decoded ?next= value)
    expect(navigate).toHaveBeenCalledWith("/projects", { replace: true })
  })

  it("falls back to /app when no ?next= is present", async () => {
    mockLogin.mockResolvedValue({ username: "alice", jwt: "tok" })
    renderLogin() // uses /login with no search params

    fillLogin("alice", "secret")
    await submitLogin()

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith(
      "alice",
      "secret",
      expect.objectContaining({ onMigrationRequired: expect.any(Function) }),
    ))
    expect(navigate).toHaveBeenCalledWith("/app", { replace: true })
  })

  it("ignores external ?next= values to prevent open-redirect", async () => {
    mockLogin.mockResolvedValue({ username: "alice", jwt: "tok" })

    renderLogin("/login?next=https%3A%2F%2Fevil.example.com")

    fillLogin("alice", "secret")
    await submitLogin()

    await waitFor(() => expect(mockLogin).toHaveBeenCalledWith(
      "alice",
      "secret",
      expect.objectContaining({ onMigrationRequired: expect.any(Function) }),
    ))
    // Must NOT navigate to the external URL — falls back to /app
    expect(navigate).toHaveBeenCalledWith("/app", { replace: true })
  })

  it.each(["%2F%2Fevil.example.com", "%2Flogin%3Fnext%3D%252Fprojects"])(
    "rejects unsafe or recursive next=%s",
    async (raw) => {
      mockLogin.mockResolvedValue({ username: "alice", jwt: "tok" })
      renderLogin(`/login?next=${raw}`)
      fillLogin("alice", "secret")
      await submitLogin()
      expect(navigate).toHaveBeenCalledWith("/app", { replace: true })
    },
  )

  it("performs a hard browser redirect for sibling Worker /courses/* destinations after login", async () => {
    mockLogin.mockResolvedValue({ username: "alice", jwt: "tok" })
    const replaceSpy = vi.spyOn(window.location, "replace").mockImplementation(() => {})
    try {
      const target = "/courses/translator-essentials/translate-a-verse/"
      renderLogin(`/login?next=${encodeURIComponent(target)}`)
      fillLogin("alice", "secret")
      await submitLogin()
      await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(target))
      expect(navigate).not.toHaveBeenCalled()
    } finally {
      replaceSpy.mockRestore()
    }
  })

  it("performs a hard browser redirect when already signed in and returning to /courses/*", async () => {
    mockSession = { jwt: "valid-jwt", username: "alice", createdAt: new Date().toISOString() }
    const replaceSpy = vi.spyOn(window.location, "replace").mockImplementation(() => {})
    try {
      renderLogin(`/login?next=${encodeURIComponent("/courses/")}`)
      await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith("/courses/"))
      expect(navigate).not.toHaveBeenCalled()
    } finally {
      replaceSpy.mockRestore()
    }
  })
})

it("keeps a paid selection when switching from sign-in to account creation", () => {
  render(<MemoryRouter initialEntries={["/login?next=" + encodeURIComponent("/billing/select?offer=team&interval=year&quantity=1")]}><Login /></MemoryRouter>)
  expect(screen.getByRole("link", { name: /create an account/i })).toHaveAttribute("href", "/signup?offer=team&interval=year&quantity=1")
})

// Password-form contracts do not depend on the optional provider configuration.
// GoogleLoginButton and the browser journey cover its separate capability/intent path.
vi.mock("@/lib/frontier/google-login", () => ({
  googleRequest: async () => ({ enabled: false }),
  startGoogleLogin: vi.fn(),
}))

it("prefills the changed email and requires login even when another account remains", () => {
  mockSession = { jwt: "valid-jwt", username: "other", createdAt: new Date().toISOString() }
  render(<MemoryRouter initialEntries={[{ pathname: "/login", search: "?add=1", state: { emailChanged: "new@example.com" } }]}><Login /></MemoryRouter>)
  expect(screen.getByLabelText("Aquilla username or email")).toHaveProperty("value", "new@example.com")
  expect(screen.getByText(/You have been logged out of this account/).getAttribute("role")).toBe("status")
})
