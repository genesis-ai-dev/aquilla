'use no memo'
// The React Compiler would cache what this reads from the session and project stores, whose objects never change
// identity; it re-renders on every store change instead (useSession subscribes).

// Export on a phone (the NitroUI app's screens/io/ExportScreen.tsx, area 9): this file or the whole project, a format,
// what goes in (only validated lines, which chapters), a note when unvalidated lines are included, and one button at
// the bottom that opens the phone's share sheet with the file and its size (q223). Everything is made on the phone
// from the downloaded project, so it works offline. USFM is one book per file, so the whole project comes as one
// file only in the formats that can hold several. More formats (Word, subtitles, XLIFF and the rest) are made by the
// website's own exporters, one file at a time (data/exportMore.ts); the original USFM by the server's exporter.
//
// Params: projectId, and optionally fileId to start with that file chosen.

import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Spinner, Tabs } from 'heroui-native'
import { ChevronLeft, CircleAlert, CloudOff, FileText, Info, LayoutGrid, Share2 } from 'lucide-react-native'
import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon } from '../../components/Icon'
import { Group, GroupLabel, Hint, Row, SwitchRow } from '../../components/rows'
import { RadioCard, useChoice } from '../../components/settings/parts'
import { notify } from '../../components/toast'
import { sizeWords } from '../../data/audio'
import { byteSize, exportFile, type ExportedFile, type ExportFormat } from '../../data/export'
import { cellsForExport, exportBaseName, makeMore, MORE_FORMATS, MORE_ON_COMPUTER, moreFormat, type MadeFile, type MoreFormat } from '../../data/exportMore'
import { zipFiles } from '../../data/zip'
import type { ProjectStore } from '../../data/store'
import { fileTitle, lineState, type Line } from '../../data/types'
import { shareFile } from '../../platform/files'
import { useSession } from '../../state/app'

const FORMATS: { id: ExportFormat; name: string; sub: string; whole: boolean }[] = [
  { id: 'usfm', name: 'USFM', sub: 'For Paratext and Bible publishing', whole: false },
  { id: 'text', name: 'Plain text', sub: 'Numbers and words', whole: true },
  { id: 'html', name: 'Web page', sub: 'Reads like a printed page', whole: true },
  { id: 'tsv', name: 'Bilingual table', sub: 'Source and translation side by side', whole: true },
]

type Scope = 'file' | 'project'
/** The four made from the phone's copy, or one of More formats. */
type Chosen = ExportFormat | 'more'

