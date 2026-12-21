// AQU-2664: how loud a take plays — ONE rule, read by the playback mixer
// (mixer.ts `clipLevelOf`) and by every export (export/clip-level.ts), so the
// app and the files it writes can never disagree.
//
// THE STAGES, in order (Sam, Nov 19: "I do not want normalization to override
// volume automation"; evening out works like Logic's region gain):
//
//     recording
//       → evening-out correction      (its own stage, from its own field)
//       → the take's own volume       (AQU-2668: its volume LINE,
//         and fades                    volume-line.ts; no points = gain_db)
//       → track volume → main volume  (the mixer's track and master nodes)
//       → peak guard                  (the mixer's limiter; export/as-heard's)
//
// The correction depends on the RECORDING AND THE TARGET ALONE:
//
//     correction = target − measured loudness,
//                  a raise at most +12 dB, a cut at most −20 dB,
//                  and a raise only as far as the recording's true peak
//                  stays under −1 dBTP.
//
// So a person's volume reads relative to the evened level — 0 dB means "as
// evened" — and evening out (running, re-running, clearing) only ever replaces
// its own stored target, never gain_db, the fades or a track's volume. Any
// later automation also sits after it. The peak guard at the end of the chain
// holds the SUM of every stage under full scale.
//
// WHY THESE LIMITS.
// - +12 dB raise: the audio brief's pick (§3.2), Sam's cap for the correction
//   alone — a near-silent take (room tone, a mis-cut sliver) is not raised
//   into a wall of hiss. −20 dB cut: a hot generated voice can always come
//   down. Turning down never distorts, so the cut needs no tighter limit.
// - −1 dBTP: the ceiling EBU R128, Apple Podcasts and AES use. The correction
//   raises a take "as far as it cleanly goes" and `held` says so (brief
//   decision 6), rather than leaning on the limiter.
// - Nothing happens until the take is measured (the fallback: unmeasured =
//   its own volume, exactly as before), and a take with nothing above the
//   −70 LUFS gate (silence) has nothing to even out.
//
// The correction is never stored as a number: the take stores its reading and
// the target it was evened to, and this computes the rest. So clearing is
// setting the target to null, and a take measured after it was evened out
// simply starts playing at the target.

import { SILENT_LUFS } from "./loudness"
import { lineAverageDb, lineDbAt, type GainPoint } from "./volume-line"

/** The level takes are evened out to unless the caller names another. */
export const DEFAULT_EVEN_TARGET_LUFS = -16
/** The most evening out raises a take. */
export const MAX_EVEN_RAISE_DB = 12
/** The most evening out turns a take down. */
export const MAX_EVEN_CUT_DB = 20
/** No take is raised by evening out past this true peak. */
export const PEAK_CEILING_DBTP = -1
/**
 * Sam, question 93: a mono file plays on both speakers, so it is heard about
 * 3 dB louder than one channel measures (BS.1770's dual mono). An export with
 * "Mono loudness: as a single-channel meter reads it" evens a mono take this
 * much hotter, so a single-channel meter reads the target. Playback never
 * does: only an export stamps `monoLoudness` (export/mono-loudness.ts).
 */
export const MONO_METER_OFFSET_DB = 10 * Math.log10(2)

/** The stored fields the rule reads (CodexCellAttachment / AudioAttachmentOut). */
export interface TakeGainFields {
  /** Its own volume, dB; null = as evened (or as recorded). */
  gainDb?: number | null
  /** Integrated loudness of the recording, LUFS (cell.audio.measure); null = not measured. */
  loudnessLufs?: number | null
  /** True peak of the recording, dBTP. */
  truePeakDb?: number | null
  /** The target it was evened out to, LUFS (cell.audio.even); null = not evened out. */
  evenTargetLufs?: number | null
  /** Question 93: set by an export only. "meter": a mono take evened so a
   *  single-channel meter reads the target (MONO_METER_OFFSET_DB hotter);
   *  absent or "heard": as heard, as playback always is. */
  monoLoudness?: "heard" | "meter" | null
  /** AQU-2668: its volume line, on the recording's clock; absent/empty = flat at `gainDb`. */
  gainPoints?: readonly GainPoint[] | null
  /** The kept part (for the line's average and the fades). */
  trimStartMs?: number | null
  trimEndMs?: number | null
  durationMs?: number | null
}

