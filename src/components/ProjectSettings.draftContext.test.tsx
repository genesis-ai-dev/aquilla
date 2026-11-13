// D10 — draftContext settings UI tests (swarm/p1-settings-ui).
//
// Why these tests exist:
//   1. The "Preceding committed-target cells" input renders when the section is
//      visible — confirms the field is wired up in the DOM.
//   2. Changing the value from 3 → 0 saves it when you leave the box, and only
//      that field of draftContext (AQU-2262: settings save as you change them).
//   3. The input clamps to [0, 10] when you leave it.
//
// ProjectSettings mounts a large tree (useProject, useProjectSettings, many
// hooks). We stub every hook to keep the test fast and focused on D10 only.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { ProjectSettings } from "./ProjectSettings"


vi.mock("@/components/org/OrgSidebar", () => ({
  OrgSidebar: () => <div data-testid="org-sidebar">sidebar</div>,
}))
vi.mock("@/components/org/OrgBreadcrumb", () => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  OrgBreadcrumb: ({ section, trail }: any) => (
    <div data-testid="org-breadcrumb">
      {section}
      {(trail ?? []).map((t: { label: string }) => ` › ${t.label}`).join("")}
    </div>
  ),
}))

import type { ProjectRecord } from "@/lib/parsers/types"

// ─── Shared project stub ─────────────────────────────────────────────────────

const PROJECT_ID = "proj-draft-ctx"

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: PROJECT_ID,
    name: "Draft Context Test Project",
    files: [],
    sourceLanguage: "English",
    targetLanguage: "French",
    syncRole: { level: 700, source: "creator" },
    draftContext: { precedingTargetCells: 3 },
    ...overrides,
  } as unknown as ProjectRecord
}

// ─── Hook mocks ──────────────────────────────────────────────────────────────

vi.mock("@/hooks/useProject", () => ({
  useProject: () => ({
    project: makeProject(),
    loading: false,
    refresh: vi.fn(),
  }),
}))

const patch = vi.hoisted(() => vi.fn())
vi.mock("@/hooks/useProjectSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useProjectSettings")>()
  const { useLiveProjectSettings } = await import("@/test-utils/live-project-settings")
  return {
    ...actual,
    useProjectSettings: () =>
      useLiveProjectSettings(() => ({ settings: { draftContext: { precedingTargetCells: 3 } }, patch })),
  }
})

vi.mock("@/hooks/useOrg", () => ({
  useOrg: () => ({ org: null }),
}))

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "tok", username: "tester" }, loading: false }),
}))

vi.mock("@/hooks/useAccounts", () => ({
  useAccounts: () => ({ active: null, sessions: [], loading: false, add: vi.fn(), activate: vi.fn(), remove: vi.fn() }),
}))

vi.mock("@/hooks/useCompletionSettings", () => ({
  buildCompletionSettings: vi.fn((existing: unknown, updates: unknown) => ({ ...Object(existing), ...Object(updates) })),
  DEFAULT_SYSTEM_PROMPT: "Translate accurately.",
}))

vi.mock("@/lib/completion/completion-service", async (importOriginal) => {
  // Partial mock: ProjectSettings and other modules in its render tree read
  // real constants from this module at module-eval time (FRONTIER_CHAT_URL via
  // lib/ab/feedback.ts, DEFAULT_COMPLETION_MAX_TOKENS for initial state) —
  // keep every real export and stub only the network-touching functions.
  const actual = await importOriginal<typeof import("@/lib/completion/completion-service")>()
  return {
    ...actual,
    fetchModels: vi.fn().mockResolvedValue([]),
    resolveProvider: vi.fn(() => "frontier"),
  }
})

vi.mock("@/lib/store/project-index", () => ({
  getProject: vi.fn().mockResolvedValue(null),
  updateProject: vi.fn().mockResolvedValue(undefined),
  patchProject: vi.fn().mockResolvedValue(null),
}))

vi.mock("@/lib/progress/read-validation-count", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/progress/read-validation-count")>()),
  readValidationCount: vi.fn(() => 1),
  readValidationCountAudio: vi.fn(() => 1),
}))

vi.mock("@/lib/store/user-api-keys", () => ({
  setUserApiKey: vi.fn(),
  useUserApiKey: vi.fn(() => null),
}))

vi.mock("@/lib/metrics/use-post-edit-metrics", () => ({
  usePostEditMetrics: () => ({
    metrics: null,
    isLoading: false,
    isError: false,
    revalidate: vi.fn(),
  }),
}))

// ─── Render helper ───────────────────────────────────────────────────────────

// AQU-501: Draft Context lives in the "AI" sub-menu pane —
// deep-link straight there via `?section=`.
function renderSettings() {
  return render(
    <MemoryRouter initialEntries={[`/project/${PROJECT_ID}/settings/ai`]}>
      <Routes>
        <Route path="/project/:id/settings" element={<ProjectSettings />} />
        <Route path="/project/:id/settings/:section" element={<ProjectSettings />} />
      </Routes>
    </MemoryRouter>,
  )
}

// ─── Tests ───────────────────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks()
  patch.mockResolvedValue({ kind: "ok" })
})

describe("ProjectSettings — Draft Context section (D10)", () => {
  it("renders the 'Preceding committed-target cells' input", () => {
    renderSettings()
    const input = screen.getByLabelText(/preceding committed-target cells/i) as HTMLInputElement
    expect(input).toBeTruthy()
    expect(input.type).toBe("number")
    expect(Number(input.value)).toBe(3)
  })

  it("reflects the draftContext value from the project record", () => {
    renderSettings()
    const input = screen.getByLabelText(/preceding committed-target cells/i) as HTMLInputElement
    expect(Number(input.value)).toBe(3)
  })

  it("saves a changed value when you leave the box, and only that field", async () => {
    renderSettings()
    const input = screen.getByLabelText(/preceding committed-target cells/i)
    fireEvent.change(input, { target: { value: "0" } })
    expect(patch).not.toHaveBeenCalled()
    fireEvent.blur(input)
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1))
    expect(patch.mock.calls[0][0]).toEqual({ draftContext: { precedingTargetCells: 0 } })
    expect(patch.mock.calls[0][1]).toMatchObject({ mergeKeys: ["draftContext"] })
  })

  it("clamps input to minimum 0", async () => {
    renderSettings()
    const input = screen.getByLabelText(/preceding committed-target cells/i) as HTMLInputElement
    fireEvent.change(input, { target: { value: "-5" } })
    fireEvent.blur(input)
    await waitFor(() => expect(Number(input.value)).toBe(0))
    expect(patch.mock.calls[0][0]).toEqual({ draftContext: { precedingTargetCells: 0 } })
  })

  it("clamps input to maximum 10", async () => {
    renderSettings()
    const input = screen.getByLabelText(/preceding committed-target cells/i) as HTMLInputElement
    fireEvent.change(input, { target: { value: "99" } })
    fireEvent.blur(input)
    await waitFor(() => expect(Number(input.value)).toBe(10))
    expect(patch.mock.calls[0][0]).toEqual({ draftContext: { precedingTargetCells: 10 } })
  })
})
