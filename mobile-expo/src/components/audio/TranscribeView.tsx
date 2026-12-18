'use no memo'
// Transcribe (the file screen's fourth mode; the website's TranscribeEditor): what each line's recording says, one
// card per line that has a take playing. Words heard by the server's speech recognition land ON THE TAKE; the
// translation never changes by itself (a line with no translation yet offers "Use as the translation", which a person
// taps). A transcript a person wrote is replaced only after asking; an approved take keeps its words.
// "Transcribe all" sits at the bottom in thumb reach; it needs a connection and says so.

import { useBibleType } from '../bibleFont'
import { LegendList } from '@legendapp/list/react-native'
import { Button, Dialog, Input, TextField, type BottomSheetRef } from 'heroui-native'
import { AudioLines, Captions, CheckCheck, Pause, Pencil, Play, RefreshCw, Type } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { lineRef, type Line } from '../../data/types'
import type { Take } from '../../data/audio'
import { player, usePlayback } from '../../platform/audio'
import { useAudio, useProject } from '../../state/app'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { Sheet, StepSheets, useSteps } from '../Sheet'
import { notify, report } from '../toast'

type Item = { line: Line; take: Take }

function statusOf(take: Take): string {
  if (take.approvals.length > 0 && take.transcript) return 'Approved take: its words stay'
  const t = take.transcript
  if (!t) return take.approvals.length > 0 ? 'Approved take, not transcribed' : 'Not transcribed yet'
  if (t.byPerson) return 'Words written by a person'
  if (t.cleanedUp) return 'Cleaned up by AI'
  return 'Heard by the speech recognition'
}

