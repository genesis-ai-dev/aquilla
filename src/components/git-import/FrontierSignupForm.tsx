import { GoogleLoginButton } from "@/components/auth/GoogleLoginButton"
import { useEffect, useRef, useState } from "react"
import { useForm } from "@tanstack/react-form"
import { z } from "zod"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Check, X } from "lucide-react"
import { RevealableInput } from "@/components/ui/revealable-input"
import { Spinner } from "@/components/ui/spinner"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useT, type TFunction } from "@/lib/i18n/I18nProvider"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { FrontierAuthError } from "@/lib/frontier/auth"
import { isFieldInvalid } from "@/lib/forms/field-state"
import { useSubmitError } from "@/lib/forms/submit-error"
import type { FrontierSession } from "@/lib/frontier/types"

/** Pure function — exported for unit testing. */
export function checkPasswordRequirements(password: string, email: string) {
  const emailLocal = email.trim().toLowerCase().split("@")[0]
  return {
    minLength: password.length >= 8,
    notContainsEmail:
      emailLocal.length < 3
        ? true
        : !password.toLowerCase().includes(emailLocal),
  }
}

/** Weak/medium/strong heuristic — length + digit + symbol. */
export function passwordStrength(password: string): "weak" | "medium" | "strong" {
  if (password.length === 0) return "weak"
  let score = 0
  if (password.length >= 8) score++
  if (password.length >= 12) score++
  if (/[0-9]/.test(password)) score++
  if (/[^A-Za-z0-9]/.test(password)) score++
  if (score <= 1) return "weak"
  if (score === 2) return "medium"
  return "strong"
}

/** The word shown for each strength. */
export const PASSWORD_STRENGTH_LABEL = {
  weak: "auth.resetPassword.strengthWeak",
  medium: "auth.resetPassword.strengthMedium",
  strong: "auth.resetPassword.strengthStrong",
} as const satisfies Record<ReturnType<typeof passwordStrength>, MessageKey>

function PasswordChecklist({ password, email }: { password: string; email: string }) {
  const t = useT()
  const checks = checkPasswordRequirements(password, email)
  const strength = passwordStrength(password)
  const hasTyped = password.length > 0

  const strengthColor = {
    weak: "bg-destructive",
    medium: "bg-yellow-400",
    strong: "bg-green-500",
  }[strength]

  const strengthWidth = { weak: "w-1/3", medium: "w-2/3", strong: "w-full" }[strength]

  const items: { key: keyof typeof checks; label: string }[] = [
    { key: "minLength", label: t("auth.resetPassword.checklistMinLength") },
    { key: "notContainsEmail", label: t("auth.signup.checklistNotContainsEmail") },
  ]

  return (
    <div className="mt-1.5 flex flex-col gap-1">
      {items.map(({ key, label }) => {
        const ok = checks[key]
        return (
          <div key={key} className="flex items-center gap-1.5 text-xs">
            {ok ? (
              <Check className="h-3 w-3 text-green-500 shrink-0" />
            ) : (
              <X className="h-3 w-3 text-muted-foreground shrink-0" />
            )}
            <span className={ok ? "text-green-600" : "text-muted-foreground"}>{label}</span>
          </div>
        )
      })}
      {hasTyped && (
        <div className="mt-1 flex flex-col gap-0.5">
          <div className="h-1 w-full rounded bg-muted overflow-hidden">
            <div className={`h-full rounded transition-all ${strengthColor} ${strengthWidth}`} />
          </div>
          <p className="text-[10px] text-muted-foreground">
            {t("auth.resetPassword.checklistStrengthPrefix", { strength: t(PASSWORD_STRENGTH_LABEL[strength]) })}
          </p>
        </div>
      )}
    </div>
  )
}

/** Built per-render so its messages resolve in the active locale — the same
 *  shape OrgCreateDialog uses. `lib/forms/schemas.ts` helpers stay English
 *  because they cannot reach the `t()` hook (AQU-510). */
function buildSignupSchema(t: TFunction) {
  return z
    .object({
      username: z
        .string()
        .trim()
        .min(3, t("auth.signup.usernameTooShort"))
        .max(50, t("auth.signup.usernameTooLong")),
      email: z
        .string()
        .trim()
        .min(1, t("auth.resetPassword.emailRequired"))
        .refine(value => value.length === 0 || z.string().email().safeParse(value).success, t("auth.resetPassword.emailInvalid")),
      password: z.string().min(1, t("auth.signup.passwordRequired")),
    })
    .superRefine((data, ctx) => {
      const checks = checkPasswordRequirements(data.password, data.email)
      if (data.password.length > 0 && !checks.minLength) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: t("auth.resetPassword.passwordTooShort"),
          path: ["password"],
        })
      }
      if (!checks.notContainsEmail) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: t("auth.signup.passwordContainsEmail"),
          path: ["password"],
        })
      }
    })
}

interface FrontierSignupFormProps {
  returnTo?: string
  onSuccess: (session: FrontierSession) => void | Promise<void>
  /** Prefills invite-bound signup forms without overriding user edits. */
  initialEmail?: string | null
  /**
   * AQU-1345: leave for the sign-in form carrying the identifier that was
   * refused. Present only on surfaces that actually host both forms; where it
   * is absent the redirection copy still renders, just without the shortcut.
   */
  onSwitchToLogin?: (identifier: string) => void
}

