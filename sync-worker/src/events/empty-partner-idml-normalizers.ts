import type { IdmlTargetHtmlNormalizer } from '../../../src/lib/export/exporters/idml-core'

/**
 * Fallback used when `src/partner-integrations/` has been stripped (public
 * copy). Generic IDML files need no partner target-HTML normalization.
 */
export const workerPartnerIdmlNormalizers: readonly IdmlTargetHtmlNormalizer[] = []
