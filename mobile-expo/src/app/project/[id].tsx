// A project: opens the copy on the phone, or downloads its record and file list (state/session.ts openProject),
// then lists its files; each file's lines load after, one at a time, while the list is on screen. The download
// shows one plain line and a spinner instead of "0 out of 2 files" (meeting Dec 14).
// Not ported yet: the file screen, the project's menus, Keep on this phone (stage 2).

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams } from 'expo-router'
import { Button, Spinner } from 'heroui-native'
import { BookOpen, CircleAlert, WifiOff } from 'lucide-react-native'
import { useEffect } from 'react'
import { Text, View } from 'react-native'
import { Icon } from '../../components/Icon'
import { useSession } from '../../state/app'

export default function Project() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const session = useSession()
  const summary = session.projectById(id)
  useEffect(() => {
    void session.openProject(id)
  }, [session, id])
  const open = session.open
  const store = open.kind === 'open' && open.projectId === id ? session.project : undefined

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ title: summary?.name ?? store?.project.name ?? 'Project' }} />
      {store ? (
        <LegendList
          data={Object.values(store.project.files)}
          keyExtractor={(f) => f.id}
          estimatedItemSize={72}
          recycleItems
          contentContainerStyle={{ paddingVertical: 12 }}
          ListHeaderComponent={
            <Text className="px-4 pb-2 font-sans text-sm text-muted">
              {`${summary?.sourceLanguage ?? ''} → ${summary?.targetLanguage ?? ''}`}
            </Text>
          }
          renderItem={({ item }) => {
            const state = store.fileState(item.id)
            const stats = state.kind === 'ready' ? store.fileStats(item.id) : undefined
            return (
              <View className="mx-4 mb-2 flex-row items-center gap-3 rounded-2xl bg-surface px-4 py-3">
                <Icon icon={BookOpen} />
                <View className="flex-1">
                  <Text className="font-sans text-base font-medium text-foreground" numberOfLines={1}>{item.targetBook || item.book}</Text>
                  <Text className="font-sans text-sm text-muted">
                    {stats
                      ? `${item.chapterIds.length} ${item.chapterIds.length === 1 ? 'chapter' : 'chapters'} · ${stats.validatedPct}% validated`
                      : state.kind === 'failed'
                        ? state.message
                        : 'Getting its lines…'}
                  </Text>
                </View>
                {state.kind === 'loading' ? <Spinner size="sm" /> : null}
              </View>
            )
          }}
          ListEmptyComponent={<Text className="p-8 text-center font-sans text-base text-muted">This project has no files yet.</Text>}
        />
      ) : open.kind === 'failed' && open.projectId === id ? (
        <View className="flex-1 items-center justify-center gap-4 px-8">
          <Icon icon={open.isOffline ? WifiOff : CircleAlert} size={32} tone={open.isOffline ? 'muted' : 'warning'} />
          <Text className="text-center font-sans text-base text-foreground">{open.message}</Text>
          <Button variant="secondary" onPress={() => void session.openProject(id)}>Try again</Button>
        </View>
      ) : (
        <View className="flex-1 items-center justify-center gap-3">
          <Spinner />
          <Text className="font-sans text-base text-muted">{open.kind === 'downloading' && open.what ? `Opening: ${open.what}` : 'Opening the project…'}</Text>
        </View>
      )}
    </View>
  )
}
