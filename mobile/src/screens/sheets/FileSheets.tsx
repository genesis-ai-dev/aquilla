'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// The file's sheets: the chapter sheet (tap the chapter name in the dock), More (the dock's ⋯) and what it opens
// (View options, Editor settings, Export, Undo history, Delete), Connection and data (tap "Synced"), the selection
// bar's More, and the reading view's Aa.

import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { lineState, lineRef } from '../../data/types'
import type { ProjectStore } from '../../data/store'
import { useApp, useProject, useUi } from '../../app/state'
import { useNav, type Nav } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { Avatar, BigButton, Dot, Pressable, Segmented } from '../../ui/parts'
import { Group, GroupLabel, Hint, InfoCard, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { T } from '../../ui/T'
import { copyLines } from '../common'
import { byteSize, exportFile, type ExportFormat } from '../../data/export'
import { shareFile } from '../../native/phone'
import { Input } from '../../ui/Input'
import { ago, plural, size } from '../../ui/format'


function elsewhere(nav: Nav, title: string, text: string) {
  nav.goBack()
  nav.navigate('Elsewhere', { title, text })
}

function why(store: ProjectStore, a: Parameters<ProjectStore['can']>[0]) {
  return store.can(a) ? undefined : store.whyNot(a)
}

// ------------------------------------------------------------------ chapter sheet

export function ChaptersSheet() {
  const p = usePalette()
  const store = useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [find, setFind] = useState('')
  const file = store.file(ui.fileId)
  const stats = store.fileStats(file.id)
  const nextChapter = store.nextToWorkOn(file.id)
  const nextLine = store.nextUnfinished(file.id)
  const lines = file.chapterIds.reduce((n, c) => n + store.chapterLines(c, true).length, 0)
  const goLine = (lineId: string) => {
    const line = store.line(lineId)
    if (!line) return
    uiStore.set({ chapterId: line.chapterId })
    uiStore.reveal(lineId)
    nav.goBack()
  }
  const chapters = file.chapterIds.map((id) => store.chapter(id)).filter((c) => find === '' || c.title.toLowerCase().includes(find.toLowerCase()) || String(c.number) === find.trim())
  return (
    <SheetScreen
      title={file.book}
      sub={`${store.project.name}, ${lines.toLocaleString('en-US')} lines`}
      onClose={() => nav.goBack()}
      pinned={<BigButton icon="milestone" label="New milestone…" onPress={() => elsewhere(nav, 'New milestone', 'Milestones split a book into parts people can be assigned. Designed with project management (area 7).')} />}
    >
      {/* .stat — validated, translated, health */}
      <View layout={{ flexDirection: 'row', gap: 10, marginHorizontal: 14, marginBottom: 6 }}>
        {[
          [`${stats.validatedPct}%`, 'validated'],
          [`${stats.translatedPct}%`, 'translated'],
          [String(Math.round(stats.health / 10)), 'health'],
        ].map(([n, w]) => (
          <View key={w} style={{ background: p.paper, cornerRadius: 20 }} layout={{ flex: 1, paddingVertical: 12, paddingHorizontal: 14 }}>
            <T t="stat" color={p.ink}>{n!}</T>
            <T t="small" color={p.quiet}>{w!}</T>
          </View>
        ))}
      </View>
      <View layout={{ flexDirection: 'row', gap: 9, alignItems: 'flex-start', paddingTop: 4, paddingBottom: 10, paddingHorizontal: 20 }}>
        <Icon name="info" size={17} color={p.quiet} layout={{ marginTop: 2 }} />
        <View layout={{ flex: 1, gap: 6 }}>
          <T t="hint" color={p.quiet}>{`Biggest drag on health: ${plural(stats.untranslated, 'line', 'lines')} not translated.`}</T>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Avatar name="carol" />
            <T t="hint" color={p.quiet}>carol is in Psalms 2.</T>
          </View>
        </View>
      </View>
      <Group>
        <Row icon="arrow-right" label="Next to work on" right={nextChapter?.title ?? 'All started'} rightStrong onPress={() => nextChapter && (uiStore.set({ chapterId: nextChapter.id }), nav.goBack())} />
        <Row icon="arrow-right" label="Next unfinished" right={nextLine ? lineRef(store.chapter(nextLine.chapterId), nextLine) : 'All validated'} rightStrong onPress={() => nextLine && goLine(nextLine.id)} />
      </Group>
      <View layout={{ paddingTop: 12, paddingHorizontal: 14, paddingBottom: 8 }}>
        <View style={{ background: p.inputFill, cornerRadius: 17 }} layout={{ height: 46, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
          <Icon name="search" size={19} color={p.quiet} />
          <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} placeholder="Find a chapter" onTextChanged={(c) => setFind(c.text)} layout={{ flex: 1, height: 44 }} />
        </View>
      </View>
      <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, overflow: 'hidden' }}>
        {chapters.map((c, i) => {
          const s = store.chapterStats(c.id)
          const v = s.total === 0 ? 0 : (s.validated / s.total) * 100
          const t = s.total === 0 ? 0 : ((s.translated + s.ai) / s.total) * 100
          const verses = store.chapterLines(c.id).filter((l) => l.kind === 'verse')
          return (
            <View key={c.id}>
              {i > 0 ? <View style={{ background: p.line }} layout={{ height: 1, marginLeft: 16 }} /> : null}
              <Pressable
                onPress={() => {
                  uiStore.set({ chapterId: c.id, reveal: undefined })
                  nav.goBack()
                }}
                style={{ background: c.id === ui.chapterId ? p.tint : undefined }}
                layout={{ minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingLeft: 16, paddingRight: 6 }}
              >
                <View layout={{ width: 104 }}>
                  <T t="chapterRow" color={p.ink}>{c.title}</T>
                  <T t="small" color={p.quiet}>{`verses 1–${verses.length}`}</T>
                </View>
                {/* Plum progress bars (Sam, Nov 30): validated, then translated */}
                <View style={{ background: p.track, cornerRadius: 4 }} layout={{ flex: 1, height: 8, flexDirection: 'row', overflow: 'hidden' }}>
                  <View style={{ background: p.plum }} layout={{ width: `${v}%` }} />
                  <View style={{ background: p.plumSoft }} layout={{ width: `${t}%` }} />
                </View>
                <T t="rowRight" color={p.quiet} align="end" layout={{ width: 44 }}>{`${Math.round(v)}%`}</T>
                <Pressable
                  onPress={() => elsewhere(nav, `${c.title}`, 'A chapter’s own ⋯ holds Rename…, Edit range… and Remove for milestones. Designed with project management (area 7).')}
                  layout={{ width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Icon name="ellipsis" size={20} color={p.quiet} />
                </Pressable>
              </Pressable>
            </View>
          )
        })}
      </View>
    </SheetScreen>
  )
}

// ------------------------------------------------------------------ View options

export function ViewOptionsSheet() {
  const p = usePalette()
  const store = useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const s = store.settings
  const file = store.file(ui.fileId)
  const hidden = store.chapterStats(ui.chapterId).hidden
  return (
    <SheetScreen title="View options" sub="How this file looks on this phone" onClose={() => nav.goBack()}>
      <GroupLabel>Show</GroupLabel>
      <Segmented
        options={[
          { key: 'text', label: 'Text' },
          { key: 'media', label: 'Media' },
          { key: 'transcribe', label: 'Transcribe' },
          { key: 'agent', label: 'Agent' },
        ]}
        value={s.lens}
        onChange={(lens) => {
          if (lens !== 'text') uiStore.toast(`The ${lens === 'media' ? 'Media' : lens === 'transcribe' ? 'Transcribe' : 'Agent'} view is designed in ${lens === 'agent' ? 'area 9' : 'area 6'}.`)
          else store.updateSettings({ lens })
        }}
        layout={{ marginHorizontal: 14 }}
      />
      <GroupLabel>Languages</GroupLabel>
      <Group>
        <Row icon="languages" label="Translation" right={file.targetLanguage} rightIcon="chevron-right" onPress={() => elsewhere(nav, 'Change target language', `Project settings. ${store.can('assignWork') ? 'You can change this as a Maintainer.' : 'Only Maintainers can change these settings.'} Designed with settings.`)} />
        <Row icon="book-open" label="Source" right={file.sourceLanguage} rightIcon="chevron-right" onPress={() => elsewhere(nav, 'Source language', 'Switch the source lane or add a language lane. Designed with settings.')} />
        <Row icon="plus" label="Add a Bible" tone="primary" onPress={() => elsewhere(nav, 'Add a Bible', 'A list of Bibles you can add, each with its download size first. The list comes from the server; not built in this step.')} />
      </Group>
      <GroupLabel>Under each line</GroupLabel>
      <Group>
        <SwitchRow icon="arrow-left-right" label="Back-translation" value={s.showBackTranslation} onChange={(v) => store.updateSettings({ showBackTranslation: v })} />
        <Row icon="sliders-horizontal" label="Back-translation options" rightIcon="chevron-right" onPress={() => elsewhere(nav, 'Back-translation options', '“Update as translations change” and “Back-translate N rows”. Back-translating needs the server; not built in this step.')} />
      </Group>
      <GroupLabel>Lines and text</GroupLabel>
      <Group>
        <Row
          icon="eye-off"
          label={hidden === 0 ? 'No hidden lines' : plural(hidden, 'hidden line', 'hidden lines')}
          right={hidden === 0 ? undefined : s.showHiddenLines ? 'Hide' : 'Show'}
          rightStrong
          onPress={() => hidden > 0 && store.updateSettings({ showHiddenLines: !s.showHiddenLines })}
        />
        <Row icon="a-large-small" label="Text size" trailing={<TextSizeButtons />} />
        <Row icon="file-text" label="Preview" rightIcon="chevron-right" onPress={() => elsewhere(nav, 'Preview', 'The export preview, full screen, with Reading and USFM tabs. Not built in this step.')} />
      </Group>
    </SheetScreen>
  )
}

/** A− A+ — text size for this file on this phone (pinch is not available in NitroUI 0.3.0). */
function TextSizeButtons() {
  const p = usePalette()
  const store = useProject()
  const s = store.settings.textScale
  const set = (v: number) => store.updateSettings({ textScale: Math.round(Math.max(0.8, Math.min(1.5, v)) * 100) / 100 })
  return (
    <View layout={{ flexDirection: 'row', gap: 4 }}>
      <Pressable onPress={() => set(s - 0.1)} layout={{ width: 44, height: 40, alignItems: 'center', justifyContent: 'center' }}>
        <T t="bodyStrong" color={p.ink}>A−</T>
      </Pressable>
      <Pressable onPress={() => set(s + 0.1)} layout={{ width: 44, height: 40, alignItems: 'center', justifyContent: 'center' }}>
        <T t="sheetTitle" color={p.ink}>A+</T>
      </Pressable>
    </View>
  )
}

export function ReadingTextSheet() {
  const store = useProject()
  const nav = useNav()
  return (
    <SheetScreen title="Text" sub={`Reading view, ${Math.round(store.settings.textScale * 100)}%`} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="a-large-small" label="Text size" trailing={<TextSizeButtons />} />
      </Group>
      <Hint>The size is for this file on this phone, in both the work screen and the reading view.</Hint>
    </SheetScreen>
  )
}

// ------------------------------------------------------------------ More (the file's menu)

export function FileMenuSheet() {
  const store = useProject()
  const audioCanRecord = useApp().audio.canRecord
  const pal = usePalette()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const file = store.file(ui.fileId)
  const s = store.settings
  const nextLine = store.nextUnfinished(file.id)
  const emptyInFile = file.chapterIds.flatMap((c) => store.chapterLines(c)).filter((l) => lineState(l) === 'empty')
  const close = (then?: () => void) => {
    nav.goBack()
    then?.()
  }
  const draft = (ids: string[]) =>
    close(() => {
      const r = store.draftWithAI(ids, 'empty-only')
      if (r.ok) uiStore.toast(`AI drafted ${plural(r.count ?? 0, 'line', 'lines')}. Review each one.`, { label: 'Undo', run: () => store.undo() })
      else uiStore.toast(r.reason)
    })
  return (
    <SheetScreen title={file.book} sub={store.project.name} onClose={() => nav.goBack()}>
      <GroupLabel>View</GroupLabel>
      <Group>
        <Row tint={pal.plum} icon="headphones" label="Listen" sub="Play the chapter's recordings and approve them" onPress={() => close(() => nav.navigate('Listen', { lineId: store.chapterLines(ui.chapterId)[0]?.id ?? '' }))} />
        <Row tint={pal.plum} icon="film" label="Media" sub="The chapter's recordings on a timeline, with its film" onPress={() => close(() => nav.navigate('Media', { chapterId: ui.chapterId }))} />
        <Row tint={pal.plum} icon="book-marked" label="Library" sub="Voices and recordings for every project" onPress={() => close(() => nav.navigate('Library'))} />
        <Row tint={pal.plum} icon="mic" label="Record the chapter" sub="Read it straight through in one take" disabledWhy={audioCanRecord ? undefined : 'Recording is for Contributors and up.'} onPress={() => close(() => nav.navigate('ReadThrough', { chapterId: ui.chapterId }))} />
        <Row icon="sliders-horizontal" label="View options" onPress={() => close(() => nav.navigate('ViewOptions'))} />
        <Row icon="history" label="Undo history" onPress={() => close(() => nav.navigate('UndoHistory'))} />
        <Row icon="square-check" label="Select lines" onPress={() => close(() => uiStore.startSelecting())} />
      </Group>
      <GroupLabel>Editor tools</GroupLabel>
      <Group>
        <SwitchRow icon="wand-sparkles" label="Draft as you read" sub="AI drafts the next lines ahead of you" value={s.draftAsYouRead} onChange={(v) => store.updateSettings({ draftAsYouRead: v })} info="When you open a line, AI drafts the next few empty lines so they are ready. It needs a connection; offline it waits." />
        <Row icon="list-checks" label="Check file" onPress={() => elsewhere(nav, 'Check file', 'A half sheet of flags (empty lines, numbers that differ from the source, repeated words); tapping a flag jumps to its line. Not built in this step.')} />
        <Row icon="sliders-horizontal" label="Editor settings" onPress={() => close(() => nav.navigate('EditorSettings'))} />
      </Group>
      <GroupLabel>Run on this file</GroupLabel>
      <Group>
        <Row icon="sparkles" label="Draft next batch" right={plural(Math.min(10, emptyInFile.length), 'line', 'lines')} disabledWhy={why(store, 'draftAI') ?? (emptyInFile.length === 0 ? 'Every line already has a translation.' : undefined)} onPress={() => draft(emptyInFile.slice(0, 10).map((l) => l.id))} />
        <Row icon="sparkles" label="Draft all" sub="You review every line after" disabledWhy={why(store, 'draftAI') ?? (emptyInFile.length === 0 ? 'Every line already has a translation.' : undefined)} onPress={() => draft(emptyInFile.map((l) => l.id))} />
        <Row icon="square-check" label="Batch validate text…" disabledWhy={why(store, 'validate')} onPress={() => elsewhere(nav, 'Batch validate text', 'A full-height sheet: choose the chapter and which lines (all translated, only AI-checked, only yours). Not built in this step; Select lines → Validate works now.')} />
      </Group>
      <GroupLabel>Go to</GroupLabel>
      <Group>
        <Row
          icon="arrow-right"
          label="Next unfinished"
          right={nextLine ? lineRef(store.chapter(nextLine.chapterId), nextLine) : 'All validated'}
          rightStrong
          onPress={() =>
            close(() => {
              if (!nextLine) return
              uiStore.set({ chapterId: nextLine.chapterId })
              uiStore.reveal(nextLine.id)
            })
          }
        />
      </Group>
      <GroupLabel>This file</GroupLabel>
      <Group>
        <Row icon="info" label="File details" onPress={() => elsewhere(nav, 'File details', 'Who made the file, when, its source, size and history. Designed with the file list (area 1).')} />
        <Row icon="pencil" label="Rename" disabledWhy={why(store, 'assignWork')} onPress={() => elsewhere(nav, 'Rename', 'A small sheet with the name field. Designed with the file list (area 1).')} />
        <Row icon="layers" label="Move to corpus…" disabledWhy={why(store, 'assignWork')} onPress={() => elsewhere(nav, 'Move to corpus', 'Designed with the file list (area 1).')} />
        <Row icon="users" label="Assign work" disabledWhy={why(store, 'assignWork')} onPress={() => elsewhere(nav, 'Assign work', "Task, scope, member, deadline and a note, with the phone's own date picker. Designed with project management (area 7).")} />
        <Row icon="split" label="Segmentation…" disabledWhy={why(store, 'assignWork')} onPress={() => elsewhere(nav, 'Segmentation', 'How the source is cut into lines. Designed with import (area 2).')} />
        <Row icon="list" label="Analyze word counts" onPress={() => elsewhere(nav, 'Analyze word counts', 'Word counts per chapter, with Export CSV that states its size and opens the share sheet. Not built in this step.')} />
        <Row icon="refresh-cw" label="Refresh from source" disabledWhy={why(store, 'assignWork')} onPress={() => elsewhere(nav, 'Refresh from source', 'Brings in changes from the original file. Designed with import (area 2).')} />
        <Row icon="download" label="Download original" right="1.1 MB" onPress={() => elsewhere(nav, 'Download original', 'Saves the original file you imported (1.1 MB) through the share sheet. Not built in this step.')} />
        <Row
          icon="hard-drive-download"
          label="Keep this file on this device"
          right={s.keepFileOnDevice ? 'Kept' : size(file.sizeBytes)}
          rightStrong={!s.keepFileOnDevice}
          onPress={() => {
            store.updateSettings({ keepFileOnDevice: !s.keepFileOnDevice })
            close(() => uiStore.toast(s.keepFileOnDevice ? 'This file will no longer be kept for offline use.' : 'Kept on this phone: it opens with no signal.'))
          }}
        />
        <Row icon="file-output" label="Export…" onPress={() => close(() => nav.navigate('Export'))} />
        <Row icon="trash-2" label="Delete" tone="danger" disabledWhy={why(store, 'deleteFile')} onPress={() => close(() => nav.navigate('ConfirmDelete'))} />
      </Group>
    </SheetScreen>
  )
}

export function ExportSheet() {
  const p = usePalette()
  const store = useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const file = store.file(ui.fileId)
  const [format, setFormat] = useState(0)
  const flags = file.chapterIds.reduce((n, c) => {
    const s = store.chapterStats(c)
    return n + s.total - s.validated
  }, 0)
  const formats = [
    { name: 'USFM', ext: '.usfm', lossy: false, about: 'For Paratext and other Bible tools. Comes back in unchanged.' },
    { name: 'Plain text', ext: '.txt', lossy: true, about: 'Paragraphs kept; untranslated lines keep the source.' },
    { name: 'Web page', ext: '.html', lossy: true, about: 'A readable page of the book, for reviewers and printing.' },
    { name: 'Bilingual table', ext: '.tsv', lossy: false, about: 'Source and translation side by side, one line per row.' },
  ]
  const formatIds: ExportFormat[] = ['usfm', 'text', 'html', 'tsv']
  const exported = exportFile({ file, chapters: file.chapterIds.map((id) => ({ chapter: store.chapter(id), lines: store.chapterLines(id) })) }, formatIds[format]!)
  const bytes = byteSize(exported.contents)
  return (
    <SheetScreen
      title="Export"
      sub={`${file.book}, ${store.project.name}`}
      onClose={() => nav.goBack()}
      pinned={
        <>
          <BigButton label="Cancel" onPress={() => nav.goBack()} layout={{ flex: 0.6 }} />
          <BigButton
            icon="share"
            label={`Share ${size(bytes)}`}
            tone="primary"
            onPress={() => {
              nav.goBack()
              if (!shareFile(exported.fileName, exported.contents, exported.mimeType, `${file.targetBook}, ${file.targetLanguage}`)) uiStore.toast("Couldn't open the phone's share sheet.")
            }}
          />
        </>
      }
    >
      <Hint icon="circle-check">{`${flags.toLocaleString('en-US')} open validation flags won’t block the export.`}</Hint>
      <Group>
        {formats.map((f, i) => (
          <Pressable key={f.name} onPress={() => setFormat(i)} layout={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14, paddingVertical: 14, paddingHorizontal: 16 }}>
            <View style={{ borderColor: i === format ? p.blue : p.quiet, cornerRadius: 12, opacity: i === format ? 1 : 0.7 }} layout={{ width: 24, height: 24, borderWidth: i === format ? 7 : 2 }} />
            <View layout={{ flex: 1 }}>
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6 }}>
                <T t="rowStrong" color={p.ink}>{f.name}</T>
                <T t="rowRight" color={p.quiet}>{f.ext}</T>
                {f.lossy ? <T t="label" color={p.amber}>loses some formatting</T> : null}
              </View>
              <T t="rowSub" color={p.quiet} layout={{ marginTop: 2 }}>{f.about}</T>
            </View>
          </Pressable>
        ))}
      </Group>
      <GroupLabel>Size</GroupLabel>
      <Group>
        <Row icon="file-down" label={`About ${size(bytes)}, ${file.book} only`} />
      </Group>
    </SheetScreen>
  )
}

