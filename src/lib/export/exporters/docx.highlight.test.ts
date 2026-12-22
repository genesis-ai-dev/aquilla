// A Word file's highlighting goes through import, AI drafting, the editor's
// HTML and the export like bold does. Editors highlight words as notes for a
// later pass. Before this, the export carried only b/i/u/s/sup/sub. A
// highlight survived only on words the translation repeated unchanged, or
// spread over a whole paragraph whose look it set, and anywhere else it was lost.
import { describe, it, expect } from "vitest"
import JSZip from "jszip"
import { exportDocx } from "./docx"
import { extractDocxStrings } from "@/lib/parsers/docx"
import { normalizeMarkedReply, parseMarkedHtml } from "@/lib/completion/docx-marks"
import { sanitizeEditorHtml } from "@/lib/richtext/editor-content"

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
const run = (text: string, rPr = "") => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`
const HL = (color: string) => `<w:rPr><w:highlight w:val="${color}"/></w:rPr>`

async function docx(body: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W}><w:body>${body}</w:body></w:document>`)
  return zip.generateAsync({ type: "arraybuffer" })
}

async function exported(raw: ArrayBuffer, cells: unknown[]): Promise<string> {
  const { blob } = await exportDocx(raw, cells as never)
  const out = await JSZip.loadAsync(await blob.arrayBuffer())
  return out.file("word/document.xml")!.async("string")
}

/** The runs of the output, as [text, highlight colour or null]. */
function runs(xml: string): [string, string | null][] {
  return [...xml.matchAll(/<w:r>(?:<w:rPr>([\s\S]*?)<\/w:rPr>)?<w:t[^>]*>([^<]*)<\/w:t><\/w:r>/g)].map((m) => [
    m[2],
    /<w:highlight w:val="([^"]+)"\/>/.exec(m[1] ?? "")?.[1] ?? null,
  ])
}

