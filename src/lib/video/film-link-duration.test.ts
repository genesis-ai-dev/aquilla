// COMEANDSEE batch 2 (D15): a linked film's length from its HLS playlists.
import { describe, expect, it } from "vitest"
import { filmLinkDurationSec, firstRendition, mediaPlaylistSec } from "./film-link-duration"

const MASTER = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n360p/index.m3u8\n"
const MEDIA = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\na.ts\n#EXTINF:6.0,\nb.ts\n#EXTINF:2.5,\nc.ts\n#EXT-X-ENDLIST\n"

describe("film-link-duration", () => {
  it("sums a media playlist's segments", () => {
    expect(mediaPlaylistSec(MEDIA)).toBe(14.5)
    expect(mediaPlaylistSec(MASTER)).toBeNull()
  })

  it("finds the first rendition against the master's address", () => {
    expect(firstRendition(MASTER, "https://cdn.example.org/v/abc/master.m3u8")).toBe("https://cdn.example.org/v/abc/360p/index.m3u8")
  })

  it("reads master then rendition; a failure is unknown", async () => {
    const pages: Record<string, string> = {
      "https://cdn.example.org/v/abc/master.m3u8": MASTER,
      "https://cdn.example.org/v/abc/360p/index.m3u8": MEDIA,
    }
    const fetch = async (u: string) => ({ ok: u in pages, text: async () => pages[u] ?? "" })
    expect(await filmLinkDurationSec("https://cdn.example.org/v/abc/master.m3u8", { fetch })).toBe(14.5)
    expect(await filmLinkDurationSec("https://cdn.example.org/v/zzz/master.m3u8", { fetch })).toBeNull()
    const offline = async () => { throw new Error("offline") }
    expect(await filmLinkDurationSec("https://cdn.example.org/v/abc/master.m3u8", { fetch: offline })).toBeNull()
  })
})
