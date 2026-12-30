// AQU-2838 (slow machines): a zip written one entry at a time, so an export
// never holds every file at once.
//
// Each entry is written the moment its file is ready and then let go:
//
//   - to a file on disk, through the File System Access API's writable
//     stream, where the browser has `showSaveFilePicker` (Chrome, Edge);
//   - otherwise to a Blob built in parts: every few MB the parts so far are
//     folded into one Blob, which the browser may keep outside the page's
//     memory (Chrome spills large Blobs to disk), and the arrays are freed.
//
// This is the one zip writer of the audio exports: AQU-2488's `zipStore`
// (as-heard/zip-store.ts) is this writer over a Blob sink. An entry may be a
// Blob (the as-heard writers keep each file in blob storage), read only a few
// megabytes at a time for its checksum and then handed to the sink whole, or
// bytes. Entries are stored, never compressed (DEFLATE buys almost nothing on
// audio). Names are written as UTF-8. Archives or entries past 4 GB, or more
// than 65,535 entries, are written in the ZIP64 form every current unzip tool
// reads (AQU-2488).

/** Where the zip's bytes go, in order. */
export interface ZipSink {
  write(chunk: Uint8Array | Blob): Promise<void>
  /** The finished zip as a Blob, or null when it was written to disk. */
  close(): Promise<Blob | null>
  /** Stop and throw away what was written. */
  abort?(): Promise<void>
}

/** How much the Blob sink gathers before folding it into its Blob. */
const FOLD_BYTES = 8 * 1024 * 1024

/** A Blob built in parts, folded every FOLD_BYTES so the arrays can go. */
export function blobZipSink(type = "application/zip"): ZipSink {
  let folded: Blob = new Blob([], { type })
  let pending: BlobPart[] = []
  let pendingBytes = 0
  const fold = () => {
    if (pending.length === 0) return
    folded = new Blob([folded, ...pending], { type })
    pending = []
    pendingBytes = 0
  }
  return {
    async write(chunk) {
      pending.push(chunk as BlobPart)
      pendingBytes += chunk instanceof Blob ? chunk.size : chunk.byteLength
      if (pendingBytes >= FOLD_BYTES) fold()
    },
    async close() {
      fold()
      return folded
    },
  }
}

/** The part of a FileSystemWritableFileStream this writer uses. */
interface WritableFile {
  write(data: BufferSource | Blob): Promise<void>
  close(): Promise<void>
  abort(reason?: unknown): Promise<void>
}

/** Writes straight to a file the person picked; `close` returns null. */
export function fileZipSink(file: WritableFile): ZipSink {
  return {
    write: (chunk) => file.write(chunk as BufferSource | Blob),
    async close() {
      await file.close()
      return null
    },
    abort: () => file.abort().catch(() => {}),
  }
}

type SavePicker = (opts: {
  suggestedName?: string
  types?: { description?: string; accept: Record<string, string[]> }[]
}) => Promise<{ createWritable(): Promise<WritableFile> }>

/** Can this browser save straight to a file the person picks? */
export function canSaveToDisk(): boolean {
  return typeof window !== "undefined" && typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === "function"
}

/**
 * Asks where to save the zip (must run inside the click that asked for it).
 * Resolves to a sink, to "cancelled" when the person closed the picker, or
 * to null when this browser cannot (or the picker would not open): the caller
 * then builds the zip as a Blob.
 */
export async function pickZipFile(suggestedName: string): Promise<ZipSink | "cancelled" | null> {
  if (!canSaveToDisk()) return null
  const picker = (window as unknown as { showSaveFilePicker: SavePicker }).showSaveFilePicker
  try {
    const handle = await picker({ suggestedName, types: [{ description: "Zip", accept: { "application/zip": [".zip"] } }] })
    return fileZipSink(await handle.createWritable())
  } catch (err) {
    if ((err as { name?: string } | null)?.name === "AbortError") return "cancelled"
    return null
  }
}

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

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError")
}

