/**
 * Automated quality checks for filmed tutorial takes:
 *  1. Pacing & dead-air gate (spoken ratio >= 75%, no internal gap > 1.5 s)
 *  2. Dev-environment & raw-UUID leak gate on the captured accessibility screens
 *
 * Pure functions so cli.ts and vitest share the exact same rules.
 */
import type { TakeLine } from "./compose"

export const MIN_SPOKEN_RATIO = 0.75
export const MAX_GAP_MS = 1500

export interface PacingReport {
  spokenMs: number
  spokenRatio: number
  maxGapMs: number
  gapsOverLimit: { afterKey: string; beforeKey: string; gapMs: number }[]
  issues: string[]
}

/**
 * Measures spoken coverage and inter-line dead-air gaps for one take.
 * Uses each line's start timestamp (`t`) and hold duration (`ms`).
 */
export function auditPacing(
  durationMs: number,
  lines: readonly TakeLine[],
  opts: { minSpokenRatio?: number; maxGapMs?: number } = {},
): PacingReport {
  const minRatio = opts.minSpokenRatio ?? MIN_SPOKEN_RATIO
  const maxAllowedGap = opts.maxGapMs ?? MAX_GAP_MS
  if (durationMs <= 0 || lines.length === 0) {
    return {
      spokenMs: 0,
      spokenRatio: 0,
      maxGapMs: durationMs,
      gapsOverLimit: [],
      issues: ["take has no spoken lines"],
    }
  }

  let spokenMs = 0
  let maxGapMs = 0
  const gapsOverLimit: PacingReport["gapsOverLimit"] = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const next = lines[i + 1]
    const effectiveEnd = Math.min(durationMs, next ? Math.min(line.t + line.ms, next.t) : line.t + line.ms)
    spokenMs += Math.max(0, effectiveEnd - line.t)

    if (next) {
      const gapMs = Math.max(0, next.t - (line.t + line.ms))
      if (gapMs > maxGapMs) maxGapMs = gapMs
      if (gapMs > maxAllowedGap) {
        gapsOverLimit.push({ afterKey: line.key, beforeKey: next.key, gapMs })
      }
    }
  }

  const spokenRatio = Math.min(1, spokenMs / durationMs)
  const issues: string[] = []
  if (spokenRatio < minRatio) {
    issues.push(`spoken coverage ${(spokenRatio * 100).toFixed(0)}% is below ${(minRatio * 100).toFixed(0)}% target`)
  }
  for (const gap of gapsOverLimit) {
    issues.push(`dead air ${(gap.gapMs / 1000).toFixed(2)}s between "${gap.afterKey}" and "${gap.beforeKey}" (max ${(maxAllowedGap / 1000).toFixed(1)}s)`)
  }

  return { spokenMs, spokenRatio, maxGapMs, gapsOverLimit, issues }
}

export interface ScreenLeak {
  key: string
  kind: "dev-badge" | "localhost-url" | "raw-uuid"
  match: string
}

const LEAK_RULES: readonly { kind: ScreenLeak["kind"]; pattern: RegExp }[] = [
  { kind: "dev-badge", pattern: /\bLOCAL\s+(?:DEV|BETA)\b/i },
  { kind: "localhost-url", pattern: /\b(?:https?:\/\/)?(?:127\.0\.0\.1|localhost)(?::\d+)?\b/i },
  { kind: "raw-uuid", pattern: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
]

/**
 * Scans raw accessibility snapshots captured at each line for leaked dev
 * badges, localhost URLs, or raw UUIDs visible to viewers.
 */
export function auditScreenLeaks(screens: readonly { key: string; text: string }[]): ScreenLeak[] {
  const leaks: ScreenLeak[] = []
  const seen = new Set<string>()
  for (const screen of screens) {
    for (const rule of LEAK_RULES) {
      const found = rule.pattern.exec(screen.text)
      if (!found) continue
      const dedupe = `${screen.key}:${rule.kind}:${found[0]}`
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      leaks.push({ key: screen.key, kind: rule.kind, match: found[0] })
    }
  }
  return leaks
}
