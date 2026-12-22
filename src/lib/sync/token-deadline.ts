// Translate server timestamps once per fetch. Keep expiresAt unchanged for
// display and fall back to it when talking to an older worker.
export function withLocalDeadline<T extends { expiresAt: string | null }>(
  item: T, serverTime: number | undefined, started: number,
): T & { localDeadline?: number } {
  if (!item.expiresAt || typeof serverTime !== "number" || !Number.isFinite(serverTime)) return item
  const expires = Date.parse(item.expiresAt)
  if (!Number.isFinite(expires)) return item
  return { ...item, localDeadline: started + (expires - serverTime) }
}
