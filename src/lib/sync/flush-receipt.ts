// Rate limits, timeouts, early data and expired credentials can all clear
// without changing the event. Never spend an edit's retry budget on them.
export function permanentClientError(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status)
}

// A receipt can remove records by global key. Bind every outcome to this
// request before notifying listeners, moving rescued rows or editing a queue.
// Partial commits are valid. A stale sibling can also be in accepted[], and
// staleSource can accompany a partial DB failure.
export function validFlushReceipt(body: unknown, postedIds: readonly string[]): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false
  const receipt = body as Record<string, unknown>
  const sent = new Set(postedIds)
  const resolved = new Set<string>()
  for (const key of ["accepted", "stale", "rejected", "staleSource"]) {
    const entries = receipt[key]
    if (entries === undefined) continue
    if (!Array.isArray(entries)) return false
    const seen = new Set<string>()
    for (const entry of entries) {
      if (!entry || !sent.has(entry.id) || seen.has(entry.id)) return false
      seen.add(entry.id)
      if (key === "accepted" || key === "stale") resolved.add(entry.id)
      if (key === "rejected" && (
        resolved.has(entry.id) || !Number.isInteger(entry.status) ||
        entry.status < 400 || entry.status > 599 || typeof entry.reason !== "string"
      )) return false
    }
  }
  return true
}
