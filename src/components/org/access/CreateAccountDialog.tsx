/**
 * Create an account for a team member (People & access, org Maintainer and
 * Owner). The creator picks the username, email and org role. No password is
 * involved here: the member is mailed a link to choose their own, and is an
 * org member from the moment the account exists.
 */
import { useState } from "react"
import { UserPlus } from "lucide-react"

import { RoleSelect } from "@/components/RoleSelect"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { createOrgAccount, orgAccountErrorCode, type CreatedOrgAccount } from "@/lib/frontier/org-accounts"
import { roleChoices } from "@/lib/frontier/role-choices"
import { ROLE } from "@/lib/frontier/roles"
import { useT, type TFunction } from "@/lib/i18n/I18nProvider"

export interface CreateAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  orgId: number
  orgName: string
  /** After the account exists. The page re-reads the roster here. */
  onCreated?: (account: CreatedOrgAccount) => void
  /** Opens the rescue dialog for the new account, for when the mail did not go out. */
  onGetLink?: (account: CreatedOrgAccount) => void
}

export function CreateAccountDialog({ open, onOpenChange, ...rest }: CreateAccountDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Closed is unmounted: every open starts from an empty form. */}
      {open && (
        <DialogContent data-testid="create-account-dialog" className="sm:max-w-md">
          <CreateAccountBody {...rest} onClose={() => onOpenChange(false)} />
        </DialogContent>
      )}
    </Dialog>
  )
}

function failureMessage(t: TFunction, err: unknown): string {
  switch (orgAccountErrorCode(err)) {
    case "account_exists": return t("org.accounts.create.errorExists")
    case "rate_limited": return t("org.accounts.errorRateLimited")
    case "dev_access_restricted": return t("org.accounts.create.errorDevAccess")
    default: return t("org.accounts.create.errorGeneric")
  }
}

function CreateAccountBody({ orgId, orgName, onCreated, onGetLink, onClose }: Omit<CreateAccountDialogProps, "open" | "onOpenChange"> & { onClose: () => void }) {
  const t = useT()
  const { session } = useFrontierSession()
  const [username, setUsername] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<number>(ROLE.CONTRIBUTOR)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<CreatedOrgAccount | null>(null)

  const submit = async () => {
    const name = username.trim()
    const address = email.trim()
    if (name.length < 3 || name.length > 50) return setError(t("org.accounts.create.errorUsername"))
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return setError(t("org.inviteByEmail.invalidEmailError"))
    if (!session?.jwt) return setError(t("org.inviteByEmail.notSignedInError"))
    setError(null)
    setBusy(true)
    try {
      const account = await createOrgAccount(session.jwt, orgId, { username: name, email: address, role })
      setCreated(account)
      onCreated?.(account)
    } catch (err) {
      setError(failureMessage(t, err))
    } finally {
      setBusy(false)
    }
  }

  if (created) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t("org.accounts.create.doneTitle", { username: created.username })}</DialogTitle>
          <DialogDescription>
            {created.emailSent
              ? t("org.accounts.create.doneSent", { email: created.email, org: orgName })
              : t("org.accounts.create.doneNotSent", { email: created.email })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {!created.emailSent && onGetLink && (
            <Button variant="outline" onClick={() => { onClose(); onGetLink(created) }}>
              {t("org.accounts.create.getLink")}
            </Button>
          )}
          <Button onClick={onClose}>{t("common.done")}</Button>
        </DialogFooter>
      </>
    )
  }

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <DialogHeader>
        <DialogTitle>{t("org.accounts.create.title")}</DialogTitle>
        <DialogDescription>{t("org.accounts.create.description", { org: orgName })}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="create-account-username">{t("auth.signup.usernameLabel")}</FieldLabel>
            <Input
              id="create-account-username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={50}
              required
            />
            <FieldDescription>{t("org.accounts.create.usernameHint")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="create-account-email">{t("common.email")}</FieldLabel>
            <Input
              id="create-account-email"
              type="email"
              inputMode="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="off"
              required
            />
            <FieldDescription>{t("org.accounts.create.emailHint")}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="create-account-role">{t("org.inviteByEmail.roleLabel")}</FieldLabel>
            <RoleSelect
              id="create-account-role"
              options={roleChoices("org", { callerLevel: ROLE.MAINTAINER, purpose: "add" })}
              value={role}
              onValueChange={setRole}
              aria-label={t("org.inviteByEmail.roleLabel")}
            />
          </Field>
        </FieldGroup>
        {error && <FieldError className="mt-3">{error}</FieldError>}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy}>
          <UserPlus className="size-4" aria-hidden />
          {busy ? t("org.accounts.create.submitting") : t("org.accounts.create.submit")}
        </Button>
      </DialogFooter>
    </form>
  )
}
