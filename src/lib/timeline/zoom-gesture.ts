// The timeline's zoom gesture, as numbers (SUB-12, Sam's "spazzy" feedback):
// how far one wheel or pinch tick moves the zoom, and how the shown zoom
// glides toward where the gesture is steering. The timeline's track zoom and
// the Station's zoom (AQU-2670) both read these, so the two feel the same.
// Pure, no imports.

/**
 * How far one wheel event moves the zoom, as an exponent: the zoom is
 * multiplied by e^speed (in) or e^−speed (out).
 *
 * Two very different inputs share this event: trackpad PINCH ticks are floats
 * whose magnitude tracks gesture speed (~1 slow … ~60+ hard), wheel NOTCHES
 * are ~±100+. Wheel keeps its dialed-in gain; pinch speed grows linearly with
 * the tick and is CAPPED (not cliffed) so a hard pinch is uniformly fast.
 */
export function wheelZoomSpeed(deltaY: number, mouse = false): number {
  const mag = Math.abs(deltaY)
  // q277: a mouse notch (told apart in timeline/wheelInput.ts) always takes
  // the wheel gain, whatever its size.
  return mouse || mag >= 90 ? mag * 0.0022 : Math.min(mag * 0.019, 0.55)
}

/** The zoom one wheel event steers to from `from`, held to [min, max]. A
 *  negative deltaY (pinch out, wheel up) zooms in. `gain` scales the step
 *  (the timeline's row height uses half). */
export function zoomFromWheel(from: number, deltaY: number, min: number, max: number, gain = 1, mouse = false): number {
  const speed = wheelZoomSpeed(deltaY, mouse) * gain
  return Math.max(min, Math.min(max, from * Math.exp(deltaY < 0 ? speed : -speed)))
}

/**
 * One frame of the glide from the shown zoom toward the target: ~35% of the
 * gap per frame. A SLOW gesture (the gap within ~6% of the zoom) applies 1:1
 * with no glide — easing there reads as rubber-band lag. Returns the target
 * once it is reached, so a caller stops when `next === target`.
 */
export function glideZoom(cur: number, target: number): number {
  return Math.abs(target - cur) <= Math.max(0.4 * Math.min(1, cur), cur * 0.06) ? target : cur + (target - cur) * 0.35
}
