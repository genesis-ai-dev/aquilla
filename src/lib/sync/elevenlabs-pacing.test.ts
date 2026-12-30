// AQU-2924: many lines voiced in a row must not fail because ElevenLabs (or our
// own limit) said "too many requests". The line waits and goes again; every
// other failure, and every answer that may have been paid for, is final.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/audio/voice-clone", () => ({ buildVoiceReferenceId: vi.fn(), uploadVoiceReference: vi.fn() }))

const { setElevenLabsKey } = await import("@/lib/audio/elevenlabs/key")
const { synthesizeElevenLabsTts, convertElevenLabsSpeech } = await import("./elevenlabs")
const { categorizeAiError } = await import("@/lib/audio/ai-error")

const fetchMock = vi.fn()
const getSyncToken = vi.fn(async () => "sync-tok")
const args = { projectId: "p1", fileId: "f1", text: "Hi", voiceId: "v1" }
const good = () => Response.json({ audioId: "a", durationSeconds: 1, objectName: "a.mp3", url: "frontier-audio://a.mp3" })
const busy = (retryAfterSeconds?: number) => Response.json(
  { error: "elevenlabs_rate_limited", message: "ElevenLabs rate limited the request", ...(retryAfterSeconds != null ? { retryAfterSeconds } : {}) },
  { status: 429 },
)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, "random").mockReturnValue(0)
  fetchMock.mockReset()
  getSyncToken.mockClear()
  vi.stubGlobal("fetch", fetchMock)
  setElevenLabsKey("sk_test")
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setElevenLabsKey(undefined)
})

