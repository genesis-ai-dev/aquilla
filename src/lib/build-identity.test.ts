import { afterEach, describe, expect, it } from "vitest"
import {
  BUILD_META_NAMES,
  CONTENT_HASH_PLACEHOLDER,
  UNKNOWN_BUILD,
  __resetServedBuildIdentityForTests,
  parseContentHash,
  readServedBuildIdentity,
  servedBuildIdentity,
} from "./build-identity"

const DIGEST = "a".repeat(64)

function stamp(values: Partial<Record<keyof typeof BUILD_META_NAMES, string>>) {
  for (const [key, name] of Object.entries(BUILD_META_NAMES)) {
    const value = values[key as keyof typeof BUILD_META_NAMES]
    if (value === undefined) continue
    const meta = document.createElement("meta")
    meta.setAttribute("name", name)
    meta.setAttribute("content", value)
    document.head.appendChild(meta)
  }
}

/**
 * AQU-2993 — a tab reports the build it is running, which is the build that
 * served it the document it is running from. `version.json` describes whatever
 * is deployed *now*, so it can never be the answer.
 */
describe("the running build's identity", () => {
  afterEach(() => {
    document.head.querySelectorAll("meta[name^='aq-']").forEach((el) => el.remove())
    __resetServedBuildIdentityForTests()
  })

  it("reads branch, sha, build time and digest off the served document", () => {
    stamp({ sha: "abc1234", branch: "dev", builtAt: "2026-12-18T00:00:00.000Z", contentHash: DIGEST })
    expect(readServedBuildIdentity(document)).toEqual({
      sha: "abc1234",
      branch: "dev",
      builtAt: "2026-12-18T00:00:00.000Z",
      contentHash: DIGEST,
    })
  })

  it("says 'unknown' rather than blank when the document carries no identity", () => {
    expect(readServedBuildIdentity(document)).toEqual({
      sha: UNKNOWN_BUILD,
      branch: UNKNOWN_BUILD,
      builtAt: "",
      contentHash: null,
    })
  })

  it("stays pinned to the document it first read, whatever is deployed after", () => {
    stamp({ sha: "abc1234", contentHash: DIGEST })
    expect(servedBuildIdentity().sha).toBe("abc1234")

    // A later release cannot rewrite a loaded document, but nothing about this
    // tab's identity may depend on anyone's word for that.
    document.head.querySelectorAll("meta[name^='aq-']").forEach((el) => el.remove())
    stamp({ sha: "def5678", contentHash: "b".repeat(64) })
    expect(servedBuildIdentity().sha).toBe("abc1234")
    expect(servedBuildIdentity().contentHash).toBe(DIGEST)
  })

  it.each([
    ["a sha-256", DIGEST, DIGEST],
    ["surrounding whitespace", `  ${DIGEST}  `, DIGEST],
    ["an unreplaced placeholder", CONTENT_HASH_PLACEHOLDER, null],
    ["an empty value", "", null],
    ["a truncated digest", "a".repeat(63), null],
    ["uppercase hex", "A".repeat(64), null],
    ["a commit sha", "abc1234", null],
    ["nothing at all", undefined, null],
  ])("treats %s as %s", (_label, raw, expected) => {
    expect(parseContentHash(raw)).toBe(expected)
  })
})
