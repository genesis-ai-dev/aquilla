import { useState } from "react"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "vitest"
import type {
  OrgFileNodeDto,
  OrgFileProjectDto,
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
    updatedAt: "2026-12-16T00:00:00.000Z",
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
  onToggleProject = vi.fn(),
  onOpenSettings = vi.fn(),
  onReconnect = vi.fn(),
  onMoveTo = vi.fn(),
  onCreateFolder = vi.fn(async () => {}),
  onCancelCreateFolder = vi.fn(),
}: {
  nodes?: OrgFileNodeDto[]
  query?: string
  creatingFolder?: boolean
  onToggleProject?: (nodeId: string, projectId: string, enabled: boolean) => void
  onOpenSettings?: (folderId: string) => void
  onReconnect?: (folderId: string) => void
  onMoveTo?: (nodeId: string, toParentId: string | null) => void
  onCreateFolder?: (name: string) => Promise<void>
  onCancelCreateFolder?: () => void
}) {
  const [openFolders, setOpenFolders] = useState<Record<string, boolean>>({
    bss: true,
    luke: true,
  })
  const [expandedAll, setExpandedAll] = useState<Record<string, boolean>>({})
  const [moveMenuNodeId, setMoveMenuNodeId] = useState<string | null>(null)

  return (
    <I18nProvider>
      <TooltipProvider>
        <OrgFilesTree
          nodes={nodes}
          projects={PROJECTS}
          query={query}
          canManage
          openFolders={openFolders}
          expandedAll={expandedAll}
          creatingFolder={creatingFolder}
          drag={null}
          moveMenuNodeId={moveMenuNodeId}
          onMoveMenuNodeIdChange={setMoveMenuNodeId}
          wasDragged={() => false}
          onRowPointerDown={() => {}}
          onToggleFolder={(id) =>
            setOpenFolders((prev) => ({ ...prev, [id]: !prev[id] }))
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

    const frenchRow = within(container).getByText("French").closest("label")!
    const frenchBox = within(frenchRow).getByRole("checkbox")
    expect(frenchBox).toHaveAttribute("aria-checked", "true")
    expect(frenchBox).toHaveAttribute("aria-disabled", "true")
    expect(within(frenchRow).getByText("from Bible-Study-S…")).toBeInTheDocument()

    const lingalaRow = within(container).getByText("Lingala").closest("label")!
    const lingalaBox = within(lingalaRow).getByRole("checkbox")
    expect(lingalaBox).toHaveAttribute("aria-checked", "true")
    expect(lingalaBox).toHaveAttribute("aria-disabled", "true")
    expect(within(lingalaRow).getByText("from Luke")).toBeInTheDocument()

    const spanishRow = within(container).getByText("Spanish").closest("label")!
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
})
