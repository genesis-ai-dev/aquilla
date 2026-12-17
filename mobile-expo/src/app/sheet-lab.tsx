// Stage 1's open question (meeting Dec 14): which bottom sheet looks and feels most native. The same line ⋯ menu
// (components/line-menu) in three sheets:
//   A. Expo UI's BottomSheet (@expo/ui/community/bottom-sheet): Material 3 ModalBottomSheet in Jetpack Compose on
//      Android, a SwiftUI sheet on iOS.
//   B. HeroUI Native's BottomSheet: TrueSheet (@lodev09/react-native-true-sheet), Material BottomSheetDialog on
//      Android, UISheetPresentationController on iOS.
//   R. An Expo Router route presented as a native formSheet (react-native-screens), the "modal presentation" both
//      options pair with.

import ExpoBottomSheet from '@expo/ui/community/bottom-sheet'
import { useRouter } from 'expo-router'
import { BottomSheet, Button, Card, type BottomSheetRef } from 'heroui-native'
import { useRef } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { LineMenu } from '../components/line-menu/LineMenu'
import { useThemeColor } from 'heroui-native'

export default function SheetLab() {
  const router = useRouter()
  const a = useRef<React.ComponentRef<typeof ExpoBottomSheet>>(null)
  const b = useRef<BottomSheetRef>(null)
  const bScroll = useRef<React.ComponentRef<typeof ScrollView>>(null)
  const overlay = useThemeColor('overlay')
  return (
    <View className="flex-1 bg-background">
      <ScrollView contentContainerClassName="gap-4 p-4">
        <Text className="font-sans text-sm text-muted">The same line ⋯ menu in three sheets. Open each, drag it up, scroll inside, tap Label for the nested steps, then close.</Text>
        <Choice letter="A" title="Expo UI bottom sheet" sub="@expo/ui · Material 3 ModalBottomSheet (Compose) / SwiftUI sheet" onPress={() => a.current?.snapToIndex(0)} />
        <Choice letter="B" title="HeroUI Native bottom sheet" sub="heroui-native · TrueSheet: BottomSheetDialog / UISheetPresentationController" onPress={() => b.current?.present()} />
        <Choice letter="R" title="Expo Router formSheet" sub="A route with presentation: 'formSheet' and detents" onPress={() => router.push('/line-menu-sheet')} />
      </ScrollView>

      <ExpoBottomSheet ref={a} index={-1} snapPoints={['50%', '100%']} enablePanDownToClose enableDynamicSizing={false} backgroundStyle={{ backgroundColor: overlay }}>
        <LineMenu onClose={() => a.current?.close()} />
      </ExpoBottomSheet>

      <BottomSheet ref={b} detents={[0.5, 1]} scrollableRef={bScroll} style={{ flex: 1 }}>
        <BottomSheet.Content className="flex-1 px-0 pt-2">
          <LineMenu onClose={() => void b.current?.dismiss()} scrollRef={bScroll} />
        </BottomSheet.Content>
      </BottomSheet>
    </View>
  )
}

function Choice({ letter, title, sub, onPress }: { letter: string; title: string; sub: string; onPress: () => void }) {
  return (
    <Card className="gap-3">
      <View className="flex-row items-center gap-3">
        <View className="h-9 w-9 items-center justify-center rounded-full bg-accent">
          <Text className="font-sans text-base font-semibold text-accent-foreground">{letter}</Text>
        </View>
        <View className="flex-1">
          <Card.Title>{title}</Card.Title>
          <Card.Description>{sub}</Card.Description>
        </View>
      </View>
      <Button variant="secondary" onPress={onPress}>{`Open ${letter}`}</Button>
    </Card>
  )
}
