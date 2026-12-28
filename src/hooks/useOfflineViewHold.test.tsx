import { describe, expect, it, vi, beforeEach } from "vitest"
import { useState } from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { useHoldOnlineWhileOpen, useOfflineViewHold } from "./useOfflineViewHold"

const orgState = vi.hoisted(() => ({ offline: false }))
vi.mock("@/context/OrgContext", () => ({ useActiveOrg: () => orgState }))

function OnlinePage({ holdOnline }: { holdOnline: (held: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState("")
  useHoldOnlineWhileOpen(open, holdOnline)
  return (
    <div data-testid="online">
      <button onClick={() => setOpen(true)}>open</button>
      <button onClick={() => setOpen(false)}>close</button>
      {open && <input aria-label="draft" value={draft} onChange={(e) => setDraft(e.target.value)} />}
    </div>
  )
}

function Page() {
  const { showOffline, holdOnline } = useOfflineViewHold()
  return showOffline ? <div data-testid="offline" /> : <OnlinePage holdOnline={holdOnline} />
}

beforeEach(() => { orgState.offline = false })

describe("useOfflineViewHold", () => {
  it("shows the offline view at once when nothing is open", () => {
    const view = render(<Page />)
    orgState.offline = true
    view.rerender(<Page />)
    expect(screen.getByTestId("offline")).toBeInTheDocument()
  })

  it("keeps an open dialog and what was typed in it, then swaps once it closes", () => {
    const view = render(<Page />)
    fireEvent.click(screen.getByText("open"))
    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "Genesis" } })

    orgState.offline = true
    view.rerender(<Page />)
    expect(screen.getByLabelText("draft")).toHaveValue("Genesis")

    act(() => { fireEvent.click(screen.getByText("close")) })
    expect(screen.getByTestId("offline")).toBeInTheDocument()
  })

  it("starts on the offline view when already offline", () => {
    orgState.offline = true
    render(<Page />)
    expect(screen.getByTestId("offline")).toBeInTheDocument()
  })
})
