/**
 * Asks every open editor to commit the text still inside its idle debounce
 * (TranslatedEditor's COMMIT_IDLE_MS) right now.
 *
 * Editors already do this on `pagehide` and when the document is hidden. The
 * desktop quit is neither: Rust holds the window open, visible, while the
 * offline store drains (OfflineShutdownGuard), then exits the process — so
 * without this, text typed in the last ~1.2 s before Cmd+Q never reached a
 * queue.
 */
export const FLUSH_PENDING_EDITS_EVENT = "aquilla:flush-pending-edits"

/** Synchronous: listeners commit (and journal) before this returns. */
export function flushPendingEdits(): void {
  window.dispatchEvent(new Event(FLUSH_PENDING_EDITS_EVENT))
}
