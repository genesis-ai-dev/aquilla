// AQU-2838 (slow machines): a zip written one entry at a time, so an export
// never holds every file at once.
//
// JSZip needs every entry added before it generates, and then builds the
// whole archive again as a Blob: an 800-line WAV export held about 770 MB in
// JSZip plus the finished Blob, which an iPad cannot. Here each entry is
// written the moment its bytes are ready and then let go:
//
//   - to a file on disk, through the File System Access API's writable
//     stream, where the browser has `showSaveFilePicker` (Chrome, Edge);
//   - otherwise to a Blob built in parts: every few MB the parts so far are
//     folded into one Blob, which the browser may keep outside the page's
//     memory (Chrome spills large Blobs to disk), and the arrays are freed.
//
// Entries are stored, never compressed (the audio exports already chose
// STORE: DEFLATE buys almost nothing on audio). No zip64: like JSZip before
// it, an archive must stay under 4 GB, and the export's size budget keeps it
// well under that.

/** Where the zip's bytes go, in order. */
export interface ZipSink {
  write(chunk: Uint8Array): Promise<void>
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
      pendingBytes += chunk.byteLength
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
    write: (chunk) => file.write(chunk as BufferSource),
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

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosTime(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: (Math.max(0, d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

const MAX_32 = 0xffffffff

interface Entry {
  name: Uint8Array
  crc: number
  size: number
  offset: number
}

/** A stored (uncompressed) zip, written entry by entry to a sink. */
export class ZipStreamWriter {
  private offset = 0
  private entries: Entry[] = []
  private readonly stamp = dosTime(new Date())

  private readonly sink: ZipSink

  constructor(sink: ZipSink) {
    this.sink = sink
  }

  /** Bytes written so far. */
  get size(): number {
    return this.offset
  }

  /** Writes one file. The bytes may be let go once this resolves. */
  async add(path: string, bytes: Uint8Array): Promise<void> {
    const name = new TextEncoder().encode(path)
    const crc = crc32(bytes)
    if (this.offset + 30 + name.length + bytes.length > MAX_32 || this.entries.length >= 0xffff) {
      throw new Error("zip: past 4 GB or 65,535 files, which needs zip64")
    }
    const head = new Uint8Array(30 + name.length)
    const v = new DataView(head.buffer)
    v.setUint32(0, 0x04034b50, true)
    v.setUint16(4, 20, true) // version needed
    v.setUint16(6, 0x0800, true) // names are UTF-8
    v.setUint16(8, 0, true) // stored
    v.setUint16(10, this.stamp.time, true)
    v.setUint16(12, this.stamp.date, true)
    v.setUint32(14, crc, true)
    v.setUint32(18, bytes.length, true)
    v.setUint32(22, bytes.length, true)
    v.setUint16(26, name.length, true)
    v.setUint16(28, 0, true)
    head.set(name, 30)
    this.entries.push({ name, crc, size: bytes.length, offset: this.offset })
    await this.sink.write(head)
    await this.sink.write(bytes)
    this.offset += head.length + bytes.length
  }

  /** Writes the central directory and closes the sink. */
  async finish(): Promise<Blob | null> {
    const start = this.offset
    let dirSize = 0
    for (const e of this.entries) {
      const rec = new Uint8Array(46 + e.name.length)
      const v = new DataView(rec.buffer)
      v.setUint32(0, 0x02014b50, true)
      v.setUint16(4, 20, true) // made by
      v.setUint16(6, 20, true) // needed
      v.setUint16(8, 0x0800, true)
      v.setUint16(10, 0, true)
      v.setUint16(12, this.stamp.time, true)
      v.setUint16(14, this.stamp.date, true)
      v.setUint32(16, e.crc, true)
      v.setUint32(20, e.size, true)
      v.setUint32(24, e.size, true)
      v.setUint16(28, e.name.length, true)
      // extra, comment, disk, internal attrs: 0
      v.setUint32(38, 0, true) // external attrs
      v.setUint32(42, e.offset, true)
      rec.set(e.name, 46)
      await this.sink.write(rec)
      dirSize += rec.length
    }
    const end = new Uint8Array(22)
    const v = new DataView(end.buffer)
    v.setUint32(0, 0x06054b50, true)
    v.setUint16(8, this.entries.length, true)
    v.setUint16(10, this.entries.length, true)
    v.setUint32(12, dirSize, true)
    v.setUint32(16, start, true)
    await this.sink.write(end)
    this.offset += dirSize + end.length
    return this.sink.close()
  }

  async abort(): Promise<void> {
    await this.sink.abort?.()
  }
}
