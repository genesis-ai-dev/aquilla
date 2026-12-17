import { useState } from "react"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import type {
  OrgFileNodeDto,
  OrgFileProjectDto,
  OrgFileVersionDto,
} from "../../../../shared/org-files"
import { TooltipProvider } from "@/components/ui/tooltip"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import { FolderSettingsDialog } from "./FolderSettingsDialog"
import { OrgFilesTree } from "./OrgFilesTree"

const PROJECTS: OrgFileProjectDto[] = [
  { id: "p-fr", name: "French", code: "FR", colorIndex: 0 },
  { id: "p-es", name: "Spanish", code: "ES", colorIndex: 1 },
  { id: "p-ln", name: "Lingala", code: "LN", colorIndex: 4 },
]

function makeNode(
  overrides: Partial<OrgFileNodeDto> & Pick<OrgFileNodeDto, "id" | "name">,
): OrgFileNodeDto {
  return {
    parentId: null,
    kind: "folder",
    sourceProvider: null,
    sourceStatus: "connected",
    saveBack: true,
    adminsOnly: false,
    byteSize: null,
    mimeType: null,
    versionNumber: overrides.kind === "file" ? 1 : 0,
    updatedAt: "2026-12-16T00:00:00.000Z",
    updatedByName: null,
    archivedAt: null,
    uses: [],
    ...overrides,
  }
}

const SAMPLE_NODES: OrgFileNodeDto[] = [
  makeNode({
    id: "bss",
    name: "Bible-Study-Series",
    sourceProvider: "google_drive",
    uses: ["p-fr"],
  }),
  makeNode({
    id: "luke",
    parentId: "bss",
    name: "Luke",
    uses: ["p-ln"],
  }),
  makeNode({
    id: "l1",
    parentId: "luke",
    kind: "file",
    name: "Luke-Study-01.docx",
  }),
  ...Array.from({ length: 11 }, (_, idx) =>
    makeNode({
      id: `unit-${idx + 1}`,
      parentId: "bss",
      kind: "file",
      name: `Study-Unit-${String(idx + 1).padStart(2, "0")}.docx`,
    }),
  ),
  makeNode({
    id: "ind",
    name: "InDesign-Books",
    sourceProvider: "dropbox",
    sourceStatus: "lost",
  }),
  makeNode({
    id: "hand",
    name: "Handouts",
    uses: ["p-es"],
  }),
  makeNode({
    id: "u1",
    kind: "file",
    name: "Key-Biblical-Terms-Brief.md",
    uses: ["p-fr"],
  }),
]

