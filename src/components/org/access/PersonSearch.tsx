/**
 * The person search both add-people surfaces share (a folder row's popover and
 * the Give access dialog). Top to bottom: invite the typed email address, the
 * organization's own people, then everyone else on Aquilla who matches the
 * typed username (useOutsidePeople).
 *
 * The viewer's own account is a row like any other unless the caller says
 * otherwise: `self` lists it even when the People list does not hold it, and
 * `leaveOut` keeps it off every part of the list.
 */
import { useState } from "react"
import { UserPlus } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { inviteEmail, knownAccounts, type PersonChoice, type SelfAccount } from "@/lib/access/give-access"
import { useT } from "@/lib/i18n/I18nProvider"

import type { OrgAccessPerson } from "./org-access-data"
import { useOutsidePeople } from "./useOutsidePeople"

export function PersonSearch({
  people,
  self,
  leaveOut,
  onSelect,
  limit,
  autoFocus,
  className,
  listClassName,
}: {
  people: readonly OrgAccessPerson[]
  /** The viewer's own account, when the server sent it (a platform admin): listed even if `people` does not hold it. */
  self?: SelfAccount | null
  /** A username (lower case) never listed: the viewer's own, where the server refuses a grant to yourself (ownUsernameLeftOut). */
  leaveOut?: string | null
  onSelect: (next: PersonChoice) => void
  /** At most this many of the organization's people at once. */
  limit?: number
  autoFocus?: boolean
  className?: string
  listClassName?: string
}) {
  const t = useT()
  const [query, setQuery] = useState("")
  const q = query.trim().replace(/^@/, "").toLowerCase()
  const known = knownAccounts(people, self)
  const accounts = leaveOut ? known.filter((p) => (p.username ?? p.displayName).toLowerCase() !== leaveOut) : known
  const matches = (q
    ? accounts.filter((p) => [p.displayName, p.username, p.email].some((name) => name?.toLowerCase().includes(q)))
    : accounts
  ).slice(0, limit)
  const email = inviteEmail(query)
  // An address that is already someone's is that person, not an invite. That holds for someone left out of the list too.
  const offerInvite = email != null && !known.some((p) => p.email?.toLowerCase() === email)
  const found = useOutsidePeople(q, known)
  const outside = { ...found, people: leaveOut ? found.people.filter((user) => user.username.toLowerCase() !== leaveOut) : found.people }
  const nothing = matches.length === 0 && !offerInvite && outside.people.length === 0
  return (
    <Command shouldFilter={false} className={className}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={t("org.access.give.personSearch")}
        aria-label={t("org.access.give.personSearch")}
        autoFocus={autoFocus}
      />
      <CommandList className={listClassName}>
        {nothing && (
          <CommandEmpty>
            {outside.status === "searching"
              ? t("common.searching")
              : outside.status === "error"
                ? t("org.access.give.outsideError")
                : t("org.access.give.noPeople")}
          </CommandEmpty>
        )}
        {offerInvite && (
          <CommandItem value={`invite:${email}`} onSelect={() => onSelect({ kind: "invite", email })}>
            <UserPlus aria-hidden />
            {t("org.access.give.inviteEmail", { email })}
          </CommandItem>
        )}
        {matches.map((p) => (
          <CommandItem
            key={p.userId}
            value={`person:${p.userId}`}
            onSelect={() => onSelect({
              kind: "account",
              userId: p.userId,
              displayName: p.displayName,
              username: p.username ?? null,
              email: p.email ?? null,
              isGuest: p.isGuest,
              ...(p.offRoster ? { offRoster: true as const } : {}),
            })}
          >
            <span className="min-w-0 flex-1 truncate">{p.displayName}</span>
            {p.email && p.email !== p.displayName && <span className="truncate text-xs text-muted-foreground">{p.email}</span>}
            {p.isGuest && <Badge variant="outline">{t("org.access.inspector.guest")}</Badge>}
          </CommandItem>
        ))}
        {outside.people.length > 0 && (
          <CommandGroup heading={t("org.access.give.outsidePeople")} data-testid="outside-people">
            {outside.people.map((user) => (
              <CommandItem
                key={user.id}
                value={`outside:${user.id}`}
                onSelect={() => onSelect({
                  kind: "account",
                  userId: String(user.id),
                  displayName: user.username,
                  username: user.username,
                  email: null,
                  // A team takes them without an org membership, as it does any guest.
                  isGuest: true,
                  offRoster: true,
                })}
              >
                <span className="min-w-0 flex-1 truncate">{user.username}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
  )
}
