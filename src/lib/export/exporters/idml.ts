import type { IdmlDiagnostic, IdmlExportReport } from "@aquilla/idml-roundtrip"
import type { RoundTripCell } from "@/lib/export/roundtrip-cell"
import { normalizePartnerIdmlTargetHtml } from "@/lib/partners/registry"
import {
  exactArrayBuffer,
  exportIdmlBytes,
  IdmlWebExportError,
  type IdmlExportExecutor,
  type IdmlOmittedTranslation,
} from "./idml-core"

const IDML_MIME = "application/vnd.adobe.indesign-idml-package"

export { IdmlWebExportError, type IdmlExportExecutor, type IdmlOmittedTranslation }

export interface IdmlExportResult {
  blob: Blob
  report: IdmlExportReport
  diagnostics: readonly IdmlDiagnostic[]
  /** Translated cells left out because their paragraph is not in this package. */
  omitted: readonly IdmlOmittedTranslation[]
}

/**
 * Export an IDML source artifact only after every persisted v2 cell contract
 * proves its source and target anchor sequence. The shared engine performs the
 * final locator/source-hash proof and surgical XML replacement in a worker.
 */
export async function exportIdml(
  rawIdmlBytes: ArrayBuffer,
  cells: readonly RoundTripCell[],
  executor?: IdmlExportExecutor,
): Promise<IdmlExportResult> {
  const worker = executor ?? await browserExecutor()
  const { bytes, report, diagnostics, omitted } = await exportIdmlBytes(
    rawIdmlBytes,
    cells,
    worker,
    { normalizeTargetHtml: normalizePartnerIdmlTargetHtml },
  )
  return {
    blob: new Blob([exactArrayBuffer(bytes)], { type: IDML_MIME }),
    report,
    diagnostics,
    omitted,
  }
}

async function browserExecutor(): Promise<IdmlExportExecutor> {
  const {
    parseIdmlInWorker,
    exportIdmlInWorker,
    validateIdmlExportInWorker,
  } = await import("@/lib/idml/idml-worker-client")
  return {
    parse: async (bytes) => {
      const { manifest, units } = await parseIdmlInWorker(bytes)
      return { manifest, units }
    },
    export: (bytes, translations) => exportIdmlInWorker(bytes, translations),
    validate: (bytes, manifest) => validateIdmlExportInWorker(bytes, manifest),
  }
}
