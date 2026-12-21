// AQU-2837: telling an element that ignores `volume` (iPhone, iPad) from one
// that honours it, and the gain a mixed film plays at.
import { describe, expect, it } from "vitest"
import { elementIgnoresVolume, filmClipGainDb, filmVolumeMuteOnly, setFilmVolumeMuteOnly } from "./film-volume"

/** An element as a computer's browser has it: volume sticks. */
const honours = (start = 1) => {
  let v = start
  return { get volume() { return v }, set volume(next: number) { v = next } }
}
/** As iOS has it: volume reads 1 whatever is set. */
const ignores = () => ({ get volume() { return 1 }, set volume(_next: number) { /* ignored */ } })

describe("elementIgnoresVolume", () => {
  it("an element whose volume sticks honours it, and keeps the volume it had", () => {
    const el = honours(0.8)
    expect(elementIgnoresVolume(el)).toBe(false)
    expect(el.volume).toBe(0.8)
  })

  it("an element already at 0.5 is tested at another level", () => {
    const el = honours(0.5)
    expect(elementIgnoresVolume(el)).toBe(false)
    expect(el.volume).toBe(0.5)
  })

  it("iOS: the volume reads back unchanged, so it is ignored", () => {
    expect(elementIgnoresVolume(ignores())).toBe(true)
  })

  it("a volume that throws when set counts as ignored", () => {
    const el = { get volume() { return 1 }, set volume(_v: number) { throw new Error("read-only") } }
    expect(elementIgnoresVolume(el)).toBe(true)
  })

  it("asks each element once", () => {
    let sets = 0
    let v = 1
    const el = { get volume() { return v }, set volume(next: number) { sets++; v = next } }
    elementIgnoresVolume(el)
    const after = sets
    elementIgnoresVolume(el)
    expect(sets).toBe(after)
  })
})

describe("filmClipGainDb", () => {
  it("is 0 dB when the bar's volume is the mixer's main volume", () => {
    expect(filmClipGainDb(0.6, 0.6)).toBeCloseTo(0)
  })
  it("carries the film's own volume against the main volume", () => {
    expect(filmClipGainDb(0.5, 1)).toBeCloseTo(-6.02, 1)
  })
  it("silence at zero", () => {
    expect(filmClipGainDb(0, 1)).toBe(-Infinity)
  })
})

describe("the row's Mute-only state", () => {
  it("is set and cleared", () => {
    setFilmVolumeMuteOnly(true)
    expect(filmVolumeMuteOnly()).toBe(true)
    setFilmVolumeMuteOnly(false)
    expect(filmVolumeMuteOnly()).toBe(false)
  })
})
