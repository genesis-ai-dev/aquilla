import { notifyElevationRequired, rememberProjectAwaitingElevation } from "@/lib/errors/elevation-required-signal"
import { isElevationRequiredBody, UserError, type ErrorContext } from "@/lib/errors/user-error"
import { loadActiveSession } from "./session-store"
import type { FrontierSession } from "./types"

/**
 * AQU-1322: call before the generic `if (!res.ok)` on any route the auth-worker
 * gates behind admin step-up (AQU-1322 part 2). On a 403 whose body says
 * "elevation required", raises the global step-up prompt and throws a UserError
 * carrying the raw body. Any other response is left untouched: the body is read
 * from a clone, so the caller can still consume `res`.
 */
export async function throwIfElevationRequired(
  res: Response,
  context?: ErrorContext,
): Promise<void> {
  if (res.status !== 403) return
  const raw = await res.clone().text().catch(() => "")
  if (!isElevationRequiredBody(raw)) return
  notifyElevationRequired()
  throw new UserError(403, raw, context)
}

/**
 * AQU-1541: true for the UserError `throwIfElevationRequired` throws. Helpers
 * that swallow their own errors rethrow this one so the caller can show the
 * admin-code message instead of a generic failure.
 */
export function isElevationRequiredError(err: unknown): err is UserError {
  return err instanceof UserError && err.status === 403 && isElevationRequiredBody(err.raw)
}

/** Remember a refused read so verifying later reloads the project. A background
 * sync request must never interrupt the current user or affect another session. */
export async function rememberProjectIfSessionCurrent(
  jwt: string,
  projectId: string,
  readActive: () => Promise<FrontierSession | null> = loadActiveSession,
): Promise<void> {
  const active = await readActive().catch(() => null)
  if (active?.jwt === jwt) rememberProjectAwaitingElevation(projectId)
}
