/** The commit status context the walk is reported under. */
export const WALK_STATUS_CONTEXT: string

/** Migration basenames added or modified by a PR (excludes removed and non-SQL files). */
export function pendingMigrations(fileRows: ReadonlyArray<{ filename?: string; status?: string }> | null | undefined): string[]

/** The commit status for one planner walk value (PASS, none, fail, partial, desktop, unknown). */
export function walkStatus(
  walk: string,
  options?: { pendingMigrations?: readonly string[] },
): { state: "success" | "failure" | "pending"; description: string }
