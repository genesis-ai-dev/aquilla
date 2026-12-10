/**
 * Which Codex cell is which paragraph of the package.
 *
 * Both sides list the package's note paragraphs in reading order, so this is a
 * sequence alignment rather than a lookup: a line that repeats ("Key verse")
 * pairs with the copy at the same place. The comparison ignores what the two
 * readers disagree on without either being wrong about the words — Codex lost
 * some typographic apostrophes ("Lords army"), and writes a space where
 * InDesign has a tab the Aquilla reader leaves out.
 */

/**
 * `exact`: the same words at the same place. `folded`: the same once an
 * apostrophe or spacing the readers disagree on is ignored. `moved`: the same
 * words at a different place in the file.
 */
export type PairQuality = "exact" | "folded" | "moved"

export interface CellPairing {
  /** For each parsed paragraph, the Codex cell it pairs with (or -1). */
  readonly codexIndexByParsed: readonly number[]
  readonly quality: readonly (PairQuality | undefined)[]
  /** Codex cells no paragraph claimed, by index. */
  readonly unpairedCodex: readonly number[]
}

const APOSTROPHES = /[\u2018\u2019\u201B\u02BC\u2032\u00B4'`]/g
// Only ever used to compare two readings of the English source.
const INVISIBLE = /\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g

/** The text with every apostrophe spelled the same way. */
export function exactKey(text: string): string {
  return text.replace(INVISIBLE, "").replace(APOSTROPHES, "'").replace(/\s+/g, " ").trim()
}

/** The text's letters, digits and punctuation, with apostrophes and spacing left out. */
export function foldedKey(text: string): string {
  return text.normalize("NFC").replace(INVISIBLE, "").replace(APOSTROPHES, "").replace(/\s+/g, "")
}

/**
 * Longest common subsequence over the folded keys. The files hold at most a
 * few thousand paragraphs, so the quadratic table is a few million small ints.
 */
export function pairCodexCells(
  parsedTexts: readonly string[],
  codexTexts: readonly string[],
): CellPairing {
  const parsed = parsedTexts.map(foldedKey)
  const codex = codexTexts.map(foldedKey)
  const rows = parsed.length
  const columns = codex.length
  const width = columns + 1
  const table = new Uint32Array((rows + 1) * width)
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      table[row * width + column] = parsed[row] === codex[column] && parsed[row] !== ""
        ? table[(row + 1) * width + column + 1]! + 1
        : Math.max(table[(row + 1) * width + column]!, table[row * width + column + 1]!)
    }
  }
  const codexIndexByParsed = new Array<number>(rows).fill(-1)
  const quality = new Array<PairQuality | undefined>(rows).fill(undefined)
  const claimed = new Set<number>()
  let row = 0
  let column = 0
  while (row < rows && column < columns) {
    if (parsed[row] === codex[column] && parsed[row] !== "") {
      codexIndexByParsed[row] = column
      quality[row] = exactKey(parsedTexts[row]!) === exactKey(codexTexts[column]!) ? "exact" : "folded"
      claimed.add(column)
      row += 1
      column += 1
    } else if (table[(row + 1) * width + column]! >= table[row * width + column + 1]!) {
      row += 1
    } else {
      column += 1
    }
  }

  // Codex lists a few paragraphs out of the package's order (the title page).
  // What the alignment left over on both sides pairs by its words alone, and
  // only where that is unambiguous: as many leftovers with those words in
  // Codex as in the package.
  const leftover = (keys: readonly string[], taken: (index: number) => boolean) => {
    const byKey = new Map<string, number[]>()
    keys.forEach((key, index) => {
      if (key === "" || taken(index)) return
      const list = byKey.get(key)
      if (list) list.push(index)
      else byKey.set(key, [index])
    })
    return byKey
  }
  const parsedLeft = leftover(parsed, (index) => codexIndexByParsed[index]! >= 0)
  const codexLeft = leftover(codex, (index) => claimed.has(index))
  for (const [key, parsedRows] of parsedLeft) {
    const codexRows = codexLeft.get(key)
    if (!codexRows || codexRows.length !== parsedRows.length) continue
    parsedRows.forEach((parsedRow, position) => {
      codexIndexByParsed[parsedRow] = codexRows[position]!
      quality[parsedRow] = "moved"
      claimed.add(codexRows[position]!)
    })
  }

  const unpairedCodex: number[] = []
  for (let index = 0; index < columns; index += 1) {
    if (!claimed.has(index)) unpairedCodex.push(index)
  }
  return { codexIndexByParsed, quality, unpairedCodex }
}
