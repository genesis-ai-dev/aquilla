import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, waitFor, act } from "@testing-library/react"
import { createElement, StrictMode, type ReactNode } from "react"
import {
  useProjectSettings,
  describePatchFailure,
  broadcastProjectSettingsUpdated,
  PROJECT_SETTINGS_UPDATED_EVENT,
  type PatchOutcome,
  type ProjectSettingsUpdatedDetail,
  isCountStructuralOnlyPatch,
} from "./useProjectSettings"
import * as restClient from "@/lib/sync/project-settings"
import posthog from "@/lib/posthog"

vi.mock("@/lib/posthog", () => ({ default: { scope() { return { ...this, enabled: () => true } }, capture: vi.fn(), captureException: vi.fn() } }))

// AQU-2654: the real hook returns a NEW scope object whenever the account's
// analytics generation moves (several times per return to the tab). A test
// swaps `analyticsScope.current` and re-renders to reproduce that; left null,
// the hook returns the one mocked SDK object, as src/test-setup.ts does.
const analyticsScope = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }))
vi.mock("@/hooks/useAccountAnalytics", async () => {
  const { default: sdk } = await import("@/lib/posthog")
  return { useAccountAnalytics: () => analyticsScope.current ?? sdk }
})

vi.mock("@/hooks/useFrontierSession", () => ({
  useFrontierSession: () => ({ session: { jwt: "test-jwt", username: "ryder" } }),
}))

// The hook fetches via fetchProjectSettingsResult (fail-closed contract:
// {ok:false} = transport failure, {ok:true,value:null} = definitive 403/404).
// Legacy "response or null" test values wrap in the ok envelope here.
const mockSettingsFetch = (value: restClient.ProjectSettingsResponse | null) =>
  vi.spyOn(restClient, "fetchProjectSettingsResult").mockResolvedValue({ ok: true, value })

vi.mock("@/lib/store/project-index", () => ({
  getProject: vi.fn(async () => ({
    id: "p1", name: "P", sourceLanguage: "en", targetLanguage: "swh",
    files: [], members: [], createdAt: "",
    syncRole: { level: 700, name: "owner", source: "creator", fetchedAt: "" },
  })),
  patchProject: vi.fn(async (id: string, fn: (p: any) => any) => fn({ id })),
}))

beforeEach(() => {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true })
  // AQU-1277: the read-path tests don't mock the write, but the hook pushes
  // local settings when the server row looks absent — that PATCH went to
  // production identity for real. Tests that exercise the write path install
  // their own spy over this default.
  vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
    kind: "error",
    status: 0,
    message: "patchProjectSettings not mocked by this test",
  })
})

afterEach(() => {
  analyticsScope.current = null
  vi.restoreAllMocks()
})

describe("useProjectSettings — StrictMode race (BUG-TERM-1)", () => {
  it("applies server settings (incl. rules/sourceLanguage) after StrictMode mount→cleanup→remount", async () => {
    // Simulate React StrictMode's double-invoke: effect runs, cleanup fires
    // (which previously set aliveRef.current=false), then effect runs again.
    // On the OLD code the second mount's fetch resolved AFTER the cleanup had
    // set aliveRef.current=false, so refresh() hit `if (!aliveRef.current) return null`
    // and silently dropped the data — server stayed null, hasFetched stayed false
    // forever — causing ALL synced settings (rules, sourceLanguage, terminology
    // concepts, etc.) to never appear in the UI.

    // Use a deferred fetch so we control exactly when resolution happens
    // relative to simulated cleanup.
    let resolveServerFetch!: (v: any) => void
    vi.spyOn(restClient, "fetchProjectSettingsResult").mockImplementation(
      () => new Promise((res) => { resolveServerFetch = (v) => res({ ok: true, value: v }) }),
    )

    const { unmount } = renderHook(() => useProjectSettings("p1", 700))

    // Simulate StrictMode: unmount immediately (cleanup fires, setting
    // aliveRef.current=false on the old code) then remount in a new renderHook.
    unmount()
    const { result: result2 } = renderHook(() => useProjectSettings("p1", 700))

    // Now resolve the fetch on the NEW (surviving) mount — on the old code this
    // would be swallowed because aliveRef.current===false from the first cleanup;
    // on the fixed code the surviving mount resets aliveRef.current=true at the
    // start of its effect, so the fetch lands correctly.
    act(() => {
      resolveServerFetch({
        version: 17,
        updatedAt: "2026-05-01T00:00:00Z",
        updatedBy: { id: 1, username: "alex" },
        settings: {
          sourceLanguage: "fr",
          rules: [
            {
              id: "r1",
              name: "Terminology: God→Dieu",
              description: "Ensure 'God' is translated as 'Dieu'",
              severity: "major",
              source: "user",
              scope: "project",
              check: { type: "source-requires-target", sourcePattern: "God", targetPattern: "Dieu" },
              enabled: true,
              createdAt: "2026-05-01T00:00:00Z",
            },
          ],
        },
      })
    })

    // The surviving mount MUST apply the server data.
    // On the old code: hasFetched===false, server===null — this assertion fails.
    await waitFor(() => expect(result2.current.hasFetched).toBe(true))
    expect(result2.current.version).toBe(17)
    // sourceLanguage from server must override the IDB "en" value
    expect(result2.current.settings.sourceLanguage).toBe("fr")
    // rules (terminology concepts) must be present — this would be [] / undefined on old code
    expect(result2.current.settings.rules).toHaveLength(1)
    expect(result2.current.settings.rules![0].name).toBe("Terminology: God→Dieu")
  })
})

