// The run behind the batch audio dialog: what it writes, which files it
// commits, and that it reads the takes again when it had to wait for sync.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { BatchAudioChoices, BatchAudioLine } from "@/lib/review/batch-audio-summary"
import { WHOLE_BOOK } from "@/lib/review/batch-scope"
import { ROLE } from "@/lib/sync/role-policy"
import { useBatchAudioValidation, type UseBatchAudioValidationArgs } from "./useBatchAudioValidation"

const mocks = vi.hoisted(() => ({
  emit: vi.fn(async (_vote: Record<string, unknown>) => "vote"),
  commit: vi.fn(async (_fileIds: string[], _deps: unknown) => {}),
  step: vi.fn(),
  group: vi.fn(async (_meta: unknown, work: () => Promise<void>, _options: unknown) => work()),
  hold: vi.fn(async (_opts: unknown): Promise<"idle" | "synced" | "timeout"> => "idle"),
  timedOut: vi.fn(),
  toasts: [] as Array<{ type?: string; title?: unknown }>,
}))
vi.mock("@/lib/sync/events-emit", () => ({ emitCellAudioValidate: mocks.emit }))
vi.mock("@/lib/audio/audio-validation-commit", () => ({ commitAudioValidation: mocks.commit }))
vi.mock("@/lib/history/history", () => ({ recordStep: mocks.step, withGroup: mocks.group }))
vi.mock("@/lib/review/hold-batch-for-sync", () => ({ holdBatchForSync: mocks.hold }))
vi.mock("@/lib/review/batch-sync-timeout-toast", () => ({ showBatchSyncTimeoutToast: mocks.timedOut }))
vi.mock("@/components/ui/toast", () => ({
  toast: {
    add: vi.fn((options: { type?: string; title?: unknown }) => { mocks.toasts.push(options); return "toast" }),
    update: vi.fn((_id: string, options: { type?: string; title?: unknown }) => { mocks.toasts.push(options) }),
    close: vi.fn(),
  },
}))

const line = (id: string, group: string, validators: string[] = [], voiceId?: string): BatchAudioLine => ({
  id,
  fileId: "cues",
  group,
  attachments: { [`${id}-take`]: { slot: "recording", validators, validatorCount: validators.length, voiceId } },
  selectedBySlot: { recording: `${id}-take` },
})
const lines = [line("a", "GEN 1:1"), line("b", "GEN 1:2", ["ana"]), line("c", "GEN 2:1"), line("d", "GEN 2:2", [], "v1")]
const whole: BatchAudioChoices = {
  includeNeedsValidation: true, includeValidatedByOthers: true, includeGeneratedVoices: false, chapter: WHOLE_BOOK,
}

function setup(over: Partial<UseBatchAudioValidationArgs> = {}) {
  const args: UseBatchAudioValidationArgs = {
    project: {
      id: "p1",
      syncRole: { level: ROLE.REVIEWER, name: "r", source: "server", fetchedAt: "2026-01-01T00:00:00Z" },
    } as ProjectRecord,
    activeFileId: "subtitles",
    fileName: "Episode 1",
    activeLane: "fr",
    laneFrozen: false,
    username: "ana",
    myScopes: [],
    lines,
    readLines: vi.fn(async () => lines),
    flushNow: vi.fn(),
    refreshPending: vi.fn(),
    getTokenForFile: vi.fn(async () => ({ token: "t" })) as never,
    ...over,
  }
  const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>
  const { result } = renderHook(() => useBatchAudioValidation(args), { wrapper })
  return { result, args }
}
const voted = () => mocks.emit.mock.calls.map(([vote]) => vote.cellId)
const lastToast = () => mocks.toasts.at(-1)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.hold.mockResolvedValue("idle")
  mocks.emit.mockResolvedValue("vote")
  mocks.toasts.length = 0
})

describe("useBatchAudioValidation", () => {
  it("offers what the viewer could still sign off, generated voices included for a reviewer", () => {
    expect(setup().result.current.offered).toBe(3)
  })

  it("signs off the chosen chapter, in the lane and on the file that holds the take", async () => {
    const { result } = setup()
    act(() => result.current.run({ ...whole, chapter: "GEN 2", includeGeneratedVoices: true }))
    await waitFor(() => expect(lastToast()).toMatchObject({ type: "success", title: "2 recordings signed off." }))
    expect(voted()).toEqual(["c", "d"])
    expect(mocks.emit.mock.calls[0][0]).toEqual({
      projectId: "p1", fileId: "cues", cellId: "c", audioId: "c-take", targetLang: "fr", author: "ana", surface: "batch",
    })
    expect(mocks.commit.mock.calls[0][0]).toEqual(["cues", "cues"])
    // One history step, owned by the file on screen so undo is found there.
    expect(mocks.group).toHaveBeenCalledTimes(1)
    expect(mocks.group.mock.calls[0][0]).toMatchObject({ fileId: "subtitles", labelParams: { count: 2 } })
  })

  // A vote taken back a second ago still reads as yours until it has synced.
  it("reads the takes again after waiting for sync", async () => {
    mocks.hold.mockResolvedValue("synced")
    const readLines = vi.fn(async () => [line("a", "GEN 1:1"), line("b", "GEN 1:2")])
    const { result } = setup({ readLines })
    act(() => result.current.run(whole))
    await waitFor(() => expect(voted()).toEqual(["a", "b"]))
    expect(readLines).toHaveBeenCalledTimes(1)
  })

  it("writes nothing when sync does not finish", async () => {
    mocks.hold.mockResolvedValue("timeout")
    const { result } = setup()
    act(() => result.current.run(whole))
    await waitFor(() => expect(mocks.timedOut).toHaveBeenCalledTimes(1))
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  it("writes nothing and says so when the takes cannot be read again", async () => {
    mocks.hold.mockResolvedValue("synced")
    const { result } = setup({ readLines: vi.fn(async () => { throw new Error("offline") }) })
    act(() => result.current.run(whole))
    await waitFor(() => expect(lastToast()).toMatchObject({
      type: "error", title: "Could not read Episode 1. Nothing was changed.",
    }))
    expect(mocks.emit).not.toHaveBeenCalled()
  })

  it("does nothing on a lane that takes no writes", async () => {
    const { result } = setup({ laneFrozen: true })
    act(() => result.current.run(whole))
    await Promise.resolve()
    expect(mocks.hold).not.toHaveBeenCalled()
  })
})
