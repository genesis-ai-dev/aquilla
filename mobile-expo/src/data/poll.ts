// A screen that reads the same thing again and again (Autopilot's overview every 4 s): a timed read is skipped while
// the last one is still on the way (each may take up to 30 s on a weak network, so they'd pile up), and an answer is
// shown only if no newer read has been shown already (an old, slow answer never replaces a newer one).

export function newestOnly<T>(get: () => Promise<T>, show: (value: T) => void, fail: (error: unknown) => void) {
  let asked = 0
  let shown = 0
  let onTheWay = 0
  return async (o: { timed?: boolean } = {}): Promise<void> => {
    if (o.timed && onTheWay > 0) return
    const n = ++asked
    onTheWay += 1
    try {
      const value = await get()
      if (n > shown) {
        shown = n
        show(value)
      }
    } catch (e) {
      if (n > shown) fail(e)
    } finally {
      onTheWay -= 1
    }
  }
}