describe("useProjectSettings — read path", () => {
  // AQU-1771: the org policy rides on this response so a member outside the
  // org gets the org's real values; the hook must hand it on.
  it("exposes the org policy and visibility floors carried on the settings response", async () => {
    const orgPolicy = {
      rosterViewMinRole: 600,
      memberProgressViewMinRole: 500,
      allowSelfAssignment: true,
      allowScopedLaneAssignment: false,
      assignmentMinRole: 400,
      autoPropagateRepetitions: false,
      exportMinRole: null,
    }
    const visibilityFloors = {
      rosterViewMinRole: { org: 600, project: 700, effective: 700 },
      memberProgressViewMinRole: { org: 500, project: null, effective: 500 },
    }
    mockSettingsFetch({
      version: 1,
      updatedAt: "x",
      updatedBy: null,
      settings: { rosterViewMinRole: 700 },
      orgPolicy,
      visibilityFloors,
    })
    const { result } = renderHook(() => useProjectSettings("p1", 400))

    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    expect(result.current.orgPolicy).toEqual(orgPolicy)
    expect(result.current.visibilityFloors).toEqual(visibilityFloors)
  })

  it("starts exactly one settings request on an initially-online mount", async () => {
    const fetchSpy = mockSettingsFetch({
      version: 1,
      updatedAt: "x",
      updatedBy: null,
      settings: {},
    })
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(StrictMode, null, children)
    const { result } = renderHook(() => useProjectSettings("p1", 700), { wrapper })

    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  // `hasFetched` stays true on a move to another project, while the settings
  // held are still the first project's.
  it("says which project its server settings belong to", async () => {
    let answerSecond: () => void = () => {}
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("p2")) await new Promise<void>((resolve) => { answerSecond = resolve })
      return new Response(JSON.stringify({ version: 1, updatedAt: "x", updatedBy: null, settings: {} }), { status: 200 })
    })
    const { result, rerender } = renderHook(({ id }) => useProjectSettings(id, 700), { initialProps: { id: "p1" } })
    expect(result.current.fetchedProjectId).toBeNull()
    await waitFor(() => expect(result.current.fetchedProjectId).toBe("p1"))
    rerender({ id: "p2" })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(result.current.hasFetched).toBe(true)
    expect(result.current.fetchedProjectId).toBe("p1")
    await act(async () => { answerSecond() })
    await waitFor(() => expect(result.current.fetchedProjectId).toBe("p2"))
  })

  it("surfaces local IDB values immediately, then merges server values", async () => {
    // Use a deferred fetch so we can observe the local "en" state before the
    // server "fr" overwrites it. The local and server reads start together;
    // this deferred response gives the local state a visible polling window.
    let resolveServerFetch!: (v: any) => void
    vi.spyOn(restClient, "fetchProjectSettingsResult").mockImplementation(
      () =>
        new Promise((res) => {
          resolveServerFetch = (v) => res({ ok: true, value: v })
        }),
    )
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
    act(() => {
      resolveServerFetch({
        version: 3,
        updatedAt: "2026-04-29T10:00:00Z",
        updatedBy: { id: 1, username: "alex" },
        settings: { sourceLanguage: "fr", systemPrompt: "Be concise." },
      })
    })
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("fr"))
    expect(result.current.settings.systemPrompt).toBe("Be concise.")
    expect(result.current.version).toBe(3)
  })

  it("treats version 0 + empty server settings as no-server-row (keeps local)", async () => {
    mockSettingsFetch({
      version: 0,
      updatedAt: "2026-04-29T10:00:00Z",
      updatedBy: null,
      settings: {},
    })
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.version).toBe(0))
    expect(result.current.settings.sourceLanguage).toBe("en") // from local IDB
  })

  it("surfaces a locally-cached draftContext from IDB when the server has none (p1-draftcontext-idb)", async () => {
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.getProject).mockResolvedValueOnce({
      id: "p1", name: "P", sourceLanguage: "en", targetLanguage: "swh",
      files: [], members: [], createdAt: "",
      syncRole: { level: 700, name: "owner", source: "creator", fetchedAt: "" },
      draftContext: { precedingTargetCells: 7 },
    } as never)
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    // Local override (7) must win over the shipped default, not be dropped on offline/IDB load.
    await waitFor(() =>
      expect(result.current.settings.draftContext?.precedingTargetCells).toBe(7),
    )
  })

  it("canEdit is false when offline even at OWNER role", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false })
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.canEdit).toBe(false))
    expect(result.current.reasonCannotEdit).toBe("offline")
  })

  it("canEdit is false at CONTRIBUTOR (400)", async () => {
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 400))
    await waitFor(() => expect(result.current.canEdit).toBe(false))
    expect(result.current.reasonCannotEdit).toBe("role")
  })

  // AQU-255: floor raised to MAINTAINER (600) — PROJECT_LEAD (500) is now read-only.
  // Spec: 01-personas-and-roles.md §Role ladder row 600 — "change project settings
  // (languages, system prompt, validation rules, health) — maintainer".
  it("canEdit is false at PROJECT_LEAD (500) while online — below MAINTAINER floor", async () => {
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 500))
    await waitFor(() => expect(result.current.canEdit).toBe(false))
    expect(result.current.reasonCannotEdit).toBe("role")
  })

  it("canEdit is true at MAINTAINER (600) while online", async () => {
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 600))
    await waitFor(() => expect(result.current.canEdit).toBe(true))
    expect(result.current.reasonCannotEdit).toBeNull()
  })

  it("re-fetches when navigator transitions offline -> online", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false })
    const fetchSpy = mockSettingsFetch(null)
    renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(0))
    act(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, value: true })
      window.dispatchEvent(new Event("online"))
    })
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
  })

  it("re-fetches on window focus so another client's policy change propagates without reload (AQU-349)", async () => {
    const fetchSpy = mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: { id: 1, username: "ryder" },
      settings: { validationCount: 3 },
    })
    renderHook(() => useProjectSettings("p1", 700))
    // Initial mount fetch.
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    // The owner lowers the threshold on another client; this client only learns
    // of it on its next re-GET. A tab focus must trigger that re-GET.
    act(() => {
      window.dispatchEvent(new Event("focus"))
    })
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThan(1))
  })

  it("re-fetches on visibilitychange back to visible (AQU-349)", async () => {
    const fetchSpy = mockSettingsFetch(null)
    renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    act(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" })
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThan(1))
  })

  it("does not crash when local IDB read fails", async () => {
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.getProject).mockRejectedValueOnce(new Error("idb unavailable"))
    mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: { id: 1, username: "ryder" },
      settings: { sourceLanguage: "en" },
    })
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    // Should still surface server values even without local cache.
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
  })
})

