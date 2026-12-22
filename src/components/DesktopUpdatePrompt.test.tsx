import { observeDeployment } from "@/lib/release-hints"
import { makeInMemoryAdapter } from "@livestore/adapter-web"
import { createStorePromise, type Store } from "@livestore/livestore"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Toaster, toast } from "@/components/ui/toast"
import type { BundleEventName, BundleEventPayloads, StagedBundle } from "@/lib/offline/bundle-update"
import { events, schema } from "@/lib/offline/schema"
import { __resetUpdateSpaceForTests } from "@/lib/offline/update-space"
import { DesktopUpdatePrompt, type DesktopUpdateCommands } from "./DesktopUpdatePrompt"

const capacity = vi.hoisted(() => vi.fn())
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, ...args: unknown[]) => command === "update_space_report" ? Promise.resolve([]) : capacity(command, ...args),
}))

let store: Store<typeof schema> | null
let storeLoading: boolean
let online: boolean | null
let focused = true
let coordinated = true
let storeId = 0
let outbox: { count: number; failed: number; verificationHold?: { projectId: string } } = { count: 0, failed: 0 }
let outboxUnreadable = false
let ownerVersion = 0
let reads = 0
let blocked: Promise<void> | undefined
const outboxListeners = new Set<() => void>()

function setOutbox(next: { count: number; failed: number }) {
  outbox = next
  for (const listener of outboxListeners) listener()
}

