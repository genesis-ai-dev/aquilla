// The server Sign in starts on. Preferences → Server (admin accounts only) signs out and sets this, so the Sign in
// page opens on the chosen server; otherwise Sign in starts on the server last signed in to, or Aquilla dev.

import { SERVERS, type ServerChoice } from './session'

let next: ServerChoice['id'] | undefined

export function setNextServer(id: ServerChoice['id']) {
  next = id
}

/** The server Sign in shows first (taken once). */
export function takeNextServer(fallback: ServerChoice['id']): ServerChoice {
  const id = next ?? fallback
  next = undefined
  return SERVERS.find((s) => s.id === id) ?? SERVERS[0]!
}

/** Which of SERVERS a session is on ('sample' or the identity base URL). */
export function serverIdOf(server: string | undefined): ServerChoice['id'] | undefined {
  if (!server) return undefined
  if (server === 'sample') return 'sample'
  return SERVERS.find((s) => s.identity === server)?.id
}
