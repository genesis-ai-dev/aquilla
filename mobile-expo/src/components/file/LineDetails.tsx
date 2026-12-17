'use no memo'
// A line's Details step (the website's cell expansion): its health, the issues the website's checks find on it,
// and its back-translation. Health and issues are worked out on the phone (no connection needed); the
// back-translation is read from the server. Writing a back-translation, and the Bible context tab, stay on a
// computer for now.

import { Spinner } from 'heroui-native'
import { CheckCheck, Languages, TriangleAlert } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { lineIssues, type CheckSettings, type Finding } from '../../data/checkFile'
import { backTranslation, type BackTranslation } from '../../data/details'
import type { ProjectStore } from '../../data/store'
import { lineState, type Line } from '../../data/types'
import { useAdmin, useSession } from '../../state/app'
import { cellIdOf } from '../../state/textWork'
import { Icon } from '../Icon'
import { Group, GroupLabel, Hint, Row } from '../rows'

export function healthWords(line: Line): string {
  const s = lineState(line)
  return s === 'validated' ? '100%: checked by a person.' : s === 'translated' ? '60%: translated, not checked yet.' : s === 'ai' ? '40%: an AI draft no one has checked.' : '0%: not translated yet.'
}

export function LineDetails({ store, line }: { store: ProjectStore; line: Line }) {
  const session = useSession()
  const admin = useAdmin()
  const settings = admin.project(store.project.id).settings?.settings as CheckSettings | undefined
  const [issues, setIssues] = useState<Finding[] | undefined>(undefined)
  const [bt, setBt] = useState<{ id: string; v?: BackTranslation | null; error?: string }>({ id: '' })
  const fileId = store.chapter(line.chapterId).fileId

  useEffect(() => {
    let live = true
    setIssues(undefined)
    void lineIssues(store, line.id, settings).then((f) => live && setIssues(f))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.id, line.target, line.source])
  useEffect(() => {
    let live = true
    setBt({ id: line.id })
    if (line.backTranslation) return setBt({ id: line.id, v: { text: line.backTranslation, stale: false } })
    if (!session.canReach) return setBt({ id: line.id, error: 'The back-translation comes when you’re back online.' })
    backTranslation(session.server, store.project.id, fileId, cellIdOf(line.id), line.history[0]?.id).then(
      (v) => live && setBt({ id: line.id, v }),
      () => live && setBt({ id: line.id, error: 'The back-translation didn’t come.' }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.id, session.canReach])

  return (
    <View className="gap-1">
      <GroupLabel>Health</GroupLabel>
      <Group>
        <Row icon={CheckCheck} title={healthWords(line)} />
      </Group>
      <GroupLabel>Issues</GroupLabel>
      {!issues ? <Spinner size="sm" /> : issues.length === 0 ? <Hint>None found by the checks.</Hint> : (
        <Group>
          {issues.map((f) => (
            <Row key={f.key} icon={TriangleAlert} title={f.title} sub={f.sub.replace(/^1 line · /, '')} />
          ))}
        </Group>
      )}
      <GroupLabel>Back-translation</GroupLabel>
      {bt.error ? <Hint>{bt.error}</Hint> : bt.v === undefined ? <Spinner size="sm" /> : bt.v === null ? <Hint>None yet. Back-translations are made on a computer for now.</Hint> : (
        <View className="flex-row gap-3 rounded-2xl bg-surface px-4 py-3 shadow-surface">
          <Icon icon={Languages} tone="accent" />
          <View className="flex-1 gap-1">
            <Text className="font-sans text-base leading-6 text-foreground">{bt.v.text}</Text>
            {bt.v.stale ? <Text className="font-sans text-sm leading-5 text-warning">The translation changed since this was made.</Text> : null}
          </View>
        </View>
      )}
      <Hint>The Bible context for a line opens on a computer for now.</Hint>
    </View>
  )
}
