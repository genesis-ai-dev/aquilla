// Door43 (DCS) catalog browser (spec §9.1). Filter released Resource Containers
// by language / subject / owner / stage against the DCS Catalog search, list the
// matches, and hand the chosen entry back to the caller. The caller (ImportDialog)
// runs importDcsResource + persists the cursor — this component is search + pick
// only, so it stays reusable for the aligned-target flow too.

import { useCallback, useEffect, useRef, useState } from "react"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { RichMessage } from "@/lib/i18n/RichMessage"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { Search, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AppTooltip } from "@/components/ui/tooltip"
import { DateTooltip } from "@/components/ui/date-tooltip"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { LanguageComboboxInput } from "@/components/LanguageComboboxInput"
import { nameForLanguageCode } from "@/lib/languages/catalog"
import { codeForLanguageLabel } from "@/lib/lanes/backfill-plan"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { DcsClient, type CatalogSearchParams } from "@/lib/dcs/catalog"
import { toDcsLangSeed } from "@/lib/dcs/lang-seed"
import { isSupportedCatalogEntry } from "@/lib/dcs/resource-map"
import type { DcsCatalogEntry } from "@/lib/dcs/types"
import { errorText } from "@/lib/errors/user-error"

// Sentinel for "any" in the Select — Base UI/Radix selects can't carry an empty
// string value, so we map this back to `undefined` when building the query.
const ANY = "__any__"

/** Owners users start from most often. `unfoldingWord` is the English upstream
 *  author; the rest are the largest Gateway-Language orgs. Free-text owner is
 *  also allowed via the input below. */
// i18n-exempt Door43 organisation account names — query values, never translated
const OWNER_OPTIONS = ["unfoldingWord", "Door43-Catalog", "STR", "es-419_gl", "ru_gl"]

/** Subjects we surface as first-class filters. The catalog holds more, but these
 *  cover the v1 resource stack (spec §4). "Any" leaves the filter off. */
// i18n-exempt DCS catalog `subject` query values — sent verbatim to the API
const SUBJECT_OPTIONS = [
  "Aligned Bible",
  "Bible",
  "Greek New Testament",
  "Hebrew Old Testament",
  "Open Bible Stories",
  "TSV Translation Notes",
  "TSV Translation Questions",
  "Translation Words",
  "Translation Academy",
]

/** Release stages (spec §6 — track prod releases by default). The label is held
 *  as a catalog key because this table lives at module scope, where the `t`
 *  hook cannot be called; it is resolved at the render site instead. */
const STAGE_OPTIONS: { value: string; labelKey: MessageKey }[] = [
  { value: "prod", labelKey: "importExport.dcs.stageProd" },
  { value: "preprod", labelKey: "importExport.dcs.stagePreprod" },
  { value: "latest", labelKey: "importExport.dcs.stageLatest" },
]

export interface DcsCatalogBrowserProps {
  /** Called with the picked catalog entry. The parent runs the import. */
  onPick: (entry: DcsCatalogEntry) => void
  /** Injected in tests to mock the network; defaults to a real DcsClient. */
  client?: DcsClient
  /** Pre-seed the language filter (e.g. the project's source language). */
  defaultLang?: string
}

