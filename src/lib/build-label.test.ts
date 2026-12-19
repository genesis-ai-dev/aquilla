import { describe, expect, it } from "vitest"
import {
  formatBuildDay,
  formatBuildInfo,
  formatBuildLabel,
  formatBuildRailLabel,
} from "./build-label"

describe("formatBuildLabel", () => {
  const base = { version: "0.1.2", sha: "abc1234", builtAt: "2026-08-27T12:23:21.000Z" }

  it("dates the build next to the commit hash (AQU-1023)", () => {
    expect(formatBuildLabel({ ...base, branch: "dev" })).toBe("v0.1.2 · dev · abc1234 · 2026-08-27")
  })

  it("drops the branch on the production line but keeps the date", () => {
    expect(formatBuildLabel({ ...base, branch: "main" })).toBe("v0.1.2 · abc1234 · 2026-08-27")
    expect(formatBuildLabel({ ...base, branch: "production" })).toBe("v0.1.2 · abc1234 · 2026-08-27")
  })

  it("omits the date rather than rendering a placeholder when it is unknown", () => {
    expect(formatBuildLabel({ ...base, branch: "dev", builtAt: "" })).toBe("v0.1.2 · dev · abc1234")
  })
})

describe("formatBuildRailLabel (AQU-1523)", () => {
  const base = { version: "0.1.2", sha: "abc1234", builtAt: "2026-08-27T12:23:21.000Z" }

  it("keeps version, sha and date — the three fields support reads off a screenshot", () => {
    expect(formatBuildRailLabel({ ...base, branch: "dev" })).toBe("v0.1.2 · abc1234 · 2026-08-27")
  })

  it("drops the branch in every environment, not just production", () => {
    // The 42-char branch of a preview build is exactly what starved the label
    // to "v0" in a 224px rail; the rail label must not depend on its length.
    const long = formatBuildRailLabel({
      ...base,
      branch: "agent/AQU-1523-sidebar-footer-feedback-row",
    })
    expect(long).toBe("v0.1.2 · abc1234 · 2026-08-27")
    expect(long).toBe(formatBuildRailLabel({ ...base, branch: "main" }))
  })

  it("fits the rail's width budget at the footer's 10px monospace", () => {
    // ~6.5px a glyph measured in the preview walk; the full-width row offers
    // ~200px after the button's padding. Guard the budget, not the pixels.
    expect(formatBuildRailLabel({ ...base, branch: "dev" }).length).toBeLessThanOrEqual(30)
  })

  it("omits the date rather than rendering a placeholder when it is unknown", () => {
    expect(formatBuildRailLabel({ ...base, branch: "dev", builtAt: "" })).toBe("v0.1.2 · abc1234")
  })
})

describe("formatBuildDay", () => {
  it("reads the same in every timezone (UTC calendar day)", () => {
    // 2026-08-27T23:30Z is already the 28th in Sydney; the label must not drift.
    expect(formatBuildDay("2026-08-27T23:30:00.000Z")).toBe("2026-08-27")
  })

  it("returns nothing for a missing or unparseable timestamp", () => {
    expect(formatBuildDay("bogus")).toBe("")
    expect(formatBuildDay("")).toBe("")
  })
})

describe("formatBuildInfo", () => {
  it("carries the exact build coordinates for copy/paste", () => {
    expect(
      formatBuildInfo({
        version: "0.1.2",
        branch: "dev",
        sha: "abc1234",
        builtAt: "2026-08-27T12:23:21.000Z",
      }),
    ).toBe("v0.1.2 · dev · abc1234 · 2026-08-27\nbuild: dev@abc1234\ndate: 2026-08-27T12:23:21.000Z")
  })

  it("omits the date line when the build date is unknown", () => {
    expect(
      formatBuildInfo({ version: "0.1.2", branch: "unknown", sha: "unknown", builtAt: "" }),
    ).toBe("v0.1.2 · unknown · unknown\nbuild: unknown@unknown")
  })

  const desktop = { version: "0.2.3", branch: "main", sha: "abc1234", builtAt: "" }

  it("names the hot bundle a desktop shell is serving, apart from the shell's own version", () => {
    // Support needs both: the shell decides which native features exist, the
    // bundle decides which web release is on screen.
    expect(formatBuildInfo({ ...desktop, bundle: "2026.11.03.01" })).toBe(
      "v0.2.3 · abc1234\nbuild: main@abc1234\nbundle: 2026.11.03.01",
    )
  })

  it("does not repeat the version as a bundle while the shell is on its embedded assets", () => {
    // A release build embeds its own tag (v0.2.3); a local build falls back to 0.2.3.
    expect(formatBuildInfo({ ...desktop, bundle: "v0.2.3" })).not.toContain("bundle:")
    expect(formatBuildInfo({ ...desktop, bundle: "0.2.3" })).not.toContain("bundle:")
  })
})

it("keeps the same running web label while separating shell and waiting release", () => {
  const web = { version: "0.2.4", sha: "abc1234", branch: "production", builtAt: "", environment: "production" }
  const desktop = { ...web, shell: "0.2.5", bundle: "2026.12.18.01", waiting: "2026.12.18.08" }
  expect(formatBuildLabel(desktop)).toBe(formatBuildLabel(web))
  expect(formatBuildInfo(desktop)).toBe(
    formatBuildInfo(web) + "\ndesktop: 0.2.5\nbundle: 2026.12.18.01\nwaiting: 2026.12.18.08",
  )
  expect(formatBuildInfo({ ...desktop, bundle: "v0.2.5", waiting: undefined })).toBe(
    formatBuildInfo(web) + "\ndesktop: 0.2.5",
  )
})
