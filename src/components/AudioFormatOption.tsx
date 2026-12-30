// AQU-2489 (Sam, Nov 9, questions 13 and 22): the Export window offers the
// formats. WAV at 16 or 24-bit, 44.1 or 48 kHz, mono or stereo; MP3 at 64 or
// 96 kbit/s mono and 128 or 192 kbit/s stereo, each at 48 or 44.1 kHz, its
// encoder loaded only when an MP3 is exported; M4A where this browser can
// write it. The list comes from the format module (lib/export/audio-format),
// loaded when the window opens, so the module stays out of the window's own
// bundle; until then the one format is today's WAV.
//
// AQU-2489 (Sam, Dec 16: "WAV formats looks horrible"): not one menu of
// eighteen spec lines any more, but a Format menu (WAV, MP3, M4A) and beside
// it a small menu for each of that format's settings that has a choice, as in
// Logic Pro's bounce window (lib/export/audio-format-parts). The value is the
// same format id as before. An MP3 shows one short line ("For a mix under
// picture, use WAV."); its two notes (it comes out very slightly quieter;
// some players start it a little late) sit behind a click (i), never a hover
// (AQU-2260), and settings show one visible line at most (Sam, Oct 29).

import { useEffect, useId, useRef, useState } from "react"
import { InfoReveal, InfoToggle, useInfoOpen } from "@/components/ui/info-tip"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { formatNumber } from "@/lib/i18n/format"
import type { AudioFileFormat } from "@/lib/export/audio-format/formats"
import {
  offeredContainers,
  partChoices,
  partValue,
  shownParts,
  withChannels,
  withContainer,
  withPart,
  type AudioContainer,
  type AudioFormatPart,
} from "@/lib/export/audio-format-parts"

/** Today's export, and the one format before the list has loaded. */
export const DEFAULT_EXPORT_AUDIO_FORMAT = "wav-16-48k-mono"
const DEFAULT_FORMAT: AudioFileFormat = { container: "wav", bitDepth: 16, sampleRate: 48000, channels: 1 }

export interface OfferedAudioFormat {
  id: string
  name: string
  container: AudioContainer
  format: AudioFileFormat
  notes: readonly string[]
}

/** The formats this browser can write, in the format module's order. */
export async function offeredAudioFormats(): Promise<OfferedAudioFormat[]> {
  const { describeAudioFormats } = await import("@/lib/export/audio-format")
  const all = await describeAudioFormats()
  return all
    .filter((f) => f.canWrite)
    .map((f) => ({ id: f.id, name: f.name, container: f.format.container, format: f.format, notes: f.notes }))
}

/** The one format on offer before the list has loaded: today's WAV. */
const BEFORE_LOADED: readonly OfferedAudioFormat[] = [
  { id: DEFAULT_EXPORT_AUDIO_FORMAT, name: "WAV", container: "wav", format: DEFAULT_FORMAT, notes: [] },
]

/**
 * The formats on offer, loaded once `load` is true (the Export window loads
 * them when it opens); null until then, and if the format module fails to load.
 */
export function useOfferedAudioFormats(load: boolean): readonly OfferedAudioFormat[] | null {
  const [formats, setFormats] = useState<OfferedAudioFormat[] | null>(null)
  useEffect(() => {
    if (!load) return
    let live = true
    offeredAudioFormats().then((f) => { if (live) setFormats(f) }, () => { if (live) setFormats(null) })
    return () => { live = false }
  }, [load])
  return formats
}

/**
 * The format the Export window shows AND exports for a saved id: that id where
 * it is on offer, otherwise today's WAV (a remembered M4A on a browser that
 * cannot write it; an id no longer offered). What you see is what you get.
 * The saved id itself is left alone, so the M4A comes back on a browser that
 * can write it.
 */
export function shownAudioFormat(formats: readonly OfferedAudioFormat[] | null, value: string): OfferedAudioFormat {
  const list = formats ?? BEFORE_LOADED
  return list.find((f) => f.id === value) ?? list.find((f) => f.id === DEFAULT_EXPORT_AUDIO_FORMAT) ?? list[0] ?? BEFORE_LOADED[0]
}

/** The Format menu's words: file kinds, the same in every language. */
const CONTAINER_NAMES: Record<AudioContainer, string> = { wav: "WAV", mp3: "MP3", m4a: "M4A" }

/**
 * The Format menu and its settings' menus. `formats` is the dialog's list
 * (useOfferedAudioFormats), so the dialog exports exactly what this shows:
 * both read `shownAudioFormat(formats, value)`.
 */