export function DcsCatalogBrowser({ onPick, client, defaultLang }: DcsCatalogBrowserProps) {
  const { t } = useI18n()
  // A stable client instance across renders (real network unless injected).
  const clientRef = useRef<DcsClient>(client ?? new DcsClient())

  // The catalog query is always a code. The name field is what people type;
  // the code field is the derived tag and stays editable when that derivation
  // is wrong (AQU-1792). Empty seed → "en".
  const [languageName, setLanguageName] = useState(
    () => nameForLanguageCode(toDcsLangSeed(defaultLang) || "en") ?? "",
  )
  const [lang, setLang] = useState(() => toDcsLangSeed(defaultLang) || "en")
  const codeTouched = useRef(false)
  const [owner, setOwner] = useState<string>("unfoldingWord")
  const [ownerText, setOwnerText] = useState("")
  const [subject, setSubject] = useState<string>(ANY)
  const [stage, setStage] = useState<string>("prod")

  const [results, setResults] = useState<DcsCatalogEntry[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Guards against a slow search overwriting a newer one (AD-3 read pattern).
  const searchSeq = useRef(0)

  const runSearch = useCallback(async () => {
    const seq = ++searchSeq.current
    setLoading(true)
    setError(null)
    const effectiveOwner = ownerText.trim() || (owner === ANY ? "" : owner)
    const params: CatalogSearchParams = {
      ...(lang.trim() ? { lang: lang.trim() } : {}),
      ...(effectiveOwner ? { owner: effectiveOwner } : {}),
      ...(subject !== ANY ? { subject } : {}),
      ...(stage ? { stage } : {}),
      limit: 100,
    }
    try {
      const rows = await clientRef.current.searchCatalog(params)
      if (seq !== searchSeq.current) return // a newer search superseded us
      setResults(rows)
    } catch (err) {
      if (seq !== searchSeq.current) return
      setError(errorText(err, t("importExport.dcs.catalogSearchFailed")))
      setResults([])
    } finally {
      if (seq === searchSeq.current) setLoading(false)
    }
  }, [lang, owner, ownerText, subject, stage, t])

  // Run an initial search on mount so the panel isn't empty.
  useEffect(() => {
    void runSearch()
    // Only on mount — subsequent searches are user-triggered via the button /
    // Enter key. runSearch is stable enough; deps intentionally omitted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="flex flex-col gap-3 py-1">
      <p className="text-xs text-muted-foreground">
        <RichMessage
          k="importExport.dcs.catalogIntro"
          values={{
            link: (
              <a
                href="https://git.door43.org"
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                Door43
              </a>
            ),
          }}
        />
      </p>

      {/* Filters */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="flex flex-col gap-1 text-xs">
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t("importExport.dcs.languageFilterLabel")}</span>
            <LanguageComboboxInput
              value={languageName}
              onValueChange={(next) => {
                setLanguageName(next)
                if (codeTouched.current) return
                const derived = codeForLanguageLabel(next)
                if (derived) setLang(derived)
              }}
              placeholder={t("importExport.dcs.languageNamePlaceholder")}
              aria-label={t("importExport.dcs.languageFilterLabel")}
              className="h-8 text-sm"
              onKeyDown={(e) => {
                if (e.key === "Enter") void runSearch()
              }}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">{t("importExport.dcs.languageCodeAriaLabel")}</span>
            <Input
              value={lang}
              onChange={(e) => {
                codeTouched.current = true
                setLang(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void runSearch()
              }}
              aria-label={t("importExport.dcs.languageCodeAriaLabel")}
              className="h-8 text-sm"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{t("importExport.dcs.ownerFilterLabel")}</span>
          <Select
            value={ownerText.trim() ? ANY : owner}
            onValueChange={(v) => { setOwner(v ?? ANY); setOwnerText("") }}
          >
            <SelectTrigger className="h-8 text-sm" aria-label={t("importExport.dcs.ownerFilterLabel")}>
              <SelectValue placeholder={t("importExport.dcs.anyOwner")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>{t("importExport.dcs.anyOwner")}</SelectItem>
              {OWNER_OPTIONS.map((o) => (
                <SelectItem key={o} value={o}>{o}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{t("importExport.dcs.subjectFilterLabel")}</span>
          <Select value={subject} onValueChange={(v) => setSubject(v ?? ANY)}>
            <SelectTrigger className="h-8 text-sm" aria-label={t("importExport.dcs.subjectFilterLabel")}>
              <SelectValue placeholder={t("importExport.dcs.anySubject")} />
            </SelectTrigger>
            {/* Grow past the narrow filter trigger so long subjects aren't clipped. */}
            <SelectContent>
              <SelectItem value={ANY}>{t("importExport.dcs.anySubject")}</SelectItem>
              {SUBJECT_OPTIONS.map((s) => (
                <SelectItem key={s} value={s}>{s}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">{t("importExport.dcs.stageFilterLabel")}</span>
          <Select value={stage} onValueChange={(v) => setStage(v ?? "prod")}>
            <SelectTrigger className="h-8 text-sm" aria-label={t("importExport.dcs.stageFilterLabel")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STAGE_OPTIONS.map((s) => (
                <SelectItem key={s.value} value={s.value}>{t(s.labelKey)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      </div>

      <div className="flex items-center gap-2">
        <Input
          value={ownerText}
          onChange={(e) => setOwnerText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void runSearch() }}
          placeholder={t("importExport.dcs.customOwnerPlaceholder")}
          aria-label={t("importExport.dcs.customOwnerAriaLabel")}
          className="h-8 flex-1 text-sm"
        />
        <Button onClick={() => void runSearch()} disabled={loading}>
          {loading ? <Spinner className="size-4" /> : <Search className="size-4" />}
          {t("nav.search")}
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* Results — native scroll (ScrollArea's size-full viewport can't resolve
          against a max-h-only root; long lists would paint past the border). */}
      <div className="max-h-72 overflow-y-auto rounded border">
        {loading && results === null ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Spinner className="size-4" /> {t("importExport.dcs.loadingCatalog")}
          </div>
        ) : results && results.length > 0 ? (
          <ul className="divide-y">
            {results.map((entry) => {
              // Pre-import support check (entry-side signals only) — unsupported
              // resources are shown but not pickable, so the user never hits
              // importDcsResource's "no route" throw AFTER committing.
              const supported = isSupportedCatalogEntry(entry)
              const unsupportedReason = t("importExport.dcs.unsupportedResourceTooltip")
              return (
                <li key={`${entry.fullName}@${entry.ref}`} className="list-none">
                  {/* AQU-2260: the greyed row says why on click. AppTooltip
                      wraps the disabled button itself, so the reason opens in
                      a note on click and nothing shows on hover. */}
                  <AppTooltip
                    content={supported ? undefined : unsupportedReason}
                    disabledTriggerClassName="flex w-full"
                  >
                  <button
                    type="button"
                    disabled={!supported}
                    onClick={() => onPick(entry)}
                    className={
                      supported
                        ? "flex w-full flex-col items-start gap-1 px-3 py-2 text-start hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                        : "flex w-full cursor-not-allowed flex-col items-start gap-1 px-3 py-2 text-start opacity-50"
                    }
                  >
                    <div className="flex w-full items-baseline gap-2">
                      <span className="truncate text-sm font-medium">{entry.fullName}</span>
                      {entry.ref && (
                        <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                          {entry.ref}
                        </Badge>
                      )}
                      {!supported && (
                        <Badge variant="outline" className="shrink-0 px-1.5 py-0 text-[10px]">
                          {t("importExport.dcs.notYetSupportedBadge")}
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      {entry.subject && <span>{entry.subject}</span>}
                      {entry.language && <span>· {entry.languageTitle || entry.language}</span>}
                      {entry.released && (
                        <span>
                          · <DateTooltip value={entry.released} label={t("common.date.released")} />
                        </span>
                      )}
                    </div>
                  </button>
                  </AppTooltip>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-1 py-8 text-center text-sm text-muted-foreground">
            <RefreshCw className="size-4 opacity-60" />
            <p>{t("importExport.dcs.noResults")}</p>
            <p className="text-xs">{t("importExport.dcs.noResultsHint")}</p>
          </div>
        )}
      </div>
    </div>
  )
}