describe("Word highlighting", () => {
  it("is read on import as <mark>, and a highlight of none is no highlight", async () => {
    const raw = await docx(
      `<w:p>${run("Adapt ")}${run("this example", HL("yellow"))}${run(" for your region.")}</w:p>` +
        `<w:p>${run("Plain ", HL("none"))}${run("line.")}</w:p>`,
    )
    const lines = await extractDocxStrings(raw)
    expect(lines[0].originalHtml).toBe("Adapt <mark>this example</mark> for your region.")
    expect(lines[1].originalHtml).toBeUndefined()
  })

  it("is accepted from an AI draft and kept by the editor's HTML", () => {
    expect(parseMarkedHtml("Adaptez <mark>cet exemple</mark> à votre région.")).toEqual({
      text: "Adaptez cet exemple à votre région.",
      html: "Adaptez <mark>cet exemple</mark> à votre région.",
      marked: true,
    })
    expect(sanitizeEditorHtml("Adaptez <mark>cet exemple</mark>.")).toContain("<mark>cet exemple</mark>")
  })

  it("is written on the translation's own highlighted words, in the source's colour", async () => {
    const raw = await docx(`<w:p>${run("Adapt ")}${run("this example", HL("green"))}${run(" for your region.")}</w:p>`)
    const xml = await exported(raw, [
      { group: "g0", translated: "Adaptez cet exemple à votre région.", translatedHtml: "Adaptez <mark>cet exemple</mark> à votre région." },
    ])
    expect(runs(xml)).toEqual([
      ["Adaptez ", null],
      ["cet exemple", "green"],
      [" à votre région.", null],
    ])
  })

  it("does not spread over the paragraph when the source opens with it", async () => {
    const raw = await docx(`<w:p>${run("Note:", HL("yellow"))}${run(" use a local story here instead of this one.")}</w:p>`)
    const xml = await exported(raw, [
      { group: "g0", translated: "Remarque : utilisez ici une histoire locale.", translatedHtml: "<mark>Remarque :</mark> utilisez ici une histoire locale." },
    ])
    const out = runs(xml)
    expect(out.filter(([, color]) => color !== null).map(([text]) => text).join("")).toBe("Remarque :")
  })

  it("covers the whole translation when the whole source paragraph is highlighted", async () => {
    const raw = await docx(`<w:p>${run("Rewrite this whole paragraph for the new context.", HL("yellow"))}</w:p>`)
    const xml = await exported(raw, [
      { group: "g0", translated: "Réécrivez tout ce paragraphe.", translatedHtml: "<mark>Réécrivez tout ce paragraphe.</mark>" },
    ])
    expect(runs(xml)).toEqual([["Réécrivez tout ce paragraphe.", "yellow"]])
  })

  // Review of cc62fea70.
  it("is not read from a tracked change's old look (a highlight removed with Track Changes on)", async () => {
    const raw = await docx(
      `<w:p>${run("Plain ")}${run("word", '<w:rPr><w:rPrChange w:id="1" w:author="E"><w:rPr><w:highlight w:val="yellow"/><w:b/></w:rPr></w:rPrChange></w:rPr>')}${run(" end.")}</w:p>`,
    )
    expect((await extractDocxStrings(raw))[0].originalHtml).toBeUndefined()
  })

  it("is read from a Google Docs run shading, and written back as that shading", async () => {
    const shd = '<w:rPr><w:shd w:fill="ffff00" w:val="clear"/></w:rPr>'
    const raw = await docx(`<w:p>${run("Adapt ")}${run("this example", shd)}${run(" for your region.")}</w:p>`)
    expect((await extractDocxStrings(raw))[0].originalHtml).toBe("Adapt <mark>this example</mark> for your region.")
    const xml = await exported(raw, [
      { group: "g0", translated: "Adaptez cet exemple à votre région.", translatedHtml: "Adaptez <mark>cet exemple</mark> à votre région." },
    ])
    expect(xml).toMatch(/<w:shd w:fill="ffff00" w:val="clear"\/><\/w:rPr><w:t[^>]*>cet exemple</)
  })

  it("keeps each highlight's own colour, in order", async () => {
    const raw = await docx(`<w:p>${run("Check ")}${run("this", HL("green"))}${run(" and ")}${run("that", HL("red"))}${run(".")}</w:p>`)
    const xml = await exported(raw, [
      { group: "g0", translated: "Vérifiez ceci et cela.", translatedHtml: "Vérifiez <mark>ceci</mark> et <mark>cela</mark>." },
    ])
    expect(runs(xml).filter(([, c]) => c !== null)).toEqual([["ceci", "green"], ["cela", "red"]])
  })

  it("lets the translator clear part of a wholly highlighted paragraph", async () => {
    const raw = await docx(`<w:p>${run("Rewrite this whole paragraph.", HL("yellow"))}</w:p>`)
    const xml = await exported(raw, [
      { group: "g0", translated: "Réécrivez tout.", translatedHtml: "<mark>Réécrivez</mark> tout." },
    ])
    expect(runs(xml)).toEqual([["Réécrivez", "yellow"], [" tout.", null]])
  })

  it("writes run properties in schema order (highlight before underline)", async () => {
    const raw = await docx(`<w:p>${run("Plain text here.")}</w:p>`)
    const xml = await exported(raw, [
      { group: "g0", translated: "Texte simple ici.", translatedHtml: "<u><mark>Texte</mark></u> simple ici." },
    ])
    expect(xml).toContain('<w:highlight w:val="yellow"/><w:u w:val="single"/>')
  })

  it("a draft the checks refuse keeps its words, with no <mark> left as text", () => {
    const cell = {
      id: "c1",
      original: "Adapt this example.",
      originalHtml: "Adapt <mark>this example</mark>.",
      metadata: { aquillaImport: { sourceLocator: { kind: "package-block", memberPath: "word/document.xml", blockPath: "w:p[1]", segment: 1 } } },
    }
    const out = normalizeMarkedReply(cell, "Adaptez <mark>cet exemple</b>.")
    expect(JSON.stringify(out)).not.toContain("mark&gt;")
    expect(JSON.stringify(out)).not.toContain("<mark>cet")
  })
})
