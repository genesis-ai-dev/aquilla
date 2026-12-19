// Record the chapter's arithmetic, kept apart from the screen so it can be tested: the verse marks after Stop, moving
// one 0.1 s at a time, the zoom window around the selected mark, and the levels a saved piece keeps.

export type Zoom = 'whole' | 'x2' | 'x4'

/** Marks never come closer than this to their neighbours when moved by hand. */
const MOVE_GAP = 0.2

/**
 * Moves mark `selected` of `bounds` ([0, …marks, end]) by `delta` seconds, kept 0.2 s from its neighbours and rounded
 * to hundredths. The first and last bound (the take's start and end) never move.
 */
export function moveMark(bounds: number[], selected: number, delta: number): number[] {
  if (selected <= 0 || selected >= bounds.length - 1) return bounds
  const next = [...bounds]
  const lo = next[selected - 1]! + MOVE_GAP
  const hi = next[selected + 1]! - MOVE_GAP
  next[selected] = Math.round(Math.min(hi, Math.max(lo, next[selected]! + delta)) * 100) / 100
  return next
}

/** The part of the take the review's waveform shows: all of it, or half / a quarter centred on the selected mark. */
export function zoomWindow(durationSec: number, zoom: Zoom, centre: number): { start: number; span: number } {
  const dur = Math.max(0.1, durationSec)
  const span = zoom === 'whole' ? dur : zoom === 'x2' ? dur / 2 : dur / 4
  const start = Math.max(0, Math.min(dur - span, centre - span / 2))
  return { start, span }
}

/** The levels between `a` and `b` seconds of levels spread evenly over `durationSec`. */
export function levelsBetween(levels: number[], durationSec: number, a: number, b: number): number[] {
  const perSec = levels.length / Math.max(0.1, durationSec)
  return levels.slice(Math.floor(a * perSec), Math.ceil(b * perSec))
}

/** The verses actually read: one piece per gap between bounds, paired with the verse it belongs to. */
export function piecesOf<L>(reading: L[], bounds: number[]): { line: L; a: number; b: number }[] {
  const out: { line: L; a: number; b: number }[] = []
  for (let i = 0; i < bounds.length - 1 && i < reading.length; i++) out.push({ line: reading[i]!, a: bounds[i]!, b: bounds[i + 1]! })
  return out
}
