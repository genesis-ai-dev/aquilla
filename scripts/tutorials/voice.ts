/**
 * Says each tutorial line once and keeps it. A line's recording is named by
 * its words, so only a changed line is said again, and the take holds each
 * line for exactly as long as its recording lasts
 * (e2e/recordings/tutorials/tutorial.ts reads voice.json).
 *
 * Three providers can say them (override order with TUTORIAL_TTS_PROVIDER):
 * 1. OpenRouter (`OPENROUTER_API_KEY`): OpenAI-compatible `/api/v1/audio/speech`
 *    defaulting to Microsoft MAI-Voice-2.1 (`microsoft/mai-voice-2.1`, voice
 *    `en-US-Harper:MAI-Voice-2.1`) in uncompressed PCM (trimmed to clean WAV).
 *    Also supports ElevenLabs, Mistral Voxtral TTS 3, Deepgram Flux, Kokoro,
 *    Qwen3 TTS, and Gemini behind one API key. Configured with
 *    TUTORIAL_OPENROUTER_MODEL (or TUTORIAL_TTS_MODEL), TUTORIAL_OPENROUTER_VOICE
 *    (or TUTORIAL_TTS_VOICE), TUTORIAL_OPENROUTER_FORMAT, TUTORIAL_TTS_STYLE,
 *    and TUTORIAL_OPENROUTER_SPEED.
 * 2. Gemini (`GEMINI_API_KEY`): direct Gemini TTS (`gemini-3.8-flash-tts`,
 *    "Sulafat") steered with a warm conversational style prompt.
 * 3. ElevenLabs (`ELEVENLABS_API_KEY` + `ELEVENLABS_VOICE_ID`): passes adjacent
 *    lines via `previous_text` / `next_text` for smooth prosody.
 * With none configured, nothing is said: videos are filmed at reading speed
 * with captions only, marked `voiced: false` in videos.json.
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { hashText } from "../../e2e/recordings/tutorials/look"
import type { TutorialDef } from "../../e2e/recordings/tutorials/catalog"
import { mediaMs } from "./compose"

export const DEFAULT_TTS_STYLE =
  "Speak in a warm, clear, unhurried conversational tone, like a friendly teammate showing someone around an app over their shoulder. Enunciate clearly at a calm, ESL-friendly pace with natural phrasing and gentle warmth, never robotic, rushed, or announcer-like."

/**
 * Gentle, pitch-preserving playback tempo applied during WAV post-processing
 * (ffmpeg `atempo`). Default 0.90 brings MAI-Voice-2.1 from ~165 WPM down to
 * ~145 WPM (and ~130 WPM with inter-line breath pauses) for ESL clarity while
 * staying completely natural for native speakers. Override with TUTORIAL_SPEECH_TEMPO.
 */
export const DEFAULT_SPEECH_TEMPO = 0.9

export function resolveSpeechTempo(raw = process.env.TUTORIAL_SPEECH_TEMPO): number {
  if (!raw?.trim()) return DEFAULT_SPEECH_TEMPO
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0.5 || value > 2.0) {
    throw new Error(`Invalid TUTORIAL_SPEECH_TEMPO "${raw}" (expected a number between 0.5 and 2.0)`)
  }
  return value
}

export interface SpeechContext {
  previousText?: string
  nextText?: string
}

