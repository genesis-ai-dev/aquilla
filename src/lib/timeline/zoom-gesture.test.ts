// The timeline's zoom gesture as numbers, shared with the Station (AQU-2670).
import { describe, expect, it } from "vitest"
import { glideZoom, wheelZoomSpeed, zoomFromWheel } from "./zoom-gesture"

describe("the zoom gesture", () => {
  it("gives a wheel notch its dialed-in gain and a pinch tick a capped one (SUB-12)", () => {
    expect(wheelZoomSpeed(100)).toBeCloseTo(0.22, 9)
    expect(wheelZoomSpeed(-120)).toBeCloseTo(0.264, 9)
    expect(wheelZoomSpeed(10)).toBeCloseTo(0.19, 9)
    expect(wheelZoomSpeed(60)).toBe(0.55)
    // q277: a mouse notch takes the wheel gain whatever its size.
    expect(wheelZoomSpeed(60, true)).toBeCloseTo(0.132, 9)
    expect(zoomFromWheel(38, -60, 8, 240, 1, true)).toBeCloseTo(38 * Math.exp(0.132), 9)
  })

  it("zooms in on a negative delta, out on a positive one, held to its limits", () => {
    expect(zoomFromWheel(38, -100, 8, 240)).toBeCloseTo(38 * Math.exp(0.22), 9)
    expect(zoomFromWheel(38, 100, 8, 240)).toBeCloseTo(38 * Math.exp(-0.22), 9)
    expect(zoomFromWheel(239, -100, 8, 240)).toBe(240)
    expect(zoomFromWheel(38, -100, 8, 240, 0.5)).toBeCloseTo(38 * Math.exp(0.11), 9)
  })

  it("glides 35% of the way a frame, and lands on a close target at once", () => {
    expect(glideZoom(100, 200)).toBeCloseTo(135, 9)
    expect(glideZoom(100, 104)).toBe(104)
    expect(glideZoom(10, 10.3)).toBe(10.3)
  })
})
