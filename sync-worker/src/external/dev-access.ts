// Dev access list for Agent API credentials (`aqk_`).
//
// dev.aquilla.app runs untested code against a nightly copy of production
// data, so it is closed to everyone except platform admins and the emails on
// the dev access list (auth-worker/src/services/dev-access.ts, AQU-2469). That
// check runs where a session is resolved, on the identity Worker. An `aqk_`
// credential never touches a session: this Worker validates it straight
// against `api_credentials`, and the nightly refresh copies that table from
// production with every token hash intact. So, before this gate, any
// production API token opened /api/v1/external/* and the MCP server on dev
// and on every branch preview, for an owner who is on no list.
//
// The gate runs once, at the top of the fetch handler, rather than at each of
// the credential call sites, so a new external route cannot forget it.
//
// WHERE IT APPLIES. Any Worker whose ENVIRONMENT is "development": the dev
// sync Worker and the branch previews, which read the same database.
// Production, local dev and e2e are untouched.
//
// FAIL CLOSED. A missing binding or a failed KV read refuses everyone who is
// not a platform admin, as the identity Worker does.

import type { AquillaDb } from "../../../db/shim/postgres"
import { API_TOKEN_TAG, sha256Hex } from "../../../db/shared/api-credentials"
import { externalError } from "./errors"

export interface DevAccessEnv {
  ENVIRONMENT?: string
  AQUILLA_PG?: AquillaDb
  /** Same KV namespace the identity Worker reads; one key per lower-cased email. */
  DEV_ACCESS_LIST?: Pick<KVNamespace, "get">
}

const MESSAGE =
  "Access to dev and CI previews is restricted. Ask the Aquilla team to add the credential owner to the dev access list."

/** True where API credentials must belong to someone on the dev access list. */
export function devAccessGateActive(env: Pick<DevAccessEnv, "ENVIRONMENT">): boolean {
  return env.ENVIRONMENT === "development"
}

function bearerApiToken(request: Request): string | null {
  const header = request.headers.get("Authorization") ?? ""
  const token = header.startsWith("Bearer ") ? header.slice(7) : ""
  return token.startsWith(API_TOKEN_TAG) ? token : null
}

/**
 * A 403 when this request carries an API credential whose owner may not use
 * this deployment, else null. Null too for a request with no `aqk_` bearer and
 * for a token that matches no row: the route's own check answers those, with
 * its usual 401 and its invalid-attempt throttle.
 */
export async function devAccessRefusal(request: Request, env: DevAccessEnv): Promise<Response | null> {
  if (!devAccessGateActive(env)) return null
  const token = bearerApiToken(request)
  if (!token || !env.AQUILLA_PG) return null

  let owner: { email: string | null; admin: boolean | null } | null
  try {
    owner = await env.AQUILLA_PG
      .prepare(
        `SELECT lower(u.email) AS email,
                EXISTS (SELECT 1 FROM platform_admins pa WHERE lower(pa.email) = lower(u.email)) AS admin
           FROM api_credentials ac
           JOIN users u ON u.id::text = ac.user_id
          WHERE ac.token_hash = ?`,
      )
      .bind(await sha256Hex(token))
      .first<{ email: string | null; admin: boolean | null }>()
  } catch (err) {
    console.error("[dev-access] credential owner lookup failed; failing closed:", err)
    return externalError("permission_denied", MESSAGE)
  }
  if (!owner) return null
  if (owner.admin === true) return null

  const email = owner.email?.trim() ?? ""
  const kv = env.DEV_ACCESS_LIST
  if (!email || !kv) {
    if (!kv) console.error("[dev-access] DEV_ACCESS_LIST is not bound on a development sync Worker; failing closed")
    return externalError("permission_denied", MESSAGE)
  }
  try {
    if ((await kv.get(email)) !== null) return null
  } catch (err) {
    console.error("[dev-access] DEV_ACCESS_LIST read failed; failing closed:", err)
  }
  return externalError("permission_denied", MESSAGE)
}
