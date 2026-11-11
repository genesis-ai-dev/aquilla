// AQU-1901: what became of ONE event a foreground flow just queued — the
// outcome a "Saved" confirmation has to wait for.
//
// "Accepted" is two different things short of saved: a stale sibling (logged,
// never projected) and a refusal (a non-retryable 4xx inside the 200 — e.g.
// the AQU-1900 422 for a write with no lane — or a 403). The AI-draft flow
// rebased on the first and ignored the second, so a refused draft was dropped
// from the outbox, reported nothing, and the row said "Saved".
//
// A refusal is claimed (see `FlushDeps.onRejected`): the caller reports it, so
// the tab-wide rejection listener does not announce it a second time.
//
// AQU-2503 (third review, Nov 10): a refusal can also come LATER — the network
// was down, or older changes went first and the flush gave up before this one
// was sent — and then the background flusher hears it, not the caller.
// `refusedLater` is run for that refusal, whenever it comes, once:
// `eventsRefusedLater` is what the tab-wide listeners call with every refusal
// they hear.

import { flushOutboxUntilSettled, type FlushDeps } from "./outbox-flush"

export type OwnEventOutcome =
  /** Accepted and not dead-lettered — or still queued, if the transport is
   *  down: the background flusher then owns it, as it always did. */
  | { kind: "accepted" }
  /** Accepted but not applied: another write took the slot first. */
  | { kind: "dead-lettered" }
  /** Refused outright; it will never save. */
  | { kind: "refused"; status: number; reason: string }

export interface EventRefusal { status: number; reason: string }

/** What to run if an event still queued is refused later, by its id. */
const refusedLaterById = new Map<string, (refusal: EventRefusal) => void>()

/**
 * The server refused these events, in any flush. Each one's `refusedLater`
 * runs, once; an event nobody waits on is passed over.
 */
export function eventsRefusedLater(entries: Iterable<{ id: string; status: number; reason?: string | null }>): void {
  for (const entry of entries) {
    const run = refusedLaterById.get(entry.id)
    if (!run) continue
    refusedLaterById.delete(entry.id)
    run({ status: entry.status, reason: entry.reason ?? "" })
  }
}

export async function settleOwnEvent(
  eventId: string,
  deps: Pick<FlushDeps, "getTokenForFile" | "fetchImpl">,
  opts: {
    /** Run if this event is refused after this flush has given up waiting
     *  on it (it is still queued). */
    refusedLater?: (refusal: EventRefusal) => void
  } = {},
): Promise<OwnEventOutcome> {
  let outcome: OwnEventOutcome = { kind: "accepted" }
  const noteRefusal = (entries: ReadonlyArray<{ id: string; status: number; reason: string }>): string[] => {
    const mine = entries.find((entry) => entry.id === eventId)
    if (!mine) return []
    outcome = {
      kind: "refused",
      status: mine.status,
      reason: mine.reason || `The server refused this change (${mine.status})`,
    }
    return [mine.id]
  }
  const { settled } = await flushOutboxUntilSettled([eventId], {
    ...deps,
    onStaleSiblings: (entries) => {
      if (outcome.kind !== "refused" && entries.some((entry) => entry.id === eventId)) {
        outcome = { kind: "dead-lettered" }
      }
    },
    onRejected: noteRefusal,
    onForbidden: noteRefusal,
  })
  if (!settled && outcome.kind === "accepted" && opts.refusedLater) refusedLaterById.set(eventId, opts.refusedLater)
  return outcome
}
