// AQU-2523: this device's transcripts still on their way to the server, for
// the "Transcribe all" count, so the number offered matches what the run will
// send (the run reads the outbox again itself when it starts).

import { useEffect, useState } from "react"
import { peekOutboxShared, subscribeToOutbox } from "@/lib/sync/outbox"
import { queuedTranscriptsFrom } from "@/lib/audio/queued-transcripts"

const NONE: ReadonlySet<string> = new Set()

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const k of a) if (!b.has(k)) return false
  return true
}

/**
 * Re-read on every outbox change, through the shared read the other outbox
 * readers use (one IndexedDB scan per change for all of them). The set only
 * changes identity when its contents do. Empty until the first read, and if a
 * read fails: the count is then what it was before this existed.
 */
export function useQueuedTranscripts(projectId: string | null | undefined, fileId: string | null | undefined): ReadonlySet<string> {
  const [queued, setQueued] = useState<ReadonlySet<string>>(NONE)
  useEffect(() => {
    if (!projectId || !fileId) {
      setQueued(NONE)
      return
    }
    let cancelled = false
    const fileIds = new Set([fileId])
    const refresh = async () => {
      const all = await peekOutboxShared(2000).catch(() => [])
      if (cancelled) return
      const next = queuedTranscriptsFrom(all.filter((r) => r.event.projectId === projectId), fileIds)
      setQueued((prev) => (sameKeys(prev, next) ? prev : next.size === 0 ? NONE : next))
    }
    void refresh()
    const unsub = subscribeToOutbox(() => { void refresh() })
    return () => {
      cancelled = true
      unsub()
    }
  }, [projectId, fileId])
  return queued
}