interface Speaker {
  /** Kept in voice.json: another voice, model, or style says every line again. */
  voice: string
  model: string
  style: string
  extension: "mp3" | "wav"
  /** Pronunciation respelling table sent to the voice (captions keep original text). */
  sayAs: Readonly<Record<string, string>>
  /** Say one line into `file`. */
  say(text: string, file: string, context?: SpeechContext): Promise<void>
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Resolves the vocal style direction from TUTORIAL_TTS_STYLE ("none" disables it). */
export function resolveTtsStyle(envValue = process.env.TUTORIAL_TTS_STYLE): string {
  if (envValue === undefined) return DEFAULT_TTS_STYLE
  const trimmed = envValue.trim()
  if (trimmed === "" || trimmed.toLowerCase() === "none" || trimmed.toLowerCase() === "off") return ""
  return trimmed
}

/** Formats the Gemini TTS prompt with style direction so delivery sounds natural. */
export function geminiPrompt(spoken: string, style: string): string {
  const cleanStyle = style.trim()
  if (!cleanStyle) return spoken
  return `${cleanStyle}\n\nSay the following line naturally:\n"${spoken}"`
}

/** 16-bit mono PCM, as Gemini returns speech, with a WAV header in front. */
export function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
  const head = Buffer.alloc(44)
  head.write("RIFF", 0)
  head.writeUInt32LE(36 + pcm.length, 4)
  head.write("WAVEfmt ", 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // mono
  head.writeUInt32LE(sampleRate, 24)
  head.writeUInt32LE(sampleRate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write("data", 36)
  head.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([head, pcm])
}

/**
 * What Gemini sends as speech, as a WAV holding the sound and nothing else.
 *
 * It is not always the raw PCM its `audio/L16` label promises: a reply can be
 * a whole WAV file, with a C2PA (content credentials) chunk after the sound.
 * Wrapped in a second header, that file's own header plays as a click before
 * every line and its C2PA chunk as a crackle after it.
 */
export function speechToWav(bytes: Buffer, labelledRate: number): Buffer {
  if (bytes.subarray(0, 4).toString("latin1") !== "RIFF") return pcmToWav(bytes, labelledRate)
  let rate = labelledRate
  let pcm: Buffer | null = null
  for (let at = 12; at + 8 <= bytes.length; ) {
    const id = bytes.subarray(at, at + 4).toString("latin1")
    const size = bytes.readUInt32LE(at + 4)
    const body = bytes.subarray(at + 8, at + 8 + size)
    if (id === "fmt ") {
      if (body.readUInt16LE(0) !== 1 || body.readUInt16LE(2) !== 1 || body.readUInt16LE(14) !== 16) {
        throw new Error("Gemini sent a WAV that is not 16-bit mono PCM; speechToWav needs to learn it")
      }
      rate = body.readUInt32LE(4)
    }
    if (id === "data") pcm = body
    at += 8 + size + (size % 2)
  }
  if (!pcm) throw new Error("Gemini sent a WAV with no sound in it")
  return pcmToWav(pcm, rate)
}

/** Upper bound for normal speech length; longer takes usually contain a hallucinated tail. */
export function maxReasonableSpeechMs(text: string, tempo = 1): number {
  const safeTempo = Number.isFinite(tempo) && tempo > 0 ? tempo : 1
  return Math.round(Math.max(2400, text.length * 80 + 500) / safeTempo)
}

export interface SilenceSpan {
  start: number
  end: number
  duration: number
}

/** Parses ffmpeg `silencedetect` stderr into silence spans (seconds). */
export function parseSilences(stderr: string): SilenceSpan[] {
  const spans: SilenceSpan[] = []
  let start: number | null = null
  for (const line of stderr.split("\n")) {
    const s = /silence_start:\s*([0-9.]+)/.exec(line)
    if (s) start = Number(s[1])
    const e = /silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/.exec(line)
    if (e && start !== null) {
      spans.push({ start, end: Number(e[1]), duration: Number(e[2]) })
      start = null
    }
  }
  return spans
}

/** Flags a long internal pause followed by a brief trailing burst (classic TTS breath/laugh artifact). */
export function hasTrailingArtifact(spans: readonly SilenceSpan[], totalSec: number): boolean {
  return spans.some((span) => span.start > 0.35 && span.duration >= 0.45 && totalSec - span.end > 0.05 && totalSec - span.end <= 1.25)
}

/** Checks a trimmed WAV for TTS tail hallucinations so we can automatically retry. */
function detectSpeechDefect(file: string, text: string, tempo = 1): string | null {
  const durMs = mediaMs(file)
  const maxMs = maxReasonableSpeechMs(text, tempo)
  if (durMs > maxMs) {
    return `unusually long take (${(durMs / 1000).toFixed(2)}s > ${(maxMs / 1000).toFixed(2)}s expected)`
  }
  const probe = spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-af", "silencedetect=noise=-38dB:d=0.45", "-f", "null", "-"], {
    encoding: "utf8",
  })
  if (hasTrailingArtifact(parseSilences(probe.stderr ?? ""), durMs / 1000)) {
    return "trailing audio artifact after a long pause"
  }
  return null
}
/** Trims leading/trailing silence, optionally adjusts speech tempo, and writes a clean WAV with soft fade edges. */
function trimSilenceToWav(raw: string, file: string, text: string, tempo = 1): void {
  // TTS providers often leave quiet (or MP3 padding) before and after speech.
  // Left in, each line starts late and the take holds longer than the words
  // last. A short fade at each cut prevents clicks at the edit boundary.
  const trim = (keep: string, fade: string): string =>
    `silenceremove=start_periods=1:start_threshold=-45dB:start_silence=${keep},afade=t=in:d=${fade}`
  const tempoFilter = Math.abs(tempo - 1) > 0.005 ? `,atempo=${tempo.toFixed(3)}` : ""
  const run = spawnSync(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-i", raw, "-af", `${trim("0.04", "0.008")},areverse,${trim("0.10", "0.025")},areverse${tempoFilter}`, file],
    { encoding: "utf8" },
  )
  rmSync(raw, { force: true })
  if (run.status !== 0) throw new Error(`Could not trim the quiet off "${text}": ${run.stderr}`)
}

