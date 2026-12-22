import { renderWithBrand as render } from "@/test-utils/render-with-brand"
import { describe, it, expect, vi, beforeEach } from "vitest"
import { screen, waitFor, fireEvent } from "@testing-library/react"
import { MemoryRouter, Routes, Route } from "react-router-dom"
import { ResetPassword } from "./ResetPassword"

const notify = vi.hoisted(() => vi.fn())
vi.mock("@/components/ui/toast", () => ({ toast: { add: notify } }))

const mockVerifyResetToken = vi.fn()
const mockResetPassword = vi.fn()
const mockRequestPasswordReset = vi.fn()

vi.mock("@/lib/frontier/auth", () => ({
  verifyResetToken: (...args: unknown[]) => mockVerifyResetToken(...args),
  resetPassword: (...args: unknown[]) => mockResetPassword(...args),
  requestPasswordReset: (...args: unknown[]) => mockRequestPasswordReset(...args),
  FrontierAuthError: class FrontierAuthError extends Error {
    status: number
    constructor(message: string, status: number) {
      super(message)
      this.status = status
    }
  },
}))

vi.mock("@/components/git-import/FrontierSignupForm", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/components/git-import/FrontierSignupForm")>()
  return mod
})

const mockLogin = vi.fn()
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ login: mockLogin }),
}))

const navigate = vi.fn()
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))

function renderReset(search = "?token=tok123&username=alice") {
  return render(
    <MemoryRouter initialEntries={[`/reset-password${search}`]}>
      <Routes>
        <Route path="/reset-password" element={<ResetPassword />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  navigate.mockReset()
})

describe("ResetPassword — token verification", () => {
  it("shows loading state immediately, then valid form after token verified", async () => {
    mockVerifyResetToken.mockResolvedValue(undefined)
    renderReset()

    expect(screen.getByText("Verifying link…")).toBeInTheDocument()

    await waitFor(() => {
      expect(screen.getByLabelText("New password")).toBeInTheDocument()
    })

    expect(mockVerifyResetToken).toHaveBeenCalledWith("tok123", "alice")
  })

  it("shows recovery view when token is invalid", async () => {
    const { FrontierAuthError } = await import("@/lib/frontier/auth")
    mockVerifyResetToken.mockRejectedValue(new FrontierAuthError("Invalid token", 400))
    renderReset()

    await waitFor(() => {
      expect(screen.getByText(/expired or is invalid/i)).toBeInTheDocument()
    })
    expect(screen.getAllByText("alice").length).toBeGreaterThan(0)
    expect(screen.getByRole("button", { name: /request a new link/i })).toBeInTheDocument()
  })

  it("shows recovery view when token + username are missing from URL", async () => {
    mockVerifyResetToken.mockResolvedValue(undefined)
    renderReset("")

    await waitFor(() => {
      expect(screen.getByText(/expired or is invalid/i)).toBeInTheDocument()
    })
    expect(mockVerifyResetToken).not.toHaveBeenCalled()
  })
})

describe("ResetPassword — success path", () => {
  it.each([
    [undefined, "/"],
    ["/join-org/invite-token", "/join-org/invite-token"],
    ["https://example.com/join-org/invite-token", "/"],
    ["//example.com/join-org/invite-token", "/"],
    ["/join-org/../settings", "/"],
    ["/join-org/invite-token?next=https://example.com", "/"],
    ["/preferences/login-methods", "/preferences/login-methods"],
  ])("resets and signs in before navigating safely from %s to %s", async (returnTo, destination) => {
    mockVerifyResetToken.mockResolvedValue(undefined)
    mockResetPassword.mockResolvedValue(undefined)
    mockLogin.mockResolvedValue({ username: "alice", jwt: "jwt123" })

    renderReset(`?token=tok123&username=alice${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ""}`)

    await waitFor(() => {
      expect(screen.getByLabelText("New password")).toBeInTheDocument()
    })

    fireEvent.change(document.getElementById("rp-new-password")!, {
      target: { value: "NewSecret99!" },
    })
    fireEvent.submit(document.getElementById("reset-password-form")!)

    await waitFor(() => {
      expect(mockResetPassword).toHaveBeenCalledWith("tok123", "alice", "NewSecret99!")
    })
    expect(screen.getByText(/revokes all your API tokens/i)).toBeInTheDocument()
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/API tokens revoked/i) }))
    expect(mockLogin).toHaveBeenCalledWith("alice", "NewSecret99!")
    expect(navigate).toHaveBeenCalledWith(destination, { replace: true })
  })

  it("shows error message when resetPassword fails", async () => {
    const { FrontierAuthError } = await import("@/lib/frontier/auth")
    mockVerifyResetToken.mockResolvedValue(undefined)
    mockResetPassword.mockRejectedValue(new FrontierAuthError("Token expired", 400))

    renderReset()

    await waitFor(() => {
      expect(screen.getByLabelText("New password")).toBeInTheDocument()
    })

    fireEvent.change(document.getElementById("rp-new-password")!, {
      target: { value: "ValidPass1!" },
    })
    fireEvent.submit(document.getElementById("reset-password-form")!)

    await waitFor(() => {
      expect(screen.getByText("Token expired")).toBeInTheDocument()
    })
    expect(navigate).not.toHaveBeenCalled()
  })

  it("shows validation error when password is too short", async () => {
    mockVerifyResetToken.mockResolvedValue(undefined)
    renderReset()

    await waitFor(() => {
      expect(screen.getByLabelText("New password")).toBeInTheDocument()
    })

    fireEvent.change(document.getElementById("rp-new-password")!, {
      target: { value: "short" },
    })
    fireEvent.submit(document.getElementById("reset-password-form")!)

    await waitFor(() => {
      expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument()
    })
    expect(mockResetPassword).not.toHaveBeenCalled()
  })
})

