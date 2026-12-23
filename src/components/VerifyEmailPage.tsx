import { useEffect, useState } from "react"
import { useSearchParams, useNavigate } from "react-router-dom"
import { CheckCircle2, AlertCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { verifyEmail } from "@/lib/frontier/auth"
import { useT } from "@/lib/i18n/I18nProvider"
import { PageLanguageSwitcher } from "@/lib/i18n/PageLanguageSwitcher"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { isNetworkFailure } from "@/lib/errors/user-error"

type Phase = "verifying" | "done" | "error"

/**
 * Email-verification landing page (/verify-email?token=…). Soft verification:
 * it confirms the address but the user is never blocked from using Aquilla, so
 * this page is purely confirmatory — success just reassures and points home.
 */
export function VerifyEmailPage() {
  const t = useT()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const token = params.get("token")
  const [phase, setPhase] = useState<Phase>("verifying")
  // A key, not the words, so the switcher above changes this sentence too.
  const [errorKey, setErrorKey] = useState<MessageKey>("auth.verifyEmail.verificationFailed")

  useEffect(() => {
    if (!token) {
      setErrorKey("auth.verifyEmail.missingToken")
      setPhase("error")
      return
    }
    let cancelled = false
    void (async () => {
      try {
        await verifyEmail(token)
        if (!cancelled) setPhase("done")
      } catch (err) {
        if (!cancelled) {
          console.warn("[verify-email]", err)
          setErrorKey(isNetworkFailure(err) ? "auth.join.networkError" : "auth.verifyEmail.verificationFailed")
          setPhase("error")
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [token])

  return (
    <div className="flex min-h-screen flex-col items-center p-4 sm:p-6">
      <PageLanguageSwitcher />
      <Card className="my-auto w-full max-w-md">
        {phase === "verifying" && (
          <CardContent className="flex items-center justify-center gap-2 py-10">
            <Spinner /> <span className="text-sm">{t("auth.verifyEmail.verifying")}</span>
          </CardContent>
        )}
        {phase === "done" && (
          <>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 className="size-5 text-green-600" /> {t("auth.verifyEmail.verified")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                {t("auth.verifyEmail.confirmedBody")}
              </p>
              <Button onClick={() => navigate("/")}>{t("auth.verifyEmail.goToApp")}</Button>
            </CardContent>
          </>
        )}
        {phase === "error" && (
          <>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <AlertCircle className="size-5 text-destructive" /> {t("auth.verifyEmail.couldntVerify")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">{t(errorKey)}</p>
              <p className="text-xs text-muted-foreground">
                {t("auth.verifyEmail.stillUsable")}
              </p>
              <Button variant="outline" onClick={() => navigate("/")}>
                {t("auth.verifyEmail.goToApp")}
              </Button>
            </CardContent>
          </>
        )}
      </Card>
    </div>
  )
}
