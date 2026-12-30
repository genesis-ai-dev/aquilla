// AQU-2266: a new version's pieces as the page can hold them while they are
// being saved: any of them read back, the rest still this device's own copy.
import { selectedPieceIds, type AudioAttachmentOut } from "@/lib/sync/cell-audio-read-types"

type Attach = { audioId: string; clientTs?: number }

/**
 * The order the version plays in at every mix of read-back and own copies.
 * `states`: does the server state each card's place (`cardTs`), as an older
 * one does not? It does so only once it holds two of the pieces.
 */
export function ordersAtEveryMix(attaches: readonly Attach[], own: readonly AudioAttachmentOut[], states: boolean): string[][] {
  return Array.from({ length: 2 ** own.length }, (_, mask) => {
    const back = own.filter((_o, i) => mask & (1 << i))
    const read = back.map((o) => ({
      ...o, cardTs: states && back.length > 1 ? attaches.find((a) => a.audioId === o.audioId)!.clientTs : undefined,
    }))
    const all = [...read, ...own.filter((o) => !back.includes(o))]
    return selectedPieceIds(Object.fromEntries(all.map((a) => [a.audioId, a])), own[0].audioId)
  })
}
