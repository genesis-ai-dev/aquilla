import { useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Section } from "@/components/ui/page"
import { AdminSectionSkeleton } from "./shared"
import {
  clearAdminEmailSuppression,
  getAdminEmailSuppressions,
  type AdminEmailSuppression,
} from "@/lib/frontier/admin"

/** Plain words for Cloudflare's failure causes; anything else shows as sent. */
function describeSuppressionReason(reason: string): string {
  if (reason === "suppressed") return "Cloudflare blocks this address after earlier bounces or a spam report"
  if (reason.includes("nxdomain")) return "The domain does not exist"
  if (reason.includes("unknown") || reason.includes("hard_bounce")) return "The mailbox does not exist"
  if (reason.includes("relaying")) return "The domain's mail server refuses mail for this address"
  return reason
}

/**
 * Platform admin "Undeliverable email". Addresses Aquilla stopped mailing
 * because mail to them failed for good. Every such bounce counts against the
 * whole account's sending reputation, and a high bounce rate can make
 * Cloudflare pause all mail, password resets included. "Allow again" lets the
 * next message through; if that one fails too, the address is blocked again.
 */
export function AdminEmailSuppressionsSection({ jwt }: { jwt: string }) {
  const [list, setList] = useState<AdminEmailSuppression[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const next = await getAdminEmailSuppressions(jwt)
      if (!aliveRef.current) return
      setList(next)
      setError(null)
    } catch (err) {
      if (aliveRef.current) setError(err instanceof Error ? err.message : String(err))
    }
  }, [jwt])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const allow = useCallback(
    async (email: string) => {
      setBusy(true)
      setError(null)
      try {
        await clearAdminEmailSuppression(jwt, email)
        await refresh()
      } catch (err) {
        if (aliveRef.current) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (aliveRef.current) setBusy(false)
      }
    },
    [jwt, refresh],
  )

  if (!list && !error) return <AdminSectionSkeleton label="Loading undeliverable email" blocks={1} />
  if (!list) return <p className="text-sm text-destructive">{error}</p>

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Aquilla stops sending to an address once mail to it fails for good. Each failed message counts against our
        sending reputation, and a high bounce rate can stop all our mail, password resets included. Addresses at test
        domains such as example.com are never mailed and are not listed.
      </p>

      <Section
        title="Addresses we no longer mail"
        description="Fix the address or the recipient's mail server before you allow it again. If the next message fails too, it is blocked again."
      >
        {list.length === 0 ? (
          <p className="text-sm text-muted-foreground">None. Every address is being mailed.</p>
        ) : (
          <ul className="divide-y">
            {list.map((s) => (
              <li key={s.email} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0 space-y-0.5 text-sm">
                  <div className="break-all font-medium">{s.email}</div>
                  <div className="text-muted-foreground">{describeSuppressionReason(s.reason)}</div>
                  <div className="text-xs text-muted-foreground">
                    Last failed {new Date(s.lastFailedAt).toLocaleString()}
                    {s.lastSubject ? ` · "${s.lastSubject}"` : ""}
                    {s.lastSender ? ` · from ${s.lastSender}` : ""}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={`Allow ${s.email} again`}
                  onClick={() => {
                    const cloudflare =
                      s.reason === "suppressed"
                        ? " Cloudflare also blocks it: remove it from the suppression list in the Cloudflare dashboard first, or the next message bounces and it is blocked again."
                        : ""
                    if (window.confirm(`Send to ${s.email} again?${cloudflare}`)) void allow(s.email)
                  }}
                >
                  Allow again
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  )
}
