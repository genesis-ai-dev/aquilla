/**
 * Partner IDML target-HTML normalizers exposed to non-Vite runtimes (Cloudflare
 * Workers / Node) via the `@partner-idml-normalizers` tsconfig path fallback.
 *
 * Lives inside `src/partner-integrations/` so `scripts/make-public-copy.ts`
 * strips it automatically, falling back to
 * `sync-worker/src/events/empty-partner-idml-normalizers.ts`.
 */
import type { IdmlTargetHtmlNormalizer } from "@/lib/export/exporters/idml-core"
import { clearBiblicaApostropheGlue } from "./biblica/apostrophe-glue"
import { applyBiblicaProtectedHtmlReflow } from "./biblica/export-reflow"

export const workerPartnerIdmlNormalizers: readonly IdmlTargetHtmlNormalizer[] = [
  clearBiblicaApostropheGlue,
  applyBiblicaProtectedHtmlReflow,
]
