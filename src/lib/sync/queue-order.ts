// IndexedDB breaks timestamp ties by primary key, and client clocks can move
// backwards. Walk queued ancestors before a dependent edit, preserving the
// ordinary order for independent edits. Iterative for long offline histories.
export function parentsFirst<T extends { id: string }>(
  rows: readonly T[],
  dependencies: (row: T) => readonly string[],
): T[] {
  const byId = new Map(rows.map(row => [row.id, row]))
  const visited = new Set<string>()
  const result: T[] = []
  const stack: Array<{ row: T; emit: boolean }> = []
  for (const row of rows) {
    if (visited.has(row.id)) continue
    stack.push({ row, emit: false })
    while (stack.length) {
      const current = stack.pop()!
      if (current.emit) {
        result.push(current.row)
        continue
      }
      if (visited.has(current.row.id)) continue
      visited.add(current.row.id)
      stack.push({ row: current.row, emit: true })
      for (const id of dependencies(current.row)) {
        const parent = byId.get(id)
        if (parent && !visited.has(id)) stack.push({ row: parent, emit: false })
      }
    }
  }
  return result
}