export function EditorSettingsSheet() {
  const store = useProject()
  const nav = useNav()
  const s = store.settings
  const set = store.updateSettings.bind(store)
  const cycle = <K extends 'keyTerms' | 'footnotes' | 'textDirection'>(key: K, values: readonly (typeof s)[K][]) => {
    const i = values.indexOf(s[key])
    set({ [key]: values[(i + 1) % values.length] } as Partial<typeof s>)
  }
  const switches: [keyof typeof s, string][] = [
    ['lineNumbers', 'Line numbers'],
    ['lineLabels', 'Line labels'],
    ['translationNotes', 'Translation notes'],
    ['healthOnEachLine', 'Health on each line'],
    ['highlightOpenComments', 'Highlight open comments'],
    ['suggestNextWords', 'Suggest next words'],
    ['splitIntoMilestones', 'Split into milestones'],
    ['keepBarsOnScreen', 'Keep bars on screen'],
  ]
  return (
    <SheetScreen title="Editor settings" sub="This file, on this phone" onClose={() => nav.goBack()}>
      <GroupLabel>Show</GroupLabel>
      <Group>
        {switches.map(([key, label]) => (
          <SwitchRow key={key} label={label} value={s[key] as boolean} onChange={(v) => set({ [key]: v } as Partial<typeof s>)} />
        ))}
      </Group>
      <GroupLabel>Choices</GroupLabel>
      <Group>
        <Row icon="tag" label="Key terms" right={s.keyTerms} rightIcon="chevron-right" onPress={() => cycle('keyTerms', ['Focused line', 'All lines', 'Off'])} />
        <Row icon="flag" label="Footnotes" right={s.footnotes} rightIcon="chevron-right" onPress={() => cycle('footnotes', ['Hidden', 'Shown'])} />
        <Row icon="arrow-left-right" label="Text direction" right={s.textDirection} rightIcon="chevron-right" onPress={() => cycle('textDirection', ['Automatic', 'Left to right', 'Right to left'])} />
        <LowMemoryRow />
      </Group>
    </SheetScreen>
  )
}

