// TrainVoicePanel — the "Train voice" tab of NewVoiceModal: build a custom voice
// from the organization's own recordings of a real person (an actor, a narrator).
// Pick recordings, confirm the speaker's consent on the organization's behalf,
// start training (~45 min on the voice forge). The cast gets the voice at once,
// marked "Training" until it is ready for Change voice.
//
// Opened from a line's take ("Train a voice from this recording", AQU-2291),
// that take arrives as the first recording through `seedRecording`.
//
// Consent is the organization's responsibility and the panel says so plainly:
// nothing starts until the maintainer ticks the statement, and the worker keeps
// that confirmation as an audit record.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { FileAudio, Upload, X } from "lucide-react"
import { useT } from "@/lib/i18n/I18nProvider"
import { useFormat } from "@/lib/i18n/format"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import { probeDurationMsSafe } from "@/lib/import"
import {
  CUSTOM_VOICE_MAX_CLIP_BYTES,
  CUSTOM_VOICE_MAX_CLIPS,
  CUSTOM_VOICE_MAX_MINUTES,
  CUSTOM_VOICE_MIN_MINUTES,
  CUSTOM_VOICE_RECOMMENDED_MINUTES,
  startCustomVoiceTraining,
  voiceFromCustomTraining,
} from "@/lib/audio/custom-voice"
import { audioSyncTokenFetcherForSession } from "@/lib/audio/sync-token-fetcher"
import { splitWav } from "@/lib/audio/wav-split"
import { VoiceConsentBox } from "@/components/voice/VoiceConsentBox"
import type { Voice } from "@/lib/parsers/types"
import type { FrontierSession } from "@/lib/frontier/types"

interface Recording {
  file: File
  /** null while probing, or when the browser can't decode it. */
  seconds: number | null
  /**
   * What goes up for this recording: the file itself, or, for a WAV over the
   * per-upload cap, the pieces it was cut into. Null when it is over the cap
   * and can't be cut (a compressed file).
   */
  uploads: File[] | null
}

const MB = 1024 * 1024
const CUSTOM_VOICE_MAX_TOTAL_MB = (CUSTOM_VOICE_MAX_CLIPS * CUSTOM_VOICE_MAX_CLIP_BYTES) / MB

export interface TrainVoicePanelProps {
  /** The draft voice: its id, color and (user-typed) name become the cast voice. */
  draft: Pick<Voice, "id" | "name" | "color">
  /** Editing an existing trained voice: only the name can change. */
  editing?: boolean
  onNameChange: (name: string) => void
  projectId?: string
  fileId?: string | null
  session?: FrontierSession | null
  onStarted: (voice: Voice) => void
  /** Loads a recording to start the list with (a line's take). Called once. */
  seedRecording?: () => Promise<File>
}

