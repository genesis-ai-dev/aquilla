import { describe, it, expect, vi, beforeEach } from "vitest"
import { UserError, errorText } from "@/lib/errors/user-error"
import type { OrgSummary } from "@/lib/frontier/orgs"
import type { CloudProjectSummary } from "@/lib/sync/cloud-projects"
import {
  decideExpiredSession,
  decideGuestOrgsOnFailure,
  decideOrgFailure,
  deriveGuestOrgs,
  expiredCacheMode,
  keepsCachedView,
} from "./org-directory-fallback"

let tauri = true
vi.mock("@/lib/offline/is-tauri", () => ({ isTauriRuntime: () => tauri }))

const org = (id: number) => ({ id, name: `Org ${id}`, role: { level: 1 } }) as unknown as OrgSummary
const project = (orgId: number | null, orgName?: string) =>
  ({ orgId, orgName }) as unknown as CloudProjectSummary
const offline = new TypeError("Failed to fetch")

beforeEach(() => {
  tauri = true
})

describe("expiredCacheMode", () => {
  it("skips on the web and for a live session", () => {
    tauri = false
    expect(expiredCacheMode(true, false, false)).toBe("skip")
    tauri = true
    expect(expiredCacheMode(false, false, false)).toBe("skip")
  })

  it("uses the cache offline, signs in online, and waits only while the probe is unknown", () => {
    expect(expiredCacheMode(true, false, false)).toBe("use")
    expect(expiredCacheMode(true, true, false)).toBe("skip")
    expect(expiredCacheMode(true, null, false)).toBe("wait")
    expect(expiredCacheMode(true, null, true)).toBe("skip")
  })
})

describe("decideExpiredSession", () => {
  it("has nothing to show without a cache, whatever the mode", () => {
    for (const mode of ["use", "wait", "skip"] as const) {
      expect(decideExpiredSession(null, mode)).toEqual({ kind: "none" })
    }
  })

  it("follows the mode when there is a cache", () => {
    const cached = [org(1)]
    expect(decideExpiredSession(cached, "use")).toEqual({ kind: "cache", value: cached })
    expect(decideExpiredSession(cached, "wait")).toEqual({ kind: "wait" })
    expect(decideExpiredSession(cached, "skip")).toEqual({ kind: "none" })
  })
})

describe("keepsCachedView", () => {
  it("falls back on a request that got no answer", () => {
    expect(keepsCachedView(offline, false)).toBe(true)
  })

  it("shows a server answer on a first load", () => {
    expect(keepsCachedView(new UserError(503, ""), false)).toBe(false)
  })

  it("keeps the cached view through a 5xx but not an auth answer when retrying", () => {
    expect(keepsCachedView(new UserError(503, ""), true)).toBe(true)
    expect(keepsCachedView(new UserError(401, ""), true)).toBe(false)
    expect(keepsCachedView(new UserError(403, ""), true)).toBe(false)
  })
})

describe("decideOrgFailure", () => {
  it("returns the cached orgs when the cache applies", () => {
    const cached = [org(1)]
    expect(decideOrgFailure(offline, cached, false)).toEqual({ kind: "cache", orgs: cached })
  })

  it("returns the error without a cache, flagging an expired session", () => {
    expect(decideOrgFailure(offline, null, false)).toEqual({
      kind: "error", message: errorText(offline), sessionExpired: false,
    })
    const outcome = decideOrgFailure(new UserError(401, ""), [org(1)], true)
    expect(outcome.kind).toBe("error")
    expect(outcome.kind === "error" && outcome.sessionExpired).toBe(true)
  })

  it("shows a first-load 5xx rather than the cache", () => {
    expect(decideOrgFailure(new UserError(500, ""), [org(1)], false).kind).toBe("error")
  })
})

describe("decideGuestOrgsOnFailure", () => {
  const guests = [{ id: 9, name: "Guest" }]

  it("keeps cached guest orgs through anything but an auth answer", () => {
    expect(decideGuestOrgsOnFailure(offline, guests)).toBe(guests)
    expect(decideGuestOrgsOnFailure(new UserError(502, ""), guests)).toBe(guests)
    expect(decideGuestOrgsOnFailure(new UserError(401, ""), guests)).toBeNull()
    expect(decideGuestOrgsOnFailure(new UserError(403, ""), guests)).toBeNull()
  })

  it("has nothing to keep without a cache", () => {
    expect(decideGuestOrgsOnFailure(offline, null)).toBeNull()
  })
})

describe("deriveGuestOrgs", () => {
  it("collects non-member orgs from the directory once each", () => {
    const projects = [project(1), project(2, "Two"), project(2, "Two"), project(null), project(3)]
    expect(deriveGuestOrgs([org(1)], projects, null)).toEqual([
      { id: 2, name: "Two" },
      { id: 3, name: null },
    ])
  })

  it("uses the cached guest orgs when given, minus memberships", () => {
    const cached = [{ id: 1, name: "Now a member" }, { id: 5, name: "Guest" }]
    expect(deriveGuestOrgs([org(1)], [project(7)], cached)).toEqual([{ id: 5, name: "Guest" }])
  })
})
