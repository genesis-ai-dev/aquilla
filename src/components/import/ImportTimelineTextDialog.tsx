import { useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Dialog, DialogBody, DialogContent, DialogDescription,
  DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useT } from "@/lib/i18n/I18nProvider"
import { prepareImportFile } from "@/lib/import"
import type { PreparedImportFile } from "@/lib/import/import-service"
import { detectFileType } from "@/lib/parsers/types"
import type { MediaTextSource } from "@/lib/import/media-cues"
import { MediaImportPreviewDialog } from "./MediaImportPreviewDialog"
import { FramesAsHundredthsNotice, useFramesAsHundredths } from "./FramesAsHundredthsNotice"
import { errorText } from "@/lib/errors/user-error"

/** AQU-1566: what "Add captions as rows" hands back. The captions become the
 *  file's own rows. */
export interface CaptionRowsConfirmation {
  source: MediaTextSource
  signal: AbortSignal
}
/** Sam, Dec 11: what "Add captions as a reference" hands back. The caption
 *  file as today's import of one file would bring it in (`prepared`), with the
 *  reviewed captions in place of the parsed ones, ready for `importFile`. */
export interface CaptionReferenceConfirmation {
  file: File
  prepared: PreparedImportFile
  signal: AbortSignal
}
interface CommonProps {
  projectId: string
  mediaName: string
  durationMs?: number
  /** The linked film the captions are for. AQU-2197: its frame rate is the
   *  one to read frame numbers written as hundredths at. */
  filmUrl?: string | null
  onCancel(): void
}
type Props = CommonProps & ({
  /** AQU-1566 (option b): a linked video with no rows takes these captions as
   *  its own rows. */
  mode: "rows"
  onConfirm(input: CaptionRowsConfirmation): Promise<void>
} | {
  /** Sam, Dec 11 (Attach captions retired): the captions come in as their own
   *  file and are linked to this one as a reference. */
  mode: "reference"
  onConfirm(input: CaptionReferenceConfirmation): Promise<void>
})

/** Pick a caption file, review its wording and timing, then confirm. A failed
 * save keeps all reviewed edits. */
export function ImportTimelineTextDialog(props: Props) {
  const { projectId, mediaName, durationMs, filmUrl, onCancel } = props
  const rows = props.mode === "rows"
  const t = useT()
  const [picked, setPicked] = useState<{ file: File; prepared: PreparedImportFile; source: MediaTextSource }>()
  const fileSource = picked?.source
  // AQU-2197: the same frames-as-hundredths check, notice and conversion as
  // every other VTT import. The review and the save see the chosen times.
  const frames = useFramesAsHundredths(fileSource?.cues, { filmUrl })
  const source = useMemo<MediaTextSource | undefined>(
    () => (fileSource && frames.cues !== fileSource.cues ? { ...fileSource, cues: [...frames.cues] } : fileSource),
    [fileSource, frames.cues],
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  const cancel = () => { controller.current?.abort(); onCancel() }

  async function read(file: File) {
    const format = detectFileType(file.name)
    if (format !== "srt" && format !== "vtt" && format !== "sbv") {
      setError(t("importExport.captionTrack.invalidFile"))
      return
    }
    controller.current?.abort()
    const pending = new AbortController()
    controller.current = pending
    setBusy(true)
    setError(undefined)
    try {
      const prepared = await prepareImportFile(file, { projectId, signal: pending.signal })
      const bytes = prepared.results[0]?.rawBytes ?? await file.arrayBuffer()
      if (pending.signal.aborted) return
      // A caption file is one result; anything else is not a caption file.
      if (!rows && prepared.results.length !== 1) {
        setError(t("importExport.captionTrack.invalidFile"))
        return
      }
      setPicked({ file, prepared, source: { cues: prepared.results.flatMap(result => result.strings),
        artifact: { name: file.name, format, bytes } } })
    } catch (cause) {
      if (!pending.signal.aborted) setError(errorText(cause))
    } finally {
      if (!pending.signal.aborted) setBusy(false)
    }
  }

  async function confirm(reviewed: MediaTextSource | undefined) {
    if (!reviewed || !picked || busy) return
    const pending = new AbortController()
    controller.current = pending
    setBusy(true)
    setError(undefined)
    try {
      if (props.mode === "rows") await props.onConfirm({ source: reviewed, signal: pending.signal })
      else await props.onConfirm({
        file: picked.file,
        // Today's import of that one file, with the captions as reviewed.
        prepared: { ...picked.prepared, results: picked.prepared.results.map(result => ({
          ...result, strings: [...reviewed.cues],
        })) },
        signal: pending.signal,
      })
      if (!pending.signal.aborted) onCancel()
    } catch (cause) {
      if (!pending.signal.aborted) {
        setError(errorText(cause, t(rows ? "importExport.captionTrack.rowsFailed" : "importExport.captionReference.failed")))
      }
    } finally {
      if (!pending.signal.aborted) setBusy(false)
    }
  }

  const title = rows ? t("importExport.captionTrack.title", { name: mediaName })
    : t("importExport.captionReference.title", { name: mediaName })
  const description = rows ? t("importExport.captionTrack.rowsDescription")
    : t("importExport.captionReference.description", { name: mediaName })
  if (!source) return <Dialog open onOpenChange={open => { if (!open) cancel() }}>
    <DialogContent>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <DialogBody><FieldGroup>
        <Field><FieldLabel htmlFor="timeline-caption-file">{t("importExport.captionTrack.file")}</FieldLabel>
          <Input id="timeline-caption-file" type="file" accept=".vtt,.srt,.sbv" disabled={busy}
            onChange={event => { const file = event.target.files?.[0]; if (file) void read(file) }} />
        </Field>
        {busy && <p role="status">{t("common.loading")}</p>}
        {error && <FieldError>{error}</FieldError>}
      </FieldGroup></DialogBody>
      <DialogFooter><Button variant="outline" onClick={cancel}>{t("common.cancel")}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
  return <MediaImportPreviewDialog mediaName={mediaName}
    sources={[{ id: "captions", label: source.artifact?.name ?? picked?.file.name ?? "", source }]}
    durationMs={durationMs} allowAutomatic={false} title={title} description={description}
    confirmLabel={t(rows ? "importExport.captionTrack.addAsRows" : "importExport.captionReference.add")}
    canConfirm busy={busy} onConfirm={reviewed => void confirm(reviewed)} onCancel={cancel}>
    {frames.state && <FramesAsHundredthsNotice state={frames.state} onChange={frames.setPick} />}
    {error && <FieldError>{error}</FieldError>}
  </MediaImportPreviewDialog>
}
