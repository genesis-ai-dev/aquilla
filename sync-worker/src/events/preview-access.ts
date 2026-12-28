// AQU-2930: who may read a file's stored original for an ON-SCREEN PREVIEW.
//
// The document preview (AQU-2559 / AQU-2644) draws the file an export would
// write, in the browser, from the stored original upload. It got those bytes
// from the export route, so it inherited the export floor
// (`max(MAINTAINER, org exportMinRole)` — see export-floor.ts): a Project Lead
// opening the Preview panel was told their role could not export, and saw
// nothing. Seeing the document is not exporting it.
//
// So the preview reads through its own path, `GET …/files/:fileId/preview-source`
// (export-route.ts), gated by READ ACCESS to the file in the requested lane
// instead of by the export floor. Anybody who can open the file in the editor
// gets a 200; every download/export route keeps the export floor untouched.
//
// Read access here is two rules, both already enforced elsewhere on reads:
//
//   1. the lane read wall (AQU-730) — the preview overlays one lane's
//      translation, and a member granted other lanes may not read it. Applied
//      even to `?mode=raw`, which the Bible-book preview uses: the preview has
//      no reason to reach a lane its reader is walled off from.
//   2. the token's FILE scopes (AQU-553) — a member limited to assigned files
//      may not pull the original of a file outside that list. Deliberately
//      stricter than `fileScopeRefusal` in audio-write-guard.ts, which also
//      accepts a file anchored to a scoped one: a preview is only ever opened
//      on the file in front of the reader, so there is nothing to forgive.
//
// Role itself is not re-checked: `verifyTokenForProject` already requires
// viewer (100), which is what "can open this project" means.

import type { SyncTokenClaims } from "../auth"
import { canReadRequestedLane, visibleLanesForRead } from "./lane-read-wall"

/** Why the preview read was refused, as an HTTP answer. */
export interface PreviewReadRefusal {
  status: number
  reason: string
}

export async function previewReadRefusal(args: {
  db: AquillaDb
  /** `env.LANE_READ_WALL`, the AQU-730 flag. */
  laneReadWall: string | undefined
  claims: Pick<SyncTokenClaims, "role" | "src" | "scopes" | "laneGrants">
  projectId: string
  fileId: string
  /** The requested lane's tag. `''` is the default lane. */
  lane: string
}): Promise<PreviewReadRefusal | null> {
  const { db, claims, projectId, fileId, lane } = args

  const visible = visibleLanesForRead(args.laneReadWall, claims)
  if (!(await canReadRequestedLane(db, projectId, visible, lane))) {
    return { status: 403, reason: "lane not readable" }
  }

  // A scope is a limit whoever holds it — same rule as the events perimeter,
  // so a maintainer who has been scoped to files stays scoped.
  const files = (claims.scopes ?? []).filter((scope) => scope.kind === "file").map((scope) => scope.value)
  if (files.length > 0 && !files.includes(fileId)) {
    return { status: 403, reason: `file '${fileId}' not in scope` }
  }

  return null
}
