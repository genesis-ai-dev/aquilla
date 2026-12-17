// Test builds update themselves (Sam, Dec 14): the test page on Sam's Mac serves latest.json beside the APK; the app
// checks it on start and when it comes back to the front (at most once an hour, or by hand), shows "Update available"
// in Preferences, and on Update downloads the APK (with progress) and hands it to Android's installer.
//
// Only in test builds: the feature needs a check URL (TEST_UPDATE_URL, set only by the phone-test patch) and a build
// whose manifest asks for REQUEST_INSTALL_PACKAGES (also only the patch). A Play Store build has neither, so nothing
// here shows. Nothing downloads without a tap, and never on mobile data while Data saver is on.

/** What the test page says about the newest build (_scratch-keep/phone-test/www/latest.json). */
export type LatestBuild = { versionCode: number; versionName: string; apk: string; sizeBytes: number; builtAt: string; notes: string }

export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'current'; checkedAt: number }
  | { kind: 'available'; latest: LatestBuild }
  | { kind: 'downloading'; latest: LatestBuild; progress: number }
  | { kind: 'ready'; latest: LatestBuild; path: string; waitingForPermission?: boolean }
  | { kind: 'failed'; latest?: LatestBuild; message: string }

export const CHECK_EVERY_MS = 60 * 60 * 1000

/** Reads latest.json; undefined when it isn't one. */
export function parseLatest(json: unknown): LatestBuild | undefined {
  if (!json || typeof json !== 'object') return undefined
  const o = json as Record<string, unknown>
  const code = Number(o.versionCode)
  if (!Number.isInteger(code) || code <= 0 || typeof o.apk !== 'string' || !/^[\w.-]+\.apk$/.test(o.apk)) return undefined
  return {
    versionCode: code,
    versionName: typeof o.versionName === 'string' ? o.versionName : String(code),
    apk: o.apk,
    sizeBytes: Number(o.sizeBytes) || 0,
    builtAt: typeof o.builtAt === 'string' ? o.builtAt : '',
    notes: typeof o.notes === 'string' ? o.notes : '',
  }
}

/** The APK sits beside latest.json. */
export function apkUrl(checkUrl: string, apk: string): string {
  return checkUrl.replace(/[^/]*$/, '') + encodeURIComponent(apk)
}

export type UpdateDeps = {
  /** The check URL; empty = no updates (not a test build). */
  url: string
  /** The build asks for REQUEST_INSTALL_PACKAGES (test builds only). */
  canSelfUpdate: () => boolean
  currentVersion: () => number
  fetchJson: (url: string) => Promise<unknown>
  download: (url: string, fileName: string) => Promise<string>
  progress: () => number
  install: (path: string) => 'installing' | 'needs-permission' | 'unavailable' | string
  /** Data saver holds downloads back now (data/dataSaver.ts holdBack). */
  holdsBack: () => boolean
  now?: () => number
  every?: (fn: () => void, ms: number) => () => void
}

type Listener = () => void

export class UpdateStore {
  private state: UpdateState = { kind: 'idle' }
  private revision = 0
  private listeners = new Set<Listener>()
  private lastCheck: number | undefined
  constructor(private deps: UpdateDeps) {}

  /** Whether this build shows the Update rows at all. */
  get isEnabled(): boolean {
    try {
      return !!this.deps.url && this.deps.canSelfUpdate()
    } catch {
      return false
    }
  }
  get = (): UpdateState => this.state
  getRevision = () => this.revision
  subscribe = (l: Listener) => {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
  /** A newer build is on the page (the dot on You and Preferences). */
  get hasUpdate(): boolean {
    const k = this.state.kind
    return k === 'available' || k === 'downloading' || k === 'ready' || (k === 'failed' && !!this.state.latest)
  }

  private set(next: UpdateState) {
    this.state = next
    this.revision++
    for (const l of [...this.listeners]) l()
  }
  private now() {
    return this.deps.now?.() ?? Date.now()
  }

  /** On start and on coming to the front: asks at most once an hour. */
  maybeCheck(): Promise<void> {
    if (!this.isEnabled || (this.lastCheck !== undefined && this.now() - this.lastCheck < CHECK_EVERY_MS)) return Promise.resolve()
    return this.check()
  }

  /** Asks the test page now ("Check for updates"). */
  async check(): Promise<void> {
    if (!this.isEnabled) return
    const k = this.state.kind
    if (k === 'checking' || k === 'downloading') return
    // a build already downloaded or waiting for "Allow from this source" stays as it is
    if (k === 'ready') return
    this.lastCheck = this.now()
    this.set({ kind: 'checking' })
    try {
      const latest = parseLatest(await this.deps.fetchJson(this.deps.url))
      if (!latest) return this.set({ kind: 'failed', message: 'The update page didn’t say which build is newest.' })
      if (latest.versionCode > this.deps.currentVersion()) this.set({ kind: 'available', latest })
      else this.set({ kind: 'current', checkedAt: this.now() })
    } catch {
      this.set({ kind: 'failed', message: 'Couldn’t reach the update page. Check your connection and try again.' })
    }
  }

  /** Update: download with progress, then install. Never on mobile data while Data saver is on. */
  async update(): Promise<void> {
    const s = this.state
    const latest = s.kind === 'available' || s.kind === 'failed' || s.kind === 'ready' ? s.latest : undefined
    if (!latest) return
    if (s.kind === 'ready') return this.install()
    if (this.deps.holdsBack()) {
      return this.set({ kind: 'failed', latest, message: 'Data saver is on and this is mobile data, so the update didn’t download. Try again on Wi-Fi, or turn Data saver off.' })
    }
    this.set({ kind: 'downloading', latest, progress: 0 })
    const stop = (this.deps.every ?? ((fn, ms) => {
      const id = setInterval(fn, ms)
      return () => clearInterval(id)
    }))(() => {
      const cur = this.state
      if (cur.kind === 'downloading') this.set({ ...cur, progress: Math.max(0, this.deps.progress()) })
    }, 250)
    try {
      const path = await this.deps.download(apkUrl(this.deps.url, latest.apk), latest.apk)
      stop()
      this.set({ kind: 'ready', latest, path })
      this.install()
    } catch {
      stop()
      this.set({ kind: 'failed', latest, message: 'The download didn’t finish. Check your connection, then try again.' })
    }
  }

  /** Hands the APK to Android. The first time Android asks to allow installs from Aquilla; then Install again. */
  install() {
    const s = this.state
    if (s.kind !== 'ready') return
    let r: string
    try {
      r = this.deps.install(s.path)
    } catch {
      r = 'failed'
    }
    if (r === 'needs-permission') this.set({ ...s, waitingForPermission: true })
    else if (r === 'installing') this.set({ ...s, waitingForPermission: false })
    else this.set({ kind: 'failed', latest: s.latest, message: 'Android’s installer didn’t open. Try again.' })
  }
}
