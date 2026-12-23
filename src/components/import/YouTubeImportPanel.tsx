import { useContext, useEffect, useId, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useT } from "@/lib/i18n/I18nProvider"
import { createMediaFileCommit, measureByDecodingMs, probeMediaDurationMs,
  type EmitParsedFileResult, type ImportContext } from "@/lib/import"
import { MAX_AUDIO_OBJECT_BYTES } from "@/lib/audio/upload"
import { mediaFileTooLargeMessage } from "@/lib/audio/media-limit"
import { embeddedCaptionsUnread, mayCarryEmbeddedCaptions, prepareEmbeddedSubtitleSources } from "@/lib/import/embedded-subtitle-sources"
import { type MediaTextSourceOption } from "@/lib/import/media-cues"
import { MediaImportPreviewDialog } from "./MediaImportPreviewDialog"
import { RecordingImportChoiceDialog } from "./RecordingImportChoiceDialog"
import { localTranscribeChoice, TranscribeChoiceContext, type TranscribeChoiceInfo } from "./recording-choice-context"
import { FramesAsHundredthsNotice, useFramesAsHundredths } from "./FramesAsHundredthsNotice"
import { decodeImportText } from "@/lib/import/ai-recipe"
import { createYouTubeCaptionCommit } from "@/lib/import/youtube-caption-commit"
import { prepareYouTubeCaptionImport,
  prepareYouTubePictureImport,
  type PreparedYouTubeCaptionImport, type PreparedYouTubePictureImport } from "@/lib/import/youtube-captions"
import { assertSourceUploadByteLength } from "@/lib/sync/source-upload"
import { detectFileType, isMediaFileType, type FileReference } from "@/lib/parsers/types"
import { LocalizedError } from "@/lib/errors/localized-error"
import { errorText } from "@/lib/errors/user-error"

