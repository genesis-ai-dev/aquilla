/**
 * AQU-2838 (slow networks): the app may send a Knowledge Base PDF's text
 * gzipped, as a `textGz` file part, in place of the `text` field. An old page
 * still sends `text`. Only as much is unzipped as the route keeps, so a tiny
 * zip that unpacks to gigabytes stops early; a part that is not gzip reads as
 * no text, which the app answers by sending the plain text.
 */

import { describe, expect, it } from "vitest"
import { MAX_KB_TEXT_CHARS } from "../../../db/shared/knowledge"
import { gunzipText, readPdfForm } from "../routes/knowledge"

const gzip = (text: string) => new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).blob()

function formRequest(parts: Record<string, string | Blob>) {
  const fd = new FormData()
  fd.append("file", new Blob([new TextEncoder().encode("%PDF-1.7\n")]), "a.pdf")
  for (const [k, v] of Object.entries(parts)) {
    if (typeof v === "string") fd.append(k, v)
    else fd.append(k, v, `${k}.gz`)
  }
  return new Request("http://x/", { method: "POST", body: fd })
}

describe("a PDF upload's gzipped text", () => {
  it("is read in place of the text field, with LF line ends", async () => {
    const req = formRequest({ textGz: await gzip("Писание\r\nи предание") })
    const read = await readPdfForm(req.headers, req.body)
    expect(read).toMatchObject({ ok: true, text: "Писание\nи предание" })
  })

  it("loses to a plain text field when both come", async () => {
    const req = formRequest({ text: "plain", textGz: await gzip("zipped") })
    expect(await readPdfForm(req.headers, req.body)).toMatchObject({ ok: true, text: "plain" })
  })

  it("is no text when the part is not gzip", async () => {
    const req = formRequest({ textGz: new Blob(["not gzip"]) })
    expect(await readPdfForm(req.headers, req.body)).toEqual({ ok: false, reason: "no-text" })
  })

  it("stops unzipping past what the route keeps", async () => {
    const huge = await gzip("a".repeat(8 * (MAX_KB_TEXT_CHARS + 1)))
    expect(huge.size).toBeLessThan(200_000)
    const out = await gunzipText(huge, 1_000)
    expect(out!.length).toBeGreaterThan(1_000)
    expect(out!.length).toBeLessThan(1_000 + 1_000_000)
  })
})