/** The fields the gain at a moment reads: the stages, and the fades. */
export interface TakeLineFields extends TakeGainFields {
  fadeInMs?: number | null
  fadeOutMs?: number | null
}

export type GainStage = { stage: "evenOut" | "ownVolume"; db: number }

export interface TakeGain {
  /** What the take's stages add up to, dB (before its fades and the track). */
  gainDb: number
  /** Its own volume, dB (stage 2): its flat volume, or (AQU-2668) its line's
   *  average over the kept part when it has a line. */
  ownDb: number
  /** AQU-2668: its volume line (stage 2), null = flat at `ownDb`. */
  line: readonly GainPoint[] | null
  /** The evening-out correction, dB (stage 1; 0 when not evened, not measured or silent). */
  correctionDb: number
  /** The take's stages in the order they apply. */
  stages: GainStage[]
  /** What evening out asked for before the limits (0 when not evened). */
  wantedDb: number
  /** Why the correction is less than asked: the +12/−20 range, or the peak. */
  held: "range" | "peak" | null
  /** Whether the take has a loudness reading. */
  measured: boolean
  /** Whether the take is evened out (it has a target). */
  evened: boolean
}

const num = (v: number | null | undefined): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)

/** Stage 1 alone: the evening-out correction, from the recording and the target. */
export function evenOutCorrection(att: TakeGainFields | null | undefined): { correctionDb: number; wantedDb: number; held: TakeGain["held"] } {
  const loudness = num(att?.loudnessLufs)
  const peak = num(att?.truePeakDb)
  const target = num(att?.evenTargetLufs)
  if (target == null || loudness == null || loudness <= SILENT_LUFS) return { correctionDb: 0, wantedDb: 0, held: null }
  // Question 93: an export read on a single-channel meter wants a mono take
  // 3 dB hotter. Re-check S3 (Sam): the +12 dB cap is about not raising hiss,
  // so it bounds the whole raise, the 3 dB included; the peak ceiling below
  // still holds the sum. A take either stops is `held`.
  const meter = att?.monoLoudness === "meter" ? MONO_METER_OFFSET_DB : 0
  const wantedDb = target - loudness + meter
  let correctionDb = Math.max(-MAX_EVEN_CUT_DB, Math.min(MAX_EVEN_RAISE_DB, wantedDb))
  let held: TakeGain["held"] = correctionDb !== wantedDb ? "range" : null
  if (correctionDb > 0) {
    // An unknown peak can't be raised safely.
    const room = peak == null ? 0 : Math.max(0, PEAK_CEILING_DBTP - peak)
    if (correctionDb > room) {
      correctionDb = room
      held = "peak"
    }
  }
  return { correctionDb, wantedDb, held }
}

/** The whole answer: the take's stages, what they add up to, and why. */
export function takeGain(att: TakeGainFields | null | undefined): TakeGain {
  const line = lineOf(att)
  const flat = num(att?.gainDb) ?? 0
  const ownDb = line ? lineAverageDb(line, ...keptSpanMs(att, line)) : flat
  const { correctionDb, wantedDb, held } = evenOutCorrection(att)
  return {
    gainDb: correctionDb + ownDb,
    ownDb,
    line,
    correctionDb,
    stages: [{ stage: "evenOut", db: correctionDb }, { stage: "ownVolume", db: ownDb }],
    wantedDb,
    held,
    measured: num(att?.loudnessLufs) != null,
    evened: num(att?.evenTargetLufs) != null,
  }
}

