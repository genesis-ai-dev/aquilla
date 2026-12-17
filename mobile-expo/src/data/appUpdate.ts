// App updates over the air (Sam, Dec 17: "Updates should come over the air through Expo"). EAS Update through
// expo-updates: test builds ask the "preview" channel, store builds "production" (app.config.js sends the channel).
//
// One rule each:
//   - The app asks on start and when it comes back to the front, at most once an hour (expo-updates' own launch check
//     is off: app.json checkAutomatically ON_ERROR_RECOVERY, so it can't download behind Data saver's back).
//   - A new version downloads by itself, unless Data saver holds downloads back now (on, and the network is metered:
//     data/dataSaver.ts). Then Home and Preferences say "Update available" and it downloads when the person taps
//     Download, or by itself at the next check once Data saver lets go.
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
  download: () => Promise<unknown>
  /** Data saver holds downloads back now (combineDataSaver(...).holdBack). */
  holdsBack: () => boolean
  now?: () => number
}

export class UpdateChecks {
  private lastCheck: number | undefined
  private busy = false
  /** A newer version was found but not downloaded (Data saver held it back, or the download failed). */
  private waiting = false
  private downloaded = false
  constructor(private deps: UpdateDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now()
  }

  /** On start and on coming to the front. Also downloads a version Data saver held back once it lets go. */
  async maybeCheck(): Promise<void> {
    if (!this.deps.isEnabled || this.busy || this.downloaded) return
    const recent = this.lastCheck !== undefined && this.now() - this.lastCheck < CHECK_EVERY_MS
    if (recent && !(this.waiting && !this.deps.holdsBack())) return
    try {
      await this.run(!recent)
    } catch {
      // offline or the server didn't answer: asked again on the next return to the front or connection
    }
  }

  /** Preferences → Check for updates: asks now. True when a newer version is downloaded or waiting; throws offline. */
  async checkNow(): Promise<boolean> {
    if (!this.deps.isEnabled) return false
    if (this.downloaded || this.busy) return this.downloaded || this.waiting
    await this.run(true)
    return this.downloaded || this.waiting
  }

  private async run(ask: boolean) {
    this.busy = true
    try {
      if (ask) {
        // only an answered check counts toward the hour: offline, the next return to the front or connection asks again
        this.waiting = (await this.deps.check()).isAvailable
        this.lastCheck = this.now()
      }
      if (this.waiting && !this.deps.holdsBack()) await this.fetch()
    } finally {
      this.busy = false
    }
  }

  /** "Download" on the banner or in Preferences (asked for, so Data saver doesn't hold it back). */
  async downloadNow(): Promise<void> {
    if (!this.deps.isEnabled || this.downloaded || this.busy) return
    this.busy = true
    try {
      await this.fetch()
    } finally {
      this.busy = false
    }
  }

  private async fetch() {
    await this.deps.download()
    this.waiting = false
    this.downloaded = true
  }
}
