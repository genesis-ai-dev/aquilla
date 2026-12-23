// The character's side of a voice-changed take (AQU-2698).
//
// A take changed into a character's voice is made in two steps: a voice reads
// the line, then Change voice turns that reading into the character. The clip
// inspector's Delivery sliders tune the reader. These tune the character: the
// settings Change voice sends with every line it turns into this voice. They
// are the voice's own, so they apply to all its lines, and a line shows them
// the next time it is regenerated or changed.
import { useState } from "react"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { Slider } from "@/components/ui/slider"
import { elevenLabsSettingsOf } from "@/lib/audio/elevenlabs/settings"
import type { MessageKey } from "@/lib/i18n/messages/en"
import type { ElevenLabsVoiceSettings, ProjectTtsSettings, Voice } from "@/lib/parsers/types"

type Knob = "similarityBoost" | "stability" | "style"

const KNOBS: readonly { key: Knob; labelKey: MessageKey }[] = [
  { key: "similarityBoost", labelKey: "audio.inspector.closeness" },
  { key: "stability", labelKey: "audio.elevenLabs.stability" },
  { key: "style", labelKey: "audio.inspector.expressiveness" },
]

export interface CharacterVoiceSettingsProps {
  /** The ElevenLabs voice the take was changed into. */
  character: Voice
  /** The whole library: a voice edit writes all of it back (AQU-2037). */
  allVoices: Voice[]
  canEdit: boolean
  onSaveSettings: (patch: Partial<ProjectTtsSettings>) => Promise<void> | void
}

export function CharacterVoiceSettings({ character, allVoices, canEdit, onSaveSettings }: CharacterVoiceSettingsProps) {
  const t = useT()
  const format = useFormat()
  const stored = elevenLabsSettingsOf(character)
  // What is being dragged; saved when the thumb is let go.
  const [draft, setDraft] = useState<ElevenLabsVoiceSettings | null>(null)
  const shown = draft ?? stored

  const save = (next: ElevenLabsVoiceSettings) => {
    setDraft(null)
    void onSaveSettings({
      voices: allVoices.map((v) => (v.id === character.id && v.elevenLabs ? { ...v, elevenLabs: { ...v.elevenLabs, settings: next } } : v)),
    })
  }
  const valueOf = (next: number | readonly number[]) => {
    const value = Array.isArray(next) ? next[0] : next
    return typeof value === "number" ? Math.round(value * 100) / 100 : null
  }

  return (
    <section
      aria-label={t("audio.inspector.characterVoice", { name: character.name })}
      className="space-y-3 border-b p-3"
      data-testid="clip-inspector-character"
    >
      <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {t("audio.inspector.characterVoice", { name: character.name })}
      </h3>
      {KNOBS.map((knob) => (
        <div key={knob.key} className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium">{t(knob.labelKey)}</span>
            <span className="tabular-nums text-muted-foreground">{format.percent(shown[knob.key])}</span>
          </div>
          <Slider
            min={0} max={1} step={0.05} disabled={!canEdit}
            value={[shown[knob.key]]}
            onValueChange={(next) => {
              const value = valueOf(next)
              if (value != null) setDraft({ ...shown, [knob.key]: value })
            }}
            onValueCommitted={(next) => {
              const value = valueOf(next)
              if (value != null) save({ ...shown, [knob.key]: value })
            }}
            aria-label={t(knob.labelKey)}
          />
        </div>
      ))}
      <p className="text-[11px] text-muted-foreground">{t("audio.inspector.characterVoiceNote", { name: character.name })}</p>
    </section>
  )
}
