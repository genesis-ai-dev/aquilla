// "Line up with another file on the same film": the chooser a Dub's ⋯ menu
// opens. (COMEANDSEE slice 2, board 79 A/B; Q86, Q96)
//
// Lists the project's files with their line count and whether they play the
// same film. Today only the Dub's own Subtitles file can be picked: lining a
// Dub up with a DIFFERENT file would re-anchor it, which is an open call. The
// (i) says what lining up does, as a click toggle (never a hover). "Line up"
// never moves either file's times (Q96): it pairs by time and opens today's
// Pairings list.

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import type { LineUpCandidate } from "@/lib/dub/dub-link"
import { useT } from "@/lib/i18n/I18nProvider"
import { cn } from "@/lib/utils"
import { useState } from "react"

export interface LineUpDialogProps {
  open: boolean
  candidates: readonly LineUpCandidate[]
  /** The film's length, "42:06", when known. */
  filmLength?: string | null
  busy?: boolean
  onLineUp(fileId: string): void
  onCancel(): void
}

export function LineUpDialog({ open, candidates, filmLength, busy = false, onLineUp, onCancel }: LineUpDialogProps) {
  const t = useT()
  const [infoOpen, toggleInfo] = useInfoOpen()
  const [picked, setPicked] = useState<string | null>(() => candidates.find((c) => c.pickable)?.id ?? null)
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <DialogContent data-testid="line-up-dialog" className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{t("editor.dub.lineUpTitle")}</DialogTitle>
        </DialogHeader>
        <RadioGroup
          name="dub-line-up"
          value={picked ?? ""}
          onValueChange={(value) => setPicked(String(value))}
          className="flex max-h-72 flex-col gap-0.5 overflow-y-auto"
        >
          {candidates.map((c) => {
            const why = c.pickable
              ? filmLength
                ? t("editor.dub.lineUpSameFilmLength", { count: c.cellCount, length: filmLength })
                : t("editor.dub.lineUpSameFilm", { count: c.cellCount })
              : c.sameFilm
                ? t("editor.dub.lineUpOtherFile", { count: c.cellCount })
                : t("editor.dub.lineUpDifferentFilm")
            return (
              <label
                key={c.id}
                data-testid={`line-up-choice-${c.id}`}
                className={cn(
                  "flex items-start gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors",
                  picked === c.id ? "bg-muted/60" : "hover:bg-accent/40",
                  !c.pickable && "opacity-50",
                )}
              >
                <RadioGroupItem value={c.id} className="mt-0.5 shrink-0" disabled={!c.pickable} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium leading-tight">{c.name}</span>
                  <span className="text-xs leading-relaxed text-muted-foreground">{why}</span>
                </span>
              </label>
            )
          })}
        </RadioGroup>
        <div className="text-[13px] text-foreground/80">
          <span className="inline-flex items-center gap-1">
            {t("editor.dub.lineUpInfo")}
            <InfoToggle
              open={infoOpen}
              onToggle={toggleInfo}
              label={t("editor.dub.lineUpInfoLabel")}
              controls="dub-line-up-info"
              testId="line-up-info-toggle"
            />
          </span>
          <InfoReveal open={infoOpen} id="dub-line-up-info" className="text-[12.5px] leading-snug text-muted-foreground">
            {t("editor.dub.lineUpInfoMore")}
          </InfoReveal>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            data-testid="line-up-confirm"
            disabled={busy || !picked || !candidates.some((c) => c.id === picked && c.pickable)}
            onClick={() => { if (picked) onLineUp(picked) }}
          >
            {t("editor.dub.lineUpGo")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
