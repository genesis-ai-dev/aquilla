'use no memo'
// The React Compiler would cache what this reads from the session and project stores, whose objects never change
// identity; it re-renders on every store change instead (useSession subscribes).

// Export on a phone (the NitroUI app's screens/io/ExportScreen.tsx, area 9): this file or the whole project, a format,
// what goes in (only validated lines, which chapters), a note when unvalidated lines are included, and one button at
// the bottom that opens the phone's share sheet with the file and its size (q223). Everything is made on the phone
// from the downloaded project, so it works offline. USFM is one book per file, so the whole project comes as one
// file only in the formats that can hold several.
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
  const files = Object.values(store.project.files)
  const [scope, setScope] = useState<Scope>('file')
  const [fileId, setFileId] = useState(startFile)
  const [format, setFormat] = useState<ExportFormat>('usfm')
  const [onlyValidated, setOnlyValidated] = useState(false)
  const [chapters, setChapters] = useState<'all' | string>('all')
  const [sharing, setSharing] = useState(false)
  const file = store.project.files[fileId] ?? files[0]!
  const chosen = FORMATS.find((f) => f.id === format)!
  const wholeOk = scope === 'file' || chosen.whole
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
  if (wholeOk && !loading && !failed) {
    if (scope === 'file') made = exportFile(sourceOf(file.id), format)
    else {
      const parts = files.map((f) => exportFile(sourceOf(f.id), format))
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

  const share = async () => {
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
          <RadioCard
            value={format}
            options={FORMATS.map((f) => ({ key: f.id, label: f.name, sub: f.sub, disabledWhy: scope === 'project' && !f.whole ? 'USFM is one book per file: export each book from This file.' : undefined }))}
            onChange={setFormat}
          />
        </View>
        <Group>
          <Row icon={LayoutGrid} title="More formats" sub="Word, subtitles, IDML and the rest" disabledWhy="The other formats are made by the server’s exporters, on a computer." />
        </Group>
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
        {!wholeOk ? <Hint icon={Info}>USFM holds one book per file. Choose This file, or another format for the whole project.</Hint> : null}
        {failed && failed.kind === 'failed' ? <Hint icon={CloudOff}>{failed.message}</Hint> : null}
      </ScrollBody>
      <View className="flex-row border-t border-border bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
        <Button size="lg" className="flex-1" isDisabled={!made || sharing} onPress={() => void share()}>
          {loading || sharing ? <Spinner size="sm" /> : <Icon icon={Share2} size={18} tone="accent-foreground" />}
          <Button.Label>{loading ? 'Getting the lines…' : made ? `Share about ${sizeWords(bytes)}` : failed ? 'Lines not on this phone' : 'Choose another format'}</Button.Label>
        </Button>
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
        <Text className="font-serif-strong text-[21px] leading-[30px] text-foreground">Export</Text>
        {sub ? (
          <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
    </View>
  )
}
