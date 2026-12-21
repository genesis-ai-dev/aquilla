// AQU-2488: the zip an export is handed over in is stored, never packed in
// memory — and any unzip tool must still read it.

import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { crc32, uniqueEntryNames, zipStore } from "./zip-store"

const bytesOf = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 0xff)

describe("zipStore", () => {
  it("writes an archive a zip reader opens, names in their own script", async () => {
    const entries = [
      { name: "رواية/L0001_موسى.wav", data: new Blob([bytesOf(70_000, 1)]) },
      { name: "यीशु.wav", data: new Blob([bytesOf(10, 2)]) },
      { name: "manifest.csv", data: new Blob(["file,line\n"]) },
    ]
    const zip = await JSZip.loadAsync(await (await zipStore(entries, { readChunkBytes: 4096 })).arrayBuffer())
    expect(Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()).toEqual(entries.map((e) => e.name).sort())
    expect(await zip.file("رواية/L0001_موسى.wav")!.async("uint8array")).toEqual(bytesOf(70_000, 1))
    expect(await zip.file("manifest.csv")!.async("string")).toBe("file,line\n")
  })

  it("reads each entry a little at a time, and the checksum carries across the reads", async () => {
    const whole = bytesOf(10_000, 7)
    expect(crc32(whole.subarray(6000), crc32(whole.subarray(0, 6000)))).toBe(crc32(whole))
    // The well-known check value.
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926)
  })

  it("past 4 GB it switches to the ZIP64 form (forced small here), which a reader still opens", async () => {
    const entries = [
      { name: "a.wav", data: new Blob([bytesOf(5000, 3)]) },
      { name: "b.wav", data: new Blob([bytesOf(300, 4)]) },
    ]
    const blob = await zipStore(entries, { zip64At: 1000 })
    const zip = await JSZip.loadAsync(await blob.arrayBuffer())
    expect(await zip.file("a.wav")!.async("uint8array")).toEqual(bytesOf(5000, 3))
    expect(await zip.file("b.wav")!.async("uint8array")).toEqual(bytesOf(300, 4))
  })

  it("reports progress and stops when asked", async () => {
    const seen: number[] = []
    await zipStore([{ name: "a", data: new Blob([bytesOf(9000, 1)]) }], { readChunkBytes: 4000, onProgress: (d) => seen.push(d) })
    expect(seen).toEqual([4000, 8000, 9000])
    const stop = new AbortController()
    stop.abort()
    await expect(zipStore([{ name: "a", data: new Blob([bytesOf(10, 1)]) }], { signal: stop.signal })).rejects.toBeTruthy()
  })
})

describe("uniqueEntryNames", () => {
  it("keeps two files apart that differ only by case", () => {
    const claim = uniqueEntryNames()
    expect([claim("Spanish/L1.wav"), claim("spanish/l1.wav"), claim("Spanish/L1.wav"), claim("notes")]).toEqual([
      "Spanish/L1.wav", "spanish/l1_2.wav", "Spanish/L1_3.wav", "notes",
    ])
  })
})
