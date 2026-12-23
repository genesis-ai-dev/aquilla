import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { useBrand } from "@/branding/use-brand"
import { Card } from "@/components/ui/card"
import { PageLanguageSwitcher } from "@/lib/i18n/PageLanguageSwitcher"
import { VersionBadge } from "@/components/VersionBadge"

/** The standalone counterpart to the app's account dialog. */
export function AuthPage({ children, label }: { children: ReactNode; label?: string }) {
  const brand = useBrand()
  const Mark = brand.logo.Mark

  return (
    <main aria-label={label} className="flex h-svh flex-col items-center bg-background p-4 sm:p-6">
      <PageLanguageSwitcher />
      <div className="flex min-h-0 w-full flex-1 flex-col overflow-y-auto pt-2 pb-12 sm:pb-16">
        <div className="m-auto flex w-full max-w-md shrink-0 flex-col gap-6">
          <Link to="/app" className="mx-auto inline-flex items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring">
            <Mark className="size-9" aria-hidden />
            <span className="text-lg font-semibold">{brand.app.name}</span>
          </Link>
          {children}
        </div>
      </div>
      <footer className="shrink-0 w-full self-start">
        <VersionBadge inline />
      </footer>
    </main>
  )
}

export function AuthPanel({ children }: { children: ReactNode }) {
  return <Card className="w-full [--card-spacing:--spacing(6)]">{children}</Card>
}
