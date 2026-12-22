import { useEffect, useState } from "react"
import { useVideoDurationSec } from "@/lib/timeline/video-duration"
import { filmLinkDurationSec } from "@/lib/video/film-link-duration"

/**
 * A film's length in seconds: known when the film has played here; otherwise
 * read once from its stream's playlists (http(s) links only). Unknown
 * (offline, an uploaded film not yet played) is null. Pass null to read
 * nothing.
 */
export function useFilmLengthSec(url: string | null): number | null {
  const knownSec = useVideoDurationSec(url)
  const [readSec, setReadSec] = useState<{ url: string; sec: number } | null>(null)
  useEffect(() => {
    if (!url || knownSec != null || !/^https?:/i.test(url)) return
    const abort = new AbortController()
    void filmLinkDurationSec(url, { signal: abort.signal }).then((sec) => {
      if (!abort.signal.aborted && sec != null) setReadSec({ url, sec })
    })
    return () => abort.abort()
  }, [url, knownSec])
  return knownSec ?? (readSec && readSec.url === url ? readSec.sec : null)
}
