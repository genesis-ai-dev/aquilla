import { describe, expect, it, vi } from "vitest"

// take-bytes (AQU-2835) reads the whole-take download limits from ./upload at import.
const TAKE_LIMITS = { stallMs: 20_000, totalMs: 900_000, retryDelaysMs: [] }

describe("generateAndAttachCellVoice routing", () => {
  it("inworld voice uses the server TTS path, not client synth", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async () => ({
      audioId: "audio-tts-1", durationSeconds: 1.2,
      objectName: "audio-tts-1.wav", url: "frontier-audio://audio-tts-1.wav",
    }))
    const synthForCell = vi.fn(async () => new Blob(["x"], { type: "audio/wav" }))
    const emitAttach = vi.fn(async () => {})
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: synthForCell, setTtsStatus: vi.fn(),
      ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "id", uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    const convert = vi.fn()
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: convert }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({ id: "v", name: "N", provider: "inworld", voiceName: "Dennis" }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
      geminiContext: { targetLanguage: "es" },
      surface: "voice-panel",
    })
    // AQU-1572: one generation is ONE attach carrying the generate origin,
    // which the emit seam reports as one `audio generated`.
    expect(emitAttach).toHaveBeenCalledTimes(1)
    expect(emitAttach).toHaveBeenCalledWith(expect.objectContaining({
      audioOrigin: "generate", ttsProvider: "inworld", surface: "voice-panel",
    }))
    expect(synthCellTts).toHaveBeenCalledTimes(1)
    expect(synthCellTts).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "hello",
        language: "es",
        voiceId: "Dennis",
        audioQuality: "highest",
        deliveryMode: "STABLE",
      }),
      expect.any(Function),
    )
    expect(synthForCell).not.toHaveBeenCalled()
    expect(emitAttach).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "audio-tts-1.wav", slot: "generatedVoice", durationMs: 1200 }),
    )
    // …and is a plain TTS voice: no instant clone, no conversion.
    expect((synthCellTts.mock.calls[0] as unknown[])[0]).not.toHaveProperty("referenceAudioId")
    expect(convert).not.toHaveBeenCalled()
    expect((emitAttach.mock.calls[0] as unknown[])[0]).not.toHaveProperty("referenceAudioId")
  })

  it("an Inworld quick clone sends its reference clip to /tts, with no conversion step", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async () => ({
      audioId: "audio-tts-2", durationSeconds: 1,
      objectName: "audio-tts-2.wav", url: "frontier-audio://audio-tts-2.wav",
    }))
    const emitAttach = vi.fn(async () => {})
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "id", uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    const convert = vi.fn()
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: convert }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({ id: "v-c", name: "Ana", provider: "inworld", voiceName: "Dennis", referenceAudioId: "ref-ana.webm" }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
    })
    expect(synthCellTts).toHaveBeenCalledWith(
      expect.objectContaining({ text: "hello", referenceAudioId: "ref-ana.webm" }),
      expect.any(Function),
    )
    expect(convert).not.toHaveBeenCalled()
    // The voice's clip is not the take's lineage (`referenceAudioId` on an
    // attachment names the take it was made from — denoise, Change voice).
    expect((emitAttach.mock.calls[0] as unknown[])[0]).not.toHaveProperty("referenceAudioId")
  })

  it("an ElevenLabs voice synthesizes through the BYOK route and attaches the stored mp3", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn()
    const synthElevenLabs = vi.fn(async () => ({
      audioId: "audio-tts-7", durationSeconds: 2,
      objectName: "audio-tts-7.mp3", url: "frontier-audio://audio-tts-7.mp3",
    }))
    const fetchAudio = vi.fn(async () => new ArrayBuffer(4))
    const emitAttach = vi.fn(async () => {})
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("@/lib/sync/elevenlabs", () => ({ synthesizeElevenLabsTts: synthElevenLabs }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS, buildAudioId: () => "id", uploadCellAudio: vi.fn(), fetchCellAudio: fetchAudio }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({
        id: "v-el", name: "Rachel", provider: "elevenlabs", voiceName: "Dennis",
        elevenLabs: { voiceId: "el123", modelId: "eleven_flash_v2_5", settings: { stability: 0.2, similarityBoost: 0.75, style: 0, speed: 1.1, speakerBoost: false } },
      }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    const result = await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hola",
      session: { jwt: "j", username: "u" } as any, username: "u",
      geminiContext: { targetLanguage: "es-419" },
    })
    expect(synthCellTts).not.toHaveBeenCalled()
    expect(synthElevenLabs).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "p", fileId: "f", cellId: "c", text: "hola", voiceId: "el123",
      modelId: "eleven_flash_v2_5", languageCode: "es",
      voiceSettings: { stability: 0.2, similarityBoost: 0.75, style: 0, speed: 1.1, speakerBoost: false },
    }), expect.any(Function))
    expect(emitAttach).toHaveBeenCalledWith(expect.objectContaining({
      audioId: "audio-tts-7.mp3", url: "frontier-audio://audio-tts-7.mp3", mimeType: "audio/mpeg",
      durationMs: 2000, ttsProvider: "elevenlabs", voiceId: "v-el",
    }))
    expect(fetchAudio).toHaveBeenCalledWith(expect.objectContaining({ audioId: "audio-tts-7", ext: "mp3" }))
    expect((await result.blob).type).toBe("audio/mpeg")
  })

  // AQU-2577: a line's own delivery, set in the clip inspector, has to reach the
  // engine through the real generate path — the tags in front of the text, the
  // knobs over the voice's — while the take stays attributed to the shared voice.
  it("an ElevenLabs line is spoken with its own delivery and tags, and no other line's", async () => {
    vi.resetModules()
    const synthElevenLabs = vi.fn(async () => ({
      audioId: "audio-tts-8", durationSeconds: 2,
      objectName: "audio-tts-8.mp3", url: "frontier-audio://audio-tts-8.mp3",
    }))
    const emitAttach = vi.fn(async () => {})
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: vi.fn() }))
    vi.doMock("@/lib/sync/elevenlabs", () => ({ synthesizeElevenLabsTts: synthElevenLabs }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS, buildAudioId: () => "id", uploadCellAudio: vi.fn(), fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)) }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({
        id: "v-el", name: "Layla", provider: "elevenlabs",
        elevenLabs: { voiceId: "el123", modelId: "eleven_v4", settings: { stability: 0.5, similarityBoost: 0.75, style: 0, speed: 1, speakerBoost: true } },
      }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    const projectTtsSettings = { lineDelivery: { c: { settings: { speed: 0.85 }, tags: ["sighs"] } } }
    const base = { projectId: "p", fileId: "f", session: { jwt: "j", username: "u" } as never, username: "u", projectTtsSettings }
    await generateAndAttachCellVoice({ ...base, cellId: "c", text: "مرحبا" })
    await generateAndAttachCellVoice({ ...base, cellId: "other", text: "مرحبا" })
    // A delivery handed to the run itself (Make speech, before a first take) wins over the stored one.
    await generateAndAttachCellVoice({ ...base, cellId: "c", text: "مرحبا", lineDelivery: { settings: { speed: 1.1 }, tags: ["excited"] } })
    expect(synthElevenLabs.mock.calls.map((call) => {
      const args = (call as unknown[])[0] as { cellId: string; text: string; voiceSettings: { speed: number } }
      return [args.cellId, args.text, args.voiceSettings.speed]
    })).toEqual([["c", "[sighs] مرحبا", 0.85], ["other", "مرحبا", 1], ["c", "[excited] مرحبا", 1.1]])
    expect(emitAttach).toHaveBeenCalledWith(expect.objectContaining({ voiceId: "v-el" }))
  })

  // AQU-2698: LOTE chose Eleven v3 for the project and could not tell whether
  // it held. A voice with no model of its own must speak with the project's on
  // the real generate path, a voice that chose its own must keep it, and the
  // take must record the model that actually spoke it.
  it("an ElevenLabs voice with no model of its own speaks with the project's, and the take records it", async () => {
    vi.resetModules()
    const synthElevenLabs = vi.fn(async () => ({
      audioId: "audio-tts-9", durationSeconds: 2,
      objectName: "audio-tts-9.mp3", url: "frontier-audio://audio-tts-9.mp3",
    }))
    const emitAttach = vi.fn(async () => {})
    const voices: Record<string, object> = {
      mazen: { id: "mazen", name: "Mazen", provider: "elevenlabs", elevenLabs: { voiceId: "el1" } },
      own: { id: "own", name: "Own", provider: "elevenlabs", elevenLabs: { voiceId: "el2", modelId: "eleven_flash_v2_5" } },
    }
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: vi.fn() }))
    vi.doMock("@/lib/sync/elevenlabs", () => ({ synthesizeElevenLabsTts: synthElevenLabs }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS, buildAudioId: () => "id", uploadCellAudio: vi.fn(), fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)) }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("./voices", () => ({ resolveVoice: (_settings: unknown, id: string) => voices[id] }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    const base = { projectId: "p", fileId: "f", text: "hola", session: { jwt: "j", username: "u" } as never, username: "u" }
    await generateAndAttachCellVoice({ ...base, cellId: "a", cellVoiceId: "mazen", projectTtsSettings: { elevenLabsModel: "eleven_v3" } })
    await generateAndAttachCellVoice({ ...base, cellId: "b", cellVoiceId: "own", projectTtsSettings: { elevenLabsModel: "eleven_v3" } })
    // A project that never chose a model keeps Multilingual v2.
    await generateAndAttachCellVoice({ ...base, cellId: "c", cellVoiceId: "mazen", projectTtsSettings: {} })
    const spokenWith = synthElevenLabs.mock.calls.map((call) => {
      const args = (call as unknown[])[0] as { cellId: string; modelId: string }
      return [args.cellId, args.modelId]
    })
    expect(spokenWith).toEqual([["a", "eleven_v3"], ["b", "eleven_flash_v2_5"], ["c", "eleven_multilingual_v2"]])
    const recorded = emitAttach.mock.calls.map((call) => {
      const args = (call as unknown[])[0] as { cellId: string; voiceModel?: string }
      return [args.cellId, args.voiceModel]
    })
    expect(recorded).toEqual(spokenWith)
  })

  it("a character (library) voice reads with the stock voice, then re-voices that clip", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async () => ({
      audioId: "audio-tts-1", durationSeconds: 1.2,
      objectName: "audio-tts-1.wav", url: "frontier-audio://audio-tts-1.wav",
    }))
    const emitAttach = vi.fn(async () => {})
    const convert = vi.fn(async () => ({
      audioId: "audio-clone-9", ext: "wav", url: "frontier-audio://audio-clone-9.wav", bytes: 4,
    }))
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "id", uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: convert }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({ id: "v-hearth", name: "Hearth", libraryVoiceId: "narrator-hearth" }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    const res = await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
    })
    expect(convert).toHaveBeenCalledWith(expect.objectContaining({
      libraryVoiceId: "narrator-hearth", sourceAudioId: "audio-tts-1.wav",
    }))
    expect(emitAttach).toHaveBeenCalledTimes(1)
    expect(emitAttach).toHaveBeenCalledWith(expect.objectContaining({
      audioId: "audio-clone-9.wav", url: "frontier-audio://audio-clone-9.wav", voiceId: "v-hearth", durationMs: 1200,
    }))
    expect(res.audioId).toBe("audio-clone-9.wav")
  })

  // Review, Oct 29: the Undo step must name the take that was attached — the
  // re-voiced clip — or Cmd+Z finds nothing to take back and the voice stays.
  it("a character voice's Undo step names the re-voiced take, not the stock reading", async () => {
    vi.resetModules()
    const recordTakeAdded = vi.fn()
    vi.doMock("@/lib/history/take-steps", () => ({ recordTakeAdded }))
    vi.doMock("@/lib/sync/tts", () => ({
      synthesizeCellTts: vi.fn(async () => ({
        audioId: "audio-tts-1", durationSeconds: 1.2,
        objectName: "audio-tts-1.wav", url: "frontier-audio://audio-tts-1.wav",
      })),
    }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: vi.fn(async () => {}) }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "id", uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./voice-clone", () => ({
      convertToLibraryVoice: vi.fn(async () => ({
        audioId: "audio-clone-9", ext: "wav", url: "frontier-audio://audio-clone-9.wav", bytes: 4,
      })),
    }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({ id: "v-hearth", name: "Hearth", libraryVoiceId: "narrator-hearth" }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
      history: { selectedBefore: null },
    })
    expect(recordTakeAdded).toHaveBeenCalledTimes(1)
    expect(recordTakeAdded).toHaveBeenCalledWith(
      "generate",
      expect.objectContaining({ cellId: "c", audioId: "audio-clone-9.wav" }),
      { fileId: "f" },
    )
  })

  it("leftover Kokoro voices take the Inworld server path with Dennis", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async () => ({
      audioId: "audio-tts-1", durationSeconds: 1.2,
      objectName: "audio-tts-1.wav", url: "frontier-audio://audio-tts-1.wav",
    }))
    const synthForCell = vi.fn(async () => new Blob(["x"], { type: "audio/wav" }))
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: synthForCell, setTtsStatus: vi.fn(),
      ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: vi.fn(async () => {}) }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "id", uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({ id: "v", name: "Kid", provider: "kokoro", voiceName: "af_heart" }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
    })
    expect(synthCellTts).toHaveBeenCalledWith(
      expect.objectContaining({ voiceId: "Dennis" }),
      expect.any(Function),
    )
    expect(synthForCell).not.toHaveBeenCalled()
  })

  it("forwards Inworld playground knobs to the server TTS path", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async () => ({
      audioId: "audio-tts-1", durationSeconds: 1.2,
      objectName: "audio-tts-1.wav", url: "frontier-audio://audio-tts-1.wav",
    }))
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(),
      ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: vi.fn(async () => {}) }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "id", uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({
        id: "v", name: "N", provider: "inworld", voiceName: "Dennis",
        audioQuality: "highest", deliveryMode: "CREATIVE", speakingRate: 0.95,
      }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
    })
    expect(synthCellTts).toHaveBeenCalledWith(
      expect.objectContaining({
        voiceId: "Dennis",
        audioQuality: "highest",
        deliveryMode: "CREATIVE",
        speakingRate: 0.95,
      }),
      expect.any(Function),
    )
  })

  it("prefers a saved Inworld voice language over an unmapped lane tag", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async () => ({
      audioId: "audio-tts-1", durationSeconds: 1.2,
      objectName: "audio-tts-1.wav", url: "frontier-audio://audio-tts-1.wav",
    }))
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(),
      ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: vi.fn(async () => {}) }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn() }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "id", uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({
        id: "v", name: "N", provider: "inworld", voiceName: "Dennis",
        language: "fr-FR",
      }),
    }))
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
      geminiContext: { targetLanguage: "French" },
    })
    expect(synthCellTts).toHaveBeenCalledWith(
      expect.objectContaining({ language: "fr-FR" }),
      expect.any(Function),
    )
  })

  const mockPlainTts = (opts: { canEncode: boolean }) => {
    vi.resetModules()
    const ttsBlob = new Blob(["wav-bytes"], { type: "audio/wav" })
    const upload = vi.fn(async (a: { audioId: string; ext: string }) => ({
      audioId: a.audioId, ext: a.ext,
      url: `frontier-audio://${a.audioId}.${a.ext}`, sizeBytes: 1,
    }))
    const sibling = vi.fn(async () => true)
    const emitAttach = vi.fn(async () => "evt-1")
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: vi.fn() }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: vi.fn(async () => ttsBlob), setTtsStatus: vi.fn(),
      ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("./voices", () => ({
      resolveVoice: () => ({ id: "v", name: "N", provider: "gemini" }),
    }))
    vi.doMock("./tts-providers", () => ({
      resolveTtsProvider: () => "gemini",
      effectiveTtsProvider: (p: string | undefined) => p ?? "gemini",
      isServerTtsProvider: () => false,
      normalizeVoiceForProvider: (voice: { id: string }) => voice,
    }))
    vi.doMock("./opus-encode", () => ({
      canEncodeOpus: () => opts.canEncode,
      encodeMonoToWebmOpus: vi.fn(async () => ({
        blob: new Blob(["opus"], { type: "audio/webm" }),
        mimeType: "audio/webm", ext: "webm", durationMs: 1234,
      })),
    }))
    vi.doMock("./decode-mono", () => ({
      decodeToMono48k: vi.fn(async () => new Float32Array(480)), TARGET_RATE: 48000,
    }))
    vi.doMock("./bytes-cache", async () => ({ ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub, audioCachePutBlob: vi.fn(async () => {}) }))
    vi.doMock("./lossless-sibling", () => ({ uploadLosslessSiblingBestEffort: sibling }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({
      notifyAudioAttachmentsChanged: vi.fn(), injectOptimisticAudioAttachment: vi.fn(),
    }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./upload", () => ({ WHOLE_TAKE_LIMITS: TAKE_LIMITS,
      buildAudioId: () => "base-id", uploadCellAudio: upload,
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    // The WAV-fallback path probes the blob's duration with a real media
    // element — which never resolves in jsdom.
    vi.doMock("@/lib/import", async (importActual) => ({
      ...(await importActual<Record<string, unknown>>()),
      probeDurationMsSafe: vi.fn(async () => 999),
    }))
    return { ttsBlob, upload, sibling, emitAttach }
  }

  it("plain TTS uploads compressed AND the lossless WAV sibling under the same id", async () => {
    const { ttsBlob, upload, sibling, emitAttach } = mockPlainTts({ canEncode: true })
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
      geminiContext: { targetLanguage: "es" },
    })
    expect(upload).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ audioId: "base-id", ext: "webm" }))
    expect(sibling).toHaveBeenCalledTimes(1)
    expect(sibling).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "base-id", wavBlob: ttsBlob }),
    )
    // The attach stays the COMPRESSED object — the sibling gets no row.
    expect(emitAttach).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "base-id.webm", mimeType: "audio/webm", durationMs: 1234 }),
    )
  })

  it("no WAV sibling when the encoder is unavailable — the primary IS the WAV", async () => {
    const { upload, sibling } = mockPlainTts({ canEncode: false })
    const { generateAndAttachCellVoice } = await import("./generate-voice")
    await generateAndAttachCellVoice({
      projectId: "p", fileId: "f", cellId: "c", text: "hello",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u",
      geminiContext: { targetLanguage: "es" },
    })
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ audioId: "base-id", ext: "wav" }))
    expect(sibling).not.toHaveBeenCalled()
  })
})
