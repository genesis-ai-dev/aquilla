/**
 * The book page is for reading. Editing a Paratext book happens in the Aquilla
 * project it is opened as, so this page must offer no field to type in, must
 * lead to that editor, and must leave the bridge's sync state alone: moving the
 * last-seen base here would make the opened project miss Paratext's changes.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import type { ReactNode } from "react"
import type { FileChangedEvent } from "@/lib/paratext-bridge/tauri"

const readFile = vi.fn()
const link = vi.fn()
let fileChanged: ((e: FileChangedEvent) => void) | null = null
const PATH = "/Users/u/Projects/TPP1"
const FILE = "41MATTPP1.SFM"
const SETTINGS = `<ScriptureText><Guid>abc</Guid><Name>TPP1</Name><FullName>Test Project</FullName><Language>English</Language><Encoding>65001</Encoding><FileNamePrePart></FileNamePrePart><FileNamePostPart>TPP1.SFM</FileNamePostPart><FileNameBookNameForm>41MAT</FileNameBookNameForm></ScriptureText>`

vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))
vi.mock("@/lib/paratext-bridge/tauri", () => ({
  paratextTauri: {
    discover: async () => ({
      roots: [], paratextRunning: false, registeredUser: { name: "Ryder", email: "" },
      projects: [{ path: PATH, folderName: "TPP1", settingsXml: SETTINGS, userAccessXml: null, bookFiles: [FILE] }],
    }),
    readFile: (...a: unknown[]) => readFile(...a),
    watch: async () => {}, unwatch: async () => {}, userRoots: vi.fn(), addRoot: vi.fn(), removeRoot: vi.fn(),
  },
  onParatextFileChanged: async (fn: (e: FileChangedEvent) => void) => { fileChanged = fn; return () => {} },
}))
// Only `link` exists: any other store call from this page throws.
vi.mock("@/lib/paratext-bridge/store", () => ({ bridgeStore: { link: (id: string) => link(id) } }))
vi.mock("@/components/AppShell", () => ({ AppShell: ({ main, header }: { main: ReactNode; header: ReactNode }) => <div>{header}{main}</div> }))
vi.mock("@/components/this-computer/ThisComputerSidebar", () => ({ ThisComputerSidebar: () => null }))

import { ParatextBookPage } from "./ParatextBookPage"

const book = (verse: string) => new TextEncoder().encode(`\\id MAT\n\\c 1\n\\p\n\\v 1 ${verse}\n`)

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>
}

const renderPage = () => render(
  <MemoryRouter initialEntries={[`/paratext/book?${new URLSearchParams({ project: PATH, file: FILE }).toString()}`]}>
    <Routes>
      <Route path="/paratext/book" element={<ParatextBookPage />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
)

beforeEach(() => {
  fileChanged = null
  readFile.mockReset().mockResolvedValue(book("In the beginning"))
  link.mockReset().mockResolvedValue(null)
})

describe("ParatextBookPage", () => {
  it("shows the book with nothing to type in, write or annotate", async () => {
    const { container } = renderPage()
    const frame = await screen.findByTestId("paratext-book-reader")
    expect(frame.getAttribute("srcdoc")).toContain("In the beginning")
    expect(container.querySelector("textarea, input, [contenteditable]")).toBeNull()
    expect(screen.queryByTestId("paratext-write")).toBeNull()
    expect(screen.getByText("Read only")).toBeInTheDocument()
  })

  it("leads to the import flow, or to this book once the project is in Aquilla", async () => {
    const first = renderPage()
    await screen.findByTestId("paratext-book-reader")
    fireEvent.click(screen.getByTestId("paratext-open-in-aquilla"))
    expect(screen.getByTestId("where")).toHaveTextContent("/paratext/open")
    first.unmount()

    link.mockResolvedValue({ projectId: "p1", books: { GEN: { fileId: "f-gen" }, MAT: { fileId: "f-mat" } } })
    renderPage()
    await screen.findByTestId("paratext-book-reader")
    await waitFor(() => expect(link).toHaveBeenCalledTimes(2))
    await act(async () => {})
    fireEvent.click(screen.getByTestId("paratext-open-in-aquilla"))
    expect(screen.getByTestId("where")).toHaveTextContent("/project/p1/editor/file/f-mat")
  })

  it("re-reads the book when Paratext saves it", async () => {
    readFile.mockResolvedValue(book(""))
    renderPage()
    expect(await screen.findByTestId("paratext-book-empty")).toBeInTheDocument()
    readFile.mockResolvedValue(book("Written in Paratext"))
    act(() => fileChanged?.({ projectPath: PATH, fileName: FILE, blobHash: "new" }))
    expect((await screen.findByTestId("paratext-book-reader")).getAttribute("srcdoc")).toContain("Written in Paratext")
  })
})