export function TranscribeView({ chapterId }: { chapterId: string }) {
  const bible = useBibleType()
  const insets = useSafeAreaInsets()
  const store = useProject()
  const audio = useAudio()
  const sheet = useRef<BottomSheetRef>(null)
  const [open, setOpen] = useState<string | undefined>()
  // Edit opens as a sheet on top of the recording's menu (q301)
  const steps = useSteps<'menu' | 'edit'>('menu')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<{ done: number; total: number; line?: string } | undefined>()
  const [ask, setAsk] = useState<{ takeId: string; lineText: string } | undefined>()
  const [why, setWhy] = useState<string | undefined>()
  const chapter = store.chapter(chapterId)
  const items: Item[] = store
    .chapterLines(chapterId)
    .filter((l) => l.kind === 'verse')
    .flatMap((line) => {
      const take = audio.playing(line.id)
      return take ? [{ line, take }] : []
    })
  const noTake = store.chapterLines(chapterId).filter((l) => l.kind === 'verse' && !audio.playing(l.id)).length
  const waiting = items.filter((x) => !x.take.transcript && x.take.approvals.length === 0)
  const offline = !audio.status.online
  const can = audio.canRecord ? undefined : 'Transcribing is for Contributors and up.'

  const runOne = async (takeId: string, lineText: string, replacingPerson = false) => {
    const r = await audio.transcribe(takeId, lineText, { replacingPerson })
    return r
  }
  const transcribeAll = async () => {
    setBusy({ done: 0, total: waiting.length })
    let failed: string | undefined
    let done = 0
    for (const [i, x] of waiting.entries()) {
      setBusy({ done: i, total: waiting.length, line: lineRef(chapter, x.line) })
      const r = await runOne(x.take.id, x.line.target)
      if (!r.ok) {
        failed = r.reason
        if (/connection|sign in|allowance/i.test(r.reason)) break
      } else done++
    }
    setBusy(undefined)
    notify(failed ? `Transcribed ${done} of ${waiting.length}. ${failed}` : `Transcribed ${done} ${done === 1 ? 'line' : 'lines'}. The translation didn’t change.`)
  }

  const openItem = (x: Item) => {
    setOpen(x.take.id)
    steps.reset('menu')
    setWhy(undefined)
    void sheet.current?.present()
  }
  const current = items.find((x) => x.take.id === open)

  return (
    <View className="flex-1">
      <LegendList
        data={items}
        keyExtractor={(x) => x.take.id}
        estimatedItemSize={120}
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 16, gap: 8 }}
        ListHeaderComponent={
          <View className="pb-2">
            <Hint icon={Captions}>{noTake > 0 ? `What each recording says. ${noTake} ${noTake === 1 ? 'line has' : 'lines have'} no recording yet.` : 'What each recording says. The words stay on the take.'}</Hint>
          </View>
        }
        ListEmptyComponent={<Hint icon={AudioLines}>No line in this chapter has a recording yet. Record one, then transcribe it here.</Hint>}
        renderItem={({ item }) => <Card item={item} chapterTitle={lineRef(chapter, item.line)} onPress={() => openItem(item)} />}
      />
      <View className="gap-2 border-t border-separator bg-background px-3 pt-2" style={{ paddingBottom: insets.bottom + 8 }}>
        {busy ? <Text className="font-sans text-sm leading-5 text-muted">{`Transcribing ${busy.line ?? ''} · ${busy.done + 1} of ${busy.total}…`}</Text> : null}
        <Button
          isDisabled={!!busy || waiting.length === 0 || offline || !!can}
          onPress={() => void transcribeAll()}
        >
          <Icon icon={Captions} tone={!!busy || waiting.length === 0 || offline || can ? 'muted' : 'accent-foreground'} />
          <Button.Label>{can ? can : offline ? 'Transcribing needs a connection' : waiting.length === 0 ? 'Every recording is transcribed' : `Transcribe all · ${waiting.length}`}</Button.Label>
        </Button>
      </View>

      <StepSheets
        steps={steps}
        sheetRef={sheet}
        render={(step, ref) => (
      <Sheet
        sheetRef={ref}
        title={current ? `Recording of ${lineRef(chapter, current.line)}` : 'Recording'}
        sub={current ? `${current.take.name} · ${statusOf(current.take)}` : undefined}
        detents={['auto', 1]}
        footer={
          current && step === 'edit' ? (
            <Button
              className="flex-1"
              isDisabled={!draft.trim() || draft.trim() === current.take.transcript?.words}
              onPress={() =>
                void audio.saveTranscript(current.take.id, draft).then((r) => {
                  if (!r.ok) return setWhy(r.reason)
                  steps.back()
                  notify('Transcript saved as yours.')
                })
              }
            >
              Save
            </Button>
          ) : undefined
        }
      >
        {current ? (
          step === 'menu' ? (
            <ItemMenu
              item={current}
              why={why}
              offline={offline}
              can={can}
              onEdit={() => {
                setDraft(current.take.transcript?.words ?? '')
                setWhy(undefined)
                steps.go('edit')
              }}
              onTranscribe={() => {
                if (current.take.transcript?.byPerson) return setAsk({ takeId: current.take.id, lineText: current.line.target })
                setBusy({ done: 0, total: 1, line: lineRef(chapter, current.line) })
                void runOne(current.take.id, current.line.target).then((r) => {
                  setBusy(undefined)
                  if (!r.ok) setWhy(r.reason)
                  else notify('Transcribed. The translation didn’t change.')
                })
              }}
              onUse={() => {
                const words = current.take.transcript?.words ?? ''
                void sheet.current?.dismiss()
                report(store.editTarget(current.line.id, words), `${lineRef(chapter, current.line)} now has these words. Check them, then validate.`, () => store.undo())
              }}
            />
          ) : (
            <>
              <TextField>
                <Input value={draft} onChangeText={setDraft} multiline autoFocus className="min-h-24 font-serif-text text-base" style={[{ lineHeight: bible.line(24) }, bible.font(draft)]} />
              </TextField>
              {why ? <Text className="font-sans text-sm leading-5 text-danger">{why}</Text> : null}
              <Hint>Saved as yours: a later Transcribe asks before it replaces your words.</Hint>
            </>
          )
        ) : null}
      </Sheet>
        )}
      />

      <Dialog isOpen={!!ask} onOpenChange={(v) => !v && setAsk(undefined)}>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content>
            <Dialog.Title>Replace a person’s words?</Dialog.Title>
            <Dialog.Description>Someone wrote this transcript by hand. Transcribing again replaces it with what the speech recognition hears.</Dialog.Description>
            <View className="mt-4 flex-row justify-end gap-2">
              <Button variant="secondary" onPress={() => setAsk(undefined)}>
                Keep their words
              </Button>
              <Button
                variant="danger"
                onPress={() => {
                  const a = ask!
                  setAsk(undefined)
                  setBusy({ done: 0, total: 1 })
                  void runOne(a.takeId, a.lineText, true).then((r) => {
                    setBusy(undefined)
                    if (!r.ok) setWhy(r.reason)
                    else notify('Transcribed again.')
                  })
                }}
              >
                Replace
              </Button>
            </View>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog>
    </View>
  )
}

