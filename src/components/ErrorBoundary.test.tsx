/**
 * AQU-266: Tests for global error boundary + crash telemetry.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import type { ReactNode } from "react"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import "fake-indexeddb/auto"
import { holdDesktopUpdate } from "@/lib/offline/update-work"
import { ErrorBoundary } from "./ErrorBoundary"
import {
  CHUNK_FAILURE_EVENT,
  CHUNK_NOTICE_ID,
  __resetChunkFailureReportsForTests,
} from "@/lib/chunk-reload"

// ---------------------------------------------------------------------------
// Mock posthog so captureException calls are interceptable without a real
// PostHog key / network connection.
// ---------------------------------------------------------------------------
vi.mock("@/lib/posthog", () => ({
  default: { scope() { return { ...this, enabled: () => true } },
    captureException: vi.fn(),
    capture: vi.fn(),
  },
}))

import posthog from "@/lib/posthog"

// ---------------------------------------------------------------------------
// Helper: a component that always throws during render.
// ---------------------------------------------------------------------------
function AlwaysThrows(): never {
  throw new Error("test render error")
}

// Suppress React's console.error output for expected boundary errors.
let consoleErrorSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => Response.json({ sha: "abcdef1" })))
})
afterEach(() => {
  consoleErrorSpy.mockRestore()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

// ---------------------------------------------------------------------------
// Boundary rendering tests
// ---------------------------------------------------------------------------
describe("ErrorBoundary", () => {
  it("renders children when no error occurs", () => {
    render(
      <ErrorBoundary>
        <div data-testid="child">hello</div>
      </ErrorBoundary>,
    )
    expect(screen.getByTestId("child")).toBeInTheDocument()
  })

  it("renders the fallback screen when a child throws", () => {
    render(
      <ErrorBoundary>
        <AlwaysThrows />
      </ErrorBoundary>,
    )
    // Branded recovery screen must be visible (not white screen).
    expect(screen.getByText("Something went wrong")).toBeInTheDocument()
    expect(screen.getByText(/Retry this screen/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /reload/i })).toBeInTheDocument()
  })

  // AQU-642: the e2e Workspace page object races this hook against the first
  // cell row so a render throw in the editor fails as "editor crashed at
  // mount" instead of a bare 30-second `[data-cell-id]` locator timeout.
  // Changing either attribute silently blinds that guard, so pin both here.
  it("marks the fallback with the data-slot hook the e2e page object matches", () => {
    const { container } = render(
      <ErrorBoundary>
        <AlwaysThrows />
      </ErrorBoundary>,
    )
    const fallback = container.querySelector('[data-slot="error-boundary-fallback"]')
    expect(fallback).not.toBeNull()
    // Unlabelled boundaries report the same name crash telemetry uses.
    expect(fallback).toHaveAttribute("data-boundary", "root")
  })

  it("names the boundary in data-boundary so a crash says which surface threw", () => {
    const { container } = render(
      <ErrorBoundary label="project-workspace">
        <AlwaysThrows />
      </ErrorBoundary>,
    )
    expect(container.querySelector('[data-slot="error-boundary-fallback"]'))
      .toHaveAttribute("data-boundary", "project-workspace")
  })

  it("does not mark a healthy subtree with the crash hook", () => {
    const { container } = render(
      <ErrorBoundary>
        <div data-testid="child">hello</div>
      </ErrorBoundary>,
    )
    expect(container.querySelector('[data-slot="error-boundary-fallback"]')).toBeNull()
  })

  it("calls posthog.captureException once when a child throws", () => {
    render(
      <ErrorBoundary label="reference-panel">
        <AlwaysThrows />
      </ErrorBoundary>,
    )
    expect(posthog.captureException).toHaveBeenCalledOnce()
    // AQU-1572: flat — captureException's second argument *is* the property
    // bag, so these land as event properties, not under a nested `properties`.
    expect(posthog.captureException).toHaveBeenCalledWith(
      expect.objectContaining({ message: "test render error" }),
      expect.objectContaining({ source: "react_error_boundary", boundary: "reference-panel" }),
    )
  })

  it("can retry a transient render failure without a document reload", () => {
    let broken = true
    function Recoverable() {
      if (broken) throw Error("temporary")
      return <p>restored</p>
    }
    render(<ErrorBoundary><Recoverable /></ErrorBoundary>)
    broken = false
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    expect(screen.getByText("restored")).toBeVisible()
  })

  it("refuses a manual reload while work remains unresolved", async () => {
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {})
    const release = holdDesktopUpdate()
    try {
      render(<ErrorBoundary><AlwaysThrows /></ErrorBoundary>)
      fireEvent.click(screen.getByRole("button", { name: "Reload" }))
      expect(await screen.findByRole("status")).toHaveTextContent("local changes")
      expect(reload).not.toHaveBeenCalled()
    } finally {
      release()
      reload.mockRestore()
    }
  })

  it("reload button calls window.location.reload", async () => {
    const reloadSpy = vi.fn()
    Object.defineProperty(window, "location", {
      value: { ...window.location, reload: reloadSpy },
      writable: true,
    })

    render(
      <ErrorBoundary>
        <AlwaysThrows />
      </ErrorBoundary>,
    )
    const button = screen.getByRole("button", { name: /reload/i })
    fireEvent.click(button)
    await waitFor(() => expect(reloadSpy).toHaveBeenCalledOnce())
  })
})

// ---------------------------------------------------------------------------
// Window global handler tests. AQU-1572: on the web, posthog-js's
// `capture_exceptions` already reports uncaught errors and rejections, so these
// handlers must not capture as well (every error landed twice). In the Tauri
// desktop shell its autocapture script is blocked by CSP, so there they are the
// one capture. Either way they still drive chunk-reload recovery.
// ---------------------------------------------------------------------------
describe("window error handlers", () => {
  function dispatchError(err: Error) {
    window.dispatchEvent(new ErrorEvent("error", { error: err, message: err.message }))
  }

  function dispatchRejection(reason: unknown) {
    // happy-dom does not expose PromiseRejectionEvent; synthesise via CustomEvent
    // so the listener receives the same shape our handler expects (event.reason).
    window.dispatchEvent(Object.assign(new CustomEvent("unhandledrejection"), { reason }))
  }

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI__
  })

  it("does not capture an uncaught error on the web — PostHog autocapture owns it", () => {
    dispatchError(new Error("global error"))
    expect(posthog.captureException).not.toHaveBeenCalled()
  })

  it("does not capture an unhandled rejection on the web — PostHog autocapture owns it", () => {
    dispatchRejection(new Error("rejection error"))
    expect(posthog.captureException).not.toHaveBeenCalled()
  })

  it("does not attribute unowned desktop background errors to the active account", () => {
    ;(window as unknown as Record<string, unknown>).__TAURI__ = {}
    const err = new Error("global error")
    const rejection = new Error("rejection error")
    dispatchError(err)
    dispatchRejection(rejection)
    expect(posthog.captureException).not.toHaveBeenCalled()
  })

  it("still reloads once for a stale chunk reported as an uncaught error or rejection", async () => {
    sessionStorage.clear()
    const reloadSpy = vi.fn()
    Object.defineProperty(window, "location", {
      value: { ...window.location, reload: reloadSpy },
      writable: true,
    })
    dispatchError(new Error("Failed to fetch dynamically imported module: /assets/a-1.js"))
    dispatchRejection(new Error("Failed to fetch dynamically imported module: /assets/b-2.js"))
    await waitFor(() => expect(reloadSpy).toHaveBeenCalledTimes(2))
    expect(posthog.captureException).not.toHaveBeenCalled()
    document.getElementById(CHUNK_NOTICE_ID)?.remove()
  })
})

// ---------------------------------------------------------------------------
// Chunk-load recovery (RES-3 / audit QW-4 / AQU-1405): stale lazy chunks after
// a redeploy get ONE automatic reload per failing chunk URL, then the "App
// updated" fallback. The guard itself is unit-tested in
// src/lib/chunk-reload.test.ts; these pin the boundary's wiring to it.
// ---------------------------------------------------------------------------
describe("chunk-load recovery", () => {
  const CHUNK_URL = "/assets/app-chunk-BfoUWN3w.js"

  function ThrowsChunkError(): ReactNode {
    throw new Error(`Failed to fetch dynamically imported module: ${CHUNK_URL}`)
  }

  beforeEach(() => {
    sessionStorage.clear()
  })

  it("reloads once on the first failure of a chunk", async () => {
    const reloadSpy = vi.fn()
    Object.defineProperty(window, "location", {
      value: { ...window.location, reload: reloadSpy },
      writable: true,
    })
    render(
      <ErrorBoundary>
        <ThrowsChunkError />
      </ErrorBoundary>,
    )
    await waitFor(() => expect(reloadSpy).toHaveBeenCalledOnce())
    expect(sessionStorage.getItem("aq:chunk-reload-attempted")).toBe(JSON.stringify([CHUNK_URL]))
  })

  it("shows the 'App updated' fallback instead of reload-looping on the same chunk", () => {
    sessionStorage.setItem("aq:chunk-reload-attempted", JSON.stringify([CHUNK_URL]))
    const reloadSpy = vi.fn()
    Object.defineProperty(window, "location", {
      value: { ...window.location, reload: reloadSpy },
      writable: true,
    })
    render(
      <ErrorBoundary>
        <ThrowsChunkError />
      </ErrorBoundary>,
    )
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(screen.getByText(/app updated/i)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /reload/i })).toBeInTheDocument()
  })

  it("non-chunk errors do not consume the chunk-reload guard", () => {
    render(
      <ErrorBoundary>
        <AlwaysThrows />
      </ErrorBoundary>,
    )
    expect(sessionStorage.getItem("aq:chunk-reload-attempted")).toBeNull()
    expect(screen.getByText("Something went wrong")).toBeInTheDocument()
  })
})


// ---------------------------------------------------------------------------
// AQU-1966: `vite:preloadError`. The `error`/`unhandledrejection` handlers
// above only see a chunk failure nobody caught. The app's exporters, denoiser
// and sync helpers all `await import(…)` inside their own try/catch, so after a
// deploy their rejection never reaches `window` and the user was shown "export
// failed" rather than "the app updated". Vite fires this event from the preload
// helper before the caller sees the rejection, so these pin the only hook that
// covers a locally-handled dynamic import.
// ---------------------------------------------------------------------------
describe("vite:preloadError", () => {
  const CHUNK = "/assets/exporter-docx-BfoUWN3w.js"

  function dispatchPreloadError(payload: unknown) {
    window.dispatchEvent(
      Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload }),
    )
  }

  function stubReload() {
    const reloadSpy = vi.fn()
    Object.defineProperty(window, "location", {
      value: { ...window.location, reload: reloadSpy },
      writable: true,
    })
    return reloadSpy
  }

  beforeEach(() => {
    sessionStorage.clear()
    __resetChunkFailureReportsForTests()
  })

  afterEach(() => {
    document.getElementById(CHUNK_NOTICE_ID)?.remove()
  })

  it("does not reload a 26-hour tab when an import fails during editing or after the editor unmounts", async () => {
    const reload = stubReload()
    const release = holdDesktopUpdate()
    try { dispatchPreloadError(new Error("Loading chunk " + CHUNK)) }
    finally { release() }
    dispatchPreloadError(new Error("Loading chunk " + CHUNK))
    expect(posthog.capture).toHaveBeenCalledWith(CHUNK_FAILURE_EVENT, { chunk: CHUNK, recovered: false }, expect.anything())
    expect(sessionStorage.getItem("aq:chunk-reload-attempted")).toBeNull()
    expect(reload).not.toHaveBeenCalled()
  })

  it("refuses a reload if input starts and finishes during the host check", async () => {
    const reload = stubReload()
    const { trackUpdateInput } = await import("@/lib/offline/update-blockers")
    const stop = trackUpdateInput()
    try {
      dispatchPreloadError(new Error("Loading chunk " + CHUNK))
      fireEvent.input(document.body)
      await waitFor(() => expect(posthog.capture).toHaveBeenCalledWith(
        CHUNK_FAILURE_EVENT, { chunk: CHUNK, recovered: false }, expect.anything(),
      ))
      expect(reload).not.toHaveBeenCalled()
    } finally { stop() }
  })

  it("retains a pending recovery journal when a stale asset fails", () => {
    const key = "aquilla:outbox-recovery:v1:pending"
    localStorage.setItem(key, "unverified")
    try {
      const reload = stubReload()
      dispatchPreloadError(new Error("Loading chunk " + CHUNK))
      expect(posthog.capture).toHaveBeenCalledWith(CHUNK_FAILURE_EVENT, { chunk: CHUNK, recovered: false }, expect.anything())
      expect(reload).not.toHaveBeenCalled()
      expect(localStorage.getItem(key)).toBe("unverified")
    } finally { localStorage.removeItem(key) }
  })

  it("recovers a stale chunk even though the caller swallowed the rejection", async () => {
    const reloadSpy = stubReload()
    dispatchPreloadError(new Error(`Failed to fetch dynamically imported module: ${CHUNK}`))
    await waitFor(() => expect(reloadSpy).toHaveBeenCalledOnce())
    expect(document.getElementById(CHUNK_NOTICE_ID)).not.toBeNull()
  })

  it("counts the failure under the tagged event, beacon-sent to survive the reload", async () => {
    stubReload()
    dispatchPreloadError(new Error(`Failed to fetch dynamically imported module: ${CHUNK}`))
    await waitFor(() => expect(posthog.capture).toHaveBeenCalledWith(
      CHUNK_FAILURE_EVENT,
      { chunk: CHUNK, recovered: true },
      { transport: "sendBeacon" },
    ))
  })

  it("leaves a preload failure that is not a chunk error alone", () => {
    const reloadSpy = stubReload()
    dispatchPreloadError(new Error("NetworkError when attempting to fetch resource"))
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(posthog.capture).not.toHaveBeenCalled()
  })

  it("survives an event with no payload rather than throwing in the listener", () => {
    const reloadSpy = stubReload()
    expect(() => dispatchPreloadError(undefined)).not.toThrow()
    expect(reloadSpy).not.toHaveBeenCalled()
  })
})

// AQU-2377: do not mistake first-use asset downloads for app crashes or deploys.
describe("offline screen assets", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("does not trust online=true when the app host is unreachable, then recovers without an online event", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true)
    const request = vi.mocked(fetch).mockRejectedValue(new TypeError("Network unavailable"))
    const reload = vi.fn()
    Object.defineProperty(window, "location", { value: { ...window.location, reload }, writable: true })
    sessionStorage.clear()
    function MissingAsset(): never { throw new Error("Unable to preload CSS for /assets/safari.css") }
    render(<ErrorBoundary><MissingAsset /></ErrorBoundary>)
    await screen.findByText("Connect to load this screen")
    const button = screen.getByRole("button", { name: "Reload" })
    expect(button).toBeDisabled()
    expect(reload).not.toHaveBeenCalled()
    expect(sessionStorage.getItem("aq:chunk-reload-attempted")).toBeNull()
    request.mockImplementation(async () => Response.json({ sha: "abcdef1" }))
    fireEvent(window, new Event("focus"))
    await waitFor(() => expect(button).toBeEnabled())
    expect(reload).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  })

  it.each([
    "Unable to preload CSS for https://app.test/assets/editor.css",
    "Failed to fetch dynamically imported module: https://app.test/assets/editor.js",
  ])("waits for connectivity and explicit reload: %s", async message => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    const reload = vi.fn()
    Object.defineProperty(window, "location", { value: { ...window.location, reload }, writable: true })
    function MissingAsset(): never { throw new Error(message) }
    render(<ErrorBoundary><MissingAsset /></ErrorBoundary>)
    expect(screen.getByText("Connect to load this screen")).toBeInTheDocument()
    const button = screen.getByRole("button", { name: "Reload" })
    expect(button).toBeDisabled()
    expect(reload).not.toHaveBeenCalled()
    online.mockReturnValue(true)
    fireEvent(window, new Event("online"))
    expect(button).toBeEnabled()
    expect(screen.getByText(/Your browser is back online/)).toBeInTheDocument()
    expect(reload).not.toHaveBeenCalled()
    online.mockReturnValue(false)
    fireEvent(window, new Event("offline"))
    expect(button).toBeDisabled()
    online.mockReturnValue(true)
    fireEvent(window, new Event("online"))
    fireEvent.click(button)
    await waitFor(() => expect(reload).toHaveBeenCalledOnce())
  })

  it("keeps ordinary offline render exceptions on the crash path", () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    render(<ErrorBoundary><AlwaysThrows /></ErrorBoundary>)
    expect(screen.getByText("Something went wrong")).toBeInTheDocument()
    expect(screen.queryByText("Connect to load this screen")).not.toBeInTheDocument()
  })
})