export default function ExportPage() {
  const { projectId, fileId: startFile } = useLocalSearchParams<{ projectId: string; fileId?: string }>()
  const session = useSession()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const store = session.open.kind === 'open' && session.open.projectId === projectId ? session.project : undefined
  const name = session.projectById(projectId)?.name ?? store?.project.name ?? ''
  // Opened from a link, or the app reloaded on this page: open the project (from this phone when it is kept here)
  useEffect(() => {
    if (!store) void session.openProject(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])
  const files = store ? Object.values(store.project.files) : []
  if (!store || files.length === 0) {
    const failed = session.open.kind === 'failed' && session.open.projectId === projectId ? session.open.message : undefined
    return (
      <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
        <Stack.Screen options={{ headerShown: false }} />
        <Header sub={name} onBack={() => router.back()} />
        <View className="px-4">
          {failed ? (
            <Hint icon={CloudOff}>{`${failed} The export is made on this phone, from its copy of the project.`}</Hint>
          ) : store ? (
            <Hint>This project has no files to export yet.</Hint>
          ) : (
            <View className="items-center p-8">
              <Spinner />
            </View>
          )}
        </View>
      </View>
    )
  }
  return <Export store={store} name={name} startFile={startFile && store.project.files[startFile] ? startFile : files[0]!.id} />
}

function Export({ store, name, startFile }: { store: ProjectStore; name: string; startFile: string }) {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const choice = useChoice()
  const session = useSession()
  const files = Object.values(store.project.files)
  const [scope, setScope] = useState<Scope>('file')
  const [fileId, setFileId] = useState(startFile)
  const [format, setFormat] = useState<Chosen>('usfm')
  const [more, setMore] = useState<MoreFormat>('docx')
  const [onlyValidated, setOnlyValidated] = useState(false)
  const [chapters, setChapters] = useState<'all' | string>('all')
  const [sharing, setSharing] = useState(false)
  const file = store.project.files[fileId] ?? files[0]!
  const isMore = format === 'more'
  const chosen = FORMATS.find((f) => f.id === format)
  const moreInfo = moreFormat(more)
  const wholeOk = scope === 'file' || (chosen?.whole ?? false)
  // The organization's export floor (the website's canExport); the file as uploaded is the server's own copy, which
  // needs Maintainer unless the organization lowered the floor (canDownloadOriginals)
  const exportWhy = !store.can('export') ? store.whyNot('export') : isMore && moreInfo.server && !store.can('downloadOriginal') ? store.whyNot('downloadOriginal') : undefined
  const inScope = scope === 'file' ? [file.id] : files.map((f) => f.id)

  // Each file's lines come down after the file list: the ones this export needs are asked for now
  const states = inScope.map((id) => store.fileState(id))
  const waitingKey = inScope.filter((_, i) => states[i]!.kind === 'waiting').join(',')
  useEffect(() => {
    for (const id of waitingKey ? waitingKey.split(',') : []) void store.loadFile(id)
  }, [waitingKey, store])
  const loading = states.some((s) => s.kind === 'waiting' || s.kind === 'loading')
  const failed = states.find((s) => s.kind === 'failed')

  const chapterIdsOf = (fid: string) => {
    const f = store.project.files[fid]!
    return scope === 'file' && chapters !== 'all' && f.chapterIds.includes(chapters) ? [chapters] : f.chapterIds
  }
  const keep = (l: Line) => (onlyValidated && lineState(l) !== 'validated' ? { ...l, target: '' } : l)
  const sourceOf = (fid: string) => ({
    file: store.project.files[fid]!,
    chapters: chapterIdsOf(fid).map((id) => ({ chapter: store.chapter(id), lines: store.chapterLines(id).map(keep) })),
  })
  let made: ExportedFile | undefined
  if (chosen && wholeOk && !loading && !failed) {
    if (scope === 'file') made = exportFile(sourceOf(file.id), chosen.id)
    else {
      const parts = files.map((f) => exportFile(sourceOf(f.id), chosen.id))
      const ext = parts[0]!.fileName.split('.').pop()
      const base = name.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().replace(/\s+/g, '-') || 'Project'
      made = { fileName: `${base}.${ext}`, mimeType: parts[0]!.mimeType, contents: parts.map((x) => x.contents).join('\n\n') }
    }
  }
  const bytes = made ? byteSize(made.contents) : 0
  let unvalidated = 0
  for (const fid of inScope)
    for (const c of chapterIdsOf(fid)) {
      const s = store.chapterStats(c)
      unvalidated += s.total - s.validated - s.empty
    }

  // More formats are made when Share is pressed: some need the server (timings, or the original USFM)
  const shareMore = async () => {
    if (sharing) return
    setSharing(true)
    const title = `${fileTitle(file)}, ${file.targetLanguage}`
    const base = exportBaseName(fileTitle(file), file.targetLanguage) + (chapters !== 'all' ? `-${store.chapter(chapters).number}` : '')
    try {
      let out: MadeFile
      if (moreInfo.server) {
        if (!session.canReach || !session.server.exportSourceFile) throw new Error('The original USFM is made by the server: this needs a connection.')
        const chapter = chapters !== 'all' ? store.chapter(chapters).number : undefined
        out = { fileName: `${base}.SFM`, mimeType: moreInfo.mime, text: await session.server.exportSourceFile(store.project.id, file.id, { validatedOnly: onlyValidated, chapter, lane: store.laneOf(file.id)?.tag }) }
      } else {
        // The server's rows bring timings and formatting; without a connection the phone's own lines still make the file
        const fromServer = !!session.server.fileRows
        const rows = fromServer && session.canReach ? await session.server.fileRows!(store.project.id, file.id).catch(() => undefined) : undefined
        if (moreInfo.timed && fromServer && !rows) throw new Error('Subtitles need a connection: their timings are read from the server.')
        const lines = chapterIdsOf(file.id).flatMap((c) => store.chapterLines(c))
        out = await makeMore(more as Exclude<MoreFormat, 'usfm-original'>, cellsForExport(file.id, lines, rows), {
          baseName: base,
          fileTitle: fileTitle(file),
          file,
          validatedOnly: onlyValidated,
          zip: zipFiles,
        })
      }
      if (!(await shareFile(out.fileName, out.text ?? out.bytes!, out.mimeType, title))) notify('Couldn’t open the phone’s share sheet.')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'The file couldn’t be made.')
    } finally {
      setSharing(false)
    }
  }
  const pickMore = () =>
    choice.open({ title: 'More formats', value: isMore ? more : undefined, options: [...MORE_FORMATS.map((f) => ({ key: f.id as string, label: f.name, sub: f.sub })), { key: 'computer', label: 'InDesign, PDF, audio', sub: 'Made on a computer', disabledWhy: MORE_ON_COMPUTER }] }, (k) => {
      setMore(k as MoreFormat)
      setFormat('more')
    })
  const share = async () => {
    if (exportWhy) return notify(exportWhy)
    if (isMore) return shareMore()
    if (!made || sharing) return
    setSharing(true)
    const ok = await shareFile(made.fileName, made.contents, made.mimeType, scope === 'file' ? `${fileTitle(file)}, ${file.targetLanguage}` : name)
    setSharing(false)
    if (!ok) notify('Couldn’t open the phone’s share sheet.')
  }
  const pickFile = () =>
    choice.open({ title: 'Which file', value: file.id, options: files.map((f) => ({ key: f.id, label: fileTitle(f) })) }, (k) => {
      setFileId(k)
      setChapters('all')
    })
  const pickChapters = () =>
    choice.open({ title: 'Chapters', value: chapters, options: [{ key: 'all', label: 'All' }, ...file.chapterIds.map((c) => ({ key: c, label: store.chapter(c).title }))] }, setChapters)

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <Stack.Screen options={{ headerShown: false }} />
      <Header sub={scope === 'file' ? `${fileTitle(file)} · ${name}` : name} onBack={() => router.back()} />
      <ScrollBody>
        <Tabs value={scope} onValueChange={(v) => setScope(v as Scope)}>
          <Tabs.List className="w-full">
            <Tabs.Indicator />
            <Tabs.Trigger value="file" className="flex-1">
              <Tabs.Label>This file</Tabs.Label>
            </Tabs.Trigger>
            <Tabs.Trigger value="project" className="flex-1">
              <Tabs.Label numberOfLines={1}>{`Whole project (${files.length})`}</Tabs.Label>
            </Tabs.Trigger>
          </Tabs.List>
        </Tabs>
        {scope === 'file' && files.length > 1 ? (
          <Group>
            <Row icon={FileText} title="File" right={fileTitle(file)} next onPress={pickFile} />
          </Group>
        ) : null}
        <View className="gap-1.5">
          <GroupLabel>Format</GroupLabel>
          <RadioCard<Chosen>
            value={format}
            options={[
              ...FORMATS.map((f) => ({ key: f.id as Chosen, label: f.name, sub: f.sub, disabledWhy: scope === 'project' && !f.whole ? 'USFM is one book per file: export each book from This file.' : undefined })),
              {
                key: 'more' as Chosen,
                label: isMore ? moreInfo.name : 'More formats',
                sub: isMore ? moreInfo.sub : 'Word, subtitles, XLIFF and the rest',
                disabledWhy: scope === 'project' ? 'More formats are made one file at a time on a phone: choose This file.' : undefined,
              },
            ]}
            onChange={(k) => (k === 'more' ? pickMore() : setFormat(k))}
          />
        </View>
        {isMore && scope === 'file' ? (
          <Group>
            <Row icon={LayoutGrid} title="Format" right={moreInfo.name} next onPress={pickMore} />
          </Group>
        ) : null}
        <Group label="What goes in">
          <SwitchRow title="Only validated lines" sub={onlyValidated ? 'Other lines go out empty' : 'All lines, checked or not'} value={onlyValidated} onChange={setOnlyValidated} />
          {scope === 'file' ? <Row title="Chapters" right={chapters === 'all' ? 'All' : store.chapter(chapters).title} next onPress={pickChapters} /> : null}
        </Group>
        {!onlyValidated && unvalidated > 0 && !loading ? (
          <Group>
            <Row
              icon={CircleAlert}
              title={`${unvalidated} line${unvalidated === 1 ? ' isn’t' : 's aren’t'} validated yet`}
              sub="They’re included"
              onPress={() => notify('Turn on “Only validated lines” to leave them out. Open validation flags never block an export.')}
            />
          </Group>
        ) : null}
        {!wholeOk && !isMore ? <Hint icon={Info}>USFM holds one book per file. Choose This file, or another format for the whole project.</Hint> : null}
        {isMore && scope === 'project' ? <Hint icon={Info}>More formats are made one file at a time on a phone. Choose This file.</Hint> : null}
        {isMore && scope === 'file' && (moreInfo.server || moreInfo.timed) && !session.canReach && session.server.kind === 'http' ? <Hint icon={CloudOff}>{moreInfo.server ? 'The server makes this one: it needs a connection.' : 'Subtitle timings come from the server: this needs a connection.'}</Hint> : null}
        {failed && failed.kind === 'failed' ? <Hint icon={CloudOff}>{failed.message}</Hint> : null}
        {exportWhy ? <Hint icon={Info}>{exportWhy}</Hint> : null}
      </ScrollBody>
      <View className="flex-row border-t border-border bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        {isMore ? (
          <Button size="lg" className="flex-1" isDisabled={sharing || loading || !!failed || scope === 'project' || !!exportWhy} onPress={() => void share()}>
            {loading || sharing ? <Spinner size="sm" /> : <Icon icon={Share2} size={18} tone="accent-foreground" />}
            <Button.Label>{exportWhy ? 'Export isn’t open to your role' : loading ? 'Getting the lines…' : sharing ? 'Making the file…' : scope === 'project' ? 'Choose This file' : `Share as ${moreInfo.ext.toUpperCase()}`}</Button.Label>
          </Button>
        ) : (
          <Button size="lg" className="flex-1" isDisabled={!made || sharing || !!exportWhy} onPress={() => void share()}>
            {loading || sharing ? <Spinner size="sm" /> : <Icon icon={Share2} size={18} tone="accent-foreground" />}
            <Button.Label>{exportWhy ? 'Export isn’t open to your role' : loading ? 'Getting the lines…' : made ? `Share about ${sizeWords(bytes)}` : failed ? 'Lines not on this phone' : 'Choose another format'}</Button.Label>
          </Button>
        )}
      </View>
      {choice.sheet}
    </View>
  )
}

/** A short page of choices, not a list: a plain ScrollView. */
function ScrollBody({ children }: { children: ReactNode }) {
  return (
    <ScrollView className="flex-1" contentContainerClassName="gap-4 px-4 pb-6 pt-1" keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  )
}

function Header({ sub, onBack }: { sub?: string; onBack: () => void }) {
  return (
    <View className="h-16 flex-row items-center gap-2 px-2">
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} className="h-12 w-12 items-center justify-center">
        <Icon icon={ChevronLeft} size={26} tone="foreground" />
      </Pressable>
      <View className="min-w-0 flex-1">
        <Text className="font-sans text-[21px] font-semibold leading-7 text-foreground">Export</Text>
        {sub ? (
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
    </View>
  )
}
