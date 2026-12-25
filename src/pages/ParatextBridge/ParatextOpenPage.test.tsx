/**
 * "Open project" on a Paratext project must make ONE Aquilla project and link
 * it. Reported from the desktop app (v0.2.5): every click made a new Aquilla
 * project and none was linked. Two ways that happened:
 *
 * - The one-shot setup effect was cancelled when the org or session finished
 *   loading. The cloud project was already created by then, so the page sat on
 *   "Creating" forever and the import (which writes the link) never ran.
 * - Leaving at the "pick a source Bible" step and opening again created a
 *   second project, because the first was not remembered.
 */

import { describe, expect, it, vi, beforeEach } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import type { ReactNode } from "react"

const createCloudProject = vi.fn()
const fetchProjectSettingsResult = vi.fn()
const putLink = vi.fn()
const link = vi.fn()
const setMirrorBase = vi.fn()
let org: { activeOrgId: number | null; isLoading: boolean } = { activeOrgId: null, isLoading: true }
let bookFiles: string[] = ["41MATTPP1.SFM"]
let lastChoiceProps: {
  entries: Array<{ name: string }>
  bookCount: number
  autoStartSource?: unknown
  onSourceSelected?: (sel: unknown) => void
  onImported: (refs: unknown[], inferred?: unknown, skipped?: Array<{ book: string; reason: string }>) => void
} | null = null

vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => true }))
vi.mock("@/lib/import", () => ({
  importedBookIdsForValidation: (refs: { id: string }[]) =>
    getValidateOnImport() ? [] : refs.map((ref) => ref.id),
}))
vi.mock("@/lib/paratext-bridge/tauri", () => ({
  paratextTauri: {
    discover: async () => ({
      roots: [{ path: "/Users/karl/Paratext9Projects", source: "default" }],
      projects: [{ path: PATH, folderName: "TPP1", settingsXml: SETTINGS, userAccessXml: null, bookFiles }],
      registeredUser: null,
      paratextRunning: false,
    }),
    readFile: async (_p: string, f: string) => {
      if (f === "BookNames.xml") throw new Error("ENOENT")
      const code = f.includes("GEN") ? "GEN" : "MAT"
      return new TextEncoder().encode(`\\id ${code}\n\\c 1\n\\v 1 One.\n`)
    },
  },
}))
vi.mock("@/lib/paratext-bridge/store", () => ({ bridgeStore: { link: (id: string) => link(id), putLink: (l: unknown) => putLink(l) } }))
vi.mock("@/lib/paratext-bridge/book-sync", () => ({ setMirrorBase: (...a: unknown[]) => setMirrorBase(...a) }))
vi.mock("@/lib/sync/cloud-projects", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/sync/cloud-projects")>()),
  createCloudProject: (...a: unknown[]) => createCloudProject(...a),
}))
vi.mock("@/lib/sync/project-settings", () => ({
  createProjectLane: async () => ({ kind: "ok", lane: { legacyTag: "en" } }),
  fetchProjectSettings: async () => null,
  fetchProjectSettingsResult: (...a: unknown[]) => fetchProjectSettingsResult(...a),
  renameProjectLane: async () => {},
}))
vi.mock("@/lib/store/project-index", () => ({ createProject: async () => {} }))
vi.mock("@/lib/sync/cqrs-bridge", () => ({ buildFileScopedTokenFetcher: () => async () => null }))
vi.mock("@/hooks/useFrontierSession", () => ({ useFrontierSession: () => ({ session: { jwt: "jwt", username: "karl" } }) }))
vi.mock("@/context/OrgContext", () => ({ useActiveOrgOptional: () => org }))
vi.mock("@/components/ProjectDestinationPicker", () => ({
  ProjectDestinationPicker: ({ onChange }: { onChange: (d: unknown) => void }) => (
    <button onClick={() => onChange({ orgId: 12, role: 600 })}>Choose org 12</button>
  ),
}))
vi.mock("@/components/AppShell", () => ({ AppShell: ({ main }: { main: ReactNode }) => <div>{main}</div> }))
vi.mock("@/components/org/OrgSidebar", () => ({ OrgSidebar: () => null }))
vi.mock("@/components/org/OrgBreadcrumb", () => ({ OrgBreadcrumb: () => null }))
vi.mock("@/components/import/ParatextChoice", () => ({
  ParatextChoice: (props: {
    projectId: string
    entries: Array<{ name: string }>
    bookCount: number
    autoStartSource?: unknown
    onSourceSelected?: (sel: unknown) => void
    onImported: (refs: unknown[], inferred?: unknown, skipped?: Array<{ book: string; reason: string }>) => void
  }) => {
    lastChoiceProps = props
    return (
      <div data-testid="choice" data-project={props.projectId} data-book-count={props.bookCount}>
        <button onClick={() => props.onImported([{ id: "f-mat", bookCode: "MAT" }])}>import</button>
      </div>
    )
  },
}))

