import { createHash } from "node:crypto"
import { afterEach, describe, expect, it, vi } from "vitest"
import { fetchCatalog } from "./catalog-asset"

const body = JSON.stringify({ "common.save": "Enregistrer", items: { countVar: "count", forms: { other: "{count} éléments" } } })
const hash = createHash("sha256").update(body).digest("hex")

function pin(content = hash) {
  const meta = document.createElement("meta")
  meta.name = "aq-catalog-fr"
  meta.content = content
  document.head.append(meta)
}

describe("release-specific catalog loading", () => {
  afterEach(() => {
    document.head.querySelectorAll('meta[name="aq-catalog-fr"]').forEach(tag => tag.remove())
    vi.unstubAllGlobals()
  })

  it("loads the document's catalog, including plural forms, without checking a newer release", async () => {
    pin()
    const request = vi.fn(async () => new Response(body))
    vi.stubGlobal("fetch", request)
    await expect(fetchCatalog("fr")).resolves.toEqual(JSON.parse(body))
    expect(request).toHaveBeenCalledExactlyOnceWith(`/assets/catalog-fr-${hash}.json`)
  })

  it("never requests arbitrary paths from a locale or digest", async () => {
    const request = vi.fn()
    vi.stubGlobal("fetch", request)
    await expect(fetchCatalog("fr")).rejects.toThrow()
    pin("../../other")
    await expect(fetchCatalog("fr")).rejects.toThrow()
    await expect(fetchCatalog("../fr")).rejects.toThrow()
    expect(request).not.toHaveBeenCalled()
  })

  it.each([true, false])("rejects missing, HTML and wrong-release bytes, then retries (Web Crypto %s)", async webCrypto => {
    if (!webCrypto) vi.stubGlobal("crypto", {})
    pin()
    const request = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 404 }))
      .mockResolvedValueOnce(new Response("<!doctype html>"))
      .mockResolvedValueOnce(new Response("{}"))
      .mockResolvedValueOnce(new Response(body))
    vi.stubGlobal("fetch", request)
    for (let i = 0; i < 3; i++) await expect(fetchCatalog("fr")).rejects.toThrow()
    await expect(fetchCatalog("fr")).resolves.toEqual(JSON.parse(body))
  })
})
