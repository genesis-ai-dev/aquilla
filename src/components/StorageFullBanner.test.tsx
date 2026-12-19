/**
 * AQU-1865: the one thing the user has to be told about a full disk.
 *
 * The caches bound and evict themselves and the outbox keeps taking edits, so
 * nothing breaks when storage runs out — which is exactly why this notice
 * matters: the only visible symptom is that every file open got slower, and only
 * the person at the keyboard can free the disk. It must appear when pressure is
 * real, stay out of the way otherwise, and not come back once dismissed.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { StorageFullBanner } from "./StorageFullBanner"
import {
  __resetStoragePressureForTests,
  markStorageQuotaExceeded,
} from "@/lib/storage/storage-pressure"
import {
  __resetOpfsAvailabilityForTests,
  markOpfsUnavailable,
} from "@/lib/storage/opfs-availability"
import {
  __resetUpdateSpaceForTests,
  publishUpdateSpace,
} from "@/lib/offline/update-space"

let session: { jwt: string; username: string; createdAt: string } | null = null
let loading = false

vi.mock("@/hooks/useAccounts", () => ({
  useAccounts: () => ({ active: session, loading }),
}))

// A dismissal is remembered per login (username + session start), in memory as
// well as in sessionStorage, so each test needs its own identity — otherwise the
// dismissal asserted below silently suppresses the banner in the next test.
let logins = 0
function signIn(username: string): { jwt: string; username: string; createdAt: string } {
  logins += 1
  return { jwt: `jwt-${logins}`, username, createdAt: `2026-10-12T00:00:0${logins}Z` }
}

beforeEach(() => {
  session = signIn("alice")
  loading = false
  // No estimate API: the banner must then depend solely on a real quota failure,
  // which is the signal this suite drives.
  Object.defineProperty(navigator, "storage", { value: {}, configurable: true, writable: true })
  window.sessionStorage.clear()
})

afterEach(() => {
  __resetStoragePressureForTests()
  __resetOpfsAvailabilityForTests()
  __resetUpdateSpaceForTests()
  vi.restoreAllMocks()
})

const message = /device is almost out of storage/i

describe("StorageFullBanner", () => {
  it("says nothing while there is room", () => {
    render(<StorageFullBanner />)
    expect(screen.queryByText(message)).toBeNull()
  })

  it("warns once a storage write has actually failed", async () => {
    render(<StorageFullBanner />)
    await act(async () => { markStorageQuotaExceeded() })
    expect(screen.getByText(message)).toBeInTheDocument()
    // The reassurance is the point: work is still being saved.
    expect(screen.getByText(/still saves and syncs/i)).toBeInTheDocument()
  })

  it("stays dismissed for the rest of the session", async () => {
    const { unmount } = render(<StorageFullBanner />)
    await act(async () => { markStorageQuotaExceeded() })
    await userEvent.click(screen.getByRole("button", { name: /dismiss/i }))
    expect(screen.queryByText(message)).toBeNull()

    // A remount — a route change, say — must not resurrect it.
    unmount()
    render(<StorageFullBanner />)
    expect(screen.queryByText(message)).toBeNull()
  })

  it("holds off until the session has resolved", async () => {
    loading = true
    const { rerender } = render(<StorageFullBanner />)
    await act(async () => { markStorageQuotaExceeded() })
    expect(screen.queryByText(message)).toBeNull()

    loading = false
    rerender(<StorageFullBanner />)
    expect(screen.getByText(message)).toBeInTheDocument()
  })

  it("yields to the private-mode banner, which explains the same symptom", async () => {
    // Both pin to the top of the viewport; two stacked banners is a bug, and
    // "private browsing is restricting storage" is the more specific message.
    markOpfsUnavailable()
    render(<StorageFullBanner />)
    await act(async () => { markStorageQuotaExceeded() })
    expect(screen.queryByText(message)).toBeNull()
  })

  it("re-arms for a different account in the same tab", async () => {
    const first = render(<StorageFullBanner />)
    await act(async () => { markStorageQuotaExceeded() })
    await userEvent.click(screen.getByRole("button", { name: /dismiss/i }))
    first.unmount()

    session = signIn("bob")
    render(<StorageFullBanner />)
    expect(screen.getByText(message)).toBeInTheDocument()
  })
})

/**
 * AQU-2982: the same banner carries the second, more specific thing a full disk
 * can cost — a desktop update that cannot fit. It has to name the volume and the
 * number of bytes to free, rewrite itself as that number moves, and never grow a
 * Retry button: the readiness is rechecked on its own and the update resumes.
 */