describe("useProjectSettings — write path", () => {
  it("returns blocked-offline when offline, but still applies the edit locally", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false })
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.patchProject).mockClear()
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    // Wait for mount-time local-IDB read to settle before patching, otherwise
    // the mount setLocal races our optimistic setLocal inside patch.
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
    let got!: PatchOutcome
    await act(async () => {
      got = await result.current.patch({ sourceLanguage: "fr" })
    })
    expect(got.kind).toBe("blocked")
    if (got.kind === "blocked") expect(got.reason).toBe("offline")
    // Local state + IDB still receive the edit — the server gate only blocks
    // the server roundtrip, not the local apply.
    expect(result.current.settings.sourceLanguage).toBe("fr")
    expect(idbMod.patchProject).toHaveBeenCalled()
  })

  // AQU-255: synced below-floor writes must NOT apply locally — local apply
  // before role-check was the root cause of silent per-device divergence.
  // validationCount stays on the maintainer floor. Language keys do not
  // (AQU-984) and are covered in the language-only carve-out.
  it("returns blocked-role for below-MAINTAINER callers on synced projects and does NOT apply locally", async () => {
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.patchProject).mockClear()
    mockSettingsFetch(null)
    // PROJECT_LEAD (500) is below the MAINTAINER (600) floor for non-language keys
    const { result } = renderHook(() => useProjectSettings("p1", 500))
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
    let got!: PatchOutcome
    await act(async () => {
      got = await result.current.patch({ validationCount: 3 })
    })
    expect(got.kind).toBe("blocked")
    if (got.kind === "blocked") expect(got.reason).toBe("role")
    // CRITICAL: local state must NOT be mutated — AQU-255 acceptance criteria
    expect(result.current.settings.sourceLanguage).toBe("en")
    expect(idbMod.patchProject).not.toHaveBeenCalled()
  })

  // AQU-822: terminology is the one key whose floor is org-configurable. The
  // hook-wide MAINTAINER floor must keep applying to every other key, and to
  // terminology itself once the org floor is above the caller.
  describe("terminology-only carve-out (AQU-822)", () => {
    it("lets a contributor write terminology when the org floor is 400", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en" },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { terminology: [] } },
      })
      const { result } = renderHook(() =>
        useProjectSettings("p1", 400, { termbaseEditMinRole: 400 }),
      )
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ terminology: [] })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("still blocks a contributor's terminology write at the default floor (500)", async () => {
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 400))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ terminology: [] })
      })
      expect(got.kind).toBe("blocked")
      if (got.kind === "blocked") expect(got.reason).toBe("role")
      expect(patchSpy).not.toHaveBeenCalled()
    })

    it("does NOT widen any other key when the floor is lowered", async () => {
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() =>
        useProjectSettings("p1", 400, { termbaseEditMinRole: 400 }),
      )
      await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
      let sameCall!: PatchOutcome
      let mixedCall!: PatchOutcome
      await act(async () => {
        sameCall = await result.current.patch({ sourceLanguage: "fr" })
        // A patch that bundles terminology with another key is NOT
        // terminology-only — it keeps the maintainer floor.
        mixedCall = await result.current.patch({ terminology: [], sourceLanguage: "fr" })
      })
      expect(sameCall.kind).toBe("blocked")
      expect(mixedCall.kind).toBe("blocked")
      expect(patchSpy).not.toHaveBeenCalled()
    })
  })

  // AQU-1086 / AQU-984: language keys default to project lead when unset.
  // An explicit stored floor is a different value and is kept.
  describe("language-only carve-out (AQU-1086 / AQU-984)", () => {
    it("lets a project lead change languages when the org floor is 500", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en" },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { targetLanguage: "de" } },
      })
      const { result } = renderHook(() =>
        useProjectSettings("p1", 500, { languageEditMinRole: 500 }),
      )
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      expect(result.current.canEditLanguages).toBe(true)
      // The hook-wide floor is untouched — everything else stays locked.
      expect(result.current.canEdit).toBe(false)
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ targetLanguage: "de" })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("covers the extra-lane keys so the two cards agree", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en" },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { targetLanes: ["sw"] } },
      })
      const { result } = renderHook(() =>
        useProjectSettings("p1", 500, { languageEditMinRole: 500 }),
      )
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ targetLanes: ["sw"], archivedLanes: [] })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("lets a project lead change languages at the unset default (500)", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en" },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { targetLanguage: "de" } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", 500))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      expect(result.current.canEditLanguages).toBe(true)
      expect(result.current.languageEditFloor).toBe(500)
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ targetLanguage: "de" })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("still blocks a project lead when the org explicitly stored maintainer (600)", async () => {
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() =>
        useProjectSettings("p1", 500, { languageEditMinRole: 600 }),
      )
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      expect(result.current.canEditLanguages).toBe(false)
      expect(result.current.languageEditFloor).toBe(600)
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ targetLanguage: "de" })
      })
      expect(got.kind).toBe("blocked")
      if (got.kind === "blocked") expect(got.reason).toBe("role")
      expect(patchSpy).not.toHaveBeenCalled()
    })

    it("does NOT widen any other key when the floor is lowered", async () => {
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() =>
        useProjectSettings("p1", 500, { languageEditMinRole: 500 }),
      )
      await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
      let otherKey!: PatchOutcome
      let mixedCall!: PatchOutcome
      await act(async () => {
        otherKey = await result.current.patch({ validationCount: 3 })
        // Bundling a language key with another key is NOT language-only — it
        // keeps the maintainer floor.
        mixedCall = await result.current.patch({ targetLanguage: "de", validationCount: 3 })
      })
      expect(otherKey.kind).toBe("blocked")
      expect(mixedCall.kind).toBe("blocked")
      expect(patchSpy).not.toHaveBeenCalled()
    })

    it("clamps an out-of-ladder org floor back to the project-lead default", async () => {
      mockSettingsFetch(null)
      const { result } = renderHook(() =>
        useProjectSettings("p1", 500, { languageEditMinRole: 42 }),
      )
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      expect(result.current.languageEditFloor).toBe(500)
      expect(result.current.canEditLanguages).toBe(true)
    })
  })

  // AQU-1246: the Autopilot opt-in is the second sub-maintainer carve-out —
  // a lead decides whether their own project tries the experiment. This
  // mirrors auth-worker's carve-out, which stays authoritative; the client
  // copy exists to stop a guaranteed-403 and to keep AQU-255 intact (never
  // apply a below-floor patch locally).
  describe("project leads managing voices (AQU-2041)", () => {
    it("lets a project lead save voice settings only when the switch is on", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { projectLeadsManageVoices: true },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { projectLeadsManageVoices: true } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", 500))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ ttsSettings: { voices: [] } })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("blocks a contributor even when the switch is on", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { projectLeadsManageVoices: true },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 400))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ ttsSettings: { voices: [] } })
      })
      expect(got.kind).toBe("blocked")
      expect(patchSpy).not.toHaveBeenCalled()
    })

    it("blocks a project lead while the switch is off", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: {},
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 500))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ ttsSettings: { voices: [] } })
      })
      expect(got.kind).toBe("blocked")
      expect(patchSpy).not.toHaveBeenCalled()
    })
  })

  // AQU-2940: a voice or cast edit goes to the per-item route as its ops, so
  // the server writes the rows the edit names and not the whole cast.
  describe("a voice edit is sent as ops (AQU-2940)", () => {
    const narrator = { id: "narrator", name: "Narrator" }
    const mary = { id: "v-mary", name: "Mary" }
    const stored = { voices: [narrator, mary], castAssignments: { c1: "narrator" } }
    const renamed = { ...stored, voices: [narrator, { ...mary, name: "Maria" }] }
    const ops = [{ op: "voice.put" as const, voice: { ...mary, name: "Maria" } }]

    it("posts the ops and not the settings document, and shows the result without reading it back", async () => {
      const fetchSpy = mockSettingsFetch({
        version: 4, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en", ttsSettings: stored },
      })
      const opsSpy = vi.spyOn(restClient, "postProjectTtsOps").mockResolvedValue({ kind: "ok", version: 5, changed: true })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      const reads = fetchSpy.mock.calls.length

      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ ttsSettings: renamed }, { ttsOps: ops })
      })
      expect(got.kind).toBe("ok")
      expect(opsSpy).toHaveBeenCalledWith("test-jwt", "p1", ops)
      expect(patchSpy).not.toHaveBeenCalled()
      // The version the server reported is the one after ours, so nobody else
      // wrote in between and the row is known without another read.
      expect(fetchSpy.mock.calls.length).toBe(reads)
      expect(result.current.version).toBe(5)
      expect(result.current.settings.ttsSettings).toEqual(renamed)
      expect(result.current.settings.sourceLanguage).toBe("en")
    })

    it("reads the row once when someone else wrote in between", async () => {
      const fetchSpy = mockSettingsFetch({
        version: 4, updatedAt: "x", updatedBy: null, settings: { ttsSettings: stored },
      })
      vi.spyOn(restClient, "postProjectTtsOps").mockResolvedValue({ kind: "ok", version: 9, changed: true })
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      const theirs = { ...renamed, castAssignments: { c1: "narrator", c2: "v-mary" } }
      fetchSpy.mockResolvedValue({
        ok: true,
        value: { version: 9, updatedAt: "y", updatedBy: null, settings: { ttsSettings: theirs } },
      })
      const reads = fetchSpy.mock.calls.length
      await act(async () => {
        await result.current.patch({ ttsSettings: renamed }, { ttsOps: ops })
      })
      expect(fetchSpy.mock.calls.length).toBe(reads + 1)
      expect(result.current.version).toBe(9)
      expect(result.current.settings.ttsSettings).toEqual(theirs)
    })

    it("saves the whole value when the server cannot take ops", async () => {
      mockSettingsFetch({
        version: 4, updatedAt: "x", updatedBy: null, settings: { ttsSettings: stored },
      })
      vi.spyOn(restClient, "postProjectTtsOps").mockResolvedValue({ kind: "unsupported" })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 5, updatedAt: "y", updatedBy: null, settings: { ttsSettings: renamed } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ ttsSettings: renamed }, { ttsOps: ops })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalledTimes(1)
      expect(patchSpy.mock.calls[0]?.[2]).toMatchObject({ ttsSettings: renamed })
    })

    it("hands a refusal back and does not fall through to a whole save", async () => {
      mockSettingsFetch({
        version: 4, updatedAt: "x", updatedBy: null, settings: { ttsSettings: stored },
      })
      vi.spyOn(restClient, "postProjectTtsOps").mockResolvedValue({
        kind: "error", status: 422, message: "ttsSettings.voices holds 2001 voices, over the limit of 2000.",
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ ttsSettings: renamed }, { ttsOps: ops })
      })
      expect(got.kind).toBe("error")
      if (got.kind === "error") expect(got.status).toBe(422)
      expect(patchSpy).not.toHaveBeenCalled()
    })

    it("sends ops only for a patch of the voice settings alone", async () => {
      mockSettingsFetch({
        version: 4, updatedAt: "x", updatedBy: null, settings: { ttsSettings: stored },
      })
      const opsSpy = vi.spyOn(restClient, "postProjectTtsOps")
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 5, updatedAt: "y", updatedBy: null, settings: { ttsSettings: renamed, validationCount: 2 } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      await act(async () => {
        await result.current.patch({ ttsSettings: renamed, validationCount: 2 }, { ttsOps: ops })
      })
      expect(opsSpy).not.toHaveBeenCalled()
      expect(patchSpy).toHaveBeenCalledTimes(1)
    })
  })

  describe("autopilotEnabled-only carve-out (AQU-1246)", () => {
    it("lets a project lead (500) opt the project in", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en" },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { autopilotEnabled: true } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", 500))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ autopilotEnabled: true })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("blocks a contributor (400) — and writes nothing locally", async () => {
      const idbMod = await import("@/lib/store/project-index")
      vi.mocked(idbMod.patchProject).mockClear()
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 400))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ autopilotEnabled: true })
      })
      expect(got.kind).toBe("blocked")
      if (got.kind === "blocked") expect(got.reason).toBe("role")
      expect(patchSpy).not.toHaveBeenCalled()
      expect(idbMod.patchProject).not.toHaveBeenCalled()
    })

    it("does NOT widen any other key — a lead bundling another key stays blocked", async () => {
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 500))
      await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
      let otherKey!: PatchOutcome
      let bundled!: PatchOutcome
      await act(async () => {
        // A non-language key. sourceLanguage is admitted at the unset language
        // floor (project lead) and would not prove this carve-out stays narrow.
        otherKey = await result.current.patch({ validationCount: 3 })
        bundled = await result.current.patch({ autopilotEnabled: true, validationCount: 3 })
      })
      expect(otherKey.kind).toBe("blocked")
      expect(bundled.kind).toBe("blocked")
      expect(patchSpy).not.toHaveBeenCalled()
    })
  })

  describe("parallelBibleVersions-only carve-out (project default Bibles)", () => {
    it.each([
      [500, "ok"],
      [400, "blocked"],
    ] as const)("role %s setting the project defaults → %s", async (role, kind) => {
      mockSettingsFetch({ version: 1, updatedAt: "x", updatedBy: null, settings: {} })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { parallelBibleVersions: ["BSB"] } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", role))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      let bundled!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ parallelBibleVersions: ["BSB"] })
        bundled = await result.current.patch({ parallelBibleVersions: ["BSB"], validationCount: 3 })
      })
      expect(got.kind).toBe(kind)
      expect(bundled.kind).toBe("blocked")
      expect(patchSpy).toHaveBeenCalledTimes(kind === "ok" ? 1 : 0)
    })
  })

  // AQU-1408: confirming (✓) / rejecting (✕) a word alignment in the BT tab
  // writes `alignmentSeeds`. The panel shows those buttons to the whole
  // project, so under the flat maintainer floor they were a dead control for
  // everyone below 600 — the click moved the in-memory model, the AQU-255
  // guard refused the local apply, and the decision was gone on reload.
  describe("alignmentSeeds-only carve-out (AQU-1408)", () => {
    const SEEDS = [{ srcToken: "father", tgtToken: "père", weight: 1 }]

    it("lets a contributor (400) save a confirmation", async () => {
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en" },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { alignmentSeeds: SEEDS } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", 400))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ alignmentSeeds: SEEDS })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("lets a contributor save a rejection (the negative seed is the same permission)", async () => {
      const rejected = [{ srcToken: "father", tgtToken: "papa", weight: -1 }]
      mockSettingsFetch({
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en" },
      })
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
        kind: "ok",
        value: { version: 2, updatedAt: "y", updatedBy: null, settings: { alignmentSeeds: rejected } },
      })
      const { result } = renderHook(() => useProjectSettings("p1", 400))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ alignmentSeeds: rejected })
      })
      expect(got.kind).toBe("ok")
      expect(patchSpy).toHaveBeenCalled()
    })

    it("blocks a reviewer (300) — contributor is the floor, not every member", async () => {
      const idbMod = await import("@/lib/store/project-index")
      vi.mocked(idbMod.patchProject).mockClear()
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 300))
      await waitFor(() => expect(result.current.hasFetched).toBe(true))
      let got!: PatchOutcome
      await act(async () => {
        got = await result.current.patch({ alignmentSeeds: SEEDS })
      })
      expect(got.kind).toBe("blocked")
      if (got.kind === "blocked") expect(got.reason).toBe("role")
      expect(patchSpy).not.toHaveBeenCalled()
      expect(idbMod.patchProject).not.toHaveBeenCalled()
    })

    it("does NOT widen any other key — a contributor bundling another key stays blocked", async () => {
      mockSettingsFetch(null)
      const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
      const { result } = renderHook(() => useProjectSettings("p1", 400))
      await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
      let otherKey!: PatchOutcome
      let bundled!: PatchOutcome
      await act(async () => {
        otherKey = await result.current.patch({ sourceLanguage: "fr" })
        bundled = await result.current.patch({ alignmentSeeds: SEEDS, sourceLanguage: "fr" })
      })
      expect(otherKey.kind).toBe("blocked")
      expect(bundled.kind).toBe("blocked")
      expect(patchSpy).not.toHaveBeenCalled()
    })
  })

  it("unsynced project (roleLevel === null) writes locally with no server call", async () => {
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.patchProject).mockClear()
    mockSettingsFetch(null)
    const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
    const { result } = renderHook(() => useProjectSettings("p1", null))
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
    let got!: PatchOutcome
    await act(async () => {
      got = await result.current.patch({ sourceLanguage: "fr" })
    })
    // Unsynced (null roleLevel) — local write is appropriate since no server exists.
    expect(got.kind).toBe("blocked")
    if (got.kind === "blocked") expect(got.reason).toBe("role")
    // Unsynced projects DO write locally (no server to conflict with).
    expect(result.current.settings.sourceLanguage).toBe("fr")
    expect(idbMod.patchProject).toHaveBeenCalled()
    expect(patchSpy).not.toHaveBeenCalled()
  })

  it("optimistic write + server confirm", async () => {
    mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: { id: 1, username: "ryder" },
      settings: { sourceLanguage: "en", targetLanguage: "swh" },
    })
    const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
      kind: "ok",
      value: {
        version: 2, updatedAt: "y", updatedBy: { id: 1, username: "ryder" },
        settings: { sourceLanguage: "fr", targetLanguage: "swh" },
      },
    })
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.version).toBe(1))
    let res!: any
    await act(async () => {
      res = await result.current.patch({ sourceLanguage: "fr" })
    })
    expect(res.kind).toBe("ok")
    expect(patchSpy).toHaveBeenCalledWith(
      "test-jwt",
      "p1",
      { sourceLanguage: "fr", targetLanguage: "swh" },
      1,
    )
    expect(result.current.settings.sourceLanguage).toBe("fr")
    expect(result.current.version).toBe(2)
  })

  // A change must go from "what I chose" straight to "what the server holds".
  // These three pin the ways it used to show, fall back to the old value, and
  // show again.
  describe("a change stays on screen until its own answer arrives", () => {
    const row = (version: number, sourceLanguage: string): restClient.ProjectSettingsResponse => ({
      version, updatedAt: `t${version}`, updatedBy: null,
      settings: { sourceLanguage, targetLanguage: "swh" },
    })
    const deferred = <T,>() => {
      let resolve!: (value: T) => void
      const promise = new Promise<T>((res) => { resolve = res })
      return { promise, resolve }
    }

    it("shows the new value before the server has said anything", async () => {
      const fetchSpy = mockSettingsFetch(row(1, "en"))
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.version).toBe(1))

      // The pre-write probe never answers: the value must not wait for it.
      fetchSpy.mockImplementation(() => new Promise(() => {}))
      act(() => {
        void result.current.patch({ sourceLanguage: "fr" })
      })
      expect(result.current.settings.sourceLanguage).toBe("fr")
    })

    it("keeps the new value when a read from before the write lands during it", async () => {
      const fetchSpy = mockSettingsFetch(row(1, "en"))
      const write = deferred<restClient.PatchResult>()
      vi.spyOn(restClient, "patchProjectSettings").mockReturnValue(write.promise)
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.version).toBe(1))

      let outcome!: Promise<PatchOutcome>
      act(() => {
        outcome = result.current.patch({ sourceLanguage: "fr" })
      })
      await waitFor(() => expect(restClient.patchProjectSettings).toHaveBeenCalled())
      // A re-read (focus, a relayed frame) answers with the row as it was.
      await act(async () => {
        await result.current.refresh()
      })
      expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(3)
      expect(result.current.settings.sourceLanguage).toBe("fr")

      await act(async () => {
        write.resolve({ kind: "ok", value: row(2, "fr") })
        await outcome
      })
      expect(result.current.settings.sourceLanguage).toBe("fr")
      expect(result.current.version).toBe(2)
    })

    it("drops a read older than the row it already holds", async () => {
      const fetchSpy = mockSettingsFetch(row(1, "en"))
      vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({ kind: "ok", value: row(2, "fr") })
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.version).toBe(1))
      await act(async () => {
        await result.current.patch({ sourceLanguage: "fr" })
      })
      expect(result.current.version).toBe(2)

      // Still answering with version 1: a request that left before the write.
      const before = fetchSpy.mock.calls.length
      await act(async () => {
        await result.current.refresh()
      })
      expect(fetchSpy.mock.calls.length).toBe(before + 1)
      expect(result.current.settings.sourceLanguage).toBe("fr")
      expect(result.current.version).toBe(2)
    })

    it("falls back to the server's value once, when the write is refused", async () => {
      mockSettingsFetch(row(1, "en"))
      vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({ kind: "error", status: 500, message: "boom" })
      const { result } = renderHook(() => useProjectSettings("p1", 700))
      await waitFor(() => expect(result.current.version).toBe(1))
      await act(async () => {
        await result.current.patch({ sourceLanguage: "fr" })
      })
      expect(result.current.settings.sourceLanguage).toBe("en")
    })
  })

  it("snaps to server on conflict (including local state + IDB)", async () => {
    mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: { id: 1, username: "ryder" },
      settings: { sourceLanguage: "en" },
    })
    vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
      kind: "conflict",
      latest: {
        version: 2, updatedAt: "y", updatedBy: { id: 9, username: "alex" },
        settings: { sourceLanguage: "de" },
      },
    })
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.patchProject).mockClear()
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.version).toBe(1))
    let res!: PatchOutcome
    await act(async () => {
      res = await result.current.patch({ sourceLanguage: "fr" })
    })
    expect(res.kind).toBe("conflict")
    if (res.kind === "conflict") expect(restClient.settingsEditorName(res.latest.updatedBy)).toBe("alex")
    expect(result.current.settings.sourceLanguage).toBe("de")
    expect(result.current.version).toBe(2)
    // Two IDB writes expected: the optimistic local apply with "fr", then the
    // conflict snap-back with "de" (whichever order; the final state is what
    // matters and is observable via the next render).
    expect(idbMod.patchProject).toHaveBeenCalled()
    const calls = vi.mocked(idbMod.patchProject).mock.calls
    expect(calls.length).toBeGreaterThanOrEqual(2)
  })
})

