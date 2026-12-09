// AQU-2489 (Sam, Nov 9, questions 13 and 22): the Export window offers the
// formats. WAV at 16 or 24-bit, 44.1 or 48 kHz, mono or stereo; MP3 at 64 or
// 96 kbit/s mono and 128 or 192 kbit/s stereo, each at 48 or 44.1 kHz, its
// encoder loaded only when an MP3 is exported; M4A where this browser can
// write it. The list comes from the format module (lib/export/audio-format),
// loaded when the Audio section opens, so the module stays out of the
// window's own bundle; until then the one format is today's WAV. An MP3's two
// notes (it comes out very slightly quieter; some players start it a little
// late) sit behind a click (i), never a hover (AQU-2260).

import { useEffect, useState } from "react"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useT } from "@/lib/i18n/I18nProvider"

/** Today's export, and the one format before the list has loaded. */
export const DEFAULT_EXPORT_AUDIO_FORMAT = "wav-16-48k-mono"
const DEFAULT_NAME = "WAV, 16-bit, 48 kHz, mono"

export interface OfferedAudioFormat {
  id: string
  name: string
  container: "wav" | "mp3" | "m4a"
  notes: readonly string[]
}

/** The formats this browser can write, in the format module's order. */
export async function offeredAudioFormats(): Promise<OfferedAudioFormat[]> {
  const { describeAudioFormats } = await import("@/lib/export/audio-format")
  const all = await describeAudioFormats()
  return all
    .filter((f) => f.canWrite)
    .map((f) => ({ id: f.id, name: f.name, container: f.format.container, notes: f.notes }))
}

export function AudioFormatOption({ value, onChange }: {
  value: string
  onChange(next: string): void
}) {
  const t = useT()
  const [open, toggle] = useInfoOpen()
  const [formats, setFormats] = useState<OfferedAudioFormat[] | null>(null)
  useEffect(() => {
    let live = true
    offeredAudioFormats().then((f) => { if (live) setFormats(f) }, () => { if (live) setFormats(null) })
    return () => { live = false }
  }, [])
  const list = formats ?? [{ id: DEFAULT_EXPORT_AUDIO_FORMAT, name: DEFAULT_NAME, container: "wav" as const, notes: [] }]
  // A remembered format this browser cannot write (an M4A, on another
  // browser) is today's WAV here; the memory keeps the person's choice.
  const shown = list.some((f) => f.id === value) ? value : DEFAULT_EXPORT_AUDIO_FORMAT
  const chosen = list.find((f) => f.id === shown)
  const groups = (["wav", "m4a", "mp3"] as const)
    .map((c) => ({ c, items: list.filter((f) => f.container === c) }))
    .filter((g) => g.items.length > 0)
  const items = list.map((f) => ({ value: f.id, label: f.name }))
  const labelId = "export-audio-format-label"
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="export-audio-format">
      <span className="inline-flex items-center gap-1 text-foreground">
        <span id={labelId} className="font-medium">{t("importExport.dialog.audioFormat")}</span>
        {chosen && chosen.notes.length > 0 ? (
          <InfoToggle open={open} onToggle={toggle} label={t("importExport.dialog.audioFormatInfoLabel")} controls="export-audio-format-info" testId="export-audio-format-info-toggle" />
        ) : null}
      </span>
      {chosen && chosen.notes.length > 0 ? (
        <InfoReveal open={open} id="export-audio-format-info" testId="export-audio-format-info">
          <span className="block text-muted-foreground">
            {chosen.container === "mp3" ? t("importExport.dialog.audioFormatMp3Info") : chosen.notes.join(" ")}
          </span>
        </InfoReveal>
      ) : null}
      <Select value={shown} onValueChange={(v) => { if (typeof v === "string") onChange(v) }} items={items}>
        <SelectTrigger size="sm" className="w-full" aria-labelledby={labelId} data-testid="export-audio-format-select">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {groups.map((g) => (
            <SelectGroup key={g.c}>
              <SelectLabel>{g.c === "wav" ? "WAV" : g.c === "mp3" ? "MP3" : "M4A"}</SelectLabel>
              {g.items.map((f) => (
                <SelectItem key={f.id} value={f.id} data-testid={`export-audio-format-${f.id}`}>{f.name}</SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}
