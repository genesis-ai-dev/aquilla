'use no memo'
// The React Compiler would cache what this reads from the session and project stores, whose objects never change
// identity; it re-renders on every store change instead (useSession subscribes).

// Area 9, Import on a phone (q222: short steps), as the NitroUI app's screens/io/ImportScreen: What → File → Into →
// Review → Done. A translation file (USFM or plain text) comes in as proposals (q226): every line arrives "not
// validated yet"; a line that differs shows both versions; a validated line keeps its words unless the person ticks
// it. One Undo takes it all back. The file comes from the phone's own picker or is pasted, for phones that can't pick.
// A new source text goes through SourceImport.tsx; recordings through RecordingsImport.tsx.

import { LegendList } from '@legendapp/list/react-native'
import { useRouter } from 'expo-router'
import { Button, Card, Checkbox, Spinner, Tabs } from 'heroui-native'
import type { LucideIcon } from 'lucide-react-native'
import { BookA, BookImage, BookOpen, Captions, Check, CloudDownload, Copy, FileText, FolderOpen, Globe, Languages, Library, Link2, StickyNote, Table2, Undo2, Upload, Video } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { byteSize } from '../../data/export'
import { matchTranslation, readTranslation, tickedAtFirst, type Matched, type ReadFile } from '../../data/importText'
import type { ProjectStore } from '../../data/store'
import { fileTitle, lineState } from '../../data/types'
import { pickFiles } from '../../platform/files'
import { useApp, useSession } from '../../state/app'
import { openFile } from '../../state/open'
import { Icon } from '../Icon'
import { Group, GroupLabel, Hint, Row } from '../rows'
import { bytes, RadioCard, SearchBox } from '../settings/parts'
import { notify } from '../toast'
import { chosenKind, counts, importKinds, matchWord, NO_PICKER, NO_VERSES, PASTED, pickedTextProblem, plural, shownMatches, tickAll, type ImportKind } from './logic'
import { RecordingsImport } from './RecordingsImport'
import { SourceImport, type SourceStart } from './SourceImport'
import { DoneMessage, Footer, ImportHeader, StepBar, StepTitle, useHardwareBack, usePaste } from './StepBar'

const STEPS = ['What', 'File', 'Into', 'Review', 'Done'] as const
const COMPUTER = 'On the computer for now'

/**
 * The laptop's Specialized importers. Since Dec 16 they run on the phone through the website's own readers, as new
 * source text (SourceImport); `start` is where each one opens, and InDesign stays on a computer.
 */
const SPECIALIZED: { title: string; what: string; icon: LucideIcon; start?: SourceStart; computer?: string }[] = [
  { title: 'Paratext project', what: 'A whole project (.zip), with its books', icon: BookOpen, start: 'paratext' },
  { title: 'Word document', what: 'DOCX, with headings and footnotes', icon: FileText, start: 'phone' },
  { title: 'Subtitles', what: 'SRT or VTT, with their timing', icon: Captions, start: 'phone' },
  { title: 'Spreadsheet', what: 'CSV or TSV, a column per language', icon: Table2, start: 'phone' },
  { title: 'Biblica IDML', what: 'InDesign stories', icon: BookImage, computer: 'InDesign files are read on a computer: they keep their layout for the way back.' },
  { title: 'Open Bible Stories', what: 'The 50 stories from Door43, with pictures', icon: BookA, start: 'obs' },
  { title: 'Notes and markdown', what: 'Markdown files as lines', icon: StickyNote, start: 'phone' },
]

/**
 * The page for /import/[projectId]: waits for the project to be on the phone, then the flow. A source import runs
 * outside the project's store: sending it reads the project again (the store is closed and opened under it).
 */