function gemini(key: string, env = process.env): Speaker {
  const model = env.TUTORIAL_TTS_MODEL ?? "gemini-3.8-flash-tts"
  const voice = env.TUTORIAL_TTS_VOICE ?? "Sulafat"
  const rawStyle = resolveTtsStyle(env.TUTORIAL_TTS_STYLE)
  const tempo = resolveSpeechTempo(env.TUTORIAL_SPEECH_TEMPO)
  const styleParts = [rawStyle, Math.abs(tempo - 1) > 0.005 ? `tempo=${tempo}` : undefined].filter(Boolean)
  const style = styleParts.join(" | ")
  return {
    voice: `gemini:${voice}`,
    model,
    style,
    extension: "wav",
    sayAs: SAY_AS,
    async say(text, file) {
      const prompt = geminiPrompt(text, rawStyle)
      // A key without billing gets a few requests a minute and a small number
      // a day; a 429 is waited out six times before the line is given up.
      for (let attempt = 1; ; attempt += 1) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST",
          headers: { "x-goog-api-key": key, "content-type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
            },
          }),
        })
        if (res.status === 429 && attempt < 6) {
          console.warn(`[tutorials] Gemini's rate limit; waiting 65 s (try ${attempt} of 6). A key with billing on has no such wait.`)
          await pause(65_000)
          continue
        }
        if (!res.ok) throw new Error(`Gemini refused "${text}" (${res.status}): ${(await res.text()).slice(0, 600)}`)
        const reply = (await res.json()) as {
          candidates?: { content?: { parts?: { inlineData?: { data: string; mimeType?: string } }[] } }[]
        }
        const audio = reply.candidates?.[0]?.content?.parts?.[0]?.inlineData
        if (!audio) throw new Error(`Gemini sent no audio for "${text}"`)
        const rate = Number(/rate=(\d+)/.exec(audio.mimeType ?? "")?.[1] ?? 24000)
        const raw = `${file}.raw.wav`
        writeFileSync(raw, speechToWav(Buffer.from(audio.data, "base64"), rate))
        trimSilenceToWav(raw, file, text, tempo)
        return
      }
    },
  }
}

export const DEFAULT_OPENROUTER_MODEL = "microsoft/mai-voice-2.1"
export const OPENROUTER_SPEECH_URL = "https://openrouter.ai/api/v1/audio/speech"

/**
 * Pronunciation overrides for non-Gemini OpenRouter TTS models (MAI-Voice-2.1,
 * Eleven v4, Voxtral TTS 3, etc.). Hyphenated Gemini-style respellings
 * (`uh-KWIL-uh`, `PAIR-uh-text`) make neural voices stutter, whereas plain
 * phonetic `Akwilla` yields crisp biblical `/əˈkwɪl.ə/` (Acts 18) while
 * captions keep `"Aquilla"`.
 */
export const OPENROUTER_SAY_AS: Readonly<Record<string, string>> = {
  Aquilla: "Akwilla",
}

