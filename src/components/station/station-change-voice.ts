/**
 * The Station's own Change voice: why it cannot run, as the message the
 * Station shows, or null when it runs.
 *
 * The person's role comes first, with the role's reason the take menu gives
 * (AQU-2585: `takeMenuRefusals().changeVoice`, the Contributor floor the
 * server's voice-convert route holds). A Viewer got the general "voice
 * unavailable" message here. Then a layer's clip (music, effects), then the
 * voice's own reasons, as before.
 */
import type { ChangeVoiceMenuState } from "@/components/timeline/TargetAudioLane"
import type { TFunction } from "@/lib/i18n/I18nProvider"

export function stationChangeVoiceRefusal(args: {
  roleRefusal: string | undefined
  onLayer: boolean
  state: ChangeVoiceMenuState | null
  t: TFunction
}): string | null {
  const { roleRefusal, onLayer, state, t } = args
  if (roleRefusal) return roleRefusal
  if (onLayer) return t("editor.station.voiceUnavailable")
  // AQU-2291: one conversion, no quality to pick — it runs when nothing
  // blocks it, else the Station says why not.
  if (state?.blocker === "shared") return t("editor.voice.changeVoiceShared", { count: state.sharedLines ?? 2 }) // AQU-2499 (review, Nov 9)
  if (!state || state.blocker != null) return t("editor.station.voiceUnavailable")
  return null
}