function LowMemoryRow() {
  const p = usePalette()
  const [isOpen, setOpen] = useState(false)
  return (
    <Pressable onPress={() => setOpen((o) => !o)} layout={{ minHeight: 54, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
      <Icon name="gauge" size={22} color={p.blue} />
      <View layout={{ flex: 1 }}>
        <T t="row" color={p.ink}>Low-memory mode</T>
        {isOpen ? <T t="rowSub" color={p.slate} layout={{ marginTop: 4 }}>Always on for phones: only the lines on screen are drawn, the dock is solid and cards are lighter. The layout stays the same.</T> : null}
      </View>
      <T t="rowRight" color={p.quiet}>On for phones</T>
      <Icon name="info" size={17} color={p.quiet} />
    </Pressable>
  )
}

// ------------------------------------------------------------------ connection and data

export function ConnectionSheet() {
  const p = usePalette()
  const store = useProject()
  const { session, isOnDisk } = useApp()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const s = store.settings
  const status = store.status
  const file = store.file(ui.fileId)
  const people = store.project.people
  const headline =
    status.kind === 'synced'
      ? `Synced ${ago(status.at)}`
      : status.kind === 'saving'
        ? 'Saving…'
        : status.kind === 'offline'
          ? status.waiting === 0
            ? 'Offline'
            : `Offline, ${plural(status.waiting, 'change', 'changes')} waiting`
          : "Couldn't send"
  const dot = status.kind === 'synced' ? p.leaf : status.kind === 'saving' ? p.quiet : status.kind === 'offline' ? p.amber : p.red
  const nextPerson = () => {
    const order = ['alice', 'bob', 'vera']
    const next = order[(order.indexOf(store.me.id) + 1) % order.length]!
    store.actAs(next)
    uiStore.stopSelecting()
  }
  const roleName = (r: string) => r[0]!.toUpperCase() + r.slice(1).replace(/_/g, ' ')
  return (
    <SheetScreen title="Connection and data" sub={`${file.book}, ${store.project.name}`} onClose={() => nav.goBack()}>
      <InfoCard>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot color={dot} size={10} />
          <T t="bodyStrong" color={p.ink} layout={{ flex: 1 }}>{headline}</T>
          <Pressable onPress={() => void store.syncNow()} layout={{ height: 36, justifyContent: 'center', paddingLeft: 8 }}>
            <T t="bodyStrong" color={store.isOnline ? p.blue : p.quiet}>Sync now</T>
          </Pressable>
        </View>
        <T t="hint" color={p.quiet}>Typing, validating and comments work offline and send later.</T>
        {isOnDisk ? null : (
          <T t="hint" color={p.red}>This phone's storage couldn't open, so your work stays only until the app closes. Stay online so it can send.</T>
        )}
      </InfoCard>
      <GroupLabel>Mobile data</GroupLabel>
      <Group>
        <SwitchRow icon="signal" label="Save mobile data" sub="Other Bibles, pictures and audio load only when you ask" value={s.saveMobileData} onChange={(v) => store.updateSettings({ saveMobileData: v })} />
        <Row icon="volume-2" label="Audio" sub="Only the part around what is playing" />
      </Group>
      <GroupLabel>On this phone</GroupLabel>
      <Group>
        <Row icon="hard-drive-download" label="Keep this file on this device" sub="Opens with no signal" right={s.keepFileOnDevice ? 'Kept' : size(file.sizeBytes)} rightStrong={!s.keepFileOnDevice} onPress={() => store.updateSettings({ keepFileOnDevice: !s.keepFileOnDevice })} />
        <Row icon="smartphone" label="Space used by Aquilla" right={size(file.sizeBytes + 600_000)} />
      </Group>
      <Hint>An iPhone can’t tell Wi-Fi from mobile data, so Save mobile data stays on until you turn it off.</Hint>
      <GroupLabel>{session.server.kind === 'sample' ? 'Sample project only' : 'Testing'}</GroupLabel>
      <Group>
        <SwitchRow icon="wifi-off" label="Pretend there is no signal" sub="To try working offline" value={session.pretendOffline} onChange={(v) => session.setPretendOffline(v)} />
        {session.server.kind === 'sample' ? <Row icon="user" label="Act as" sub="See what a Contributor or Viewer sees" right={`${store.me.name} (${roleName(people.find((x) => x.id === store.me.id)?.role ?? '')})`} onPress={nextPerson} /> : null}
      </Group>
    </SheetScreen>
  )
}

// ------------------------------------------------------------------ undo history, selection More, delete

export function UndoHistorySheet() {
  const p = usePalette()
  const store = useProject()
  const [, uiStore] = useUi()
  const nav = useNav()
  const entries = store.undoEntries
  return (
    <SheetScreen title="Undo history" sub="Your changes in this file, newest first" onClose={() => nav.goBack()}>
      {entries.length === 0 ? <Hint>Nothing to undo yet. Each change you make shows here.</Hint> : null}
      {entries.length > 0 ? (
        <Group>
          {entries.slice(0, 30).map((e) => (
            <Row
              key={e.id}
              label={e.label}
              sub={ago(e.at)}
              trailing={
                <Pressable
                  onPress={() => {
                    store.undoTo(e.id)
                    nav.goBack()
                    uiStore.toast('Undone to there.')
                  }}
                  layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 40 }}
                >
                  <Icon name="undo-2" size={18} color={p.blue} />
                  <T t="rowRightStrong" color={p.blue}>Undo to here</T>
                </Pressable>
              }
            />
          ))}
        </Group>
      ) : null}
    </SheetScreen>
  )
}

