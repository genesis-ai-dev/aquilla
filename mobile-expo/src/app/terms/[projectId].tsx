'use no memo'
// Terminology: the project's key terms, as the website's glossary (state/textWork.ts reads GET …/concepts and writes
// term.* events). A search at the top, one line per term (the source word, then the agreed renderings), and Add a
// term at the bottom in thumb reach. A term opens in a bottom sheet to change or remove it.
// Roles, as the server checks them: Project leads and up add and change terms; Contributors suggest one (it waits
// for a lead to check it); everyone else reads. A suggested term is marked and a lead can approve it.

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams } from 'expo-router'
import { Button, Card, Input, Label, TextField, type BottomSheetRef } from 'heroui-native'
import { BookOpen } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useBibleType } from '../../components/bibleFont'
import { Hint } from '../../components/rows'
import { ago, SearchBox, useMyRole } from '../../components/settings/parts'
import { Sheet, SheetText } from '../../components/Sheet'
import { notify } from '../../components/toast'
import { atLeast, ROLE_NAME } from '../../data/server'
import { useSession } from '../../state/app'
import { useTextWork, type Term } from '../../state/textWork'

export default function TermsPage() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>()
  const session = useSession()
  const bible = useBibleType()
  const tw = useTextWork()
  const insets = useSafeAreaInsets()
  const mine = useMyRole(projectId)
  const canEdit = atLeast(mine, 'project_lead')
  const canSuggest = atLeast(mine, 'contributor')
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<Term | 'new' | undefined>(undefined)
  const [source, setSource] = useState('')
  const [renderings, setRenderings] = useState('')
  const [notes, setNotes] = useState('')
  const sheet = useRef<BottomSheetRef>(null)

  useEffect(() => {
    void tw.loadTerms(projectId).then((err) => err && notify(err))
  }, [tw, projectId])
  useEffect(() => {
    if (editing) void sheet.current?.present()
  }, [editing])

  const all = tw.terms(projectId)
  const words = q.trim().toLowerCase()
  const shown = (all ?? []).filter((t) => !words || t.sourceTerm.toLowerCase().includes(words) || t.renderings.some((r) => r.rendering.toLowerCase().includes(words)))
  const loading = tw.loading.has(`terms:${projectId}`)
  const at = tw.readAt(`terms:${projectId}`)

  const open = (t: Term | 'new') => {
    setSource(t === 'new' ? q.trim() : t.sourceTerm)
    setRenderings(t === 'new' ? '' : t.renderings.filter((r) => r.status !== 'forbidden').map((r) => r.rendering).join(', '))
    setNotes(t === 'new' ? '' : (t.notes ?? ''))
    setEditing(t)
  }
  const close = () => void sheet.current?.dismiss()
  const save = () => {
    const list = renderings.split(/[,;\n]/)
    if (!source.trim()) return notify('Write the source term first.')
    const said = editing === 'new' ? tw.addTerm(projectId, source.trim(), list, notes.trim(), canEdit) : editing ? tw.updateTerm(projectId, editing, source.trim(), list, notes.trim()) : ''
    close()
    notify(said)
  }
  const readOnly = editing !== 'new' && !canEdit
  const why = canSuggest ? undefined : `Contributors and up suggest terms. You are ${ROLE_NAME[mine].toLowerCase()} here.`

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: 'Terminology' }} />
      <View className="gap-2 px-4 pb-2 pt-1">
        <SearchBox value={q} onChange={setQ} placeholder="Find a term" />
        {!all && loading ? <Hint>Getting the key terms…</Hint> : null}
        {!all && !loading ? <Hint>{session.canReach ? 'No key terms read yet.' : 'Offline: the key terms come when you’re back online.'}</Hint> : null}
        {all && !session.canReach && at ? <Hint>{`Offline: the terms as of ${ago(at)}.`}</Hint> : null}
        {all && all.length === 0 ? <Hint icon={BookOpen}>No key terms yet. A key term is a word that should always be translated the same way.</Hint> : null}
        {all && all.length > 0 && shown.length === 0 ? <Hint>No term matches.</Hint> : null}
      </View>
      <LegendList
        data={shown}
        keyExtractor={(t) => t.id}
        estimatedItemSize={72}
        recycleItems
        extraData={bible.sans}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" onPress={() => open(item)} className="mb-2.5 active:opacity-80">
            <Card className="gap-0.5">
              <View className="flex-row items-center gap-2">
                <Text className="min-w-0 flex-1 font-serif text-base font-semibold text-foreground" style={[{ lineHeight: bible.line(24) }, bible.font(item.sourceTerm, 'regular')]} numberOfLines={1}>
                  {item.sourceTerm}
                </Text>
                {item.status === 'draft' ? <Text className="font-sans text-sm leading-5 text-warning">Suggested</Text> : item.status === 'deprecated' ? <Text className="font-sans text-sm leading-5 text-muted">Retired</Text> : null}
              </View>
              <Text className="font-serif-text text-base text-accent" style={[{ lineHeight: bible.line(24) }, bible.font(item.renderings.map((r) => r.rendering).join(' '))]} numberOfLines={1}>
                {item.renderings.filter((r) => r.status !== 'forbidden').map((r) => r.rendering).join(', ') || 'No rendering yet'}
              </Text>
            </Card>
          </Pressable>
        )}
      />
      <View className="border-t border-separator bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        <Button onPress={() => (why ? notify(why) : open('new'))}>{canEdit || !canSuggest ? 'Add a term' : 'Suggest a term'}</Button>
      </View>

      <Sheet
        sheetRef={sheet}
        title={editing === 'new' ? (canEdit ? 'New key term' : 'Suggest a key term') : (editing?.sourceTerm ?? '')}
        sub={editing === 'new' ? (canEdit ? 'Checked in Check file from now on' : 'A project lead checks it') : editing?.status === 'draft' ? 'Suggested, not checked yet' : 'Key term'}
        onDismissed={() => setEditing(undefined)}
        footer={
          readOnly ? undefined : (
            <>
              {editing !== 'new' && editing ? (
                <Button
                  variant="secondary"
                  className="flex-1"
                  onPress={() => {
                    close()
                    notify(tw.deleteTerm(projectId, editing))
                  }}
                >
                  Remove
                </Button>
              ) : null}
              <Button className="flex-1" onPress={save}>
                Save
              </Button>
            </>
          )
        }
      >
        <TextField isDisabled={readOnly}>
          <Label>Source term</Label>
          <Input value={source} onChangeText={setSource} placeholder="e.g. covenant" autoFocus={editing === 'new'} />
        </TextField>
        <TextField isDisabled={readOnly}>
          <Label>Translated as</Label>
          <Input value={renderings} onChangeText={setRenderings} placeholder="The agreed word first; others after commas" />
        </TextField>
        <TextField isDisabled={readOnly}>
          <Label>Notes</Label>
          <Input value={notes} onChangeText={setNotes} placeholder="Optional" multiline />
        </TextField>
        {editing && editing !== 'new' && editing.status === 'draft' && canEdit ? (
          <Button
            variant="secondary"
            onPress={() => {
              close()
              notify(tw.approveTerm(projectId, editing))
            }}
          >
            Approve this suggestion
          </Button>
        ) : null}
        {readOnly ? <SheetText>{`Project leads change key terms. You are ${ROLE_NAME[mine].toLowerCase()} here.`}</SheetText> : null}
      </Sheet>
    </View>
  )
}