describe("ResetPassword — recovery (TokenExpiredView) form", () => {
  it.each([undefined, "/join-org/invite-token", "/preferences/login-methods"])("preserves %s when reissuing an expired reset link", async (returnTo) => {
    const { FrontierAuthError } = await import("@/lib/frontier/auth")
    mockVerifyResetToken.mockRejectedValue(new FrontierAuthError("Invalid token", 400))
    mockRequestPasswordReset.mockResolvedValue(undefined)

    renderReset(`?token=tok123&username=alice${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ""}`)

    await waitFor(() => {
      expect(screen.getByLabelText("Email")).toBeInTheDocument()
    })

    fireEvent.change(screen.getByLabelText("Email"), {
      target: { value: "alice@example.com" },
    })
    fireEvent.submit(document.getElementById("token-expired-form")!)

    await waitFor(() => {
      expect(mockRequestPasswordReset).toHaveBeenCalledWith("alice@example.com", returnTo)
    })
    expect(screen.getByText(/new reset link has been sent/i)).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /back to app/i })).toHaveAttribute("href", returnTo ?? "/")
  })
})

// Recovery imports the shared signup validators, not the optional Google flow.
vi.mock("@/lib/frontier/google-login", () => ({
  googleRequest: async () => ({ enabled: false }),
  startGoogleLogin: vi.fn(),
}))

it("retries an unavailable verification without claiming the link expired", async () => {
  mockVerifyResetToken.mockRejectedValueOnce(new Error("network unavailable")).mockResolvedValueOnce(undefined)
  renderReset()
  expect(await screen.findByRole("alert")).toHaveTextContent("Check your connection")
  fireEvent.click(screen.getByRole("button",{name:"Retry"}))
  await waitFor(()=>expect(mockVerifyResetToken).toHaveBeenCalledTimes(2))
  expect(await screen.findByLabelText(/New password/i)).toBeVisible()
})

it("requests an authenticator or recovery code only when the reset requires it",async()=>{
 const {FrontierAuthError}=await import("@/lib/frontier/auth")
 mockVerifyResetToken.mockResolvedValue(undefined)
 mockResetPassword.mockRejectedValueOnce(new FrontierAuthError("Verification required",403)).mockResolvedValueOnce(undefined)
 mockLogin.mockResolvedValue({username:"alice",jwt:"jwt123"})
 renderReset()
 await screen.findByLabelText("New password")
 fireEvent.change(document.getElementById("rp-new-password")!,{target:{value:"ValidPass123!"}})
 fireEvent.submit(document.getElementById("reset-password-form")!)
 await screen.findByLabelText("Authenticator code")
 expect(mockLogin).not.toHaveBeenCalled()
 fireEvent.click(screen.getByRole("button",{name:"Use a recovery code"}))
 fireEvent.change(screen.getByLabelText("Recovery code"),{target:{value:"saved-recovery-code"}})
 fireEvent.submit(document.getElementById("reset-password-form")!)
 await waitFor(()=>expect(mockResetPassword).toHaveBeenLastCalledWith("tok123","alice","ValidPass123!","saved-recovery-code",true))
 await waitFor(()=>expect(mockLogin).toHaveBeenCalled())
})