vi.mock("@/hooks/useDesktopUpdateActivity", () => ({ useDesktopUpdateActivity: () => ({ active: focused, coordinated }) }))
const ready = vi.fn(async () => true)
vi.mock("@/lib/offline/device-update-gate", () => ({ deviceReadyForUpdate: () => ready() }))
vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))
vi.mock("@/lib/offline/connectivity", () => ({ useConnectivity: () => online }))
vi.mock("@/context/OfflineStoreContext", () => ({
  useOfflineStore: () => ({ store, loading: storeLoading, error: null }),
  OfflineStoreProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock("@/lib/sync/outbox", () => ({
  retryRecoveryJournal: vi.fn(async () => {}),
  getActiveOutboxOwnerVersion: () => ownerVersion,
  readUpdateOutboxCounts: async () => {
    reads++
    if (blocked) await blocked
    if (outboxUnreadable) throw new Error("IndexedDB unavailable")
    return outbox
  },
  subscribeToOutbox: (listener: () => void) => {
    outboxListeners.add(listener)
    return () => outboxListeners.delete(listener)
  },
}))

const queued = (id: string) =>
  events.eventQueued({
    id,
    projectId: "proj1",
    fileId: "file1",
    cellId: "GEN 1:1",
    kind: "target.cell.commit",
    payload: { text: "En el principio" },
    parentId: null,
    author: "dev@local.test",
    schemaVersion: 1,
    clientTs: new Date("2026-01-01T00:00:00Z"),
    createdAt: new Date("2026-01-01T00:00:00Z"),
  })

beforeEach(async () => {
  storeId += 1
  online = true
  focused = true
  coordinated = true
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused)
  storeLoading = false
  outbox = { count: 0, failed: 0 }
  outboxUnreadable = false
  outboxListeners.clear()
  store = await createStorePromise({
    schema,
    storeId: `update-prompt-${storeId}`,
    adapter: makeInMemoryAdapter(),
    disableDevtools: true,
    batchUpdates: (run) => run(),
  })
})

afterEach(() => {
  toast.close()
  __resetUpdateSpaceForTests()
  vi.restoreAllMocks()
})

type BundleListeners = { [Name in BundleEventName]: Set<(payload: BundleEventPayloads[Name]) => void> }

type FakeCommands = DesktopUpdateCommands & {
  download: ReturnType<typeof vi.fn>
  install: ReturnType<typeof vi.fn>
  checkBundle: ReturnType<typeof vi.fn>
  restart: ReturnType<typeof vi.fn>
  /** Fires a shell event into whatever the component subscribed. */
  emit: <Name extends BundleEventName>(name: Name, payload: BundleEventPayloads[Name]) => void
}

function fakeCommands(version: string | null = "1.2.0", staged: StagedBundle | null = null): FakeCommands {
  const listeners: BundleListeners = {
    "bundle://staged": new Set(),
    "bundle://superseded": new Set(),
    "bundle://shell-outdated": new Set(),
    "bundle://rolled-back": new Set(),
  }
  return {
    download: vi.fn(async () => (version ? { version, notes: null } : null)),
    install: vi.fn(async () => {}),
    checkBundle: vi.fn(async () => staged),
    restart: vi.fn(async () => {}),
    subscribe: (name, onEvent) => {
      const set = listeners[name] as Set<typeof onEvent>
      set.add(onEvent)
      return () => set.delete(onEvent)
    },
    emit: (name, payload) => {
      for (const listener of listeners[name]) listener(payload)
    },
  }
}

const STAGED: StagedBundle = { version: "2026.11.05.03", sha: "abc123" }

function renderPrompt(
  commands: DesktopUpdateCommands,
  graceMs = 60_000,
  bundleRecheckMs?: number,
  spaceRecheckMs?: number,
) {
  return render(
    <>
      <Toaster />
      <DesktopUpdatePrompt
        commands={commands}
        graceMs={graceMs}
        bundleRecheckMs={bundleRecheckMs}
        spaceRecheckMs={spaceRecheckMs}
      />
    </>,
  )
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))

describe("DesktopUpdatePrompt", () => {
  it("checks again before shutdown if storage filled after the offer", async () => {
    const commands = fakeCommands()
    commands.download.mockResolvedValue({ version: "1.2.0", notes: null, checksStorage: true })
    capacity.mockResolvedValueOnce(null).mockResolvedValueOnce({ drive: "temporary", bytes: 230_000_000 })
    renderPrompt(commands)
    const button = await screen.findByRole("button", { name: "Restart to update" })
    await userEvent.click(button)
    await waitFor(() => expect(capacity).toHaveBeenCalledTimes(2))
    expect(capacity).toHaveBeenLastCalledWith("check_installer_space", { version: "1.2.0" })
    expect(commands.install).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull())
  })

  it("starts neither channel without focus and checks once on return", async () => {
    focused = false
    const commands = fakeCommands(null)
    const view = render(<DesktopUpdatePrompt commands={commands} />)
    await settle()
    expect(commands.checkBundle).not.toHaveBeenCalled()
    expect(commands.download).not.toHaveBeenCalled()
    focused = true
    view.rerender(<DesktopUpdatePrompt commands={commands} />)
    await waitFor(() => expect(commands.checkBundle).toHaveBeenCalledOnce())
    expect(commands.download).toHaveBeenCalledOnce()
  })

  it.each([true, false])("checks the bundle every five minutes without polling the installer (coordinated=%s)", async (supported) => {
    coordinated = supported
    const commands = fakeCommands(null)
    vi.useFakeTimers()
    try {
      const view = renderPrompt(commands)
      const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
      await advance(0)
      expect(commands.checkBundle).toHaveBeenCalledOnce()
      await advance(299_999)
      expect(commands.checkBundle).toHaveBeenCalledOnce()
      await advance(1)
      expect(commands.checkBundle).toHaveBeenCalledTimes(2)
      await advance(600_000)
      expect(commands.checkBundle).toHaveBeenCalledTimes(4)
      expect(commands.download).toHaveBeenCalledOnce()
      view.unmount()
      await advance(300_000)
      expect(commands.checkBundle).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks the bundle feed once per worker change without starting another native check", async () => {
    const commands = fakeCommands(null)
    renderPrompt(commands)
    await waitFor(() => expect(commands.checkBundle).toHaveBeenCalledOnce())
    vi.spyOn(Math, "random").mockReturnValue(0)
    act(() => observeDeployment("001122aabb11"))
    await waitFor(() => expect(commands.checkBundle).toHaveBeenCalledTimes(2))
    act(() => observeDeployment("001122aabb11"))
    await settle()
    expect(commands.checkBundle).toHaveBeenCalledTimes(2)
    expect(commands.download).toHaveBeenCalledOnce()
    expect(commands.restart).not.toHaveBeenCalled()
  })

  it("keeps the original deadlines while switching windows on a coordinated shell", async () => {
    const commands = fakeCommands(null)
    vi.useFakeTimers()
    try {
      const view = render(<DesktopUpdatePrompt commands={commands} />)
      const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
      await advance(60_000)
      for (focused of [false, true, false, true]) {
        view.rerender(<DesktopUpdatePrompt commands={commands} />)
        await advance(0)
      }
      await advance(239_999)
      expect(commands.checkBundle).toHaveBeenCalledOnce()
      await advance(1)
      expect(commands.checkBundle).toHaveBeenCalledTimes(2)
      expect(commands.download).toHaveBeenCalledOnce()
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps legacy archive and installer intervals across repeated focus changes", async () => {
    coordinated = false
    const commands = fakeCommands(null)
    const view = render(<DesktopUpdatePrompt commands={commands} />)
    await waitFor(() => expect(commands.checkBundle).toHaveBeenCalledOnce())
    act(() => observeDeployment("001122aabb12"))
    for (focused of [false, true, false, true]) {
      view.rerender(<DesktopUpdatePrompt commands={commands} />)
      await settle()
    }
    expect(commands.checkBundle).toHaveBeenCalledOnce()
    expect(commands.download).toHaveBeenCalledOnce()
  })

  it("keeps one pending check per channel across coordinator replacements", async () => {
    const commands = fakeCommands(null)
    let finish!: () => void
    const pending = new Promise<null>(done => { finish = () => done(null) })
    commands.checkBundle.mockReturnValue(pending)
    commands.download.mockReturnValue(pending)
    const view = render(<DesktopUpdatePrompt commands={commands} />)
    await waitFor(() => expect(commands.download).toHaveBeenCalledOnce())
    for (focused of [false, true]) {
      view.rerender(<DesktopUpdatePrompt commands={commands} />)
      await settle()
    }
    expect(commands.checkBundle).toHaveBeenCalledOnce()
    expect(commands.download).toHaveBeenCalledOnce()
    await act(async () => finish())
  })

  // AQU-2988: a flapping connection used to rebuild the coordinator on every edge, and
  // each rebuild checked at once — so a reconnect storm pulled one archive per edge.
  it("collapses a reconnect storm into the one check the cadence allows", async () => {
    const commands = fakeCommands(null, STAGED)
    const view = renderPrompt(commands)
    await settle()
    expect(commands.checkBundle).toHaveBeenCalledTimes(1)

    const flip = (next: boolean) => {
      online = next
      act(() =>
        view.rerender(
          <>
            <Toaster />
            <DesktopUpdatePrompt commands={commands} graceMs={60_000} />
          </>,
        ),
      )
    }
    for (let i = 0; i < 4; i += 1) {
      flip(false)
      flip(true)
    }
    await settle()

    expect(commands.checkBundle).toHaveBeenCalledTimes(1)
    expect(commands.download).toHaveBeenCalledTimes(1)
  })

  it("does not check for updates while offline", async () => {
    online = false
    const commands = fakeCommands()
    renderPrompt(commands)
    await settle()
    expect(commands.download).not.toHaveBeenCalled()
  })

  it("shows nothing when the app is up to date", async () => {
    const commands = fakeCommands(null)
    renderPrompt(commands)
    await waitFor(() => expect(commands.download).toHaveBeenCalled())
    await settle()
    expect(document.querySelector('[data-slot="toast"]')).toBeNull()
  })

  it("offers the update straight away when nothing is queued", async () => {
    const user = userEvent.setup()
    const commands = fakeCommands()
    renderPrompt(commands)

    expect(await screen.findByText("Aquilla 1.2.0 is ready to install.")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Restart to update" }))
    expect(commands.install).toHaveBeenCalledTimes(1)
  })

  it("holds the update while offline edits are still sending, then offers it once they land", async () => {
    store!.commit(queued("q1"))
    const commands = fakeCommands()
    renderPrompt(commands)
    await waitFor(() => expect(commands.download).toHaveBeenCalled())
    await settle()
    expect(screen.queryByText(/is ready/)).toBeNull()

    act(() => store!.commit(events.eventDequeued({ id: "q1" })))
    expect(await screen.findByText("Aquilla 1.2.0 is ready to install.")).toBeInTheDocument()
    expect(commands.install).not.toHaveBeenCalled()
  })

  it("withdraws a shown offer when a new edit is queued", async () => {
    const commands = fakeCommands()
    renderPrompt(commands)
    expect(await screen.findByText("Aquilla 1.2.0 is ready to install.")).toBeInTheDocument()

    act(() => store!.commit(queued("q1")))
    await waitFor(() => expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull())
  })

  it("never bypasses a backlog after the grace period", async () => {
    store!.commit(queued("q1"), queued("q2"))
    const commands = fakeCommands()
    renderPrompt(commands, 50)

    expect(await screen.findByText(/2 changes haven't reached the server yet/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull()
    expect(commands.install).not.toHaveBeenCalled()
  })

  it("explains failed edits without offering an unsafe restart", async () => {
    store!.commit(queued("q1"))
    store!.commit(events.eventQueueStatusSet({ id: "q1", status: "failed" }))
    renderPrompt(fakeCommands())
    expect(await screen.findByText(/1 change hasn't reached the server — it was refused/)).toBeInTheDocument()
    // A refused edit isn't retried after the restart, so don't promise it.
    expect(screen.queryByText(/sends after the restart/)).toBeNull()
  })

  it("holds the update while the offline store is still booting", async () => {
    store = null
    storeLoading = true
    const commands = fakeCommands()
    renderPrompt(commands)
    await waitFor(() => expect(commands.download).toHaveBeenCalled())
    await settle()
    expect(document.querySelector('[data-slot="toast"]')).toBeNull()
  })

  it("holds the update without claiming the state of local edits when the offline store failed to boot", async () => {
    store = null
    const commands = fakeCommands()
    renderPrompt(commands)

    expect(await screen.findByText("Update paused")).toBeInTheDocument()
    expect(screen.getByText(/couldn’t check for unsent changes/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Update now" })).toBeNull()
    expect(commands.install).not.toHaveBeenCalled()
  })

  it("holds the update while the IndexedDB outbox still has edits, then offers it once they land", async () => {
    outbox = { count: 1, failed: 0 }
    const commands = fakeCommands()
    renderPrompt(commands)
    await waitFor(() => expect(commands.download).toHaveBeenCalled())
    await settle()
    expect(screen.queryByText(/is ready/)).toBeNull()

    act(() => setOutbox({ count: 0, failed: 0 }))
    expect(await screen.findByText("Aquilla 1.2.0 is ready to install.")).toBeInTheDocument()
  })

  it("explains verification holds and clears the warning when sync finishes", async () => {
    outbox = { count: 2, failed: 0, verificationHold: { projectId: "project" } }
    renderPrompt(fakeCommands(), 20)
    expect(await screen.findByText(/2 changes.*Admin verification is required/)).toBeInTheDocument()
    expect(screen.queryByText(/send after the restart/)).toBeNull()
    expect(screen.getByRole("button", { name: "Verify to sync" })).toBeInTheDocument()
    act(() => setOutbox({ count: 0, failed: 0 }))
    expect(await screen.findByRole("button", { name: "Restart to update" })).toBeInTheDocument()
    expect(screen.queryByText(/Admin verification is required/)).toBeNull()
  })

  it("counts both queues in the Update now warning", async () => {
    store!.commit(queued("q1"))
    outbox = { count: 2, failed: 0 }
    renderPrompt(fakeCommands(), 50)
    expect(await screen.findByText(/3 changes haven't reached the server yet/)).toBeInTheDocument()
  })

  it("says refused changes won't send on their own when the outbox has a failed edit", async () => {
    store!.commit(queued("q1"))
    outbox = { count: 2, failed: 1 }
    renderPrompt(fakeCommands())
    expect(await screen.findByText(/3 changes haven't reached the server, and some were refused/)).toBeInTheDocument()
    expect(screen.queryByText(/send after the restart/)).toBeNull()
  })

  it("holds the update without claiming the state of local edits when the outbox can't be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    outboxUnreadable = true
    renderPrompt(fakeCommands())

    expect(await screen.findByText("Update paused")).toBeInTheDocument()
    expect(screen.getByText(/couldn’t check for unsent changes/)).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull()
  })

  it("rechecks after storage recovers without another write or an app restart", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    outboxUnreadable = true
    renderPrompt(fakeCommands())
    await screen.findByText(/couldn’t check for unsent changes/)
    outboxUnreadable = false
    act(() => window.dispatchEvent(new Event("focus")))
    expect(await screen.findByRole("button", { name: "Restart to update" })).toBeInTheDocument()
  })

  it("explains a persistent recovery hold without exposing another owner or offering restart", async () => {
    const key = "aquilla:outbox-recovery:v1:private-project"
    localStorage.setItem(key, "private-owner")
    try {
      const commands = fakeCommands()
      renderPrompt(commands, 20)
      expect(await screen.findByText("Update paused")).toBeInTheDocument()
      expect(screen.getByText(/couldn’t verify all local changes/)).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull()
      expect(document.body.textContent).not.toMatch(/private-owner|private-project/)
      const { retryRecoveryJournal } = await import("@/lib/sync/outbox")
      await waitFor(() => expect(retryRecoveryJournal).toHaveBeenCalled())
      vi.mocked(retryRecoveryJournal).mockClear()
      await userEvent.click(screen.getByRole("button", { name: "Retry" }))
      expect(retryRecoveryJournal).toHaveBeenCalledOnce()
      expect(localStorage.getItem(key)).toBe("private-owner")
      expect(commands.install).not.toHaveBeenCalled()
    } finally { localStorage.removeItem(key) }
  })

  it("removes the old account verification action while checking a new owner", async () => {
    outbox = { count: 1, failed: 1, verificationHold: { projectId: "private-project" } }
    renderPrompt(fakeCommands())
    await screen.findByRole("button", { name: "Verify to sync" })
    vi.spyOn(console, "warn").mockImplementation(() => {})
    outboxUnreadable = true
    ownerVersion++
    act(() => setOutbox({ count: 0, failed: 0 }))
    await screen.findByText("Update paused")
    expect(screen.queryByRole("button", { name: "Verify to sync" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull()
  })

  it("automatically retries failed reads with backoff and stops on recovery", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.useFakeTimers()
    const initial = reads
    outboxUnreadable = true
    const view = renderPrompt(fakeCommands())
    try {
      await act(() => vi.advanceTimersByTimeAsync(9999))
      expect(reads - initial).toBe(1)
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(reads - initial).toBe(2)
      outboxUnreadable = false
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(reads - initial).toBe(3)
      await act(() => vi.advanceTimersByTimeAsync(310_000))
      expect(reads - initial).toBe(3)
      expect(screen.getByRole("button", { name: "Restart to update" })).toBeInTheDocument()
    } finally { view.unmount(); vi.useRealTimers() }
  })

  it("holds a blocked read without piling up requests and accepts its eventual result", async () => {
    vi.useFakeTimers()
    const initial = reads
    let resume!: () => void
    blocked = new Promise(resolve => { resume = resolve })
    const view = renderPrompt(fakeCommands())
    try {
      await act(() => vi.advanceTimersByTimeAsync(65_000))
      expect(screen.getByText("Update paused")).toBeInTheDocument()
      expect(reads - initial).toBe(1)
      await act(async () => { resume() })
      expect(screen.getByRole("button", { name: "Restart to update" })).toBeInTheDocument()
    } finally { blocked = undefined; resume(); view.unmount(); vi.useRealTimers() }
  })

  it("drops an approval when the account changes twice during the click check", async () => {
    const user = userEvent.setup()
    const commands = fakeCommands()
    renderPrompt(commands)
    const button = await screen.findByRole("button", { name: "Restart to update" })
    ready.mockImplementationOnce(async () => {
      ownerVersion += 2
      return true
    })
    await user.click(button)
    expect(commands.install).not.toHaveBeenCalled()
    expect(commands.restart).not.toHaveBeenCalled()
  })

  it("checks device-wide work again at click time", async () => {
    const user = userEvent.setup()
    const commands = fakeCommands()
    renderPrompt(commands)
    const button = await screen.findByRole("button", { name: "Restart to update" })
    ready.mockResolvedValueOnce(false)
    await user.click(button)
    expect(commands.install).not.toHaveBeenCalled()
    expect(commands.restart).not.toHaveBeenCalled()
  })

  it("ignores a second click after the install has started the shutdown", async () => {
    const user = userEvent.setup()
    const commands = fakeCommands()
    renderPrompt(commands)

    const button = await screen.findByRole("button", { name: "Restart to update" })
    await user.click(button)
    await settle()
    await user.click(button)
    expect(commands.install).toHaveBeenCalledTimes(1)
    expect(commands.download).toHaveBeenCalledTimes(1)
  })

  it("ignores a second click while an install is already running", async () => {
    const user = userEvent.setup()
    const commands = fakeCommands()
    commands.install.mockImplementation(() => new Promise<void>(() => {}))
    renderPrompt(commands)

    const button = await screen.findByRole("button", { name: "Restart to update" })
    await user.click(button)
    await user.click(button)
    expect(commands.install).toHaveBeenCalledTimes(1)
  })

  it("closes the toast when an install fails", async () => {
    const user = userEvent.setup()
    vi.spyOn(console, "warn").mockImplementation(() => {})
    const commands = fakeCommands()
    commands.install.mockRejectedValue(new Error("no downloaded update to install"))
    // The re-check after the failure finds nothing new.
    commands.download.mockResolvedValueOnce({ version: "1.2.0", notes: null }).mockResolvedValue(null)
    renderPrompt(commands)

    await user.click(await screen.findByRole("button", { name: "Restart to update" }))
    await waitFor(() => expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull())
  })

  describe("staged hot bundle", () => {
    it("offers a restart straight away when a bundle is staged and nothing is queued", async () => {
      const user = userEvent.setup()
      const commands = fakeCommands(null, STAGED)
      renderPrompt(commands)

      expect(await screen.findByText("Aquilla 2026.11.05.03 is ready to install.")).toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "Restart to update" }))
      // A hot bundle applies on relaunch; the shell installer must not run.
      expect(commands.restart).toHaveBeenCalledTimes(1)
      expect(commands.install).not.toHaveBeenCalled()
    })

    it("never offers the restart while offline edits are still queued, then offers it once they land", async () => {
      // The staged bundle applies on the next launch, so restarting with a
      // non-empty queue would be exactly the data loss update-gate.ts exists to prevent.
      store!.commit(queued("q1"))
      const commands = fakeCommands(null, STAGED)
      renderPrompt(commands)
      await waitFor(() => expect(commands.checkBundle).toHaveBeenCalled())
      await settle()
      expect(screen.queryByText(/is ready/)).toBeNull()
      expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull()

      act(() => store!.commit(events.eventDequeued({ id: "q1" })))
      expect(await screen.findByText("Aquilla 2026.11.05.03 is ready to install.")).toBeInTheDocument()
      expect(commands.restart).not.toHaveBeenCalled()
    })

    it("holds the restart while the IndexedDB outbox still has edits", async () => {
      outbox = { count: 1, failed: 0 }
      const commands = fakeCommands(null, STAGED)
      renderPrompt(commands)
      await waitFor(() => expect(commands.checkBundle).toHaveBeenCalled())
      await settle()
      expect(screen.queryByText(/is ready/)).toBeNull()

      act(() => setOutbox({ count: 0, failed: 0 }))
      expect(await screen.findByText("Aquilla 2026.11.05.03 is ready to install.")).toBeInTheDocument()
    })

    it("does not check for a staged bundle while offline, and checks once back online", async () => {
      online = false
      const commands = fakeCommands(null, STAGED)
      const view = renderPrompt(commands)
      await settle()
      expect(commands.checkBundle).not.toHaveBeenCalled()

      online = true
      view.rerender(
        <>
          <Toaster />
          <DesktopUpdatePrompt commands={commands} graceMs={60_000} />
        </>,
      )
      expect(await screen.findByText("Aquilla 2026.11.05.03 is ready to install.")).toBeInTheDocument()
    })

    it("withdraws an obsolete offer and ignores delayed checks and events", async () => {
      const commands = fakeCommands(null, null)
      let finish!: (value: StagedBundle) => void
      commands.checkBundle.mockReturnValue(new Promise(resolve => { finish = resolve }))
      renderPrompt(commands)
      await waitFor(() => expect(commands.checkBundle).toHaveBeenCalled())
      act(() => commands.emit("bundle://staged", STAGED))
      expect(await screen.findByRole("button", { name: "Restart to update" })).toBeInTheDocument()
      const next = { version: "2026.11.05.07", sha: "def456" }
      act(() => commands.emit("bundle://superseded", next))
      await waitFor(() => expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull())
      await act(async () => finish(STAGED))
      act(() => commands.emit("bundle://superseded", STAGED))
      expect(screen.queryByRole("button", { name: "Restart to update" })).toBeNull()
      act(() => commands.emit("bundle://staged", next))
      act(() => commands.emit("bundle://staged", STAGED))
      expect(await screen.findByText("Aquilla 2026.11.05.07 is ready to install.")).toBeInTheDocument()
      expect(commands.restart).not.toHaveBeenCalled()
    })

    it("offers a bundle the shell stages after mount via bundle://staged", async () => {
      const commands = fakeCommands(null, null)
      renderPrompt(commands)
      await waitFor(() => expect(commands.checkBundle).toHaveBeenCalled())
      await settle()
      expect(document.querySelector('[data-slot="toast"]')).toBeNull()

      act(() => commands.emit("bundle://staged", STAGED))
      expect(await screen.findByText("Aquilla 2026.11.05.03 is ready to install.")).toBeInTheDocument()
    })

    // Releases are hourly: an app left open must not make the user restart once per release.
    it("replaces the offer with a newer bundle found while the app stays open, so one restart reaches the latest", async () => {
      const user = userEvent.setup()
      const commands = fakeCommands(null, STAGED)
      renderPrompt(commands, 60_000, 40)
      expect(await screen.findByText("Aquilla 2026.11.05.03 is ready to install.")).toBeInTheDocument()

      commands.checkBundle.mockResolvedValue({ version: "2026.11.05.07", sha: "def456" })
      expect(await screen.findByText("Aquilla 2026.11.05.07 is ready to install.")).toBeInTheDocument()
      expect(screen.queryByText("Aquilla 2026.11.05.03 is ready to install.")).toBeNull()
      expect(screen.getAllByRole("button", { name: "Restart to update" })).toHaveLength(1)

      await user.click(screen.getByRole("button", { name: "Restart to update" }))
      expect(commands.restart).toHaveBeenCalledTimes(1)
    })

    it("prefers the shell update when both are pending, since installing it relaunches anyway", async () => {
      const user = userEvent.setup()
      const commands = fakeCommands("1.2.0", STAGED)
      renderPrompt(commands)

      expect(await screen.findByText("Aquilla 1.2.0 is ready to install.")).toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "Restart to update" }))
      expect(commands.install).toHaveBeenCalledTimes(1)
      expect(commands.restart).not.toHaveBeenCalled()
    })

    it("keeps a downloaded offer until the newer installer is ready", async () => {
      const commands = fakeCommands("1.2.0")
      renderPrompt(commands)
      expect(await screen.findByText("Aquilla 1.2.0 is ready to install.")).toBeInTheDocument()
      commands.download.mockResolvedValueOnce(null)
      act(() => commands.emit("bundle://shell-outdated", { minShellVersion: "1.4.0" }))
      await settle()
      expect(screen.getByText("Aquilla 1.2.0 is ready to install.")).toBeInTheDocument()
      commands.download.mockResolvedValue({ version: "1.4.0", notes: null })
      act(() => commands.emit("bundle://shell-outdated", { minShellVersion: "1.4.0" }))
      expect(await screen.findByText("Aquilla 1.4.0 is ready to install.")).toBeInTheDocument()
      expect(commands.install).not.toHaveBeenCalled()
    })

    it("re-runs the shell update check at once when the shell is too old for the newest bundle", async () => {
      const commands = fakeCommands(null)
      renderPrompt(commands)
      await waitFor(() => expect(commands.download).toHaveBeenCalledTimes(1))

      commands.download.mockResolvedValue({ version: "1.3.0", notes: null })
      act(() => commands.emit("bundle://shell-outdated", { minShellVersion: "1.3.0" }))
      expect(await screen.findByText("Aquilla 1.3.0 is ready to install.")).toBeInTheDocument()
    })

    it("warns once when the shell rolled back a bundle that never booted", async () => {
      const commands = fakeCommands(null)
      renderPrompt(commands)
      await settle()

      act(() => commands.emit("bundle://rolled-back", { version: "2026.11.05.02" }))
      act(() => commands.emit("bundle://rolled-back", { version: "2026.11.05.02" }))
      expect(
        await screen.findAllByText("Aquilla reverted to the previous version after an update failed to start."),
      ).toHaveLength(1)
    })

    it("keeps the offer up when the relaunch fails, since the bundle is still staged", async () => {
      const user = userEvent.setup()
      vi.spyOn(console, "warn").mockImplementation(() => {})
      const commands = fakeCommands(null, STAGED)
      commands.restart.mockRejectedValueOnce(new Error("relaunch refused"))
      renderPrompt(commands)

      const button = await screen.findByRole("button", { name: "Restart to update" })
      await user.click(button)
      await settle()
      await user.click(button)
      expect(commands.restart).toHaveBeenCalledTimes(2)
    })
  })
})

/**
 * AQU-2982: nothing unattended starts while a volume the update writes to is
 * short of room, and freeing room starts it again with nobody clicking anything.
 */
describe("DesktopUpdatePrompt — not enough room", () => {
  const MB = 1024 * 1024
  let freeBytes = 0

  function reportOriginQuota() {
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      writable: true,
      value: { estimate: async () => ({ usage: 1000 * MB - freeBytes, quota: 1000 * MB }) },
    })
  }

  beforeEach(() => {
    // Under the write reserve: every phase is refused on this volume.
    freeBytes = 5 * MB
    reportOriginQuota()
  })

  afterEach(() => {
    Object.defineProperty(navigator, "storage", { configurable: true, writable: true, value: {} })
  })

  it("starts neither the shell download nor the bundle check", async () => {
    const commands = fakeCommands()
    renderPrompt(commands, 60_000, undefined, 20)
    act(() => observeDeployment("001122aabb13"))
    await settle()
    expect(commands.download).not.toHaveBeenCalled()
    expect(commands.checkBundle).not.toHaveBeenCalled()
  })

  it("resumes both by itself once the room comes back, with nothing to click", async () => {
    const commands = fakeCommands()
    renderPrompt(commands, 60_000, undefined, 20)
    await settle()
    expect(commands.download).not.toHaveBeenCalled()

    freeBytes = 800 * MB
    await waitFor(() => expect(commands.download).toHaveBeenCalled(), { timeout: 2000 })
    expect(commands.checkBundle).toHaveBeenCalled()
  })

  it("keeps offering a bundle the shell staged before the room ran out", async () => {
    // The staged bundle is already downloaded and verified: a full disk now is
    // no reason to drop it, and restarting into it costs no further bytes.
    const commands = fakeCommands(null)
    renderPrompt(commands, 60_000, undefined, 20)
    await settle()
    act(() => commands.emit("bundle://staged", STAGED))
    expect(await screen.findByText(`Aquilla ${STAGED.version} is ready to install.`)).toBeInTheDocument()
  })
})