export function ImportScreen({ projectId, fileId }: { projectId: string; fileId?: string }) {
  const session = useSession()
  const router = useRouter()
  const [sub, setSub] = useState<'source' | 'recordings' | undefined>(undefined)
  const [start, setStart] = useState<SourceStart | undefined>(undefined)
  const openSub = (s: 'source' | 'recordings', from?: SourceStart) => {
    setStart(from)
    setSub(s)
  }
  const open = session.open
  const store = session.project && session.project.project.id === projectId ? session.project : undefined
  const downloading = open.kind === 'downloading' && open.projectId === projectId
  useEffect(() => {
    if (!store && !downloading) void session.openProject(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, projectId])
  if (sub === 'source') return <SourceImport projectId={projectId} start={start} onBack={() => setSub(undefined)} />
  if (!store)
    return (
      <View className="flex-1 bg-background">
        <ImportHeader title="Import" sub={session.projectById(projectId)?.name} onBack={() => router.back()} />
        <View className="gap-3 px-4 pt-2">
          {downloading ? <Spinner size="sm" /> : null}
          <Hint>Open the project once so its lines are on this phone; a translation is matched to them here.</Hint>
        </View>
      </View>
    )
  const startFile = fileId && store.project.files[fileId] ? fileId : undefined
  if (sub === 'recordings') return <RecordingsImport projectId={projectId} fileId={startFile} onBack={() => setSub(undefined)} />
  return <ImportFlow store={store} projectId={projectId} startFile={startFile} onSub={openSub} />
}

function ImportFlow({ store, projectId, startFile, onSub }: { store: ProjectStore; projectId: string; startFile?: string; onSub: (s: 'source' | 'recordings', from?: SourceStart) => void }) {
  const session = useSession()
  const { ui } = useApp()
  const router = useRouter()
  const paste = usePaste()
  const [step, setStep] = useState(startFile ? 1 : 0)
  const [fileName, setFileName] = useState('')
  const [size, setSize] = useState(0)
  const [read, setRead] = useState<ReadFile | undefined>(undefined)
  const [into, setInto] = useState<string | undefined>(startFile)
  const [matched, setMatched] = useState<Matched | undefined>(undefined)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [view, setView] = useState<'all' | 'check'>('all')
  const [done, setDone] = useState<{ count: number; label: string } | undefined>(undefined)
  const [kind, setKind] = useState<ImportKind>('source')
  const [filter, setFilter] = useState('')
  const [matching, setMatching] = useState(false)
  const name = session.projectById(projectId)?.name ?? store.project.name
  const files = Object.values(store.project.files)

  const back = () => (step === 0 || step === 4 || (startFile && step === 1) ? router.back() : setStep(step === 3 && startFile ? 1 : step - 1))
  useHardwareBack(step > 0 && step < 4 && !(startFile && step === 1), back)

  // A file that isn't on the phone yet is read first, so its lines can be matched
  const match = async (r: ReadFile, fileId: string) => {
    if (store.fileState(fileId).kind !== 'ready') {
      setMatching(true)
      const loaded = await store.loadFile(fileId)
      setMatching(false)
      if (!loaded.ok) return notify(loaded.reason)
    }
    const f = store.project.files[fileId]
    if (!f) return
    const m = matchTranslation(r, f.chapterIds.map((c) => ({ number: store.chapter(c).number, lines: store.chapterLines(c) })), (l) => lineState(l) === 'validated')
    setMatched(m)
    setTicked(new Set(m.matches.filter(tickedAtFirst).map((x) => x.line.id)))
    setView('all')
    setStep(3)
  }
  const took = (n: string, text: string) => {
    const r = readTranslation(n, text)
    if (!r.verses.length) return notify(NO_VERSES)
    setFileName(n)
    setSize(byteSize(text))
    setRead(r)
    if (into) void match(r, into)
    else setStep(2)
  }
  const pastePrompt = () => paste.open({ title: 'Paste the translation', placeholder: '1:1 Feliz el hombre…', hint: 'USFM, or one verse per line like “1:1 words”.' }, (t) => took(PASTED, t))
  const choose = async () => {
    const picked = await pickFiles(['text/*', 'application/octet-stream', '*/*'], false)
    if (picked === undefined) return notify(NO_PICKER, { label: 'Paste', run: pastePrompt })
    const f = picked[0]
    if (!f) return
    const problem = pickedTextProblem(f)
    if (problem) return notify(problem)
    took(f.name, f.text)
  }
  const bringIn = () => {
    if (!matched || !into) return
    const items = matched.matches.filter((x) => ticked.has(x.line.id)).map((x) => ({ lineId: x.line.id, text: x.text }))
    const r = store.importTranslation(items, fileName)
    if (!r.ok) return notify(r.reason)
    setDone({ count: r.count ?? items.length, label: store.undoEntries[0]?.label ?? '' })
    setStep(4)
  }

  const kinds = importKinds({
    sample: session.server.kind === 'sample',
    importSourceWhy: store.can('importSource') ? undefined : store.whyNot('importSource'),
    editTranslationWhy: store.can('editTranslation') ? undefined : store.whyNot('editTranslation'),
    canRecord: !!session.audio?.canRecord,
  })
  const chosen = chosenKind(kinds, kind)
  // The specialized importers make new source files: who can't add source text sees why on each
  const sourceWhy = kinds.find((k) => k.key === 'source')?.why
  const source = (from: SourceStart) => () => (sourceWhy ? notify(sourceWhy) : onSub('source', from))
  const upload = () => {
    if (!chosen) return notify(kinds[1]!.why ?? 'You can’t import into this project.')
    if (chosen.key === 'translation') setStep(1)
    else onSub(chosen.key)
  }

  const target = into ? store.project.files[into] : undefined
  const header = (
    <>
      <ImportHeader title={step === 0 ? 'Import' : 'Import a translation'} sub={target ? `${fileTitle(target)} · ${name}` : name} onBack={back} />
      <StepBar steps={STEPS} at={step} />
    </>
  )

  // ---- Review: the counts, All / To check, and a card per line to tick (a list, so a whole book scrolls smoothly)
  if (step === 3 && matched && target) {
    const c = counts(matched)
    const shown = shownMatches(matched, view)
    const toggle = (lineId: string) =>
      setTicked((t) => {
        const n = new Set(t)
        if (n.has(lineId)) n.delete(lineId)
        else n.add(lineId)
        return n
      })
    const summary = (
      <View className="gap-3 px-4 pb-2 pt-1">
        <Card className="flex-row items-center gap-3.5">
          <Icon icon={Languages} size={24} tone="accent" />
          <View className="min-w-0 flex-1">
            <Card.Title numberOfLines={1}>{`${fileName} → ${fileTitle(target)}`}</Card.Title>
            <Card.Description>{`${target.targetLanguage} · ${plural(read?.verses.length ?? 0, 'line')} read · ${bytes(size)}`}</Card.Description>
          </View>
        </Card>
        <Group>
          <Row title="New, the line is empty" right={String(c.new)} />
          <Row title="Different from what’s there" trailing={<Text className={`font-sans text-sm font-semibold leading-5 ${c.different ? 'text-warning' : 'text-muted'}`}>{String(c.different)}</Text>} />
          <Row title="Already there, the same" right={String(c.same)} />
          <Row title="Not matched" sub={`${matched.noLine.length} in the file with no line here · ${matched.notInFile.length} here not in the file`} right={String(matched.noLine.length + matched.notInFile.length)} />
        </Group>
        <View className="flex-row items-center gap-2">
          <View className="flex-1">
            <Tabs value={view} onValueChange={(v) => setView(v as 'all' | 'check')}>
              <Tabs.List className="w-full">
                <Tabs.Indicator />
                <Tabs.Trigger value="all" className="flex-1">
                  <Tabs.Label numberOfLines={1}>{`All ${matched.matches.length}`}</Tabs.Label>
                </Tabs.Trigger>
                <Tabs.Trigger value="check" className="flex-1">
                  <Tabs.Label numberOfLines={1}>{`To check ${c.different}`}</Tabs.Label>
                </Tabs.Trigger>
              </Tabs.List>
            </Tabs>
          </View>
          <Button variant="ghost" size="sm" onPress={() => setTicked(tickAll(matched, ticked))}>
            {ticked.size ? 'Untick all' : 'Tick all'}
          </Button>
        </View>
      </View>
    )
    return (
      <View className="flex-1 bg-background">
        {header}
        <LegendList
          data={shown}
          keyExtractor={(m) => m.line.id}
          estimatedItemSize={120}
          extraData={ticked}
          ListHeaderComponent={summary}
          contentContainerStyle={{ paddingBottom: 16 }}
          ListEmptyComponent={<Hint>No lines differ from what’s there.</Hint>}
          renderItem={({ item: m }) => {
            const on = ticked.has(m.line.id)
            const same = m.kind === 'same'
            return (
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on, disabled: same }} disabled={same} onPress={() => toggle(m.line.id)} className="mx-4 mb-2 active:opacity-80">
                <Card className="gap-1.5">
                  <View className="flex-row items-center gap-2.5">
                    {same ? <Icon icon={Check} size={18} /> : <Checkbox isSelected={on} onSelectedChange={() => toggle(m.line.id)} />}
                    <Text className="flex-1 font-sans text-base font-semibold leading-6 text-accent">{`${fileTitle(target)} ${m.chapter}:${m.line.verse}`}</Text>
                    <Text className={`font-sans text-sm leading-5 ${m.kind === 'different' ? 'text-warning' : 'text-muted'}`}>{matchWord(m)}</Text>
                  </View>
                  <Text className="font-sans text-sm leading-5 text-muted">{m.line.source}</Text>
                  {m.kind === 'different' ? <Text className="font-sans text-sm leading-5 text-muted">{`Now: ${m.line.target}`}</Text> : null}
                  <Text className={`font-sans text-base leading-6 ${same ? 'text-muted' : 'text-foreground'}`}>{m.text}</Text>
                </Card>
              </Pressable>
            )
          }}
        />
        <Footer>
          <Button size="lg" className="flex-1" isDisabled={!ticked.size} onPress={bringIn}>
            {ticked.size ? `Propose ${plural(ticked.size, 'line')}` : 'Tick lines to bring in'}
          </Button>
        </Footer>
      </View>
    )
  }

  return (
    <View className="flex-1 bg-background">
      {header}
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pb-8 pt-1" keyboardShouldPersistTaps="handled">
        {step === 0 ? (
          <>
            {/* Dec 12: the laptop's Import window — the three choices as radio cards, then format tiles */}
            <StepTitle>What are you importing?</StepTitle>
            <RadioCard value={chosen?.key ?? kind} options={kinds.map((k) => ({ key: k.key, label: k.title, sub: k.sub, disabledWhy: k.why }))} onChange={setKind} />
            <GroupLabel>Most popular</GroupLabel>
            <View className="flex-row flex-wrap gap-2">
              <Tile icon={Upload} title="Upload files" sub={chosen?.key === 'recordings' ? 'MP3, WAV, M4A…' : 'USFM, TXT…'} onPress={upload} />
              <Tile icon={CloudDownload} title="Google Drive" beta sub={COMPUTER} />
              <Tile icon={Library} title="eBible corpus" sub={COMPUTER} />
              <Tile icon={Globe} title="Bible API" sub="Open translations, by book" onPress={source('bible')} />
              <Tile icon={Video} title="YouTube video" sub={COMPUTER} />
              <Tile icon={Link2} title="From another project" sub="Share its source" onPress={source('link')} />
            </View>
            <GroupLabel>Specialized</GroupLabel>
            <SearchBox value={filter} onChange={setFilter} placeholder="Filter importers" />
            <Group>
              {SPECIALIZED.filter((x) => !filter.trim() || `${x.title} ${x.what}`.toLowerCase().includes(filter.trim().toLowerCase())).map((x) => (
                <Row key={x.title} icon={x.icon} title={x.title} sub={x.what} next={!x.computer && !sourceWhy} disabledWhy={x.computer ?? sourceWhy} onPress={x.start ? source(x.start) : undefined} />
              ))}
            </Group>
          </>
        ) : null}

        {step === 1 ? (
          <>
            <StepTitle>Upload files</StepTitle>
            <Group>
              <Row icon={FolderOpen} title="Choose a file on this phone" sub="USFM (.usfm, .sfm) or plain text (.txt)" next onPress={() => void choose()} />
              <Row icon={Copy} title="Paste the text" sub="For when the file is in a message or email" next onPress={pastePrompt} />
            </Group>
            <Hint>A translation in Word, subtitles or another format is matched to lines on a computer for now. As new source text they come in here: Import → New source text.</Hint>
            {matching ? <Spinner size="sm" /> : null}
          </>
        ) : null}

        {step === 2 && read ? (
          <>
            <StepTitle>Which file does it translate?</StepTitle>
            <Group>
              {files.map((f) => (
                <Row
                  key={f.id}
                  icon={FileText}
                  title={fileTitle(f)}
                  sub={plural(f.chapterIds.length, 'chapter')}
                  right={into === f.id ? 'Chosen' : undefined}
                  next
                  onPress={() => {
                    setInto(f.id)
                    void match(read, f.id)
                  }}
                />
              ))}
            </Group>
            {matching ? (
              <View className="flex-row items-center gap-2 px-1">
                <Spinner size="sm" />
                <Text className="font-sans text-sm leading-5 text-muted">Getting this file’s lines…</Text>
              </View>
            ) : null}
          </>
        ) : null}

        {step === 4 && done ? <DoneMessage title={`${plural(done.count, 'line')} brought in`}>Each is a person’s words, not validated yet. They are sent with your other changes.</DoneMessage> : null}
      </ScrollView>
      {step === 4 && done ? (
        <Footer>
          <Button
            size="lg"
            variant="secondary"
            className="flex-[0.8]"
            onPress={() => {
              if (store.undoIf(done.label)) {
                notify('Taken back.')
                router.back()
              } else notify('Something else changed since; use the undo list.')
            }}
          >
            <Icon icon={Undo2} size={18} tone="foreground" />
            <Button.Label>Undo</Button.Label>
          </Button>
          <Button
            size="lg"
            className="flex-[1.2]"
            onPress={() => {
              router.back()
              if (target) void openFile(session, ui, router, store, target.id, target.chapterIds[0])
            }}
          >
            {`Open ${target ? fileTitle(target) : 'it'}`}
          </Button>
        </Footer>
      ) : null}
      {paste.sheet}
    </View>
  )
}

