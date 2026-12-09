import { useEffect, useReducer } from "react"
import { isJwtExpired, jwtExpiresAtMs } from "@/lib/frontier/auth"

/**
 * `tick` is an operand so the React Compiler can't memoize this on `jwt` alone
 * (it would, and the timer's re-render would read the old answer). Same trick
 * as `readAtVersion` in useActiveCellStore, without importing that module.
 */
function expiredAtTick(tick: number, jwt: string | null): boolean {
  if (Number.isNaN(tick)) throw new Error("unreachable: tick is an integer")
  return isJwtExpired(jwt)
}

/** setTimeout fires at once for delays past a signed 32-bit int (~24.8 days). */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

/**
 * {@link isJwtExpired} that re-renders when the token's `exp` passes.
 *
 * Expiry is a function of the clock, not of any state, so a plain
 * `isJwtExpired(jwt)` in render only notices it on whatever render happens to
 * come next. A desktop user sitting on the offline org view when their token
 * lapses gets no such render: the cached lists were applied under "not
 * expired" and stayed that way, while a retry tick then saw "expired" with no
 * cache decision behind it and dropped the downloaded projects.
 */
export function useJwtExpired(jwt: string | null): boolean {
  const [tick, bump] = useReducer((n: number) => n + 1, 0)
  const expired = expiredAtTick(tick, jwt)
  useEffect(() => {
    if (expired) return
    const at = jwtExpiresAtMs(jwt)
    if (at == null) return
    // A capped wait re-renders early, finds the token still valid, and (via
    // `tick`) schedules the rest.
    const timer = setTimeout(bump, Math.min(Math.max(0, at - Date.now()) + 50, MAX_TIMEOUT_MS))
    return () => clearTimeout(timer)
  }, [jwt, expired, tick])
  return expired
}
