import { describe, expect, it } from "vitest"
import { orgImageSrc } from "@/lib/frontier/org-image-src"
import { FRONTIER_BASE } from "@/lib/frontier/auth"
import { centredSquare, ORG_IMAGE_MAX_BYTES, orgImageProblem, prepareOrgImage } from "./org-image-resize"

describe("orgImageProblem", () => {
  it("takes PNG, JPEG and WebP up to the server's cap", () => {
    expect(orgImageProblem({ type: "image/png", size: 10, name: "a.png" })).toBeNull()
    expect(orgImageProblem({ type: "image/jpeg", size: ORG_IMAGE_MAX_BYTES, name: "a.jpg" })).toBeNull()
    expect(orgImageProblem({ type: "image/webp", size: 1, name: "a.webp" })).toBeNull()
  })
  it("goes by the name when the browser gave the file no type", () => {
    expect(orgImageProblem({ type: "", size: 10, name: "Logo.JPEG" })).toBeNull()
    expect(orgImageProblem({ type: "", size: 10, name: "logo.gif" })).toBe("unsupported_type")
  })
  it("names what is wrong with anything else", () => {
    expect(orgImageProblem({ type: "image/svg+xml", size: 10, name: "a.png" })).toBe("unsupported_type")
    expect(orgImageProblem({ type: "image/gif", size: 10, name: "a.gif" })).toBe("unsupported_type")
    expect(orgImageProblem({ type: "image/png", size: ORG_IMAGE_MAX_BYTES + 1, name: "a.png" })).toBe("file_too_large")
  })
})

describe("centredSquare", () => {
  it("crops the middle of a wide, a tall and a square picture", () => {
    expect(centredSquare(400, 200)).toEqual([100, 0, 200])
    expect(centredSquare(200, 401)).toEqual([0, 100, 200])
    expect(centredSquare(64, 64)).toEqual([0, 0, 64])
  })
})

describe("prepareOrgImage", () => {
  it("refuses a type the server won't take before decoding anything", async () => {
    await expect(prepareOrgImage(new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow("unsupported_type")
  })
  it("sends a small allowed file as it is when the browser can't shrink it", async () => {
    // jsdom has no image decoding, which is exactly the fallback path.
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "logo.png", { type: "image/png" })
    const out = await prepareOrgImage(file)
    expect(out.blob).toBe(file)
    expect(out.fileName).toBe("logo.png")
  })
  it("refuses a large file it can't shrink", async () => {
    const file = new File([new Uint8Array(ORG_IMAGE_MAX_BYTES + 1)], "huge.jpg", { type: "image/jpeg" })
    await expect(prepareOrgImage(file)).rejects.toThrow("file_too_large")
  })
})

describe("orgImageSrc", () => {
  it("puts the identity server in front of the path the server sends, and passes none through", () => {
    expect(orgImageSrc("/api/v2/orgs/1/image/k.png")).toBe(`${FRONTIER_BASE}/api/v2/orgs/1/image/k.png`)
    expect(orgImageSrc("https://cdn.example/x.png")).toBe("https://cdn.example/x.png")
    expect(orgImageSrc(null)).toBeUndefined()
    expect(orgImageSrc(undefined)).toBeUndefined()
  })
})