it("keeps the revocation warning on a normal reset even with a setup query flag", async () => {
  mockVerifyResetToken.mockResolvedValueOnce({ setup: false })
  renderReset("?token=tok123&username=alice&setup=1")
  await screen.findByLabelText("New password")
  expect(screen.getByText(/revokes all your API tokens/)).toBeInTheDocument()
})

it("uses verified first-password setup even without a query flag", async () => {
  mockVerifyResetToken.mockResolvedValueOnce({ setup: true })
  renderReset()
  await screen.findByLabelText("New password")
  expect(screen.getByText("Choose your password")).toBeInTheDocument()
  expect(screen.queryByText(/revokes all your API tokens/)).toBeNull()
})

it("keeps reset success and the revocation notice when automatic login fails", async () => {
  const { FrontierAuthError } = await import("@/lib/frontier/auth")
  mockVerifyResetToken.mockResolvedValueOnce({ setup: false })
  mockResetPassword.mockResolvedValueOnce(undefined)
  mockLogin.mockRejectedValueOnce(new FrontierAuthError("Login unavailable", 403))
  renderReset("?token=tok123&username=alice&returnTo=%2Fpreferences%2Flogin-methods")
  fireEvent.change(await screen.findByLabelText("New password"), { target: { value: "NewSecret99!" } })
  fireEvent.submit(document.getElementById("reset-password-form")!)
  const link = await screen.findByRole("link", { name: "Log in" })
  expect(link).toHaveAttribute("href", "/login?reauth=1&next=%2Fpreferences%2Flogin-methods")
  expect(screen.getByText(/API tokens revoked/)).toBeInTheDocument()
  expect(screen.queryByLabelText("Authenticator code")).toBeNull()
  expect(screen.queryByLabelText("New password")).toBeNull()
  expect(mockResetPassword).toHaveBeenCalledOnce()
})

it("warns during setup when an integration is already connected", async () => {
  mockVerifyResetToken.mockResolvedValueOnce({ setup: true, hasActiveTokens: true })
  renderReset()
  await screen.findByLabelText("New password")
  expect(screen.getByText(/revokes all your API tokens/)).toBeInTheDocument()
})

it("offers a new link if the verified link expires during entry", async () => {
  const { FrontierAuthError } = await import("@/lib/frontier/auth")
  mockVerifyResetToken.mockResolvedValueOnce({ setup: false })
  mockResetPassword.mockRejectedValueOnce(new FrontierAuthError("Token expired", 400))
  renderReset()
  fireEvent.change(await screen.findByLabelText("New password"), { target: { value: "NewSecret99!" } })
  fireEvent.submit(document.getElementById("reset-password-form")!)
  expect(await screen.findByRole("button", { name: /request a new link/i })).toBeInTheDocument()
})

it("does not auto-login the previous account if the owner left during a slow reset", async () => {
  mockVerifyResetToken.mockResolvedValueOnce({ setup: false })
  let finish!: () => void
  const delayed = new Promise<void>(resolve => { finish = resolve })
  mockResetPassword.mockReturnValueOnce(delayed)
  const view = renderReset()
  fireEvent.change(await screen.findByLabelText("New password"), { target: { value: "NewSecret99!" } })
  fireEvent.submit(document.getElementById("reset-password-form")!)
  await waitFor(() => expect(mockResetPassword).toHaveBeenCalledOnce())
  view.unmount()
  finish()
  await delayed
  await Promise.resolve()
  expect(mockLogin).not.toHaveBeenCalled()
  expect(navigate).not.toHaveBeenCalled()
})
