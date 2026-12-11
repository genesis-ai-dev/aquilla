import { GoogleLoginButton } from "@/components/auth/GoogleLoginButton"
import { useForm } from "@tanstack/react-form"
import { z } from "zod"
import { useNavigate, useSearchParams, useLocation, Link } from "react-router-dom"
import { AuthRedirect } from "@/components/auth/AuthRedirect"
import { Button } from "@/components/ui/button"
import { AuthPage, AuthPanel } from "@/components/auth/AuthPage"
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RevealableInput } from "@/components/ui/revealable-input"
import { Spinner } from "@/components/ui/spinner"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { FrontierAuthError, isJwtExpired } from "@/lib/frontier/auth"
import { onboardingForBillingNext } from "@/lib/billing/intent"
import { navigateAfterAuth, safeLoginNext } from "@/lib/navigation/login-path"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { THIS_COMPUTER_PATH } from "@/components/this-computer/routes"
import { FrontierForgotPasswordForm } from "@/components/git-import/FrontierForgotPasswordForm"
import { isFieldInvalid } from "@/lib/forms/field-state"
import { requiredString } from "@/lib/forms/schemas"
import { useSubmitError } from "@/lib/forms/submit-error"
import { useState } from "react"
import { SessionHydrationError } from "@/components/SessionHydrationError"
import { useT } from "@/lib/i18n/I18nProvider"

type Mode = "login" | "forgot"

// The messages requiredString() composes ("<label> is required") are built
// inside lib/forms/schemas.ts, which cannot call the t() hook (AQU-510,
// out of scope) — these labels stay English there even though the visible
// FieldLabels below are translated.
const loginSchema = z.object({
  username: requiredString("Username or email"),
  password: requiredString("Password"),
})

export function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const changedEmail = typeof location.state?.emailChanged === "string" ? location.state.emailChanged : ""
  const [searchParams] = useSearchParams()
  const { session, loading, sessionLoadError, retrySessionLoad, login } = useFrontierSession()
  const t = useT()

  const next = safeLoginNext(searchParams.get("next"))
  const forceLogin = searchParams.get("reauth") === "1" || searchParams.get("add") === "1"

  const [mode, setMode] = useState<Mode>("login")
  const [isMigrating, setIsMigrating] = useState(false)
  const { submitError, setSubmitError, clearSubmitError } = useSubmitError()

  const alreadySignedIn = !!session && !isJwtExpired(session.jwt)

  const form = useForm({
    defaultValues: { username: changedEmail, password: "" },
    validators: { onSubmit: loginSchema },
    onSubmit: async ({ value }) => {
      clearSubmitError()
      setIsMigrating(false)
      try {
        await login(value.username, value.password, {
          onMigrationRequired: () => setIsMigrating(true),
        })
        navigateAfterAuth(navigate, next)
      } catch (err) {
        setSubmitError(err instanceof FrontierAuthError ? err.message : t("auth.login.failed"))
      }
    },
  })

  if (loading) {
    return <div className="flex min-h-screen items-center justify-center"><Spinner /></div>
  }

  if (sessionLoadError && !session) {
    return <SessionHydrationError retry={retrySessionLoad} />
  }

  if (alreadySignedIn && !forceLogin) {
    return <AuthRedirect to={next} />
  }

  return (
    <AuthPage>
      <AuthPanel>
        <CardHeader>
          <CardTitle role="heading" aria-level={1}>
            {mode === "login" ? t("auth.login.title") : t("auth.resetPassword.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          {changedEmail && <p role="status">{t("auth.emailChange.success")}</p>}
          {mode === "login" && <GoogleLoginButton next={next} />}

          {mode === "forgot" ? (
            <FrontierForgotPasswordForm onBack={() => setMode("login")} />
          ) : (
            <form
              id="login-form"
              onSubmit={(e) => {
                e.preventDefault()
                void form.handleSubmit()
              }}
              className="flex flex-col gap-4"
            >
              <FieldGroup className="gap-4">
                <form.Field
                  name="username"
                  children={(field) => {
                    const invalid = isFieldInvalid(field)
                    return (
                      <Field data-invalid={invalid}>
                        <FieldLabel htmlFor="login-user">{t("auth.login.aquillaUsernameLabel")}</FieldLabel>
                        <Input
                          id="login-user"
                          name={field.name}
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                          aria-invalid={invalid}
                          autoComplete="username"
                          autoFocus
                        />
                        {invalid && <FieldError errors={field.state.meta.errors} />}
                      </Field>
                    )
                  }}
                />
                <form.Field
                  name="password"
                  children={(field) => {
                    const invalid = isFieldInvalid(field)
                    return (
                      <Field data-invalid={invalid}>
                        <div className="flex items-center justify-between">
                          <FieldLabel htmlFor="login-pass">{t("auth.login.passwordLabel")}</FieldLabel>
                          <button
                            type="button"
                            onClick={() => setMode("forgot")}
                            className="min-h-8 text-xs text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                          >
                            {t("auth.login.forgotPasswordLink")}
                          </button>
                        </div>
                        <RevealableInput
                          id="login-pass"
                          name={field.name}
                          value={field.state.value}
                          onBlur={field.handleBlur}
                          onChange={(e) => field.handleChange(e.target.value)}
                          aria-invalid={invalid}
                          autoComplete="current-password"
                        />
                        {invalid && <FieldError errors={field.state.meta.errors} />}
                      </Field>
                    )
                  }}
                />
              </FieldGroup>
              {submitError && <FieldError>{submitError}</FieldError>}
              <form.Subscribe
                selector={(state) => state.isSubmitting}
                children={(isSubmitting) => (
                  <>
                    <Button
                      type="submit"
                      size="lg"
                      form="login-form"
                      className="w-full"
                      loading={isSubmitting}
                      aria-describedby={
                        isSubmitting && isMigrating
                          ? "login-account-setup-note"
                          : undefined
                      }
                    >
                      {isSubmitting
                        ? isMigrating
                          ? t("auth.login.submitMigrating")
                          : t("auth.login.submitLoggingIn")
                        : t("common.logIn")}
                    </Button>
                    {isSubmitting && isMigrating && (
                      <p
                        id="login-account-setup-note"
                        role="status"
                        aria-live="polite"
                        className="text-center text-xs text-muted-foreground"
                      >
                        {t("auth.login.migratingNote")}
                      </p>
                    )}
                  </>
                )}
              />
            </form>
          )}

          {/* i18n-exempt: mode is an internal state discriminator, not visible copy. */}
          {mode === "login" && (
            <p className="text-center text-sm text-muted-foreground">
              {t("auth.login.newHerePrefix")}{" "}
              <Link
                to={onboardingForBillingNext(next)}
                className="font-medium text-foreground underline-offset-4 hover:underline"
              >
                {t("auth.login.createAccountLink")}
              </Link>
            </p>
          )}
          {/* Desktop only: the 'This computer' workspace (Paratext bridge) works on local files and needs no Aquilla account. */}
          {mode === "login" && isTauriRuntime() && (
            <p className="text-center text-sm text-muted-foreground">
              <Link to={THIS_COMPUTER_PATH} className="font-medium text-foreground underline-offset-4 hover:underline" data-testid="login-this-computer-link">
                {t("paratextBridge.thisComputer.title")}
              </Link>
            </p>
          )}
        </CardContent>
      </AuthPanel>
    </AuthPage>
  )
}
