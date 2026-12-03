// AQU-2811 — THE ELEVENLABS CONNECTION IS AN INTEGRATION, AND LIVES WITH THE
// OTHERS.
//
// Living on the Edge connected their key from the Voices rail's "Add a voice"
// panel, and needed help finding it (2026-12-01). Project settings did carry
// the same row, but buried in the Voice card between two TTS keys that ARE
// project settings — while this key is the user's own, per device, and is what
// every ElevenLabs feature in the app runs on.
//
// Regression guard: a search for "elevenlabs" lands on an Integrations section
// of its own, and the Voice card no longer answers for it.

import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen } from "@testing-library/react"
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

const PROJECT_ID = "proj-elevenlabs-placement"

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: PROJECT_ID,
    name: "The Journey — Arabic",
    files: [{ id: "f1", name: "GEN.usfm", type: "usfm", createdAt: "", cellCount: 1 }],
    sourceLanguage: "English",
    targetLanguage: "French",
    syncRole: { level: 700, source: "creator" },
    ...overrides,
  } as unknown as ProjectRecord
}

vi.mock("@/hooks/useProject", () => ({
  useProject: () => ({ project: makeProject(), loading: false, refresh: vi.fn() }),
}))

vi.mock("@/hooks/useProjectSettings", () => ({
  useProjectSettings: () => ({
    canEdit: true,
    reasonCannotEdit: null,
    patch: vi.fn().mockResolvedValue({ kind: "ok" }),
    version: 1,
    updatedAt: null,
    updatedBy: null,
    conflict: false,
    dismissConflict: vi.fn(),
    settings: {},
    hasFetched: true,
    isOnline: true,
    refresh: vi.fn(),
  }),
}))

vi.mock("@/hooks/useOrg", () => ({ useOrg: () => ({ org: null }) }))

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "tok", username: "tester" }, loading: false }),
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
}))

vi.mock("@/lib/progress/read-validation-count", () => ({
  readValidationCount: vi.fn(() => 1),
  readValidationCountAudio: vi.fn(() => 1),
}))

vi.mock("@/lib/store/user-api-keys", () => ({
  setUserApiKey: vi.fn(),
  useUserApiKey: vi.fn(() => null),
}))

vi.mock("@/lib/metrics/use-post-edit-metrics", () => ({
  usePostEditMetrics: () => ({ metrics: null, isLoading: false, isError: false, revalidate: vi.fn() }),
}))

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/project/:id/settings" element={<ProjectSettings />} />
        <Route path="/project/:id/settings/:section" element={<ProjectSettings />} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("ProjectSettings — where the ElevenLabs connection lives (AQU-2811)", () => {
  it("files the connection under Integrations, not Voice", () => {
    renderAt(`/project/${PROJECT_ID}/settings?q=elevenlabs`)
    // The key field itself, reachable with nothing to hunt for.
    expect(screen.getByLabelText(/elevenlabs api key/i)).toBeTruthy()
    // Grouped under Integrations — where someone looks for a connection.
    expect(screen.getByText("Integrations", { exact: true })).toBeTruthy()
  })

  it("does not leave a second copy behind in the Voice card", () => {
    // Searching the Voice card's own subject must not turn up a key field that
    // has moved: one connect form, in one place.
    renderAt(`/project/${PROJECT_ID}/settings?q=gemini`)
    expect(screen.getByText(/gemini api key/i)).toBeTruthy()
    expect(screen.queryByLabelText(/elevenlabs api key/i)).toBeNull()
  })

  it("is offered on a local project too, since the key is the user's own", () => {
    // Monday and Airtable are cloud-only — their link lives on the server
    // against the project's org. This key lives on the device, so a project
    // with no org still speaks with it.
    renderAt(`/project/${PROJECT_ID}/settings?q=elevenlabs`)
    expect(screen.getByLabelText(/elevenlabs api key/i)).toBeTruthy()
    expect(screen.queryByText(/monday/i)).toBeNull()
  })

  it("says what the connection is for, so the section explains itself", () => {
    renderAt(`/project/${PROJECT_ID}/settings?q=elevenlabs`)
    expect(screen.getByText(/Speak lines with ElevenLabs voices/i)).toBeTruthy()
    expect(screen.getByText(/it is yours, not the project's/i)).toBeTruthy()
  })

  it("carries the permissions list the key has to be created with", () => {
    // The thing the client actually got stuck on. It travels with the connect
    // form, so it is here as well as in the Voices rail.
    renderAt(`/project/${PROJECT_ID}/settings?q=elevenlabs`)
    const permissions = screen.getByTestId("elevenlabs-key-permissions")
    expect(permissions).toHaveTextContent("Text to Speech")
    expect(permissions).toHaveTextContent("Speech to Speech")
  })
})
