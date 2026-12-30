// The exporters re-open the stored original, which is whatever the uploader
// sent. They hold it to the importers' archive limits before inflating it.
import { describe, expect, it } from "vitest"
import JSZip from "jszip"
import { buildLyingZip } from "@/lib/parsers/__fixtures__/lying-zip"
import { renderIdmlFlow } from "@/lib/document-preview/idml-flow"
import { exportDocxBytes } from "./docx"
import { exportPptx } from "./pptx"

const OPENERS = [
  { name: "exportDocxBytes", part: "word/document.xml", open: (b: ArrayBuffer) => exportDocxBytes(b, []) },
  { name: "exportPptx", part: "ppt/slides/slide1.xml", open: (b: ArrayBuffer) => exportPptx(b, []) },
  { name: "renderIdmlFlow", part: "designmap.xml", open: (b: ArrayBuffer) => renderIdmlFlow(b, (n) => n) },
]

describe.each(OPENERS)("$name on a hostile stored original", ({ part, open }) => {
  it("refuses a member declared larger than the limit", async () => {
    const bytes = await buildLyingZip({ [part]: new Uint8Array(1_000) }, 2_000_000_000)
    await expect(open(bytes)).rejects.toThrow(/larger than 128 MB/i)
  })

  it("refuses a member that inflates past its declared size", async () => {
    const bytes = await buildLyingZip({ [part]: new Uint8Array(1_000_000) }, 1_000)
    await expect(open(bytes)).rejects.toThrow(/past its declared size/i)
  })

  it("refuses an empty original", async () => {
    await expect(open(new ArrayBuffer(0))).rejects.toThrow(/is empty/i)
  })
})

it("still exports a Word file whose package holds an empty part, as the importer accepts", async () => {
  const zip = new JSZip()
    .file("word/document.xml", '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>')
    .file("docProps/empty.xml", "")
  await expect(exportDocxBytes(await zip.generateAsync({ type: "arraybuffer" }), [])).resolves.toBeDefined()
})
