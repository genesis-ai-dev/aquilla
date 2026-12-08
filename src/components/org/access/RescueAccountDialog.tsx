/**
 * Rescue an account the organization created: mint a new set-password link
 * for a member who can no longer get in. The link is mailed to the account's
 * address, and shown here to hand over when the mailbox is what was lost.
 * Nothing changes on the account until the link is used.
 */
import { useState } from "react"
import { Copy, KeyRound } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { FieldError } from "@/components/ui/field"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { orgAccountErrorCode, rescueOrgAccount, type RescueResult } from "@/lib/frontier/org-accounts"
import { useT } from "@/lib/i18n/I18nProvider"

export interface RescueAccountDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  orgId: number
  account: { userId: string; username: string; email?: string | null }
}

export function RescueAccountDialog({ open, onOpenChange, ...rest }: RescueAccountDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Closed is unmounted: a link is never kept on screen between opens. */}
      {open && (
        <DialogContent data-testid="rescue-account-dialog" className="sm:max-w-md">
          <RescueAccountBody {...rest} onClose={() => onOpenChange(false)} />
        </DialogContent>
      )}
    </Dialog>
  )
}

function RescueAccountBody({ orgId, account, onClose }: Omit<RescueAccountDialogProps, "open" | "onOpenChange"> & { onClose: () => void }) {
  const t = useT()
  const { session } = useFrontierSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<RescueResult | null>(null)
  const [copied, setCopied] = useState(false)

  const run = async () => {
    if (!session?.jwt) return setError(t("org.inviteByEmail.notSignedInError"))
    setError(null)
    setBusy(true)
    try {
      setResult(await rescueOrgAccount(session.jwt, orgId, account.userId))
    } catch (err) {
      setError(orgAccountErrorCode(err) === "rate_limited" ? t("org.accounts.errorRateLimited") : t("org.accounts.rescue.errorGeneric"))
    } finally {
      setBusy(false)
    }
  }

  const copy = () => {
    if (!result?.link) return
    void navigator.clipboard.writeText(result.link)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  if (result) {
    const where = account.email ?? t("org.accounts.rescue.theirAddress")
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t("org.accounts.rescue.doneTitle")}</DialogTitle>
          <DialogDescription>
            {result.emailSent
              ? t("org.accounts.rescue.doneSent", { email: where })
              : t("org.accounts.rescue.doneNotSent", { email: where })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2">
          {result.link ? (
            <>
              <p className="text-sm text-muted-foreground">{t("org.accounts.rescue.linkHint", { username: result.username })}</p>
              <div className="flex items-center gap-2">
                <code data-testid="rescue-link" className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{result.link}</code>
                <Button size="sm" variant="outline" onClick={copy}>
                  <Copy className="size-3.5" aria-hidden />
                  {copied ? t("nav.version.copiedLabel") : t("common.copy")}
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("org.accounts.rescue.linkWithheld")}</p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button onClick={onClose}>{t("common.done")}</Button>
        </DialogFooter>
      </>
    )
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("org.accounts.rescue.title", { username: account.username })}</DialogTitle>
        <DialogDescription>{t("org.accounts.rescue.description")}</DialogDescription>
      </DialogHeader>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>{t("common.cancel")}</Button>
        <Button onClick={() => void run()} disabled={busy}>
          <KeyRound className="size-4" aria-hidden />
          {busy ? t("org.accounts.rescue.submitting") : t("org.accounts.rescue.submit")}
        </Button>
      </DialogFooter>
    </>
  )
}
