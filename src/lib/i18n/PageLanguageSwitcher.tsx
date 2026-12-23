import { useI18nOptional } from "./I18nProvider"
import { LanguageSwitcher } from "./LanguageSwitcher"

/**
 * The language switcher on a page with no app chrome: signing in, resetting a
 * password, opening an invite or a shared link (AQU-3025). It is the page's
 * first row, at the reading end, so it never covers the card below it on a
 * small phone and moves to the left for a right-to-left language.
 */
export function PageLanguageSwitcher() {
  // No provider, nothing to switch (as in AppShell).
  if (!useI18nOptional()) return null
  return (
    <div className="flex w-full shrink-0 justify-end">
      <LanguageSwitcher showName />
    </div>
  )
}
