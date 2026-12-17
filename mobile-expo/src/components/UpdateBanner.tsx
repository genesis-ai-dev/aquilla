'use no memo'
// App updates (meeting Dec 14: an Update button on Home when one is available, not only in Preferences; the old
// update screen "looks horrible"). Two ways, one look:
//   - Test builds (Dec 15): a new APK beside expo-latest.json on phone.sptc.dev, as the NitroUI test app does
//     (data/selfUpdate.ts, modules/aquilla-update): Update downloads it and hands it to Android's installer.
//   - Otherwise EAS Update through expo-updates: the phone checks on start and when asked; Update downloads the new
//     version and restarts into it. Not set up on EAS yet: with nothing published, it says "Up to date" and never
//     blocks the start. Dev builds (Metro) have no updates, so nothing shows there.

import * as Updates from 'expo-updates'
import { useSyncExternalStore } from 'react'
import { useApp } from '../state/app'
import type { UpdateState } from '../data/selfUpdate'
import { Button, Card, Spinner } from 'heroui-native'
import { Download } from 'lucide-react-native'
import { Text, View } from 'react-native'
import { Icon } from './Icon'
import { notify } from './toast'

export type AppUpdate = {
  /** False in dev builds and builds without updates. */
  isEnabled: boolean
  isAvailable: boolean
  isBusy: boolean
  /** One short line for a row ("Checking…", "Up to date", "Downloading 40%"). */
  line: string
  check: () => void
  update: () => void
}

export function useAppUpdate(): AppUpdate {
  const eas = useEasUpdate()
  const apk = useApkUpdate()
  return apk.isEnabled ? apk : eas
}

const mb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1048576))} MB`

function apkLine(s: UpdateState): string {
  switch (s.kind) {
    case 'idle':
      return 'Check for a new test build'
    case 'checking':
      return 'Checking…'
    case 'current':
      return 'Up to date'
    case 'available':
      return [s.latest.versionName, mb(s.latest.sizeBytes), s.latest.notes].filter(Boolean).join(' · ')
    case 'downloading':
      return s.progress > 0 ? `Downloading ${Math.round(s.progress * 100)}%` : 'Downloading…'
    case 'ready':
      return s.waitingForPermission ? 'Allow installs from Aquilla, then come back' : 'Downloaded. Tap Update to install'
    case 'failed':
      return s.message
  }
}

/** Test builds: the APK beside expo-latest.json (state/app.tsx creates the store). */
function useApkUpdate(): AppUpdate {
  const { updates } = useApp()
  useSyncExternalStore(updates.subscribe, updates.getRevision)
  const s = updates.get()
  return {
    isEnabled: updates.isEnabled,
    isAvailable: updates.hasUpdate,
    isBusy: s.kind === 'checking' || s.kind === 'downloading',
    line: apkLine(s),
    check: () => {
      void updates.check().then(() => {
        if (updates.get().kind === 'current') notify('You have the latest version.')
      })
    },
    update: () => void updates.update(),
  }
}

function useEasUpdate(): AppUpdate {
  const u = Updates.useUpdates()
  const isEnabled = Updates.isEnabled && !__DEV__
  const isAvailable = u.isUpdateAvailable || u.isUpdatePending
  const isBusy = u.isChecking || u.isDownloading || u.isRestarting
  const created = u.availableUpdate?.createdAt
  const line = !isEnabled
    ? 'Updates come with each new build'
    : u.isDownloading
      ? u.downloadProgress ? `Downloading ${Math.round(u.downloadProgress * 100)}%` : 'Downloading…'
      : u.isChecking
        ? 'Checking…'
        : u.isUpdatePending
          ? 'Downloaded. Restart to use it'
          : u.isUpdateAvailable
            ? created ? `New version from ${created.toLocaleDateString('en', { day: 'numeric', month: 'short' })}` : 'A new version is ready'
            : u.checkError
              ? 'Couldn’t check. Try again'
              : 'Up to date'
  const check = () => {
    if (!isEnabled) return notify('This build gets updates with each new build.')
    Updates.checkForUpdateAsync().then(
      (r) => {
        if (!r.isAvailable) notify('You have the latest version.')
      },
      () => notify('Couldn’t check for updates. Try again with a connection.'),
    )
  }
  const update = () => {
    if (!isEnabled) return
    const go = u.isUpdatePending ? Promise.resolve() : Updates.fetchUpdateAsync().then(() => undefined)
    go.then(
      () => void Updates.reloadAsync(),
      () => notify('The update didn’t download. Try again with a connection.'),
    )
  }
  return { isEnabled, isAvailable, isBusy, line, check, update }
}

/** Home's card: only while an update is available. */
export function UpdateBanner() {
  const u = useAppUpdate()
  if (!u.isEnabled || !u.isAvailable) return null
  return (
    <Card variant="secondary" className="flex-row items-center gap-3">
      <Icon icon={Download} tone="accent" />
      <View className="flex-1">
        <Card.Title className="leading-6">Update available</Card.Title>
        <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
          {u.line}
        </Text>
      </View>
      {u.isBusy ? <Spinner size="sm" /> : <Button size="sm" onPress={u.update}>Update</Button>}
    </Card>
  )
}
