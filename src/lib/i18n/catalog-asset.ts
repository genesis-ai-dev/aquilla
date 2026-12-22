import { sha256Hex } from "../hash/sha256-stream"
import type { Catalog } from "./messages/en"

// The HTML and the assets it names travel together, including in the signed
// desktop inventory. Never resolve an old tab's language against latest.json.
export async function fetchCatalog(code: string): Promise<Catalog> {
  if (!/^[a-z]{2}(?:-[A-Za-z]+)?$/.test(code)) throw new Error("Invalid locale")
  const hash = document.head.querySelector<HTMLMetaElement>(`meta[name="aq-catalog-${code}"]`)?.content
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) throw new Error("Missing catalog digest")
  const response = await fetch(`/assets/catalog-${code}-${hash}.json`)
  if (!response.ok) throw new Error(`Catalog unavailable (${response.status})`)
  const bytes = await response.arrayBuffer()
  const actual = globalThis.crypto?.subtle
    ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte => byte.toString(16).padStart(2, "0")).join("")
    : sha256Hex(new Uint8Array(bytes))
  if (actual !== hash) throw new Error("Catalog digest mismatch")
  const catalog: unknown = JSON.parse(new TextDecoder().decode(bytes))
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) throw new Error("Invalid catalog")
  return catalog as Catalog
}
