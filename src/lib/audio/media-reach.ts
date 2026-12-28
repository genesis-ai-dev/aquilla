// Where a take's sound comes from, and whether it can be fetched now.

import { isOnline } from "@/lib/offline/connectivity"

/** External http(s) clip attached by URL (timeline media layer) — streamed
 *  straight from its source, never copied into R2. Playback uses the media
 *  element directly (no CORS needed); byte-level features (peaks,
 *  transcription) fetch the bytes and need the host to allow CORS. */
export const isRemoteMediaUrl = (url: string): boolean =>
  url.startsWith("https://") || url.startsWith("http://")

/** True only when we KNOW media can't be fetched: no network interface, or
 *  the desktop probe says the backend is down. Unknown (web, first probe
 *  pending) is not unreachable — the fetch gets its chance. */
export async function mediaUnreachable(): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true
  return (await isOnline()) === false
}
