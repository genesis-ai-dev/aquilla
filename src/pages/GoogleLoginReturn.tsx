import { EmailChangeForm } from "@/components/settings/EmailChangeForm"
import { useEffect, useRef, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { AuthPage, AuthPanel } from "@/components/auth/AuthPage"
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RevealableInput } from "@/components/ui/revealable-input"
import { PrivacyStep } from "@/components/onboarding/steps/PrivacyStep"
import { FrontierForgotPasswordForm } from "@/components/git-import/FrontierForgotPasswordForm"
import { Spinner } from "@/components/ui/spinner"
import { useT } from "@/lib/i18n/I18nProvider"
import { useAccounts } from "@/hooks/useAccounts"
import { googleReturn } from "@/lib/frontier/google-return"
import { clearGoogleAttempt, saveGoogleProgress, googleRequest, readGoogleAttempt, type GooglePending, type GoogleSession } from "@/lib/frontier/google-login"
import { finalizeSession } from "@/lib/frontier/auth"
import { clearSignupAnalyticsChoice, readSignupAnalyticsChoice } from "@/lib/signup-analytics-choice"
import { confirmNewAccountAnalytics } from "@/lib/analytics-account"
import { toast } from "@/components/ui/toast"
import { loginPath, navigateAfterAuth } from "@/lib/navigation/login-path"
import type { MessageKey } from "@/lib/i18n/messages/en"

/**
 * What to tell the person, by the code the return leg failed with. `error`
 * also carries raw `Error.message` text from the exchange call, so anything
 * not named here falls back to the generic sentence.
 */
const RETURN_ERROR_KEY: Readonly<Record<string, MessageKey>> = {
  dev_access_restricted: "auth.login.devAccessRestricted",
  cancelled: "auth.google.cancelled",
  invalid_password: "auth.google.invalidPassword",
  identity_taken: "auth.google.identityTaken",
  rate_limited: "auth.google.rateLimited",
  session_failed: "auth.google.sessionFailed",
  // Both mean the one-time handoff is no longer usable: start again.
  expired_request: "auth.google.expired",
  restart: "auth.google.expired",
  settings_verification_required: "auth.security.linkFromSettings",
  unavailable: "auth.google.unavailableRestart",
}

function GoogleSignInReturn() {
  const t = useT(), navigate = useNavigate(), { adopt } = useAccounts()
  const [attempt] = useState(readGoogleAttempt)
  const [choice, setChoice] = useState(attempt?.choice ?? null)
  const [pending, setPending] = useState<GooglePending | null>(attempt?.pending ?? null)
  const initialError = !attempt || (!attempt.pending && !googleReturn?.get("code")) || googleReturn?.get("error") ? (googleReturn?.get("error") === "cancelled" ? "cancelled" : "expired_request") : ""
  const [busy, setBusy] = useState(!initialError && !pending), [error, setError] = useState(initialError)
  const [recovering, setRecovering] = useState(false)
  const [username, setUsername] = useState(""), [password, setPassword] = useState("")
  const started = useRef(false)
  const terminal = !!error && !["invalid_password", "identity_taken", "rate_limited", "signup_failed", "username_required", "dev_access_restricted"].includes(error)
  const errorKey = Object.hasOwn(RETURN_ERROR_KEY, error) ? RETURN_ERROR_KEY[error] : "auth.google.failed"
  const finish = async (result: GoogleSession) => {
    const session = await finalizeSession(result.username, result)
    await adopt(session)
    // Approval belongs only to a newly created account from this signup attempt.
    // Signing into an existing account never borrows the provisional choice.
    if (result.created && choice && readSignupAnalyticsChoice()?.revision === choice.revision) {
      try { await confirmNewAccountAnalytics(session.jwt, choice.allowed) }
      catch { toast.add({ type: "error", title: t("onboarding.privacy.saveFailed") }) }
    }
    clearSignupAnalyticsChoice(); clearGoogleAttempt()
    navigateAfterAuth(
      navigate,
      result.created ? "/preferences/login-methods?backup=1" : attempt?.next ?? "/app",
    )
  }
  useEffect(() => {
    if (started.current) return
    started.current = true
    const code = googleReturn?.get("code")
    if (pending || !attempt || !code || googleReturn?.get("error")) {
      return
    }
    void googleRequest<GooglePending | GoogleSession>("exchange", { code, verifier: attempt.verifier })
      .then(async result => { if ("access_token" in result) await finish(result); else { saveGoogleProgress(attempt.verifier, { pending: result }); setPending(result) } })
      .catch(err => setError(err instanceof Error ? err.message : "expired_request")).finally(() => setBusy(false))
    // One-time handoff must not be replayed by React StrictMode or re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { if (terminal) clearGoogleAttempt() }, [terminal])
  return <AuthPage><AuthPanel>
    <CardHeader><CardTitle role="heading" aria-level={1}>{t(pending?.step === "signup" ? "auth.google.chooseUsername" : pending?.step === "link" ? "auth.google.linkTitle" : "auth.google.continue")}</CardTitle></CardHeader>
    <CardContent className="flex flex-col gap-4">
      {busy && <Spinner />}
      {error && <p role="alert" className="text-sm text-destructive">{t(errorKey)}</p>}
      {recovering && <FrontierForgotPasswordForm onBack={() => setRecovering(false)} returnTo={attempt?.next} />}
      {!terminal && pending?.step === "signup" && !choice && <PrivacyStep onNext={() => {
        const confirmed = readSignupAnalyticsChoice()
        try { if (attempt) saveGoogleProgress(attempt.verifier, { choice: confirmed }); setChoice(confirmed) }
        catch { setError("unavailable") }
      }} onBack={() => navigate(loginPath({ next: attempt?.next, add: true }))} />}
      {pending && !terminal && !recovering && (pending.step !== "signup" || choice) && <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault(); if (!attempt || busy) return
        setBusy(true); setError("")
        void googleRequest<GoogleSession>("finish", { code: pending.continuation, verifier: attempt.verifier, ...(pending.step === "signup" ? { username } : { password }) })
          .then(finish).catch(err => setError(err instanceof Error ? err.message : "failed")).finally(() => { setPassword(""); setBusy(false) })
      }}>
        <p className="text-sm text-muted-foreground">{t(pending.step === "signup" ? "auth.google.usernameNote" : pending.step === "legacy" ? "auth.google.legacyNote" : "auth.google.linkNote")}</p>
        <FieldGroup><Field><FieldLabel htmlFor="google-account">{t("common.email")}</FieldLabel><Input id="google-account" value={pending.email} readOnly /></Field>
        {pending.step === "signup" ? <Field><FieldLabel htmlFor="google-username">{t("auth.signup.usernameLabel")}</FieldLabel><Input id="google-username" required minLength={3} maxLength={50} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} /></Field>
          : <Field><FieldLabel htmlFor="google-password">{t(pending.step === "legacy" ? "auth.google.codexPassword" : "auth.google.passwordLabel")}</FieldLabel><RevealableInput id="google-password" required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></Field>}
        </FieldGroup>
        <Button type="submit" disabled={busy}>{t(pending.step === "signup" ? "auth.signup.submitDefault" : "auth.google.linkSubmit")}</Button>
        {pending.step === "link" && <Button type="button" variant="link" onClick={() => setRecovering(true)}>{t("auth.login.forgotPasswordLink")}</Button>}
      </form>}
      <Link to={loginPath({ next: attempt?.next, add: true })} onClick={clearGoogleAttempt}>{t("auth.google.back")}</Link>
    </CardContent>
  </AuthPanel></AuthPage>
}

