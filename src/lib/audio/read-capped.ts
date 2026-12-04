// AQU-2835: read a download's body, refusing it once it passes a size limit,
// so a phone never pulls more than it can hold (take-bytes.ts, upload.ts).

/** A download over its size limit. */
export class TakeTooLargeError extends Error {
  readonly limit: number
  constructor(limit: number) {
    super(`This recording is larger than ${Math.round(limit / (1024 * 1024))} MB, too large to download here.`)
    this.name = "TakeTooLargeError"
    this.limit = limit
  }
}

/** The answer's body, refused once it passes `max` bytes. */
export async function readCapped(res: Response, max: number | undefined): Promise<Uint8Array> {
  const declared = Number(res.headers.get("Content-Length"))
  if (max != null && Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {})
    throw new TakeTooLargeError(max)
  }
  if (max == null || !res.body) {
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (max != null && bytes.byteLength > max) throw new TakeTooLargeError(max)
    return bytes
  }
  const reader = res.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => {})
      throw new TakeTooLargeError(max)
    }
    parts.push(value)
  }
  if (parts.length === 1) return parts[0]!
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

