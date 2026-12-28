'use no memo'
// "Someone else changed this" (sync lane, Dec 14): my change to a line lost to someone else's that landed first. The
// line shows theirs; my words are kept here and in Edit history. Two actions, never cleared on its own:
// Use mine (sends my words on top; for validation, validates the new words) and Keep theirs.

import { Button } from 'heroui-native'
import { Users } from 'lucide-react-native'
import { Text, View } from 'react-native'
import { useProject } from '../../state/app'
import { Icon } from '../Icon'
import { report } from '../toast'

export function ConflictNote({ lineId, onResolved, compact }: { lineId: string; onResolved?: () => void; compact?: boolean }) {
  const store = useProject()
  const line = store.line(lineId)
  const c = line?.conflict
  if (!line || !c) return null
  const who = store.person(c.by)?.name ?? c.by
  const isText = c.kind === 'text'
  return (
    <View className="gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2.5">
      <View className="flex-row items-start gap-2">
        <Icon icon={Users} size={16} tone="warning" />
        <View className="min-w-0 flex-1 gap-1">
          <Text className="font-sans text-sm font-medium leading-5 text-foreground">
            {isText ? `${who} changed this line before your edit arrived` : `${who} changed the words you validated`}
          </Text>
          {isText && !compact ? (
            <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={3}>
              {`Yours: ${c.mine || '(empty)'}`}
            </Text>
          ) : null}
        </View>
      </View>
      <View className="flex-row gap-2">
        <Button
          size="sm"
          variant="secondary"
          className="flex-1"
          onPress={() => {
            report(store.useMyVersion(lineId), isText ? 'Your words are back on the line.' : 'Validated the new words.')
            onResolved?.()
          }}
        >
          {isText ? 'Use mine' : 'Validate new words'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          className="flex-1"
          onPress={() => {
            store.dismissConflict(lineId)
            onResolved?.()
          }}
        >
          Keep theirs
        </Button>
      </View>
    </View>
  )
}