const MB = 1024 * 1024

function shortOn(volume: string, shortfallBytes: number) {
  return {
    kind: "short" as const,
    volume,
    requiredBytes: 350 * MB,
    freeBytes: 350 * MB - shortfallBytes,
    shortfallBytes,
  }
}

describe("StorageFullBanner — an update that will not fit", () => {
  it("names the volume and how much to free", async () => {
    render(<StorageFullBanner />)
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 230 * MB)) })
    expect(screen.getByText(/enough room on Macintosh HD/i)).toBeInTheDocument()
    expect(screen.getByText(/230.0 MB/)).toBeInTheDocument()
    expect(screen.getByText(/carries on by itself/i)).toBeInTheDocument()
  })

  it("offers nothing to click but dismiss — no Retry", async () => {
    render(<StorageFullBanner />)
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 230 * MB)) })
    const buttons = screen.getAllByRole("button")
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toHaveAccessibleName(/dismiss/i)
  })

  it("takes the line from the generic storage warning, which has nothing to act on", async () => {
    render(<StorageFullBanner />)
    await act(async () => { markStorageQuotaExceeded() })
    expect(screen.getByText(message)).toBeInTheDocument()
    await act(async () => { publishUpdateSpace(shortOn("Data", 12 * MB)) })
    expect(screen.queryByText(message)).toBeNull()
    expect(screen.getByText(/enough room on Data/i)).toBeInTheDocument()
  })

  it("rewrites the shortfall in place as the user frees space, without a second banner", async () => {
    render(<StorageFullBanner />)
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 230 * MB)) })
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 40 * MB)) })
    expect(screen.getAllByText(/enough room on Macintosh HD/i)).toHaveLength(1)
    expect(screen.getByText(/40.0 MB/)).toBeInTheDocument()
    expect(screen.queryByText(/230.0 MB/)).toBeNull()
  })

  it("goes away by itself once there is room", async () => {
    render(<StorageFullBanner />)
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 230 * MB)) })
    await act(async () => { publishUpdateSpace({ kind: "ready" }) })
    expect(screen.queryByText(/enough room/i)).toBeNull()
  })

  it("says the update is waiting when the volume cannot be sized at all", async () => {
    render(<StorageFullBanner />)
    await act(async () => { publishUpdateSpace({ kind: "unknown", volume: "Data" }) })
    expect(screen.getByText(/free space on Data can't be checked/i)).toBeInTheDocument()
  })

  it("stays dismissed while the same volume is short, and re-arms for a different one", async () => {
    render(<StorageFullBanner />)
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 230 * MB)) })
    await userEvent.click(screen.getByRole("button", { name: /dismiss/i }))

    // A shortfall that moves must not nag the user who already dismissed it.
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 40 * MB)) })
    expect(screen.queryByText(/enough room/i)).toBeNull()

    // A volume they were never warned about is news.
    await act(async () => { publishUpdateSpace(shortOn("Data", 9 * MB)) })
    expect(screen.getByText(/enough room on Data/i)).toBeInTheDocument()
  })

  it("is said even in private browsing, where the generic warning yields", async () => {
    // The yield exists because two banners pin to the same edge; a desktop
    // update that cannot fit is the one of the two with an action in it. In a
    // private browser there are no reported volumes to be short of anyway, so
    // in practice this pair does not arise.
    markOpfsUnavailable()
    render(<StorageFullBanner />)
    await act(async () => { markStorageQuotaExceeded() })
    expect(screen.queryByText(message)).toBeNull()
    await act(async () => { publishUpdateSpace(shortOn("Macintosh HD", 230 * MB)) })
    expect(screen.getByText(/enough room on Macintosh HD/i)).toBeInTheDocument()
  })
})
