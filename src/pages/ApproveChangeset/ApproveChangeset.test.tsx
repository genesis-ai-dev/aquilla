import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Routes, Route } from "react-router-dom"
import { ApproveChangeset } from "./ApproveChangeset"

let sessionValue: { session: { jwt: string } | null; loading: boolean } = {
  session: { jwt: "test-jwt" },
  loading: false,
}
vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => sessionValue,
}))

const APPROVAL_DATA = {
  changesetId: "cs-1",
  projectId: "proj-1",
  projectName: "Blackfoot",
  status: "staged",
  autonomyMode: "ask",
  summary: {
    translationsAdded: 3,
    translationsModified: 1,
    warnings: [{ message: "term 'covenant' rendered 3 ways" }],
  },
  digest: "sha256:0123456789abcdef0123456789abcdef",
  createdAt: "2026-07-13T00:00:00.000Z",
  expiresAt: "2026-07-14T00:00:00.000Z",
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/approve/cs-1"]}>
      <Routes>
        <Route path="/approve/:changesetId" element={<ApproveChangeset />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  sessionValue = { session: { jwt: "test-jwt" }, loading: false }
  vi.restoreAllMocks()
})

describe("ApproveChangeset", () => {
  it("renders the server-computed summary facts from the GET", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toContain("/api/v2/changesets/cs-1/approval")
      return new Response(JSON.stringify(APPROVAL_DATA), { status: 200 })
    })
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText("Blackfoot")).toBeInTheDocument()
    expect(screen.getByText(/translations added/i)).toBeInTheDocument()
    expect(screen.getByText("3")).toBeInTheDocument()
    expect(screen.getByText(/translations modified/i)).toBeInTheDocument()
    expect(screen.getByText(/covenant/i)).toBeInTheDocument()
  })

  it("approve POSTs the digest fetched from GET and shows the success state", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/approval")) {
        return new Response(JSON.stringify(APPROVAL_DATA), { status: 200 })
      }
      if (url.endsWith("/approve")) {
        const body = JSON.parse(String(init?.body)) as { digest: string }
        expect(body.digest).toBe(APPROVAL_DATA.digest)
        return new Response(
          JSON.stringify({ confirmationId: "conf-1", expiresAt: "2026-07-13T00:15:00.000Z" }),
          { status: 200 },
        )
      }
      throw new Error(`unexpected fetch: ${url}`)
    })
    vi.stubGlobal("fetch", fetchMock)

    renderPage()
    await screen.findByText("Blackfoot")

    screen.getByRole("button", { name: /approve/i }).click()

    await waitFor(() => {
      expect(screen.getByText(/return to your agent/i)).toBeInTheDocument()
    })
  })

  it("renders a receipt-only CreateProject summary instead of 'No changes summarized.'", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: {
        command: "CreateProject",
        projectName: "Brand New",
        newProjectId: "brand-new",
        targetOrg: "Acme",
        targetOrgId: "10",
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText(/command/i)).toBeInTheDocument()
    expect(screen.getByText("CreateProject")).toBeInTheDocument()
    expect(screen.getByText("Brand New")).toBeInTheDocument()
    expect(screen.getByText("brand-new")).toBeInTheDocument()
    // The org shows by name; its id is only a hover hint, never a fact line.
    expect(screen.getByText("Acme")).toHaveAttribute("title", "10")
    expect(screen.queryByText(/target org id/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
  })

  it("states an AddOrgMember change in plain language — who, which org, what role (AQU-1235)", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: {
        command: "AddOrgMember",
        orgMemberUsername: "bob",
        targetOrg: "Acme",
        targetOrgId: "10",
        orgMemberNewRole: "contributor",
        orgMemberCurrentRole: "not a member",
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    // The approver must be able to answer "who, where, what role" without
    // reading the raw plan — a blind approval is the failure mode here.
    expect(await screen.findByText("AddOrgMember")).toBeInTheDocument()
    expect(screen.getByText("bob")).toBeInTheDocument()
    expect(screen.getByText("Acme")).toBeInTheDocument()
    expect(screen.getByText("contributor")).toBeInTheDocument()
    expect(screen.getByText(/org member new role/i)).toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
  })

  it("names the org and its incoming owner for a CreateOrg changeset (AQU-1221)", async () => {
    // The human approving a tenant creation must be told WHAT is created and WHO
    // ends up owning it — an org name alone is not enough to authorize on.
    const data = {
      ...APPROVAL_DATA,
      summary: {
        command: "CreateOrg",
        orgName: "Partner Co",
        orgOwner: "alice",
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText("CreateOrg")).toBeInTheDocument()
    expect(screen.getByText(/org name/i)).toBeInTheDocument()
    expect(screen.getByText("Partner Co")).toBeInTheDocument()
    expect(screen.getByText(/org owner/i)).toBeInTheDocument()
    expect(screen.getByText("alice")).toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
  })

  it("renders per-key settings previews for an UpdateProjectSettings changeset", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: {
        command: "UpdateProjectSettings",
        projectId: "proj-1",
        ifMatchVersion: 1,
        settingsChanges: { targetLanguage: "de", validationCount: "5" },
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText(/Settings changes/i)).toBeInTheDocument()
    expect(screen.getByText("targetLanguage")).toBeInTheDocument()
    expect(screen.getByText("de")).toBeInTheDocument()
    expect(screen.getByText("validationCount")).toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
  })

  // AQU-1179: an EmitEvents changeset's whole effect is the `events` array,
  // which the scalar-fact filter drops — so this page used to offer a reviewer
  // "No changes summarized." above an Approve button that applied real writes.
  it("renders an EmitEvents changeset as plain-language effect lines", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: {
        events: [
          { kind: "term.create", count: 2, testimony: false, label: "Add 2 glossary terms" },
          {
            kind: "term.approve",
            count: 1,
            testimony: false,
            label: "Approve a glossary term — enforced for everyone on the project",
          },
        ],
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText("Add 2 glossary terms")).toBeInTheDocument()
    expect(screen.getByText(/enforced for everyone on the project/i)).toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
    // The raw event kind is never what the reviewer is asked to consent to.
    expect(screen.queryByText("term.approve")).not.toBeInTheDocument()
  })

  it("falls back to kind × count for a changeset staged before effect labels existed", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: { events: [{ kind: "comment.create", count: 4 }], warnings: [] },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText("comment.create × 4")).toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
  })

  // AQU-1185: a role grant must never be approved blind — the page lists one
  // plain-language line per membership change, straight from the server.
  it("renders one line per change for a membership changeset", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: {
        command: "Membership",
        projectId: "proj-1",
        membershipChanges: [
          "Add ana to proj-1 as contributor (400)",
          "Remove pat from proj-1",
        ],
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText(/Membership changes/i)).toBeInTheDocument()
    expect(screen.getByText("Add ana to proj-1 as contributor (400)")).toBeInTheDocument()
    expect(screen.getByText("Remove pat from proj-1")).toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
  })

  it("AQU-1184: names every staged validation with its cell and current text, not just a count", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: {
        events: [
          { kind: "cell.validate", count: 2, testimony: true },
          { kind: "comment.create", count: 1, testimony: false },
        ],
        testimony: [
          {
            kind: "cell.validate",
            fileId: "f1",
            cellId: "GEN 1:1",
            text: "En el principio creó Dios los cielos y la tierra",
            truncated: false,
          },
          {
            kind: "cell.validate",
            fileId: "f1",
            cellId: "GEN 1:2",
            laneId: "pt",
            text: "Y la tierra estaba desordenada y vacía",
            truncated: true,
          },
        ],
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    // The approver endorses specific sentences — each cell id and its text are on the page.
    expect(await screen.findByText(/Validations to endorse \(2\)/i)).toBeInTheDocument()
    expect(screen.getByText(/cell\.validate · GEN 1:1/)).toBeInTheDocument()
    expect(
      screen.getByText("En el principio creó Dios los cielos y la tierra"),
    ).toBeInTheDocument()
    // Lane-qualified rows name their lane, and truncated text is marked as cut.
    expect(screen.getByText(/cell\.validate · GEN 1:2 · pt/)).toBeInTheDocument()
    expect(screen.getByText("Y la tierra estaba desordenada y vacía…")).toBeInTheDocument()
    // The array must not leak into the flat fact list as "[object Object]".
    expect(screen.queryByText(/\[object Object\]/)).not.toBeInTheDocument()
  })

  it("AQU-1184: a changeset with no validations renders no testimony section", async () => {
    const data = {
      ...APPROVAL_DATA,
      summary: { events: [{ kind: "comment.create", count: 1, testimony: false }], warnings: [] },
    }
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(data), { status: 200 })))

    renderPage()

    expect(await screen.findByText("Blackfoot")).toBeInTheDocument()
    expect(screen.queryByText(/Validations to endorse/i)).not.toBeInTheDocument()
  })

  it("renders the entry path and content preview for a Living Memory changeset", async () => {
    // AQU-1228: approving IS the memory review, so the human must see WHAT the
    // entry says — "Command: AddDecision" alone is a blind approval.
    const data = {
      ...APPROVAL_DATA,
      summary: {
        command: "AddDecision",
        projectId: "proj-1",
        memoryWrites: [
          {
            path: "decisions/divine-name.md",
            action: "add",
            preview: "add decision: Render Lord as Господь, never Пан.",
          },
        ],
        warnings: [],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText(/Living Memory changes/i)).toBeInTheDocument()
    expect(screen.getByText("decisions/divine-name.md")).toBeInTheDocument()
    expect(screen.getByText(/never Пан/)).toBeInTheDocument()
    expect(screen.queryByText(/No changes summarized/i)).not.toBeInTheDocument()
  })

  it("renders per-cell before/after changes and a back-to-project link", async () => {
    const data = {
      ...APPROVAL_DATA,
      changes: {
        total: 202,
        truncated: true,
        items: [
          {
            fileId: "file-1",
            fileName: "Genesis",
            cellId: "c-a",
            canonicalRef: "GEN 1:1",
            source: "In the beginning",
            before: "Old draft",
            after: "New draft",
          },
          {
            fileId: "file-1",
            fileName: "Genesis",
            cellId: "c-b",
            canonicalRef: "GEN 1:2",
            source: "And the earth",
            before: null,
            after: "Fresh translation",
          },
        ],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText(/Changes \(202\)/)).toBeInTheDocument()
    expect(screen.getByText(/GEN 1:1/)).toBeInTheDocument()
    expect(screen.getByText("Old draft")).toBeInTheDocument()
    expect(screen.getByText("New draft")).toBeInTheDocument()
    expect(screen.getByText("Fresh translation")).toBeInTheDocument()
    // 202 total, 2 shown — the truncation notice keeps the reviewer honest.
    expect(screen.getByText(/and 200 more changes/i)).toBeInTheDocument()
    const back = screen.getByRole("link", { name: /back to Blackfoot/i })
    // AQU-1535: the overview route is `/projects/:id`; a bare `/project/:id`
    // used to land the reviewer on the 404 catch-all.
    expect(back).toHaveAttribute("href", "/projects/proj-1")
  })

  it("renders an import preview for a PlanImport changeset", async () => {
    const data = {
      ...APPROVAL_DATA,
      importPreview: {
        fileName: "genesis.usfm",
        fileType: "usfm",
        totalCells: 25,
        sampleCells: [
          { canonicalRef: "GEN 1:1", content: "In the beginning" },
          { canonicalRef: "GEN 1:2", content: "And the earth" },
        ],
      },
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(data), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    expect(await screen.findByText(/Import preview/i)).toBeInTheDocument()
    expect(screen.getByText(/genesis\.usfm/)).toBeInTheDocument()
    expect(screen.getByText("In the beginning")).toBeInTheDocument()
    expect(screen.getByText(/and 23 more cells/i)).toBeInTheDocument()
  })

  it("shows a not-authorized message on 403", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { code: "permission_denied", message: "not your changeset" } }),
        { status: 403 },
      )
    })
    vi.stubGlobal("fetch", fetchMock)

    renderPage()

    // AQU-820: the server's raw message never renders — the keyed 403 sentence does.
    expect(await screen.findByText("You aren't authorized to view this approval.")).toBeInTheDocument()
    expect(screen.queryByText("not your changeset")).not.toBeInTheDocument()
  })

  /**
   * AQU-1673 — the surface a partner actually lands on from an import.
   *
   * A QA walk of PR #1176 approved a session-staged import here and the cell
   * never changed: approve only mints the confirmation, and the only
   * commitChangeset caller in src/ was the in-chat agent card. For a plan the
   * app staged itself there is no agent to come back, so approving here has to
   * apply it — and must still NOT, for an agent's plan, or it races the agent.
   */
  function stubApproveFlow(credentialId?: string) {
    const calls: { url: string; method: string }[] = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET" })
      if (url.includes("/sync-token")) {
        return new Response(
          JSON.stringify({ token: "sync-token", expiresAt: "2026-07-14T00:00:00.000Z" }),
          { status: 200 },
        )
      }
      if (url.includes("/commit")) {
        return new Response(JSON.stringify({ ...APPROVAL_DATA, status: "committed" }), {
          status: 200,
        })
      }
      if (url.endsWith("/approve")) {
        return new Response(
          JSON.stringify({ confirmationId: "conf-1", expiresAt: "2026-07-14T00:00:00.000Z" }),
          { status: 200 },
        )
      }
      return new Response(
        JSON.stringify(credentialId ? { ...APPROVAL_DATA, credentialId } : APPROVAL_DATA),
        { status: 200 },
      )
    })
    vi.stubGlobal("fetch", fetchMock)
    return calls
  }

  it("applies a session-staged plan on approve, and says so instead of naming an agent", async () => {
    const calls = stubApproveFlow("session")
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole("button", { name: /approve/i }))

    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url.includes("/commit"))).toBe(true),
    )
    const approveAt = calls.findIndex((c) => c.url.endsWith("/approve"))
    const commitAt = calls.findIndex((c) => c.url.includes("/commit"))
    expect(commitAt).toBeGreaterThan(approveAt)
    // Nobody to return to — the copy must not send them to an agent.
    expect(await screen.findByText(/now in the file/i)).toBeInTheDocument()
    expect(screen.queryByText(/return to your agent/i)).not.toBeInTheDocument()
  })

  it("leaves an agent's plan for the agent to commit, and says to return to it", async () => {
    const calls = stubApproveFlow("cred-pat-1")
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole("button", { name: /approve/i }))

    expect(await screen.findByText(/return to your agent/i)).toBeInTheDocument()
    expect(calls.some((c) => c.url.includes("/commit"))).toBe(false)
  })

  it("treats an older server with no credentialId as an agent's plan", async () => {
    const calls = stubApproveFlow()
    const user = userEvent.setup()
    renderPage()

    await user.click(await screen.findByRole("button", { name: /approve/i }))

    expect(await screen.findByText(/return to your agent/i)).toBeInTheDocument()
    expect(calls.some((c) => c.url.includes("/commit"))).toBe(false)
  })
})
