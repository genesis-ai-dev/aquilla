// Inbox: notices (mentions, replies, assignments, validations), newest first. A plain list for now; its menus,
// filters and "open where it points" come with the screens port (stage 2).

import { LegendList } from '@legendapp/list/react-native'
import { Text, View } from 'react-native'
import { TabPage } from '../../components/Screen'
import { useSession } from '../../state/app'

export default function Inbox() {
  const session = useSession()
  const notices = [...session.notices].sort((a, b) => b.at - a.at)
  return (
    <TabPage title="Inbox">
      <LegendList
        data={notices}
        keyExtractor={(n) => n.id}
        estimatedItemSize={64}
        recycleItems
        refreshing={session.isRefreshing}
        onRefresh={() => void session.refresh()}
        renderItem={({ item }) => (
          <View className="mx-4 mb-2 rounded-2xl bg-surface px-4 py-3">
            <Text className={`font-sans text-base text-foreground ${item.read ? '' : 'font-semibold'}`}>{item.text}</Text>
            {item.sub ? <Text className="mt-0.5 font-sans text-sm text-muted" numberOfLines={2}>{item.sub}</Text> : null}
          </View>
        )}
        ListEmptyComponent={<Text className="p-8 text-center font-sans text-base text-muted">Nothing new. Mentions, replies and assignments show here.</Text>}
      />
    </TabPage>
  )
}
