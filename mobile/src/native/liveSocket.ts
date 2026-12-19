// The Live socket (data/live.ts) on NitroUI's WebSocket (nitro-networking): URLSession on iOS, libwebsockets with
// mbedTLS on Android. It has no reconnect of its own and no close code; live.ts does the reconnecting.

import { WebSocket } from 'nitro-networking'
import type { OpenSocket } from '../data/live'

export const openNitroSocket: OpenSocket = (url, on) => {
  const ws = new WebSocket(url)
  const subs = [
    ws.addOnOpenedListener(() => on.open()),
    ws.addOnMessageReceivedListener((data) => {
      if (typeof data === 'string') on.message(data)
    }),
    ws.addOnErrorListener((e) => on.error(e)),
    ws.addOnClosedListener(() => {
      for (const s of subs) s.remove()
      on.close()
    }),
  ]
  return {
    send: (data) => {
      ws.send(data).catch(() => {
        // a failed send shows up as the socket closing
      })
    },
    close: () => ws.close(),
  }
}