async function blobCrc32(blob: Blob, chunk: number, onRead: (n: number) => void, signal?: AbortSignal): Promise<number> {
  let crc = 0
  for (let at = 0; at < blob.size; at += chunk) {
    throwIfAborted(signal)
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

const READ_CHUNK = 4 * 1024 * 1024
const U32_MAX = 0xffffffff
const U16_MAX = 0xffff

export interface ZipStreamOptions {
  /** How many bytes of a Blob entry are read at a time for its checksum. */
  readChunkBytes?: number
  /** Sizes and offsets at or past this are written in ZIP64 form. For tests. */
  zip64At?: number
  signal?: AbortSignal
  /** Bytes of entries read for their checksums so far, across the zip. */
  onRead?: (doneBytes: number) => void
}

interface Entry {
  name: Uint8Array
  crc: number
  size: number
  offset: number
}

/** A stored (uncompressed) zip, written entry by entry to a sink. */
export class ZipStreamWriter {
  private offset = 0
  private readBytes = 0
  private entries: Entry[] = []
  private readonly stamp = dosTime(new Date())
  private readonly sink: ZipSink
  private readonly opts: ZipStreamOptions

  constructor(sink: ZipSink, opts: ZipStreamOptions = {}) {
    this.sink = sink
    this.opts = opts
  }

  /** Bytes written so far. */
  get size(): number {
    return this.offset
  }

  private async push(part: Uint8Array | Blob): Promise<void> {
    await this.sink.write(part)
    this.offset += part instanceof Blob ? part.size : part.byteLength
  }

  /** Writes one file. Its data may be let go once this resolves. Entry names
   *  must be unique (`uniqueEntryNames`). */
  async add(path: string, data: Uint8Array | Blob): Promise<void> {
    const { signal } = this.opts
    throwIfAborted(signal)
    const big = this.opts.zip64At ?? U32_MAX
    const name = new TextEncoder().encode(path)
    const size = data instanceof Blob ? data.size : data.byteLength
    const onRead = (n: number) => {
      this.readBytes += n
      this.opts.onRead?.(this.readBytes)
    }
    let crc: number
    if (data instanceof Blob) crc = await blobCrc32(data, this.opts.readChunkBytes ?? READ_CHUNK, onRead, signal)
    else {
      crc = crc32(data)
      if (data.byteLength > 0) onRead(data.byteLength)
    }
    const zip64 = size >= big
    const extra = zip64 ? 20 : 0
    const head = new Uint8Array(30 + name.length + extra)
    const v = new DataView(head.buffer)
    v.setUint32(0, 0x04034b50, true)
    v.setUint16(4, zip64 ? 45 : 20, true) // version needed
    v.setUint16(6, 0x0800, true) // names are UTF-8
    v.setUint16(8, 0, true) // stored
    v.setUint16(10, this.stamp.time, true)
    v.setUint16(12, this.stamp.date, true)
    v.setUint32(14, crc, true)
    v.setUint32(18, zip64 ? U32_MAX : size, true)
    v.setUint32(22, zip64 ? U32_MAX : size, true)
    v.setUint16(26, name.length, true)
    v.setUint16(28, extra, true)
    head.set(name, 30)
    if (zip64) {
      const at = 30 + name.length
      v.setUint16(at, 0x0001, true)
      v.setUint16(at + 2, 16, true)
      setU64(v, at + 4, size)
      setU64(v, at + 12, size)
    }
    this.entries.push({ name, crc, size, offset: this.offset })
    await this.push(head)
    if (size > 0) await this.push(data)
  }

  /** Writes the central directory and closes the sink. */
  async finish(): Promise<Blob | null> {
    const big = this.opts.zip64At ?? U32_MAX
    const dirStart = this.offset
    for (const e of this.entries) {
      const bigSize = e.size >= big
      const bigOffset = e.offset >= big
      const extra = bigSize || bigOffset ? 4 + (bigSize ? 16 : 0) + (bigOffset ? 8 : 0) : 0
      const rec = new Uint8Array(46 + e.name.length + extra)
      const v = new DataView(rec.buffer)
      v.setUint32(0, 0x02014b50, true)
      v.setUint16(4, 45, true) // made by
      v.setUint16(6, extra ? 45 : 20, true) // needed
      v.setUint16(8, 0x0800, true)
      v.setUint16(10, 0, true)
      v.setUint16(12, this.stamp.time, true)
      v.setUint16(14, this.stamp.date, true)
      v.setUint32(16, e.crc, true)
      v.setUint32(20, bigSize ? U32_MAX : e.size, true)
      v.setUint32(24, bigSize ? U32_MAX : e.size, true)
      v.setUint16(28, e.name.length, true)
      v.setUint16(30, extra, true)
      // comment, disk, internal and external attributes: 0
      v.setUint32(42, bigOffset ? U32_MAX : e.offset, true)
      rec.set(e.name, 46)
      if (extra) {
        let at = 46 + e.name.length
        v.setUint16(at, 0x0001, true)
        v.setUint16(at + 2, extra - 4, true)
        at += 4
        if (bigSize) {
          setU64(v, at, e.size)
          setU64(v, at + 8, e.size)
          at += 16
        }
        if (bigOffset) setU64(v, at, e.offset)
      }
      await this.push(rec)
    }
    const dirSize = this.offset - dirStart
    const count = this.entries.length
    const needs64 = count > U16_MAX || dirStart >= big || dirSize >= big || this.entries.some((e) => e.size >= big || e.offset >= big)
    if (needs64) {
      const end64At = this.offset
      const end64 = new Uint8Array(56)
      const v = new DataView(end64.buffer)
      v.setUint32(0, 0x06064b50, true)
      setU64(v, 4, 44)
      v.setUint16(12, 45, true)
      v.setUint16(14, 45, true)
      setU64(v, 24, count)
      setU64(v, 32, count)
      setU64(v, 40, dirSize)
      setU64(v, 48, dirStart)
      await this.push(end64)
      const locator = new Uint8Array(20)
      const lv = new DataView(locator.buffer)
      lv.setUint32(0, 0x07064b50, true)
      setU64(lv, 8, end64At)
      lv.setUint32(16, 1, true)
      await this.push(locator)
    }
    const end = new Uint8Array(22)
    const ev = new DataView(end.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(8, Math.min(count, U16_MAX), true)
    ev.setUint16(10, Math.min(count, U16_MAX), true)
    ev.setUint32(12, needs64 ? U32_MAX : dirSize, true)
    ev.setUint32(16, needs64 ? U32_MAX : dirStart, true)
    await this.push(end)
    return this.sink.close()
  }

  async abort(): Promise<void> {
    await this.sink.abort?.()
  }
}