export function AudioFormatOption({ formats, value, onChange }: {
  formats: readonly OfferedAudioFormat[] | null
  value: string
  onChange(next: string): void
}) {
  const t = useT()
  const { locale } = useI18n()
  const [open, toggle] = useInfoOpen()
  const baseId = useId()
  const list = formats ?? BEFORE_LOADED
  const chosen = shownAudioFormat(formats, value)
  // The MP3 Quality last chosen for each channel count while this is open, so
  // switching Channels there and back restores it.
  const lastBitrate = useRef(new Map<number, number>())
  const change = (p: AudioFormatPart, v: number) => {
    if (p !== "channels") return onChange(withPart(list, chosen, p, v))
    const rate = partValue(chosen.format, "bitrate")
    if (rate !== undefined) lastBitrate.current.set(chosen.format.channels, rate)
    onChange(withChannels(list, chosen, v, lastBitrate.current))
  }
  const containers = offeredContainers(list)
  const parts = shownParts(list, chosen)
  const hasNotes = chosen.notes.length > 0
  const number = (n: number) => formatNumber(n, locale)

  const partLabel = (p: AudioFormatPart) =>
    p === "bitDepth"
      ? t("importExport.dialog.audioFormatBitDepth")
      : p === "sampleRate"
        ? t("importExport.dialog.audioFormatSampleRate")
        : p === "channels"
          ? t("importExport.dialog.audioFormatChannels")
          : t("importExport.dialog.audioFormatQuality")
  const choiceLabel = (p: AudioFormatPart, v: number) =>
    p === "bitDepth"
      ? t("importExport.dialog.audioFormatBits", { n: number(v) })
      : p === "sampleRate"
        ? t("importExport.dialog.audioFormatKhz", { n: number(v / 1000) })
        : p === "channels"
          ? t(v === 1 ? "importExport.dialog.audioFormatMono" : "importExport.dialog.audioFormatStereo")
          : t("importExport.dialog.audioFormatKbps", { n: number(v / 1000) })

  const formatLabelId = `${baseId}-format`
  const infoId = `${baseId}-info`
  return (
    <div className="flex flex-col gap-1.5 text-xs" data-testid="export-audio-format" data-format={chosen.id}>
      <div className="flex flex-wrap items-end gap-x-2 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex h-5 items-center gap-1 text-foreground">
            <span id={formatLabelId} className="font-medium">{t("importExport.dialog.audioFormat")}</span>
            {hasNotes ? (
              <InfoToggle open={open} onToggle={toggle} label={t("importExport.dialog.audioFormatInfoLabel")} controls={infoId} testId="export-audio-format-info-toggle" />
            ) : null}
          </span>
          <Select
            value={chosen.format.container}
            onValueChange={(v) => { if (typeof v === "string") onChange(withContainer(list, chosen, v as AudioContainer)) }}
            items={containers.map((c) => ({ value: c, label: CONTAINER_NAMES[c] }))}
          >
            <SelectTrigger size="sm" className="w-[5.5rem]" aria-labelledby={formatLabelId} data-testid="export-audio-format-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {containers.map((c) => (
                <SelectItem key={c} value={c} data-testid={`export-audio-format-${c}`}>{CONTAINER_NAMES[c]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {parts.map((p) => {
          const choices = partChoices(list, chosen, p)
          const current = String(partValue(chosen.format, p))
          const labelId = `${baseId}-${p}`
          return (
            <div key={p} className="flex min-w-0 flex-col gap-1" data-testid={`export-audio-format-part-${p}`}>
              <span id={labelId} className="flex h-5 items-center text-muted-foreground">{partLabel(p)}</span>
              {/* Keyed by its choices, so a menu whose choices change under it
                  (MP3 Quality, as Channels switches) starts afresh. Otherwise
                  Base UI's Select reports a change of its own (to nothing, or
                  to the new list's first), and 96 kbit/s mono, made stereo and
                  mono again, came back as 64 in the browser. */}
              <Select
                key={choices.join(",")}
                value={current}
                onValueChange={(v) => { if (typeof v === "string") change(p, Number(v)) }}
                items={choices.map((c) => ({ value: String(c), label: choiceLabel(p, c) }))}
              >
                <SelectTrigger size="sm" className="w-auto min-w-[5.5rem]" aria-labelledby={labelId} data-testid={`export-audio-format-${p}-select`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((c) => (
                    <SelectItem key={c} value={String(c)} data-testid={`export-audio-format-${p}-${c}`}>{choiceLabel(p, c)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )
        })}
      </div>
      {chosen.format.container === "mp3" ? (
        <span className="text-muted-foreground" data-testid="export-audio-format-line">{t("importExport.dialog.audioFormatMp3Line")}</span>
      ) : null}
      {hasNotes ? (
        <InfoReveal open={open} id={infoId} testId="export-audio-format-info">
          <span className="block text-muted-foreground">
            {chosen.format.container === "mp3" ? t("importExport.dialog.audioFormatMp3Info") : chosen.notes.join(" ")}
          </span>
        </InfoReveal>
      ) : null}
    </div>
  )
}
