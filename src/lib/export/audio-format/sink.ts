// AQU-2489 (Sam, Nov 9): where an audio file's bytes go while it is written.
//
// The format writers never hold a whole file. They hand bytes to a sink in
// order, as they are made, and at close they go back ONCE to fill in the size
// fields a header cannot know until the end. So a sink needs two things:
// append, and overwrite-at-a-position. Anything that can do both can take a
// 3.5-hour mix: a file on disk, browser blob storage, or (in tests) memory.

/** Bytes handed to a sink. Pinned to a plain ArrayBuffer because a
 *  SharedArrayBuffer-backed view cannot go into a Blob or a file write. */
export type SinkBytes = Uint8Array<ArrayBuffer>

export interface ByteSink {
  /** Append at the end of the file. The sink OWNS `bytes` from here on: the
   *  writers never touch a buffer again after handing it over, so a sink may
   *  keep it without copying. */
  write(bytes: SinkBytes): void | Promise<void>
  /** Overwrite bytes that were already written, starting at `position`. Only
   *  called at close, a handful of times, and never past the end. */
  patch(position: number, bytes: SinkBytes): void | Promise<void>
}

export interface BlobSink extends ByteSink {
  /** Bytes written so far. */
  readonly byteLength: number
  /** The finished file. Call after the encoder's close(). */
  toBlob(mimeType: string): Blob
}

/**
 * A sink that keeps the file as Blob parts.
 *
 * Each write becomes its own Blob straight away, which is what moves the bytes
 * out of the JS heap in a browser (the same trick `encodeWavPcm16Blobs` relies
 * on, AQU-1862): the tab holds one chunk at a time however long the file is.
 * A patch swaps the affected part for one stitched from its untouched slices
 * and the new bytes, so no audio is ever read back in.
 */
export function createBlobSink(): BlobSink {
  const parts: Blob[] = []
  let length = 0
  return {
    get byteLength() {
      return length
    },
    write(bytes) {
      if (bytes.byteLength === 0) return
      parts.push(new Blob([bytes]))
      length += bytes.byteLength
    },
    patch(position, bytes) {
      if (position < 0 || position + bytes.byteLength > length) {
        throw new RangeError("audio-format sink: patch outside the bytes written so far")
      }
      let partStart = 0
      let from = position
      let remaining = bytes
      for (let i = 0; i < parts.length && remaining.byteLength > 0; i += 1) {
        const part = parts[i]!
        const partEnd = partStart + part.size
        if (from < partEnd) {
          const at = from - partStart
          const take = Math.min(remaining.byteLength, part.size - at)
          parts[i] = new Blob([part.slice(0, at), remaining.subarray(0, take), part.slice(at + take)])
          remaining = remaining.subarray(take)
          from += take
        }
        partStart = partEnd
      }
    },
    toBlob(mimeType) {
      return new Blob(parts, { type: mimeType })
    },
  }
}

/** The part of `FileSystemWritableFileStream` this needs: a positioned write.
 *  Structural, so an OPFS or save-picker stream fits, and so does a test fake. */
export interface PositionedWriter {
  write(chunk: { type: "write"; position: number; data: SinkBytes }): Promise<void>
}

/**
 * A sink over a file stream that takes positioned writes (a
 * `FileSystemWritableFileStream` from the save picker or OPFS).
 *
 * Every write names its position, appends included, so going back to patch a
 * header can never leave the stream's cursor in the middle of the audio.
 * Closing the stream stays with whoever opened it.
 */
export function fileStreamSink(stream: PositionedWriter): ByteSink & { readonly byteLength: number } {
  let length = 0
  return {
    get byteLength() {
      return length
    },
    async write(bytes) {
      const position = length
      // Counted before the await: the writers queue their writes in order, and
      // the next one must land after this one even while this is in flight.
      length += bytes.byteLength
      await stream.write({ type: "write", position, data: bytes })
    },
    async patch(position, bytes) {
      if (position < 0 || position + bytes.byteLength > length) {
        throw new RangeError("audio-format sink: patch outside the bytes written so far")
      }
      await stream.write({ type: "write", position, data: bytes })
    },
  }
}
