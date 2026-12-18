// The three tabs (q197: Home, Inbox, You) on a floating island with a blurred, see-through background (q292 + q293,
// Sam Dec 17: like Linear's); the lists scroll under it. The island is components/IslandTabs.tsx.

import { IslandTabs } from '../../components/IslandTabs'
import { useSession } from '../../state/app'

export default function TabsLayout() {
  const session = useSession()
  return <IslandTabs unread={session.unreadCount} />
}