export function FrontierSignupForm({ onSuccess, initialEmail, onSwitchToLogin, returnTo }: FrontierSignupFormProps) {
  const { register } = useFrontierSession()
  const t = useT()
  const { submitError, setSubmitError, clearSubmitError } = useSubmitError()
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const emailEditedRef = useRef(false)
  /**
   * AQU-1345: the identifier a 409 was refused for, or null when the last
   * submit failed some other way. Held separately from `submitError` because
   * this is not a field to correct — it is a different route through the
   * product, and it renders as copy plus an action rather than as a field error.
   */
  const [takenIdentifier, setTakenIdentifier] = useState<string | null>(null)

  const form = useForm({
    defaultValues: { username: "", email: initialEmail ?? "", password: "" },
    validators: { onSubmit: buildSignupSchema(t) },
    onSubmit: async ({ value }) => {
      clearSubmitError()
      setTakenIdentifier(null)
      try {
        const session = await register(value.username.trim(), value.email.trim(), value.password)
        await onSuccess(session)
      } catch (err) {
        // A 409 from /register is only ever "this identity is taken" — the
        // worker collapses the Neon-duplicate and the legacy-Codex-reservation
        // branches onto one byte-identical body precisely so neither the client
        // nor an attacker can tell them apart (auth-worker/src/routes/auth.ts).
        // So branch on the STATUS, never on the English detail text: the copy
        // must be word-for-word the same either way, and it has to stay right
        // when the surrounding UI is running in another language.
        if (err instanceof FrontierAuthError && err.status === 409) {
          setTakenIdentifier(value.username.trim() || value.email.trim())
          return
        }
        setSubmitError(err instanceof FrontierAuthError ? err.message : t("auth.signup.failedGeneric"))
      }
    },
  })

  useEffect(() => {
    if (!emailEditedRef.current && initialEmail) {
      form.setFieldValue("email", initialEmail)
    }
  }, [form, initialEmail])

  useEffect(() => {
    const handleOnline = () => setIsOnline(true)
    const handleOffline = () => setIsOnline(false)
    window.addEventListener("online", handleOnline)
    window.addEventListener("offline", handleOffline)
    return () => {
      window.removeEventListener("online", handleOnline)
      window.removeEventListener("offline", handleOffline)
    }
  }, [])

  return (
    <form
      id="signup-form"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
      className="flex flex-col gap-3"
    >
      {!isOnline && (
        <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          {t("auth.login.offlineNotice")}
        </p>
      )}
      <GoogleLoginButton signup next={returnTo} />
      <FieldGroup>
        <form.Field
          name="username"
          children={(field) => {
            const invalid = isFieldInvalid(field)
            return (
              <Field data-invalid={invalid}>
                <FieldLabel htmlFor="s-user">{t("auth.signup.usernameLabel")}</FieldLabel>
                <Input
                  id="s-user"
                  name={field.name}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  aria-invalid={invalid}
                  autoComplete="username"
                  maxLength={50}
                />
                {invalid && <FieldError errors={field.state.meta.errors} />}
              </Field>
            )
          }}
        />
        <form.Field
          name="email"
          children={(field) => {
            const invalid = isFieldInvalid(field)
            return (
              <Field data-invalid={invalid}>
                <FieldLabel htmlFor="s-email">{t("common.email")}</FieldLabel>
                <Input
                  id="s-email"
                  name={field.name}
                  type="email"
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => {
                    emailEditedRef.current = true
                    field.handleChange(e.target.value)
                  }}
                  aria-invalid={invalid}
                  autoComplete="email"
                />
                {invalid && <FieldError errors={field.state.meta.errors} />}
              </Field>
            )
          }}
        />
        <form.Subscribe
          selector={(state) => state.values.email}
          children={(email) => (
            <form.Field
              name="password"
              children={(field) => {
                const invalid = isFieldInvalid(field)
                return (
                  <Field data-invalid={invalid}>
                    <FieldLabel htmlFor="s-pass">{t("auth.login.passwordLabel")}</FieldLabel>
                    <RevealableInput
                      id="s-pass"
                      name={field.name}
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      aria-invalid={invalid}
                      autoComplete="new-password"
                    />
                    <PasswordChecklist password={field.state.value} email={email} />
                    {invalid && <FieldError errors={field.state.meta.errors} />}
                  </Field>
                )
              }}
            />
          )}
        />
      </FieldGroup>
      {submitError && <FieldError>{submitError}</FieldError>}
      {takenIdentifier !== null && (
        <div
          role="alert"
          data-testid="signup-identity-taken"
          className="flex flex-col items-start gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm"
        >
          <p>{t("auth.signup.identityTaken")}</p>
          {onSwitchToLogin && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onSwitchToLogin(takenIdentifier)}
            >
              {t("auth.login.submitDefault")}
            </Button>
          )}
        </div>
      )}
      <Button type="submit" size="lg" form="signup-form" className="w-full">
        {form.state.isSubmitting && <Spinner data-icon="inline-start" />}
        {form.state.isSubmitting ? t("auth.signup.submitCreating") : t("auth.signup.submitDefault")}
      </Button>
    </form>
  )
}
