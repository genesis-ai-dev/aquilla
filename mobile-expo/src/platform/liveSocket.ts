// The Live socket (data/live.ts) on React Native's own WebSocket (OkHttp on Android, NSURLSession on iOS).
// It has no reconnect of its own; live.ts does the reconnecting.

import type { OpenSocket } from '../data/live'

export const openSocket: OpenSocket = (url, on) => {
  const ws = new WebSocket(url)
  ws.onopen = () => on.open()
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') on.message(e.data)
  }
  ws.onerror = () => on.error(new Error('The live connection failed'))
  ws.onclose = () => on.close()
  return {
    send: (data) => {
      try {
        ws.send(data)
      } catch {
        // a failed send shows up as the socket closing
      }
    },
    close: () => ws.close(),
  }
}
