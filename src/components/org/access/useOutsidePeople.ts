/**
 * Accounts matching a typed username that are not on this organization's list
 * of people. Two server reads, both already bounded by the server:
 *   - the prefix search, which only lists people who share an organization or
 *     project with the viewer (AQU-321);
 *   - the exact lookup, for everyone else. A stranger is therefore found by
 *     their whole username only; usernames cannot be browsed.
 */
import { useExactUserLookup } from "@/hooks/useExactUserLookup"
import { useUserSearch, type UserSearchResult } from "@/hooks/useUserSearch"

const MIN_LENGTH = 2
/** Longer than the hook's default: each settled query may spend one of the lookup's 60 per window. */
const DEBOUNCE_MS = 350

export interface OutsidePeople {
  status: "idle" | "searching" | "done" | "error"
  people: UserSearchResult[]
}

export function useOutsidePeople(
  query: string,
  roster: readonly { userId: string; displayName: string; username?: string | null }[],
): OutsidePeople {
  // An address is an invitation, never a username (the lookup refuses one).
  const wanted = query.length >= MIN_LENGTH && !query.includes("@")
  const search = useUserSearch(wanted ? query : "", DEBOUNCE_MS)
  const settled = wanted && search.query === query
  // Someone already listed above needs no lookup.
  const listed = roster.some((p) => (p.username ?? p.displayName).toLowerCase() === query)
  const exact = useExactUserLookup(query, settled && !listed)
  if (!wanted) return { status: "idle", people: [] }
  if (!settled) return { status: "searching", people: [] }

  const onRoster = new Set(roster.map((p) => p.userId))
  const found = exact.user && exact.forUsername === query ? [exact.user] : []
  const people = [...found, ...search.results.filter((user) => user.id !== exact.user?.id)]
    .filter((user) => !onRoster.has(String(user.id)))
  const searching = search.isLoading || (!listed && exact.forUsername !== query) || exact.status === "checking"
  // The prefix search failing is not an error here: the exact lookup still answers for this username.
  return { status: searching ? "searching" : exact.status === "error" ? "error" : "done", people }
}
