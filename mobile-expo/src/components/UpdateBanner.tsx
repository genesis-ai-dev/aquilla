'use no memo'
// App updates over the air (meeting Dec 14: an Update button on Home when one is available, not only in Preferences;
// the old update screen "looks horrible"). EAS Update through expo-updates: the phone checks on start and when asked;
// Update downloads the new version and restarts into it. Dev builds (Metro) have no updates, so nothing shows there.

import * as Updates from 'expo-updates'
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
