import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { I18nProvider } from "@/lib/i18n/I18nProvider"

const { getDesktopVersions, getBundleStatus, subscribeBundleEvent } = vi.hoisted(() => ({
  getDesktopVersions: vi.fn(),
  getBundleStatus: vi.fn(),
  subscribeBundleEvent: vi.fn((_name: string, _listener: (event: { version: string }) => void) => vi.fn()),
}))
vi.mock("@/lib/offline/bundle-update", () => ({
  getDesktopVersions, getBundleStatus, subscribeBundleEvent,
}))

declare const __APP_VERSION__: string

async function renderVersionTag() {
  const { VersionTag } = await import("./VersionBadge")
  return render(
    <I18nProvider>
      <VersionTag />
    </I18nProvider>,
  )
}

async function copyRunningVersion() {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText)
  const label = screen.getByText(text => text.split(" · ")[0] === `v${__APP_VERSION__}`)
  await act(async () => { fireEvent.click(label) })
  expect(writeText).toHaveBeenCalledOnce()
  return writeText.mock.calls[0][0] as string
}

describe("VersionTag version source", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it("keeps the running web version visible and copies separate desktop and pending versions", async () => {
    getDesktopVersions.mockResolvedValue({ shell: "9.8.7", bundle: "2026.11.03.01" })
    let finish!: (value: { staged: { version: string } }) => void
    getBundleStatus.mockReturnValue(new Promise(resolve => { finish = resolve }))
    await renderVersionTag()
    await waitFor(() => expect(getBundleStatus).toHaveBeenCalled())
    const staged = subscribeBundleEvent.mock.calls.find(([name]) => name === "bundle://staged")
    act(() => staged![1]({ version: "2026.11.03.03" }))
    await act(async () => finish({ staged: { version: "2026.11.03.02" } }))
    const details = await copyRunningVersion()
    expect(details).toContain("desktop: 9.8.7")
    expect(details).toContain("bundle: 2026.11.03.01")
    expect(details).toContain("waiting: 2026.11.03.03")
    expect(details).not.toContain("2026.11.03.02")
  })

  it("uses the same running version on the web without desktop details", async () => {
    getDesktopVersions.mockResolvedValue(null)
    await renderVersionTag()
    expect(await copyRunningVersion()).not.toMatch(/desktop:|bundle:|waiting:/)
    expect(getBundleStatus).not.toHaveBeenCalled()
  })
})
