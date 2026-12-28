// App updates over the air (Sam, Dec 17: "Updates should come over the air through Expo"). EAS Update through
// expo-updates: test builds ask the "preview" channel, store builds "production" (app.config.js sends the channel).
//
// One rule each:
//   - The app asks on start and when it comes back to the front, at most once an hour (expo-updates' own launch check
//     is off: app.json checkAutomatically ON_ERROR_RECOVERY, so it can't download behind Data saver's back).
//   - A new version downloads by itself, unless Data saver holds downloads back now (on, and the network is metered:
//     data/dataSaver.ts). Then Home and Preferences say "Update available" and it downloads when the person taps
//     Download, or by itself at the next check once Data saver lets go. A failed download says so (Try again) and
//     is tried again at the next check.
//   - A downloaded version never restarts the app by itself: "Update ready · Restart" waits for a tap. Closing and
//     opening the app also starts it (expo-updates launches the newest downloaded version on a cold start).
// Changes to native code need a new APK (AGENTS.md); an update only reaches builds with the same runtime fingerprint.

export const CHECK_EVERY_MS = 60 * 60 * 1000

export type UpdateDeps = {
  /** False in dev builds and where expo-updates is off. */
  isEnabled: boolean
  /** Updates.checkForUpdateAsync */
  check: () => Promise<{ isAvailable: boolean }>
  /** Updates.fetchUpdateAsync */
  download: () => Promise<{ isNew: boolean }>
  /** Data saver holds downloads back now (combineDataSaver(...).holdBack). */
  holdsBack: () => boolean
  now?: () => number
}

/** Why a newer version found by a check hasn't downloaded: Data saver held it back, or the download failed. */
export type Waiting = 'held' | 'failed' | undefined

type Listener = () => void

export class UpdateChecks {
  private lastCheck: number | undefined
  private inflight: Promise<void> | undefined
  /** A newer version was found but not downloaded. */
  private waiting = false
  private why: Waiting
  private downloaded = false
  private revision = 0
  private listeners = new Set<Listener>()
  constructor(private deps: UpdateDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now()
  }
  /** For screens (useSyncExternalStore): why a found version is still waiting. */
  getWaiting = (): Waiting => this.why
  getRevision = () => this.revision
  subscribe = (l: Listener) => {
    this.listeners.add(l)
    return () => void this.listeners.delete(l)
  }
  private setWhy(why: Waiting) {
    if (why === this.why) return
    this.why = why
    this.revision++
    for (const l of [...this.listeners]) l()
  }

  /** On start and on coming to the front. Also downloads a version Data saver held back once it lets go. */
  async maybeCheck(): Promise<void> {
    if (!this.deps.isEnabled || this.inflight || this.downloaded) return
    const recent = this.lastCheck !== undefined && this.now() - this.lastCheck < CHECK_EVERY_MS
    if (recent && !(this.waiting && this.why === 'held' && !this.deps.holdsBack())) return
    try {
      await this.start(() => this.run(!recent))
    } catch {
      // offline or the server didn't answer: asked again on the next return to the front or connection
    }
  }

  /** Preferences → Check for updates: asks now. True when a newer version is downloaded or waiting; throws offline. */
  async checkNow(): Promise<boolean> {
    if (!this.deps.isEnabled) return false
    // a check already under way (on start, or back to the front) answers this one too
    if (this.inflight) await this.inflight.catch(() => undefined)
    if (!this.downloaded) await this.start(() => this.run(true))
    return this.downloaded || this.waiting
  }

  /** "Download" or "Try again" on the banner or in Preferences (asked for, so Data saver doesn't hold it back). */
  async downloadNow(): Promise<void> {
    if (!this.deps.isEnabled || this.downloaded) return
    if (this.inflight) return this.inflight
    await this.start(() => this.fetch())
  }

  private start(work: () => Promise<void>): Promise<void> {
    const p = work().finally(() => {
      this.inflight = undefined
    })
    this.inflight = p
    return p
  }

  private async run(ask: boolean) {
    if (ask) {
      // only an answered check counts toward the hour: offline, the next return to the front or connection asks again
      // (a roll-back to the built-in version says "not available" here and is left alone)
      this.waiting = (await this.deps.check()).isAvailable
      this.lastCheck = this.now()
      if (!this.waiting) this.setWhy(undefined)
    }
    if (!this.waiting) return
    if (this.deps.holdsBack()) return this.setWhy('held')
    await this.fetch()
  }

  private async fetch() {
    let isNew: boolean
    try {
      isNew = (await this.deps.download()).isNew
    } catch (e) {
      this.setWhy('failed')
      throw e
    }
    this.waiting = false
    // nothing new after all (the server's newest is already here): keep checking as usual
    this.downloaded = isNew
    this.setWhy(undefined)
  }
}