import { ParatextOpenPage } from "./ParatextOpenPage"
import { resetPendingParatextImportsForTests } from "@/lib/paratext-bridge/pending-import"
import { getValidateOnImport, setValidateOnImport } from "@/lib/import/validate-on-import"

const PATH = "/Users/karl/Paratext9Projects/TPP1"
const SETTINGS = `<ScriptureText><Guid>abc</Guid><Name>TPP1</Name><FullName>Test Project</FullName><Language>English</Language><Encoding>65001</Encoding><FileNamePrePart></FileNamePrePart><FileNamePostPart>TPP1.SFM</FileNamePostPart><FileNameBookNameForm>41MAT</FileNameBookNameForm></ScriptureText>`

function EditorDestination() {
  const { state } = useLocation()
  return <div data-testid="left">{state?.importedBooks?.ids.join(",")}</div>
}

const page = () => (
  <MemoryRouter initialEntries={[`/paratext/open?project=${encodeURIComponent(PATH)}`]}>
    <Routes>
      <Route path="/paratext/open" element={<ParatextOpenPage />} />
      <Route path="*" element={<EditorDestination />} />
    </Routes>
  </MemoryRouter>
)

beforeEach(() => {
  localStorage.clear()
  resetPendingParatextImportsForTests()
  createCloudProject.mockReset().mockResolvedValue(undefined)
  fetchProjectSettingsResult.mockReset().mockResolvedValue({ ok: true, value: {} })
  putLink.mockReset().mockResolvedValue(undefined)
  link.mockReset().mockResolvedValue(null)
  setMirrorBase.mockReset().mockResolvedValue(undefined)
  org = { activeOrgId: null, isLoading: true }
  bookFiles = ["41MATTPP1.SFM"]
  lastChoiceProps = null
})

async function confirmDestination() {
  const choose = await screen.findByText("Choose org 12")
  await act(async () => { choose.click() })
  await act(async () => { screen.getByRole("button", { name: /continue/i }).click() })
}

