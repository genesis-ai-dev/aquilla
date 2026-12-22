'use no memo'
// Milestones on the phone (as the website's Set milestone dialog): a named run of lines, from a start line to an end
// line, that splits a book into parts people can be assigned. Read with GET …/files/:id/milestones and written with
// file.milestone.set / file.milestone.remove (state/textWork.ts). Who may set them: Project leads when the project
// says so, else Maintainers (store.can('setMilestone'), the website's own gate).
// The parts here are bodies for steps inside the file's and the line's sheets, which own the steps and the buttons:
//   - MilestoneList: the file's milestones, tap one to go to its start, Remove on each.
//   - MilestoneForm: the name, where it starts, and where it ends (a step of its own lists the lines to end at).

import { LegendList } from '@legendapp/list/react-native'
import { Button, Input, Label, TextField } from 'heroui-native'
import { Milestone as MilestoneIcon } from 'lucide-react-native'
import { useEffect } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { ProjectStore } from '../../data/store'
import { useBibleType } from '../bibleFont'
import { useSession } from '../../state/app'
import { useTextWork, type Milestone } from '../../state/textWork'
import { fileLines, lineOfCell, refOf } from '../../data/milestones'

export { saveMilestone } from '../../data/milestones'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { notify } from '../toast'

export function MilestoneList({ store, fileId, onGo }: { store: ProjectStore; fileId: string; onGo: (lineId: string) => void }) {
  const tw = useTextWork()
  const session = useSession()
  const projectId = store.project.id
  useEffect(() => {
    void tw.loadMilestones(projectId, fileId)
  }, [tw, projectId, fileId])
  const list = tw.milestones(projectId, fileId)
  const can = store.can('setMilestone')
  if (!list) return <Hint>{tw.loading.has(`milestones:${projectId}/${fileId}`) ? 'Getting milestones…' : session.canReach ? 'No milestones read yet.' : 'Offline: milestones come when you’re back online.'}</Hint>
  if (list.length === 0) return <Hint icon={MilestoneIcon}>No milestones in this file yet. A milestone is a part of the book people can be assigned.</Hint>
  return (
    <Group>
      {list.map((m: Milestone) => {
        const a = lineOfCell(store, fileId, m.startCellId)
        const b = lineOfCell(store, fileId, m.endCellId)
        return (
          <Row
            key={m.id}
            icon={MilestoneIcon}
            title={m.name}
            sub={`${a ? refOf(store, a.id) : '…'} to ${b ? refOf(store, b.id) : '…'}`}
            onPress={a ? () => onGo(a.id) : undefined}
            trailing={
              can ? (
                <Button size="sm" variant="ghost" onPress={() => notify(tw.removeMilestone(projectId, fileId, m))}>
                  Remove
                </Button>
              ) : undefined
            }
          />
        )
      })}
    </Group>
  )
}

export function MilestoneForm({ store, startId, endId, name, setName, onPickEnd }: { store: ProjectStore; startId: string; endId: string; name: string; setName: (s: string) => void; onPickEnd: () => void }) {
  return (
    <View className="gap-3">
      <TextField>
        <Label>Name</Label>
        <Input value={name} onChangeText={setName} placeholder="e.g. Week 1, Part 2" maxLength={200} autoFocus />
      </TextField>
      <Group>
        <Row icon={MilestoneIcon} title="Starts at" right={refOf(store, startId)} />
        <Row icon={MilestoneIcon} title="Ends at" right={refOf(store, endId)} next onPress={onPickEnd} />
      </Group>
    </View>
  )
}

/** The lines it can end at: the start line and every line after it in the file. Body for a sheet with scroll off. */
export function EndPicker({ store, fileId, startId, value, onPick }: { store: ProjectStore; fileId: string; startId: string; value: string; onPick: (lineId: string) => void }) {
  const bible = useBibleType()
  const all = fileLines(store, fileId)
  const from = Math.max(0, all.findIndex((l) => l.id === startId))
  const lines = all.slice(from)
  return (
    <LegendList
      data={lines}
      keyExtractor={(l) => l.id}
      estimatedItemSize={52}
      recycleItems
      extraData={`${value}|${bible.sans}`}
      initialScrollIndex={Math.max(0, lines.findIndex((l) => l.id === value))}
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}
      renderItem={({ item }) => (
        <Pressable accessibilityRole="radio" accessibilityState={{ checked: item.id === value }} onPress={() => onPick(item.id)} className="min-h-12 flex-row items-center gap-3 border-b border-separator active:opacity-70">
          <Text className={`w-24 font-sans text-sm font-semibold leading-5 ${item.id === value ? 'text-accent' : 'text-foreground'}`} numberOfLines={1}>
            {refOf(store, item.id)}
          </Text>
          <Text className="flex-1 font-serif-text text-sm text-muted" style={[{ lineHeight: bible.line(20) }, bible.font(item.target || item.source)]} numberOfLines={1}>
            {item.target || item.source}
          </Text>
          {item.id === value ? <Icon icon={MilestoneIcon} size={18} tone="accent" /> : null}
        </Pressable>
      )}
    />
  )
}

