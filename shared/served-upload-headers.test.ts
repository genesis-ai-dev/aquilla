// OPSEC review 2026-12-28 (OPS-68): the rule these tests pin is that bytes a
// user uploaded never go back to a browser as active content.
import { describe, expect, it } from "vitest"
import {
  SERVABLE_UPLOAD_CONTENT_TYPES,
  servedUploadContentType,
  servedUploadHeaders,
  uploadAttachmentDisposition,
} from "./served-upload-headers"

describe("servedUploadContentType", () => {
  it("drops every type a browser renders as markup", () => {
    for (const type of [
      "text/html",
      "TEXT/HTML",
      "text/html; charset=utf-8",
      "application/xhtml+xml",
      "image/svg+xml",
      "text/xml",
      "application/xml",
      "application/javascript",
      "text/javascript",
    ]) {
      expect(servedUploadContentType(type), type).toBe("application/octet-stream")
    }
  })

  it("keeps a type it is willing to name, normalised", () => {
    expect(servedUploadContentType("text/plain")).toBe("text/plain")
    expect(servedUploadContentType("Text/Plain; charset=UTF-8")).toBe("text/plain")
    expect(servedUploadContentType("application/pdf")).toBe("application/pdf")
  })

  it("treats absent and empty as unknown", () => {
    expect(servedUploadContentType(null)).toBe("application/octet-stream")
    expect(servedUploadContentType(undefined)).toBe("application/octet-stream")
    expect(servedUploadContentType("")).toBe("application/octet-stream")
    expect(servedUploadContentType("   ")).toBe("application/octet-stream")
  })

  it("names no markup type in the allow-list itself", () => {
    // The guard above tests the types this pass thought of; this one holds for
    // the ones it did not, so a later entry cannot reopen the hole.
    for (const type of SERVABLE_UPLOAD_CONTENT_TYPES) {
      expect(type, type).toBe(type.toLowerCase())
      expect(type.includes(";"), type).toBe(false)
      // The subtype decides how a browser treats it, so test the subtype, not
      // the string: `…officedocument.wordprocessingml.document` carries "xml"
      // in a vendor name and is a zip, while `image/svg+xml` is markup.
      const subtype = type.slice(type.indexOf("/") + 1)
      expect(subtype === "xml" || subtype.endsWith("+xml"), type).toBe(false)
      expect(/html|javascript|ecmascript/.test(subtype), type).toBe(false)
    }
  })
})

describe("uploadAttachmentDisposition", () => {
  it("is always an attachment", () => {
    expect(uploadAttachmentDisposition("notes.txt")).toBe(
      "attachment; filename*=UTF-8''notes.txt",
    )
  })

  it("leaves nothing in the header value that could end the header", () => {
    const hostile = 'a"b\\c\r\nX-Evil: 1\u2028.txt'
    const value = uploadAttachmentDisposition(hostile)
    expect(value.startsWith("attachment; ")).toBe(true)
    expect(/["\\\r\n]/.test(value)).toBe(false)
  })

  it("keeps a name that is not ASCII, percent-encoded", () => {
    expect(uploadAttachmentDisposition("Études.docx")).toBe(
      "attachment; filename*=UTF-8''%C3%89tudes.docx",
    )
  })

  it("falls back to a name rather than an empty filename", () => {
    expect(uploadAttachmentDisposition("")).toBe("attachment; filename*=UTF-8''file")
    expect(uploadAttachmentDisposition(null)).toBe("attachment; filename*=UTF-8''file")
  })
})

describe("servedUploadHeaders", () => {
  it("neutralises a mislabelled upload in one call", () => {
    expect(servedUploadHeaders({ contentType: "text/html", fileName: "notes.txt" })).toEqual({
      "Content-Type": "application/octet-stream",
      "Content-Disposition": "attachment; filename*=UTF-8''notes.txt",
      "X-Content-Type-Options": "nosniff",
    })
  })
})