function Harness({
  nodes = SAMPLE_NODES,
  query = "",
  creatingFolder = false,
  preloadedVersionsByNode,
  onToggleProject = vi.fn(),
  onOpenSettings = vi.fn(),
  onReconnect = vi.fn(),
  onMoveTo = vi.fn(),
  onCreateFolder = vi.fn(async () => {}),
  onCancelCreateFolder = vi.fn(),
  onPreviewSource = vi.fn(),
  onPreviewProjectExport = vi.fn(),
  onReplaceFile = vi.fn(async () => {}),
  onArchiveToggle = vi.fn(async () => {}),
  onOpenDiff = vi.fn(),
}: {
  nodes?: OrgFileNodeDto[]
  query?: string
  creatingFolder?: boolean
  preloadedVersionsByNode?: Readonly<Record<string, readonly OrgFileVersionDto[]>>
  onToggleProject?: (nodeId: string, projectId: string, enabled: boolean) => void
  onOpenSettings?: (folderId: string) => void
  onReconnect?: (folderId: string) => void
  onMoveTo?: (nodeId: string, toParentId: string | null) => void
  onCreateFolder?: (name: string) => Promise<void>
  onCancelCreateFolder?: () => void
  onPreviewSource?: (nodeId: string, versionNumber?: number) => void
  onPreviewProjectExport?: (nodeId: string, projectId: string) => void
  onReplaceFile?: (nodeId: string, file: File) => Promise<void>
  onArchiveToggle?: (nodeId: string, archived: boolean) => Promise<void>
  onOpenDiff?: (
    node: OrgFileNodeDto,
    versions: readonly OrgFileVersionDto[],
    targetVersion: number,
  ) => void
}) {
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({
    bss: true,
    luke: true,
  })
  const [expandedAll, setExpandedAll] = useState<Record<string, boolean>>({})
  const [expandedFileId, setExpandedFileId] = useState<string | null>(null)
  const [moveMenuNodeId, setMoveMenuNodeId] = useState<string | null>(null)

  return (
    <I18nProvider>
      <TooltipProvider>
        <OrgFilesTree
          jwt="test-jwt"
          orgId={1}
          nodes={nodes}
          projects={PROJECTS}
          query={query}
          canManage
          openFolders={openFolders}
          expandedAll={expandedAll}
          expandedFileId={expandedFileId}
          creatingFolder={creatingFolder}
          drag={null}
          moveMenuNodeId={moveMenuNodeId}
          preloadedVersionsByNode={preloadedVersionsByNode}
          onMoveMenuNodeIdChange={setMoveMenuNodeId}
          wasDragged={() => false}
          onRowPointerDown={() => {}}
          onToggleFolder={(id) =>
            setOpenFolders((prev) => ({ ...prev, [id]: !prev[id] }))
          }
          onToggleFile={(id) =>
            setExpandedFileId((prev) => (prev === id ? null : id))
          }
          onShowAllInFolder={(id) =>
            setExpandedAll((prev) => ({ ...prev, [id]: true }))
          }
          onToggleProject={onToggleProject}
          onOpenSettings={onOpenSettings}
          onReconnect={onReconnect}
          onMoveTo={onMoveTo}
          onCreateFolder={onCreateFolder}
          onCancelCreateFolder={onCancelCreateFolder}
          onPreviewSource={onPreviewSource}
          onPreviewProjectExport={onPreviewProjectExport}
          onReplaceFile={onReplaceFile}
          onArchiveToggle={onArchiveToggle}
          onOpenDiff={onOpenDiff}
        />
      </TooltipProvider>
    </I18nProvider>
  )
}

