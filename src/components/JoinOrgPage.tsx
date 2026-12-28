import { useAccountAnalytics } from "@/hooks/useAccountAnalytics"
import { useEffect, useState, type ReactNode } from "react"
import { useParams, useNavigate } from "react-router-dom"
import { AlertCircle, Users, CheckCircle2 } from "lucide-react"
import { orgHomePath } from "@/lib/navigation/org-paths"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { AuthPage, AuthPanel } from "@/components/auth/AuthPage"
import {
  acceptOrgInvite,
  orgInviteRefusalCode,
  previewOrgInvite,
  type OrgInvitePreview,
} from "@/lib/frontier/orgs"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { isJwtExpired } from "@/lib/frontier/auth"
import { FrontierLoginForm } from "@/components/git-import/FrontierLoginForm"
import { FrontierSignupForm } from "@/components/git-import/FrontierSignupForm"
import { FrontierForgotPasswordForm } from "@/components/git-import/FrontierForgotPasswordForm"
import { UserError } from "@/lib/errors/user-error"
import { EmailUnverifiedNotice } from "@/components/JoinPage"
import { INVITE_REDEEMED } from "@/lib/event-names"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { RichMessage } from "@/lib/i18n/RichMessage"
import type { MessageKey } from "@/lib/i18n/messages/en"

type Phase = "initial" | "redeeming" | "done" | "error"
type AuthMode = "login" | "signup" | "forgot"
type PreviewState = { jwt?: string } & (
  | { status: "loading" | "unavailable" | "error" }
  | { status: "ready"; preview: OrgInvitePreview }
)

/** Which whole-sentence role-line variant to render, mirroring JoinPage's
 * roleLineKey — one key per combination so word order can move freely in
 * translation instead of being assembled from glued-together fragments. The
 * inviter variants are byte-identical to JoinPage's project-invite sentences
 * (both open with "Invited by …"), so they reuse auth.join.* directly instead
 * of duplicating them under org.*. */
function roleLineKey(hasInviter: boolean, hasEmail: boolean): MessageKey {
  if (hasInviter) {
    return hasEmail ? "auth.join.roleLineSingleInviterEmail" : "auth.join.roleLineSingleInviter"
  }
  return hasEmail ? "org.joinOrgPage.roleLineEmail" : "org.joinOrgPage.roleLine"
}

function JoinOrgShell({ children }: { children: ReactNode }) {
  return (
    <AuthPage>
      <AuthPanel>{children}</AuthPanel>
    </AuthPage>
  )
}

/**
 * Organization invite landing page (/join-org/:token). The token identifies an
 * org_invites row; redeeming it adds the caller to org_members at the invited
 * role. Like the project JoinPage, membership requires a signed-in account, so
 * signed-out users get inline auth first. A public preview (AQU-471) names the
 * org, the inviter, and the role before authentication or acceptance. Invalid
 * links stop here; temporary failures can be retried. Accept rechecks validity.
 */
export function JoinOrgPage() {
  const { token } = useParams<{ token: string }>()
  // A different invite must never inherit the prior invite's auth/preview state.
  return <OrgInvitation key={token} token={token} />
}

