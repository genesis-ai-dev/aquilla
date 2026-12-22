'use no memo'
// Check file: the website's "Check file" pass over the open file (data/checkFile.ts), on the phone. A list of what
// it found, one card per problem with one short line; tapping a card shows its lines, and tapping a line goes to it
// in the file (as Search does). Nothing is changed or sent: the person fixes each line themselves. Check again sits
// at the bottom, in thumb reach. Works with no connection (the project's rule switches come from the phone's last
// copy of the settings, or the website's defaults).

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useRouter } from 'expo-router'
import { Button, Card, Spinner } from 'heroui-native'
import { BookA, CaseSensitive, ChevronDown, ChevronRight, ListChecks, SpellCheck, TriangleAlert } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useBibleType } from '../components/bibleFont'
import { Icon } from '../components/Icon'
import { Hint } from '../components/rows'
import { checkFile, findingRefs, findingsOf, type CheckSettings, type Finding } from '../data/checkFile'
import { fileTitle } from '../data/types'
import { plural } from '../data/words'
import { useAdmin, useApp, useSession, useUi } from '../state/app'

const ICON = { rule: TriangleAlert, term: BookA, case: CaseSensitive, spelling: SpellCheck }

export default function CheckPage() {
  const session = useSession()
  const bible = useBibleType()
  const admin = useAdmin()
  const { ui: uiStore } = useApp()
  const [ui] = useUi()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const store = session.project
  const file = store && ui.fileId ? store.project.files[ui.fileId] : undefined
  const [found, setFound] = useState<{ findings: Finding[]; lines: number; checks: number } | undefined>(undefined)
  const [running, setRunning] = useState(false)
  const [open, setOpen] = useState<string | undefined>(undefined)
  const settings = store ? (admin.project(store.project.id).settings?.settings as CheckSettings | undefined) : undefined

  const run = async () => {
    if (!store || !file || running) return
    setRunning(true)
    try {
      const r = await checkFile(store, file.id, settings)
      setFound({ findings: findingsOf(r), lines: r.checkedCellCount, checks: r.checkedRuleCount })
    } finally {
      setRunning(false)
    }
  }
  useEffect(() => {
    if (store) void admin.load(store.project.id)
    void run()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.id])

  if (!store || !file)
    return (
      <View className="flex-1 bg-background p-4">
        <Stack.Screen options={{ headerShown: true, title: 'Check file' }} />
        <Hint>Open a file to check it.</Hint>
      </View>
    )

  const go = (lineId: string) => {
    const line = store.line(lineId)
    if (!line) return
    uiStore.set({ chapterId: line.chapterId, focus: { lineId, half: 'target' } })
    uiStore.reveal(lineId)
    setTimeout(() => {
      if (uiStore.get().focus?.lineId === lineId) uiStore.set({ focus: undefined })
    }, 2500)
    router.back()
  }

  const findings = found?.findings ?? []
  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: 'Check file' }} />
      <View className="px-4 pb-2 pt-1">
        {running && !found ? (
          <View className="flex-row items-center gap-3 py-2">
            <Spinner />
            <Text className="font-sans text-base leading-6 text-muted">{`Checking ${fileTitle(file)}…`}</Text>
          </View>
        ) : found ? (
          <Hint icon={ListChecks}>
            {findings.length
              ? `${plural(findings.length, 'thing')} to look at in ${fileTitle(file)} (${plural(found.lines, 'line')}, ${plural(found.checks, 'check')}). Nothing is changed for you.`
              : `Nothing found in ${fileTitle(file)}: ${plural(found.lines, 'line')} against ${plural(found.checks, 'check')}.`}
          </Hint>
        ) : null}
      </View>
      <LegendList
        data={findings}
        keyExtractor={(f) => f.key}
        estimatedItemSize={76}
        extraData={`${open}|${bible.sans}`}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}
        renderItem={({ item }) => {
          const isOpen = open === item.key
          return (
            <Card className="mb-2.5 gap-2">
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: isOpen }} onPress={() => setOpen(isOpen ? undefined : item.key)} className="flex-row items-center gap-3 active:opacity-70">
                <Icon icon={ICON[item.kind]} tone={item.severity === 'error' ? 'danger' : item.kind === 'rule' ? 'warning' : 'accent'} />
                <View className="min-w-0 flex-1">
                  <Text className="font-sans text-base font-medium leading-6 text-foreground" numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={isOpen ? undefined : 1}>
                    {item.sub}
                  </Text>
                </View>
                <Icon icon={isOpen ? ChevronDown : ChevronRight} size={18} />
              </Pressable>
              {isOpen
                ? findingRefs(store, item.lineIds).map((r) => (
                    <Pressable key={r.lineId} accessibilityRole="button" onPress={() => go(r.lineId)} className="min-h-11 flex-row items-center gap-3 border-t border-separator pt-2 active:opacity-70">
                      <Text className="w-20 font-sans text-sm font-semibold leading-5 text-accent" numberOfLines={1}>
                        {r.ref}
                      </Text>
                      <Text className="flex-1 font-serif-text text-sm text-foreground" style={[{ lineHeight: bible.line(20) }, bible.font(r.text)]} numberOfLines={1}>
                        {r.text || '(empty)'}
                      </Text>
                    </Pressable>
                  ))
                : null}
            </Card>
          )
        }}
      />
      <View className="border-t border-separator bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        <Button isDisabled={running} onPress={() => void run()}>
          {running ? 'Checking…' : 'Check again'}
        </Button>
      </View>
    </View>
  )
}
