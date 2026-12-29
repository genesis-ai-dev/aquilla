/**
 * Tactile UI click sound effect for tutorial videos.
 *
 * Synthesizes a subtle, warm, modern trackpad/mouse micro-click (26 ms, 48 kHz
 * 16-bit mono WAV) with zero binary assets in git. Override with
 * TUTORIAL_CLICK_SFX=/path/to/sound.wav or disable with TUTORIAL_CLICK_SFX=off.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { pcmToWav } from "./voice"

export const CLICK_SFX_VERSION = "v2"
export const CLICK_SAMPLE_RATE = 48_000
export const CLICK_DURATION_MS = 38

/**
 * Generates a crisp, tactile UI mouse click as a 48 kHz 16-bit mono WAV buffer.
 *
 * Two-phase switch impulse so it reads clearly over narration without harshness:
 *  - Press transient at 0 ms: warm body (1.15 kHz) + crisp snap (3.1 kHz) + air click (5.2 kHz)
 *  - Subtle switch release at 14 ms: softer damped tick (2.1 kHz)
 * Peak-normalized near -1 dBFS so `CLICK_SFX_VOLUME_DB` in compose.ts sets exact level.
 */
export function generateClickWav(): Buffer {
  const sampleCount = Math.round((CLICK_SAMPLE_RATE * CLICK_DURATION_MS) / 1000)
  const pcm = Buffer.alloc(sampleCount * 2)
  const attackSec = 0.0005
  const releaseStart = sampleCount - Math.round(CLICK_SAMPLE_RATE * 0.004)
  const raw = new Float64Array(sampleCount)
  let maxAbs = 0

  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / CLICK_SAMPLE_RATE
    const attack = t < attackSec ? Math.sin((t / attackSec) * (Math.PI / 2)) : 1
    const release = i >= releaseStart ? Math.cos(((i - releaseStart) / (sampleCount - releaseStart)) * (Math.PI / 2)) : 1

    const body = 0.58 * Math.sin(2 * Math.PI * 1150 * t) * Math.exp(-t / 0.0065)
    const snap = 0.48 * Math.sin(2 * Math.PI * 3100 * t) * Math.exp(-t / 0.0028)
    const tick = 0.28 * Math.sin(2 * Math.PI * 5200 * t) * Math.exp(-t / 0.0014)

    const t2 = t - 0.014
    const releaseTick =
      t2 > 0
        ? (0.22 * Math.sin(2 * Math.PI * 2100 * t2) * Math.exp(-t2 / 0.003) +
            0.12 * Math.sin(2 * Math.PI * 4100 * t2) * Math.exp(-t2 / 0.0014)) *
          Math.min(1, t2 / 0.0005)
        : 0

    const val = (body + snap + tick + releaseTick) * attack * release
    raw[i] = val
    maxAbs = Math.max(maxAbs, Math.abs(val))
  }

  const gain = maxAbs > 0 ? 0.88 / maxAbs : 1
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = Math.max(-0.95, Math.min(0.95, raw[i] * gain))
    pcm.writeInt16LE(Math.round(sample * 32767), i * 2)
  }

  return pcmToWav(pcm, CLICK_SAMPLE_RATE)
}

/**
 * Ensures the click SFX file exists in `workDir` and returns its path, or null
 * when disabled via TUTORIAL_CLICK_SFX=off.
 */
export function ensureClickSfx(workDir: string, envValue = process.env.TUTORIAL_CLICK_SFX): string | null {
  const override = envValue?.trim()
  if (override) {
    if (["off", "false", "none", "0"].includes(override.toLowerCase())) return null
    if (!existsSync(override)) throw new Error(`TUTORIAL_CLICK_SFX not found: ${override}`)
    return override
  }
  mkdirSync(workDir, { recursive: true })
  const file = path.join(workDir, `click-${CLICK_SFX_VERSION}.wav`)
  if (!existsSync(file)) writeFileSync(file, generateClickWav())
  return file
}
