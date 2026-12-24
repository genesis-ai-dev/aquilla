import { useCallback, useEffect, useMemo, useState } from "react"

/**
 * Values this tab wrote onto files (a file's Delivers, its references), shown
 * (and undoable) before the project read brings them back — the film's
 * `filmWrittenRef` pattern. An entry drops once the read agrees, or once the
 * file is gone.
 *
 * Kept out of ProjectWorkspace so the workspace does not gain state
 * (structure ratchet, AQU-2654). `apply` and `agrees` must be stable
 * (module-level functions).
 */
export function useWrittenFileValues<F extends { id: string }, V>(
  readFiles: F[] | undefined,
  apply: (file: F, value: V) => F,
  agrees: (file: F, value: V) => boolean,
): { files: F[]; write: (fileId: string, value: V) => void } {
  const [written, setWritten] = useState<ReadonlyMap<string, V>>(() => new Map())
  const files = useMemo(() => {
    const files = readFiles ?? []
    if (written.size === 0) return files
    return files.map((f) => (written.has(f.id) ? apply(f, written.get(f.id) as V) : f))
  }, [readFiles, written, apply])
  useEffect(() => {
    if (written.size === 0) return
    const files = readFiles ?? []
    const stale = [...written].filter(([id, v]) => {
      const f = files.find((x) => x.id === id)
      return !f || agrees(f, v)
    })
    if (stale.length === 0) return
    setWritten((prev) => {
      const next = new Map(prev)
      for (const [id] of stale) next.delete(id)
      return next
    })
  }, [readFiles, written, agrees])
  const write = useCallback((fileId: string, value: V) => {
    setWritten((prev) => new Map(prev).set(fileId, value))
  }, [])
  return { files, write }
}