const OPENROUTER_DEFAULT_VOICES: ReadonlyArray<[RegExp, string]> = [
  [/^microsoft\/mai-voice-2\.1-flash/i, "en-US-Harper:MAI-Voice-2.1-Flash"],
  [/^microsoft\/mai-voice-2\.1/i, "en-US-Harper:MAI-Voice-2.1"],
  [/^elevenlabs\//i, "sarah"],
  [/^mistralai\/voxtral/i, "en_paul_neutral"],
  [/^deepgram\/flux-tts/i, "flux-claire-en"],
  [/^hexgrad\/kokoro/i, "af_heart"],
  [/^canopylabs\/orpheus/i, "tara"],
  [/^sesame\/csm/i, "conversational_a"],
  [/^qwen\/qwen3-tts/i, "vivian"],
  [/^google\/gemini/i, "Sulafat"],
]

/** Default voice for an OpenRouter TTS model when TUTORIAL_OPENROUTER_VOICE is unset. */
export function defaultOpenRouterVoice(model: string): string | undefined {
  for (const [pattern, voice] of OPENROUTER_DEFAULT_VOICES) {
    if (pattern.test(model)) return voice
  }
  return undefined
}

/**
 * Audio format requested from OpenRouter `/api/v1/audio/speech` (trimmed to WAV locally).
 * Defaults to uncompressed `pcm` across all models so we avoid low-bitrate MP3 artifacts;
 * `wav` and `mp3` remain available via `TUTORIAL_OPENROUTER_FORMAT`.
 */
export function openRouterResponseFormat(
  model: string,
  override = process.env.TUTORIAL_OPENROUTER_FORMAT,
): "pcm" | "wav" | "mp3" {
  const clean = override?.trim().toLowerCase()
  if (clean === "pcm" || clean === "wav" || clean === "mp3") return clean
  return /^google\/gemini/i.test(model) ? "wav" : "pcm"
}

/** Whether an OpenRouter TTS model accepts the `instructions` delivery-style parameter. */
export function openRouterSupportsInstructions(model: string, forceEnv = process.env.TUTORIAL_OPENROUTER_INSTRUCTIONS): boolean {
  if (forceEnv !== undefined) {
    const clean = forceEnv.trim().toLowerCase()
    if (clean === "1" || clean === "true" || clean === "yes") return true
    if (clean === "0" || clean === "false" || clean === "no") return false
  }
  return /^(google\/gemini|fish-audio\/|openai\/)/i.test(model)
}

export interface OpenRouterSpeechOptions {
  model: string
  voice?: string
  format: "pcm" | "wav" | "mp3"
  instructions?: string
  speed?: number
}

export function openRouterPayload(text: string, options: OpenRouterSpeechOptions): Record<string, unknown> {
  return {
    model: options.model,
    input: text,
    response_format: options.format,
    ...(options.voice ? { voice: options.voice } : {}),
    ...(options.instructions ? { instructions: options.instructions } : {}),
    ...(options.speed !== undefined ? { speed: options.speed } : {}),
  }
}

function parseOptionalSpeed(raw = process.env.TUTORIAL_OPENROUTER_SPEED): number | undefined {
  if (!raw?.trim()) return undefined
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid TUTORIAL_OPENROUTER_SPEED "${raw}" (expected a positive number)`)
  }
  return value
}

function openRouter(key: string, env = process.env): Speaker {
  const fallbackModel = env.TUTORIAL_TTS_MODEL?.includes("/") ? env.TUTORIAL_TTS_MODEL : undefined
  const model = env.TUTORIAL_OPENROUTER_MODEL?.trim() || fallbackModel || DEFAULT_OPENROUTER_MODEL
  const voice = env.TUTORIAL_OPENROUTER_VOICE?.trim() || env.TUTORIAL_TTS_VOICE?.trim() || defaultOpenRouterVoice(model)
  const format = openRouterResponseFormat(model, env.TUTORIAL_OPENROUTER_FORMAT)
  const speed = parseOptionalSpeed(env.TUTORIAL_OPENROUTER_SPEED)
  const tempo = resolveSpeechTempo(env.TUTORIAL_SPEECH_TEMPO)
  const rawStyle = resolveTtsStyle(env.TUTORIAL_TTS_STYLE)
  const instructions = openRouterSupportsInstructions(model, env.TUTORIAL_OPENROUTER_INSTRUCTIONS) && rawStyle ? rawStyle : undefined
  const styleParts = [
    instructions,
    speed !== undefined ? `speed=${speed}` : undefined,
    Math.abs(tempo - 1) > 0.005 ? `tempo=${tempo}` : undefined,
  ].filter(Boolean)
  const style = styleParts.join(" | ")

  return {
    voice: `openrouter:${voice ?? "default"}`,
    model,
    style,
    extension: "wav",
    sayAs: /^google\/gemini/i.test(model) ? SAY_AS : OPENROUTER_SAY_AS,
    async say(text, file) {
      const payload = openRouterPayload(text, { model, voice, format, instructions, speed })
      const retryDelaysMs = [2_000, 5_000, 10_000]
      const maxQualityTries = 3
      for (let qualityTry = 1; qualityTry <= maxQualityTries; qualityTry += 1) {
        for (let attempt = 0; ; attempt += 1) {
          const res = await fetch(OPENROUTER_SPEECH_URL, {
            method: "POST",
            headers: {
              authorization: `Bearer ${key}`,
              "content-type": "application/json",
              "http-referer": "https://help.aquilla.app",
              "x-title": "Aquilla Tutorial Videos",
            },
            body: JSON.stringify(payload),
          })
          if ((res.status === 429 || res.status >= 500) && attempt < retryDelaysMs.length) {
            const waitMs = retryDelaysMs[attempt]
            console.warn(`[tutorials] OpenRouter returned ${res.status}; retrying in ${waitMs / 1000}s (try ${attempt + 1} of ${retryDelaysMs.length}).`)
            await pause(waitMs)
            continue
          }
          if (!res.ok) {
            throw new Error(`OpenRouter (${model}) refused "${text}" (${res.status}): ${(await res.text()).slice(0, 600)}`)
          }
          const bytes = Buffer.from(await res.arrayBuffer())
          if (bytes.length === 0) throw new Error(`OpenRouter (${model}) sent empty audio for "${text}"`)
          const contentType = res.headers.get("content-type") ?? ""
          const rate = Number(/rate=(\d+)/i.exec(contentType)?.[1] ?? 24000)
          const rawExt = format === "mp3" ? "mp3" : "wav"
          const raw = `${file}.raw.${rawExt}`
          writeFileSync(raw, format === "mp3" ? bytes : speechToWav(bytes, rate))
          trimSilenceToWav(raw, file, text, tempo)
          break
        }
        const defect = detectSpeechDefect(file, text, tempo)
        if (!defect || qualityTry === maxQualityTries) {
          if (defect) console.warn(`[tutorials] keeping take for "${text}" after ${maxQualityTries} tries (${defect})`)
          return
        }
        console.warn(`[tutorials] retrying "${text}" (try ${qualityTry} of ${maxQualityTries}): ${defect}`)
      }
    },
  }
}

export const ELEVENLABS_VOICE_SETTINGS = {
  stability: 0.45,
  similarity_boost: 0.78,
  style: 0.25,
  use_speaker_boost: true,
} as const

export function elevenLabsPayload(text: string, model: string, context?: SpeechContext): Record<string, unknown> {
  return {
    text,
    model_id: model,
    voice_settings: ELEVENLABS_VOICE_SETTINGS,
    ...(context?.previousText ? { previous_text: context.previousText } : {}),
    ...(context?.nextText ? { next_text: context.nextText } : {}),
  }
}

function elevenLabs(key: string, voice: string): Speaker {
  const model = process.env.TUTORIAL_ELEVENLABS_MODEL ?? "eleven_multilingual_v2"
  return {
    voice: `elevenlabs:${voice}`,
    model,
    style: "elevenlabs:conversational-v1",
    extension: "mp3",
    sayAs: SAY_AS,
    async say(text, file, context) {
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}`, {
        method: "POST",
        headers: { "xi-api-key": key, "content-type": "application/json" },
        body: JSON.stringify(elevenLabsPayload(text, model, context)),
      })
      if (!res.ok) throw new Error(`ElevenLabs refused "${text}" (${res.status}): ${await res.text()}`)
      writeFileSync(file, Buffer.from(await res.arrayBuffer()))
    },
  }
}

