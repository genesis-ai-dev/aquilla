import { CellIssueLines } from "@/components/cell/CellIssueLines"
import type { CellHealthBreakdown } from "@/lib/health/fastiso-mapping"
import type { HealthRibbonPoint } from "@/lib/health/health-ribbon"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { cn } from "@/lib/utils"

interface CellHealthTabProps {
  point: HealthRibbonPoint
  healthValue?: number
  smoothedHealthValue?: number
  cellNeedsAttention: boolean
  infractionCount: number
  breakdown?: CellHealthBreakdown
}

function scoreBarColor(score: number): string {
  if (score < 45) return "bg-rose-500"
  if (score < 70) return "bg-amber-500"
  return "bg-emerald-500"
}

function scoreTextColor(score: number): string {
  if (score < 45) return "text-rose-600 dark:text-rose-400"
  if (score < 70) return "text-amber-600 dark:text-amber-400"
  return "text-emerald-600 dark:text-emerald-400"
}

function SubScoreCard({
  label,
  score,
  help,
}: {
  label: string
  score: number
  help: string
}) {
  const format = useFormat()
  const clamped = Math.max(0, Math.min(100, Math.round(score)))
  return (
    <div className="space-y-1.5 rounded-md border border-border/60 bg-muted/30 p-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium text-foreground">{label}</span>
        <span className={cn("font-semibold tabular-nums", scoreTextColor(clamped))}>
          {format.percent(clamped / 100)}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full transition-all", scoreBarColor(clamped))}
          style={{ width: `${clamped}%` }}
        />
      </div>
      <p className="text-[11px] leading-snug text-muted-foreground">{help}</p>
    </div>
  )
}

export function CellHealthTab({
  point,
  healthValue,
  smoothedHealthValue,
  cellNeedsAttention,
  infractionCount,
  breakdown,
}: CellHealthTabProps) {
  const t = useT()
  const format = useFormat()

  if (point.stage === "validated") {
    return (
      <div className="space-y-1.5 py-3 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">{t("agentWorkspace.assuranceValidated")}</p>
        <p>
          {infractionCount > 0
            ? t("editor.assurance.validatedWithInfractions")
            : t("editor.assurance.validatedClean")}
        </p>
      </div>
    )
  }

  if (point.stage === "automatic") {
    if (healthValue === undefined) {
      return (
        <div className="space-y-1.5 py-3 text-xs text-muted-foreground">
          <p>{t("agentWorkspace.healthAwaiting")}</p>
        </div>
      )
    }

    const hasSubScores =
      breakdown !== undefined &&
      (breakdown.consistency !== undefined || breakdown.naturalness !== undefined)

    return (
      <div className="space-y-3 py-3 text-xs text-muted-foreground">
        <div className="space-y-1">
          <p>
            {t("agentWorkspace.cellEstimate")}{" "}
            <span className="font-medium tabular-nums text-foreground">
              {format.percent(Math.round(healthValue) / 100)}
            </span>
            {smoothedHealthValue !== undefined && Math.round(smoothedHealthValue) !== Math.round(healthValue) && (
              <>
                {" "}
                {t("agentWorkspace.localTrend")}{" "}
                <span className="font-medium tabular-nums text-foreground">
                  {format.percent(Math.round(smoothedHealthValue) / 100)}
                </span>
              </>
            )}
          </p>
          {breakdown && breakdown.corpusCount > 0 && (
            <p className="text-[11px]">
              {breakdown.baseline === "drafts"
                ? t("editor.health.projectBasedDraftNote", { count: breakdown.corpusCount })
                : t("editor.health.projectBasedNote", { count: breakdown.corpusCount })}
            </p>
          )}
        </div>

        {hasSubScores && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {breakdown.consistency !== undefined && (
              <SubScoreCard
                label={t("editor.health.consistencyLabel")}
                score={breakdown.consistency}
                help={t("editor.health.consistencyHelp")}
              />
            )}
            {breakdown.naturalness !== undefined && (
              <SubScoreCard
                label={t("editor.health.naturalnessLabel")}
                score={breakdown.naturalness}
                help={t("editor.health.naturalnessHelp")}
              />
            )}
          </div>
        )}

        {breakdown && breakdown.signals.length > 0 && (
          <div className="space-y-1">
            <p className="text-[11px] font-medium text-foreground">
              {t("editor.health.signalsHeading")}
            </p>
            <CellIssueLines lines={breakdown.signals} />
          </div>
        )}

        <p>
          {cellNeedsAttention
            ? t("editor.assurance.lowerSupport")
            : t("editor.assurance.betterSupport")}
        </p>
      </div>
    )
  }

  if (healthValue === undefined) {
    return (
      <div className="space-y-1.5 py-3 text-xs text-muted-foreground">
        <p>{t("agentWorkspace.sourceEvidenceUnavailable")}</p>
      </div>
    )
  }

  return (
    <div className="space-y-1.5 py-3 text-xs text-muted-foreground">
      <p>
        {t("agentWorkspace.sourceEvidence")}{" "}
        <span className="font-medium tabular-nums text-foreground">
          {format.percent(Math.round(healthValue) / 100)}
        </span>
        {smoothedHealthValue !== undefined && Math.round(smoothedHealthValue) !== Math.round(healthValue) && (
          <>
            {" "}
            {t("agentWorkspace.localTrend")}{" "}
            <span className="font-medium tabular-nums text-foreground">
              {format.percent(Math.round(smoothedHealthValue) / 100)}
            </span>
          </>
        )}
      </p>
      <p>{t("agentWorkspace.sourceEvidenceHelp")}</p>
    </div>
  )
}
