// The poller and stale-import recovery both need the same live evidence.
// Share only a pending request. A past success cannot justify a later reload.
type Stamp = { sha: string; contentHash?: string }
let pending: Promise<Stamp | null> | undefined

async function readStamp(path: string, signal: AbortSignal): Promise<Stamp | null> {
  const response = await fetch(path, { cache: "no-store", redirect: "error", mode: "same-origin", signal })
  if (response.status !== 200 || response.redirected ||
      (response.url && response.url !== new URL(path, location.href).href) ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return null
  const stamp = await response.json()
  if (typeof stamp?.sha !== "string" || !/^[0-9a-f]{7,40}$/i.test(stamp.sha)) return null
  return { sha: stamp.sha, contentHash: typeof stamp.contentHash === "string" ? stamp.contentHash : undefined }
}

export function readPublishedBuild(bypassCache = false): Promise<Stamp | null> {
  if (pending) return pending
  const controller = new AbortController()
  const path = bypassCache ? `/version.json?_=${Date.now()}` : "/version.json"
  let cancel!: () => void
  const cancelled = new Promise<null>(resolve => {
    cancel = () => {
      if (pending === request) pending = undefined
      controller.abort()
      resolve(null)
    }
  })
  const timeout = setTimeout(cancel, 5_000)
  window.addEventListener("offline", cancel)
  const request: Promise<Stamp | null> = Promise.race([
    readStamp(path, controller.signal).catch(() => null), cancelled,
  ]).then(stamp => {
    clearTimeout(timeout)
    window.removeEventListener("offline", cancel)
    if (pending === request) pending = undefined
    return controller.signal.aborted ? null : stamp
  })
  pending = request
  return request
}