export function speaker(env = process.env): Speaker | null {
  const { OPENROUTER_API_KEY, GEMINI_API_KEY, ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID } = env
  const forced = env.TUTORIAL_TTS_PROVIDER?.trim().toLowerCase()
  if (forced === "openrouter") {
    if (!OPENROUTER_API_KEY) throw new Error("TUTORIAL_TTS_PROVIDER=openrouter requires OPENROUTER_API_KEY")
    return openRouter(OPENROUTER_API_KEY, env)
  }
  if (forced === "gemini") {
    if (!GEMINI_API_KEY) throw new Error("TUTORIAL_TTS_PROVIDER=gemini requires GEMINI_API_KEY")
    return gemini(GEMINI_API_KEY, env)
  }
  if (forced === "elevenlabs") {
    if (!ELEVENLABS_API_KEY || !ELEVENLABS_VOICE_ID) {
      throw new Error("TUTORIAL_TTS_PROVIDER=elevenlabs requires ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID")
    }
    return elevenLabs(ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID)
  }
  if (forced) {
    throw new Error(`Unknown TUTORIAL_TTS_PROVIDER "${forced}" (expected openrouter, gemini, or elevenlabs)`)
  }
  if (OPENROUTER_API_KEY) return openRouter(OPENROUTER_API_KEY, env)
  if (GEMINI_API_KEY) return gemini(GEMINI_API_KEY, env)
  if (ELEVENLABS_API_KEY && ELEVENLABS_VOICE_ID) return elevenLabs(ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID)
  return null
}

