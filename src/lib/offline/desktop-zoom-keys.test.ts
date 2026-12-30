import { afterEach, describe, expect, it, vi } from "vitest"
import SCRIPT from "../../../src-tauri/src/zoom_keys.js?raw"

// Runs the script the desktop shell injects (src-tauri/src/zoom.rs) against real
// keydown events. On Windows the View menu's accelerators don't fire while WebView2
// has focus, so Ctrl + = / - / 0 did nothing from the editor until the page handled
// them. Elsewhere the menu takes those keys first, so the page must leave them alone
// or one press would zoom twice.

type Install = (menuMissesItsKeys: boolean) => void
const shellWindow = window as unknown as { __TAURI_INTERNALS__?: { invoke: unknown } }

const CTRL = { ctrlKey: true }
const KEYS = {
  equal: { key: "=", code: "Equal", keyCode: 187, ...CTRL },
  minus: { key: "-", code: "Minus", keyCode: 189, ...CTRL },
  zero: { key: "0", code: "Digit0", keyCode: 48, ...CTRL },
  plus: { key: "+", code: "Equal", keyCode: 187, shiftKey: true, ...CTRL },
  numpadAdd: { key: "+", code: "NumpadAdd", keyCode: 107, ...CTRL },
  numpadSubtract: { key: "-", code: "NumpadSubtract", keyCode: 109, ...CTRL },
  numpadZero: { key: "0", code: "Numpad0", keyCode: 96, ...CTRL },
}

let uninstall = () => {}

function install(menuMissesItsKeys: boolean) {
  const invoke = vi.fn(() => Promise.resolve(1))
  shellWindow.__TAURI_INTERNALS__ = { invoke }
  const add = vi.spyOn(window, "addEventListener")
  ;(new Function(`return (${SCRIPT})`)() as Install)(menuMissesItsKeys)
  const [type, listener, options] = add.mock.calls[0]!
  add.mockRestore()
  uninstall = () => window.removeEventListener(type, listener, options)

  /** Presses a key and returns the zoom steps it caused and whether the page swallowed it. */
  return (init: Record<string, unknown>) => {
    invoke.mockClear()
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
    // happy-dom ignores the legacy keyCode in the init dictionary.
    Object.defineProperty(event, "keyCode", { value: init.keyCode })
    document.body.dispatchEvent(event)
    const steps = invoke.mock.calls.map((call) => (call as unknown as [string, { step: string }])[1].step)
    return { steps, prevented: event.defaultPrevented }
  }
}

describe("desktop zoom keys", () => {
  afterEach(() => {
    uninstall()
    delete shellWindow.__TAURI_INTERNALS__
  })

  it.each([
    ["Ctrl+=", KEYS.equal, "in"],
    ["Ctrl+-", KEYS.minus, "out"],
    ["Ctrl+0", KEYS.zero, "reset"],
    ["Ctrl+Shift+=", KEYS.plus, "in"],
    ["Ctrl+numpad +", KEYS.numpadAdd, "in"],
    ["Ctrl+numpad -", KEYS.numpadSubtract, "out"],
    ["Ctrl+numpad 0", KEYS.numpadZero, "reset"],
  ])("Windows: %s zooms exactly once", (_name, key, step) => {
    expect(install(true)(key)).toEqual({ steps: [step], prevented: true })
  })

  it("Windows: follows the menu's virtual keys on other layouts (AZERTY's 0 key types à)", () => {
    expect(install(true)({ key: "à", code: "Digit0", keyCode: 48, ...CTRL }).steps).toEqual(["reset"])
  })

  it.each([
    ["= without Ctrl", { ...KEYS.equal, ctrlKey: false }],
    ["Ctrl+Alt+0 (the editor's paragraph shortcut)", { ...KEYS.zero, altKey: true }],
    ["Ctrl+Shift+0", { ...KEYS.zero, key: ")", shiftKey: true }],
    ["Win+=", { ...KEYS.equal, ctrlKey: false, metaKey: true }],
    ["Ctrl+B", { key: "b", code: "KeyB", keyCode: 66, ...CTRL }],
  ])("Windows: leaves %s alone", (_name, key) => {
    expect(install(true)(key)).toEqual({ steps: [], prevented: false })
  })

  it("macOS and Linux: leaves = - 0 to the menu, for Cmd and Ctrl", () => {
    const press = install(false)
    for (const key of [KEYS.equal, KEYS.minus, KEYS.zero]) {
      expect(press(key)).toEqual({ steps: [], prevented: false })
      expect(press({ ...key, ctrlKey: false, metaKey: true })).toEqual({ steps: [], prevented: false })
    }
  })

  it("macOS and Linux: still handles + and the numpad", () => {
    const press = install(false)
    expect(press({ ...KEYS.plus, ctrlKey: false, metaKey: true }).steps).toEqual(["in"])
    expect(press(KEYS.numpadAdd).steps).toEqual(["in"])
    expect(press(KEYS.numpadSubtract).steps).toEqual(["out"])
    expect(press(KEYS.numpadZero).steps).toEqual(["reset"])
  })
})
