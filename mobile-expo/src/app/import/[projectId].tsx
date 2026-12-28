// Import into a project (area 9): a translation, a new source text, or recordings. Opens from the project page's +;
// `fileId` starts a translation import on step File for that file. The flow is components/import/ImportScreen.tsx.

import { Stack, useLocalSearchParams } from 'expo-router'
import { View } from 'react-native'
import { ImportScreen } from '../../components/import/ImportScreen'

export default function ImportRoute() {
  const { projectId, fileId } = useLocalSearchParams<{ projectId: string; fileId?: string }>()
  return (
    <View className="flex-1 bg-background">
      {/* The flow draws its own header: ‹ steps back through it rather than leaving */}
      <Stack.Screen options={{ headerShown: false }} />
      <ImportScreen projectId={projectId} fileId={fileId || undefined} />
    </View>
  )
}
