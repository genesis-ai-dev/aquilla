// "Pull linked text into <file>": the whole-file pull from the reference the
// file is lined up with, which says what it will do before it does it.
// (COMEANDSEE slice 1, board 80 D2; Q95)
//
// The counts are real, from a fresh read of the reference taken when the
// window opened. A line with text of its own is never touched, so the numbers
// are: how many empty lines get text, how many keep their own, how many are
// paired with nothing, and — only when there are any — how many are paired
// with lines not translated yet in this language. With no pairings yet it
// says to line up first, and offers it.

import { Info } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Spinner } from "@/components/ui/spinner"
import type { PullPlan } from "@/lib/dub/pull-linked-text"
import { useT } from "@/lib/i18n/I18nProvider"

export interface PullLinkedTextDialogProps {
  open: boolean
  /** The open file's name. */
  fileName: string
  /** The reference's name, the file the text comes from. */
  referenceName: string
  /** The open language's name ("Arabic"), or null when it has none. */
  languageName: string | null
  /** Null while the subtitles are being read, or when the read failed. */
  plan: PullPlan | null
  /** "notLinedUp": no line is paired with the reference yet. */
  status: "loading" | "ready" | "error" | "notLinedUp"
  busy?: boolean
  /** Line up with the reference (shown when it is not lined up yet). */
  onLineUp?: () => void
  onConfirm(): void
  onCancel(): void
}

function CountRow({ count, text, strong, testId }: { count: number; text: string; strong?: boolean; testId: string }) {
  return (
    <>
      <b className="text-right tabular-nums" data-testid={testId}>{count}</b>
      <span className={strong ? undefined : "text-muted-foreground"}>{text}</span>
    </>
  )
}

export function PullLinkedTextDialog({
  open,
  fileName,
  referenceName,
  languageName,
  plan,
  status,
  busy = false,
  onConfirm,
  onCancel,
  onLineUp,
}: PullLinkedTextDialogProps) {
  const t = useT()
  const fills = plan?.fills.length ?? 0
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onCancel() }}>
      <DialogContent data-testid="pull-linked-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("editor.dub.pullTitle", { name: fileName })}</DialogTitle>
          <DialogDescription>
            {languageName
              ? t("editor.dub.pullLead", { language: languageName, file: referenceName })
              : t("editor.dub.pullLeadNoLanguage", { file: referenceName })}
          </DialogDescription>
        </DialogHeader>

        {status === "loading" || (status === "ready" && !plan) ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="h-3.5 w-3.5" />
            {t("editor.dub.pullReading", { file: referenceName })}
          </p>
        ) : status === "notLinedUp" ? (
          <div data-testid="pull-linked-not-lined-up" className="flex flex-wrap items-center gap-2 text-sm">
            <span>{t("editor.dub.pullNotLinedUp", { file: referenceName })}</span>
            {onLineUp && (
              <Button type="button" size="xs" variant="outline" data-testid="pull-linked-line-up" onClick={onLineUp}>
                {t("editor.references.lineUp")}
              </Button>
            )}
          </div>
        ) : status === "error" || !plan ? (
          <p data-testid="pull-linked-error" className="text-sm text-red-600 dark:text-red-400">
            {t("editor.dub.pullOffline", { file: referenceName })}
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-[50px_1fr] gap-x-2.5 gap-y-1 text-[13.5px]">
              <CountRow testId="pull-count-fills" count={fills} text={t("editor.dub.pullFills", { count: fills })} strong />
              <CountRow testId="pull-count-kept" count={plan.keptOwnText} text={t("editor.dub.pullKept", { count: plan.keptOwnText })} />
              <CountRow testId="pull-count-nolink" count={plan.noLink} text={t("editor.dub.pullNoLink", { count: plan.noLink })} />
              {plan.linkedNotTranslated > 0 && (
                <CountRow
                  testId="pull-count-untranslated"
                  count={plan.linkedNotTranslated}
                  text={t("editor.dub.pullNotTranslated", { count: plan.linkedNotTranslated })}
                />
              )}
            </div>
            {fills > 0 ? (
              <p className="inline-flex items-center gap-1 text-[13px] text-foreground/80">
                {t("editor.dub.pullUndoNote")}
                <Info className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
              </p>
            ) : (
              <p className="text-[13px] text-muted-foreground">{t("editor.dub.pullNothing")}</p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            data-testid="pull-linked-confirm"
            onClick={onConfirm}
            disabled={busy || status !== "ready" || fills === 0}
          >
            {busy && <Spinner className="me-1.5 h-3.5 w-3.5" />}
            {t("editor.dub.pullGo", { count: fills })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
