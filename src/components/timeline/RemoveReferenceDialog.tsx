// Removing a reference asks first (Sam, Dec 11). The app's own confirm
// (AlertDialog), opened from the workspace rather than inside the References
// dropdown, so closing the dropdown cannot take the question with it.
//
// What removal does (file.references.set): the file leaves this file's
// references, so its row and card go. The pairings between the two files are
// not deleted (they come back if it is added again), and pulled lines keep
// their text. Undo also puts it back.

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useT } from "@/lib/i18n/I18nProvider"

export function RemoveReferenceDialog({
  fileName,
  onConfirm,
  onCancel,
}: {
  /** The reference to remove; null = closed. */
  fileName: string | null
  onConfirm(): void
  onCancel(): void
}) {
  const t = useT()
  return (
    <AlertDialog open={fileName !== null} onOpenChange={(open) => { if (!open) onCancel() }}>
      <AlertDialogContent data-testid="remove-reference-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("editor.references.removeConfirmTitle", { file: fileName ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>{t("editor.references.removeConfirmBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="remove-reference-cancel">{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" data-testid="remove-reference-confirm" onClick={onConfirm}>
            {t("editor.references.remove")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