function OrgInvitation({ token }: { token?: string }) {
  const analytics = useAccountAnalytics()
  const { t } = useI18n()
  const navigate = useNavigate()
  const { session, loading: sessionLoading } = useFrontierSession()
  const [phase, setPhase] = useState<Phase>("initial")
  const [error, setError] = useState<string | null>(null)
  // The account is the invited one but has not confirmed its address (AQU-1579).
  const [emailUnverified, setEmailUnverified] = useState(false)
  const [orgName, setOrgName] = useState<string | null>(null)
  const [authMode, setAuthMode] = useState<AuthMode>("login")
  // AQU-1345: the identifier sign-up refused, carried into the sign-in form.
  const [loginPrefill, setLoginPrefill] = useState<string | null>(null)
  const [previewState, setPreviewState] = useState<PreviewState>({ status: "loading" })
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [rejectedJwt, setRejectedJwt] = useState<string | null>(null)
  const sessionExpired = !!session?.jwt && (isJwtExpired(session.jwt) || rejectedJwt === session.jwt)
  const hasValidSession = !!session?.jwt && !sessionExpired
  const previewJwt = hasValidSession ? session?.jwt : undefined
  const previewLoading = sessionLoading || previewState.jwt !== previewJwt || previewState.status === "loading"
  const preview = !previewLoading && previewState.status === "ready" ? previewState.preview : null

  // Public preview — who invited you, to which org, at what role (AQU-471).
  useEffect(() => {
    if (!token || sessionLoading) return
    let cancelled = false
    void previewOrgInvite(token, previewJwt).then((p) => {
      if (cancelled) return
      setPreviewState(p
        ? { status: "ready", preview: p, jwt: previewJwt }
        : { status: "unavailable", jwt: previewJwt })
    }).catch(() => {
      if (!cancelled) setPreviewState({ status: "error", jwt: previewJwt })
    })
    return () => {
      cancelled = true
    }
  }, [token, previewJwt, sessionLoading, previewAttempt])

  const previewSummary = preview ? (
    <div className="rounded-md border bg-muted/30 p-3 space-y-1.5">
      <p className="text-sm">
        <RichMessage
          k="org.joinOrgPage.organizationLine"
          values={{
            name: (
              <strong className="font-medium">
                {preview.orgName ?? t("org.joinOrgPage.unnamedOrgFallback")}
              </strong>
            ),
          }}
        />
      </p>
      <p className="text-xs text-muted-foreground">
        <RichMessage
          k={roleLineKey(!!preview.invitedBy, !!preview.email)}
          values={{
            ...(preview.invitedBy
              ? { inviter: <span className="font-medium">{preview.invitedBy}</span> }
              : {}),
            role: (
              <span className="capitalize">{preview.role.name.replace(/_/g, " ")}</span>
            ),
            ...(preview.email
              ? { email: <span className="font-mono">{preview.email}</span> }
              : {}),
          }}
        />
      </p>
    </div>
  ) : null

  async function accept(jwt: string) {
    if (!token) return
    setPhase("redeeming")
    setError(null)
    setEmailUnverified(false)
    try {
      const result = await acceptOrgInvite(jwt, token)
      analytics.capture(INVITE_REDEEMED, { invite_kind: "org", org_id: result.orgId })
      setOrgName(result.orgName)
      setPhase("done")
      setTimeout(() => navigate(orgHomePath(result.orgId)), 1200)
    } catch (err) {
      const status = err instanceof UserError ? err.status : undefined
      if (status === 403 && orgInviteRefusalCode(err) === "email_unverified") {
        // Same status as a wrong-account refusal, opposite situation: this is
        // the right account, so offer the verification link instead of telling
        // the person to sign in as someone else.
        setEmailUnverified(true)
      } else if (status === 403) {
        setError("This invite was sent to a different email address. Log in with the invited account.")
      } else if (status === 410) {
        setError("This invite link has expired or was already used. Ask the org owner for a fresh one.")
      } else if (status === 404) {
        setError("This invite link is invalid. Ask the org owner for a fresh one.")
      } else if (status === 401 || isJwtExpired(jwt)) {
        setRejectedJwt(jwt)
        setPhase("initial")
        return
      } else {
        setError("Couldn't join the organization. Please try again.")
      }
      setPhase("error")
    }
  }

  if (!token) {
    return (
      <JoinOrgShell>
        <CardHeader>
          <CardTitle role="heading" aria-level={1} className="flex items-center gap-2">
            <AlertCircle className="size-5 text-destructive" /> {t("auth.join.invalidInviteLink")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Button variant="outline" onClick={() => navigate("/")}>{t("error.notFound.goHome")}</Button>
        </CardContent>
      </JoinOrgShell>
    )
  }

  if (phase === "error") {
    return (
      <JoinOrgShell>
        <CardHeader>
          <CardTitle role="heading" aria-level={1} className="flex items-center gap-2">
            <AlertCircle className="size-5 text-destructive" /> {t("org.joinOrgPage.cantJoinTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {emailUnverified && session?.jwt ? (
            <EmailUnverifiedNotice
              jwt={session.jwt}
              accountEmail={session.email ?? null}
              onAccept={() => session.jwt && void accept(session.jwt)}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{error}</p>
          )}
          <Button variant="outline" onClick={() => navigate("/")}>{t("error.notFound.goHome")}</Button>
        </CardContent>
      </JoinOrgShell>
    )
  }

  if (phase === "done") {
    return (
      <JoinOrgShell>
        <CardHeader>
          <CardTitle role="heading" aria-level={1} className="flex items-center gap-2">
            <CheckCircle2 className="size-5 text-green-600" /> {t("org.joinOrgPage.youreInTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            {t("org.joinOrgPage.joinedRedirect", {
              org: orgName ?? t("org.joinOrgPage.fallbackOrgName"),
            })}
          </p>
        </CardContent>
      </JoinOrgShell>
    )
  }

  if (previewLoading) {
    return (
      <JoinOrgShell>
        <CardContent className="flex items-center justify-center gap-2 py-10">
          <Spinner />
          <p className="text-sm text-muted-foreground">{t("auth.join.loadingDetails")}</p>
        </CardContent>
      </JoinOrgShell>
    )
  }

  if (!preview) {
    const unavailable = previewState.status === "unavailable"
    return (
      <JoinOrgShell>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertCircle className="size-5 text-destructive" />
            {t(unavailable ? "org.joinOrgPage.unavailableTitle" : "org.joinOrgPage.previewErrorTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p role="alert" className="text-sm text-muted-foreground">
            {t(unavailable ? "org.joinOrgPage.unavailableDescription" : "org.joinOrgPage.previewErrorDescription")}
          </p>
          {!unavailable && (
            <Button onClick={() => {
              setPreviewState({ status: "loading", jwt: previewJwt })
              setPreviewAttempt((attempt) => attempt + 1)
            }}>{t("common.retry")}</Button>
          )}
          <Button variant="outline" onClick={() => navigate("/")}>{t("error.notFound.goHome")}</Button>
        </CardContent>
      </JoinOrgShell>
    )
  }

  // Signed in with a valid session → confirm + accept.
  if (hasValidSession) {
    return (
      <JoinOrgShell>
        <CardHeader>
          <CardTitle role="heading" aria-level={1} className="flex items-center gap-2">
            <Users className="size-5" />{" "}
            {preview?.orgName ? `Join ${preview.orgName}` : "Join organization"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {previewSummary}
          <Button
            onClick={() => session?.jwt && void accept(session.jwt)}
            disabled={phase === "redeeming"}
          >
            {phase === "redeeming" ? "Joining…" : "Accept invitation"}
          </Button>
        </CardContent>
      </JoinOrgShell>
    )
  }

  // Signed out → inline auth. The session hook updates reactively on success,
  // which re-renders into the confirm card above.
  return (
    <JoinOrgShell>
      <CardHeader>
        <CardTitle role="heading" aria-level={1} className="flex items-center gap-2">
          <Users className="size-5" />{" "}
          {preview?.orgName ? `Join ${preview.orgName}` : "Join organization"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {previewSummary}
        {authMode !== "forgot" && (
          <p className="text-sm text-muted-foreground">
            {authMode === "login"
              ? "Log in to accept your invitation."
              : "Create an account to accept your invitation."}
          </p>
        )}
        {authMode === "login" ? (
          <FrontierLoginForm
            onSuccess={() => {}}
            initialUsername={loginPrefill}
            onForgotPassword={() => setAuthMode("forgot")}
          />
        ) : authMode === "forgot" ? (
          <FrontierForgotPasswordForm
            onBack={() => setAuthMode("login")}
            returnTo={`/join-org/${token}`}
          />
        ) : (
          <FrontierSignupForm
            onSuccess={() => {}}
            onSwitchToLogin={(identifier) => {
              setLoginPrefill(identifier)
              setAuthMode("login")
            }}
          />
        )}
        {authMode !== "forgot" && (
          <button
            type="button"
            className="text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setAuthMode((m) => (m === "login" ? "signup" : "login"))}
          >
            {authMode === "login"
              ? "Need an account? Sign up"
              : "Already have an account? Log in"}
          </button>
        )}
      </CardContent>
    </JoinOrgShell>
  )
}
