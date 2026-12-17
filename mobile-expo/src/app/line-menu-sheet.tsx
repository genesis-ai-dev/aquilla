// Option R of the sheet comparison: the line ⋯ menu as a route, presented by the native stack as a formSheet with
// detents at half and full height (options in app/_layout.tsx).

import { useRouter } from 'expo-router'
import { View } from 'react-native'
import { LineMenu } from '../components/line-menu/LineMenu'

export default function LineMenuSheet() {
  const router = useRouter()
  return (
    <View className="flex-1 bg-overlay pt-3">
      <LineMenu onClose={() => router.back()} />
    </View>
  )
}
