/**
 * What a wheel event over the timeline should do, and whether it came from a
 * MOUSE or a TRACKPAD (Sam, q277).
 *
 * A trackpad keeps today's behaviour exactly: a plain scroll moves the tracks
 * (both axes, natively), ⌘ + scroll changes the row height, and ctrl + scroll
 * or a pinch zooms time.
 *
 * A mouse has only one wheel axis, and the film runs sideways, so:
 *  - plain wheel        → moves along the film (sideways)
 *  - Shift + wheel      → zooms time in and out
 *  - ⌘ + wheel          → changes the row height (as on a trackpad)
 *  - Alt/⌥ + wheel      → scrolls the tracks up and down
 *  - ctrl + wheel       → still zooms time (it is what a pinch sends)
 *
 * Telling them apart: the browser does not say which device sent a wheel event,
 * so this reads the shape of the deltas. A mouse notch is either counted in
 * LINES (deltaMode 1, Firefox) or arrives as one big whole-number step on a
 * single axis (±100 Chrome, ±120 Safari, and similar). A trackpad sends small,
 * often fractional deltas, usually on both axes. Anything in doubt counts as a
 * trackpad, which keeps today's behaviour. A smooth-scrolling mouse (Magic
 * Mouse and the like) therefore reads as a trackpad; that is accepted.
 *
 * The decision is remembered for one gesture, so a trackpad's momentum tail or
 * one odd event in the middle cannot flip the binding mid-scroll.
 */

export type WheelDevice = "mouse" | "trackpad"

export interface WheelLike {
  deltaX: number
  deltaY: number
  deltaZ?: number
  deltaMode: number
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
}

/** DOM_DELTA_LINE / DOM_DELTA_PAGE, spelled out so this runs without a DOM. */
const DELTA_LINE = 1
const DELTA_PAGE = 2

/** Pixels per line for a LINE-mode notch: 3 lines ≈ 120 px, like Chrome's 100–120. */
export const LINE_PX = 40
/** The smallest whole-number step read as a mouse notch. */
export const MOUSE_MIN_STEP = 50
/** A gap this long ends a gesture, so the next event is judged afresh (ms). */
export const GESTURE_GAP_MS = 300

/**
 * Judge ONE event's shape, with no memory. True only when it is plainly a
 * mouse notch; anything unsure is a trackpad.
 */
export function looksLikeMouseNotch(e: WheelLike): boolean {
  // Read deltaMode before any other delta: Firefox reports lines only to a page
  // that asks for the mode first, and gives pixels to one that reads a delta
  // before it.
  const mode = e.deltaMode
  if (e.deltaZ) return false
  if (mode === DELTA_LINE || mode === DELTA_PAGE) {
    // Line or page counts come only from a stepped wheel.
    return e.deltaX !== 0 || e.deltaY !== 0
  }
  // Pixel mode: exactly one axis moves, by a big whole number. Shift on macOS
  // (and on some browsers elsewhere) turns a vertical notch into a horizontal
  // one, so with Shift held the step may sit on deltaX instead.
  const step = e.deltaY !== 0 ? e.deltaY : e.shiftKey ? e.deltaX : 0
  if (step === 0) return false
  if (e.deltaY !== 0 && e.deltaX !== 0) return false
  return Number.isInteger(step) && Math.abs(step) >= MOUSE_MIN_STEP
}

/**
 * Remembers the device per gesture. Call `classify` for every wheel event; the
 * first event after a quiet gap decides, and the rest of the gesture keeps it.
 */
export function createWheelDeviceMemory(gapMs = GESTURE_GAP_MS) {
  let device: WheelDevice = "trackpad"
  let lastAt = -Infinity
  return {
    classify(e: WheelLike, now: number): WheelDevice {
      if (now - lastAt > gapMs) device = looksLikeMouseNotch(e) ? "mouse" : "trackpad"
      lastAt = now
      return device
    },
  }
}

export type WheelAction =
  /** Leave it to the browser (a trackpad's plain scroll). */
  | { kind: "native" }
  /** Move the track column sideways by `px`. */
  | { kind: "scrollX"; px: number }
  /** Move the track column up or down by `px`. */
  | { kind: "scrollY"; px: number }
  /** Zoom time; `delta` follows deltaY's sign (negative zooms in). */
  | { kind: "zoomTime"; delta: number }
  /** Change the row height; `delta` follows deltaY's sign (negative = taller). */
  | { kind: "rowHeight"; delta: number }

/**
 * The single wheel amount of a mouse event in pixels: whichever axis moved
 * (Shift may have moved it to deltaX), with line and page counts converted.
 */
export function mouseWheelPx(e: WheelLike, pagePx = 800): number {
  const raw = e.deltaY !== 0 ? e.deltaY : e.deltaX
  if (e.deltaMode === DELTA_LINE) return raw * LINE_PX
  if (e.deltaMode === DELTA_PAGE) return raw * pagePx
  return raw
}

/**
 * What the timeline does with this wheel event. `pagePx` is the visible width,
 * used only for page-mode deltas.
 */
export function wheelAction(e: WheelLike, device: WheelDevice, pagePx = 800): WheelAction {
  if (device === "trackpad") {
    // Today's behaviour, unchanged.
    if (e.metaKey) return { kind: "rowHeight", delta: e.deltaY }
    if (e.ctrlKey) return { kind: "zoomTime", delta: e.deltaY }
    return { kind: "native" }
  }
  const px = mouseWheelPx(e, pagePx)
  if (e.metaKey) return { kind: "rowHeight", delta: px }
  if (e.ctrlKey || e.shiftKey) return { kind: "zoomTime", delta: px }
  if (e.altKey) return { kind: "scrollY", px }
  return { kind: "scrollX", px }
}
