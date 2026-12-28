// The credit for the UBS list, shown wherever the panel lists parallels from
// it. The licence (CC BY-SA 4.0) requires it: the owner's name as they give
// it, the source and the licence. Never translated.

// i18n-exempt the owner's own credit line, kept as they give it
const NAME = "UBS Parallel Passage Database"
// i18n-exempt the owner's own credit line, kept as they give it
const OWNER = "© 2023 United Bible Societies"
// i18n-exempt the licence's identifier
const LICENSE = "CC BY-SA 4.0"
const SOURCE_URL = "https://github.com/ubsicap/ubs-open-license/tree/main/parallel%20passages"
const LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
const LINK = "underline decoration-dotted underline-offset-2 hover:text-foreground"

export function UbsParallelsCredit() {
  return (
    <p dir="ltr" data-testid="ubs-parallels-credit" className="px-3 py-1.5 text-[10px] text-muted-foreground/70">
      <a href={SOURCE_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
        {NAME}
      </a>
      {`, ${OWNER} · `}
      <a href={LICENSE_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
        {LICENSE}
      </a>
    </p>
  )
}
