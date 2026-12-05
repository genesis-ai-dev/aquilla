/**
 * PronunciationSection — on the term detail page, how to say the source term:
 * a phonetic spelling, a recorded clip, or both.
 *
 * Voice actors meet Greek and Hebrew terms in a script and ask how to say
 * them. Someone who knows records the word here once (or uploads a clip), and
 * everyone else plays it from here or from the term popover in the editor.
 *
 * Every change hands the parent the WHOLE next pronunciation, because
 * `term.update` replaces it wholesale. The clip's bytes are stored before the
 * parent is told its name, so a failed upload changes nothing on the concept.
 */

import { useEffect, useRef, useState } from "react"
import { Mic, Square, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { useAudioRecorder } from "@/hooks/useAudioRecorder"
import { useT } from "@/lib/i18n/I18nProvider"
import {
  MAX_PHONETIC_LENGTH,
  MAX_PRONUNCIATION_AUDIO_BYTES,
  hasPronunciation,
} from "@/lib/terminology/pronunciation"
import {
  PronunciationAudioError,
  isPronunciationAudio,
  uploadPronunciationAudio,
} from "@/lib/terminology/pronunciation-audio"
import type { Concept, ConceptPronunciation } from "@/lib/terminology/types"
import { PronunciationPlayButton } from "./PronunciationPlayButton"
import { useTermAudio } from "./term-audio-context"

interface Props {
  concept: Concept
  /** May this person change it (the termbase floor: `term.update` is gated there). */
  canEdit: boolean
  /** The whole next pronunciation; `undefined` clears it. */
  onChange: (conceptId: string, pronunciation: ConceptPronunciation | undefined) => void | Promise<void>
}

type Problem = "tooLarge" | "notAudio" | "saveFailed" | "micFailed"

const PROBLEM_KEY = {
  tooLarge: "terminology.pronunciation.tooLarge",
  notAudio: "terminology.pronunciation.notAudio",
  saveFailed: "terminology.pronunciation.saveFailed",
  micFailed: "terminology.pronunciation.micFailed",
} as const

export function PronunciationSection({ concept, canEdit, onChange }: Props) {
  const t = useT()
  const access = useTermAudio()
  const current = concept.pronunciation
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<Problem | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // WAV whatever the device prefers for takes: every browser plays it, and a
  // clip of one word is small either way.
  const recorder = useAudioRecorder({ format: "wav", maxBytes: MAX_PRONUNCIATION_AUDIO_BYTES })

  const commit = (next: ConceptPronunciation) => onChange(concept.id, hasPronunciation(next) ? next : undefined)

  const saveClip = async (blob: Blob) => {
    if (!access) return
    if (!isPronunciationAudio(blob)) return setProblem("notAudio")
    if (blob.size > MAX_PRONUNCIATION_AUDIO_BYTES) return setProblem("tooLarge")
    setSaving(true)
    setProblem(null)
    try {
      const token = await access.getToken("any")
      if (!token) throw new PronunciationAudioError(401, "no token")
      const audioId = await uploadPronunciationAudio(access.projectId, blob, token)
      await commit({ ...(current?.phonetic ? { phonetic: current.phonetic } : {}), audioId })
    } catch (err) {
      setProblem(err instanceof PronunciationAudioError && err.status === 413 ? "tooLarge" : "saveFailed")
    } finally {
      setSaving(false)
    }
  }
  // The newest `saveClip`, for the effect below: it must run once per finished
  // take, not again each time the concept re-renders this section.
  const saveClipRef = useRef(saveClip)
  useEffect(() => {
    saveClipRef.current = saveClip
  })

  const recorderState = recorder.state
  const reset = recorder.reset
  useEffect(() => {
    if (recorderState.kind !== "stopped") return
    const { blob } = recorderState
    reset()
    void saveClipRef.current(blob)
  }, [recorderState, reset])

  if (!hasPronunciation(current) && !canEdit) return null

  const recording = recorderState.kind === "recording"
  const requesting = recorderState.kind === "requesting"
  const shown: Problem | null = recorderState.kind === "error" ? "micFailed" : problem
  const savePhonetic = (raw: string) => {
    const phonetic = raw.trim()
    if (phonetic === (current?.phonetic ?? "")) return
    void commit({ ...(phonetic ? { phonetic } : {}), ...(current?.audioId ? { audioId: current.audioId } : {}) })
  }

  return (
    <section className="grid gap-2" data-testid="term-pronunciation">
      <h3 className="text-xs font-medium">{t("terminology.pronunciation.heading")}</h3>
      <p className="text-xs text-muted-foreground">{t("terminology.pronunciation.hint")}</p>

      {canEdit ? (
        <Input
          // Re-made when the saved spelling changes, so a colleague's edit shows.
          key={`${concept.id}:${current?.phonetic ?? ""}`}
          aria-label={t("terminology.pronunciation.phoneticAria")}
          placeholder={t("terminology.pronunciation.phoneticPlaceholder")}
          defaultValue={current?.phonetic ?? ""}
          maxLength={MAX_PHONETIC_LENGTH}
          dir="auto"
          className="h-7 max-w-sm text-xs"
          data-testid="term-pronunciation-phonetic"
          onBlur={(e) => savePhonetic(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur()
          }}
        />
      ) : (
        current?.phonetic && (
          <p className="text-xs" dir="auto" data-testid="term-pronunciation-phonetic">
            {current.phonetic}
          </p>
        )
      )}

      <div className="flex flex-wrap items-center gap-2">
        {current?.audioId && <PronunciationPlayButton audioId={current.audioId} term={concept.sourceTerm} />}
        {canEdit && access && (
          <>
            {recording ? (
              <Button
                type="button"
                size="xs"
                variant="destructive"
                onClick={recorder.stop}
                data-testid="term-pronunciation-stop-recording"
              >
                <Square aria-hidden="true" />
                {t("terminology.pronunciation.stopRecording")}
              </Button>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving || requesting}
                onClick={() => {
                  setProblem(null)
                  void recorder.start()
                }}
                data-testid="term-pronunciation-record"
              >
                <Mic aria-hidden="true" />
                {current?.audioId ? t("terminology.pronunciation.recordAgain") : t("terminology.pronunciation.record")}
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={saving || recording || requesting}
              onClick={() => fileInput.current?.click()}
            >
              <Upload aria-hidden="true" />
              {t("terminology.pronunciation.upload")}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept="audio/*"
              className="hidden"
              data-testid="term-pronunciation-file"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ""
                if (file) void saveClip(file)
              }}
            />
            {current?.audioId && !recording && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => void commit(current.phonetic ? { phonetic: current.phonetic } : {})}
                data-testid="term-pronunciation-remove"
              >
                {t("terminology.pronunciation.remove")}
              </Button>
            )}
          </>
        )}
        {saving && (
          <span className="text-xs text-muted-foreground" role="status">
            {t("terminology.pronunciation.saving")}
          </span>
        )}
      </div>
      {shown && (
        <p role="alert" className="text-xs text-destructive">
          {t(PROBLEM_KEY[shown])}
        </p>
      )}
    </section>
  )
}