describe("ElevenLabs speech that is told to slow down", () => {
  it("waits and sends the line again, with a fresh sync token", async () => {
    fetchMock.mockImplementationOnce(async () => busy()).mockImplementationOnce(async () => good())
    const made = synthesizeElevenLabsTts(args, getSyncToken)
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.runAllTimersAsync()
    await expect(made).resolves.toMatchObject({ audioId: "a" })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(getSyncToken).toHaveBeenCalledTimes(2)
  })

  it("waits as long as the answer asked for", async () => {
    fetchMock.mockImplementationOnce(async () => busy(20)).mockImplementationOnce(async () => good())
    const made = synthesizeElevenLabsTts(args, getSyncToken)
    await vi.advanceTimersByTimeAsync(19_900)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await made
  })

  it("gives up after a few tries, saying it was a rate limit", async () => {
    fetchMock.mockImplementation(async () => busy())
    const failed = synthesizeElevenLabsTts(args, getSyncToken).catch((e: Error) => e)
    await vi.runAllTimersAsync()
    const error = await failed
    expect(fetchMock).toHaveBeenCalledTimes(5)
    const shown = categorizeAiError((error as Error).message)
    expect(shown.category).toBe("elevenlabs-rate-limited")
    expect(shown.body).toMatch(/too many .*requests.*try again/i)
  })

  it.each([
    [401, { error: "elevenlabs_invalid_key", message: "no" }],
    [402, { error: "elevenlabs_quota_exceeded", message: "out" }],
    [404, { error: "elevenlabs_failed", message: "no such voice" }],
    // These may have been spoken, and charged, before the answer was lost.
    [502, { error: "elevenlabs_failed", message: "unreachable" }],
    [504, { error: "elevenlabs_timeout", message: "slow" }],
  ])("never sends a line again after a %i", async (status, body) => {
    fetchMock.mockImplementation(async () => Response.json(body, { status }))
    const failed = synthesizeElevenLabsTts(args, getSyncToken).catch((e: Error) => e)
    await vi.runAllTimersAsync()
    expect(await failed).toBeInstanceOf(Error)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("never sends a line again after a lost connection", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"))
    const failed = synthesizeElevenLabsTts(args, getSyncToken).catch((e: Error) => e)
    await vi.runAllTimersAsync()
    expect(await failed).toBeInstanceOf(TypeError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("stops waiting when the run is stopped, and sends nothing more", async () => {
    fetchMock.mockImplementation(async () => busy(600))
    const abort = new AbortController()
    const failed = synthesizeElevenLabsTts({ ...args, signal: abort.signal }, getSyncToken).catch((e: Error) => e)
    await vi.advanceTimersByTimeAsync(1_000)
    abort.abort()
    expect(((await failed) as Error).name).toBe("AbortError")
    await vi.runAllTimersAsync()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("keeps a line that is already being spoken when the run is stopped", async () => {
    let answer: (r: Response) => void = () => {}
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { answer = resolve }))
    const abort = new AbortController()
    const made = synthesizeElevenLabsTts({ ...args, signal: abort.signal }, getSyncToken)
    await vi.advanceTimersByTimeAsync(0)
    abort.abort()
    answer(good())
    await expect(made).resolves.toMatchObject({ audioId: "a" })
  })

  it("waits out our own 15-minute limit in a run, but not for a press nobody can stop", async () => {
    const limited = () => Response.json({ error: "rate_limited", message: "slow down", retryAfterSeconds: 700 }, { status: 429 })
    fetchMock.mockImplementation(async () => limited())
    const failed = await synthesizeElevenLabsTts(args, getSyncToken).catch((e: Error) => e)
    expect(categorizeAiError((failed as Error).message).category).toBe("elevenlabs-rate-limited")
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockReset()
    fetchMock.mockImplementationOnce(async () => limited()).mockImplementationOnce(async () => good())
    const made = synthesizeElevenLabsTts({ ...args, signal: new AbortController().signal }, getSyncToken)
    await vi.runAllTimersAsync()
    await expect(made).resolves.toMatchObject({ audioId: "a" })
  })
})

describe("a line already paid for in part", () => {
  const sts = (signal: AbortSignal) => convertElevenLabsSpeech(
    { projectId: "p1", fileId: "f1", cellId: "c", voiceId: "v1", sourceAudioId: "s", signal, paidFor: true }, getSyncToken)
  const stopped = () => { const abort = new AbortController(); abort.abort(); return abort.signal }

  it("finishes after Stop, waiting out a short limit", async () => {
    fetchMock.mockImplementationOnce(async () => busy(30)).mockImplementation(async () => good())
    const made = sts(stopped())
    await vi.runAllTimersAsync()
    await expect(made).resolves.toMatchObject({ audioId: "a" })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("waits out a long limit while the run goes on, and says it was a rate limit once stopped", async () => {
    fetchMock.mockImplementation(async () => busy(700))
    const abort = new AbortController()
    const failed = sts(abort.signal).catch((e: Error) => e)
    let settled = false
    void failed.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(300_000)
    expect(settled).toBe(false)
    abort.abort()
    expect(categorizeAiError(((await failed) as Error).message).category).toBe("elevenlabs-rate-limited")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("lets a wait that is nearly over run to its end when stopped", async () => {
    fetchMock.mockImplementationOnce(async () => busy(700)).mockImplementation(async () => good())
    const abort = new AbortController()
    const made = sts(abort.signal)
    await vi.advanceTimersByTimeAsync(660_000)
    abort.abort()
    await vi.runAllTimersAsync()
    await expect(made).resolves.toMatchObject({ audioId: "a" })
  })
})

describe("a line edited while it waits", () => {
  const sent = (n: number) => (JSON.parse((fetchMock.mock.calls[n][1] as RequestInit).body as string) as { text: string }).text

  it("is spoken with the words it has now", async () => {
    let words = "Old words"
    fetchMock.mockImplementationOnce(async () => busy(30)).mockImplementation(async () => good())
    const made = synthesizeElevenLabsTts({ ...args, text: words, currentText: () => words }, getSyncToken)
    await vi.advanceTimersByTimeAsync(1_000)
    words = "New words"
    await vi.runAllTimersAsync()
    await made
    expect([sent(0), sent(1)]).toEqual(["Old words", "New words"])
  })
})

describe("pacing", () => {
  it("has at most two speech requests out at once, whoever asked, and starts the first at once", async () => {
    const answers: (() => void)[] = []
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { answers.push(() => resolve(good())) }))
    const all = [
      synthesizeElevenLabsTts(args, getSyncToken),
      convertElevenLabsSpeech({ projectId: "p1", fileId: "f1", cellId: "c", voiceId: "v1", sourceAudioId: "s" }, getSyncToken),
      synthesizeElevenLabsTts(args, getSyncToken),
    ]
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    answers[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    answers.forEach((a) => a())
    await Promise.all(all)
  })

  it("lets another line through while one waits", async () => {
    fetchMock
      .mockImplementationOnce(async () => busy(30)).mockImplementationOnce(async () => busy(30))
      .mockImplementation(async () => good())
    const waiting = [synthesizeElevenLabsTts(args, getSyncToken), synthesizeElevenLabsTts(args, getSyncToken)]
    await vi.advanceTimersByTimeAsync(0)
    await expect(synthesizeElevenLabsTts(args, getSyncToken)).resolves.toMatchObject({ audioId: "a" })
    await vi.runAllTimersAsync()
    await Promise.all(waiting)
  })
})

// The run's Stop has to reach the wait through the real generate path.
describe("a waiting line's own status", () => {
  it("shows as still working, then idle when the run is stopped", async () => {
    const { generateCellVoice } = await import("@/lib/audio/voice-generate-helpers")
    const { getTtsStatus, ttsStatusKey } = await import("@/lib/audio/tts")
    fetchMock.mockImplementation(async (url: string) => (String(url).includes("/elevenlabs/") ? busy(30) : Response.json({ token: "t", expiresAt: 9e15 })))
    const abort = new AbortController()
    const made = generateCellVoice({
      project: { id: "p1", lanes: [], ttsSettings: { voices: [{ id: "v", name: "Layla", provider: "elevenlabs", elevenLabs: { voiceId: "el1" } }] } } as never,
      cell: { id: "c1", fileId: "f1", translated: "Hi", original: "Hi", type: "text" } as never,
      session: { jwt: "j", username: "u" } as never,
      username: "u", voiceId: "v", signal: abort.signal,
    })
    await vi.advanceTimersByTimeAsync(5_000)
    const kind = () => getTtsStatus(ttsStatusKey("c1")).kind
    expect(["loading", "synthesizing"]).toContain(kind())
    abort.abort()
    expect(await made).toBe(false)
    expect(kind()).toBe("idle")
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/elevenlabs/"))).toHaveLength(1)
  })
})
