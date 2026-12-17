'use no memo'
// Area 9, Export on a phone: this file or the whole project, a format, what goes in (only validated lines, which
// chapters), a note when unvalidated lines are included, and one button that opens the phone's share sheet with
// the file and its size (q223). Everything is made on the phone from the downloaded project, so it works offline.
// USFM is one book per file, so the whole project comes as one file only in the formats that can hold several.

import { useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { byteSize, exportFile, type ExportFormat } from '../../data/export'
import { lineState, type Line } from '../../data/types'
import { shareFile } from '../../native/phone'
import { BigButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { Header, Page, Radio } from '../../ui/frame'
import { Hint } from '../../ui/sheet'
import { SettingGroup, SettingRow } from '../../ui/settingRows'
import { openChoice } from '../../ui/choice'
import { size } from '../../ui/format'
import type { IconName } from '../../ui/icons'
import { ToastView } from '../common'

const FORMATS: { id: ExportFormat; name: string; sub: string; icon: IconName; whole: boolean }[] = [
  { id: 'usfm', name: 'USFM', sub: 'For Paratext and Bible publishing', icon: 'file-text', whole: false },
  { id: 'text', name: 'Plain text', sub: 'Numbers and words', icon: 'file-text', whole: true },
  { id: 'html', name: 'Web page', sub: 'Reads like a printed page', icon: 'globe', whole: true },
  { id: 'tsv', name: 'Bilingual table', sub: 'Source and translation side by side', icon: 'file-text', whole: true },
]

export function ExportScreen() {
  const { projectId, fileId: startFile } = useParams('ProjectExport')
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const store = session.project && session.project.project.id === projectId ? session.project : undefined
  const files = store ? Object.values(store.project.files) : []
  const [scope, setScope] = useState<'file' | 'project'>('file')
  const [fileId, setFileId] = useState(startFile ?? files[0]?.id)
  const [format, setFormat] = useState<ExportFormat>('usfm')
  const [onlyValidated, setOnlyValidated] = useState(false)
  const [chapters, setChapters] = useState<'all' | string>('all')
  const name = session.projectById(projectId)?.name ?? store?.project.name ?? ''
  if (!store || !fileId)
    return (
      <Page>
        <Header title="Export" sub={name} onBack={() => nav.goBack()} />
        <Hint icon="cloud-off">Open the project once so its lines are on this phone; the export is made here.</Hint>
      </Page>
    )
  const file = store.project.files[fileId]!
  const chosen = FORMATS.find((f) => f.id === format)!
  const wholeOk = scope === 'file' || chosen.whole
  const keep = (l: Line) => (onlyValidated && lineState(l) !== 'validated' ? { ...l, target: '' } : l)
  const sourceOf = (fid: string) => {
    const f = store.project.files[fid]!
    const ids = scope === 'file' && chapters !== 'all' ? [chapters] : f.chapterIds
    return { file: f, chapters: ids.map((id) => ({ chapter: store.chapter(id), lines: store.chapterLines(id).map(keep) })) }
  }
  const made = wholeOk
    ? scope === 'file'
      ? exportFile(sourceOf(fileId), format)
      : (() => {
          const parts = files.map((f) => exportFile(sourceOf(f.id), format))
          return { fileName: `${name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-')}.${parts[0]!.fileName.split('.').pop()}`, mimeType: parts[0]!.mimeType, contents: parts.map((x) => x.contents).join('\n\n') }
        })()
    : undefined
  const bytes = made ? byteSize(made.contents) : 0
  const inScope = scope === 'file' ? [fileId] : files.map((f) => f.id)
  let unvalidated = 0
  for (const fid of inScope)
    for (const c of store.project.files[fid]!.chapterIds) {
      if (scope === 'file' && chapters !== 'all' && c !== chapters) continue
      const s = store.chapterStats(c)
      unvalidated += s.total - s.validated - s.empty
    }
  return (
    <Page>
      <Header title="Export" sub={scope === 'file' ? `${file.book} · ${name}` : name} onBack={() => nav.goBack()} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingTop: 4, paddingBottom: 24 }}>
          <View layout={{ paddingHorizontal: 14 }}>
            <Segmented options={[{ key: 'file', label: 'This file' }, { key: 'project', label: `Whole project (${files.length})` }]} value={scope} onChange={setScope} />
          </View>
          {scope === 'file' && files.length > 1 ? (
            <SettingGroup>
              <SettingRow icon="file-text" label="File" right={file.book} chevron onPress={() => openChoice(nav, { title: 'Which file', value: fileId, options: files.map((f) => ({ key: f.id, label: f.book })) }, (k) => { setFileId(k); setChapters('all') })} />
            </SettingGroup>
          ) : null}
          <T t="section" color={p.quiet} layout={{ marginTop: 14, marginBottom: 8, marginHorizontal: 22 }}>Format</T>
          <SettingGroup>
            {FORMATS.map((f) => (
              <SettingRow key={f.id} icon={f.icon} label={f.name} sub={f.sub} locked={scope === 'project' && !f.whole ? 'USFM is one book per file: export each book from This file.' : undefined} onPress={() => setFormat(f.id)} />
            )).map((row, i) => (
              <View key={i} layout={{ flexDirection: 'row', alignItems: 'center' }}>
                <View layout={{ flex: 1 }}>{row}</View>
                <View layout={{ paddingRight: 16 }}>
                  <Radio on={FORMATS[i]!.id === format} />
                </View>
              </View>
            ))}
            <SettingRow icon="layout-grid" label="More formats" sub="Word, subtitles, IDML and the rest" info="The other formats are made by the server’s exporters, on a computer." computer />
          </SettingGroup>
          <T t="section" color={p.quiet} layout={{ marginTop: 14, marginBottom: 8, marginHorizontal: 22 }}>What goes in</T>
          <SettingGroup>
            <SettingRow label="Only validated lines" sub={onlyValidated ? 'Other lines go out empty' : 'All lines, checked or not'} value={onlyValidated} onChange={setOnlyValidated} />
            {scope === 'file' ? (
              <SettingRow
                label="Chapters"
                right={chapters === 'all' ? 'All' : store.chapter(chapters).title}
                chevron
                onPress={() => openChoice(nav, { title: 'Chapters', value: chapters, options: [{ key: 'all', label: 'All' }, ...file.chapterIds.map((c) => ({ key: c, label: store.chapter(c).title }))] }, setChapters)}
              />
            ) : null}
          </SettingGroup>
          {!onlyValidated && unvalidated > 0 ? (
            <SettingGroup>
              <SettingRow icon="circle-alert" iconColor={p.amber} label={`${unvalidated} line${unvalidated === 1 ? ' isn’t' : 's aren’t'} validated yet`} sub="They’re included" info="Turn on “Only validated lines” to leave them out. Open validation flags never block an export." />
            </SettingGroup>
          ) : null}
          {!wholeOk ? <Hint icon="info">USFM holds one book per file. Choose This file, or another format for the whole project.</Hint> : null}
        </ScrollViewContent>
      </ScrollView>
      <View layout={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 14, flexDirection: 'row' }}>
        <BigButton
          icon="share"
          label={made ? `Share about ${size(bytes)}` : 'Choose another format'}
          tone="primary"
          isDisabled={!made}
          onPress={() => {
            if (!made) return
            if (!shareFile(made.fileName, made.contents, made.mimeType, scope === 'file' ? `${file.targetBook}, ${file.targetLanguage}` : name)) uiStore.toast('Couldn’t open the phone’s share sheet.')
          }}
        />
      </View>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}
