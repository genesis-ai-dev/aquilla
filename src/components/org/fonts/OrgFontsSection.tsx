// The organization's font library: the licensed font files the paged InDesign
// preview sets text in. Lists what is uploaded, lets a Maintainer add and
// remove faces, and marks which faces of the last previewed file are still
// missing.

import { useRef, useState, type ChangeEvent } from "react"
import { Check, CircleAlert, Trash2, Upload } from "lucide-react"
import { findOrgFont, MAX_ORG_FONT_BYTES, type OrgFontDto } from "../../../../shared/org-fonts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"
import type { OrgFontsState } from "@/hooks/useOrgFonts"
import { UserError } from "@/lib/errors/user-error"
import { useFormat } from "@/lib/i18n/format"
import { useT } from "@/lib/i18n/I18nProvider"
import { deleteOrgFont, uploadOrgFont } from "@/lib/org-fonts/api"
import type { NeededFaces } from "@/lib/org-fonts/needed-faces"

export interface OrgFontsSectionProps {
  state: OrgFontsState
  orgId: number
  jwt: string
  /** The faces the last previewed InDesign file uses, if one was previewed on this device. */
  needed: NeededFaces | null
}

const byName = (a: OrgFontDto, b: OrgFontDto): number =>
  a.family.localeCompare(b.family) || a.style.localeCompare(b.style)

export function OrgFontsSection({ state, orgId, jwt, needed }: OrgFontsSectionProps) {
  const t = useT()
  const format = useFormat()
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [busy, setBusy] = useState(false)

  if (state.status === "loading") {
    return <p role="status" aria-busy className="text-sm text-muted-foreground">{t("common.loading")}</p>
  }
  if (state.status !== "ready") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t(state.status === "forbidden" ? "documentPreview.fonts.forbidden" : "documentPreview.fonts.error")}
      </p>
    )
  }
  const { data, setPayload } = state
  const { fonts, canManage } = data

  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ""
    if (files.length === 0) return
    setBusy(true)
    const saved: OrgFontDto[] = []
    for (const file of files) {
      if (file.size > MAX_ORG_FONT_BYTES) {
        toast.add({ type: "error", title: t("documentPreview.fonts.tooLarge", { name: file.name, limit: format.bytes(MAX_ORG_FONT_BYTES) }) })
        continue
      }
      try {
        saved.push((await uploadOrgFont(jwt, orgId, file)).font)
      } catch (error) {
        const unsupported = error instanceof UserError && error.status === 415
        toast.add({
          type: "error",
          title: t(unsupported ? "documentPreview.fonts.unsupported" : "documentPreview.fonts.uploadFailed", { name: file.name }),
        })
      }
    }
    // One list update and one notice for the whole selection, however many files it held.
    if (saved.length > 0) {
      const ids = new Set(saved.map((font) => font.id))
      setPayload((prev) => ({ ...prev, fonts: [...prev.fonts.filter((font) => !ids.has(font.id)), ...saved].sort(byName) }))
      toast.add({ type: "success", title: t("documentPreview.fonts.uploaded", { count: saved.length }) })
    }
    setBusy(false)
  }

  const remove = async (font: OrgFontDto) => {
    try {
      await deleteOrgFont(jwt, orgId, font.id)
      setPayload((prev) => ({ ...prev, fonts: prev.fonts.filter((entry) => entry.id !== font.id) }))
    } catch {
      toast.add({ type: "error", title: t("documentPreview.fonts.deleteFailed", { name: `${font.family} ${font.style}` }) })
    }
  }

  return (
    <div className="flex flex-col gap-10" data-testid="org-fonts">
      {needed && needed.faces.length > 0 ? (
        <section className="flex flex-col gap-3" aria-labelledby="org-fonts-needed">
          <div>
            <h2 id="org-fonts-needed" className="text-base font-medium">{t("documentPreview.fonts.needed", { file: needed.fileName })}</h2>
            <p className="text-sm text-muted-foreground">{t("documentPreview.fonts.neededHint")}</p>
          </div>
          <ul className="divide-y rounded-lg border bg-card" data-testid="org-fonts-needed-list">
            {needed.faces.map((face) => {
              const installed = findOrgFont(fonts, face) !== undefined
              return (
                <li key={`${face.family}\n${face.style}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 truncate">{face.family} <span className="text-muted-foreground">{face.style}</span></span>
                  {installed ? (
                    <Badge variant="soft"><Check aria-hidden />{t("documentPreview.fonts.installed")}</Badge>
                  ) : (
                    <Badge variant="destructive"><CircleAlert aria-hidden />{t("documentPreview.fonts.missing")}</Badge>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      <section className="flex flex-col gap-3" aria-labelledby="org-fonts-library">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="org-fonts-library" className="text-base font-medium">{t("documentPreview.fonts.library")}</h2>
            <p className="text-sm text-muted-foreground">{t("documentPreview.fonts.uploadHint")}</p>
          </div>
          {canManage ? (
            <>
              <input
                ref={inputRef}
                type="file"
                accept=".otf,.ttf,font/otf,font/ttf"
                multiple
                hidden
                data-testid="org-fonts-input"
                onChange={(event) => void upload(event)}
              />
              <Button type="button" variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}>
                <Upload aria-hidden />
                {t("documentPreview.fonts.upload")}
              </Button>
            </>
          ) : null}
        </div>
        {fonts.length === 0 ? (
          <p className="rounded-lg border bg-card px-4 py-6 text-center text-sm text-muted-foreground">{t("documentPreview.fonts.empty")}</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card" data-testid="org-fonts-library-list">
            {fonts.map((font) => (
              <li key={font.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                <span className="min-w-0 truncate">
                  {font.family} <span className="text-muted-foreground">{font.style}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                  {format.bytes(font.byteSize)}
                  {canManage ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("documentPreview.fonts.delete", { name: `${font.family} ${font.style}` })}
                      onClick={() => void remove(font)}
                    >
                      <Trash2 />
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
