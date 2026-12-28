import type { ProjectRecord } from "@/lib/parsers/types"

const MIN = 1
const MAX = 15

function clamp(raw: number | undefined): number {
  if (raw === undefined || raw === null || !Number.isFinite(raw)) return MIN
  if (raw < MIN) return MIN
  if (raw > MAX) return MAX
  return Math.floor(raw)
}

export function readValidationCount(project: Pick<ProjectRecord, "validationCount">): number {
  return clamp(project.validationCount)
}

export function readValidationCountAudio(project: Pick<ProjectRecord, "validationCountAudio">): number {
  return clamp(project.validationCountAudio)
}

/**
 * AQU-2488 (second review, Nov 9): the takes' threshold as a project's
 * settings set it — its own value, else its organization's default — which is
 * what the workspace's project record carries (`overlaySettings`, which reads
 * it through this). Unset either way: none.
 */
export function settingsValidationCountAudio(
  settings: { validationCountAudio?: number | null } | null | undefined,
  orgDefault?: number | null,
): number | null | undefined {
  return settings?.validationCountAudio ?? orgDefault
}

/** …and the number a take needs, read as every reader reads it
 *  (`readValidationCountAudio`), from a project settings response. */
export function audioValidationRequirementOf(
  settings: { validationCountAudio?: number | null } | null | undefined,
  orgDefault?: number | null,
): number {
  return readValidationCountAudio({ validationCountAudio: settingsValidationCountAudio(settings, orgDefault) ?? undefined })
}
