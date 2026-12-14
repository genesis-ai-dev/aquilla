// The three tabs (q197: Home, Inbox, You), as native tabs: Material bottom navigation on Android, the system tab
// bar on iOS. Icons are Material Symbols (Android) and SF Symbols (iOS).

import { NativeTabs } from 'expo-router/native-tabs'
import { useThemeColor } from 'heroui-native'
import { useSession } from '../../state/app'

export default function TabsLayout() {
  const session = useSession()
  const [surface, foreground, muted, accent] = useThemeColor(['surface', 'foreground', 'muted', 'accent'])
  const unread = session.unreadCount
  return (
    <NativeTabs
      backgroundColor={surface}
      indicatorColor={accent}
      iconColor={{ default: muted, selected: foreground }}
      labelStyle={{ default: { color: muted }, selected: { color: foreground } }}
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="house" md="home" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="inbox">
        <NativeTabs.Trigger.Label>Inbox</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="tray" md="inbox" />
        {unread > 0 ? <NativeTabs.Trigger.Badge>{String(unread)}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="you">
        <NativeTabs.Trigger.Label>You</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="person.crop.circle" md="person" />
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}
