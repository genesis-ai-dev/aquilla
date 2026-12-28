import { useId } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { useT } from "@/lib/i18n/I18nProvider"
import { setValidateOnImport, useValidateOnImport } from "@/lib/import/validate-on-import"

/**
 * AQU-2997: the import dialog's "validate what this import brings in" choice.
 * On by default. When the project's rules do not let this person validate, it
 * is shown off and says the text will arrive unvalidated, which is what the
 * server does with it.
 */
export function ValidateOnImportOption({ blocked }: {
  /** Why this person may not validate on the project, or null when they may. */
  blocked: "role" | "allowlist" | null
}) {
  const t = useT()
  const id = useId()
  const on = useValidateOnImport()
  return (
    <div className="flex items-start gap-2 border-t px-6 py-3 text-sm" data-testid="validate-on-import">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={blocked ? false : on}
        disabled={blocked !== null}
        onCheckedChange={(next) => setValidateOnImport(next === true)}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="font-medium">
          {t("importExport.validateOnImport.label")}
        </label>
        <p className="text-muted-foreground">
          {t(
            blocked === "role"
              ? "importExport.validateOnImport.blockedRole"
              : blocked === "allowlist"
                ? "importExport.validateOnImport.blockedAllowlist"
                : "importExport.validateOnImport.hint",
          )}
        </p>
      </div>
    </div>
  )
}
