'use no memo'
// The file's sheets, all option B and built from the same rows as every other menu (meeting Dec 14: the milestone /
// chapter navigation ⋯ looked like desktop and unlike the rest of the phone):
//   - Chapters: the chapter name in the dock. Progress, Next to work on, Next unfinished, find, every chapter.
//   - File options: the dock's ⋯. Editor tools, Run on this file, View & navigate, This file; Editor settings and
//     Undo history are nested steps inside it.
//   - Undo history: the History button at the top (the app's undo, newest first).
//   - Selection: the selection bar's More.
// Rows and wording as the NitroUI app's FileSheets.tsx.

import { useRouter } from 'expo-router'
import { Button, SearchField, type BottomSheetRef } from 'heroui-native'
import {
  AArrowUp,
  ArrowLeftRight,
  ArrowRight,
  BookOpen,
  Copy,
  Download,
  Flag,
  HardDriveDownload,
  Info,
  ListChecks,
  Milestone,
  Settings,
  Sparkles,
  Tag,
  Undo2,
  WandSparkles,
} from 'lucide-react-native'
import { forwardRef, useImperativeHandle, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { ProjectStore } from '../../data/store'
import { fileTitle, lineRef, lineState, shortRef, type PhoneSettings } from '../../data/types'
import { useApp, useProject, useUi } from '../../state/app'
import { Icon } from '../Icon'
import { ProgressBar } from '../ProgressBar'
import { Group, Hint, Row, SwitchRow } from '../rows'
import { Sheet, StepSheets, useSteps } from '../Sheet'
import { SyncStatus } from '../SyncStatus'
import { notify, report } from '../toast'
import { copyLines, plural } from './copy'
import { EndPicker, MilestoneForm, MilestoneList, saveMilestone } from './Milestones'
import { useTextWork } from '../../state/textWork'
import { DropdownRow } from '../settings/parts'

export type FileSheetKind = 'chapters' | 'menu' | 'undo' | 'selection'
type Step = FileSheetKind | 'settings' | 'milestones' | 'newMilestone' | 'milestoneEnd'
export type FileSheetsHandle = { open(kind: FileSheetKind): void }

function why(store: ProjectStore, a: Parameters<ProjectStore['can']>[0]) {
  return store.can(a) ? undefined : store.whyNot(a)
}

export const FileSheets = forwardRef<FileSheetsHandle, { onReading: () => void }>(function FileSheets({ onReading }, ref) {
  const sheet = useRef<BottomSheetRef>(null)
  const store = useProject()
  const [ui, uiStore] = useUi()
  const steps = useSteps<Step>('chapters')
  const [find, setFind] = useState('')
  const tw = useTextWork()
  const [ms, setMs] = useState({ name: '', start: '', end: '' })
  useImperativeHandle(ref, () => ({
    open(kind) {
      steps.reset(kind)
      setFind('')
      void sheet.current?.present()
    },
  }))
  const close = (then?: () => void) => {
    void sheet.current?.dismiss()
    then?.()
  }
  const file = store.project.files[ui.fileId]
  if (!file) return null
  // The name the website shows leads, as on the project page (q318)
  const name = tw.fileName(store.project.id, ui.fileId) ?? fileTitle(file)

  const view = (step: Step, stepRef: RefObject<BottomSheetRef | null>) => {
  let title = ''
  let sub: string | undefined
  let body: ReactNode = null
  let footer: ReactNode = undefined
  let detents: (number | 'auto')[] = ['auto']
  switch (step) {
    case 'chapters': {
      const lines = file.chapterIds.reduce((n, c) => n + store.chapterLines(c, true).length, 0)
      title = name
      sub = `${store.project.name}, ${plural(lines, 'line', 'lines')}`
      detents = [0.7, 1]
      body = <Chapters find={find} setFind={setFind} close={close} />
      footer = (
        <Button variant="secondary" className="flex-1" onPress={() => steps.go('milestones')}>
          <Icon icon={Milestone} size={18} tone="accent" />
          <Button.Label>Milestones</Button.Label>
        </Button>
      )
      break
    }
    case 'milestones': {
      title = 'Milestones'
      sub = name
      detents = [0.7, 1]
      body = (
        <MilestoneList
          store={store}
          fileId={file.id}
          onGo={(lineId) =>
            close(() => {
              const l = store.line(lineId)
              if (!l) return
              uiStore.set({ chapterId: l.chapterId })
              uiStore.reveal(lineId)
            })
          }
        />
      )
      const lines = store.chapterLines(ui.chapterId)
      footer = (
        <Button
          className="flex-1"
          onPress={() => {
            if (!store.can('setMilestone')) return notify(store.whyNot('setMilestone'))
            if (!lines.length) return notify('This chapter has no lines.')
            setMs({ name: '', start: lines[0]!.id, end: lines[lines.length - 1]!.id })
            steps.go('newMilestone')
          }}
        >
          New milestone…
        </Button>
      )
      break
    }
    case 'newMilestone':
      title = 'New milestone'
      sub = 'This chapter, unless you change where it ends'
      detents = [0.7, 1]
      body = <MilestoneForm store={store} startId={ms.start} endId={ms.end} name={ms.name} setName={(name) => setMs({ ...ms, name })} onPickEnd={() => steps.go('milestoneEnd')} />
      footer = (
        <Button
          className="flex-1"
          isDisabled={!ms.name.trim()}
          onPress={() => {
            const r = saveMilestone(store, file.id, ms.name, ms.start, ms.end, tw)
            notify(r.said)
            if (r.ok) steps.back()
          }}
        >
          Save
        </Button>
      )
      break
    case 'milestoneEnd':
      title = 'Ends at'
      sub = ms.name || 'New milestone'
      detents = [0.7, 1]
      body = (
        <EndPicker
          store={store}
          fileId={file.id}
          startId={ms.start}
          value={ms.end}
          onPick={(end) => {
            setMs({ ...ms, end })
            steps.back()
          }}
        />
      )
      break
    case 'menu':
      title = 'File options'
      sub = name
      detents = [0.7, 1]
      body = <FileMenu close={close} go={steps.go} onReading={onReading} />
      break
    case 'settings':
      title = 'Editor settings'
      sub = 'This file, on this phone'
      detents = [0.7, 1]
      body = <EditorSettings />
      break
    case 'undo': {
      const entries = store.undoEntries
      title = 'Undo history'
      sub = 'Your changes in this file, newest first'
      body =
        entries.length === 0 ? (
          <Hint>Nothing to undo yet. Each change you make shows here.</Hint>
        ) : (
          <Group>
            {entries.slice(0, 30).map((e) => (
              <Row
                key={e.id}
                title={e.label}
                sub={ago(e.at)}
                trailing={
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() =>
                      close(() => {
                        store.undoTo(e.id)
                        notify('Undone to there.')
                      })
                    }
                  >
                    <Icon icon={Undo2} size={16} tone="accent" />
                    <Button.Label>Undo to here</Button.Label>
                  </Button>
                }
              />
            ))}
          </Group>
        )
      break
    }
    case 'selection': {
      const ids = [...(ui.selection ?? [])]
      const inOrder = store.chapterLines(ui.chapterId).filter((l) => ids.includes(l.id))
      title = plural(ids.length, 'line', 'lines')
      sub = inOrder.length ? `${shortRef(store.chapter(ui.chapterId), inOrder[0]!)}${inOrder.length > 1 ? ` – ${shortRef(store.chapter(ui.chapterId), inOrder[inOrder.length - 1]!)}` : ''}` : undefined
      const empty = inOrder.filter((l) => lineState(l) === 'empty')
      body = (
        <Group>
          <Row icon={Copy} title="Copy source" onPress={() => close(() => copyLines(inOrder, 'source'))} />
          <Row icon={Copy} title="Copy translation" onPress={() => close(() => copyLines(inOrder, 'target'))} />
          <Row
            icon={Sparkles}
            title="Draft empty lines with AI"
            right={plural(empty.length, 'line', 'lines')}
            disabledWhy={why(store, 'draftAI') ?? (empty.length === 0 ? 'None of these lines is empty.' : undefined)}
            onPress={() =>
              close(() => {
                const r = store.draftWithAI(
                  empty.map((l) => l.id),
                  'empty-only',
                )
                report(r, `AI drafted ${plural(r.ok ? (r.count ?? 0) : 0, 'line', 'lines')}`, () => store.undo())
                if (r.ok) uiStore.stopSelecting()
              })
            }
          />
          <Row icon={ListChecks} title="Tick every line in this chapter" onPress={() => close(() => uiStore.tickAll(store.chapterLines(ui.chapterId).map((l) => l.id)))} />
        </Group>
      )
      break
    }
  }
  return (
    <Sheet sheetRef={stepRef} title={title} sub={sub} footer={footer} detents={detents} scroll={step !== 'milestoneEnd'}>
      {body}
    </Sheet>
  )
  }
  return <StepSheets steps={steps} sheetRef={sheet} render={view} />
})