/** A format tile, two to a row: the laptop's icon in a small square, the name (and Beta), one short line under it. */
function Tile({ icon, title, sub, beta, onPress }: { icon: LucideIcon; title: string; sub: string; beta?: boolean; onPress?: () => void }) {
  const dim = !onPress
  return (
    <Pressable accessibilityRole="button" onPress={onPress ?? (() => notify(`${title} is on the computer for now.`))} className="min-h-24 w-[48.5%] gap-1.5 rounded-3xl bg-surface p-3.5 shadow-surface active:opacity-70">
      {/* A computer-only format stays readable (greyed tiles made the screen look shut); its icon is quiet instead */}
      <View className={`h-9 w-9 items-center justify-center rounded-full ${dim ? 'bg-surface-secondary' : 'bg-accent-soft'}`}>
        <Icon icon={icon} size={18} tone={dim ? 'muted' : 'accent'} />
      </View>
      <View className="flex-row items-center gap-1.5">
        <Text className="shrink font-sans text-base font-semibold leading-6 text-foreground" numberOfLines={2}>
          {title}
        </Text>
        {beta ? <Text className="font-sans text-xs font-medium leading-4 text-accent">Beta</Text> : null}
      </View>
      {/* Wraps rather than cut off ("On the computer for now" takes two lines in a narrow tile) */}
      <Text className="font-sans text-sm leading-5 text-muted">{sub}</Text>
    </Pressable>
  )
}
