import {
  firstDescendantFileName,
  type OrgFileNodeDto,
} from "../../../../shared/org-files"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useT } from "@/lib/i18n/I18nProvider"
import { orgSourceProviderLabel } from "./org-files-labels"

export function FolderSettingsDialog({
  folder,
  nodes,
  onOpenChange,
  onUpdateSettings,
}: {
  folder: OrgFileNodeDto | null
  nodes: readonly OrgFileNodeDto[]
  onOpenChange: (open: boolean) => void
  onUpdateSettings: (
    folderId: string,
    patch: { saveBack?: boolean; adminsOnly?: boolean },
  ) => void
}) {
  const t = useT()
  const sampleFile = folder
    ? (firstDescendantFileName(nodes, folder.id) ??
      t("org.files.settings.fileNameFallback"))
    : t("org.files.settings.fileNameFallback")

  return (
    <Dialog open={folder != null} onOpenChange={onOpenChange}>
      {folder && (
        <DialogContent className="sm:max-w-md" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{folder.name}</DialogTitle>
          </DialogHeader>

          <DialogBody className="space-y-5 text-sm">
            <div className="space-y-1">
              <div className="text-[13px] text-muted-foreground">
                {t("org.files.settings.connectedTo")}
              </div>
              <div>
                {folder.sourceProvider
                  ? orgSourceProviderLabel(t, folder.sourceProvider)
                  : t("org.files.settings.sourceAquilla")}
              </div>
            </div>

            {folder.sourceProvider && (
              <div className="space-y-2">
                <label className="flex min-h-7 cursor-pointer items-center gap-2.5">
                  <Checkbox
                    checked={folder.saveBack}
                    onCheckedChange={(checked) =>
                      onUpdateSettings(folder.id, { saveBack: Boolean(checked) })
                    }
                  />
                  <span>{t("org.files.settings.saveBack")}</span>
                </label>
                <div className="ms-6 rounded-md bg-muted px-3 py-2 text-[13px] break-words text-foreground">
                  {t("org.files.settings.pathPreview", {
                    language: t("org.files.settings.languageExample"),
                    file: sampleFile,
                  })}
                </div>
              </div>
            )}

            <label className="flex min-h-7 cursor-pointer items-center gap-2.5">
              <Checkbox
                checked={folder.adminsOnly}
                onCheckedChange={(checked) =>
                  onUpdateSettings(folder.id, { adminsOnly: Boolean(checked) })
                }
              />
              <span>{t("org.files.settings.adminsOnly")}</span>
            </label>
          </DialogBody>

          <DialogFooter>
            <Button type="button" onClick={() => onOpenChange(false)}>
              {t("common.done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  )
}
