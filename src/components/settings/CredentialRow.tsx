// One row of the personal API tokens list (see ApiTokensSection.tsx), plus the
// scope-label helper the surrounding dialogs share.
//
// Extracted from ApiTokensSection so the scope/date presentation has one home:
// a token's blast radius (which org or project, which mode, whether it can write
// at all) has to be legible at a glance, which is display logic with its own
// rules, not list plumbing.

import { useEffect, useState } from "react"
import { Building2, Eye, Folder, Globe, Pencil } from "lucide-react"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { fmtShortCalendarDate } from "@/lib/format-date"
import { DateTooltip } from "@/components/ui/date-tooltip"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { OrgSummary } from "@/lib/frontier/orgs"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import { updateTokenNotice, type ApiCredential, type CredentialMode } from "@/lib/sync/credentials"
import { scopeLabel, type CredentialScope } from "./credential-scope"

/** The scope chip: an icon for the KIND of reach (whole org / one project /
 * unscoped) beside the name, so the widest-reaching tokens are the ones that
 * stand out in a long list. */
export function ScopeChip({
  credential,
  orgs,
  projects,
}: {
  credential: CredentialScope
  orgs: OrgSummary[]
  projects: CloudProjectSummary[]
}) {
  const t = useT()
  const name = scopeLabel(t, credential, orgs, projects)
  const { Icon, label } = credential.projectId
    ? { Icon: Folder, label: t("onboarding.apiTokens.scope.projectBadge", { name }) }
    : credential.orgId
      ? { Icon: Building2, label: t("onboarding.apiTokens.scope.orgBadge", { name }) }
      : { Icon: Globe, label: name }
  return (
    <Badge variant="outline" className="max-w-full gap-1 font-normal">
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </Badge>
  )
}

export function ModeBadge({ mode }: { mode: CredentialMode }) {
  const ModeIcon = mode === "act" ? Pencil : Eye
  return (
    <Badge variant={mode === "act" ? "default" : "secondary"} className="gap-1">
      <ModeIcon className="size-3 shrink-0" aria-hidden />
      {mode}
    </Badge>
  )
}

export function CredentialRow({
  jwt, refresh,
  credential,
  orgs,
  projects,
  onRevoke,
  onShowInstructions,
}: {
  jwt: string
  refresh: () => void
  credential: ApiCredential
  orgs: OrgSummary[]
  projects: CloudProjectSummary[]
  onRevoke: () => void
  onShowInstructions: () => void
}) {
  const t = useT()
  const { locale } = useI18n()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const revoked = Boolean(credential.revokedAt)
  const deadline = credential.expiresAt ? credential.localDeadline ?? Date.parse(credential.expiresAt) : Infinity
  const remaining = deadline - Date.now()
  const expired = !revoked && remaining <= 0
  const approaching = remaining <= 7 * 86400_000
  // Re-render at the two boundaries even when settings stays open. Long
  // timeouts overflow in browsers, so recheck distant deadlines in stages.
  const [, tick] = useState(0)
  useEffect(() => {
    if (revoked || !Number.isFinite(remaining) || remaining <= 0) return
    const delay = approaching ? remaining : remaining - 7 * 86400_000
    const timer = window.setTimeout(() => tick(n => n + 1), Math.min(delay, 2_000_000_000))
    return () => window.clearTimeout(timer)
  }, [revoked, remaining, approaching])
  // AQU-1242: on a read-only token the mode badge would be a lie by omission —
  // `mode` is never consulted, so showing "ask" suggests writes are merely
  // gated rather than impossible. One badge, the true one.
  const readOnly = credential.access === "read"

  return (
    <li className="flex items-start justify-between gap-3 rounded-xl border px-3 py-2.5">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <code className="text-xs font-mono">{credential.tokenPrefix}…</code>
          {readOnly ? (
            <Badge variant="outline" className="gap-1">
              <Eye className="size-3 shrink-0" aria-hidden />
              {t("onboarding.apiTokens.accessReadBadge")}
            </Badge>
          ) : (
            <ModeBadge mode={credential.mode} />
          )}
          {credential.pii && <Badge variant="outline">{t("onboarding.apiTokens.identityBadge")}</Badge>}
          {credential.canCreateProjects && <Badge variant="outline">{t("onboarding.apiTokens.creationBadge")}</Badge>}
          {credential.oauth && <Badge variant="outline">{t("onboarding.apiTokens.connectedAppBadge")}</Badge>}
          {revoked && <Badge variant="destructive">{t("onboarding.apiTokens.revokedBadge")}</Badge>}
          {expired && <Badge variant="outline">{t("onboarding.apiTokens.expiredBadge")}</Badge>}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <p className="truncate text-xs text-muted-foreground">{credential.name}</p>
          <ScopeChip credential={credential} orgs={orgs} projects={projects} />
        </div>
        <p className="text-[11px] text-muted-foreground">
          <DateTooltip value={credential.createdAt} label={t("common.date.created")}>
            {t("onboarding.apiTokens.createdOn", {
              date: fmtShortCalendarDate(credential.createdAt, undefined, locale),
            })}
          </DateTooltip>
          {" · "}
          {credential.expiresAt ? (
            <DateTooltip value={credential.expiresAt} label={t("common.date.expires")}>
              {t("common.expiresOn", {
                date: fmtShortCalendarDate(credential.expiresAt, undefined, locale),
              })}
            </DateTooltip>
          ) : t("common.noExpiry")}
          {credential.lastUsedAt ? (
            <>
              {" · "}
              <DateTooltip value={credential.lastUsedAt} label={t("common.date.lastUsed")}>
                {t("onboarding.apiTokens.lastUsedOn", {
                  date: fmtShortCalendarDate(credential.lastUsedAt, undefined, locale),
                })}
              </DateTooltip>
            </>
          ) : null}
        </p>
        {expired && <p className="text-xs text-muted-foreground">
          {t(credential.oauth ? "onboarding.apiTokens.reconnect" : "onboarding.apiTokens.replace")}
        </p>}
        {!revoked && !expired && approaching && (
          <Button size="sm" variant="outline" disabled={saving} onClick={async () => {
            setSaving(true)
            setFailed(false)
            try {
              await updateTokenNotice(jwt, { id: credential.id, acknowledged: !credential.acknowledged })
              refresh()
            } catch {
              setFailed(true)
            } finally {
              setSaving(false)
            }
          }}>
            {t(credential.acknowledged ? "onboarding.apiTokens.resume" : "onboarding.apiTokens.acknowledge")}
          </Button>
        )}
        {failed && <p role="alert">{t("onboarding.apiTokens.noticeFailed")}</p>}
      </div>
      {!revoked && (
        <div className="flex shrink-0 items-center gap-1">
          {!expired && !credential.oauth && (
            <Button size="sm" variant="ghost" onClick={onShowInstructions}>
              {t("onboarding.apiTokens.agentSetupButton")}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-destructive"
            onClick={onRevoke}
          >
            {t("common.revoke")}
          </Button>
        </div>
      )}
    </li>
  )
}
