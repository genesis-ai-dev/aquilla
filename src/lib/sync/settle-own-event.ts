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
// AQU-2503: a refusal can also come in ANOTHER send than this flush's — the
// background flusher took the batch first, another Show's flush carried it,
// or the network was down and it went later — and then the tab-wide listeners
// hear it, not this flush. So the caller's `refusedLater` is registered by the
// event's id BEFORE anything is flushed (fourth review, finding 1), and
// `eventsRefusedLater` is what those listeners call with every refusal they
// hear: one heard while this flush still runs is this flush's outcome; one
// heard after it returned runs `refusedLater`, once.

import { getOutboxRecords } from "./outbox"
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

/** What to run when an event is refused in a send its own flush did not
 *  make, by its id; false when it was not taken (it is then the tab-wide
 *  listeners' to announce). */
const refusedLaterById = new Map<string, (refusal: EventRefusal) => boolean>()

/**
 * The server refused these events, in any flush. Each one waited on is run,
 * once. Returns the ids taken, so the caller announces only the others.
 */
export function eventsRefusedLater(entries: Iterable<{ id: string; status: number; reason?: string | null }>): string[] {
  const taken: string[] = []
  for (const entry of entries) {
    const run = refusedLaterById.get(entry.id)
    if (!run) continue
    refusedLaterById.delete(entry.id)
    if (run({ status: entry.status, reason: entry.reason ?? "" })) taken.push(entry.id)
  }
  return taken
}

const refusal = (status: number, reason: string): OwnEventOutcome =>
  ({ kind: "refused", status, reason: reason || `The server refused this change (${status})` })

export async function settleOwnEvent(
  eventId: string,
  deps: Pick<FlushDeps, "getTokenForFile" | "fetchImpl">,
  opts: {
    /** Run if this event is refused after this flush has returned (it was
     *  still queued); false when the caller did not take it. */
    refusedLater?: (refusal: EventRefusal) => boolean
  } = {},
): Promise<OwnEventOutcome> {
  let outcome: OwnEventOutcome = { kind: "accepted" }
  let returned = false
  const later = opts.refusedLater
  if (later) {
    refusedLaterById.set(eventId, (r) => {
      if (returned) return later(r)
      outcome = refusal(r.status, r.reason)
      return true
    })
  }
  const noteRefusal = (entries: ReadonlyArray<{ id: string; status: number; reason: string }>): string[] => {
    const mine = entries.find((entry) => entry.id === eventId)
    if (!mine) return []
    refusedLaterById.delete(eventId)
    outcome = refusal(mine.status, mine.reason)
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
  if (later && settled && refusedLaterById.has(eventId)) {
    // Out of the queue with no outcome heard: accepted — or refused with a
    // 403 in a send another flush made, whose quarantined record says so
    // before the tab-wide banner's reading of it does.
    refusedLaterById.delete(eventId)
    const [record] = await getOutboxRecords([eventId])
    if (record?.status === "failed" && record.lastError?.status === 403) outcome = refusal(403, record.lastError.reason)
  }
  returned = true
  return outcome
}
