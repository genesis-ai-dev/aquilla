import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation } from "react-router-dom"
import { notifySessionExpiredIfCurrent } from "@/lib/frontier/session-expiry"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { FrontierLoginForm } from "@/components/git-import/FrontierLoginForm"
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { PageLanguageSwitcher } from "@/lib/i18n/PageLanguageSwitcher"
import { useT } from "@/lib/i18n/I18nProvider"
import { leaveForClient, mcpOAuthCall, type McpOAuthClient } from "@/lib/sync/agent-connect"

// Consent for MCP hosts (ChatGPT plugin, Claude, Codex) and the
// pre-registered Zapier client, using OAuth 2.1 + PKCE. Only pre-registered
// clients get the mode and access choices (`scopeChoices`); MCP hosts are act. The identity worker's /oauth/authorize sends the browser here with the
// client's request in the query string; every decision is re-validated by the
// server, so this page only describes the request and collects the choice.
// The authorization code travels in the redirect URL and is never stored.
//
// AQU-2504: when the server says `supportAccessAvailable` (a platform admin who
// has already stepped up in the admin console), the page also offers SUPPORT
// ACCESS. It REPLACES the org picker rather than adding to it — the grant is
// every org — so the picker and its maintainer-scope hint are hidden while it
// is on, and no org selection is sent. The server re-checks both halves of the
// eligibility on the decision, so this toggle only decides what to ask for.

/** The OAuth parameters the server needs back; anything else is dropped. */
const AUTHORIZE_PARAMS = [
  "response_type", "client_id", "redirect_uri", "code_challenge",
  "code_challenge_method", "state", "scope", "resource",
] as const

export function OAuthConsent() {
  const { session } = useFrontierSession()
  const { search } = useLocation()
  const [revision, setRevision] = useState(0)
  return <OAuthConsentContent key={`${session?.jwt ?? "signed-out"}:${search}:${revision}`}
    retry={() => setRevision(value => value + 1)} />
}