/**
 * Words the voice says wrong, and how to say them. The caption keeps the word
 * as written; only what is sent to the voice changes.
 */
export const SAY_AS: Readonly<Record<string, string>> = {
  Aquilla: "uh-KWIL-uh",
  USFM: "U.S.F.M.",
  DOCX: "D.O.C.X.",
  Paratext: "PAIR-uh-text",
}

/** `text` as the voice is sent it: each whole word in `table` respelled. */
export function spokenText(text: string, table: Readonly<Record<string, string>> = SAY_AS): string {
  return text.replace(/[\p{L}\p{N}_]+/gu, (word) => (Object.hasOwn(table, word) ? table[word] : word))
}

export interface VoiceIndex {
  /** The voice, model, and style the lines were said with: changing any says them all again. */
  voice: string
  model: string
  style?: string
  lines: Record<string, { file: string; durationMs: number; text: string; /** What was sent to the voice, when it differed from `text`. */ spoken?: string }>
}

export function readVoiceIndex(dir: string): VoiceIndex | null {
  const file = path.join(dir, "voice.json")
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf-8")) as VoiceIndex) : null
}

/** Every line of the given tutorials that the index does not hold yet, or holds said another way. */
export function unsaidLines(
  tutorials: readonly TutorialDef[],
  index: VoiceIndex | null,
  table: Readonly<Record<string, string>> = SAY_AS,
): string[] {
  const texts = new Set(tutorials.flatMap((tutorial) => Object.values(tutorial.lines)))
  return [...texts].filter((text) => {
    const entry = index?.lines[hashText(text)]
    return !entry || (entry.spoken ?? entry.text) !== spokenText(text, table)
  })
}

/** Builds surrounding line context for each unique line so prosody flows across adjacent beats. */
export function lineContexts(
  tutorials: readonly TutorialDef[],
  table: Readonly<Record<string, string>> = SAY_AS,
): Map<string, SpeechContext> {
  const contexts = new Map<string, SpeechContext>()
  for (const tutorial of tutorials) {
    const ordered = Object.values(tutorial.lines)
    for (let i = 0; i < ordered.length; i += 1) {
      const text = ordered[i]
      if (contexts.has(text)) continue
      const previousText = i > 0 ? spokenText(ordered[i - 1], table) : undefined
      const nextText = i + 1 < ordered.length ? spokenText(ordered[i + 1], table) : undefined
      contexts.set(text, { previousText, nextText })
    }
  }
  return contexts
}

export interface VoiceResult {
  said: number
  kept: number
  /** Why nothing was said, when nothing could be. */
  skipped?: string
}

export async function makeVoice(tutorials: readonly TutorialDef[], dir: string): Promise<VoiceResult> {
  const by = speaker()
  if (!by) {
    return {
      said: 0,
      kept: 0,
      skipped: "neither OPENROUTER_API_KEY, GEMINI_API_KEY, nor ELEVENLABS_API_KEY with ELEVENLABS_VOICE_ID is set",
    }
  }
  mkdirSync(dir, { recursive: true })
  const before = readVoiceIndex(dir)
  const sameConfig =
    before &&
    before.voice === by.voice &&
    before.model === by.model &&
    (before.style ?? "") === by.style
  const index: VoiceIndex = sameConfig
    ? before
    : { voice: by.voice, model: by.model, style: by.style, lines: {} }
  const todo = unsaidLines(tutorials, index, by.sayAs)
  const contexts = lineContexts(tutorials, by.sayAs)
  const kept = Object.keys(index.lines).length - todo.filter((text) => index.lines[hashText(text)]).length
  const save = (): void => writeFileSync(path.join(dir, "voice.json"), JSON.stringify(index, null, 2))

  for (const text of todo) {
    const file = `${hashText(text)}.${by.extension}`
    const spoken = spokenText(text, by.sayAs)
    try {
      await by.say(spoken, path.join(dir, file), contexts.get(text))
    } catch (error) {
      // What was said so far is kept; the next run says the rest.
      save()
      throw error
    }
    index.lines[hashText(text)] = { file, durationMs: mediaMs(path.join(dir, file)), text, spoken }
    save()
  }
  save()
  return { said: todo.length, kept }
}
