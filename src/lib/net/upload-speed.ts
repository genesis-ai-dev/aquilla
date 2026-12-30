// AQU-2836: what uploads say about the link, for Save data (save-data.ts).
// Kept free of React and the DOM, so the audio upload (which build scripts
// also reach) can report to it.

/** Below this an upload counts as a slow link. */
export const SLOW_UPLOAD_BITS_PER_SECOND = 1_000_000
/** Smaller uploads are mostly latency, too short to measure a link by. */
export const MIN_MEASURED_BYTES = 256 * 1024

let slow = false
const listeners = new Set<() => void>()

/** An upload of `bytes` took `ms`. True when this is the first slow one. */
export function noteUploadSpeed(bytes: number, ms: number): boolean {
  if (slow || bytes < MIN_MEASURED_BYTES || ms <= 0) return false
  if ((bytes * 8 * 1000) / ms >= SLOW_UPLOAD_BITS_PER_SECOND) return false
  slow = true
  for (const l of listeners) l()
  return true
}

/** True once an upload this session measured under 1 Mbit/s. */
export function slowUploadSeen(): boolean {
  return slow
}

export function onSlowUpload(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Tests only. */
export function resetUploadSpeedForTests(): void {
  slow = false
}
