// AQU-2489 (Sam, Dec 16: "WAV formats looks horrible"): the Export window's
// Format is no longer one menu of eighteen spec lines. It is a Format menu
// (WAV, MP3, M4A) and, beside it, a small menu for each setting of that format
// that has more than one choice, as in Logic Pro's bounce window:
//   WAV  Bit depth · Sample rate · Channels
//   MP3  Channels · Quality (the bit rate) · Sample rate
//   M4A  Channels (and Sample rate, should a second one ever be offered)
//
// These menus only take a format id apart and put one back together. The id
// is what is stored, remembered and handed to the writers, exactly as before,
// so a choice saved under the one-menu control loads into these menus as it
// is. Only types come from the format module, so this stays out of its
// lazily loaded bundle.

import type { AudioFileFormat } from "./audio-format/formats"

export type AudioContainer = AudioFileFormat["container"]

/** One setting of a format that a person can choose. */
export type AudioFormatPart = "bitDepth" | "sampleRate" | "channels" | "bitrate"

/** A format on offer: its stored id and what it is. */
export interface FormatChoice {
  id: string
  format: AudioFileFormat
}

/** The Format menu's order. */
export const AUDIO_CONTAINERS: readonly AudioContainer[] = ["wav", "mp3", "m4a"]

/**
 * Each format's menus, in the order they show. An M4A's bit rate follows its
 * channels (96 kbit/s mono, 128 stereo) and is not a choice, so it is not a
 * menu. An MP3's Quality depends on its channels (64 or 96 mono, 128 or 192
 * stereo), so Channels comes before it.
 */
export const AUDIO_FORMAT_PARTS: Record<AudioContainer, readonly AudioFormatPart[]> = {
  wav: ["bitDepth", "sampleRate", "channels"],
  mp3: ["channels", "bitrate", "sampleRate"],
  m4a: ["channels", "sampleRate"],
}

/** A format's value for one setting, or undefined where it has none. */
export function partValue(format: AudioFileFormat, part: AudioFormatPart): number | undefined {
  switch (part) {
    case "bitDepth":
      return format.container === "wav" ? format.bitDepth : undefined
    case "bitrate":
      return format.container === "wav" ? undefined : format.bitrate
    case "sampleRate":
      return format.sampleRate
    case "channels":
      return format.channels
  }
}

/** The formats offered in the Format menu, in its order. */
export function offeredContainers(list: readonly FormatChoice[]): AudioContainer[] {
  return AUDIO_CONTAINERS.filter((c) => list.some((f) => f.format.container === c))
}

/**
 * The choices in one setting's menu for the chosen format: every value among
 * the formats of the same kind that agree with the chosen one on the menus
 * before it (so an MP3's Quality lists only the rates for its channels). In
 * the list's order, which puts each suggestion first.
 */
export function partChoices(list: readonly FormatChoice[], chosen: FormatChoice, part: AudioFormatPart): number[] {
  const parts = AUDIO_FORMAT_PARTS[chosen.format.container]
  const before = parts.slice(0, Math.max(0, parts.indexOf(part)))
  const values: number[] = []
  for (const f of list) {
    if (f.format.container !== chosen.format.container) continue
    if (before.some((p) => partValue(f.format, p) !== partValue(chosen.format, p))) continue
    const v = partValue(f.format, part)
    if (v !== undefined && !values.includes(v)) values.push(v)
  }
  return values
}

/** The menus to show for the chosen format: only those with a choice to make. */
export function shownParts(list: readonly FormatChoice[], chosen: FormatChoice): AudioFormatPart[] {
  return AUDIO_FORMAT_PARTS[chosen.format.container].filter((p) => partChoices(list, chosen, p).length > 1)
}

/** The first of the cheapest, so ties go to the list's order (its suggestions). */
function cheapest(candidates: readonly FormatChoice[], cost: (f: FormatChoice) => number): FormatChoice | undefined {
  let best: FormatChoice | undefined
  let bestCost = Infinity
  for (const f of candidates) {
    const c = cost(f)
    if (c < bestCost) {
      best = f
      bestCost = c
    }
  }
  return best
}

/**
 * The format id after one setting changes: the format of the same kind with
 * that value that keeps the most of the rest. A bit rate that no longer fits
 * snaps to the nearest one that does (MP3 96 kbit/s mono, made stereo, is
 * 128 kbit/s stereo; 192 stereo, made mono, is 96 mono).
 */
export function withPart(list: readonly FormatChoice[], chosen: FormatChoice, part: AudioFormatPart, value: number): string {
  const same = list.filter((f) => f.format.container === chosen.format.container && partValue(f.format, part) === value)
  const next = cheapest(same, (f) =>
    AUDIO_FORMAT_PARTS[chosen.format.container].reduce((sum, p) => {
      if (p === part) return sum
      const a = partValue(f.format, p)
      const b = partValue(chosen.format, p)
      if (a === b) return sum
      // A miss costs more than any distance, so a nearer bit rate is only a tie-break.
      return sum + 1_000_000 + (p === "bitrate" && a !== undefined && b !== undefined ? Math.abs(a - b) : 0)
    }, 0),
  )
  return next?.id ?? chosen.id
}

/**
 * The format id after the Format menu changes: the new kind keeps the sample
 * rate and the channels where it has them, and otherwise takes its own
 * suggestion (the first in the list), as does every other setting.
 */
export function withContainer(list: readonly FormatChoice[], chosen: FormatChoice, container: AudioContainer): string {
  if (container === chosen.format.container) return chosen.id
  const kind = list.filter((f) => f.format.container === container)
  const next = cheapest(kind, (f) =>
    (f.format.channels === chosen.format.channels ? 0 : 2) + (f.format.sampleRate === chosen.format.sampleRate ? 0 : 1),
  )
  return next?.id ?? chosen.id
}

/**
 * The format id after Channels changes, as withPart, except that an MP3 takes
 * back the Quality last chosen for those channels (`lastBitrate`, kept by the
 * control while it is open), so 64 kbit/s mono, made stereo and mono again, is
 * 64 again. Channels never chosen before snap to the nearest Quality.
 */
export function withChannels(
  list: readonly FormatChoice[],
  chosen: FormatChoice,
  channels: number,
  lastBitrate: ReadonlyMap<number, number>,
): string {
  const id = withPart(list, chosen, "channels", channels)
  const next = list.find((f) => f.id === id)
  const bitrate = lastBitrate.get(channels)
  if (!next || bitrate === undefined || !partChoices(list, next, "bitrate").includes(bitrate)) return id
  return withPart(list, next, "bitrate", bitrate)
}
