/**
 * AQU-1286 — the partner-integration seam must survive its partners being gone.
 *
 * WHY: the open-source copy of this repo is produced by *deleting* the
 * `partner-integrations` folders (`scripts/make-public-copy.ts`). If any of these
 * assertions regress, that copy either fails to build or ships a dialog with a
 * tile that opens nothing — the two failure modes the carve-out exists to
 * prevent. `integrationsFrom({})` is the stripped tree as this module sees it; a
 * real `import.meta.glob` cannot be made to match nothing from inside a test.
 */

import { describe, it, expect, vi } from "vitest"
import type { IdmlFormatMetadataV2 } from "@aquilla/idml-roundtrip"
import {
  integrationsFrom,
  isBibleEditionProfileWith,
  isScriptureCellWith,
  normalizeIdmlTargetHtmlWith,
  partnerIdForImportedFileWith,
  partnerIdForImportProfileWith,
  partnerIntegrations,
} from "./registry"
import type { PartnerIntegration } from "./types"

const METADATA = {} as IdmlFormatMetadataV2

function fake(id: string, extra: Partial<PartnerIntegration> = {}): PartnerIntegration {
  return { id, ...extra }
}

describe("partner registry — stripped tree", () => {
  it("has no integrations when the partner folders are absent", () => {
    expect(integrationsFrom({})).toEqual([])
  })

  it("leaves IDML target html untouched when no partner is present", () => {
    expect(
      normalizeIdmlTargetHtmlWith([], { biblica: {} }, "<p>source</p>", "<p>target</p>", METADATA),
    ).toBe("<p>target</p>")
  })

  it("marks no cell as partner scripture when no partner is present", () => {
    expect(isScriptureCellWith([], { biblica: { contentType: "scripture" } })).toBe(false)
  })

  it("reopens a partner from its profile, and from its folder only when the profile is missing", () => {
    expect(partnerIdForImportProfileWith([], "builtin:biblica-study-notes")).toBeNull()
    expect(partnerIdForImportProfileWith(
      [fake("biblica", { importProfileIds: ["builtin:biblica-study-notes"] })],
      "builtin:idml-roundtrip",
    )).toBeNull()
    expect(partnerIdForImportedFileWith(
      [fake("biblica", { importCorpusMarkers: ["Biblica Study Notes"] })],
      { corpusMarker: "Biblica Study Notes" },
    )).toBe("biblica")
    expect(partnerIdForImportedFileWith(
      [fake("biblica", {
        importProfileIds: ["builtin:biblica-study-notes"],
        importCorpusMarkers: ["Biblica Study Notes"],
      })],
      { importProfile: "builtin:idml-roundtrip", corpusMarker: "Biblica Study Notes" },
    )).toBeNull()
  })

  it("skips a register module that exports no default rather than throwing", () => {
    expect(integrationsFrom({ "/src/partner-integrations/broken/register.ts": {} })).toEqual([])
  })
})

describe("partner registry — discovery", () => {
  it("orders integrations by module path, not filesystem order", () => {
    const modules = {
      "/src/partner-integrations/zeta/register.ts": { default: fake("zeta") },
      "/src/partner-integrations/alpha/register.ts": { default: fake("alpha") },
    }
    expect(integrationsFrom(modules).map((i) => i.id)).toEqual(["alpha", "zeta"])
  })

  it("applies every present partner's normalizers in turn", () => {
    const first = vi.fn((_m: unknown, _s: string, html: string) => `${html}+first`)
    const second = vi.fn((_m: unknown, _s: string, html: string) => `${html}+second`)
    const integrations = [
      fake("a", { idmlTargetHtmlNormalizers: [first] }),
      fake("b", { idmlTargetHtmlNormalizers: [second] }),
    ]

    expect(normalizeIdmlTargetHtmlWith(integrations, null, "<p>s</p>", "t", METADATA))
      .toBe("t+first+second")
    expect(first).toHaveBeenCalledWith(null, "<p>s</p>", "t", METADATA)
  })
})

describe("partner registry — scripture cells", () => {
  it("asks every present partner and is true if any recognises the cell", () => {
    const integrations = [
      fake("a", { isScriptureCell: () => false }),
      fake("b", { isScriptureCell: (m) => m === "verse" }),
    ]
    expect(isScriptureCellWith(integrations, "verse")).toBe(true)
    expect(isScriptureCellWith(integrations, "note")).toBe(false)
  })
})

// AQU-2497 (review, Nov 9): a partner's Bible edition is a scripture book for
// the media view's starting layout and the chat's "Summarize book".
describe("partner registry — Bible editions", () => {
  it("names no Bible edition when no partner is present", () => {
    expect(isBibleEditionProfileWith([], "builtin:biblica-study-notes")).toBe(false)
  })

  it("is true only for a profile a present partner lists as a Bible edition", () => {
    const integrations = [fake("biblica", {
      importProfileIds: ["builtin:biblica-study-notes", "builtin:biblica-ebl"],
      bibleEditionProfileIds: ["builtin:biblica-study-notes"],
    })]
    expect(isBibleEditionProfileWith(integrations, "builtin:biblica-study-notes")).toBe(true)
    expect(isBibleEditionProfileWith(integrations, " builtin:biblica-study-notes ")).toBe(true)
    expect(isBibleEditionProfileWith(integrations, "builtin:biblica-ebl")).toBe(false)
    expect(isBibleEditionProfileWith(integrations, "builtin:idml-roundtrip")).toBe(false)
    expect(isBibleEditionProfileWith(integrations, undefined)).toBe(false)
    expect(isBibleEditionProfileWith(integrations, "")).toBe(false)
  })
})

describe("partner registry — shape invariants that hold in any tree", () => {
  /**
   * True with partners and without them, so it is the generic tree's own guard.
   * Whether a PARTICULAR integration is wired is that partner's test to keep —
   * see `src/partner-integrations/<partner>/__tests__/register.test.ts`.
   */
  it("gives every discovered integration an id and a loadable panel", () => {
    for (const integration of partnerIntegrations()) {
      expect(integration.id).toMatch(/\S/)
      if (integration.importScreen) {
        expect(typeof integration.importScreen.panel).toBe("function")
      }
    }
  })
})
