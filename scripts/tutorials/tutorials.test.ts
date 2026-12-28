import { describe, expect, it } from "vitest"
import { TUTORIALS } from "../../e2e/recordings/tutorials/catalog"
import { hashText, lookOf, steadyScreen } from "../../e2e/recordings/tutorials/look"
import { FRAME, INTRO_MS, OUTRO_MS } from "./brand"
import { CLICK_DURATION_MS, CLICK_SAMPLE_RATE, generateClickWav } from "./click"
import { buildVtt, CLICK_SFX_VOLUME_DB, composeArgs, totalMs, type Take } from "./compose"
import { plan, readPublishedManifest, whyPublish, type Filmed, type VideoEntry } from "./manifest"
import { auditPacing, auditScreenLeaks } from "./quality"
import {
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_SPEECH_TEMPO,
  DEFAULT_TTS_STYLE,
  defaultOpenRouterVoice,
  elevenLabsPayload,
  geminiPrompt,
  hasTrailingArtifact,
  lineContexts,
  maxReasonableSpeechMs,
  openRouterPayload,
  openRouterResponseFormat,
  openRouterSupportsInstructions,
  parseSilences,
  pcmToWav,
  resolveSpeechTempo,
  resolveTtsStyle,
  speaker,
  speechToWav,
  spokenText,
  unsaidLines,
  type VoiceIndex,
} from "./voice"

const take: Take = {
  id: "translate-a-verse",
  video: "take.webm",
  preludeMs: 6000,
  durationMs: 20_000,
  lines: [
    { key: "intro", text: "Here's how to translate a verse.", t: 500, ms: 2400, voiced: true },
    { key: "type", text: "Type your translation.", t: 9000, ms: 30_000, voiced: false },
  ],
}
const cards = { frame: "frame.png", intro: "intro.png", outro: "outro.png" }

const film: Filmed = {
  id: "translate-a-verse",
  title: "Translate a verse",
  description: "Here's how to translate a verse.",
  audience: "translators",
  language: "en",
  durationSeconds: 25,
  voiced: true,
  look: "aaaa",
  script: "bbbb",
  frame: 1,
}
const now = { at: "2026-11-17T20:00:00.000Z", commit: "abc1234", base: "https://docs.aquilla.app/media/tutorials/" }

