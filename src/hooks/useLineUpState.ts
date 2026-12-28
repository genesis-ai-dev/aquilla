import { useCallback, useMemo, useState } from "react"

/**
 * Line up (COMEANDSEE; Sam Dec 8: any file, any reference, q248). The open
 * file lines up with ONE of its references at a time: the one a person last
 * picked (Line up on its card, or the chooser), else the first. A file with
 * an "Import Source cues" sibling (AQU-646) keeps that sibling's pairings
 * instead, so it has no paired reference.
 *
 * Holds the chooser's open state, the pick per file, and a counter bumped on
 * every pick so a pending line-up re-checks even when nothing else changed.
 */
export function useLineUpState<F extends { id: string }>(
  activeFileId: string | null | undefined,
  refersTo: readonly F[],
  hasAudioCueSibling: boolean,
) {
  const [open, setOpen] = useState(false)
  const [choice, setChoice] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [nonce, setNonce] = useState(0)
  const pairedReference = useMemo(() => {
    if (hasAudioCueSibling) return null
    const chosen = activeFileId ? choice.get(activeFileId) : undefined
    return refersTo.find((f) => f.id === chosen) ?? refersTo[0] ?? null
  }, [hasAudioCueSibling, activeFileId, choice, refersTo])
  const choose = useCallback((fileId: string, refId: string) => {
    setChoice((prev) => new Map(prev).set(fileId, refId))
    setNonce((n) => n + 1)
  }, [])
  return { open, setOpen, pairedReference, choose, nonce }
}
