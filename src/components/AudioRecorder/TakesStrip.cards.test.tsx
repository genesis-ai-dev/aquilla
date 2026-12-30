// AQU-2266: played from the takes list, a LangQuest version of several cards
// (each its own recording) plays every card, not only the first.
import { describe, it, expect, vi, beforeEach } from "vitest"
import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { I18nProvider } from "@/lib/i18n/I18nProvider"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"

vi.mock("@/hooks/useRecordingTextDrift", () => ({ useRecordingTextDrift: () => new Map() }))
vi.mock("@/lib/audio/sync-token-fetcher", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), audioSyncTokenFetcherForSession: () => async () => "t",
}))
const fetched = vi.hoisted(() => ({ ids: [] as string[] }))
vi.mock("@/lib/audio/upload", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchCellAudio: vi.fn(async ({ audioId }: { audioId: string }) => { fetched.ids.push(audioId); return new Uint8Array(audioId.endsWith("a") ? 1 : 2) }),
}))
const { TakesStrip } = await import("./TakesStrip")

let blobs: Blob[] = []
let heard: number[] = []
const players: FakeAudio[] = []
class FakeAudio {
  currentTime = 0
  readyState = 1
  paused = true
  onended: (() => void) | null = null
  src: string
  constructor(src: string) { this.src = src; players.push(this) }
  async play() { this.paused = false; heard.push(blobs[Number(this.src.split(":")[1]) - 1].size) }
  pause() { this.paused = true }
  addEventListener() {}
}
beforeEach(() => {
  blobs = []; heard = []; fetched.ids = []; players.length = 0
  vi.stubGlobal("Audio", FakeAudio)
  URL.createObjectURL = vi.fn((b: Blob) => `blob:${blobs.push(b)}`) as never
  URL.revokeObjectURL = vi.fn()
})

const card = (id: string, over: Partial<AudioAttachmentOut> = {}) => ({
  audioId: id, url: `frontier-audio://${id}.wav`, slot: "recording", mimeType: "audio/wav", voiceId: null, referenceAudioId: null,
  durationMs: 1000, label: "LangQuest v1", trimStartMs: null, trimEndMs: null, validatorCount: 0, validators: [], ...over,
}) as AudioAttachmentOut
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })

describe("TakesStrip: playing a LangQuest version of several cards", () => {
  it("plays its cards in turn, in one player, and then stops", async () => {
    render(
      <I18nProvider>
        <TakesStrip
          projectId="p1" project={{ id: "p1", name: "P", syncRole: { level: 600 } } as unknown as ProjectRecord}
          fileId="f1" cellId="c1" author="lee" session={{ jwt: "j", username: "lee", createdAt: "" }}
          takes={[card("lq-c1-t-a"), card("lq-c1-t-b", { pieceOf: "lq-c1-t-a" })]} selectedAudioId="lq-c1-t-a"
        />
      </I18nProvider>,
    )
    const row = screen.getByTestId("take-row-lq-c1-t-a")
    fireEvent.click(within(row).getAllByRole("button", { name: /^play/i })[0])
    await settle()
    expect(heard).toEqual([1])
    // The next card is asked for before its turn.
    expect(fetched.ids).toContain("lq-c1-t-b")
    act(() => players[0].onended?.())
    await settle()
    expect(heard).toEqual([1, 2])
    expect(players).toHaveLength(1)
    act(() => players[0].onended?.())
    await settle()
    expect(heard).toEqual([1, 2])
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
  })
})