export function SelectionMoreSheet() {
  const store = useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const ids = [...(ui.selection ?? [])]
  const lines = ids.map((id) => store.line(id)).filter((l) => l !== undefined)
  const chapter = store.chapter(ui.chapterId)
  const verses = lines.map((l) => l.verse).filter((v): v is number => v !== undefined).sort((a, b) => a - b)
  const range = verses.length === 0 ? chapter.title : verses.length === 1 ? `${chapter.title}:${verses[0]}` : `${chapter.title}:${verses[0]}–${verses[verses.length - 1]}`
  const mineCount = lines.filter((l) => l.validations.some((v) => v.by === store.me.id)).length
  const emptyCount = lines.filter((l) => lineState(l) === 'empty').length
  const inOrder = [...lines].sort((a, b) => chapter.lineIds.indexOf(a.id) - chapter.lineIds.indexOf(b.id))
  const close = (then?: () => void) => {
    nav.goBack()
    then?.()
  }
  return (
    <SheetScreen title={plural(ids.length, 'line', 'lines')} sub={range} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="copy" label="Copy source" onPress={() => close(() => copyLines(uiStore, inOrder, 'source'))} />
        <Row icon="copy" label="Copy translation" onPress={() => close(() => copyLines(uiStore, inOrder, 'target'))} />
        <Row
          icon="sparkles"
          label="Translate with AI"
          sub="Only the ticked lines with no translation"
          disabledWhy={why(store, 'draftAI') ?? (emptyCount === 0 ? 'None of these lines are empty.' : undefined)}
          onPress={() =>
            close(() => {
              const r = store.draftWithAI(ids, 'empty-only')
              if (r.ok) uiStore.toast(`AI drafted ${plural(r.count ?? 0, 'line', 'lines')}`, { label: 'Undo', run: () => store.undo() })
              else uiStore.toast(r.reason)
            })
          }
        />
        <Row
          icon="check"
          label="Remove my validations"
          disabledWhy={why(store, 'validate') ?? (mineCount === 0 ? 'None of these are validated by you.' : undefined)}
          onPress={() =>
            close(() => {
              const r = store.unvalidate(ids)
              if (r.ok) uiStore.toast(`Removed my validation of ${plural(r.count ?? 0, 'line', 'lines')}`, { label: 'Undo', run: () => store.undo() })
              else uiStore.toast(r.reason)
            })
          }
        />
        <Row icon="volume-2" label="Validate audio" disabledWhy="No audio recorded on these lines yet." />
        <Row icon="users" label="Harmonize…" disabledWhy={why(store, 'assignWork') ?? undefined} onPress={() => elsewhere(nav, 'Harmonize', 'Leads make the ticked lines consistent with each other. Not built in this step.')} />
        <Row icon="play" label="Play selected" onPress={() => elsewhere(nav, 'Play selected', 'Playing is designed with listening (area 5).')} />
        <Row icon="list-checks" label="Tick every line in this chapter" onPress={() => close(() => uiStore.tickAll(store.chapterLines(ui.chapterId).map((l) => l.id)))} />
      </Group>
    </SheetScreen>
  )
}

export function ConfirmDeleteSheet() {
  const p = usePalette()
  const store = useProject()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const file = store.file(ui.fileId)
  return (
    <SheetScreen
      title={`Delete ${file.book}?`}
      onClose={() => nav.goBack()}
      pinned={
        <>
          <BigButton label="Cancel" onPress={() => nav.goBack()} />
          <Pressable
            onPress={() => {
              nav.goBack()
              uiStore.toast('Deleting is part of the file list (area 1). Nothing was deleted.')
            }}
            style={{ background: p.red, cornerRadius: 18 }}
            layout={{ flex: 1, height: 54, alignItems: 'center', justifyContent: 'center' }}
          >
            <T t="button" color="#FFFFFF">Delete</T>
          </Pressable>
        </>
      }
    >
      <T t="body" color={p.slate} layout={{ paddingHorizontal: 22 }}>It moves to Recently deleted, where a Maintainer can bring it back.</T>
    </SheetScreen>
  )
}
