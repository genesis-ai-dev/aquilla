import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { readCatalogData } from "./locale-catalog-shape.mjs"
import type { Plugin } from "vite"
import { LOCALES } from "../src/lib/i18n/locales.ts"

// Keep data hashes in the release's document, outside the JS import graph.
// /assets/ gives old tabs the same retention window as other lazy assets.
export function catalogAssets(): Plugin {
  const locales = LOCALES.map(({ code }) => code).filter(code => code !== "en")
  const hashes = new Map<string, string>()
  return {
    name: "aquilla-catalog-assets",
    apply: "build",
    config: () => ({ define: { __AQ_CATALOG_LOCALES__: JSON.stringify(locales) } }),
    buildStart() {
      hashes.clear()
      for (const code of locales) {
        const file = `src/lib/i18n/messages/${code}.ts`
        this.addWatchFile(file)
        const source = JSON.stringify(readCatalogData(file, readFileSync(file, "utf8")))
        const hash = createHash("sha256").update(source).digest("hex")
        hashes.set(code, hash)
        this.emitFile({ type: "asset", fileName: `assets/catalog-${code}-${hash}.json`, source })
      }
    },
    transformIndexHtml() {
      return Array.from(hashes, ([code, content]) => ({
        tag: "meta", attrs: { name: `aq-catalog-${code}`, content },
      }))
    },
  }
}
