// AQU-2489 (Sam, Dec 16): the Format menu and its settings' menus take the
// stored format id apart and put it back together; the id itself is unchanged.
import { describe, expect, it } from "vitest"
import { AUDIO_FORMATS } from "./audio-format/formats"
import {
  offeredContainers,
  partChoices,
  partValue,
  shownParts,
  withChannels,
  withContainer,
  withPart,
  type FormatChoice,
} from "./audio-format-parts"

const all: FormatChoice[] = AUDIO_FORMATS.map((f) => ({ id: f.id, format: f.format }))
const noM4a = all.filter((f) => f.format.container !== "m4a")
const pick = (id: string, list = all) => {
  const f = list.find((x) => x.id === id)
  if (!f) throw new Error(id)
  return f
}

describe("the format's menus (AQU-2489, Dec 16)", () => {
  it("offers WAV, MP3 and M4A in that order, M4A only where it is in the list", () => {
    expect(offeredContainers(all)).toEqual(["wav", "mp3", "m4a"])
    expect(offeredContainers(noM4a)).toEqual(["wav", "mp3"])
  })

  it("shows WAV's Bit depth, Sample rate and Channels, suggestions first", () => {
    const wav = pick("wav-16-48k-mono")
    expect(shownParts(all, wav)).toEqual(["bitDepth", "sampleRate", "channels"])
    expect(partChoices(all, wav, "bitDepth")).toEqual([16, 24])
    expect(partChoices(all, wav, "sampleRate")).toEqual([48000, 44100])
    expect(partChoices(all, wav, "channels")).toEqual([1, 2])
  })

  it("shows MP3's Channels, Quality and Sample rate, the Quality for its channels", () => {
    const mono = pick("mp3-64-48k-mono")
    expect(shownParts(all, mono)).toEqual(["channels", "bitrate", "sampleRate"])
    expect(partChoices(all, mono, "bitrate")).toEqual([64000, 96000])
    expect(partChoices(all, pick("mp3-192-44k-stereo"), "bitrate")).toEqual([128000, 192000])
  })

  it("hides a menu with only one choice: M4A shows Channels only (48 kHz is its one rate)", () => {
    expect(shownParts(all, pick("m4a-48k-stereo"))).toEqual(["channels"])
    // Before the list loads there is only today's WAV: no settings' menus.
    const only = [pick("wav-16-48k-mono")]
    expect(shownParts(only, only[0])).toEqual([])
  })

  it("puts every offered format back together from its own parts (both ways round)", () => {
    for (const f of all) {
      // Setting any shown menu to its own value gives back the same id.
      for (const p of shownParts(all, f)) {
        expect(withPart(all, f, p, partValue(f.format, p)!)).toBe(f.id)
      }
      // And from today's default of the same kind, choosing each part in
      // menu order reaches it.
      let at = pick(withContainer(all, pick("wav-16-48k-mono"), f.format.container))
      for (const p of shownParts(all, f)) at = pick(withPart(all, at, p, partValue(f.format, p)!))
      expect(at.id).toBe(f.id)
    }
  })

  it("changes one setting and keeps the rest", () => {
    expect(withPart(all, pick("wav-16-48k-mono"), "bitDepth", 24)).toBe("wav-24-48k-mono")
    expect(withPart(all, pick("wav-24-48k-mono"), "sampleRate", 44100)).toBe("wav-24-44k-mono")
    expect(withPart(all, pick("wav-24-44k-mono"), "channels", 2)).toBe("wav-24-44k-stereo")
    expect(withPart(all, pick("mp3-64-44k-mono"), "sampleRate", 48000)).toBe("mp3-64-48k-mono")
  })

  it("snaps an MP3's Quality to the nearest that fits when its channels change", () => {
    expect(withPart(all, pick("mp3-64-48k-mono"), "channels", 2)).toBe("mp3-128-48k-stereo")
    expect(withPart(all, pick("mp3-96-44k-mono"), "channels", 2)).toBe("mp3-128-44k-stereo")
    expect(withPart(all, pick("mp3-128-48k-stereo"), "channels", 1)).toBe("mp3-96-48k-mono")
    expect(withPart(all, pick("mp3-192-44k-stereo"), "channels", 1)).toBe("mp3-96-44k-mono")
  })

  it("switching an MP3's channels back restores the Quality last chosen for them; never-chosen channels snap", () => {
    const last = new Map<number, number>()
    expect(withChannels(all, pick("mp3-64-48k-mono"), 2, last)).toBe("mp3-128-48k-stereo")
    last.set(1, 64000)
    expect(withChannels(all, pick("mp3-128-48k-stereo"), 1, last)).toBe("mp3-64-48k-mono")
    last.set(2, 192000)
    expect(withChannels(all, pick("mp3-64-48k-mono"), 2, last)).toBe("mp3-192-48k-stereo")
    expect(withChannels(all, pick("wav-16-48k-mono"), 2, last)).toBe("wav-16-48k-stereo")
  })

  it("switching format keeps sample rate and channels, and takes the new kind's suggestion for the rest", () => {
    expect(withContainer(all, pick("wav-24-44k-stereo"), "mp3")).toBe("mp3-128-44k-stereo")
    expect(withContainer(all, pick("wav-16-48k-mono"), "mp3")).toBe("mp3-64-48k-mono")
    expect(withContainer(all, pick("mp3-192-44k-stereo"), "wav")).toBe("wav-16-44k-stereo")
    expect(withContainer(all, pick("mp3-96-48k-mono"), "wav")).toBe("wav-16-48k-mono")
    // M4A has 48 kHz only: the channels carry over, the rate cannot.
    expect(withContainer(all, pick("wav-24-44k-stereo"), "m4a")).toBe("m4a-48k-stereo")
    expect(withContainer(all, pick("m4a-48k-stereo"), "wav")).toBe("wav-16-48k-stereo")
    // The same kind again changes nothing.
    expect(withContainer(all, pick("wav-24-44k-stereo"), "wav")).toBe("wav-24-44k-stereo")
  })
})
