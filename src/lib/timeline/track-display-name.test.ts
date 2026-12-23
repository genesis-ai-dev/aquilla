import { describe, expect, it } from "vitest"
import type { TFunction } from "@/lib/i18n/I18nProvider"
import { trackDisplayName } from "./track-display-name"
import { nextFolderName, nextTrackName } from "./track-names"
import { SOURCE_CUES_TRACK_NAME, TRACK_KIND_LABELS } from "./tracks"

// Marks what went through the catalog, so a name shown raw is visible.
const t: TFunction = (key, vars) => `⟦${key}${vars?.number ?? ""}⟧`

describe("trackDisplayName", () => {
  it("translates every name the app gives a row", () => {
    for (const kind of ["source-subtitles", "source-audio", "target-subtitles", "target-audio", "folder"] as const) {
      expect(trackDisplayName({ kind, name: TRACK_KIND_LABELS[kind] }, t)).toMatch(/^⟦/)
    }
    expect(trackDisplayName({ kind: "source-audio", name: SOURCE_CUES_TRACK_NAME }, t)).toMatch(/^⟦/)
    const named = [{ name: "Track" }, { name: "Folder" }]
    expect(trackDisplayName({ kind: "audio", name: nextTrackName([]) }, t)).toMatch(/^⟦/)
    expect(trackDisplayName({ kind: "audio", name: nextTrackName(named) }, t)).toMatch(/^⟦.*1⟧/)
    expect(trackDisplayName({ kind: "folder", name: nextFolderName(named) }, t)).toMatch(/^⟦.*1⟧/)
  })

  it("leaves a name a person gave alone", () => {
    expect(trackDisplayName({ kind: "source-audio", name: "Boaz" }, t)).toBe("Boaz")
    expect(trackDisplayName({ kind: "audio", name: "Track for Boaz" }, t)).toBe("Track for Boaz")
    expect(trackDisplayName({ kind: "target-audio", name: "Track 2" }, t)).toBe("Track 2")
  })
})