describe("useProjectSettings — migration", () => {
  it("PATCHes local IDB values when server returns version 0 + canEdit=true", async () => {
    mockSettingsFetch({
      version: 0, updatedAt: "x", updatedBy: null, settings: {},
    })
    const patchSpy = vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
      kind: "ok",
      value: {
        version: 1, updatedAt: "y", updatedBy: { id: 1, username: "ryder" },
        settings: { sourceLanguage: "en", targetLanguage: "swh" },
      },
    })
    renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith(
        "test-jwt", "p1",
        expect.objectContaining({ sourceLanguage: "en", targetLanguage: "swh" }),
        0
      )
    })
  })

  // AQU-255: migration guard now blocks at MAINTAINER (600), not PROJECT_LEAD (500).
  it("does NOT migrate when below MAINTAINER (600)", async () => {
    mockSettingsFetch({
      version: 0, updatedAt: "x", updatedBy: null, settings: {},
    })
    const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
    // PROJECT_LEAD (500) — below the new floor
    renderHook(() => useProjectSettings("p1", 500))
    // Wait long enough that an erroneous migration would have fired.
    await new Promise((r) => setTimeout(r, 50))
    expect(patchSpy).not.toHaveBeenCalled()
  })

  it("does NOT migrate when local IDB is empty", async () => {
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.getProject).mockResolvedValueOnce({
      id: "p1", name: "P", sourceLanguage: "", targetLanguage: "",
      files: [], members: [], createdAt: "",
      syncRole: { level: 700, name: "owner", source: "creator", fetchedAt: "" },
    } as any)
    mockSettingsFetch({
      version: 0, updatedAt: "x", updatedBy: null, settings: {},
    })
    const patchSpy = vi.spyOn(restClient, "patchProjectSettings")
    renderHook(() => useProjectSettings("p1", 700))
    await new Promise((r) => setTimeout(r, 50))
    expect(patchSpy).not.toHaveBeenCalled()
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// AQU-255 acceptance criteria tests
// ─────────────────────────────────────────────────────────────────────────────

describe("AQU-255 — role-floor alignment (client = server = MAINTAINER 600)", () => {
  it("(a) below-MAINTAINER user (PROJECT_LEAD 500) gets canEdit=false and read-only state", async () => {
    mockSettingsFetch({
      version: 2, updatedAt: "x", updatedBy: { id: 1, username: "ryder" },
      settings: { sourceLanguage: "en", targetLanguage: "swh" },
    })
    const { result } = renderHook(() => useProjectSettings("p1", 500))
    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    // canEdit must be false — the UI should show read-only controls
    expect(result.current.canEdit).toBe(false)
    expect(result.current.reasonCannotEdit).toBe("role")
    // Settings are still readable — just not editable
    expect(result.current.settings.sourceLanguage).toBe("en")
  })

  it("(a) MAINTAINER (600) gets canEdit=true", async () => {
    mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: null, settings: {},
    })
    const { result } = renderHook(() => useProjectSettings("p1", 600))
    await waitFor(() => expect(result.current.canEdit).toBe(true))
    expect(result.current.reasonCannotEdit).toBeNull()
  })

  it("(b) server-forbidden write surfaces as blocked and rolls back local state", async () => {
    // Setup: server has sourceLanguage="en"; PATCH returns forbidden.
    mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: { id: 1, username: "ryder" },
      settings: { sourceLanguage: "en" },
    })
    vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
      kind: "forbidden",
    } as any)
    const idbMod = await import("@/lib/store/project-index")
    vi.mocked(idbMod.patchProject).mockClear()

    // Use OWNER (700) so the hook's local role check passes — the rejection
    // comes from the server (forbidden response), not the client gate.
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.version).toBe(1))

    let res!: PatchOutcome
    await act(async () => {
      res = await result.current.patch({ sourceLanguage: "fr" })
    })

    // The hook surfaces the rejection as blocked (role).
    expect(res.kind).toBe("blocked")
    if (res.kind === "blocked") expect(res.reason).toBe("role")

    // After rollback via refresh(), local state must not retain "fr".
    // The refresh re-sets server to the authoritative value.
    await waitFor(() => expect(result.current.settings.sourceLanguage).toBe("en"))
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Fail-closed GET contract (adversarial-review blocker, AQU-615)
//
// WHY: useDcsUpstreamCursor derives its `loading` (= source lock engaged) from
// hasFetched. The old code marked hasFetched=true on ANY fetch outcome — so one
// flaky GET (network blip, 401, 5xx) "resolved" a Door43-linked project as
// cursor-less, unlocked source editing, and the next repair pass destroyed the
// hand edit. A failed GET must leave the settings state UNKNOWN.
// ─────────────────────────────────────────────────────────────────────────────

