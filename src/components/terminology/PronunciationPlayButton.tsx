/**
 * PronunciationPlayButton — plays a concept's pronunciation clip.
 *
 * The clip is fetched on the first press, not when the button draws: the term
 * popover and the glossary would otherwise fetch audio nobody asked to hear.
 * Renders nothing without a `TermAudioContext` provider above it.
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
}

type Phase = "idle" | "loading" | "playing" | "failed"

export function PronunciationPlayButton({ audioId, term }: Props) {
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
        const blob = await fetchPronunciationAudio(access.projectId, audioId, token)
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
