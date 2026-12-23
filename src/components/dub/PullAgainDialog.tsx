// "Pull again into line 701?": Pull again on a Dub line someone edited since
// the pull. (COMEANDSEE slice 2, board 80 I2; Q95)
//
// The line is never overwritten without asking. The window shows both texts,
// the line's own ("Yours") and its linked subtitles' text now ("Subtitle
// now"), each in its own direction (`dir="auto"`, so Arabic reads right to
// left). Replace writes the subtitles' text as one Undo step; Keep mine closes
// and changes nothing (the mark stays while the subtitle still differs).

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
import { useT } from "@/lib/i18n/I18nProvider"

export interface PullAgainDialogProps {
  open: boolean
  /** The editor's line number for the line ("701"). */
  line: string
  /** The line's own text now. */
  mine: string
  /** The linked subtitles' text now. */
  theirs: string
  /** The reference's name, where "theirs" comes from. */
  referenceName: string
  busy?: boolean
  onReplace(): void
  onKeepMine(): void
}

export function PullAgainDialog({ open, line, mine, theirs, referenceName, busy = false, onReplace, onKeepMine }: PullAgainDialogProps) {
  const t = useT()
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !busy) onKeepMine() }}>
      <DialogContent data-testid="pull-again-dialog" className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle>{t("editor.dub.pullAgainTitle", { line })}</DialogTitle>
          <DialogDescription>{t("editor.dub.pullAgainLead", { line })}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[90px_1fr] items-baseline gap-x-2.5 gap-y-1.5 text-[13px]">
          <span className="text-muted-foreground">{t("editor.dub.pullAgainYours")}</span>
          <span data-testid="pull-again-mine" dir="auto" className="text-[15px] leading-relaxed">{mine}</span>
          <span className="text-muted-foreground">{t("editor.dub.pullAgainTheirs", { file: referenceName })}</span>
          <span data-testid="pull-again-theirs" dir="auto" className="text-[15px] leading-relaxed">{theirs}</span>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" data-testid="pull-again-keep" onClick={onKeepMine} disabled={busy}>
            {t("editor.dub.pullAgainKeep")}
          </Button>
          <Button type="button" data-testid="pull-again-replace" onClick={onReplace} disabled={busy}>
            {busy && <Spinner className="me-1.5 h-3.5 w-3.5" />}
            {/* The catalog's one plain "Replace" button string. */}
            {t("audio.clone.replaceButton")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