describe("useProjectSettings — fail-closed GET (DCS lockdown)", () => {
  it("a failed GET (network/5xx) does NOT set hasFetched — the DCS source lock stays engaged", async () => {
    const fetchSpy = vi
      .spyOn(restClient, "fetchProjectSettingsResult")
      .mockResolvedValue({ ok: false, status: 0, message: "network down" })
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    // The GET ran and failed…
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    // …and the hook still reports "never fetched": useDcsUpstreamCursor keeps
    // loading=true, which EditorTable treats as LOCKED.
    await new Promise((r) => setTimeout(r, 30))
    expect(result.current.hasFetched).toBe(false)
    expect(result.current.version).toBeNull()
  })

  it("a definitive 403/404 (server answered: no settings) DOES resolve as fetched / no cursor", async () => {
    mockSettingsFetch(null) // {ok:true, value:null} = 403/404
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    expect(result.current.version).toBeNull()
    expect(result.current.settings.dcsUpstream).toBeUndefined()
  })

  it("a later successful GET (focus revalidate) resolves normally after a failure", async () => {
    // Fail every GET until we explicitly flip the server "back up" — the hook
    // fires more than one mount-time refresh (IDB-then-fetch + online effect),
    // so a single mockResolvedValueOnce failure would be consumed too early.
    let serverUp = false
    const fetchSpy = vi
      .spyOn(restClient, "fetchProjectSettingsResult")
      .mockImplementation(async () =>
        serverUp
          ? {
              ok: true,
              value: {
                version: 4, updatedAt: "x", updatedBy: null,
                settings: { sourceLanguage: "fr" },
              },
            }
          : { ok: false, status: 503, message: "boom" },
      )
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 30))
    expect(result.current.hasFetched).toBe(false)
    // The existing focus-revalidation path is the retry channel.
    serverUp = true
    act(() => { window.dispatchEvent(new Event("focus")) })
    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    expect(result.current.version).toBe(4)
    expect(result.current.settings.sourceLanguage).toBe("fr")
  })

  it("a failed GET never clobbers a previously fetched server snapshot", async () => {
    const fetchSpy = vi
      .spyOn(restClient, "fetchProjectSettingsResult")
      .mockResolvedValueOnce({
        ok: true,
        value: {
          version: 9, updatedAt: "x", updatedBy: null,
          settings: { sourceLanguage: "de" },
        },
      })
      .mockResolvedValue({ ok: false, status: 0, message: "flaky" })
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.version).toBe(9))
    act(() => { window.dispatchEvent(new Event("focus")) })
    await waitFor(() => expect(fetchSpy.mock.calls.length).toBeGreaterThan(1))
    await new Promise((r) => setTimeout(r, 30))
    // Old behavior wrote null over the snapshot; the fixed hook keeps it.
    expect(result.current.version).toBe(9)
    expect(result.current.settings.sourceLanguage).toBe("de")
  })
})

