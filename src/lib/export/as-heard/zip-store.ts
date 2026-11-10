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

import { MAX_ENTRY_PART_BYTES, cutToBytes, entryKey, safeEntryPath, utf8Bytes, type SafeEntryPathOptions } from "@/lib/export/safe-names"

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

const READ_CHUNK = 4 * 1024 * 1024
const U32_MAX = 0xffffffff
const U16_MAX = 0xffff

let crcTable: Uint32Array | null = null

function table(): Uint32Array {
  if (crcTable) return crcTable
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  crcTable = t
  return t
}

/** CRC-32 carried across chunks: start from 0, feed each chunk's result in. */
export function crc32(bytes: Uint8Array, seed = 0): number {
  const t = table()
  let c = (seed ^ 0xffffffff) >>> 0
  for (let i = 0; i < bytes.length; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

async function blobCrc32(blob: Blob, chunk: number, onRead: (n: number) => void, signal?: AbortSignal): Promise<number> {
  let crc = 0
  for (let at = 0; at < blob.size; at += chunk) {
    if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError")
    const bytes = new Uint8Array(await blob.slice(at, Math.min(blob.size, at + chunk)).arrayBuffer())
    crc = crc32(bytes, crc)
    onRead(bytes.length)
  }
  return crc
}

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

function setU64(view: DataView, at: number, value: number): void {
  view.setUint32(at, value >>> 0, true)
  view.setUint32(at + 4, Math.floor(value / 0x1_0000_0000), true)
}

interface Written {
  name: Uint8Array
  crc: number
  size: number
  offset: number
}

/** The entries as one stored zip. Entry names must be unique. */
export async function zipStore(entries: readonly ZipStoreEntry[], opts: ZipStoreOptions = {}): Promise<Blob> {
  const chunk = opts.readChunkBytes ?? READ_CHUNK
  const big = opts.zip64At ?? U32_MAX
  const now = dosTime(new Date())
  const encoder = new TextEncoder()
  const parts: BlobPart[] = []
  const written: Written[] = []
  const totalBytes = entries.reduce((n, e) => n + e.data.size, 0)
  let doneBytes = 0
  let offset = 0
  const push = (part: ArrayBuffer | Blob): void => {
    parts.push(part)
    offset += part instanceof Blob ? part.size : part.byteLength
  }

  for (const entry of entries) {
    const name = encoder.encode(entry.name)
    const size = entry.data.size
    const crc = await blobCrc32(entry.data, chunk, (n) => {
      doneBytes += n
      opts.onProgress?.(doneBytes, totalBytes)
    }, opts.signal)
    const zip64 = size >= big
    const extra = zip64 ? 20 : 0
    const head = new ArrayBuffer(30 + name.length + extra)
    const v = new DataView(head)
    v.setUint32(0, 0x04034b50, true)
    v.setUint16(4, zip64 ? 45 : 20, true)
    v.setUint16(6, 0x0800, true) // names are UTF-8
    v.setUint16(8, 0, true) // stored
    v.setUint16(10, now.time, true)
    v.setUint16(12, now.date, true)
    v.setUint32(14, crc, true)
    v.setUint32(18, zip64 ? U32_MAX : size, true)
    v.setUint32(22, zip64 ? U32_MAX : size, true)
    v.setUint16(26, name.length, true)
    v.setUint16(28, extra, true)
    new Uint8Array(head, 30, name.length).set(name)
    if (zip64) {
      const at = 30 + name.length
      v.setUint16(at, 0x0001, true)
      v.setUint16(at + 2, 16, true)
      setU64(v, at + 4, size)
      setU64(v, at + 12, size)
    }
    written.push({ name, crc, size, offset })
    push(head)
    push(entry.data)
  }

  const dirStart = offset
  for (const w of written) {
    const bigSize = w.size >= big
    const bigOffset = w.offset >= big
    const extra = bigSize || bigOffset ? 4 + (bigSize ? 16 : 0) + (bigOffset ? 8 : 0) : 0
    const rec = new ArrayBuffer(46 + w.name.length + extra)
    const v = new DataView(rec)
    v.setUint32(0, 0x02014b50, true)
    v.setUint16(4, 45, true)
    v.setUint16(6, extra ? 45 : 20, true)
    v.setUint16(8, 0x0800, true)
    v.setUint16(10, 0, true)
    v.setUint16(12, now.time, true)
    v.setUint16(14, now.date, true)
    v.setUint32(16, w.crc, true)
    v.setUint32(20, bigSize ? U32_MAX : w.size, true)
    v.setUint32(24, bigSize ? U32_MAX : w.size, true)
    v.setUint16(28, w.name.length, true)
    v.setUint16(30, extra, true)
    v.setUint32(42, bigOffset ? U32_MAX : w.offset, true)
    new Uint8Array(rec, 46, w.name.length).set(w.name)
    if (extra) {
      let at = 46 + w.name.length
      v.setUint16(at, 0x0001, true)
      v.setUint16(at + 2, extra - 4, true)
      at += 4
      if (bigSize) {
        setU64(v, at, w.size)
        setU64(v, at + 8, w.size)
        at += 16
      }
      if (bigOffset) setU64(v, at, w.offset)
    }
    push(rec)
  }
  const dirSize = offset - dirStart

  const needs64 = written.length > U16_MAX || dirStart >= big || dirSize >= big || written.some((w) => w.size >= big || w.offset >= big)
  if (needs64) {
    const end64At = offset
    const end64 = new ArrayBuffer(56)
    const v = new DataView(end64)
    v.setUint32(0, 0x06064b50, true)
    setU64(v, 4, 44)
    v.setUint16(12, 45, true)
    v.setUint16(14, 45, true)
    setU64(v, 24, written.length)
    setU64(v, 32, written.length)
    setU64(v, 40, dirSize)
    setU64(v, 48, dirStart)
    push(end64)
    const locator = new ArrayBuffer(20)
    const lv = new DataView(locator)
    lv.setUint32(0, 0x07064b50, true)
    setU64(lv, 8, end64At)
    lv.setUint32(16, 1, true)
    push(locator)
  }
  const end = new ArrayBuffer(22)
  const ev = new DataView(end)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, Math.min(written.length, U16_MAX), true)
  ev.setUint16(10, Math.min(written.length, U16_MAX), true)
  ev.setUint32(12, needs64 ? U32_MAX : dirSize, true)
  ev.setUint32(16, needs64 ? U32_MAX : dirStart, true)
  push(end)

  return new Blob(parts, { type: "application/zip" })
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
export function uniqueEntryNames(opts: Pick<SafeEntryPathOptions, "keepStemEnds"> = {}): (name: string) => string {
  const used = new Set<string>()
  return (name) => {
    const safe = safeEntryPath(name, opts)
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
