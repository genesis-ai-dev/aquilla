import { useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { InitialsAvatar } from "@/components/InitialsAvatar"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { SettingsGroup, SettingsRow } from "@/components/ui/page"
import { toast } from "@/components/ui/toast"
import { useActiveOrg } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { useI18n } from "@/lib/i18n/I18nProvider"
import {
  deleteOrg,
  leaveOrg,
  LeaveOrgBlockedError,
  OrgHasProjectsError,
  OrgImageRejectedError,
  removeOrgImage,
  renameOrg,
  uploadOrgImage,
} from "@/lib/frontier/orgs"
import { orgImageSrc } from "@/lib/frontier/org-image-src"
import { ORG_IMAGE_ACCEPT, prepareOrgImage } from "@/lib/org-image-resize"
import { ROLE } from "@/lib/frontier/roles"
import { useSubmitError } from "@/lib/forms/submit-error"
import { UserError } from "@/lib/errors/user-error"
import { orgHomePath, orgOverviewPath } from "@/lib/navigation/org-paths"
import { ORG_SETTINGS_SECTION_DESCRIPTIONS, ORG_SETTINGS_SECTION_TITLES } from "./constants"
import { OrgSettingsDetailPage } from "./OrgSettingsDetailPage"

export function OrgSettingsIdentity() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { activeOrg, activeOrgId, refresh, setActiveOrg, setAllOrgs } = useActiveOrg()
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const canEdit = (activeOrg?.role.level ?? 0) >= ROLE.MAINTAINER
  const canDelete = (activeOrg?.role.level ?? 0) >= ROLE.OWNER
  // AQU-1993: anyone whose access to this org is a real membership may give it
  // up. Not the personal workspace (that one is deleted, not left) and not an
  // org only visible through the platform-admin allowlist (no membership to
  // drop — the server would 404). The last-owner refusal is the server's call;
  // owner count is not in this payload, so the error is surfaced instead of
  // hiding the control and leaving the owner with no explanation.
  const canLeave =
    activeOrg != null && !activeOrg.personal && !activeOrg.viaPlatformAdmin

  const [name, setName] = useState(activeOrg?.name ?? "")
  const [nameError, setNameError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const { submitError, setSubmitError, clearSubmitError } = useSubmitError()
  const [imageBusy, setImageBusy] = useState(false)
  const [imageError, setImageError] = useState<string | null>(null)
  const imageInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setName(activeOrg?.name ?? "")
  }, [activeOrg?.name])

  async function handleNameBlur() {
    if (!canEdit || !jwt || activeOrgId == null || activeOrg == null) return
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError(t("org.createDialog.nameRequiredError"))
      setName(activeOrg.name ?? "")
      return
    }
    setNameError(null)
    if (trimmed === (activeOrg.name ?? "")) return
    clearSubmitError()
    try {
      await renameOrg(jwt, activeOrgId, trimmed)
      setName(trimmed)
      await refresh()
      toast.add({ type: "success", title: t("settings.orgIdentity.nameUpdated") })
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : t("settings.orgIdentity.renameFailed"))
      setName(activeOrg.name ?? "")
    }
  }

  async function handleImageChosen(file: File | undefined) {
    if (!file || !canEdit || !jwt || activeOrgId == null) return
    setImageBusy(true)
    setImageError(null)
    try {
      const image = await prepareOrgImage(file)
      await uploadOrgImage(jwt, activeOrgId, image.blob, image.fileName)
    } catch (err) {
      const reason = err instanceof OrgImageRejectedError ? err.reason : err instanceof Error ? err.message : ""
      setImageError(
        reason === "unsupported_type"
          ? t("settings.orgIdentity.imageWrongType")
          : reason === "file_too_large"
            ? t("settings.orgIdentity.imageTooLarge")
            : err instanceof UserError && err.status === 403
              ? t("settings.orgIdentity.imageNotAllowed")
              : t("settings.orgIdentity.imageFailed"),
      )
      setImageBusy(false)
      return
    }
    // Saved: say so now. Re-reading the org list is separate, so a slow or
    // dropped connection there doesn't turn a saved picture into an error.
    toast.add({ type: "success", title: t("settings.orgIdentity.imageUpdated") })
    setImageBusy(false)
    void refresh().catch(() => undefined)
  }

  async function handleImageRemove() {
    if (!canEdit || !jwt || activeOrgId == null) return
    setImageBusy(true)
    setImageError(null)
    try {
      await removeOrgImage(jwt, activeOrgId)
    } catch (err) {
      setImageError(
        err instanceof UserError && err.status === 403
          ? t("settings.orgIdentity.imageNotAllowed")
          : t("settings.orgIdentity.imageFailed"),
      )
      setImageBusy(false)
      return
    }
    toast.add({ type: "success", title: t("settings.orgIdentity.imageRemoved") })
    setImageBusy(false)
    void refresh().catch(() => undefined)
  }

  async function handleDelete() {
    if (!canDelete || !jwt || activeOrgId == null) return
    const deletedId = activeOrgId
    setDeleting(true)
    clearSubmitError()
    try {
      await deleteOrg(jwt, deletedId)
      const list = await refresh()
      const next = list.find((org) => org.id !== deletedId)
      if (next) {
        setActiveOrg(next.id)
        navigate(orgOverviewPath(next.id))
      } else {
        setAllOrgs()
        navigate(orgHomePath("all"))
      }
    } catch (err) {
      setSubmitError(
        err instanceof OrgHasProjectsError
          ? t("settings.orgIdentity.deleteBlockedProjects")
          : err instanceof Error
            ? err.message
            : t("settings.orgIdentity.deleteFailed"),
      )
    } finally {
      setDeleting(false)
      setConfirmDelete(false)
    }
  }

  async function handleLeave() {
    if (!canLeave || !jwt || activeOrgId == null) return
    const leftId = activeOrgId
    const leftName = activeOrg?.name ?? ""
    setLeaving(true)
    clearSubmitError()
    try {
      await leaveOrg(jwt, leftId)
      setConfirmLeave(false)
      toast.add({ type: "success", title: t("settings.orgIdentity.leftToast", { name: leftName }) })
      const list = await refresh()
      const next = list.find((org) => org.id !== leftId)
      if (next) {
        setActiveOrg(next.id)
        navigate(orgOverviewPath(next.id))
      } else {
        setAllOrgs()
        navigate(orgHomePath("all"))
      }
    } catch (err) {
      setSubmitError(
        err instanceof LeaveOrgBlockedError
          ? err.reason === "last_owner"
            ? t("settings.orgIdentity.leaveBlockedLastOwner")
            : t("settings.orgIdentity.leaveBlockedPersonal")
          : err instanceof Error && err.message
            ? err.message
            : t("settings.orgIdentity.leaveFailed"),
      )
      setConfirmLeave(false)
    } finally {
      setLeaving(false)
    }
  }

  const orgName = activeOrg?.name ?? ""

  return (
    <OrgSettingsDetailPage
      title={t(ORG_SETTINGS_SECTION_TITLES.identity)}
      page="identity"
      description={t(ORG_SETTINGS_SECTION_DESCRIPTIONS.identity)}
    >
      <SettingsGroup>
        <SettingsRow
          label={t("org.createDialog.nameLabel")}
          description={t("settings.orgIdentity.nameDescription")}
          control={
            <Field
              data-invalid={Boolean(nameError) || undefined}
              data-disabled={!canEdit || undefined}
              className="w-auto *:w-auto"
            >
              <FieldLabel htmlFor="org-settings-name" className="sr-only">
                {t("org.createDialog.nameLabel")}
              </FieldLabel>
              <Input
                id="org-settings-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  if (nameError) setNameError(null)
                }}
                onBlur={() => {
                  void handleNameBlur()
                }}
                placeholder={t("org.createDialog.nameLabel")}
                aria-invalid={Boolean(nameError) || undefined}
                disabled={!canEdit}
                className="w-56 bg-background"
              />
              {nameError ? <FieldError>{nameError}</FieldError> : null}
            </Field>
          }
        />
        {/* Only against a server that has org images: it sends imageUrl on
            every org, null when there is none. An older one sends no key,
            and Upload would only fail. */}
        {activeOrg && "imageUrl" in activeOrg ? (
        <SettingsRow
          label={t("settings.orgIdentity.imageLabel")}
          description={t("settings.orgIdentity.imageDescription")}
          info={{
            label: t("settings.orgIdentity.imageInfoLabel"),
            content: t("settings.orgIdentity.imageInfo"),
            testId: "org-image-info",
          }}
          control={
            <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-2">
                <InitialsAvatar
                  name={orgName || t("org.createDialog.nameLabel")}
                  size="lg"
                  imageSrc={orgImageSrc(activeOrg?.imageUrl)}
                  className="mr-1"
                />
                {canEdit ? (
                  <>
                    <input
                      ref={imageInput}
                      type="file"
                      accept={ORG_IMAGE_ACCEPT}
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden
                      data-testid="org-image-input"
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        // Clear it so choosing the same file again still fires.
                        e.target.value = ""
                        void handleImageChosen(file)
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      disabled={imageBusy}
                      onClick={() => imageInput.current?.click()}
                      data-testid="org-image-upload"
                    >
                      {imageBusy
                        ? t("settings.orgIdentity.imageUploading")
                        : activeOrg?.imageUrl
                          ? t("settings.orgIdentity.imageChange")
                          : t("settings.orgIdentity.imageUpload")}
                    </Button>
                    {activeOrg?.imageUrl ? (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={imageBusy}
                        onClick={() => { void handleImageRemove() }}
                        data-testid="org-image-remove"
                      >
                        {t("settings.orgIdentity.imageRemove")}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </div>
              {imageError ? <FieldError role="alert">{imageError}</FieldError> : null}
            </div>
          }
        />
        ) : null}
      </SettingsGroup>

      {canDelete || canLeave ? (
        <SettingsGroup label={t("settings.teamSettings.dangerZoneLabel")}>
          {canLeave ? (
            <SettingsRow
              label={t("settings.orgIdentity.leaveOrganization")}
              description={t("settings.orgIdentity.leaveRowDescription")}
              control={
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => setConfirmLeave(true)}
                >
                  {t("settings.orgIdentity.leaveOrganization")}
                </Button>
              }
            />
          ) : null}
          {canDelete ? (
            <SettingsRow
              label={t("settings.orgIdentity.deleteOrganization")}
              description={t("settings.orgIdentity.deleteRowDescription")}
              control={
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => setConfirmDelete(true)}
                >
                  {t("settings.orgIdentity.deleteOrganization")}
                </Button>
              }
            />
          ) : null}
        </SettingsGroup>
      ) : null}

      {submitError ? <FieldError role="alert">{submitError}</FieldError> : null}

      {canLeave ? (
        <Dialog open={confirmLeave} onOpenChange={(open) => { if (!open) setConfirmLeave(false) }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t("settings.orgIdentity.leaveConfirmTitle", { name: orgName })}</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              {t("settings.orgIdentity.leaveConfirmBody", { name: orgName })}
            </p>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmLeave(false)}
                disabled={leaving}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => { void handleLeave() }}
                disabled={leaving}
              >
                {leaving ? t("settings.orgIdentity.leavingButton") : t("settings.orgIdentity.leaveOrganization")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {canDelete ? (
        <Dialog open={confirmDelete} onOpenChange={(open) => { if (!open) setConfirmDelete(false) }}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{t("org.teamDetail.deleteConfirmTitle", { name: orgName })}</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground">
              {t("settings.orgIdentity.deleteConfirmBody", { name: orgName })}
            </p>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => { void handleDelete() }}
                disabled={deleting}
              >
                {deleting ? t("org.teamDetail.deletingButton") : t("common.confirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </OrgSettingsDetailPage>
  )
}