// AQU-754: callers that write on a user's behalf (e.g. adding a concept from
// the editor) must surface a non-ok PatchOutcome instead of dropping it — the
// silent no-op class AQU-749 fixed on the Terminology page.
describe("describePatchFailure", () => {
  it("returns null for an ok outcome", () => {
    expect(describePatchFailure({ kind: "ok" })).toBeNull()
  })

  it("explains a role block", () => {
    const msg = describePatchFailure({ kind: "blocked", reason: "role" })
    expect(msg).toMatch(/maintainer role or higher/i)
  })

  it("explains an offline block", () => {
    const msg = describePatchFailure({ kind: "blocked", reason: "offline" })
    expect(msg).toMatch(/offline/i)
  })

  it("explains a version conflict", () => {
    const conflict = { kind: "conflict", latest: {} } as unknown as PatchOutcome
    expect(describePatchFailure(conflict)).toMatch(/changed elsewhere/i)
  })

  it("includes the server message on error", () => {
    const msg = describePatchFailure({ kind: "error", message: "boom" })
    expect(msg).toMatch(/boom/)
  })
})

// AQU-979: `/project/:id/settings` renders as a route-modal OVER the still-
// mounted ProjectWorkspace (App.tsx `backgroundLocation` routes), so the dialog
// and the workspace hold two independent useProjectSettings instances. Before
// this fix the dialog's patch updated only its own state; the workspace's
// instance kept the pre-save sourceLanguage/targetLanguage — and since
// useProject.overlaySettings is the ONLY thing that puts those keys on the
// ProjectRecord (minimalProjectRecord hard-codes them to ""), useCompletion ran
// the next AI generation against the stale language until a manual page reload.
// The server round-trip that used to be the only convergence path
// (auth-worker → sync-worker notify → DO frame → workspace relay) is documented
// as best-effort at three layers, so the writer now broadcasts locally too.
describe("useProjectSettings — same-tab propagation after a write (AQU-979)", () => {
  it("makes a sibling instance pick up a language change with no page reload", async () => {
    const fetchSpy = vi.spyOn(restClient, "fetchProjectSettingsResult").mockResolvedValue({
      ok: true,
      value: {
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en", targetLanguage: "swh" },
      },
    })
    vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
      kind: "ok",
      value: {
        version: 2, updatedAt: "y", updatedBy: null,
        settings: { sourceLanguage: "zh", targetLanguage: "zh-Hant-x-test" },
      },
    })

    // The workspace underneath the modal…
    const { result: workspace } = renderHook(() => useProjectSettings("p1", 700))
    // …and the settings dialog on top of it.
    const { result: dialog } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(workspace.current.settings.targetLanguage).toBe("swh"))
    await waitFor(() => expect(dialog.current.hasFetched).toBe(true))

    // From here on, every GET answers with the saved languages.
    fetchSpy.mockResolvedValue({
      ok: true,
      value: {
        version: 2, updatedAt: "y", updatedBy: null,
        settings: { sourceLanguage: "zh", targetLanguage: "zh-Hant-x-test" },
      },
    })

    await act(async () => {
      await dialog.current.patch({ sourceLanguage: "zh", targetLanguage: "zh-Hant-x-test" })
    })

    // No reload, no tab focus, no DO frame — the workspace instance converges.
    await waitFor(() => {
      expect(workspace.current.settings.sourceLanguage).toBe("zh")
      expect(workspace.current.settings.targetLanguage).toBe("zh-Hant-x-test")
    })
  })

  it("does not re-GET on the writing instance's own broadcast", async () => {
    const fetchSpy = vi.spyOn(restClient, "fetchProjectSettingsResult").mockResolvedValue({
      ok: true,
      value: {
        version: 1, updatedAt: "x", updatedBy: null,
        settings: { sourceLanguage: "en", targetLanguage: "swh" },
      },
    })
    vi.spyOn(restClient, "patchProjectSettings").mockResolvedValue({
      kind: "ok",
      value: {
        version: 2, updatedAt: "y", updatedBy: null,
        settings: { sourceLanguage: "zh", targetLanguage: "swh" },
      },
    })

    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    // Mount fetch + the pre-write probe inside patch(); nothing beyond that.
    const before = fetchSpy.mock.calls.length

    await act(async () => {
      await result.current.patch({ sourceLanguage: "zh" })
    })

    // The probe is the only extra GET — the writer skips its own broadcast.
    expect(fetchSpy.mock.calls.length).toBe(before + 1)
    expect(result.current.settings.sourceLanguage).toBe("zh")
  })

  it("still refreshes every instance for a REMOTE write (the DO relay, no origin)", async () => {
    const fetchSpy = mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: null,
      settings: { targetLanguage: "swh" },
    })
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))

    fetchSpy.mockResolvedValue({
      ok: true,
      value: {
        version: 2, updatedAt: "y", updatedBy: { id: 2, username: "joy" },
        settings: { targetLanguage: "zh-Hant-x-test" },
      },
    })
    act(() => {
      broadcastProjectSettingsUpdated({ projectId: "p1", version: 2 })
    })
    await waitFor(() => expect(result.current.settings.targetLanguage).toBe("zh-Hant-x-test"))
  })

  it("does not re-GET for the relayed frame of a version it already holds", async () => {
    // The project DO relays every settings write back to the tab that made it,
    // without an origin. Re-reading for it is what put a pre-write row over the
    // NEXT change a person made.
    const fetchSpy = mockSettingsFetch({
      version: 3, updatedAt: "x", updatedBy: null, settings: { targetLanguage: "swh" },
    })
    renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    act(() => {
      broadcastProjectSettingsUpdated({ projectId: "p1", version: 3 })
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it("ignores a broadcast for a different project", async () => {
    const fetchSpy = mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: null, settings: { targetLanguage: "swh" },
    })
    renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    act(() => {
      broadcastProjectSettingsUpdated({ projectId: "p2", version: 9 })
    })
    // Give any errant refresh a chance to fire before asserting it did not.
    await new Promise((r) => setTimeout(r, 0))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })
})

