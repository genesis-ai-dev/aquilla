import { describe, expect, it } from "vitest"
import {
  createWheelDeviceMemory,
  LINE_PX,
  looksLikeMouseNotch,
  wheelAction,
  type WheelLike,
} from "./wheelInput"

const ev = (over: Partial<WheelLike> = {}): WheelLike => ({
  deltaX: 0,
  deltaY: 0,
  deltaZ: 0,
  deltaMode: 0,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...over,
})

describe("looksLikeMouseNotch", () => {
  it.each([
    ["Chrome / Windows notch, pixel mode", ev({ deltaY: 100 })],
    ["Chrome notch up", ev({ deltaY: -100 })],
    ["Safari notch", ev({ deltaY: 120 })],
    ["Safari notch up", ev({ deltaY: -120 })],
    ["Firefox notch, line mode", ev({ deltaMode: 1, deltaY: 3 })],
    ["Firefox notch up, line mode", ev({ deltaMode: 1, deltaY: -3 })],
    ["macOS Shift turns the notch sideways", ev({ deltaX: 100, shiftKey: true })],
    ["Firefox Shift, line mode, sideways", ev({ deltaMode: 1, deltaX: 3, shiftKey: true })],
  ])("mouse: %s", (_name, e) => {
    expect(looksLikeMouseNotch(e)).toBe(true)
  })

  it.each([
    ["small fractional deltaY", ev({ deltaY: 2.5 })],
    ["small whole deltaY", ev({ deltaY: 4 })],
    ["fractional big deltaY", ev({ deltaY: 101.37 })],
    ["deltaX present alongside deltaY", ev({ deltaX: 3, deltaY: 100 })],
    ["sideways swipe without Shift", ev({ deltaX: 100 })],
    ["pure fractional sideways", ev({ deltaX: -1.25 })],
    ["pinch (ctrl, fractional)", ev({ deltaY: -3.2, ctrlKey: true })],
    ["empty event", ev()],
  ])("trackpad: %s", (_name, e) => {
    expect(looksLikeMouseNotch(e)).toBe(false)
  })
})

describe("reading order", () => {
  it("asks for deltaMode before any delta, so Firefox reports lines", () => {
    const read: string[] = []
    const e = new Proxy(ev({ deltaY: 3, deltaMode: 1 }), {
      get(target, key) {
        read.push(String(key))
        return Reflect.get(target, key)
      },
    })
    expect(looksLikeMouseNotch(e)).toBe(true)
    expect(read[0]).toBe("deltaMode")
  })
})

describe("createWheelDeviceMemory", () => {
  it("keeps a trackpad gesture a trackpad even when a mid-gesture event looks like a notch", () => {
    const m = createWheelDeviceMemory(300)
    expect(m.classify(ev({ deltaY: 1.5 }), 0)).toBe("trackpad")
    expect(m.classify(ev({ deltaY: 100 }), 16)).toBe("trackpad")
    expect(m.classify(ev({ deltaY: 60 }), 32)).toBe("trackpad")
  })

  it("keeps a mouse gesture a mouse through an odd event", () => {
    const m = createWheelDeviceMemory(300)
    expect(m.classify(ev({ deltaY: 100 }), 0)).toBe("mouse")
    expect(m.classify(ev({ deltaY: 4.5 }), 50)).toBe("mouse")
  })

  it("judges afresh after a quiet gap", () => {
    const m = createWheelDeviceMemory(300)
    expect(m.classify(ev({ deltaY: 100 }), 0)).toBe("mouse")
    expect(m.classify(ev({ deltaY: 1.5 }), 1000)).toBe("trackpad")
    expect(m.classify(ev({ deltaMode: 1, deltaY: 3 }), 2000)).toBe("mouse")
  })
})

describe("wheelAction", () => {
  describe("mouse", () => {
    it("plain wheel moves along the film", () => {
      expect(wheelAction(ev({ deltaY: 100 }), "mouse")).toEqual({ kind: "scrollX", px: 100 })
      expect(wheelAction(ev({ deltaY: -120 }), "mouse")).toEqual({ kind: "scrollX", px: -120 })
    })

    it("converts line-mode notches to pixels", () => {
      expect(wheelAction(ev({ deltaMode: 1, deltaY: 3 }), "mouse")).toEqual({ kind: "scrollX", px: 3 * LINE_PX })
    })

    it("Shift + wheel zooms time, whichever axis the browser put the notch on", () => {
      expect(wheelAction(ev({ deltaY: -100, shiftKey: true }), "mouse")).toEqual({ kind: "zoomTime", delta: -100 })
      expect(wheelAction(ev({ deltaX: 100, shiftKey: true }), "mouse")).toEqual({ kind: "zoomTime", delta: 100 })
      expect(wheelAction(ev({ deltaMode: 1, deltaX: -3, shiftKey: true }), "mouse")).toEqual({
        kind: "zoomTime",
        delta: -3 * LINE_PX,
      })
    })

    it("⌘ + wheel changes the row height", () => {
      expect(wheelAction(ev({ deltaY: 100, metaKey: true }), "mouse")).toEqual({ kind: "rowHeight", delta: 100 })
    })

    it("Alt + wheel scrolls the tracks up and down", () => {
      expect(wheelAction(ev({ deltaY: 100, altKey: true }), "mouse")).toEqual({ kind: "scrollY", px: 100 })
      expect(wheelAction(ev({ deltaMode: 1, deltaY: -3, altKey: true }), "mouse")).toEqual({
        kind: "scrollY",
        px: -3 * LINE_PX,
      })
    })

    it("ctrl + wheel still zooms time", () => {
      expect(wheelAction(ev({ deltaY: 100, ctrlKey: true }), "mouse")).toEqual({ kind: "zoomTime", delta: 100 })
    })
  })

  describe("trackpad keeps today's behaviour", () => {
    it("plain scroll is left to the browser, on either axis, with or without Shift or Alt", () => {
      expect(wheelAction(ev({ deltaY: 2.5 }), "trackpad")).toEqual({ kind: "native" })
      expect(wheelAction(ev({ deltaX: -4.1, deltaY: 0.3 }), "trackpad")).toEqual({ kind: "native" })
      expect(wheelAction(ev({ deltaX: 3, shiftKey: true }), "trackpad")).toEqual({ kind: "native" })
      expect(wheelAction(ev({ deltaY: 3, altKey: true }), "trackpad")).toEqual({ kind: "native" })
    })

    it("pinch / ctrl + scroll zooms time", () => {
      expect(wheelAction(ev({ deltaY: -3.2, ctrlKey: true }), "trackpad")).toEqual({ kind: "zoomTime", delta: -3.2 })
    })

    it("⌘ + scroll changes the row height", () => {
      expect(wheelAction(ev({ deltaY: 6, metaKey: true }), "trackpad")).toEqual({ kind: "rowHeight", delta: 6 })
    })
  })
})
