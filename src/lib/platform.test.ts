// AQU-2471 (Sam, Nov 9): playback sizes its limits by the device — a phone or
// an iPad gets fewer players and less memory than a computer — so telling them
// apart has to see through iPadOS reporting itself as a Mac.
import { afterEach, describe, expect, it, vi } from "vitest"
import { isHandheldDevice } from "./platform"

const SAFARI_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
const device = (userAgent: string, maxTouchPoints = 0, userAgentData?: { mobile: boolean }) =>
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints, ...(userAgentData ? { userAgentData } : {}) })

afterEach(() => vi.unstubAllGlobals())

describe("isHandheldDevice", () => {
  it("a Mac is a computer", () => {
    device(SAFARI_MAC, 0)
    expect(isHandheldDevice()).toBe(false)
  })

  it("an iPad asking for the desktop site reports a Mac, and its touch screen gives it away", () => {
    device(SAFARI_MAC, 5)
    expect(isHandheldDevice()).toBe(true)
  })

  it("an iPhone and an Android phone are handheld", () => {
    device("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148")
    expect(isHandheldDevice()).toBe(true)
    device("Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36", 5)
    expect(isHandheldDevice()).toBe(true)
  })

  it("Chromium's own word for it counts", () => {
    device("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", 0, { mobile: true })
    expect(isHandheldDevice()).toBe(true)
  })

  it("a Windows laptop with a touch screen is still a computer", () => {
    device("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", 10)
    expect(isHandheldDevice()).toBe(false)
  })
})
