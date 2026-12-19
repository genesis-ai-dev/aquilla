// AQU-2489 (Sam, Nov 9): the two ready-made places a file's bytes can go.

import { describe, it, expect, expectTypeOf } from "vitest"
import { createBlobSink, fileStreamSink, type PositionedWriter, type SinkBytes } from "./sink"
import { openWavWriter } from "./wav-writer"
import { memorySink, noise } from "./__test__/helpers"

const bytesOf = (...values: number[]): SinkBytes => new Uint8Array(values)

describe("createBlobSink", () => {
  it("joins the writes in order and reports the length as it goes", async () => {
    const sink = createBlobSink()
    sink.write(bytesOf(1, 2, 3))
    sink.write(bytesOf())
    sink.write(bytesOf(4, 5))
    expect(sink.byteLength).toBe(5)
    const blob = sink.toBlob("audio/wav")
    expect(blob.type).toBe("audio/wav")
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3, 4, 5])
  })

  it("a patch replaces only its own bytes, even across the join between two writes", async () => {
    const sink = createBlobSink()
    sink.write(bytesOf(1, 2, 3))
    sink.write(bytesOf(4, 5, 6))
    sink.write(bytesOf(7, 8, 9))
    sink.patch(2, bytesOf(30, 40, 50, 60, 70))
    sink.patch(0, bytesOf(10))
    expect(sink.byteLength).toBe(9)
    expect([...new Uint8Array(await sink.toBlob("x/y").arrayBuffer())]).toEqual([10, 2, 30, 40, 50, 60, 70, 8, 9])
  })

  it("refuses a patch that reaches past what has been written", () => {
    const sink = createBlobSink()
    sink.write(bytesOf(1, 2, 3))
    expect(() => sink.patch(2, bytesOf(9, 9))).toThrow(RangeError)
    expect(() => sink.patch(-1, bytesOf(9))).toThrow(RangeError)
  })

  it("a WAV written through it is the same file as one written to memory", async () => {
    const format = { container: "wav", bitDepth: 24, sampleRate: 44100, channels: 2 } as const
    const audio = noise(5001, 9)
    const memory = memorySink()
    const blobs = createBlobSink()
    for (const sink of [memory, blobs]) {
      const writer = await openWavWriter(format, sink)
      await writer.write([audio.subarray(0, 1234)])
      await writer.write([audio.subarray(1234)])
      await writer.close()
    }
    expect(new Uint8Array(await blobs.toBlob("audio/wav").arrayBuffer())).toEqual(memory.bytes())
  })
})

describe("fileStreamSink", () => {
  /** What a FileSystemWritableFileStream does with positioned writes. */
  function fakeStream() {
    const file: number[] = []
    const calls: { position: number; length: number }[] = []
    return {
      file,
      calls,
      stream: {
        async write(chunk: { type: "write"; position: number; data: SinkBytes }) {
          calls.push({ position: chunk.position, length: chunk.data.byteLength })
          chunk.data.forEach((b, i) => {
            file[chunk.position + i] = b
          })
        },
      },
    }
  }

  it("every write names its position, so a patch never moves where the next append lands", async () => {
    const { file, calls, stream } = fakeStream()
    const sink = fileStreamSink(stream)
    await sink.write(bytesOf(1, 2, 3, 4))
    await sink.patch(1, bytesOf(20, 30))
    await sink.write(bytesOf(5, 6))
    expect(calls).toEqual([
      { position: 0, length: 4 },
      { position: 1, length: 2 },
      { position: 4, length: 2 },
    ])
    expect(file).toEqual([1, 20, 30, 4, 5, 6])
    expect(sink.byteLength).toBe(6)
  })

  it("two writes started back to back still land one after the other", async () => {
    const { file, stream } = fakeStream()
    const sink = fileStreamSink(stream)
    await Promise.all([sink.write(bytesOf(1, 2)), sink.write(bytesOf(3, 4))])
    expect(file).toEqual([1, 2, 3, 4])
  })

  it("the browser's real file stream is something it accepts (checked by the type checker)", () => {
    expectTypeOf<FileSystemWritableFileStream>().toExtend<PositionedWriter>()
  })

  it("refuses a patch past the end", async () => {
    const sink = fileStreamSink(fakeStream().stream)
    await sink.write(bytesOf(1, 2))
    await expect(sink.patch(1, bytesOf(9, 9))).rejects.toThrow(RangeError)
  })
})