export function YouTubeImportPanel({ ctx, onImported, mediaDisabledReason = null }: {
  ctx: ImportContext
  onImported: (refs: FileReference[]) => void | Promise<void>
  /** AQU-2682: set when the original audio or video may not be imported: it
   *  is stored as the file's source audio, which needs access to every
   *  language (the reason is shown and the media is refused before it is
   *  read or uploaded), or the answer is not in yet. Same as Upload files. */
  mediaDisabledReason?: string | null
}) {
  const t = useT()
  const id = useId()
  const [url, setUrl] = useState("")
  const [name, setName] = useState("")
  const [source, setSource] = useState<"picture" | "captions" | "media">("picture")
  const [file, setFile] = useState<File | null>(null)
  const [media, setMedia] = useState<File | null>(null)
  const [mediaReview, setMediaReview] = useState<{
    file: File
    fileType: "audio" | "video"
    videoUrl: string
    sources: MediaTextSourceOption[]
    durationMs?: number
    /** AQU-2426: with no captions to use, the last step asks whole or transcribed. */
    choice?: TranscribeChoiceInfo
  } | null>(null)
  const prepareTranscribeChoice = useContext(TranscribeChoiceContext)
  const [preview, setPreview] = useState<PreparedYouTubeCaptionImport | PreparedYouTubePictureImport | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const commit = useRef<(() => Promise<EmitParsedFileResult>) | null>(null)
  /** The caption preview `commit` was built from: a retry reuses it, a changed
   *  frame-rate choice rebuilds it (AQU-2197). */
  const commitFor = useRef<unknown>(null)
  // AQU-2197: a caption export gets the same frames-as-hundredths check,
  // notice and conversion as every other VTT import; the table and the import
  // both use the chosen times.
  const frames = useFramesAsHundredths(source === "captions" ? preview?.strings : undefined)
  const shown = useMemo(
    () => (preview && frames.finding && frames.cues !== preview.strings ? { ...preview, strings: [...frames.cues] } : preview),
    [preview, frames.finding, frames.cues],
  )
  const controller = useRef(new AbortController())
  useEffect(() => {
    const active = new AbortController()
    controller.current = active
    return () => active.abort()
  }, [])

  const reset = () => {
    setPreview(null)
    setError(null)
    commit.current = null
    commitFor.current = null
  }
  const read = async () => {
    if (busy || (source === "captions" && !file)) return
    const active = controller.current
    setBusy(true)
    reset()
    try {
      if (source === "media") {
        if (mediaDisabledReason) throw new LocalizedError(mediaDisabledReason)
        if (!media) throw new Error("Choose your original audio or video.")
        const fileType = detectFileType(media.name)
        if (!fileType || !isMediaFileType(fileType)) {
          throw new Error("Choose a supported audio or video file.")
        }
        // AQU-1853: multipart upload handles anything over the single-request cap.
        if (media.size === 0) throw new LocalizedError(t("importExport.errors.emptyFile", { fileName: media.name }))
        if (media.size > MAX_AUDIO_OBJECT_BYTES) throw new LocalizedError(mediaFileTooLargeMessage(media.name))
        const prepared = prepareYouTubePictureImport({ url, name: media.name })
        // AQU-2344 (review, Nov 9): Upload files' own guard. Looking for
        // captions holds the whole file in memory, so a film over the source
        // ceiling is not read for them; the last step says it wasn't checked.
        const sources = mayCarryEmbeddedCaptions(media.name) && !embeddedCaptionsUnread(media)
          ? prepareEmbeddedSubtitleSources(await media.arrayBuffer()).map((option, index) => ({
            ...option, label: t(option.language
              ? "importExport.mediaPreview.embeddedLanguage" : "importExport.mediaPreview.embedded", {
              number: index + 1, language: option.language ?? "",
            }),
          })) : []
        // AQU-2426 (review, Nov 9): a browser recording's length is not in
        // its header; measured by decoding, as the import itself does.
        const durationMs = await probeMediaDurationMs(media).catch(() => measureByDecodingMs(media)).catch(() => undefined)
        const choice = sources.length > 0 ? undefined : prepareTranscribeChoice
          ? await prepareTranscribeChoice([durationMs]).catch(() => localTranscribeChoice(ctx.author, [durationMs]))
          : localTranscribeChoice(ctx.author, [durationMs])
        active.signal.throwIfAborted()
        setMediaReview({ file: media, fileType: fileType as "audio" | "video",
          videoUrl: prepared.videoUrl, sources, durationMs, ...(choice ? { choice } : {}) })
        return
      }
      let prepared: PreparedYouTubeCaptionImport | PreparedYouTubePictureImport
      if (source === "captions" && file) {
        assertSourceUploadByteLength(file.size)
        const bytes = await file.arrayBuffer()
        active.signal.throwIfAborted()
        prepared = prepareYouTubeCaptionImport({
          url, captionName: file.name,
          captionText: decodeImportText(bytes, file.name), rawBytes: bytes,
        })
      } else {
        prepared = prepareYouTubePictureImport({ url, name })
      }
      active.signal.throwIfAborted()
      // Caption commits are built at publish time, from the times the person
      // chose (AQU-2197); a picture-only link has no times to choose.
      if (prepared.strings.length === 0) commit.current = createYouTubeCaptionCommit(prepared, {
        ...ctx, signal: ctx.signal
          ? AbortSignal.any([ctx.signal, active.signal]) : active.signal,
      })
      setPreview(prepared)
    } catch (cause) {
      if (!active.signal.aborted) {
        setError(errorText(cause))
      }
    } finally {
      if (!active.signal.aborted) setBusy(false)
    }
  }
  const publish = async () => {
    const active = controller.current
    if (source === "captions" && shown && shown.strings.length > 0 && commitFor.current !== shown) {
      commit.current = createYouTubeCaptionCommit(shown, {
        ...ctx, signal: ctx.signal ? AbortSignal.any([ctx.signal, active.signal]) : active.signal,
      })
      commitFor.current = shown
    }
    if (!commit.current || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await commit.current()
      active.signal.throwIfAborted()
      await onImported([result.ref])
    } catch (cause) {
      if (!active.signal.aborted) {
        setError(errorText(cause))
      }
    } finally {
      if (!active.signal.aborted) setBusy(false)
    }
  }
  return (
    <>
    {mediaReview && (() => {
      const importWith = (mediaTextSource: MediaTextSourceOption["source"] | undefined, mediaMode?: "whole" | "transcribe") => {
        // The answer may have changed while the preview was open.
        if (mediaDisabledReason) {
          setMediaReview(null)
          setError(mediaDisabledReason)
          return
        }
        const active = controller.current
        const mediaCommit = createMediaFileCommit(mediaReview.file, mediaReview.fileType, {
          ...ctx, mediaPictureUrl: mediaReview.videoUrl, mediaTextSource,
          ...(mediaMode ? { mediaMode } : {}),
          signal: ctx.signal ? AbortSignal.any([ctx.signal, active.signal]) : active.signal,
        })
        commit.current = async () => ({ ref: await mediaCommit(), speakerPairs: [] })
        setPreview(prepareYouTubePictureImport({ url: mediaReview.videoUrl, name: mediaReview.file.name }))
        setMediaReview(null)
        void publish()
      }
      // AQU-2426: no captions to use — whole, or transcribed, chosen here; with
      // captions there is no question and "Transcribe audio" is gone.
      return mediaReview.choice ? <RecordingImportChoiceDialog
        files={[{ name: mediaReview.file.name, sizeBytes: mediaReview.file.size, durationMs: mediaReview.durationMs, isVideo: mediaReview.fileType === "video",
          captionsNotRead: embeddedCaptionsUnread(mediaReview.file) }]}
        block={mediaReview.choice.block} cost={mediaReview.choice.cost}
        languageTag={mediaReview.choice.languageTag} credits={mediaReview.choice.credits} busy={busy}
        onCancel={() => setMediaReview(null)}
        onWhole={() => importWith(undefined, "whole")}
        onTranscribe={() => importWith(undefined, "transcribe")} /> : <MediaImportPreviewDialog
        mediaName={mediaReview.file.name} sources={mediaReview.sources}
        durationMs={mediaReview.durationMs} busy={busy} allowAutomatic={false}
        frameCheck={{ filmFile: mediaReview.file }}
        confirmLabel={t("importExport.youtube.importMedia")}
        onCancel={() => setMediaReview(null)} onConfirm={mediaTextSource => importWith(mediaTextSource)} />
    })()}
    <div className="space-y-4" aria-busy={busy}>
      <p className="text-sm text-muted-foreground">
        {t("importExport.youtube.description")}
      </p>
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">{t("importExport.youtube.aboutCaptions")}</summary>
        <p className="mt-2">{t("importExport.youtube.captionHint")}</p>
      </details>
      <fieldset disabled={busy} className="space-y-2">
        <legend className="font-medium">{t("importExport.youtube.source")}</legend>
        {(["picture", "captions", "media"] as const).map(value => <label
          key={value} className="flex items-center gap-2">
          <input type="radio" name={`${id}-source`} value={value}
            checked={source === value} onChange={() => { setSource(value); reset() }} />
          {t(value === "picture" ? "importExport.youtube.pictureOnly"
            : value === "captions" ? "importExport.youtube.captionExport"
              : "importExport.youtube.originalMedia")}
        </label>)}
      </fieldset>
      {source === "picture" && <div className="space-y-2">
        <label htmlFor={`${id}-name`}>{t("importExport.youtube.name")}</label>
        <Input id={`${id}-name`} value={name} disabled={busy}
          onChange={event => { setName(event.target.value); reset() }} />
        <p className="text-sm text-muted-foreground">{t("importExport.youtube.pictureHint")}</p>
      </div>}
      <div className="space-y-2">
        <label htmlFor={`${id}-url`}>{t("importExport.youtube.link")}</label>
        <Input id={`${id}-url`} type="url" value={url} disabled={busy}
          onChange={event => { setUrl(event.target.value); reset() }} />
      </div>
      {source === "captions" && <div className="space-y-2">
        <label htmlFor={`${id}-captions`}>{t("importExport.youtube.captions")}</label>
        <Input id={`${id}-captions`} type="file" accept=".vtt,.srt,.sbv"
          disabled={busy} onChange={event => {
            setFile(event.target.files?.[0] ?? null)
            reset()
          }} />
      </div>}
      {source === "media" && <div className="space-y-2">
        <label htmlFor={`${id}-media`}>{t("importExport.youtube.media")}</label>
        <Input id={`${id}-media`} type="file" accept="audio/*,video/*,.m4a"
          disabled={busy} onChange={event => {
            setMedia(event.target.files?.[0] ?? null)
            reset()
          }} />
        <p className="text-sm text-muted-foreground">{t("importExport.youtube.mediaHint")}</p>
        {mediaDisabledReason && <p data-testid="youtube-media-disabled" className="text-sm text-muted-foreground">
          {mediaDisabledReason}
        </p>}
      </div>}
      <Button onClick={() => void read()} disabled={busy || !url.trim()
        || (source === "captions" ? !file : source === "media" ? !media : !name.trim())}>
        {t(source === "captions" ? "importExport.youtube.preview" : "importExport.youtube.previewImport")}
      </Button>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {shown && <>
        {frames.state && <FramesAsHundredthsNotice state={frames.state} onChange={frames.setPick} />}
        {/* Import map X-D-silent-cue-drop: Upload files' own notice, for the
            same file read through this door. */}
        {"droppedCues" in shown && shown.droppedCues > 0 && (
          <p data-testid="youtube-captions-unreadable" className="text-sm text-amber-700 dark:text-amber-400">
            {t("importExport.notices.subtitleCuesUnreadable", { count: shown.droppedCues })}
          </p>
        )}
        {shown.strings.length === 0 ? <p className="font-medium">{shown.name}</p>
          : <div className="max-h-72 overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <caption className="p-2 text-start font-medium">{shown.name}</caption>
            <thead><tr>
              <th className="p-2 text-start">{t("importExport.youtube.time")}</th>
              <th className="p-2 text-start">{t("importExport.youtube.text")}</th>
            </tr></thead>
            <tbody>{shown.strings.map((cue, index) => <tr key={index}>
              <td className="whitespace-nowrap p-2 tabular-nums">
                {/* AQU-2498 (review, Nov 9): left to right in every language;
                    in a right-to-left cell the end came first. */}
                <span dir="ltr">{cue.start!.toFixed(3)}–{cue.end!.toFixed(3)}</span>
              </td>
              <td className="whitespace-pre-wrap p-2">{cue.original}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        <Button onClick={() => void publish()} disabled={busy}>
          {t(source === "captions" ? "importExport.youtube.import"
            : source === "media" ? "importExport.youtube.importMedia" : "importExport.youtube.linkVideo")}
        </Button>
      </>}
    </div>
    </>
  )
}