function Card({ item, chapterTitle, onPress }: { item: Item; chapterTitle: string; onPress: () => void }) {
  const bible = useBibleType()
  const t = item.take.transcript
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="gap-1.5 rounded-2xl bg-surface px-4 py-3 shadow-surface active:opacity-70">
      <View className="flex-row items-center gap-2">
        <Text className="font-sans text-sm font-semibold leading-5 text-audio">{chapterTitle}</Text>
        <Text className="flex-1 font-sans text-sm leading-5 text-muted" numberOfLines={1}>
          {statusOf(item.take)}
        </Text>
        {item.take.approvals.length > 0 ? <Icon icon={CheckCheck} size={16} tone="success" /> : null}
      </View>
      {t ? (
        <Text className="font-serif-text text-base text-foreground" style={[{ lineHeight: bible.line(24) }, bible.font(t.words)]}>
          {t.words}
        </Text>
      ) : null}
      {item.line.target ? (
        <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={2}>
          {`Translation: ${item.line.target}`}
        </Text>
      ) : (
        <Text className="font-sans text-sm leading-5 text-muted">No translation yet</Text>
      )}
    </Pressable>
  )
}

function ItemMenu({ item, why, offline, can, onEdit, onTranscribe, onUse }: { item: Item; why?: string; offline: boolean; can?: string; onEdit: () => void; onTranscribe: () => void; onUse: () => void }) {
  const bible = useBibleType()
  const audio = useAudio()
  const store = useProject()
  const playback = usePlayback()
  const key = `transcribe|${item.take.id}`
  const isPlaying = playback.key === key && playback.isPlaying
  const t = item.take.transcript
  const approved = item.take.approvals.length > 0
  return (
    <>
      {t ? (
        <View className="gap-1 rounded-2xl bg-surface px-4 py-3">
          <Text className="font-serif-text text-base text-foreground" style={[{ lineHeight: bible.line(24) }, bible.font(t.words)]}>
            {t.words}
          </Text>
          {t.heard && t.heard !== t.words ? <Text className="font-sans text-sm leading-5 text-muted">{`Heard: ${t.heard}`}</Text> : null}
        </View>
      ) : null}
      {why ? <Text className="font-sans text-sm leading-5 text-danger">{why}</Text> : null}
      <Group>
        <Row
          icon={isPlaying ? Pause : Play}
          tone="audio"
          title={isPlaying ? 'Pause' : 'Play the recording'}
          onPress={() => {
            if (isPlaying) return player.pause()
            const src = audio.source(item.take)
            if (!src) return notify('The recording can’t be reached right now.')
            void player.play({ key, source: src, from: item.take.trim[0], to: item.take.trim[1], label: item.take.name })
          }}
        />
        <Row
          icon={RefreshCw}
          tone="ai"
          title={t ? 'Transcribe again' : 'Transcribe'}
          sub="The words go on the take; the translation doesn’t change"
          disabledWhy={can ?? (approved ? 'This take is approved, so its words stay as they are.' : offline ? 'Transcribing needs a connection.' : !audio.canTranscribe ? 'This server can’t transcribe from the phone.' : undefined)}
          onPress={onTranscribe}
        />
        <Row icon={Pencil} title="Edit the words" next disabledWhy={can ?? (!t ? 'Transcribe it first.' : approved ? 'This take is approved, so its words stay as they are.' : offline ? 'Saving needs a connection.' : undefined)} onPress={onEdit} />
        {!item.line.target ? <Row icon={Type} title="Use as the translation" sub="Fills the empty line; check it, then validate" disabledWhy={!t ? 'Transcribe it first.' : (store.can('editTranslation') ? undefined : store.whyNot('editTranslation'))} onPress={onUse} /> : null}
      </Group>
    </>
  )
}