export function GoogleLoginReturn() {
  const [attempt] = useState(readGoogleAttempt)
  return attempt?.connectUsername ? <GoogleConnectReturn username={attempt.connectUsername} verifier={attempt.verifier} /> : <GoogleSignInReturn />
}
function GoogleConnectReturn({ username, verifier }: { username: string; verifier: string }) {
  const t = useT(), navigate = useNavigate(), { active, loading } = useAccounts()
  const [password, setPassword] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(false)
  useEffect(() => { setPassword(""); setError(false) }, [active?.username])
  const [saved] = useState(readGoogleAttempt)
  const code = googleReturn?.get("code") ?? saved?.connectCode
  useEffect(() => {
    if (code) { try { saveGoogleProgress(verifier, { connectCode: code }) } catch { setError(true) } }
  }, [code, verifier])
  const reauthentication=useRef<Promise<unknown>|null>(null)
  useEffect(() => {
    if (!saved?.reauthenticate || loading || !active || active.username!==username || !code) return
    let alive=true
    void (reauthentication.current ??= googleRequest("reauthenticate",{code,verifier},active.jwt)).then(()=>{if(alive){clearGoogleAttempt();navigate("/preferences/login-methods",{replace:true})}}).catch(()=>{if(alive)setError(true)})
    return()=>{alive=false}
  },[saved,loading,active,username,code,verifier,navigate])
  if(saved?.reauthenticate) return <AuthPage><AuthPanel><CardContent>{(error || (!loading && (!active || active.username !== username || !code)))?<p role="alert">{t("auth.security.googleVerificationFailedReturnToLoginMethodsAnd")}</p>:<p>{t("auth.security.verifyingYourGoogleAccount")}</p>}<Link to="/preferences/login-methods">{t("auth.security.backToLoginMethods")}</Link></CardContent></AuthPanel></AuthPage>
  const matching = active?.username === username
  if (saved?.emailChange && !loading && matching && code && active) return <AuthPage><AuthPanel><CardHeader><CardTitle>{t("auth.emailChange.title")}</CardTitle></CardHeader><CardContent><EmailChangeForm jwt={active.jwt} passwordAvailable={false} onSetPassword={() => { clearGoogleAttempt(); navigate("/preferences/login-methods") }} onBack={() => { clearGoogleAttempt(); navigate("/preferences/login-methods") }} /></CardContent></AuthPanel></AuthPage>
  return <AuthPage><AuthPanel><CardHeader><CardTitle>{t("auth.google.linkTitle")}</CardTitle></CardHeader>
    <CardContent className="flex flex-col gap-4">
      {loading ? <Spinner /> : !matching ? <p role="alert">{t("auth.methods.accountChanged")}</p> : !code ? <p role="alert">{t("auth.google.cancelled")}</p> : <form className="flex flex-col gap-4" onSubmit={event => {
        event.preventDefault(); if (busy || !active || !matching) return
        setBusy(true); setError(false)
        void googleRequest("connect", { code, verifier, password }, active.jwt).then(() => {
          clearGoogleAttempt(); navigate("/preferences/login-methods", { replace: true })
        }).catch(() => setError(true)).finally(() => { setPassword(""); setBusy(false) })
      }}>
        <p>{t("auth.methods.connectNote")}</p>
        <p>{username}</p>
        {error && <p role="alert">{t("auth.methods.connectFailed")}</p>}
        <FieldGroup><Field><FieldLabel htmlFor="connect-google-password">{t("auth.google.passwordLabel")}</FieldLabel>
          <RevealableInput id="connect-google-password" required autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} /></Field></FieldGroup>
        <Button type="submit" disabled={busy}>{t("auth.methods.connect")}</Button>
      </form>}
      <Link to="/preferences/login-methods" onClick={clearGoogleAttempt}>{t("auth.methods.back")}</Link>
    </CardContent>
  </AuthPanel></AuthPage>
}
