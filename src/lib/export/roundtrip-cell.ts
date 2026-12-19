/**
 * Minimal structural cell shape needed by round-trip package exporters (DOCX, IDML)
 * and locator helpers (`import-locators.ts`).
 *
 * Kept separate from `@/hooks/useCells` (`CellData`) so server-side Workers
 * (`sync-worker`) can run the exact same exporters without pulling React/Vite
 * client modules into the Worker TypeScript/Wrangler graph. Every `CellData`
 * instance is structurally assignable to `RoundTripCell`.
 */
export interface RoundTripCell {
  readonly id: string
  readonly cellLabel?: string
  readonly original: string
  readonly originalHtml?: string
  readonly translated: string
  readonly translatedHtml?: string
  readonly group: string
  readonly status: "empty" | "unvalidated" | "validated"
  readonly hidden?: boolean
  readonly metadata?: Record<string, unknown> | null
}
