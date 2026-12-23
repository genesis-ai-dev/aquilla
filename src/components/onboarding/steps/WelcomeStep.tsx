import { Button } from "@/components/ui/button"
import { useBrand } from "@/branding/use-brand"
import { useT } from "@/lib/i18n/I18nProvider"

export function WelcomeStep({ onNext }: { onNext: () => void }) {
  const t = useT()
  const brand = useBrand()
  const Mark = brand.logo.Mark
  const { onboardingName, onboardingSubhead } = brand.marketing
  return (
    <div className="text-center space-y-6">
      <Mark className="mx-auto size-20" />
      <div className="space-y-2">
        <h1 className="text-3xl font-bold tracking-tight">{t("onboarding.step.welcome.headline", { brand: onboardingName })}</h1>
        <p className="text-muted-foreground">
          {"key" in onboardingSubhead ? t(onboardingSubhead.key) : onboardingSubhead.text}
        </p>
      </div>
      <Button size="lg" onClick={onNext} className="w-full">
        {t("onboarding.step.welcome.getStarted")}
      </Button>
    </div>
  )
}