function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`
}

function Chapters({ find, setFind, close }: { find: string; setFind: (s: string) => void; close: (then?: () => void) => void }) {
  const store = useProject()
  const [ui, uiStore] = useUi()
  const file = store.file(ui.fileId)
  const stats = store.fileStats(file.id)
  const nextChapter = store.nextToWorkOn(file.id)
  const nextLine = store.nextUnfinished(file.id)
  const goChapter = (chapterId: string, lineId?: string) =>
    close(() => {
      uiStore.set({ chapterId, selection: undefined, reveal: undefined })
      if (lineId) uiStore.reveal(lineId)
      else uiStore.reveal('__top')
    })
  const q = find.trim().toLowerCase()
  const chapters = file.chapterIds.map((id) => store.chapter(id)).filter((c) => !q || c.title.toLowerCase().includes(q) || (c.targetTitle ?? '').toLowerCase().includes(q) || String(c.number) === q)
  return (
    <>
      <SyncStatus />
      <View className="flex-row gap-2">
        {[
          [`${stats.validatedPct}%`, 'validated'],
          [`${stats.translatedPct}%`, 'translated'],
          [String(Math.round(stats.health / 10)), 'health'],
        ].map(([n, w]) => (
          <View key={w} className="flex-1 rounded-2xl bg-surface px-4 py-3 shadow-surface">
            <Text className="font-serif-strong text-[26px] leading-[37px] text-foreground">{n}</Text>
            <Text className="font-sans text-xs leading-4 text-muted">{w}</Text>
          </View>
        ))}
      </View>
      {stats.untranslated > 0 ? <Hint icon={Info}>{`Biggest drag on health: ${plural(stats.untranslated, 'line', 'lines')} not translated.`}</Hint> : null}
      <Group>
        <Row icon={ArrowRight} title="Next to work on" right={nextChapter?.title ?? 'All started'} onPress={nextChapter ? () => goChapter(nextChapter.id) : undefined} />
        <Row icon={ArrowRight} title="Next unfinished" right={nextLine ? lineRef(store.chapter(nextLine.chapterId), nextLine) : 'All validated'} onPress={nextLine ? () => goChapter(nextLine.chapterId, nextLine.id) : undefined} />
      </Group>
      {file.chapterIds.length > 8 ? (
        <SearchField value={find} onChange={setFind}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="Find a chapter" />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
      ) : null}
      <Group>
        {chapters.map((c) => {
          const s = store.chapterStats(c.id)
          const v = s.total === 0 ? 0 : Math.round((s.validated / s.total) * 100)
          const here = c.id === ui.chapterId
          return (
            <Pressable key={c.id} accessibilityRole="button" accessibilityState={{ selected: here }} onPress={() => goChapter(c.id)} className={`min-h-14 flex-row items-center gap-3 px-4 py-2 ${here ? 'bg-accent-soft' : ''}`}>
              <View className="w-28">
                <Text className={`${here ? 'font-serif-strong' : 'font-serif'} text-[17px] leading-6 text-foreground`} numberOfLines={1}>
                  {c.title}
                </Text>
                <Text className="font-sans text-xs leading-4 text-muted">{plural(s.total, 'line', 'lines')}</Text>
              </View>
              <View className="flex-1">
                <ProgressBar done={s.validated} waiting={s.translated + s.ai} total={s.total} />
              </View>
              <Text className={`w-11 text-right font-sans text-sm font-semibold leading-5 ${v === 100 ? 'text-progress-text-validated' : 'text-muted'}`}>{`${v}%`}</Text>
            </Pressable>
          )
        })}
      </Group>
      {chapters.length === 0 ? <Hint>{`No chapter matches “${find}”.`}</Hint> : null}
    </>
  )
}

function FileMenu({ close, go, onReading }: { close: (then?: () => void) => void; go: (s: Step) => void; onReading: () => void }) {
  const store = useProject()
  const router = useRouter()
  const [ui, uiStore] = useUi()
  const { session } = useApp()
  const file = store.file(ui.fileId)
  const s = store.settings
  const nextLine = store.nextUnfinished(file.id)
  const emptyInFile = file.chapterIds.flatMap((c) => store.chapterLines(c)).filter((l) => lineState(l) === 'empty')
  const draft = (ids: string[]) =>
    close(() => {
      const r = store.draftWithAI(ids, 'empty-only')
      report(r, `AI drafted ${plural(r.ok ? (r.count ?? 0) : 0, 'line', 'lines')}. Review each one.`, () => store.undo())
    })
  const noDraft = why(store, 'draftAI') ?? (emptyInFile.length === 0 ? 'Every line already has a translation.' : undefined)
  return (
    <>
      {/* Reading view first (q313): the first thing you see when the sheet opens */}
      <Group>
        <Row icon={BookOpen} title="Reading view" sub="The whole chapter as one page" onPress={() => close(onReading)} />
      </Group>
      <Group label="Editor tools">
        <SwitchRow icon={WandSparkles} title="Draft as you read" value={s.draftAsYouRead} onChange={(v) => store.updateSettings({ draftAsYouRead: v })} />
        <Row icon={ListChecks} title="Check file" sub="Empty lines, numbers, repeated words, spelling" next onPress={() => close(() => router.push('/check'))} />
      </Group>
      <Group label="Run on this file">
        <Row icon={Sparkles} title="Draft next batch" right={plural(Math.min(10, emptyInFile.length), 'line', 'lines')} disabledWhy={noDraft} onPress={() => draft(emptyInFile.slice(0, 10).map((l) => l.id))} />
        <Row icon={Sparkles} title="Draft all (review required)" disabledWhy={noDraft} onPress={() => draft(emptyInFile.map((l) => l.id))} />
      </Group>
      <Group label="View & navigate">
        <Row icon={Settings} title="Editor settings" next onPress={() => go('settings')} />
        <Row
          icon={ArrowRight}
          title="Next unfinished"
          right={nextLine ? shortRef(store.chapter(nextLine.chapterId), nextLine) : 'All validated'}
          onPress={
            nextLine
              ? () =>
                  close(() => {
                    uiStore.set({ chapterId: nextLine.chapterId })
                    uiStore.reveal(nextLine.id)
                  })
              : undefined
          }
        />
      </Group>
      <Group label="This file">
        <Row icon={Info} title="File details" sub={`${file.sourceLanguage} → ${file.targetLanguage}`} />
        <SwitchRow
          icon={HardDriveDownload}
          title="Keep on this phone"
          sub={s.keepFileOnDevice ? 'Opens with no signal' : `${(file.sizeBytes / 1_000_000).toFixed(1)} MB`}
          value={s.keepFileOnDevice || session.isKept(store.project.id)}
          onChange={(v) => store.updateSettings({ keepFileOnDevice: v })}
        />
        <Row icon={Download} title="Export" next onPress={() => close(() => router.push({ pathname: '/export/[projectId]', params: { projectId: store.project.id, fileId: file.id } }))} />
      </Group>
    </>
  )
}

function EditorSettings() {
  const store = useProject()
  const s = store.settings
  const set = (patch: Partial<PhoneSettings>) => store.updateSettings(patch)
  const switches: [keyof PhoneSettings, string][] = [
    ['lineNumbers', 'Line numbers'],
    ['lineLabels', 'Line labels'],
    ['showBackTranslation', 'Back-translation'],
    ['showHiddenLines', 'Hidden lines'],
    ['highlightOpenComments', 'Highlight open comments'],
    ['suggestNextWords', 'Suggest next words'],
    ['healthOnEachLine', 'Health on each line'],
  ]
  return (
    <>
      <Group label="Text size">
        <Row
          icon={AArrowUp}
          title="Text size"
          right={`${Math.round(s.textScale * 100)}%`}
          trailing={
            <View className="flex-row gap-1">
              <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Smaller" onPress={() => set({ textScale: Math.max(0.8, Math.round((s.textScale - 0.1) * 10) / 10) })}>
                <Text className="font-sans text-base font-semibold leading-6 text-foreground">A−</Text>
              </Button>
              <Button size="sm" variant="secondary" isIconOnly accessibilityLabel="Larger" onPress={() => set({ textScale: Math.min(1.6, Math.round((s.textScale + 0.1) * 10) / 10) })}>
                <Text className="font-sans text-base font-semibold leading-6 text-foreground">A+</Text>
              </Button>
            </View>
          }
        />
      </Group>
      <Group label="Show">
        {switches.map(([key, label]) => (
          <SwitchRow key={key} title={label} value={s[key] as boolean} onChange={(v) => set({ [key]: v } as Partial<PhoneSettings>)} />
        ))}
      </Group>
      <Group label="Choices">
        <DropdownRow icon={Tag} title="Key terms" value={s.keyTerms} options={(['Focused line', 'All lines', 'Off'] as const).map((k) => ({ key: k, label: k }))} onChange={(k) => set({ keyTerms: k })} />
        <DropdownRow icon={Flag} title="Footnotes" value={s.footnotes} options={(['Hidden', 'Shown'] as const).map((k) => ({ key: k, label: k }))} onChange={(k) => set({ footnotes: k })} />
        <DropdownRow icon={ArrowLeftRight} title="Text direction" value={s.textDirection} options={(['Automatic', 'Left to right', 'Right to left'] as const).map((k) => ({ key: k, label: k }))} onChange={(k) => set({ textDirection: k })} />
      </Group>
    </>
  )
}
