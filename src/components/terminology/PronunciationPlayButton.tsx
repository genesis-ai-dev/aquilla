/**
 * PronunciationPlayButton — plays a concept's pronunciation clip.
 *
 * The clip is fetched on the first press, not when the button draws: the term
 * popover and the glossary would otherwise fetch audio nobody asked to hear.
 * Renders nothing without a `TermAudioContext` provider above it.
 *
 * A concept from a subscribed org termbase (AQU-2825) stores its clip under the
 * TERMBASE's project, which the listener is usually no member of. Pass that
 * project as `termbaseProjectId` and the read names it in the path while still
 * sending this project's token; the subscription licenses it server-side.
 */

import { useEffect, useRef, useState } from "react"
import { Loader2, Square, Volume2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useT } from "@/lib/i18n/I18nProvider"
import { fetchPronunciationAudio } from "@/lib/terminology/pronunciation-audio"
import { useTermAudio } from "./term-audio-context"

interface Props {
  audioId: string
  /** The term the clip says, for the button's accessible name. */
  term: string
  /** Set when the concept came from a subscribed termbase: the project that
   *  stores the clip. Omitted for this project's own concepts. */
  termbaseProjectId?: string
}

type Phase = "idle" | "loading" | "playing" | "failed"

export function PronunciationPlayButton({ audioId, term, termbaseProjectId }: Props) {
  const t = useT()
  const access = useTermAudio()
  const [phase, setPhase] = useState<Phase>("idle")
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const urlRef = useRef<string | null>(null)
  // The press this component is still answering; a later press or an unmount
  // makes an in-flight fetch's result stale.
  const pressRef = useRef(0)

  useEffect(
    () => () => {
      pressRef.current += 1
      audioRef.current?.pause()
      if (urlRef.current) URL.revokeObjectURL(urlRef.current)
    },
    [],
  )

  if (!access) return null

  const stop = () => {
    pressRef.current += 1
    audioRef.current?.pause()
    setPhase("idle")
  }

  const play = async () => {
    const press = ++pressRef.current
    try {
      if (!urlRef.current) {
        setPhase("loading")
        const token = await access.getToken("any")
        if (!token) throw new Error("no token")
        // A subscribed clip lives under the termbase; this project's token
        // still signs the read, with the subscription named alongside it.
        const subscribed = Boolean(termbaseProjectId) && termbaseProjectId !== access.projectId
        const blob = await fetchPronunciationAudio(
          subscribed ? (termbaseProjectId as string) : access.projectId,
          audioId,
          token,
          subscribed ? { subscriberProjectId: access.projectId } : undefined,
        )
        if (press !== pressRef.current) return
        urlRef.current = URL.createObjectURL(blob)
      }
      audioRef.current?.pause()
      const audio = new Audio(urlRef.current)
      audio.onended = () => {
        if (press === pressRef.current) setPhase("idle")
      }
      audioRef.current = audio
      await audio.play()
      if (press === pressRef.current) setPhase("playing")
    } catch {
      if (press === pressRef.current) setPhase("failed")
    }
  }

  const playing = phase === "playing"
  return (
    <span className="inline-flex items-center gap-1.5">
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={phase === "loading"}
        aria-label={
          playing
            ? t("terminology.pronunciation.stopAria", { term })
            : t("terminology.pronunciation.playAria", { term })
        }
        data-testid="term-pronunciation-play"
        onClick={() => (playing ? stop() : void play())}
      >
        {phase === "loading" ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : playing ? (
          <Square aria-hidden="true" />
        ) : (
          <Volume2 aria-hidden="true" />
        )}
        {playing ? t("terminology.pronunciation.stop") : t("terminology.pronunciation.play")}
      </Button>
      {phase === "failed" && (
        <span role="alert" className="text-xs text-destructive">
          {t("terminology.pronunciation.playFailed")}
        </span>
      )}
    </span>
  )
}