function OAuthConsentContent({ retry }: { retry: () => void }) {
  const t = useT()
  const { search } = useLocation()
  const { session, loading } = useFrontierSession()
  const jwt = session?.jwt
  const params = useMemo(() => {
    const query = new URLSearchParams(search)
    const entries: [string, string][] = AUTHORIZE_PARAMS.flatMap((k) => (query.has(k) ? [[k, query.get(k) ?? ""]] : []))
    return Object.fromEntries(entries)
  }, [search])
  const [client, setClient] = useState<McpOAuthClient | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [selectedOrgs, setSelectedOrgs] = useState<string[]>([])
  const [mode, setMode] = useState<"ask" | "act">("ask")
  const [access, setAccess] = useState<"read" | "write">("write")
  const [supportAccess, setSupportAccess] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const inFlight = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  // Describe the request as soon as someone is signed in. Errors the client
  // must hear about (bad PKCE, wrong response_type) go straight back to it.
  useEffect(() => {
    if (!jwt) return
    let cancelled = false
    void (async () => {
      try {
        const described = await mcpOAuthCall<McpOAuthClient>(jwt, "request", params)
        if (cancelled) return
        if (!described.ok) {
          if (described.redirect) { setLeaving(true); leaveForClient(described.redirect) }
          else if (described.status === 400) setInvalid(true)
          else {
            if (described.status === 401) void notifySessionExpiredIfCurrent(jwt)
            setError(true)
          }
          return
        }
        setClient(described.data)
      } catch {
        if (!cancelled) setError(true)
      }
    })()
    return () => { cancelled = true }
  }, [jwt, params])

  async function decide(approve: boolean) {
    if (!jwt || !client || inFlight.current) return
    inFlight.current = true; setBusy(true); setError(false)
    try {
      const result = await mcpOAuthCall<{ redirect: string }>(jwt, "decision", {
        ...params, approve,
        // Support access replaces the org selection; sending both would ask for
        // two different scopes at once.
        ...(approve && !supportAccess ? { org_ids: selectedOrgs } : {}),
        ...(approve && supportAccess ? { support_access: true } : {}),
        ...(approve && client.scopeChoices ? { mode, access } : {}),
      })
      // A newer consent screen or account now owns navigation.
      if (!active.current) return
      if (!result.ok && result.status === 401) void notifySessionExpiredIfCurrent(jwt)
      const redirect = result.ok ? result.data.redirect : result.redirect
      if (redirect) { setLeaving(true); leaveForClient(redirect); return }
      setError(true)
    } catch { setError(true) }
    finally { setBusy(false); inFlight.current = false }
  }

  return <main data-ph-mask className="flex min-h-screen flex-col items-center p-4 sm:p-6">
    <PageLanguageSwitcher />
    <Card className="my-auto w-full max-w-lg">
      <CardHeader>
        <CardTitle>{client ? t("onboarding.oauth.title", { client: client.clientName }) : t("onboarding.oauth.titleGeneric")}</CardTitle>
        <CardDescription>{t("onboarding.oauth.description")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {loading ? <Spinner /> : !session ? <FrontierLoginForm onSuccess={() => {}} /> : invalid ? (
          <p role="alert">{t("onboarding.oauth.invalid")}</p>
        ) : leaving ? (
          <p role="status">{t("onboarding.oauth.redirecting", { host: client?.redirectHost ?? "" })}</p>
        ) : !client ? (error ? null : <Spinner />) : <>
          <p>{t("onboarding.connect.account", { username: session.username })}</p>
          <p className="text-sm text-muted-foreground">{client.scopeChoices
            ? t("onboarding.oauth.verifiedRegistered", { client: client.clientName })
            : t("onboarding.oauth.verified", { host: client.clientHost })}</p>
          <FieldGroup>
            {client.scopeChoices ? <>
              <fieldset disabled={busy} className="flex flex-col gap-2">
                <legend className="mb-2 font-medium">{t("onboarding.apiTokens.accessLabel")}</legend>
                <label className="flex items-start gap-2">
                  <input type="radio" name="oauth-access" className="mt-1" checked={access === "read"} onChange={() => setAccess("read")} />
                  <span><strong>{t("onboarding.apiTokens.accessReadLabel")}</strong>: {t("onboarding.oauth.accessRead", { client: client.clientName })}</span>
                </label>
                <label className="flex items-start gap-2">
                  <input type="radio" name="oauth-access" className="mt-1" checked={access === "write"} onChange={() => setAccess("write")} />
                  <span><strong>{t("onboarding.apiTokens.accessWriteLabel")}</strong>: {t("onboarding.oauth.accessWrite", { client: client.clientName })}</span>
                </label>
              </fieldset>
              <fieldset disabled={busy || access === "read"} className="flex flex-col gap-2">
                <legend className="mb-2 font-medium">{t("common.modeLabel")}</legend>
                {access === "read" ? <p className="text-sm text-muted-foreground">{t("onboarding.apiTokens.modeNotApplicable")}</p> : <>
                  <label className="flex items-start gap-2">
                    <input type="radio" name="oauth-mode" className="mt-1" checked={mode === "ask"} onChange={() => setMode("ask")} />
                    <span><strong>{t("onboarding.apiTokens.modeAskLabel")}</strong>: {t("onboarding.oauth.modeAsk", { client: client.clientName })}</span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input type="radio" name="oauth-mode" className="mt-1" checked={mode === "act"} onChange={() => setMode("act")} />
                    <span><strong>{t("onboarding.apiTokens.modeActLabel")}</strong>: {t("onboarding.oauth.modeAct")}</span>
                  </label>
                </>}
              </fieldset>
            </> : <p>{t("onboarding.oauth.act")}</p>}
            {client.supportAccessAvailable ? (
              <fieldset disabled={busy} className="flex flex-col gap-2">
                <legend className="mb-2 font-medium">{t("onboarding.oauth.supportAccessLegend")}</legend>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={supportAccess}
                    onChange={(event) => setSupportAccess(event.target.checked)} />
                  <span>
                    <strong>{t("onboarding.oauth.supportAccessLabel")}</strong>:{" "}
                    {t("onboarding.oauth.supportAccessHint")}
                  </span>
                </label>
              </fieldset>
            ) : null}
            <fieldset disabled={busy || supportAccess} className="flex flex-col gap-3">
              <legend className="mb-2 font-medium">{t("onboarding.oauth.organizations")}</legend>
              {supportAccess ? (
                <p className="text-sm text-muted-foreground">{t("onboarding.oauth.supportAccessReplacesOrgs")}</p>
              ) : client.organizations.length === 0 ? (
                <p>{t("onboarding.connect.noOrgs")}</p>
              ) : <>
                <label className="flex items-center gap-2">
                  <input type="checkbox"
                    checked={selectedOrgs.length === client.organizations.length}
                    onChange={(event) => setSelectedOrgs(event.target.checked
                      ? client.organizations.map((org) => org.id) : [])} />
                  {t("onboarding.oauth.allOrganizations")}
                </label>
                {client.organizations.map((org) => (
                  <label key={org.id} className="flex items-center gap-2">
                    <input type="checkbox" checked={selectedOrgs.includes(org.id)}
                      onChange={(event) => setSelectedOrgs((ids) => event.target.checked
                        ? [...ids, org.id] : ids.filter((id) => id !== org.id))} />
                    {org.name ?? t("onboarding.apiTokens.scope.orgFallback", { id: org.id })}
                  </label>
                ))}
              </>}
            </fieldset>
            {supportAccess ? null : (
              <p className="text-sm text-muted-foreground">{t("onboarding.oauth.scopeHint")}</p>
            )}
            <p className="text-sm text-muted-foreground">{t("onboarding.oauth.expiry")}</p>
            <p className="text-sm text-muted-foreground">{t("onboarding.oauth.validation")}</p>
            <p className="text-sm text-muted-foreground">{t("onboarding.oauth.return", { host: client.redirectHost })}</p>
          </FieldGroup>
          <div className="flex gap-2">
            <Button disabled={busy || (!supportAccess && selectedOrgs.length === 0)} onClick={() => void decide(true)}>{t("onboarding.oauth.approve")}</Button>
            <Button variant="outline" disabled={busy} onClick={() => void decide(false)}>{t("onboarding.connect.deny")}</Button>
          </div>
        </>}
        {error && <>
          <p role="alert">{t("onboarding.connect.error")}</p>
          <Button variant="outline" onClick={retry}>{t("common.retry")}</Button>
        </>}
      </CardContent>
    </Card>
  </main>
}
