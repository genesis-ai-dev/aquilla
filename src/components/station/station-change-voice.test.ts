/**
 * The Station's own Change voice gives a role below Contributor the role's
 * reason the take menu gives (AQU-2585), not the general "voice unavailable".
 */
import { describe, it, expect } from "vitest"
import { stationChangeVoiceRefusal } from "./station-change-voice"
import { takeMenuRefusals } from "@/components/timeline/take-menu-refusals"
import { ROLE } from "@/lib/sync/role-policy"
import { translate } from "@/lib/i18n/translate"
import type { TFunction } from "@/lib/i18n/I18nProvider"

const t: TFunction = (key, vars) => translate(undefined, key, vars)
const ready = { voiceName: "Narrator", blocker: null }

describe("the Station's Change voice", () => {
  it("a Viewer is told the role's reason, as in the take menu, whatever the voice says", () => {
    const roleRefusal = takeMenuRefusals(t, ROLE.VIEWER).changeVoice
    expect(roleRefusal).toBe("Viewers cannot perform this action — you need at least Contributor access.")
    for (const state of [ready, { voiceName: "Narrator", blocker: "not-trained" as const }, null]) {
      expect(stationChangeVoiceRefusal({ roleRefusal, onLayer: false, state, t })).toBe(roleRefusal)
    }
  })

  it("a Contributor runs it when nothing blocks it, and is told why not otherwise", () => {
    const roleRefusal = takeMenuRefusals(t, ROLE.CONTRIBUTOR).changeVoice
    expect(stationChangeVoiceRefusal({ roleRefusal, onLayer: false, state: ready, t })).toBeNull()
    expect(stationChangeVoiceRefusal({ roleRefusal, onLayer: true, state: ready, t })).toBe(t("editor.station.voiceUnavailable"))
    expect(stationChangeVoiceRefusal({ roleRefusal, onLayer: false, state: { voiceName: "Narrator", blocker: "shared", sharedLines: 3 }, t }))
      .toBe(t("editor.voice.changeVoiceShared", { count: 3 }))
  })
})