describe("OrgFilesTree", () => {
  it("truncates folders with more than 10 children to 8 and reveals remaining on Show more", async () => {
    const user = userEvent.setup()
    render(<Harness />)

    expect(screen.getByText("Study-Unit-07.docx")).toBeInTheDocument()
    expect(screen.queryByText("Study-Unit-08.docx")).not.toBeInTheDocument()

    // bss has 12 children (Luke + 11 Study-Unit files); 8 shown => Show 4 more.
    await user.click(screen.getByRole("button", { name: "Show 4 more" }))
    expect(screen.getByText("Study-Unit-11.docx")).toBeInTheDocument()
  })

  it("filters matching files with ancestors during search and shows empty search copy", () => {
    const { rerender } = render(<Harness query="Luke-Study-01" />)
    expect(screen.getByText("Bible-Study-Series")).toBeInTheDocument()
    expect(screen.getByText("Luke")).toBeInTheDocument()
    expect(screen.getByText("Luke-Study-01.docx")).toBeInTheDocument()
    expect(screen.queryByText("Handouts")).not.toBeInTheDocument()

    rerender(<Harness query="does-not-exist" />)
    expect(screen.getByText("No files match your search.")).toBeInTheDocument()
  })

  it("shows inherited projects disabled with origin in Use in projects popover and toggles direct projects", async () => {
    const user = userEvent.setup()
    const onToggleProject = vi.fn()
    render(<Harness onToggleProject={onToggleProject} />)

    await user.click(
      screen.getByRole("button", { name: /Projects using Luke-Study-01\.docx/i }),
    )
    const popover = await screen.findByText("Use in projects")
    const container = popover.parentElement!

    const frenchRow = within(container).getByText("French").closest('[data-slot="command-item"]') as HTMLElement
    const frenchBox = within(frenchRow).getByRole("checkbox")
    expect(frenchBox).toHaveAttribute("aria-checked", "true")
    expect(frenchBox).toHaveAttribute("aria-disabled", "true")
    expect(within(frenchRow).getByText("from Bible-Study-S…")).toBeInTheDocument()

    const lingalaRow = within(container).getByText("Lingala").closest('[data-slot="command-item"]') as HTMLElement
    const lingalaBox = within(lingalaRow).getByRole("checkbox")
    expect(lingalaBox).toHaveAttribute("aria-checked", "true")
    expect(lingalaBox).toHaveAttribute("aria-disabled", "true")
    expect(within(lingalaRow).getByText("from Luke")).toBeInTheDocument()

    await user.type(within(container).getByPlaceholderText("Filter projects…"), "span")
    expect(within(container).queryByText("French")).not.toBeInTheDocument()

    const spanishRow = within(container).getByText("Spanish").closest('[data-slot="command-item"]') as HTMLElement
    const spanishCheckbox = within(spanishRow).getByRole("checkbox")
    expect(spanishCheckbox).not.toHaveAttribute("aria-disabled", "true")
    await user.click(spanishCheckbox)
    expect(onToggleProject).toHaveBeenCalledWith("l1", "p-es", true)
  })

  it("opens Move to menu from grip button excluding connected folders and calls onMoveTo", async () => {
    const user = userEvent.setup()
    const onMoveTo = vi.fn()
    render(<Harness onMoveTo={onMoveTo} />)

    await user.click(
      screen.getByRole("button", { name: "Move Key-Biblical-Terms-Brief.md" }),
    )
    expect(screen.getByText("Move to")).toBeInTheDocument()
    expect(screen.queryByRole("menuitem", { name: "Bible-Study-Series" })).not.toBeInTheDocument()

    await user.click(screen.getByRole("menuitem", { name: "Handouts" }))
    expect(onMoveTo).toHaveBeenCalledWith("u1", "hand")
  })

  it("shows Lost connection + Reconnect, Folder settings action, and inline NewFolderRow", async () => {
    const user = userEvent.setup()
    const onReconnect = vi.fn()
    const onOpenSettings = vi.fn()
    const onCreateFolder = vi.fn(async () => {})

    render(
      <Harness
        creatingFolder
        onReconnect={onReconnect}
        onOpenSettings={onOpenSettings}
        onCreateFolder={onCreateFolder}
      />,
    )

    expect(screen.getByText("Lost connection")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Reconnect" }))
    expect(onReconnect).toHaveBeenCalledWith("ind")

    const settingsButtons = screen.getAllByRole("button", { name: "Folder settings" })
    await user.click(settingsButtons[0])
    expect(onOpenSettings).toHaveBeenCalledWith("bss")

    await user.type(screen.getByPlaceholderText("Folder name"), "Sermons")
    await user.click(screen.getByRole("button", { name: "Create folder" }))
    expect(onCreateFolder).toHaveBeenCalledWith("Sermons")
  })

  it("updates saveBack and adminsOnly from FolderSettingsDialog", async () => {
    const user = userEvent.setup()
    const onUpdateSettings = vi.fn()
    render(
      <I18nProvider>
        <FolderSettingsDialog
          folder={SAMPLE_NODES[0]}
          nodes={SAMPLE_NODES}
          onOpenChange={vi.fn()}
          onUpdateSettings={onUpdateSettings}
        />
      </I18nProvider>,
    )

    expect(screen.getByText("Google Drive")).toBeInTheDocument()
    expect(screen.getByText("translations / French / Luke-Study-01.docx")).toBeInTheDocument()

    const saveBackBox = screen
      .getByText("Save translations back to this folder")
      .closest("label")!
      .querySelector('[role="checkbox"]') as HTMLElement
    await user.click(saveBackBox)
    expect(onUpdateSettings).toHaveBeenCalledWith("bss", { saveBack: false })

    const adminsOnlyBox = screen
      .getByText("Only admins can see this folder")
      .closest("label")!
      .querySelector('[role="checkbox"]') as HTMLElement
    await user.click(adminsOnlyBox)
    expect(onUpdateSettings).toHaveBeenCalledWith("bss", { adminsOnly: true })
  })

  it("expands a file row to show source/export previews, version history with diff, and archive action", async () => {
    const user = userEvent.setup()
    const onPreviewSource = vi.fn()
    const onPreviewProjectExport = vi.fn()
    const onOpenDiff = vi.fn()
    const onArchiveToggle = vi.fn(async () => {})

    const versions: OrgFileVersionDto[] = [
      {
        id: "ver-2",
        nodeId: "u1",
        versionNumber: 2,
        name: "Key-Biblical-Terms-Brief.md",
        byteSize: 2048,
        contentSha256: "abc",
        mimeType: "text/markdown",
        uploadedBy: 2,
        uploadedByName: "alice",
        uploadedAt: "2026-12-16T01:00:00.000Z",
        diffSummary: {
          added: 2,
          updated: 1,
          removed: 0,
          unitCount: 12,
          byteDelta: 512,
          unchanged: false,
        },
      },
      {
        id: "ver-1",
        nodeId: "u1",
        versionNumber: 1,
        name: "Key-Biblical-Terms-Brief.md",
        byteSize: 1536,
        contentSha256: "def",
        mimeType: "text/markdown",
        uploadedBy: 1,
        uploadedByName: "ryder",
        uploadedAt: "2026-12-15T01:00:00.000Z",
        diffSummary: null,
      },
    ]

    render(
      <Harness
        preloadedVersionsByNode={{ u1: versions }}
        onPreviewSource={onPreviewSource}
        onPreviewProjectExport={onPreviewProjectExport}
        onOpenDiff={onOpenDiff}
        onArchiveToggle={onArchiveToggle}
      />,
    )

    await user.click(
      screen.getByRole("button", { name: /^Key-Biblical-Terms-Brief\.md/ }),
    )

    expect(screen.getByText("Version history")).toBeInTheDocument()
    expect(screen.getByText("alice")).toBeInTheDocument()
    expect(screen.getByText("ryder")).toBeInTheDocument()
    expect(screen.getByText("+2 · ~1 · -0")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Preview source" }))
    expect(onPreviewSource).toHaveBeenCalledWith("u1")

    await user.click(screen.getByRole("button", { name: "Preview export" }))
    expect(onPreviewProjectExport).toHaveBeenCalledWith("u1", "p-fr")

    await user.click(screen.getByRole("button", { name: "View diff" }))
    expect(onOpenDiff).toHaveBeenCalledWith(
      expect.objectContaining({ id: "u1" }),
      versions,
      2,
    )

    await user.click(screen.getByRole("button", { name: "Archive" }))
    expect(onArchiveToggle).toHaveBeenCalledWith("u1", true)
  })

  it("shows Archived badge and Restore button on archived file rows", async () => {
    const user = userEvent.setup()
    const onArchiveToggle = vi.fn(async () => {})
    const archivedNodes = SAMPLE_NODES.map((n) =>
      n.id === "u1" ? { ...n, archivedAt: "2026-12-16T10:00:00.000Z" } : n,
    )

    render(
      <Harness
        nodes={archivedNodes}
        preloadedVersionsByNode={{ u1: [] }}
        onArchiveToggle={onArchiveToggle}
      />,
    )

    expect(screen.getByText("Archived")).toBeInTheDocument()
    await user.click(
      screen.getByRole("button", { name: /^Key-Biblical-Terms-Brief\.md/ }),
    )
    await user.click(screen.getByRole("button", { name: "Restore" }))
    expect(onArchiveToggle).toHaveBeenCalledWith("u1", false)
  })
})
