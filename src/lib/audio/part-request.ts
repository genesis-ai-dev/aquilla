// AQU-2837: the big upload's requests, through the app's one request helper
// (fetch-timeout.ts). A part gives up only when no bytes move for a minute,
// and reports the bytes it has sent as they go (XHR), so the import can show
// bytes, speed and time left. Kept apart from multipart-upload.ts, which
// build scripts reach without a DOM.

import { fetchWithTimeout } from "@/lib/sync/fetch-timeout"
import { PART_STALL_MS, PART_TOTAL_MS, PHASE_TOTAL_MS, type MultipartRequest } from "./multipart-upload"

export const weakNetworkPartRequest: MultipartRequest = (url, init, { part, onSent, fetchFn }) =>
  fetchWithTimeout(url, init, {
    ...(part
      ? {
          stallMs: PART_STALL_MS,
          totalMs: PART_TOTAL_MS,
          ...(onSent ? { onUploadProgress: (sent: number) => onSent(sent) } : {}),
        }
      : { totalMs: PHASE_TOTAL_MS }),
    ...(fetchFn ? { fetchFn } : {}),
  })
