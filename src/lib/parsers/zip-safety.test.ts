import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { buildLyingZip } from "./__fixtures__/lying-zip"
import { assertSafeZipArchive } from "./zip-safety"

function fakeArchive(entries: Array<{
  name: string
  compressed: number
  uncompressed: number
  unsafeOriginalName?: string
}>): JSZip {
  return {
    files: Object.fromEntries(entries.map((entry) => [entry.name, {
      dir: false,
      name: entry.name,
      ...(entry.unsafeOriginalName ? { unsafeOriginalName: entry.unsafeOriginalName } : {}),
      _data: { compressedSize: entry.compressed, uncompressedSize: entry.uncompressed },
    }])),
  } as unknown as JSZip
}

describe("assertSafeZipArchive", () => {
  it("accepts ordinary loaded archive metadata", () => {
    expect(() => assertSafeZipArchive(fakeArchive([
      { name: "word/document.xml", compressed: 100, uncompressed: 300 },
    ]), "DOCX file")).not.toThrow()
  })

  it("rejects an unsafe path before reading a member", () => {
    expect(() => assertSafeZipArchive(fakeArchive([
      { name: "evil.txt", unsafeOriginalName: "../../evil.txt", compressed: 10, uncompressed: 10 },
    ]), "archive")).toThrow(/unsafe archive path/i)
  })

  it("rejects extreme expansion before reading a member", () => {
    expect(() => assertSafeZipArchive(fakeArchive([
      { name: "xl/worksheets/sheet1.xml", compressed: 1, uncompressed: 129 * 1024 * 1024 },
    ]), "XLSX workbook")).toThrow(/larger than 128 MB/i)
  })

  // AQU-1406: a Paratext export can carry a PTXprint helper whose size header
  // is unreadable. A member the importer never reads must not fail the archive.
  it("skips an optional entry with unreadable size metadata instead of failing", () => {
    const report = assertSafeZipArchive(fakeArchive([
      { name: "01GEN.SFM", compressed: 100, uncompressed: 300 },
      {
        name: "shared/ptxprint/Default/FRTlocal.sfm",
        compressed: 10,
        uncompressed: undefined as unknown as number,
      },
    ]), "Paratext ZIP", { isOptionalEntry: (name) => name.startsWith("shared/ptxprint/") })

    expect(report.skipped).toEqual(["shared/ptxprint/Default/FRTlocal.sfm"])
  })

  it("still fails when a required entry has unreadable size metadata", () => {
    expect(() => assertSafeZipArchive(fakeArchive([
      { name: "44ACTSibtatar.SFM", compressed: 10, uncompressed: undefined as unknown as number },
    ]), "Paratext ZIP", { isOptionalEntry: (name) => name.startsWith("shared/ptxprint/") }))
      .toThrow(/invalid size metadata: 44ACTSibtatar\.SFM/)
  })

  it("reports no skips and keeps every entry when all metadata is readable", () => {
    const report = assertSafeZipArchive(fakeArchive([
      { name: "01GEN.SFM", compressed: 100, uncompressed: 300 },
      { name: "Settings.xml", compressed: 10, uncompressed: 20 },
    ]), "Paratext ZIP", { isOptionalEntry: () => true })

    expect(report.skipped).toEqual([])
  })

  it("rejects an unsafe path even when the entry is optional", () => {
    expect(() => assertSafeZipArchive(fakeArchive([
      { name: "evil.txt", unsafeOriginalName: "../../evil.txt", compressed: 10, uncompressed: 10 },
    ]), "Paratext ZIP", { isOptionalEntry: () => true })).toThrow(/unsafe archive path/i)
  })

  it("rejects an extreme aggregate compression ratio", () => {
    expect(() => assertSafeZipArchive(fakeArchive([
      { name: "word/document.xml", compressed: 100, uncompressed: 100_001 },
    ]), "DOCX file")).toThrow(/unsafe compression ratio/i)
  })

  // The declared size is the uploader's claim. JSZip checks it only once the
  // whole member is in memory, so the guard has to stop the inflation itself.
  it("stops a member that inflates past its declared size, before it is all in memory", async () => {
    const bomb = await buildLyingZip({ "word/document.xml": new Uint8Array(64 * 1024 * 1024) }, 1_000)
    const archive = await JSZip.loadAsync(bomb)
    assertSafeZipArchive(archive, "DOCX file")

    let inflated = 0
    const entry = archive.file("word/document.xml")! as unknown as {
      _data: { compression: { uncompressWorker(): { push(chunk: { data: Uint8Array }): void } } }
    }
    const { compression } = entry._data
    entry._data.compression = {
      ...compression,
      uncompressWorker: () => {
        const worker = compression.uncompressWorker()
        const push = worker.push
        worker.push = (chunk) => {
          inflated += chunk.data.length
          push.call(worker, chunk)
        }
        return worker
      },
    }

    await expect(archive.file("word/document.xml")!.async("string")).rejects.toThrow(/past its declared size/i)
    // One 16 KB compressed read expands to at most ~16 MB.
    expect(inflated).toBeLessThan(20 * 1024 * 1024)
  })

  it("refuses a member that overruns by less than one read", async () => {
    const archive = await JSZip.loadAsync(await buildLyingZip({ "a.xml": new Uint8Array(5_000) }, 100))
    assertSafeZipArchive(archive, "archive")
    await expect(archive.file("a.xml")!.async("string")).rejects.toThrow(/past its declared size/i)
  })

  it("leaves honest members readable, repeatedly and through a re-zip", async () => {
    const text = "In the beginning. ".repeat(20_000)
    const source = new JSZip().file("a.xml", text).file("empty.xml", "")
    const archive = await JSZip.loadAsync(await source.generateAsync({ type: "arraybuffer", compression: "DEFLATE" }))
    assertSafeZipArchive(archive, "archive", { allowEmptyEntries: true })
    expect(await archive.file("a.xml")!.async("string")).toBe(text)
    expect(await archive.file("a.xml")!.async("string")).toBe(text)
    expect(await archive.file("empty.xml")!.async("string")).toBe("")
    const again = await JSZip.loadAsync(await archive.generateAsync({ type: "arraybuffer", compression: "STORE" }))
    expect(await again.file("a.xml")!.async("string")).toBe(text)
  })
})
