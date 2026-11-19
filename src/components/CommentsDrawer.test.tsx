/**
 * AQU-427 — Tests that CommentsDrawer correctly gates the comment UI
 * by role level and shows a human-readable denial for unpermitted roles.
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { CommentsDrawer } from "./CommentsDrawer"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { CellData } from "@/hooks/useCells"
import { ROLE } from "@/lib/frontier/roles"
import type { CommentRefusal } from "@/lib/sync/comment-refusals"

// CommentsDrawer renders CommentThread — mock it to avoid deep render trees.
vi.mock("./CommentThread", () => ({
  CommentThread: () => <div data-testid="comment-thread" />,
}))

function makeProject(roleLevel: number | null): ProjectRecord {
  const base: ProjectRecord = {
    id: "proj-1",
    name: "Test Project",
    sourceLanguage: "en",
    targetLanguage: "fr",
    createdAt: new Date().toISOString(),
    files: [],
    members: [],
  }
  if (roleLevel !== null) {
    return {
      ...base,
      syncRole: { level: roleLevel, name: "test", source: "server", fetchedAt: new Date().toISOString() },
    }
  }
  return base
}

const CELL: CellData = {
  id: "cell-1",
  fileId: "file-1",
  original: "Hello",
  translated: "Bonjour",
  context: "GEN 1:1",
  group: "g1",
  type: "text",
  status: "unvalidated",
  validationStatus: "none",
  activeValidators: [],
  validationHistory: [],
  history: [],
  threads: [],
}

const noop = () => {}

function renderDrawer(project: ProjectRecord) {
  return render(
    <CommentsDrawer
      project={project}
      cell={CELL}
      onClose={noop}
      onNewThread={noop}
      onReply={noop}
      onResolve={noop}
      onReopen={noop}
    />,
  )
}

describe("CommentsDrawer — comment input gating (AQU-427)", () => {
  it("shows New-thread textarea for COMMENTER (200) — can comment", () => {
    renderDrawer(makeProject(ROLE.COMMENTER))
    expect(screen.getByRole("textbox")).toBeInTheDocument()
    expect(screen.queryByTestId("comments-drawer-denial")).not.toBeInTheDocument()
  })

  it("shows New-thread textarea for CONTRIBUTOR (400)", () => {
    renderDrawer(makeProject(ROLE.CONTRIBUTOR))
    expect(screen.getByRole("textbox")).toBeInTheDocument()
    expect(screen.queryByTestId("comments-drawer-denial")).not.toBeInTheDocument()
  })

  it("hides textarea and shows denial message for VIEWER (100)", () => {
    renderDrawer(makeProject(ROLE.VIEWER))
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument()
    const denial = screen.getByTestId("comments-drawer-denial")
    expect(denial).toBeInTheDocument()
    // The message must name the minimum role, not just say "read-only"
    expect(denial.textContent).toMatch(/commenter/i)
  })

  it("hides textarea and shows denial message for low unknown level (50)", () => {
    renderDrawer(makeProject(50))
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument()
    const denial = screen.getByTestId("comments-drawer-denial")
    expect(denial.textContent).toMatch(/commenter/i)
  })

  it("shows New-thread textarea for local project (no syncRole)", () => {
    // Local projects have no syncRole — legacy behaviour: canEditComments=true.
    renderDrawer(makeProject(null))
    expect(screen.getByRole("textbox")).toBeInTheDocument()
  })

  it("AQU-2675: a git-imported project says git, not a role it doesn't have", () => {
    renderDrawer({
      ...makeProject(null),
      permissions: { source: "gitlab", canEditContent: false, canEditComments: false, canResolveComments: false, canPush: false },
    })
    expect(screen.getByTestId("comments-drawer-denial")).toHaveTextContent("Read-only (imported from git)")
  })
})

describe("CommentsDrawer — the new-thread field has a real accessible name", () => {
  /**
   * AQU-1338: the composer's only name used to be its placeholder, which
   * disappears on the first keystroke and which screen readers and DOM-reading
   * agents may never announce. A live Jev journey stalled on this field.
   */
  it("names the field without a visible heading", () => {
    renderDrawer(makeProject(ROLE.COMMENTER))
    expect(screen.getByRole("textbox", { name: "New thread" })).toHaveAttribute("aria-label", "New thread")
    expect(screen.queryByText("New thread")).not.toBeInTheDocument()
  })

  it("keeps the placeholder as an additional hint", () => {
    renderDrawer(makeProject(ROLE.COMMENTER))
    expect(screen.getByRole("textbox", { name: "New thread" }))
      .toHaveAttribute("placeholder", "Leave a comment...")
    expect(screen.getByRole("button", { name: "Post" })).toHaveAttribute("data-variant", "outline")
  })
})

