// AQU-2837: Import and transcribe… on a film, on a slow hotspot or an iPad.
//
// The run that finds the lines reads the recording back (readClipBytes): the
// device's audio cache first, else a download. The picked file is on this
// device already, so it is put in the cache under its stored name as soon as
// it is uploaded, and the run never downloads it again: before, a 1.2 GB film
// went up and then came straight back down, twice the data on a hotspot.
//
// Only a recording this device can decode is kept (decode-budget.ts): the
// cache reads it whole into memory to store it. Anything longer is refused
// before the import (`fitsTranscribeOnImport`), or, if it slips through, the
// run downloads it as before and the decode says it is too long.

import { audioCachePutBlob } from "./bytes-cache"
import { fitsTranscribeOnImport } from "./decode-budget"

/** Keep the picked file in the device audio cache under its stored name. */
export async function keepForTranscription(
  file: Blob,
  upload: { audioId: string; ext: string },
  durationMs: number | undefined,
  put: typeof audioCachePutBlob = audioCachePutBlob,
): Promise<boolean> {
  if (!fitsTranscribeOnImport({ sizeBytes: file.size, durationMs: durationMs ?? null })) return false
  await put(upload.audioId, upload.ext, file)
  return true
}
