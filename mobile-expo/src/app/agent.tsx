'use no memo'
// The agent as a page of its own (from the project page and Overview): AgentView under a native header titled
// "Agent". It opens the project first when it isn't open yet. Showing a line opens the file screen at it.

import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Spinner } from 'heroui-native'
import { CircleAlert, WifiOff } from 'lucide-react-native'
import { useEffect } from 'react'
import { Text, View } from 'react-native'
import { AgentView } from '../components/agent/AgentView'
import { Icon } from '../components/Icon'
import { useSession } from '../state/app'

export default function AgentPage() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>()
  const session = useSession()
  const router = useRouter()
  const open = session.open
  const store = open.kind === 'open' && (!projectId || open.projectId === projectId) ? session.project : undefined
  useEffect(() => {
    if (projectId && !store && session.isSignedIn && open.kind !== 'failed') void session.openProject(projectId)
  }, [session, projectId, store, open.kind])

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: 'Agent' }} />
      {store ? (
        <AgentView onShowLine={() => router.push('/file' as never)} />
      ) : open.kind === 'failed' ? (
        <View className="flex-1 items-center justify-center gap-4 px-8">
          <Icon icon={open.isOffline ? WifiOff : CircleAlert} size={32} tone={open.isOffline ? 'muted' : 'warning'} />
          <Text className="text-center font-sans text-base leading-6 text-foreground">{open.message}</Text>
          {projectId ? (
            <Button variant="secondary" onPress={() => void session.openProject(projectId)}>
              Try again
            </Button>
          ) : null}
        </View>
      ) : (
        <View className="flex-1 items-center justify-center gap-3">
          <Spinner />
          <Text className="font-sans text-base leading-6 text-muted">Opening the project…</Text>
        </View>
      )}
    </View>
  )
}