describe("ParatextOpenPage", () => {
  it("creates only after confirmation in the chosen org even when another org is active", async () => {
    const view = render(page())
    // Nothing is created while the org is still unknown: it would land in the wrong place.
    await screen.findByText("Choose org 12")
    expect(createCloudProject).not.toHaveBeenCalled()
    org = { activeOrgId: 7, isLoading: false }
    view.rerender(page())
    await confirmDestination()
    await screen.findByTestId("choice")
    expect(createCloudProject).toHaveBeenCalledTimes(1)
    expect(createCloudProject.mock.calls[0][1]).toMatchObject({ orgId: 12 })
    await act(async () => { screen.getByText("import").click() })
    await waitFor(() => expect(putLink).toHaveBeenCalledTimes(1))
    expect(putLink.mock.calls[0][0]).toMatchObject({ projectPath: PATH, books: { MAT: { fileId: "f-mat", fileName: "41MATTPP1.SFM" } } })
  })

  it("keeps going when the session or org object changes mid-setup", async () => {
    org = { activeOrgId: 7, isLoading: false }
    let release: () => void = () => {}
    createCloudProject.mockImplementation(() => new Promise<void>((r) => { release = r }))
    const view = render(page())
    await confirmDestination()
    await waitFor(() => expect(createCloudProject).toHaveBeenCalled())
    org = { activeOrgId: 7, isLoading: false } // a fresh context value, same org
    view.rerender(page())
    release()
    await screen.findByTestId("choice")
  })

  it("reuses the Aquilla project it made when the user leaves at the source step and opens again", async () => {
    org = { activeOrgId: 7, isLoading: false }
    const first = render(page())
    await confirmDestination()
    const projectId = (await screen.findByTestId("choice")).getAttribute("data-project")
    first.unmount()
    render(page())
    expect((await screen.findByTestId("choice")).getAttribute("data-project")).toBe(projectId)
    expect(createCloudProject).toHaveBeenCalledTimes(1)
  })

  it("makes a new project if the remembered one is gone", async () => {
    org = { activeOrgId: 7, isLoading: false }
    const first = render(page())
    await confirmDestination()
    const projectId = (await screen.findByTestId("choice")).getAttribute("data-project")
    first.unmount()
    fetchProjectSettingsResult.mockResolvedValue({ ok: false, status: 404, message: "gone" })
    render(page())
    await confirmDestination()
    expect((await screen.findByTestId("choice")).getAttribute("data-project")).not.toBe(projectId)
    expect(createCloudProject).toHaveBeenCalledTimes(2)
  })

  it("forgets the remembered project once it is linked", async () => {
    org = { activeOrgId: 7, isLoading: false }
    render(page())
    await confirmDestination()
    await screen.findByTestId("choice")
    await act(async () => { screen.getByText("import").click() })
    await waitFor(() => expect(putLink).toHaveBeenCalled())
    expect(Object.keys(localStorage).filter((k) => k.startsWith("aq.paratext-pending-import"))).toEqual([])
  })

  it("shows failed books instead of silently navigating, and retries only the missing books (AQU-2896)", async () => {
    org = { activeOrgId: 7, isLoading: false }
    bookFiles = ["01GENTPP1.SFM", "41MATTPP1.SFM"]
    render(page())
    await confirmDestination()
    await screen.findByTestId("choice")
    const bsb = { id: "eng-engbsb", title: "Berean Standard Bible", languageCode: "eng" }
    await act(async () => { screen.getByRole("checkbox").click() })

    await act(async () => {
      lastChoiceProps?.onSourceSelected?.(bsb)
      await lastChoiceProps?.onImported(
        [{ id: "f-mat", bookCode: "MAT" }],
        { sourceLanguage: "eng" },
        [{ book: "Genesis", reason: "Revision upload failed (HTTP 503)" }],
      )
    })

    // Partial screen stays mounted — never silently jumps to the editor.
    expect(await screen.findByTestId("paratext-partial-import")).toBeInTheDocument()
    expect(screen.queryByTestId("left")).toBeNull()
    expect(screen.getByText("Genesis")).toBeInTheDocument()
    expect(screen.getByText("Revision upload failed (HTTP 503)")).toBeInTheDocument()
    // The book that did succeed is already safely linked.
    expect(putLink).toHaveBeenCalledTimes(1)
    expect(putLink.mock.calls[0][0]).toMatchObject({
      books: { MAT: { fileId: "f-mat", fileName: "41MATTPP1.SFM" } },
    })

    // Clicking retry passes ONLY the missing book (GEN) and reuses the chosen source Bible.
    await act(async () => { screen.getByRole("button", { name: /retry 1 failed book/i }).click() })
    await screen.findByTestId("choice")
    expect(lastChoiceProps?.bookCount).toBe(1)
    expect(lastChoiceProps?.entries.map((e) => e.name)).toEqual(["Settings.xml", "01GENTPP1.SFM"])
    expect(lastChoiceProps?.autoStartSource).toEqual(bsb)

    // Once the retry succeeds with no skipped books, the link merges BOTH books and opens the editor.
    await act(async () => {
      await lastChoiceProps?.onImported([{ id: "f-gen", bookCode: "GEN" }], { sourceLanguage: "eng" }, undefined)
    })
    await waitFor(() => expect(screen.getByTestId("left")).toBeInTheDocument())
    expect(putLink).toHaveBeenCalledTimes(2)
    expect(putLink.mock.calls[1][0]).toMatchObject({
      books: {
        MAT: { fileId: "f-mat", fileName: "41MATTPP1.SFM" },
        GEN: { fileId: "f-gen", fileName: "01GENTPP1.SFM" },
      },
    })
    expect(setMirrorBase).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId("left")).toHaveTextContent("f-mat,f-gen")
  })

  it("lets the user continue to the editor with the books that succeeded (AQU-2896)", async () => {
    org = { activeOrgId: 7, isLoading: false }
    bookFiles = ["01GENTPP1.SFM", "41MATTPP1.SFM"]
    render(page())
    await confirmDestination()
    await screen.findByTestId("choice")
    await act(async () => { screen.getByRole("checkbox").click() })

    await act(async () => {
      await lastChoiceProps?.onImported(
        [{ id: "f-mat", bookCode: "MAT" }],
        { sourceLanguage: "eng" },
        [{ book: "Genesis", reason: "Revision upload failed (HTTP 503)" }],
      )
    })
    await screen.findByTestId("paratext-partial-import")
    await act(async () => { screen.getByRole("button", { name: /open project anyway/i }).click() })
    await waitFor(() => expect(screen.getByTestId("left")).toBeInTheDocument())
    expect(screen.getByTestId("left")).toHaveTextContent("f-mat")
  })

  it("does not write an empty link or clear pending import when every book fails (AQU-2896)", async () => {
    org = { activeOrgId: 7, isLoading: false }
    render(page())
    await confirmDestination()
    await screen.findByTestId("choice")

    await act(async () => {
      await lastChoiceProps?.onImported([], { sourceLanguage: "eng" }, [{ book: "Matthew", reason: "Upload failed" }])
    })
    expect(await screen.findByTestId("paratext-partial-import")).toBeInTheDocument()
    expect(putLink).not.toHaveBeenCalled()
    expect(Object.keys(localStorage).filter((k) => k.startsWith("aq.paratext-pending-import")).length).toBe(1)
    expect(screen.queryByRole("button", { name: /open project anyway/i })).toBeNull()
  })

  // AQU-2997: the text Paratext already holds lands validated by default.
  it("opens with validate-on-import on, even after an import dialog opt-out, and lets the user clear it", async () => {
    setValidateOnImport(false)
    org = { activeOrgId: 7, isLoading: false }
    render(page())
    await confirmDestination()
    await screen.findByTestId("choice")
    const box = screen.getByRole("checkbox")
    expect(getValidateOnImport()).toBe(true)
    expect(box.getAttribute("aria-checked") ?? String((box as HTMLInputElement).checked)).toBe("true")
    await act(async () => { box.click() })
    expect(getValidateOnImport()).toBe(false)
    setValidateOnImport(true)
  })
})
