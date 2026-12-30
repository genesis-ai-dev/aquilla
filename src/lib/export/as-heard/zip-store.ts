// AQU-2488 (Sam, Nov 9): A ZIP THAT IS NEVER HELD IN MEMORY.
//
// A 3.5-hour book is about 1.2 GB as WAV, and its stems are that again per
// track. The audio is already in blob storage (the browser keeps blobs on disk
// for us); a zip library that reads every entry into memory to pack it would
// put it all back on the heap at the last step. This writer does not: the
// archive is a Blob made of small headers and the entries' own blobs, stored
// (not compressed — DEFLATE buys almost nothing on audio). The only bytes read
// are for each entry's checksum, a few megabytes at a time.
//
// Names are written as UTF-8, so a file named in Arabic stays named in Arabic.
// Archives or entries past 4 GB, or more than 65,535 entries, are written in
// the ZIP64 form every current unzip tool reads.

import { MAX_ENTRY_PART_BYTES, cutToBytes, entryKey, safeEntryPath, utf8Bytes } from "@/lib/export/safe-names"
import { blobZipSink, ZipStreamWriter } from "@/lib/export/zip-stream"

/** The checksum lives with the one zip writer (AQU-2838). */
export { crc32 } from "@/lib/export/zip-stream"

export interface ZipStoreEntry {
  /** Path inside the archive, with `/` between folders. */
  name: string
  data: Blob
}

export interface ZipStoreOptions {
  /** How many bytes are read at a time for the checksum. */
  readChunkBytes?: number
  /** Sizes and offsets at or past this are written in ZIP64 form. For tests. */
  zip64At?: number
  signal?: AbortSignal
  onProgress?: (doneBytes: number, totalBytes: number) => void
}

/** The entries as one stored zip, built as a Blob in parts. Entry names
 *  must be unique. AQU-2838: the one zip writer (`ZipStreamWriter`), over a
 *  Blob sink; Audio by line hands it each file as it is written instead. */
export async function zipStore(entries: readonly ZipStoreEntry[], opts: ZipStoreOptions = {}): Promise<Blob> {
  const totalBytes = entries.reduce((n, e) => n + e.data.size, 0)
  const zip = new ZipStreamWriter(blobZipSink(), {
    readChunkBytes: opts.readChunkBytes,
    zip64At: opts.zip64At,
    signal: opts.signal,
    onRead: opts.onProgress ? (done) => opts.onProgress!(done, totalBytes) : undefined,
  })
  for (const entry of entries) await zip.add(entry.name, entry.data)
  return (await zip.finish())!
}

/**
 * Entry names made safe to unpack and unique. AQU-2488 (review, Nov 9): every
 * name goes through `safeEntryPath` (no Windows device names, no trailing dots
 * or spaces, no control or bidirectional-control characters, no part over
 * 200 UTF-8 bytes), and uniqueness is blind to case AND to how accents are
 * encoded: two such paths are one file once the zip is unpacked on macOS or
 * Windows. The second gets `_2` before its extension, still within the
 * length.
 */
export function uniqueEntryNames(): (name: string) => string {
  const used = new Set<string>()
  return (name) => {
    const safe = safeEntryPath(name)
    let out = safe
    if (used.has(entryKey(out))) {
      const slash = safe.lastIndexOf("/")
      const dot = safe.lastIndexOf(".")
      const cut = dot > slash + 1 ? dot : safe.length
      const dir = safe.slice(0, slash + 1)
      const stem = safe.slice(slash + 1, cut)
      const ext = safe.slice(cut)
      let n = 2
      do {
        const suffix = `_${n}`
        out = `${dir}${cutToBytes(stem, MAX_ENTRY_PART_BYTES - utf8Bytes(ext) - utf8Bytes(suffix))}${suffix}${ext}`
        n += 1
      } while (used.has(entryKey(out)))
    }
    used.add(entryKey(out))
    return out
  }
}