/** Question 129: how far below the target a take was left because it could
 *  not be RAISED all the way (the +12 dB cap, or its peaks), to 0.1 dB. 0 when
 *  it went all the way, or was held only coming down. The Station's quiet
 *  note and the run's toast both read it. */
export function raiseShortfallDb(g: Pick<TakeGain, "wantedDb" | "correctionDb">): number {
  return Math.max(0, Math.round((g.wantedDb - g.correctionDb) * 10) / 10)
}

/** What the take's stages add up to, dB: the number the mixer's take node
 *  and every export apply (then its fades, then the track and main). */
export function takeGainDb(att: TakeGainFields | null | undefined): number {
  return takeGain(att).gainDb
}

// ——— AQU-2668: the take's volume is a line ———————————————————————————————

/** The take's stored line, or null when it has none (flat at gain_db). */
export function lineOf(att: TakeGainFields | null | undefined): readonly GainPoint[] | null {
  const p = att?.gainPoints
  return Array.isArray(p) && p.length > 0 ? p : null
}

/** The kept part on the recording's clock, ms; its end unknown = the line's last point. */
function keptSpanMs(att: TakeGainFields | null | undefined, line: readonly GainPoint[]): [number, number] {
  const from = Math.max(0, num(att?.trimStartMs) ?? 0)
  const to = num(att?.trimEndMs) ?? num(att?.durationMs) ?? null
  if (to != null && to > from) return [from, to]
  return [Math.min(from, line[0].atMs), Math.max(from, line[line.length - 1].atMs)]
}

/**
 * The take's level at `ms` of its recording, dB, before its fades: the
 * evening-out correction, then its volume line (or its flat volume when it has
 * no line). The fades go on top (`takeGainAt`), then the track and main.
 */
export function takeLineDbAt(att: TakeGainFields | null | undefined, ms: number): number {
  return evenOutCorrection(att).correctionDb + lineDbAt(lineOf(att), ms, num(att?.gainDb) ?? 0)
}

/**
 * THE GAIN AT A MOMENT of the take (`ms` on its recording's clock), as a
 * multiplier: the correction plus the line, with the fades on top inside the
 * kept part. The one rule the mixer schedules, every export renders and the
 * Station draws.
 */
export function takeGainAt(att: TakeLineFields | null | undefined, ms: number): number {
  let g = Math.pow(10, takeLineDbAt(att, ms) / 20)
  const start = Math.max(0, num(att?.trimStartMs) ?? 0)
  const end = num(att?.trimEndMs) ?? num(att?.durationMs) ?? null
  const fin = num(att?.fadeInMs) ?? 0
  const fout = num(att?.fadeOutMs) ?? 0
  if (fin > 0 && ms < start + fin) g *= Math.max(0, Math.min(1, (ms - start) / fin))
  if (fout > 0 && end != null && ms > end - fout) g *= Math.max(0, Math.min(1, (end - ms) / fout))
  return g
}

/**
 * The take as ONE flat level, dB, correction included: its flat volume, or its
 * line's average over the kept part. What weak hardware plays when the line
 * can't be scheduled (Sam's standing rule: play, never fail).
 */
export function takeFlatDb(att: TakeGainFields | null | undefined): number {
  return takeGain(att).gainDb
}

/** The lowest a measured take's waveform is drawn (board 72's floor), so a
 *  very quiet take still shows its shape. */
const WAVE_FLOOR = 0.12

/**
 * AQU-2664 (board 72): how tall a clip's waveform is drawn, 0.12…1 of the
 * clip — "at the level it plays": the recording's true peak after evening out
 * and its own volume (the peaks are normalised so the loudest bin is 1, which
 * is that peak). A take with no reading draws full height, as before.
 */
export function waveLevelScale(att: TakeGainFields | null | undefined): number {
  const peak = num(att?.truePeakDb)
  if (peak == null || num(att?.loudnessLufs) == null) return 1
  const scale = Math.pow(10, (peak + takeGainDb(att)) / 20)
  return Math.max(WAVE_FLOOR, Math.min(1, scale))
}