describe("tutorial videos", () => {
  it("every video opens by saying what it shows, and no two share an id", () => {
    expect(new Set(TUTORIALS.map((tutorial) => tutorial.id)).size).toBe(TUTORIALS.length)
    for (const tutorial of TUTORIALS) {
      expect(Object.values(tutorial.lines)[0], tutorial.id).toMatch(/^Here's how .+\.$/)
    }
  })

  it("a screen's look ignores what differs between two runs, and nothing else", () => {
    const first = '- button "Copy build info": v0.2.4 · 22143b8 · 2026-11-17\n- text: demo just now\n- button "Automatic health awaiting evidence"\n- button "Save"'
    const second = '- button "Copy build info": v0.2.5 · 9fe01ab · 2026-11-18\n- text: demo 2 minutes ago\n- button "Automatic health 100%"\n- button "Save"'
    expect(steadyScreen(first)).toBe(steadyScreen(second))
    expect(lookOf([first])).toBe(lookOf([second]))
    expect(lookOf([first])).not.toBe(lookOf([first.replace("Save", "Keep")]))
  })

  it("captions follow the lines, moved past the opening card and cut at the take's end", () => {
    expect(buildVtt(take)).toBe(
      "WEBVTT\n\n" +
        "1\n00:00:01.700 --> 00:00:04.100\nHere's how to translate a verse.\n\n" +
        "2\n00:00:10.200 --> 00:00:21.200\nType your translation.\n",
    )
  })

  it("the video cuts the sign-in off the take and lays each voiced line where it was said", () => {
    const args = composeArgs(take, cards, { intro: "intro.mp3" }, "out.mp4")
    const graph = args[args.indexOf("-filter_complex") + 1]
    expect(graph).toContain("[0:v]trim=start=6.000:duration=20.000")
    // One voiced line, said 500 ms into the take: after the 2 s opening card.
    expect(graph).toContain(`[6:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${INTRO_MS + 500}|${INTRO_MS + 500}[say0]`)
    expect(graph).toContain("amix=inputs=2")
    expect(graph).toContain("loudnorm=I=-16")
    expect(args[args.indexOf("-t") + 1]).toBe(((INTRO_MS + 20_000 + OUTRO_MS) / 1000).toFixed(3))
    expect(totalMs(take)).toBe(INTRO_MS + 20_000 + OUTRO_MS)

    // No voice at all: a silent track, so every player still shows a timeline.
    const silent = composeArgs(take, cards, {}, "out.mp4")
    expect(silent[silent.indexOf("-filter_complex") + 1]).not.toContain("amix")
    expect(silent).toContain("[a]")
  })

  it.each<[string, Partial<Filmed>, string | null]>([
    ["nothing changed", {}, null],
    ["a screen changed", { look: "cccc" }, "its screens changed"],
    ["the script changed", { script: "dddd" }, "its script changed"],
    ["the frame changed", { frame: 2 }, "the frame changed"],
    ["the voice went", { voiced: false }, "its voice is gone"],
  ])("publishes again only when %s calls for it", (_name, change, why) => {
    const up: VideoEntry = { ...film, src: "s", poster: "p", captions: "c", filmedAt: "then", commit: "old" }
    expect(whyPublish(up, { ...film, ...change })).toBe(why)
  })

  it("blocks publishing on an unreadable index and only bootstraps a complete catalog", async () => {
    const missing = () => Promise.resolve(new Response(null, { status: 404 }))
    await expect(readPublishedManifest(missing(), false)).rejects.toThrow("404")
    await expect(readPublishedManifest(missing(), true)).resolves.toBeNull()
    await expect(readPublishedManifest(Promise.reject(new Error("offline")), false)).rejects.toThrow("offline")
    const failed = Promise.resolve(new Response(null, { status: 503 }))
    await expect(readPublishedManifest(failed, true)).rejects.toThrow("503")
    await expect(readPublishedManifest(Promise.resolve(Response.json({})), false)).rejects.toThrow()
    const newer = plan(null, [{ ...film, frame: FRAME + 1 }], now)
    const response = Promise.resolve(Response.json(newer.manifest))
    await expect(readPublishedManifest(response, true)).rejects.toThrow("newer frame")
  })

  it("the manifest keeps an unchanged film's entry and one this run did not film", async () => {
    const first = plan(null, [film, { ...film, id: "validate-a-verse" }], now)
    expect(first.publish.map((entry) => entry.id)).toEqual(["translate-a-verse", "validate-a-verse"])
    expect(first.manifest.videos[0].src).toBe("https://docs.aquilla.app/media/tutorials/translate-a-verse/translate-a-verse.mp4")
    expect(first.manifest.videos[0].captions).toMatch(/translate-a-verse\.en\.vtt$/)

    // Next night: one video's screens changed; the other was not filmed at all.
    const later = { ...now, at: "2026-11-18T20:00:00.000Z", commit: "def5678", appVersion: "2026.11.18.01" }
    const previous = await readPublishedManifest(Promise.resolve(Response.json(first.manifest)), false)
    const second = plan(previous, [{ ...film, look: "cccc" }], later)
    expect(second.publish).toEqual([{ id: "translate-a-verse", why: "its screens changed" }])
    const [translate, validate] = second.manifest.videos
    expect(translate).toMatchObject({ look: "cccc", commit: "def5678", filmedAt: later.at, appVersion: "2026.11.18.01" })
    expect(validate).toEqual(first.manifest.videos[1])
  })

  it("only lines without a recording are said", () => {
    const [tutorial] = TUTORIALS
    const all = unsaidLines([tutorial], null)
    expect(all).toHaveLength(Object.keys(tutorial.lines).length)
    expect(unsaidLines([tutorial], { voice: "v", model: "m", lines: {} })).toEqual(all)
  })

  it("the voice is told how to say a word, and nothing else changes", () => {
    expect(spokenText("Welcome to Aquilla.")).toBe("Welcome to uh-KWIL-uh.")
    expect(spokenText("Aquilla's menu")).toBe("uh-KWIL-uh's menu")
    expect(spokenText("Aquillas and MyAquilla stay as written")).toBe("Aquillas and MyAquilla stay as written")
    expect(spokenText("Open the menu.")).toBe("Open the menu.")
  })

  describe("a line said another way is said again", () => {
    const named = "Welcome to Aquilla."
    const plain = "Open the menu."
    const tutorial = { id: "t", title: "T", audience: "translators", lines: { a: named, b: plain } } as unknown as (typeof TUTORIALS)[number]
    const entry = (text: string, spoken?: string) => ({ file: "x.wav", durationMs: 1000, text, ...(spoken ? { spoken } : {}) })
    const index = (lines: VoiceIndex["lines"]): VoiceIndex => ({ voice: "v", model: "m", lines })

    it("says a line with the word again when it was said the old way", () => {
      const old = index({ [hashText(named)]: entry(named), [hashText(plain)]: entry(plain) })
      expect(unsaidLines([tutorial], old)).toEqual([named])
    })

    it("keeps a line said as it would be said now", () => {
      const now = index({ [hashText(named)]: entry(named, spokenText(named)), [hashText(plain)]: entry(plain) })
      expect(unsaidLines([tutorial], now)).toEqual([])
    })

    it("keeps a line without the word when its entry has no spoken field", () => {
      const old = index({ [hashText(plain)]: entry(plain) })
      expect(unsaidLines([tutorial], old)).not.toContain(plain)
    })
  })

  it("Gemini's raw speech becomes a WAV a player can read", () => {
    const wav = pcmToWav(Buffer.alloc(48_000), 24_000) // one second, 16-bit mono
    expect(wav.subarray(0, 4).toString()).toBe("RIFF")
    expect(wav.readUInt32LE(24)).toBe(24_000)
    expect(wav.readUInt32LE(28)).toBe(48_000) // bytes a second
    expect(wav.readUInt32LE(40)).toBe(48_000)
    expect(wav.length).toBe(44 + 48_000)
  })

  it("a Gemini reply that is already a WAV gives up its sound and nothing else", () => {
    const sound = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0])
    // What a real reply was: a whole WAV at another rate, then a C2PA chunk.
    const credentials = Buffer.concat([Buffer.from("C2PA"), Buffer.from([5, 0, 0, 0]), Buffer.from("junk!"), Buffer.from([0])])
    const reply = Buffer.concat([pcmToWav(sound, 22_050), credentials])

    const clean = speechToWav(reply, 24_000)
    expect(clean.readUInt32LE(24)).toBe(22_050) // the file's own rate, not the label's
    expect(clean.subarray(44)).toEqual(sound) // no header played as sound, no C2PA after it
    // Raw PCM, as the label says, is only given a header.
    expect(speechToWav(sound, 24_000)).toEqual(pcmToWav(sound, 24_000))
  })

  it("steers Gemini TTS with a conversational style prompt unless disabled", () => {
    expect(resolveTtsStyle(undefined)).toBe(DEFAULT_TTS_STYLE)
    expect(resolveTtsStyle("none")).toBe("")
    expect(resolveTtsStyle("off")).toBe("")
    expect(resolveTtsStyle("Warm and crisp.")).toBe("Warm and crisp.")

    expect(geminiPrompt("Open Export.", DEFAULT_TTS_STYLE)).toContain(DEFAULT_TTS_STYLE)
    expect(geminiPrompt("Open Export.", DEFAULT_TTS_STYLE)).toContain('"Open Export."')
    expect(geminiPrompt("Open Export.", "")).toBe("Open Export.")
  })

  it("expands domain pronunciation terms and builds adjacent line context for ElevenLabs", () => {
    expect(spokenText("Export USFM or DOCX from Paratext.")).toBe("Export U.S.F.M. or D.O.C.X. from PAIR-uh-text.")
    const contexts = lineContexts([TUTORIALS[0]])
    const ordered = Object.values(TUTORIALS[0].lines)
    expect(contexts.get(ordered[0])).toEqual({ previousText: undefined, nextText: spokenText(ordered[1]) })
    expect(contexts.get(ordered[1])).toEqual({
      previousText: spokenText(ordered[0]),
      nextText: spokenText(ordered[2]),
    })
    const payload = elevenLabsPayload("Click Save.", "eleven_multilingual_v2", {
      previousText: "Type your note.",
      nextText: "All done.",
    })
    expect(payload).toMatchObject({
      text: "Click Save.",
      model_id: "eleven_multilingual_v2",
      previous_text: "Type your note.",
      next_text: "All done.",
      voice_settings: { stability: 0.45, similarity_boost: 0.78, style: 0.25, use_speaker_boost: true },
    })
  })

  it("synthesizes a short, clean 48 kHz tactile click WAV", () => {
    const wav = generateClickWav()
    const expectedSamples = Math.round((CLICK_SAMPLE_RATE * CLICK_DURATION_MS) / 1000)
    expect(wav.subarray(0, 4).toString()).toBe("RIFF")
    expect(wav.readUInt32LE(24)).toBe(CLICK_SAMPLE_RATE)
    expect(wav.length).toBe(44 + expectedSamples * 2)
    let peak = 0
    for (let offset = 44; offset < wav.length; offset += 2) {
      peak = Math.max(peak, Math.abs(wav.readInt16LE(offset)))
    }
    expect(peak).toBeGreaterThan(2000)
    expect(peak).toBeLessThan(32000)
  })

  it("mixes tactile click SFX after voice loudnorm and ignores passive point hovers", () => {
    const takeWithClicks: Take = {
      ...take,
      clicks: [
        { t: 1000, kind: "point" },
        { t: 2500, kind: "click" },
        { t: 8200, kind: "click" },
      ],
    }
    const args = composeArgs(takeWithClicks, cards, { intro: "intro.wav" }, "out.mp4", "click-v1.wav")
    const graph = args[args.indexOf("-filter_complex") + 1]
    // Voice normalizes into [base], then the two real clicks split & mix after loudnorm.
    expect(graph).toContain("loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[base]")
    expect(graph).toContain(`[7:a]aresample=48000,aformat=channel_layouts=stereo,volume=${CLICK_SFX_VOLUME_DB}dB,asplit=2[clksrc0][clksrc1]`)
    expect(graph).toContain(`[clksrc0]adelay=${INTRO_MS + 2500}|${INTRO_MS + 2500}[clk0]`)
    expect(graph).toContain(`[clksrc1]adelay=${INTRO_MS + 8200}|${INTRO_MS + 8200}[clk1]`)
    expect(graph).not.toContain(`adelay=${INTRO_MS + 1000}`)
    expect(graph).toContain("[base][clk0][clk1]amix=inputs=3:duration=first:normalize=0,alimiter=limit=0.95,aresample=48000[a]")
  })

  it("flags dead air, low spoken ratio, dev badges, localhost URLs, and raw UUIDs", () => {
    const good = auditPacing(10_000, [
      { key: "a", text: "One", t: 200, ms: 4500, voiced: true },
      { key: "b", text: "Two", t: 5000, ms: 4600, voiced: true },
    ])
    expect(good.issues).toEqual([])
    expect(good.spokenRatio).toBeGreaterThan(0.85)

    const bad = auditPacing(20_000, [
      { key: "a", text: "One", t: 500, ms: 2000, voiced: true },
      { key: "b", text: "Two", t: 9000, ms: 2000, voiced: true },
    ])
    expect(bad.maxGapMs).toBe(6500)
    expect(bad.gapsOverLimit).toHaveLength(1)
    expect(bad.issues.length).toBe(2)

    const leaks = auditScreenLeaks([
      { key: "intro", text: '- badge "LOCAL BETA"\n- link "http://127.0.0.1:5173/join/abc"' },
      { key: "check", text: '- text "Cell b4245424-a1dc-4f88-a76c-c3a2ee0cc054"' },
      { key: "clean", text: '- button "Save"' },
    ])
    expect(leaks.map((l) => l.kind)).toEqual(["dev-badge", "localhost-url", "raw-uuid"])
  })

  it("configures OpenRouter TTS payloads safely across MAI-Voice-2.1, open-weight, and Gemini models", () => {
    expect(defaultOpenRouterVoice(DEFAULT_OPENROUTER_MODEL)).toBe("en-US-Harper:MAI-Voice-2.1")
    expect(defaultOpenRouterVoice("hexgrad/kokoro-82m")).toBe("af_heart")
    expect(defaultOpenRouterVoice("canopylabs/orpheus-3b-0.1-ft")).toBe("tara")
    expect(defaultOpenRouterVoice("qwen/qwen3-tts-1.7b")).toBe("vivian")
    expect(defaultOpenRouterVoice("google/gemini-3.8-flash-tts")).toBe("Sulafat")

    expect(openRouterResponseFormat("hexgrad/kokoro-82m", undefined)).toBe("pcm")
    expect(openRouterResponseFormat("microsoft/mai-voice-2.1", undefined)).toBe("pcm")
    expect(openRouterResponseFormat("google/gemini-3.8-flash-tts", undefined)).toBe("wav")
    expect(openRouterResponseFormat("hexgrad/kokoro-82m", "mp3")).toBe("mp3")

    expect(openRouterSupportsInstructions("microsoft/mai-voice-2.1", undefined)).toBe(false)
    expect(openRouterSupportsInstructions("hexgrad/kokoro-82m", undefined)).toBe(false)
    expect(openRouterSupportsInstructions("canopylabs/orpheus-3b-0.1-ft", undefined)).toBe(false)
    expect(openRouterSupportsInstructions("google/gemini-3.8-flash-tts", undefined)).toBe(true)
    expect(openRouterSupportsInstructions("fish-audio/s2-pro", undefined)).toBe(true)
    expect(openRouterSupportsInstructions("hexgrad/kokoro-82m", "true")).toBe(true)

    expect(
      openRouterPayload("Open Export.", {
        model: "microsoft/mai-voice-2.1",
        voice: "en-US-Harper:MAI-Voice-2.1",
        format: "pcm",
      }),
    ).toEqual({
      model: "microsoft/mai-voice-2.1",
      input: "Open Export.",
      voice: "en-US-Harper:MAI-Voice-2.1",
      response_format: "pcm",
    })

    expect(
      openRouterPayload("Open Export.", {
        model: "google/gemini-3.8-flash-tts",
        voice: "Sulafat",
        format: "wav",
        instructions: "Warm and natural.",
        speed: 1.05,
      }),
    ).toEqual({
      model: "google/gemini-3.8-flash-tts",
      input: "Open Export.",
      voice: "Sulafat",
      response_format: "wav",
      instructions: "Warm and natural.",
      speed: 1.05,
    })
  })

  it("selects OpenRouter MAI-Voice-2.1 Harper by default and maps Aquilla to phonetic Akwilla", () => {
    const orDefault = speaker({ OPENROUTER_API_KEY: "sk-or-test" })
    expect(orDefault).toMatchObject({
      model: "microsoft/mai-voice-2.1",
      voice: "openrouter:en-US-Harper:MAI-Voice-2.1",
      style: `tempo=${DEFAULT_SPEECH_TEMPO}`,
      extension: "wav",
      sayAs: { Aquilla: "Akwilla" },
    })
    expect(spokenText("Export USFM or DOCX from Paratext into Aquilla.", orDefault!.sayAs)).toBe(
      "Export USFM or DOCX from Paratext into Akwilla.",
    )

    const orGemini = speaker({
      OPENROUTER_API_KEY: "sk-or-test",
      TUTORIAL_OPENROUTER_MODEL: "google/gemini-3.8-flash-tts",
      TUTORIAL_TTS_STYLE: "Warm teammate.",
      TUTORIAL_SPEECH_TEMPO: "1",
    })
    expect(orGemini).toMatchObject({
      model: "google/gemini-3.8-flash-tts",
      voice: "openrouter:Sulafat",
      style: "Warm teammate.",
    })
    expect(spokenText("Welcome to Aquilla.", orGemini!.sayAs)).toBe("Welcome to uh-KWIL-uh.")

    expect(resolveSpeechTempo(undefined)).toBe(DEFAULT_SPEECH_TEMPO)
    expect(resolveSpeechTempo("0.85")).toBe(0.85)
    expect(() => resolveSpeechTempo("0.2")).toThrow()

    const forcedGemini = speaker({
      OPENROUTER_API_KEY: "sk-or-test",
      GEMINI_API_KEY: "goog-test",
      TUTORIAL_TTS_PROVIDER: "gemini",
    })
    expect(forcedGemini?.voice).toBe("gemini:Sulafat")

    expect(speaker({})).toBeNull()
  })

  it("detects unusually long TTS takes and post-pause trailing hallucination artifacts", () => {
    expect(maxReasonableSpeechMs("Here's how to translate a verse.")).toBeLessThan(3390)
    expect(maxReasonableSpeechMs("Here's how to translate a verse.")).toBeGreaterThan(1800)
    expect(maxReasonableSpeechMs("Here's how to translate a verse.", 0.9)).toBeGreaterThan(
      maxReasonableSpeechMs("Here's how to translate a verse.", 1),
    )

    const sampleStderr =
      "[silencedetect @ 0x1] silence_start: 1.55\n[silencedetect @ 0x1] silence_end: 2.35 | silence_duration: 0.80\n"
    const spans = parseSilences(sampleStderr)
    expect(spans).toEqual([{ start: 1.55, end: 2.35, duration: 0.8 }])
    expect(hasTrailingArtifact(spans, 3.1)).toBe(true)
    expect(hasTrailingArtifact(spans, 5.2)).toBe(false)
    expect(hasTrailingArtifact([{ start: 1.55, end: 1.85, duration: 0.3 }], 2.4)).toBe(false)
  })
})