describe("CommentsDrawer — @mention a project member (AQU-761)", () => {
  it("suggests roster members and inserts the one that is picked", async () => {
    const user = userEvent.setup()
    const onNewThread = vi.fn()
    render(
      <CommentsDrawer
        project={makeProject(ROLE.COMMENTER)}
        cell={CELL}
        onClose={noop}
        onNewThread={onNewThread}
        onReply={noop}
        onResolve={noop}
        onReopen={noop}
        currentUsername="alice"
        mentionRoster={[{ username: "alice" }, { username: "bob" }, { username: "carol" }]}
      />,
    )
    const field = screen.getByRole("textbox", { name: "New thread" })
    await user.type(field, "Please review @b")
    expect(screen.getByRole("option", { name: "@bob" })).toBeInTheDocument()
    expect(screen.queryByRole("option", { name: "@alice" })).not.toBeInTheDocument()
    await user.click(screen.getByRole("option", { name: "@bob" }))
    expect(field.querySelector("[data-mention='bob']")).toHaveTextContent("@bob")
    expect(screen.getByRole("button", { name: "Post" })).toHaveAttribute("data-variant", "default")
    await user.click(screen.getByRole("button", { name: "Post" }))
    expect(onNewThread).toHaveBeenCalledWith("Please review @[bob] ")
  })
})

/**
 * AQU-1815: the editor passes the drawer the caller's lane-scoped mention
 * list when the org hides the roster from them. The drawer must carry the
 * restricted flag to the composer, so an empty list reads "no one in your
 * lanes", never "no one on this project".
 */
describe("CommentsDrawer — lane-scoped mention list (AQU-1815)", () => {
  it("passes the restricted flag through to the new-thread composer", async () => {
    const user = userEvent.setup()
    render(
      <CommentsDrawer
        project={makeProject(ROLE.COMMENTER)}
        cell={CELL}
        onClose={noop}
        onNewThread={noop}
        onReply={noop}
        onResolve={noop}
        onReopen={noop}
        currentUsername="carol"
        mentionRoster={[]}
        mentionRestricted
      />,
    )
    await user.type(screen.getByRole("textbox", { name: "New thread" }), "@")
    expect(screen.getByText("No one in your language lanes to mention yet.")).toBeInTheDocument()
    expect(screen.queryByText("No one on this project to mention.")).not.toBeInTheDocument()
  })

  it("still offers the lane-scoped names it was given", async () => {
    const user = userEvent.setup()
    render(
      <CommentsDrawer
        project={makeProject(ROLE.COMMENTER)}
        cell={CELL}
        onClose={noop}
        onNewThread={noop}
        onReply={noop}
        onResolve={noop}
        onReopen={noop}
        currentUsername="carol"
        mentionRoster={[{ username: "bob" }, { username: "mia" }]}
        mentionRestricted
      />,
    )
    await user.type(screen.getByRole("textbox", { name: "New thread" }), "@")
    expect(screen.getByRole("option", { name: "@bob" })).toBeInTheDocument()
    expect(screen.getByRole("option", { name: "@mia" })).toBeInTheDocument()
  })
})

// ── AQU-1957: a refused comment says so where it was typed ───────────────────

describe("CommentsDrawer — refused comment submissions (AQU-1957)", () => {
  function renderWithRefusals(refusals: CommentRefusal[], roleLevel: number = ROLE.COMMENTER) {
    return render(
      <CommentsDrawer
        project={makeProject(roleLevel)}
        cell={CELL}
        liveComments={[]}
        onClose={noop}
        onNewThread={noop}
        onReply={noop}
        onResolve={noop}
        onReopen={noop}
        submitRefusals={refusals}
      />,
    )
  }

  const refusal = (id: string, reason: string): CommentRefusal => ({
    id,
    commentId: `cmt-${id}`,
    kind: "comment.create",
    status: 403,
    reason,
  })

  it("shows nothing when no comment was refused", () => {
    renderWithRefusals([])
    expect(screen.queryByTestId("comments-drawer-submit-refused")).not.toBeInTheDocument()
  })

  it("names the role refusal for a single refused comment", () => {
    renderWithRefusals([refusal("r1", "role too low for comment.create")])
    expect(screen.getByTestId("comments-drawer-submit-refused")).toHaveTextContent(
      "1 comment you wrote wasn't posted — your role wasn't allowed to comment on this project.",
    )
  })

  it("counts several refusals and reports the dominant reason", () => {
    renderWithRefusals([
      refusal("r1", "role too low for comment.create"),
      refusal("r2", "role too low for comment.create"),
      refusal("r3", "file 'file-1' not in scope for comment.create"),
    ])
    expect(screen.getByTestId("comments-drawer-submit-refused")).toHaveTextContent(
      "3 comments you wrote weren't posted — your role wasn't allowed to comment on this project.",
    )
  })

  it("falls back to the server's raw reason rather than swallowing an unmapped one", () => {
    renderWithRefusals([refusal("r1", "some brand new server refusal")])
    expect(screen.getByTestId("comments-drawer-submit-refused")).toHaveTextContent(
      "some brand new server refusal",
    )
  })

  it("still reports the refusal to a role that can no longer comment", () => {
    // The refusal is the past tense of a role that may have changed since; the
    // denial and the refusal are different sentences and both must be visible.
    renderWithRefusals([refusal("r1", "role too low for comment.create")], ROLE.VIEWER)
    expect(screen.getByTestId("comments-drawer-denial")).toBeInTheDocument()
    expect(screen.getByTestId("comments-drawer-submit-refused")).toBeInTheDocument()
  })
})
