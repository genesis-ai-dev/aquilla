import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { ConflictToast } from "./ConflictToast"
import { Toaster, toast } from "@/components/ui/toast"
import { __resetConflictsForTests, dismissConflict, getConflicts, markConflict } from "@/lib/offline/conflicts"

beforeEach(() => {
  __resetConflictsForTests()
})

afterEach(() => {
  toast.close()
  __resetConflictsForTests()
})

function renderConflictToast() {
  return render(
    <>
      <Toaster />
      <ConflictToast />
    </>,
  )
}

// Cell ids are UUIDs in real projects; the reference is what a person reads.
const mark = (label: string | null, cellId: string = label ?? crypto.randomUUID()) =>
  markConflict(`proj1|file1|${cellId}|target|`, { projectId: "proj1", fileId: "file1", cellId, label, value: "x" })

describe("ConflictToast", () => {
  it("shows nothing while there are no conflicts", () => {
    renderConflictToast()
    expect(document.querySelector('[data-slot="toast"]')).toBeNull()
  })

  it("shows one summary toast (not one per cell) once conflicts are marked", async () => {
    renderConflictToast()
    mark("GEN 1:1")
    mark("GEN 1:2")

    expect(await screen.findByText(/2 translations couldn't sync/)).toBeInTheDocument()
    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(1)
  })

  // WHY: a count alone left a user back from weeks offline with no way to
  // find which lines lost.
  it("names the lines, and counts the rest", async () => {
    renderConflictToast()
    for (const cell of ["GEN 1:1", "GEN 1:3", "GEN 2:4", "GEN 2:5", "GEN 3:1"]) mark(cell)

    expect(await screen.findByText(/GEN 1:1, GEN 1:3, GEN 2:4 and 2 others/)).toBeInTheDocument()
  })

  // WHY: dismissing the toast used to wipe the only record of which cells lost.
  it("Dismiss hides the toast but keeps every conflict (each line keeps its badge)", async () => {
    const user = userEvent.setup()
    renderConflictToast()
    mark("GEN 1:1")

    await screen.findByText(/1 translation couldn't sync/)
    await user.click(screen.getByRole("button", { name: /dismiss/i }))

    await waitFor(() => expect(document.querySelector('[data-slot="toast"]')).toBeNull())
    expect(getConflicts().size).toBe(1)
  })

  // WHY: the count and names covered every stored conflict, so one new loss
  // read as "31 translations couldn't sync" and named lines already seen
  // (review of #2402).
  it("comes back for a new conflict after a dismissal, counting and naming only the new one", async () => {
    const user = userEvent.setup()
    renderConflictToast()
    mark("GEN 1:1")
    await screen.findByText(/1 translation couldn't sync/)
    await user.click(screen.getByRole("button", { name: /dismiss/i }))
    await waitFor(() => expect(document.querySelector('[data-slot="toast"]')).toBeNull())

    mark("GEN 1:2")
    expect(await screen.findByText(/1 translation couldn't sync/)).toBeInTheDocument()
    expect(screen.getByText(/Look for the warning sign on GEN 1:2\./)).toBeInTheDocument()
    expect(screen.queryByText(/GEN 1:1/)).toBeNull()
  })

  // WHY: a dismissal covered the line for good, so another offline write lost
  // on a line already shown went unannounced (review of #2402).
  it("comes back when another write loses on a line already dismissed", async () => {
    const user = userEvent.setup()
    renderConflictToast()
    const key = "proj1|file1|GEN 1:1|target|"
    markConflict(key, { projectId: "proj1", fileId: "file1", cellId: "GEN 1:1", label: "GEN 1:1", eventId: "e1", value: "a" })
    await screen.findByText(/1 translation couldn't sync/)
    await user.click(screen.getByRole("button", { name: /dismiss/i }))
    await waitFor(() => expect(document.querySelector('[data-slot="toast"]')).toBeNull())

    markConflict(key, { projectId: "proj1", fileId: "file1", cellId: "GEN 1:1", label: "GEN 1:1", eventId: "e2", value: "b" })
    expect(await screen.findByText(/1 translation couldn't sync/)).toBeInTheDocument()
  })

  it("closes the toast once the conflict set drains back to empty on its own", async () => {
    renderConflictToast()
    mark("GEN 1:1")
    await screen.findByText(/1 translation couldn't sync/)

    dismissConflict("proj1|file1|GEN 1:1|target|")
    await waitFor(() => expect(document.querySelector('[data-slot="toast"]')).toBeNull())
  })

  // WHY: the toast printed cell ids, which are UUIDs, as if they were lines.
  it("names lines by their reference, never by their id", async () => {
    renderConflictToast()
    const id = crypto.randomUUID()
    mark("GEN 1:1", id)
    mark(null)

    expect(await screen.findByText(/GEN 1:1 and 1 other\./)).toBeInTheDocument()
    expect(screen.queryByText(new RegExp(id))).toBeNull()
  })

  it("points at the warning signs when no line has a reference", async () => {
    renderConflictToast()
    mark(null)
    mark(null)

    expect(await screen.findByText(/beside each affected line/)).toBeInTheDocument()
  })
})
