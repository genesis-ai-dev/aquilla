'use no memo'
// App updates over the air through EAS Update (Dec 17; data/appUpdate.ts has the rules). Home shows a small banner
// only when there is something to do: "Update ready · Restart" once a new version has downloaded, or "Update
// available · Download" while Data saver holds it back on mobile data ("Try again" when a download failed); a
// download going ahead by itself shows nothing. Preferences → Updates shows the same, and
// otherwise which version is running. Dev builds (Metro) have no updates, so nothing shows there.

import * as Updates from 'expo-updates'
import { useSyncExternalStore } from 'react'
import { useApp } from '../state/app'
import { Button, Card, Spinner } from 'heroui-native'
import { Download, RefreshCw } from 'lucide-react-native'
import { View } from 'react-native'
import { Icon } from './Icon'
import { notify } from './toast'

export type AppUpdate = {
  /** False in dev builds and builds without updates. */
  isEnabled: boolean
  /** A newer version is downloaded (Restart) or waiting to download (Download). */
  isAvailable: boolean
  isReady: boolean
  isBusy: boolean
  /** "Update ready", "Update available" or "Check for updates". */
  title: string
  /** One short line ("Downloading 40%", "Up to date · 17 Dec, 14:05"). */
  line: string
  /** The button's word: Restart, Download or Try again. */
  action: string
  check: () => void
  update: () => void
}

const when = (d: Date) => d.toLocaleString('en', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })

/** Which version is running: the one built into the APK, or an update (its time and the start of its id). */
function running(u: Updates.UseUpdatesReturnType): string {
  const c = u.currentlyRunning
  if (c.isEmbeddedLaunch || !c.updateId) return 'built in'
  return [c.createdAt ? when(c.createdAt) : '', c.updateId.slice(0, 8)].filter(Boolean).join(' · ')
}

export function useAppUpdate(): AppUpdate {
  const { updates } = useApp()
  const u = Updates.useUpdates()
  const waiting = useSyncExternalStore(updates.subscribe, updates.getWaiting)
  const isEnabled = Updates.isEnabled && !__DEV__
  const isReady = u.isUpdatePending
  // a download going ahead by itself stays quiet; the banner shows once it's ready, or when it needs a tap
  const isAvailable = isReady || (u.isUpdateAvailable && !!waiting)
  const isBusy = u.isChecking || u.isDownloading || u.isRestarting
  const title = isReady ? 'Update ready' : isAvailable ? 'Update available' : 'Check for updates'
  const line = !isEnabled
    ? 'Updates come with each new build'
    : u.isDownloading
      ? u.downloadProgress ? `Downloading ${Math.round(u.downloadProgress * 100)}%` : 'Downloading…'
      : u.isChecking
        ? 'Checking…'
        : isReady
          ? 'Restart to use the new version'
          : isAvailable && waiting === 'failed'
            ? 'Couldn’t download. Tap to try again'
            : isAvailable
              ? 'Data saver is on: tap to download it'
              : u.checkError
                ? 'Couldn’t check. Try again'
                : u.lastCheckForUpdateTimeSinceRestart
                  ? `Up to date · ${running(u)}`
                  : `Running ${running(u)}`
  const check = () => {
    if (!isEnabled) return notify('This build gets updates with each new build.')
    updates.checkNow().then(
      (found) => {
        if (!found) notify('You have the latest version.')
      },
      () => notify('Couldn’t check for updates. Try again with a connection.'),
    )
  }
  const update = () => {
    if (!isEnabled || isBusy) return
    if (isReady) return void Updates.reloadAsync().catch(() => notify('Couldn’t restart. Close and open the app to use the new version.'))
    updates.downloadNow().catch(() => notify('The update didn’t download. Try again with a connection.'))
  }
  const action = isReady ? 'Restart' : waiting === 'failed' ? 'Try again' : 'Download'
  return { isEnabled, isAvailable, isReady, isBusy, title, line, action, check, update }
}

/** Home's banner: only while a new version is ready or waiting to download. */
export function UpdateBanner() {
  const u = useAppUpdate()
  if (!u.isEnabled || !u.isAvailable) return null
  return (
    <Card variant="secondary" className="flex-row items-center gap-3 py-2.5">
      <Icon icon={u.isReady ? RefreshCw : Download} tone="accent" />
      <View className="flex-1">
        <Card.Title className="leading-6">{u.title}</Card.Title>
      </View>
      {u.isBusy ? <Spinner size="sm" /> : <Button size="sm" variant="secondary" onPress={u.update}>{u.action}</Button>}
    </Card>
  )
}
