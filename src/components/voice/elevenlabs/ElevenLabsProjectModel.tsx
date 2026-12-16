// The project's ElevenLabs model (AQU-2698): one select at the top of the
// Voices panel. Every ElevenLabs voice speaks with it unless the voice picked
// its own under Adjust. Choosing a model here also puts every voice back on
// the project's: voices made before the project had a model each stored
// Multilingual v2 as their own, so the choice would otherwise change nothing.
//
// Shown only to someone who may change project-wide voice settings (the server
// refuses a project lead's save of anything but voices and per-lane cast).
import { useT } from "@/lib/i18n/I18nProvider"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  ELEVENLABS_MODELS,
  elevenLabsModelName,
  projectElevenLabsModel,
  projectElevenLabsModelPatch,
} from "@/lib/audio/elevenlabs/settings"
import type { ProjectTtsSettings, Voice } from "@/lib/parsers/types"

export interface ElevenLabsProjectModelProps {
  settings: ProjectTtsSettings | undefined
  /** The whole library: the patch writes every voice back (AQU-2037). */
  allVoices: Voice[]
  onSaveSettings: (patch: Partial<ProjectTtsSettings>) => Promise<void> | void
}

export function ElevenLabsProjectModel({ settings, allVoices, onSaveSettings }: ElevenLabsProjectModelProps) {
  const t = useT()
  const model = projectElevenLabsModel(settings)
  // A stored model the list no longer offers still shows, by its id.
  const options = ELEVENLABS_MODELS.some((m) => m.id === model)
    ? ELEVENLABS_MODELS.map((m) => ({ id: m.id, name: m.name, description: t(m.descriptionKey) }))
    : [{ id: model, name: elevenLabsModelName(model), description: "" }, ...ELEVENLABS_MODELS.map((m) => ({ id: m.id, name: m.name, description: t(m.descriptionKey) }))]
  return (
    <Field className="shrink-0 gap-1.5 rounded-xl border bg-background p-3" data-testid="elevenlabs-project-model">
      <FieldLabel htmlFor="elevenlabs-project-model">{t("audio.elevenLabs.projectModelLabel")}</FieldLabel>
      <Select
        items={options.map((m) => ({ value: m.id, label: m.name }))}
        value={model}
        onValueChange={(next) => {
          if (next && next !== model) void onSaveSettings(projectElevenLabsModelPatch(allVoices, next))
        }}
      >
        <SelectTrigger id="elevenlabs-project-model">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                <span className="flex flex-col">
                  <span>{m.name}</span>
                  {m.description && <span className="text-[11px] text-muted-foreground">{m.description}</span>}
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <FieldDescription className="text-[11px]">{t("audio.elevenLabs.projectModelHelp")}</FieldDescription>
    </Field>
  )
}