const fmt = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`

export function TrainVoicePanel(props: TrainVoicePanelProps) {
  const t = useT()
  const nameField = (
    <Field>
      <FieldLabel htmlFor="voice-name">{t("audio.train.speakerNameLabel")}</FieldLabel>
      <Input
        id="voice-name"
        value={props.draft.name}
        onChange={(e) => props.onNameChange(e.target.value)}
        className="h-10"
        placeholder={t("audio.train.speakerNamePlaceholder")}
        aria-label={t("audio.newVoice.nameAriaLabel")}
      />
    </Field>
  )
  if (props.editing) return nameField
  return <TrainVoiceForm {...props} nameField={nameField} />
}

function TrainVoiceForm({
  draft, projectId, fileId, session, onStarted, seedRecording, nameField,
}: TrainVoicePanelProps & { nameField: ReactNode }) {
  const t = useT()
  const format = useFormat()
  const [recordings, setRecordings] = useState<Recording[]>([])
  const [consent, setConsent] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const addFiles = useCallback((files: ArrayLike<File> | null) => {
    if (!files) return
    const added = Array.from(files).slice(0, CUSTOM_VOICE_MAX_CLIPS)
    setRecordings((cur) => [
      ...cur,
      ...added.map((file) => ({ file, seconds: null, uploads: file.size > CUSTOM_VOICE_MAX_CLIP_BYTES ? null : [file] })),
    ].slice(0, CUSTOM_VOICE_MAX_CLIPS))
    const settle = (file: File, patch: Partial<Recording>) =>
      setRecordings((cur) => cur.map((r) => (r.file === file ? { ...r, ...patch } : r)))
    for (const file of added) {
      if (file.size > CUSTOM_VOICE_MAX_CLIP_BYTES) {
        // Uncompressed audio passes the cap long before the minimum length: a
        // WAV goes up in pieces, and its header gives the length without a decode.
        void splitWav(file, CUSTOM_VOICE_MAX_CLIP_BYTES)
          .catch(() => null)
          .then((split) => settle(file, split ? { seconds: split.seconds, uploads: split.parts } : { seconds: 0 }))
        continue
      }
      void probeDurationMsSafe(file).then((ms) => settle(file, { seconds: ms == null ? 0 : ms / 1000 }))
    }
  }, [])

  // The seeded take loads once per mount (the modal remounts per seed). No
  // cancel on cleanup: under StrictMode the ref keeps the re-run from loading
  // again, so the first run is the only one that can deliver the file.
  const [seeding, setSeeding] = useState(Boolean(seedRecording))
  const seededRef = useRef(false)
  useEffect(() => {
    if (!seedRecording || seededRef.current) return
    seededRef.current = true
    seedRecording()
      .then((file) => addFiles([file]))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setSeeding(false))
  }, [seedRecording, addFiles])

  const totalSeconds = recordings.reduce((sum, r) => sum + (r.seconds ?? 0), 0)
  const minutes = totalSeconds / 60
  const probing = seeding || recordings.some((r) => r.seconds == null)
  // Over the per-upload cap and not a WAV that could be cut into pieces.
  const oversized = recordings.filter((r) => r.seconds != null && r.uploads == null)
  const uploads = recordings.flatMap((r) => r.uploads ?? [])
  const tooManyUploads = uploads.length > CUSTOM_VOICE_MAX_CLIPS
  const enough = minutes >= CUSTOM_VOICE_MIN_MINUTES
  const tooMuch = minutes > CUSTOM_VOICE_MAX_MINUTES
  const name = draft.name.trim()
  const canStart = Boolean(name) && enough && !tooMuch && !tooManyUploads && !probing && oversized.length === 0 && consent
    && progress == null && Boolean(projectId && fileId && session)

  const start = useCallback(async () => {
    if (!canStart || !projectId || !fileId || !session) return
    setError(null)
    setProgress({ done: 0, total: uploads.length })
    try {
      const started = await startCustomVoiceTraining({
        projectId,
        fileId,
        speakerName: name,
        recordings: uploads,
        consentConfirmed: consent,
        getSyncToken: audioSyncTokenFetcherForSession(session),
        onProgress: (done, total) => setProgress({ done, total }),
      })
      onStarted(voiceFromCustomTraining(started, {
        id: draft.id, name, color: draft.color, attestedByUsername: session.username ?? "",
      }))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setProgress(null)
    }
  }, [canStart, projectId, fileId, session, uploads, name, consent, onStarted, draft.id, draft.color])

  const meterPct = Math.min(100, (minutes / CUSTOM_VOICE_RECOMMENDED_MINUTES) * 100)
  const [dragging, setDragging] = useState(false)

  return (
    <div className="space-y-4">
      {nameField}
      <p className="text-xs text-muted-foreground">{t("audio.train.intro")}</p>

      <div className="space-y-2">
        <label
          className={cn(
            "flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-dashed px-4 py-5 text-center transition-colors",
            "hover:border-foreground/30 hover:bg-accent/30",
            dragging && "border-primary bg-primary/5",
          )}
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files) }}
        >
          <span className="mb-1 grid size-9 place-items-center rounded-full bg-muted">
            <Upload className="size-4" />
          </span>
          <span className="text-sm font-medium">{t("audio.train.addRecordings")}</span>
          <span className="text-[11px] text-muted-foreground">{t("audio.train.recordingTips")}</span>
          <input
            type="file"
            accept="audio/*,video/*"
            multiple
            className="sr-only"
            aria-label={t("audio.train.addRecordingsAriaLabel")}
            onChange={(e) => { addFiles(e.target.files); e.target.value = "" }}
          />
        </label>

        {recordings.length > 0 && (
          <ul className="max-h-32 divide-y overflow-y-auto rounded-lg border">
            {recordings.map((r, i) => (
              <li key={`${r.file.name}-${i}`} className="flex items-center gap-2 px-2.5 py-1 text-xs">
                <FileAudio className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{r.file.name}</span>
                {r.seconds != null && r.uploads == null ? (
                  <span className="text-destructive">{t("audio.train.fileTooLargeUseWav", { mb: CUSTOM_VOICE_MAX_CLIP_BYTES / MB })}</span>
                ) : (
                  <span className="tabular-nums text-muted-foreground">{r.seconds == null ? "…" : fmt(r.seconds)}</span>
                )}
                <Button
                  type="button" variant="ghost" size="icon" className="size-6"
                  aria-label={t("audio.train.removeRecordingAriaLabel", { name: r.file.name })}
                  disabled={progress != null}
                  onClick={() => setRecordings((cur) => cur.filter((x) => x !== r))}
                >
                  <X className="size-3" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        {recordings.length > 0 && (
          <div className="space-y-1">
            <div className="flex items-baseline justify-between text-[11px]">
              <span className={cn("tabular-nums font-medium", tooMuch || tooManyUploads ? "text-destructive" : enough ? "text-foreground" : "text-amber-600 dark:text-amber-400")}>
                {t("audio.train.audioMeter", { minutes: format.number(minutes, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
              </span>
              <span className="text-muted-foreground">
                {tooMuch
                  ? t("audio.train.tooMuchAudio", { max: CUSTOM_VOICE_MAX_MINUTES })
                  : tooManyUploads
                    ? t("audio.train.tooMuchData", { mb: CUSTOM_VOICE_MAX_TOTAL_MB, max: CUSTOM_VOICE_MAX_MINUTES })
                  : enough
                    ? t("audio.train.recommendedHint", { recommended: CUSTOM_VOICE_RECOMMENDED_MINUTES })
                    : t("audio.train.minimumHint", { min: CUSTOM_VOICE_MIN_MINUTES })}
              </span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-muted">
              <div
                className={cn("h-full rounded-full transition-[width] duration-500", enough ? "bg-primary" : "bg-amber-500")}
                style={{ width: `${meterPct}%` }}
              />
            </div>
          </div>
        )}
      </div>

      <VoiceConsentBox id="train-voice-consent" checked={consent} onCheckedChange={setConsent} />

      {error && <p className="select-text break-words text-xs text-destructive" role="alert">{error}</p>}

      <Button type="button" className="w-full" disabled={!canStart} onClick={() => void start()}>
        {progress ? <Spinner className="size-3" /> : null}
        {progress
          ? t("audio.train.uploading", { done: progress.done, total: progress.total })
          : t("audio.train.start")}
      </Button>
    </div>
  )
}