// AQU-1816 — the lane-row endpoints (create / rename / archive) write around
// `patch`, so the siblings `patch` would have told — the overview or workspace
// behind the settings modal — kept their old lanes until a reload. Those
// writers call `refreshAfterWrite` instead of a bare `refresh()`.
describe("useProjectSettings — refreshAfterWrite (AQU-1816)", () => {
  const SOURCE: restClient.ProjectLaneView = {
    id: "ln-src", role: "source", language: "Greek", name: null, langCode: null,
    legacyTag: null, position: 0, archivedAt: null,
  }
  const FRENCH: restClient.ProjectLaneView = {
    id: "ln-fr", role: "target", language: "French", name: null, langCode: null,
    legacyTag: "French", position: 1, archivedAt: null,
  }
  const SPANISH: restClient.ProjectLaneView = {
    id: "ln-es", role: "target", language: "Spanish", name: null, langCode: null,
    legacyTag: "Spanish", position: 2, archivedAt: null,
  }
  const laneIds = (hook: { current: { lanes: restClient.ProjectLaneView[] | null } }) =>
    (hook.current.lanes ?? []).map((lane) => lane.id)

  it("makes a sibling instance list the lane the writer just created", async () => {
    const fetchSpy = mockSettingsFetch({
      version: 1, updatedAt: "x", updatedBy: null, settings: {}, lanes: [SOURCE, FRENCH],
    })
    // The overview under the modal…
    const { result: overview } = renderHook(() => useProjectSettings("p1", 700))
    // …and the settings dialog whose Languages section creates the lane.
    const { result: dialog } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(laneIds(overview)).toEqual(["ln-src", "ln-fr"]))
    await waitFor(() => expect(laneIds(dialog)).toEqual(["ln-src", "ln-fr"]))
    const before = fetchSpy.mock.calls.length

    // The lane row is on the server; from here on every GET lists it.
    fetchSpy.mockResolvedValue({
      ok: true,
      value: { version: 1, updatedAt: "x", updatedBy: null, settings: {}, lanes: [SOURCE, FRENCH, SPANISH] },
    })
    await act(async () => {
      await dialog.current.refreshAfterWrite()
    })

    // No reload, no tab focus, no DO frame — the overview instance converges…
    await waitFor(() => expect(laneIds(overview)).toEqual(["ln-src", "ln-fr", "ln-es"]))
    // …and so does the writer, through its own refresh.
    expect(laneIds(dialog)).toEqual(["ln-src", "ln-fr", "ln-es"])
    // One GET for both (AQU-2654): the sibling's read, started by the broadcast
    // after the write, is the one the writer's own refresh joins.
    expect(fetchSpy.mock.calls.length).toBe(before + 1)
  })

  it("tells the page behind with the project id and its own origin", async () => {
    mockSettingsFetch({ version: 1, updatedAt: "x", updatedBy: null, settings: {}, lanes: [SOURCE, FRENCH] })
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    const seen: ProjectSettingsUpdatedDetail[] = []
    const onUpdated = (event: Event) => {
      seen.push((event as CustomEvent<ProjectSettingsUpdatedDetail>).detail)
    }
    window.addEventListener(PROJECT_SETTINGS_UPDATED_EVENT, onUpdated)
    try {
      await act(async () => {
        await result.current.refreshAfterWrite()
      })
    } finally {
      window.removeEventListener(PROJECT_SETTINGS_UPDATED_EVENT, onUpdated)
    }
    // The overview keys its portfolio reload on the project id alone; the
    // origin is what keeps the writer from answering its own event.
    expect(seen).toHaveLength(1)
    expect(seen[0]?.projectId).toBe("p1")
    expect(seen[0]?.origin).toBeTruthy()
  })

  it("is a no-op broadcast with no project", async () => {
    const { result } = renderHook(() => useProjectSettings(null, 700))
    const seen: unknown[] = []
    const onUpdated = (event: Event) => seen.push((event as CustomEvent).detail)
    window.addEventListener(PROJECT_SETTINGS_UPDATED_EVENT, onUpdated)
    try {
      await act(async () => {
        expect(await result.current.refreshAfterWrite()).toBeNull()
      })
    } finally {
      window.removeEventListener(PROJECT_SETTINGS_UPDATED_EVENT, onUpdated)
    }
    expect(seen).toEqual([])
  })
})

// AQU-1083 — the client's own role floor has to agree with the server's, or a
// project lead gets a control that silently does nothing.
describe("isCountStructuralOnlyPatch (AQU-1083)", () => {
  it("recognises a patch that only sets the override", () => {
    expect(isCountStructuralOnlyPatch({ countStructuralCells: false })).toBe(true)
    expect(isCountStructuralOnlyPatch({ countStructuralCells: true })).toBe(true)
  })

  it("recognises clearing the override, which is how 'inherit' is stored", () => {
    // The key present and undefined: JSON drops it, so the stored blob loses
    // the override entirely. That is a lead-level write, not a maintainer one.
    expect(isCountStructuralOnlyPatch({ countStructuralCells: undefined })).toBe(true)
  })

  it("refuses a patch that carries anything else", () => {
    // Same fail-safe as the terminology carve-out: bundling another key must
    // fall back to the maintainer floor rather than ride this one through.
    expect(isCountStructuralOnlyPatch({ countStructuralCells: false, sourceLanguage: "fr" })).toBe(false)
    expect(isCountStructuralOnlyPatch({})).toBe(false)
  })
})

