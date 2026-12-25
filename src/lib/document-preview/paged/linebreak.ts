import { GLUE, LINE_BREAK, PENALTY, type Atom } from "./itemize"

export interface BreakInput {
  readonly atoms: readonly Atom[]
  /** First atom in the line flow (drop caps sit before it). */
  readonly start: number
  /** Room for the text of line `line`, counted from 0. */
  readonly lineWidth: (line: number) => number
  /** Every line from this one on has the same width. */
  readonly uniformFrom: number
  /** Spaces stretch and shrink to fill the line; otherwise lines are ragged. */
  readonly justified: boolean
  /** Ragged lines: the shortfall that counts as one unit of badness. */
  readonly raggedStretch: number
}

export interface LineBreaks {
  /** First atom of each line. */
  readonly starts: number[]
  /** The atom each line ends on: glue, a penalty, a forced break, or the atom count. */
  readonly ends: number[]
}

interface Node {
  readonly position: number
  /** First atom of the line that follows a break here. */
  readonly after: number
  readonly line: number
  readonly demerits: number
  readonly previous: Node | null
  readonly hyphen: boolean
}

const HYPHEN_DEMERITS = 2500
const DOUBLE_HYPHEN_DEMERITS = 3000
/** A line with nothing to stretch that does not reach the margin: legal, and the worst legal line. */
const RIGID_RATIO = 1000

/**
 * Total-fit line breaking (Knuth and Plass): choose the breaks for the whole
 * paragraph at once so the worst line is as good as it can be, which is what
 * InDesign's paragraph composer does and why a change late in a paragraph can
 * move a break early in it.
 *
 * Any line that is not too long is allowed, however loose, so there is always
 * an answer; a piece with no break in it that is wider than the line is let
 * overhang.
 */
export function breakLines(input: BreakInput): LineBreaks {
  const { atoms, start, justified } = input
  const count = atoms.length
  const width = new Float64Array(count + 1)
  const stretch = new Float64Array(count + 1)
  const shrink = new Float64Array(count + 1)
  for (let index = start; index < count; index += 1) {
    const atom = atoms[index]!
    // A penalty's width is the hyphen it prints, and only when a line ends on it.
    const counted = atom.kind !== PENALTY && atom.kind !== LINE_BREAK
    width[index + 1] = width[index]! + (counted ? atom.width : 0)
    stretch[index + 1] = stretch[index]! + (counted ? atom.stretch : 0)
    shrink[index + 1] = shrink[index]! + (counted ? atom.shrink : 0)
  }

  let active: Node[] = [{ position: start, after: start, line: 0, demerits: 0, previous: null, hyphen: false }]
  let final: Node | null = null

  for (let position = start; position <= count; position += 1) {
    const atom = atoms[position]
    const forced = !atom || atom.kind === LINE_BREAK
    if (!forced) {
      const legal = atom.kind === GLUE
        ? atom.breakable && position > start && atoms[position - 1]!.kind !== GLUE
        : atom.kind === PENALTY && atom.breakable
      if (!legal) continue
    }
    // Spaces before a forced end hang past the margin.
    let end = position
    if (forced) while (end > start && atoms[end - 1]!.kind === GLUE) end -= 1
    const hyphen = Boolean(atom && atom.kind === PENALTY && atom.hyphen)
    const hyphenWidth = hyphen ? atom!.width : 0
    let after = position + 1
    if (!atom) after = count
    else if (atom.kind === GLUE) while (after < count && atoms[after]!.kind === GLUE) after += 1

    const best = new Map<number, Node>()
    const survivors: Node[] = []
    let closest: Node | null = null
    for (const node of active) {
      const from = Math.min(node.after, end)
      const natural = width[end]! - width[from]! + hyphenWidth
      const difference = input.lineWidth(node.line) - natural
      let ratio: number
      if (!justified) {
        if (difference < -0.01) {
          if (!closest || node.position > closest.position) closest = node
          continue
        }
        ratio = forced ? 0 : difference / input.raggedStretch
      } else if (difference >= 0) {
        const available = stretch[end]! - stretch[from]!
        ratio = forced || difference < 0.01 ? 0 : available > 0 ? difference / available : RIGID_RATIO
      } else {
        const available = shrink[end]! - shrink[from]!
        ratio = available > 0 ? difference / available : -Infinity
        if (ratio < -1.001) {
          if (!closest || node.position > closest.position) closest = node
          continue
        }
      }
      if (!forced) survivors.push(node)
      const badness = 100 * Math.abs(ratio) ** 3
      const demerits = node.demerits + (10 + badness) ** 2
        + (hyphen ? HYPHEN_DEMERITS + (node.hyphen ? DOUBLE_HYPHEN_DEMERITS : 0) : 0)
      const group = Math.min(node.line + 1, input.uniformFrom)
      const existing = best.get(group)
      if (!existing || demerits < existing.demerits) {
        best.set(group, { position, after, line: node.line + 1, demerits, previous: node, hyphen })
      }
    }
    if (best.size === 0 && survivors.length === 0 && closest) {
      // One unbreakable piece wider than the line: it overhangs.
      best.set(0, { position, after, line: closest.line + 1, demerits: closest.demerits + 1e12, previous: closest, hyphen })
    }
    active = survivors
    for (const node of best.values()) active.push(node)
    if (!atom) {
      for (const node of best.values()) {
        if (!final || node.demerits < final.demerits) final = node
      }
    }
  }

  const starts: number[] = []
  const ends: number[] = []
  for (let node = final; node?.previous; node = node.previous) {
    starts.push(node.previous.after)
    ends.push(node.position)
  }
  return { starts: starts.reverse(), ends: ends.reverse() }
}
