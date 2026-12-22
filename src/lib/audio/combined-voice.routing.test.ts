import { describe, expect, it, vi } from "vitest"

describe("generateCombinedVoice routing", () => {
  // AQU-2491 (review, Nov 9): a line recorded before AQU-2491 holds the
  // recorder's pre-roll as its place, and a take with no place of its own reads
  // that one. Each line's take of the shared clip is given its own place on its
  // line's start (a line with no times gets none, as before).
  it("each line's take is placed on its own line's start, after its attach", async () => {
    vi.resetModules()
    const order: string[] = []
    const emitAttach = vi.fn(async (a: Record<string, unknown>) => { order.push(`attach ${a.cellId as string}`); return "ev" })
    const emitPlace = vi.fn(async (a: Record<string, unknown>) => { order.push(`place ${a.cellId as string}`); return "ev-place" })
    vi.doMock("@/lib/sync/tts", () => ({
      synthesizeCellTts: vi.fn(async () => ({ audioId: "a", durationSeconds: 1, objectName: "a.wav", url: "frontier-audio://a.wav" })),
    }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("./voices", () => ({ resolveCastVoice: () => ({ id: "v", name: "N", provider: "inworld", voiceName: "Dennis" }) }))
    vi.doMock("./upload", () => ({ buildAudioId: () => "id", uploadCellAudio: vi.fn(), fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)) }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach, emitCellAudioPlace: emitPlace }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn() }))
    const { generateCombinedVoice } = await import("./combined-voice")
    const cell = (id: string, startTime?: number) => ({
      id, fileId: "f", type: "text", translated: "hi", original: "", context: "", cellLabel: "", group: "",
      status: "unvalidated" as const, validationStatus: "none" as const, activeValidators: [], validationHistory: [], history: [], threads: [],
      ...(startTime != null ? { startTime, endTime: startTime + 2, metadata: { target_offset_ms: -200 } } : {}),
    })
    await generateCombinedVoice({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      project: { id: "p" } as any, fileId: "f", cells: [cell("c1", 4), cell("c2", 7), cell("c3")], settings: {},
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any, username: "u", targetLang: "fr",
    })
    expect(order).toEqual(["attach c1", "place c1", "attach c2", "place c2", "attach c3"])
    expect(emitPlace.mock.calls.map(([a]) => a)).toEqual([
      expect.objectContaining({ cellId: "c1", audioId: "a.wav", targetOffsetMs: 0, recordingsOffsetMs: null, targetLang: "fr", author: "u" }),
      expect.objectContaining({ cellId: "c2", audioId: "a.wav", targetOffsetMs: 0, recordingsOffsetMs: null }),
    ])
  })

  it("inworld voice (a quick clone) uses server TTS path with its clip and attaches to all cells", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async () => ({
      audioId: "a", durationSeconds: 1,
      objectName: "a.wav", url: "frontier-audio://a.wav",
    }))
    const synthForCell = vi.fn(async () => new Blob(["x"], { type: "audio/wav" }))
    const emitAttach = vi.fn(async () => {})
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: synthForCell,
      setTtsStatus: vi.fn(),
      ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("./voices", () => ({
      resolveCastVoice: () => ({ id: "v", name: "N", provider: "inworld", voiceName: "Dennis", referenceAudioId: "ref-n.webm" }),
    }))
    vi.doMock("./upload", () => ({
      buildAudioId: () => "id",
      uploadCellAudio: vi.fn(),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./sync-token-fetcher", () => ({
      audioSyncTokenFetcherForSession: () => async () => "tok",
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn() }))

    const { generateCombinedVoice } = await import("./combined-voice")

    const makeCell = (id: string) => ({
      id,
      fileId: "f",
      type: "text",
      translated: "hi",
      original: "",
      context: "",
      cellLabel: "",
      group: "",
      status: "unvalidated" as const,
      validationStatus: "none" as const,
      activeValidators: [],
      validationHistory: [],
      history: [],
      threads: [],
    })

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const session = { jwt: "j", username: "u" } as any

    await generateCombinedVoice({
      project: { id: "p" } as any,
      fileId: "f",
      cells: [makeCell("c1"), makeCell("c2")],
      settings: {},
      session,
      username: "u",
    })

    expect(synthCellTts).toHaveBeenCalledTimes(1)
    // The Inworld instant clone's clip rides the one /tts call.
    expect(synthCellTts).toHaveBeenCalledWith(
      expect.objectContaining({ referenceAudioId: "ref-n.webm" }),
      expect.any(Function),
    )
    expect(synthForCell).not.toHaveBeenCalled()
    expect(emitAttach).toHaveBeenCalledTimes(2)
    // AQU-1572: one shared clip, one `audio generated` per line it landed on.
    const attaches = (emitAttach.mock.calls as unknown as Array<[Record<string, unknown>]>).map(([a]) => a)
    expect(attaches.map((a) => [a.cellId, a.audioOrigin, a.surface])).toEqual([
      ["c1", "generate", "voice-together"],
      ["c2", "generate", "voice-together"],
    ])
  })

  it("plain client synth uploads compressed AND the lossless WAV sibling; the attach stays compressed", async () => {
    vi.resetModules()
    const ttsBlob = new Blob(["wav-bytes"], { type: "audio/wav" })
    const upload = vi.fn(async (a: { audioId: string; ext: string }) => ({
      audioId: a.audioId, ext: a.ext,
      url: `frontier-audio://${a.audioId}.${a.ext}`, sizeBytes: 1,
    }))
    const sibling = vi.fn(async () => true)
    const emitAttach = vi.fn(async () => {})
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: vi.fn() }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: vi.fn(async () => ttsBlob), setTtsStatus: vi.fn(),
      ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("./voices", () => ({
      resolveCastVoice: () => ({ id: "v", name: "N", provider: "gemini" }),
    }))
    vi.doMock("./tts-providers", () => ({
      resolveTtsProvider: () => "gemini",
      isServerTtsProvider: () => false,
    }))
    vi.doMock("./opus-encode", () => ({
      canEncodeOpus: () => true,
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
    vi.doMock("./upload", () => ({
      buildAudioId: () => "base-id", uploadCellAudio: upload,
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./sync-token-fetcher", () => ({
      audioSyncTokenFetcherForSession: () => async () => "tok",
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn() }))

    const { generateCombinedVoice } = await import("./combined-voice")
    const makeCell = (id: string) => ({
      id, fileId: "f", type: "text", translated: "hi", original: "", context: "",
      cellLabel: "", group: "", status: "unvalidated" as const,
      validationStatus: "none" as const, activeValidators: [],
      validationHistory: [], history: [], threads: [],
    })
    await generateCombinedVoice({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      project: { id: "p" } as any,
      fileId: "f",
      cells: [makeCell("c1"), makeCell("c2")],
      settings: {},
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any,
      username: "u",
    })
    expect(upload).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ audioId: "base-id", ext: "webm" }))
    expect(sibling).toHaveBeenCalledTimes(1)
    expect(sibling).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "base-id", wavBlob: ttsBlob }),
    )
    // Both cells attach the COMPRESSED shared clip; the sibling gets no row.
    expect(emitAttach).toHaveBeenCalledTimes(2)
    expect(emitAttach).toHaveBeenCalledWith(
      expect.objectContaining({ audioId: "base-id.webm", mimeType: "audio/webm" }),
    )
  })

  // AQU-1978: the clip is asked for in the languages of the LANES it performs.
  // It read the retired project-level pair, empty on every new project.
  const laneProject = {
    id: "p",
    sourceLanguage: "",
    targetLanguage: "",
    lanes: [
      { id: "src00001", role: "source", language: "English", name: null, langCode: null, legacyTag: null, position: 0, archivedAt: null },
      { id: "spa00001", role: "target", language: "Spanish", name: null, langCode: null, legacyTag: "Spanish", position: 0, archivedAt: null },
      // An un-backfilled lane whose tag is its language code.
      { id: "frc00001", role: "target", language: null, name: null, langCode: null, legacyTag: "fr", position: 1, archivedAt: null },
    ],
  }
  const laneCell = (id: string) => ({
    id, fileId: "f", type: "text", translated: "hola", original: "", context: "",
    cellLabel: "", group: "", status: "unvalidated" as const,
    validationStatus: "none" as const, activeValidators: [],
    validationHistory: [], history: [], threads: [],
  })
  function mockCommon(emitAttach = vi.fn(async () => {})) {
    vi.doMock("./upload", () => ({
      buildAudioId: () => "base-id",
      uploadCellAudio: vi.fn(async () => ({ audioId: "base-id", ext: "wav", url: "frontier-audio://base-id.wav" })),
      fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)),
    }))
    vi.doMock("./opus-encode", () => ({ canEncodeOpus: () => false, encodeMonoToWebmOpus: vi.fn() }))
    vi.doMock("./bytes-cache", async () => ({ ...(await import("@/test-utils/bytes-cache-stub")).bytesCacheStub, audioCachePutBlob: vi.fn(async () => {}) }))
    vi.doMock("./sync-token-fetcher", () => ({
      audioSyncTokenFetcherForSession: () => async () => "tok",
    }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: emitAttach }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn() }))
  }

  it("a client-synth clip is told the lanes' languages (AQU-1978)", async () => {
    vi.resetModules()
    const synthForCell = vi.fn(async (..._a: unknown[]) => new Blob(["x"], { type: "audio/wav" }))
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: vi.fn() }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: synthForCell, setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("./voices", () => ({
      resolveCastVoice: () => ({ id: "v", name: "N", provider: "gemini" }),
    }))
    vi.doMock("./tts-providers", () => ({
      resolveTtsProvider: () => "gemini",
      isServerTtsProvider: () => false,
    }))
    mockCommon()
    const { generateCombinedVoice } = await import("./combined-voice")
    await generateCombinedVoice({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      project: laneProject as any,
      fileId: "f",
      cells: [laneCell("c1"), laneCell("c2")],
      settings: {},
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any,
      username: "u",
      targetLang: "Spanish",
    })
    const opts = synthForCell.mock.calls[0][1] as { geminiContext: Record<string, unknown> }
    expect(opts.geminiContext).toMatchObject({ sourceLanguage: "English", targetLanguage: "Spanish" })
  })

  it("an Inworld clip is asked for in the open lane's language (AQU-1978)", async () => {
    vi.resetModules()
    const synthCellTts = vi.fn(async (..._a: unknown[]) => ({
      audioId: "a", durationSeconds: 1, objectName: "a.wav", url: "frontier-audio://a.wav",
    }))
    vi.doMock("@/lib/sync/tts", () => ({ synthesizeCellTts: synthCellTts }))
    vi.doMock("./tts", () => ({
      synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s,
    }))
    vi.doMock("./voices", () => ({
      resolveCastVoice: () => ({ id: "v", name: "N", provider: "inworld", voiceName: "Dennis" }),
    }))
    vi.doUnmock("./tts-providers")
    mockCommon()
    const { generateCombinedVoice } = await import("./combined-voice")
    await generateCombinedVoice({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      project: laneProject as any,
      fileId: "f",
      cells: [laneCell("c1"), laneCell("c2")],
      settings: {},
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any,
      username: "u",
      targetLang: "fr",
    })
    expect(synthCellTts.mock.calls[0][0]).toMatchObject({ language: "fr" })
  })

  // AQU-2492 (review, Nov 9): voicing lines together left no Undo step, so ⌘Z
  // after it undid something else. It is one step: the clip is an added voice
  // on every line, and each line names the voice that played before it.
  it("records one Undo step, an added voice on every line it voiced", async () => {
    vi.resetModules()
    const groups: Array<{ label: Record<string, unknown>; parts: Array<Record<string, unknown>>; pending?: Promise<boolean> }> = []
    // AQU-2492 (review, Nov 9), finding 15: recorded as it STARTS (before the
    // clip is made), waiting on it, and filled in with the clip's id when it lands.
    let groupsAtSynth = -1
    let completed: unknown = null
    vi.doMock("@/lib/history/history", async (orig) => ({
      ...(await orig<typeof import("@/lib/history/history")>()),
      recordGroup: (label: Record<string, unknown>, parts: Array<Record<string, unknown>>, opts?: { pending?: Promise<boolean> }) => {
        groups.push({ label, parts, pending: opts?.pending })
        return "group-1"
      },
      completeStep: (id: string, update: (d: unknown) => unknown) => {
        completed = { id, data: update({ steps: groups[0]!.parts }) }
      },
    }))
    vi.doMock("@/lib/sync/tts", () => ({
      synthesizeCellTts: vi.fn(async () => {
        groupsAtSynth = groups.length
        return { audioId: "a", durationSeconds: 1, objectName: "a.wav", url: "frontier-audio://a.wav" }
      }),
    }))
    vi.doMock("./tts", () => ({ synthesizeForCell: vi.fn(), setTtsStatus: vi.fn(), ttsStatusKey: (s: string) => s }))
    vi.doMock("./voices", () => ({
      resolveCastVoice: () => ({ id: "v", name: "N", provider: "inworld", voiceName: "Dennis", referenceAudioId: "ref-n.webm" }),
    }))
    vi.doMock("./upload", () => ({ buildAudioId: () => "id", uploadCellAudio: vi.fn(), fetchCellAudio: vi.fn(async () => new ArrayBuffer(4)) }))
    vi.doMock("./sync-token-fetcher", () => ({ audioSyncTokenFetcherForSession: () => async () => "tok" }))
    vi.doMock("./voice-clone", () => ({ convertToLibraryVoice: vi.fn() }))
    vi.doMock("@/lib/sync/events-emit", () => ({ emitCellAudioAttach: vi.fn(async () => {}) }))
    vi.doMock("./audio-attachments-bus", () => ({ notifyAudioAttachmentsChanged: vi.fn() }))
    const { generateCombinedVoice } = await import("./combined-voice")
    const makeCell = (id: string, extra: Record<string, unknown> = {}) => ({
      id, fileId: "f", type: "text", translated: "hi", original: "", context: "",
      cellLabel: "", group: "", status: "unvalidated" as const,
      validationStatus: "none" as const, activeValidators: [],
      validationHistory: [], history: [], threads: [], ...extra,
    })
    const result = await generateCombinedVoice({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      project: { id: "p" } as any,
      fileId: "f",
      cells: [
        // c1 already had a generated voice playing; c2 had none.
        makeCell("c1", { selectedBySlot: { generatedVoice: "old-voice.wav" }, attachments: { "old-voice.wav": { url: "x", slot: "generatedVoice" } } }),
        makeCell("c2"),
      ],
      settings: {},
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      session: { jwt: "j", username: "u" } as any,
      username: "u",
    })
    expect(groups).toHaveLength(1)
    expect(groups[0].label).toMatchObject({ labelKey: "editor.history.stepVoiceTogether", fileId: "f" })
    // AQU-2492 (review, Nov 9), finding 13: each line's step names the
    // window the clip was attached with (none: the whole clip), so once the
    // line's slice is set the Undo is skipped as "changed since" and never
    // takes the voice off over it.
    expect(groupsAtSynth).toBe(1)
    expect(await groups[0].pending).toBe(true)
    expect(completed).toMatchObject({ id: "group-1" })
    expect((completed as { data: { steps: unknown[] } }).data.steps).toEqual([
      expect.objectContaining({ kind: "take.add", fileId: "f", data: { cellId: "c1", audioId: result.audioId, slot: "generatedVoice", selectedBefore: "old-voice.wav", window: {} } }),
      expect.objectContaining({ kind: "take.add", fileId: "f", data: { cellId: "c2", audioId: result.audioId, slot: "generatedVoice", selectedBefore: null, window: {} } }),
    ])
  })
})