// AQU-1912 — the switch's own gate, at the same project-lead floor `patch`
// applies to a headings-only write. The page gated it on `canEdit`
// (maintainer), so a project lead saw a control the server would accept
// greyed out.
describe("useProjectSettings — canEditCountStructural (AQU-1912)", () => {
  it("is true for a project lead (500) while the rest of the form stays locked", async () => {
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 500))
    await waitFor(() => expect(result.current.canEditCountStructural).toBe(true))
    expect(result.current.reasonCannotEditCountStructural).toBeNull()
    expect(result.current.canEdit).toBe(false)
  })

  it("is false for a contributor (400), with a role reason", async () => {
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 400))
    await waitFor(() => expect(result.current.reasonCannotEditCountStructural).toBe("role"))
    expect(result.current.canEditCountStructural).toBe(false)
  })

  it("is false offline even at owner, with an offline reason", async () => {
    Object.defineProperty(navigator, "onLine", { configurable: true, value: false })
    mockSettingsFetch(null)
    const { result } = renderHook(() => useProjectSettings("p1", 700))
    await waitFor(() => expect(result.current.reasonCannotEditCountStructural).toBe("offline"))
    expect(result.current.canEditCountStructural).toBe(false)
  })
})

describe("useProjectSettings — hydration event once per open (AQU-1470)", () => {
  // The open is tracked at module scope, so each test uses its own project id.
  const settingsRow = (): restClient.ProjectSettingsResponse => ({
    version: 1,
    updatedAt: "x",
    updatedBy: null,
    settings: {},
  })
  const captureSpy = vi.mocked(posthog.capture)
  const hydratedCaptures = () =>
    captureSpy.mock.calls.filter(([name]) => name === "project settings hydrated")
  beforeEach(() => captureSpy.mockClear())

  it("captures once when two consumers mount for the same project", async () => {
    const fetchSpy = mockSettingsFetch(settingsRow())
    const { result } = renderHook(() => [
      useProjectSettings("aqu1470-a", 700),
      useProjectSettings("aqu1470-a", 700),
    ])
    await waitFor(() => expect(result.current.every((s) => s.hasFetched)).toBe(true))
    // AQU-2654: the two consumers share one read.
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(hydratedCaptures()).toHaveLength(1)
    expect(hydratedCaptures()[0][1]).toMatchObject({
      project_id: "aqu1470-a",
      has_server_row: true,
    })
  })

  it("does not capture again on refresh or a settings-updated broadcast", async () => {
    const fetchSpy = mockSettingsFetch(settingsRow())
    const { result } = renderHook(() => useProjectSettings("aqu1470-b", 700))
    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    await act(async () => {
      await result.current.refresh()
    })
    act(() => broadcastProjectSettingsUpdated({ projectId: "aqu1470-b" }))
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(3))
    expect(hydratedCaptures()).toHaveLength(1)
  })

  it("captures again when the consumer switches to a different project", async () => {
    mockSettingsFetch(settingsRow())
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useProjectSettings(id, 700),
      { initialProps: { id: "aqu1470-c" } },
    )
    await waitFor(() => expect(hydratedCaptures()).toHaveLength(1))
    rerender({ id: "aqu1470-d" })
    await waitFor(() => expect(hydratedCaptures()).toHaveLength(2))
    expect(hydratedCaptures()[1][1]).toMatchObject({ project_id: "aqu1470-d" })
    expect(result.current.hasFetched).toBe(true)
  })
})

// AQU-2654 — "coming back to the tab is one refresh, not one per hook". One
// return to the tab sent GET /settings 8 to 13 times: every mounted instance
// read on its own, and each re-read every time the analytics scope changed
// identity, which it does several times per return.
describe("useProjectSettings — one shared read (AQU-2654)", () => {
  const row = (): restClient.ProjectSettingsResponse => ({
    version: 4,
    updatedAt: "2026-11-19T00:00:00Z",
    updatedBy: null,
    settings: { sourceLanguage: "fr", validationCount: 2 },
    lanes: [],
  })
  // A new, equal object per GET, as the network gives.
  const mockFreshRows = () =>
    vi.spyOn(restClient, "fetchProjectSettingsResult").mockImplementation(async () => ({ ok: true, value: row() }))

  it("does not re-send the GET when the analytics generation moves", async () => {
    const fetchSpy = mockFreshRows()
    const { result, rerender } = renderHook(() => useProjectSettings("aqu2654-a", 700))
    await waitFor(() => expect(result.current.hasFetched).toBe(true))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const refreshBefore = result.current.refresh
    const patchBefore = result.current.patch
    // What hiding the tab and coming back does to the analytics account: a
    // new scope object, more than once.
    for (let generation = 0; generation < 2; generation++) {
      analyticsScope.current = { capture: vi.fn(), captureException: vi.fn(), enabled: () => true }
      await act(async () => {
        rerender()
        await Promise.resolve()
      })
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(result.current.refresh).toBe(refreshBefore)
    expect(result.current.patch).toBe(patchBefore)
  })

  it("two mounted consumers send one GET for a focus wave, and nothing re-renders when nothing changed", async () => {
    const fetchSpy = mockFreshRows()
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return [useProjectSettings("aqu2654-b", 700), useProjectSettings("aqu2654-b", 700)]
    })
    await waitFor(() => expect(result.current.every((s) => s.hasFetched)).toBe(true))
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const settingsBefore = result.current.map((s) => s.settings)
    const lanesBefore = result.current.map((s) => s.lanes)
    const rendersBefore = renders

    await act(async () => {
      window.dispatchEvent(new Event("focus"))
      await Promise.resolve()
    })
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
    await act(async () => {
      await Promise.resolve()
    })
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    result.current.forEach((s, i) => {
      expect(s.settings).toBe(settingsBefore[i])
      expect(s.lanes).toBe(lanesBefore[i])
    })
    expect(renders).toBe(rendersBefore)
  })

  it("still applies a focus read that did change (AQU-349)", async () => {
    const fetchSpy = mockFreshRows()
    const { result } = renderHook(() => [
      useProjectSettings("aqu2654-c", 700),
      useProjectSettings("aqu2654-c", 700),
    ])
    await waitFor(() => expect(result.current.every((s) => s.hasFetched)).toBe(true))
    fetchSpy.mockImplementation(async () => ({
      ok: true,
      value: { ...row(), version: 5, settings: { sourceLanguage: "fr", validationCount: 1 } },
    }))
    act(() => { window.dispatchEvent(new Event("focus")) })
    await waitFor(() => expect(result.current.every((s) => s.settings.validationCount === 1)).toBe(true))
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it("a consumer that mounts just after another's read is hydrated from it; one that mounts after a write is not", async () => {
    const fetchSpy = mockFreshRows()
    const first = renderHook(() => useProjectSettings("aqu2654-d", 700))
    await waitFor(() => expect(first.result.current.hasFetched).toBe(true))
    // A panel that renders once the project resolved, a lazy chunk…
    const late = renderHook(() => useProjectSettings("aqu2654-d", 700))
    await waitFor(() => expect(late.result.current.hasFetched).toBe(true))
    expect(late.result.current.settings.validationCount).toBe(2)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // Someone changes the row; every mounted consumer is told and re-reads once.
    fetchSpy.mockImplementation(async () => ({
      ok: true,
      value: { ...row(), version: 5, settings: { sourceLanguage: "fr", validationCount: 1 } },
    }))
    act(() => broadcastProjectSettingsUpdated({ projectId: "aqu2654-d" }))
    await waitFor(() => expect(late.result.current.settings.validationCount).toBe(1))
    expect(first.result.current.settings.validationCount).toBe(1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    // A consumer mounting now gets the written row, never the one kept from before.
    const afterWrite = renderHook(() => useProjectSettings("aqu2654-d", 700))
    await waitFor(() => expect(afterWrite.result.current.hasFetched).toBe(true))
    expect(afterWrite.result.current.settings.validationCount).toBe(1)
  })
})
