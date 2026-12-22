// Agent connections the user approved but the agent has not collected yet.
//
// The credential is minted when the agent collects, so until then there is no
// row in the tokens list to revoke, and an approval can wait up to 24 hours.
// This list is where a user takes one back.

import { useEffect, useState } from "react"
import { useT } from "@/lib/i18n/I18nProvider"
import type { OrgSummary } from "@/lib/frontier/orgs"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import { listUncollectedGrants, revokeUncollectedGrant, type UncollectedGrant } from "@/lib/sync/agent-connect"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FieldError } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { SettingsGroup, SettingsRow } from "@/components/ui/page"
import { ModeBadge, ScopeChip } from "./CredentialRow"

export function UncollectedConnections({
  jwt,
  orgs,
  projects,
  refreshKey,
  onChanged,
}: {
  jwt: string
  orgs: OrgSummary[]
  projects: CloudProjectSummary[]
  /** Bumped by the parent to refetch together with the tokens list. */
  refreshKey: number
  /** A connection was revoked, or turned out to be collected already. */
  onChanged: () => void
}) {
  const t = useT()
  const [grants, setGrants] = useState<UncollectedGrant[]>([])
  const [failed, setFailed] = useState(false)
  const [target, setTarget] = useState<UncollectedGrant | null>(null)

  useEffect(() => {
    let cancelled = false
    listUncollectedGrants(jwt)
      .then((list) => {
        if (cancelled) return
        setGrants(list)
        setFailed(false)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [jwt, refreshKey])

  // Recheck both lists when an approval reaches its collection deadline.
  // The agent may already have collected a live token since the last fetch.
  const deadline = grants.reduce((next, grant) => {
    const expiry = grant.localDeadline ?? Date.parse(grant.expiresAt)
    return Number.isFinite(expiry) ? Math.min(next, expiry) : next
  }, Infinity)
  useEffect(() => {
    if (!Number.isFinite(deadline) || failed) return
    let timer: number
    function schedule() {
      const delay = deadline - Date.now() + 100
      timer = delay > 2_000_000_000
        ? window.setTimeout(schedule, 2_000_000_000)
        : window.setTimeout(onChanged, Math.max(1000, delay))
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [deadline, failed, onChanged])

  return (
    <>
      {(failed || grants.length > 0) && (
        <SettingsGroup>
          <SettingsRow label={t("onboarding.apiTokens.uncollected.label")} block>
            {failed ? (
              <div className="flex items-center gap-2">
                <p className="text-xs text-destructive" role="alert">
                  {t("onboarding.apiTokens.uncollected.loadFailed")}
                </p>
                <Button type="button" size="xs" variant="ghost" onClick={onChanged}>{t("common.retry")}</Button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">{t("onboarding.apiTokens.uncollected.body")}</p>
                <ul className="space-y-2">
                  {grants.map((grant) => (
                    <li key={grant.id} className="flex items-start justify-between gap-3 rounded-xl border px-3 py-2.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <p className="truncate text-sm">{grant.agentName}</p>
                        <ModeBadge mode={grant.mode} />
                        <ScopeChip credential={grant} orgs={orgs} projects={projects} />
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={() => setTarget(grant)}
                      >
                        {t("common.revoke")}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </SettingsRow>
        </SettingsGroup>
      )}
      {target && (
        <RevokeConnectionDialog
          jwt={jwt}
          grant={target}
          onClose={() => setTarget(null)}
          onChanged={onChanged}
        />
      )}
    </>
  )
}

function RevokeConnectionDialog({
  jwt,
  grant,
  onClose,
  onChanged,
}: {
  jwt: string
  grant: UncollectedGrant
  onClose: () => void
  onChanged: () => void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<"collected" | "failed" | null>(null)

  async function handleRevoke() {
    setBusy(true)
    setError(null)
    try {
      const outcome = await revokeUncollectedGrant(jwt, grant.id)
      onChanged()
      if (outcome === "revoked") {
        onClose()
        return
      }
      // The agent may have collected first. Never report that as revoked: its
      // token is live, and now listed below for the user to revoke there.
      setError("collected")
    } catch {
      setError("failed")
    }
    setBusy(false)
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("onboarding.apiTokens.uncollected.dialogTitle")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-2">
          <p className="text-sm">
            {t("onboarding.apiTokens.uncollected.dialogBody", { agent: grant.agentName })}
          </p>
          {error && (
            <FieldError role="alert">
              {t(error === "collected"
                ? "onboarding.apiTokens.uncollected.alreadyCollected"
                : "onboarding.apiTokens.uncollected.revokeFailed")}
            </FieldError>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            {t(error === "collected" ? "common.close" : "common.cancel")}
          </Button>
          {error !== "collected" && (
            <Button variant="destructive" onClick={() => void handleRevoke()} disabled={busy}>
              {busy && <Spinner data-icon="inline-start" />}
              {busy ? t("common.revoking") : t("onboarding.apiTokens.uncollected.revokeButton")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
