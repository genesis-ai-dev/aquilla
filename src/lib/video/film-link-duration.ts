// A linked film's length, for the Line up chooser ("805 lines · same film,
// 42:06") when the film has not played here yet. (COMEANDSEE batch 2, D15)
//
// An HLS stream (The Chosen's master.m3u8) says its length in its playlists:
// the master names its renditions, a rendition lists its segments with their
// durations (#EXTINF). Two small text reads, no video decoded. A plain video
// link is asked for its metadata only. Anything else (a YouTube page), or a
// read that fails (offline, a server that refuses), is "unknown": the length is
// then left off, and nothing else waits on it.

import { isHlsSource } from "@/lib/video/hls-levels"

/** A media playlist's length: the sum of its segments' #EXTINF durations.
 *  Null for a master playlist or a text with no segments. */
export function mediaPlaylistSec(text: string): number | null {
  let total = 0
  let segments = 0
  for (const line of text.split(/\r?\n/)) {
    const m = /^#EXTINF:\s*([0-9.]+)/.exec(line.trim())
    if (m) {
      total += Number(m[1])
      segments++
    }
  }
  return segments > 0 && Number.isFinite(total) ? total : null
}

/** A master playlist's first rendition, resolved against the master's address.
 *  Null when the text is not a master playlist. */
export function firstRendition(text: string, masterUrl: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim())
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.startsWith("#EXT-X-STREAM-INF")) continue
    const uri = lines.slice(i + 1).find((l) => l && !l.startsWith("#"))
    if (!uri) return null
    try {
      return new URL(uri, masterUrl).toString()
    } catch {
      return null
    }
  }
  return null
}

type Fetch = (url: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "text">>

/** The film's length in seconds, or null when it can't be read. */
export async function filmLinkDurationSec(
  url: string,
  deps: { fetch?: Fetch; signal?: AbortSignal; videoMetadataSec?: (url: string) => Promise<number | null> } = {},
): Promise<number | null> {
  const get = deps.fetch ?? ((u: string, init?: RequestInit) => fetch(u, init))
  try {
    if (isHlsSource(url)) {
      const master = await get(url, { signal: deps.signal })
      if (!master.ok) return null
      const text = await master.text()
      const own = mediaPlaylistSec(text)
      if (own != null) return own
      const rendition = firstRendition(text, url)
      if (!rendition) return null
      const media = await get(rendition, { signal: deps.signal })
      return media.ok ? mediaPlaylistSec(await media.text()) : null
    }
    return deps.videoMetadataSec ? await deps.videoMetadataSec(url) : await videoMetadataSec(url, deps.signal)
  } catch {
    return null
  }
}

/** A plain video link's length from its metadata; null on any failure or
 *  after 15 s. */
function videoMetadataSec(url: string, signal?: AbortSignal): Promise<number | null> {
  if (typeof document === "undefined") return Promise.resolve(null)
  return new Promise((resolve) => {
    const video = document.createElement("video")
    let done = false
    const finish = (sec: number | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      video.removeAttribute("src")
      video.load()
      resolve(sec)
    }
    const timer = setTimeout(() => finish(null), 15_000)
    signal?.addEventListener("abort", () => finish(null))
    video.preload = "metadata"
    video.muted = true
    video.onloadedmetadata = () => finish(Number.isFinite(video.duration) ? video.duration : null)
    video.onerror = () => finish(null)
    video.src = url
  })
}
