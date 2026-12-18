/**
 * COMEANDSEE 77.5 (evidence pass, Dec 7): a Dub plays its Subtitles file's
 * film. An uploaded film is stored under the file it was uploaded to, so the
 * picture is fetched from that file (`filmFileId`), while everything kept per
 * file (the mute preference) stays on the open file.
 */
import { describe, expect, it, vi } from "vitest"
import { render, waitFor } from "@testing-library/react"

const resolve = vi.hoisted(() => vi.fn(async (args: { fileId: string }) => `https://sync/audio/p1/${args.fileId}/film.webm`))
vi.mock("@/lib/audio/upload", async (orig) => ({
  ...(await orig<typeof import("@/lib/audio/upload")>()),
  getCellAudioStreamUrl: resolve,
}))
vi.mock("@/lib/audio/sync-token-fetcher", () => ({
  audioSyncTokenFetcherForSession: () => async () => "picture-token",
}))
const idleQueue = {
  active: false, playing: false, running: false, cellId: null, kind: "idle", errorMessage: null,
  progress: { currentTime: 0, duration: 0, rate: 1, volume: 1, programmeClock: false },
}
vi.mock("@/lib/audio/play-queue", () => ({
  useQueueForFile: () => idleQueue,
  queueClockIsFileTime: () => false,
  useQueueAudibility: () => ({ source: true, target: true }),
  getQueueAudibility: () => ({ source: true, target: true }),
  setQueueAudibility: () => {},
  stopQueue: () => {},
  getQueueProgress: () => idleQueue.progress,
  tickProgrammeFilm: () => {},
  pauseQueue: () => {},
  resumeQueue: async () => {},
}))
vi.mock("@/lib/audio/transport-pause", () => ({ pauseAllTransports: () => {} }))
vi.mock("youtube-video-element", () => ({}))

import type { CellData } from "@/hooks/useCells"
import { MediaVideoPane } from "./MediaVideoPane"

const cells = [
  { id: "h1", fileId: "dub", medium: "text", original: "Line one", translated: "", startTime: 0, endTime: 5 },
] as unknown as CellData[]
const session = { jwt: "jwt", username: "alice" } as never
const UPLOAD = "frontier-audio://audio-subs-1-film.webm"

describe("MediaVideoPane: the film's own file", () => {
  it("fetches an uploaded film from the file it is stored under, not the open Dub", async () => {
    render(<MediaVideoPane src={UPLOAD} projectId="p1" session={session} fileId="dub" filmFileId="subs" cells={cells} />)
    await waitFor(() => expect(resolve).toHaveBeenCalled())
    expect(resolve.mock.calls.every(([a]) => a.fileId === "subs")).toBe(true)
  })

  it("uses the open file when no other owner is given", async () => {
    resolve.mockClear()
    render(<MediaVideoPane src={UPLOAD} projectId="p1" session={session} fileId="subs" cells={cells} />)
    await waitFor(() => expect(resolve).toHaveBeenCalled())
    expect(resolve.mock.calls[0]![0].fileId).toBe("subs")
  })
})
