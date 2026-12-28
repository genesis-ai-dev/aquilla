'use no memo'
// The React Compiler would cache what this reads from the session store, whose objects never change identity; it
// re-renders on every store change instead (useSession subscribes).

// Area 9, a new source text on a phone (q222, m-io-from / m-io-preview), as the NitroUI app's screens/io/SourceImport:
// From where → Check → Done. Since Dec 16 a picked file is read by the website's own importers (data/sourceParse.ts):
// USFM with its section headings and titles kept as their own lines, Word, subtitles with their timings, plain text,
// Markdown, CSV/TSV, and a Paratext project's books from its .zip. Plain "1:1 words" text keeps the phone's own reader
// and asks for the book. A published Bible (BibleImport), Open Bible Stories (ObsImport) and another project's source
// (LinkProjectImport) start from here too.

import { useRouter } from 'expo-router'
import { Button, Card, Spinner } from 'heroui-native'
import { BookImage, BookOpen, Captions, Check, CircleAlert, Clock, Copy, FileText, Film, FolderInput, Heading, Languages, Layers, Link2, Smartphone, Users } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { byteSize } from '../../data/export'
import { importProblem, parsedCounts, readsBytes, sourceTypeOf } from '../../data/sourceParse'
import { pickFiles, readBytes, readText } from '../../platform/files'
import { useApp, useSession } from '../../state/app'
import { openFile } from '../../state/open'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { bytes, useChoice, useTextEdit } from '../settings/parts'
import { notify } from '../toast'
import { BibleImport } from './BibleImport'
import { LinkProjectImport } from './LinkProjectImport'
import { bookCode, bookNameOf, filesToSend, formatName, NO_PICKER, PASTED, pickedLines, plural, readPickedSource, type PickedSource } from './logic'
import { ObsImport } from './ObsImport'
import { DoneMessage, Footer, ImportHeader, StepBar, StepTitle, useHardwareBack, usePaste } from './StepBar'

const STEPS = ['What', 'From where', 'Check', 'Done'] as const

/** Where Import's Specialized list can send someone straight in. */
export type SourceStart = 'phone' | 'paratext' | 'bible' | 'obs' | 'link'

/** The picker's types: everything (the phone says plainly what it can't read), or a Paratext .zip. */
const PICK_ANY = ['*/*']
const PICK_ZIP = ['application/zip', 'application/x-zip-compressed', 'application/octet-stream', '*/*']

export function SourceImport({ projectId, onBack, start }: { projectId: string; onBack: () => void; start?: SourceStart }) {
  const session = useSession()
  const { ui } = useApp()
  const router = useRouter()
  const paste = usePaste()
  const bookEdit = useTextEdit()
  const more = useChoice()
  const [sub, setSub] = useState<'bible' | 'obs' | 'link' | undefined>(start === 'bible' || start === 'obs' || start === 'link' ? start : undefined)
  const [step, setStep] = useState(1)
  const [picked, setPicked] = useState<PickedSource | undefined>(undefined)
  const [reading, setReading] = useState(false)
  const [book, setBook] = useState('')
  const [sending, setSending] = useState<{ done: number; total: number } | undefined>(undefined)
  const [done, setDone] = useState<{ fileId?: string; count: number; files: number; shown: boolean; name: string; translations: number; translationsLeft: number } | undefined>(undefined)
  const name = session.projectById(projectId)?.name ?? ''

  const back = () => (step === 1 || step === 3 ? onBack() : setStep(step - 1))
  useHardwareBack(!sub && step !== 3 && !sending, back)

  const took = async (label: string, f: { text?: string; bytes?: Uint8Array; size: number }) => {
    setReading(true)
    try {
      const p = await readPickedSource(label, f)
      setPicked(p)
      setBook(p.kind === 'verses' ? (p.read.book ?? '') : '')
      setStep(2)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'That file couldn’t be read.')
    } finally {
      setReading(false)
    }
  }
  const pastePrompt = () =>
    paste.open({ title: 'Paste the source text', placeholder: '\\id MRK …', hint: 'USFM, one verse per line like “1:1 words”, or any text.' }, (t) => void took(PASTED, { text: t, size: byteSize(t) }))
  const choose = async (types: string[]) => {
    const got = await pickFiles(types, false, false)
    if (got === undefined) return notify(NO_PICKER, { label: 'Paste', run: pastePrompt })
    const f = got[0]
    if (!f) return
    const problem = importProblem(f.name)
    if (problem) return notify(problem)
    if (f.size > 64 * 1024 * 1024) return notify('That file is too big for a phone; import it on a computer.')
    const binary = readsBytes(sourceTypeOf(f.name))
    setReading(true)
    const data = binary ? await readBytes(f.uri) : await readText(f.uri)
    setReading(false)
    if (data === undefined) return notify('This phone couldn’t read that file.')
    return took(f.name, typeof data === 'string' ? { text: data, size: f.size } : { bytes: data, size: f.size })
  }
  // A Specialized importer on Import's first page opens the right picker straight away
  useEffect(() => {
    if (start === 'phone') void choose(PICK_ANY)
    if (start === 'paratext') void choose(PICK_ZIP)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const askBook = () =>
    bookEdit.open({ title: 'Which book is it?', sub: 'Three letters, like GEN, RUT or MRK. The lines are named by it (Mark 1:1).', value: book, label: 'Book code', placeholder: 'MRK' }, (t) => {
      const code = bookCode(t)
      if (!code) return notify('Three letters or numbers, like MRK.')
      setBook(code)
    })
  const send = async () => {
    if (!picked) return
    if (picked.kind === 'verses' && !book) return askBook()
    const files = filesToSend(picked, book)
    setSending({ done: 0, total: files.length })
    try {
      const r = await session.importFiles(projectId, files, (d, t) => setSending({ done: d, total: t }))
      setDone({ fileId: r.files[0]?.fileId, count: r.count, files: r.files.length, shown: r.shown, name: files.length === 1 ? files[0]!.name : '', translations: r.translations, translationsLeft: r.translationsLeft })
      setStep(3)
    } catch (e) {
      // Files already in are dropped from the list, so trying again sends only the rest
      const sent = (e as { sent?: number }).sent
      if (sent && picked.kind === 'files') setPicked({ ...picked, files: picked.files.slice(sent) })
      notify(e instanceof Error ? e.message : 'The file didn’t go to the server.')
    } finally {
      setSending(undefined)
    }
  }
  const openIt = () => {
    if (!done?.fileId) return
    router.back()
    const store = session.project
    if (store && store.project.id === projectId && store.project.files[done.fileId]) void openFile(session, ui, router, store, done.fileId)
  }
  const moreImporters = () =>
    more.open(
      {
        title: 'More importers',
        options: [
          { key: 'obs', label: 'Open Bible Stories', sub: 'The 50 stories from Door43, with their pictures' },
          { key: 'phone', label: 'Notes, Markdown, CSV or strings', sub: 'A .md, .csv, .tsv, .json, .po or .properties file' },
          { key: 'door43', label: 'Door43 catalog', sub: 'Released resources by language', disabledWhy: 'Door43’s catalog is browsed on a computer for now; Open Bible Stories comes in here.' },
          { key: 'xlsx', label: 'Excel with column mapping', sub: 'Pick which column is which', disabledWhy: 'Excel sheets are matched to columns on a computer. Save the sheet as CSV to import it here.' },
          { key: 'team', label: 'Your team’s importers', sub: 'Importers built for this organization', disabledWhy: 'Your team’s own importers run on a computer.' },
        ],
      },
      (k) => (k === 'obs' ? setSub('obs') : k === 'phone' ? void choose(PICK_ANY) : undefined),
    )

  if (sub === 'bible') return <BibleImport projectId={projectId} onBack={() => (start === 'bible' ? onBack() : setSub(undefined))} />
  if (sub === 'obs') return <ObsImport projectId={projectId} onBack={() => (start === 'obs' ? onBack() : setSub(undefined))} />
  if (sub === 'link') return <LinkProjectImport projectId={projectId} onBack={() => (start === 'link' ? onBack() : setSub(undefined))} />

  const one = picked?.kind === 'files' && picked.files.length === 1 ? picked.files[0]! : undefined
  const counts = one ? parsedCounts(one) : undefined
  const verses = picked?.kind === 'verses' ? picked.read : undefined
  const chapters = verses ? new Set(verses.verses.map((v) => v.chapter)).size : 0
  const manyChapters = !!verses && verses.verses.some((x) => x.chapter !== verses.verses[0]!.chapter)
  const preview = one ? one.strings.slice(0, 6) : undefined
  const total = picked ? pickedLines(picked) : 0

  return (
    <View className="flex-1 bg-background">
      <ImportHeader title="Import source text" sub={name} onBack={sending ? undefined : back} />
      <StepBar steps={STEPS} at={step} />
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pb-8 pt-1">
        {step === 1 ? (
          <>
            <StepTitle>Upload files</StepTitle>
            <Group>
              <Row icon={Smartphone} title="This phone" sub="USFM, Word, subtitles, text, Markdown, CSV" next onPress={() => void choose(PICK_ANY)} />
              <Row icon={Copy} title="Paste the text" sub="For when the file is in a message or email" next onPress={pastePrompt} />
              <Row icon={BookOpen} title="A published Bible" sub="Open translations; pick the books" next onPress={() => setSub('bible')} />
              <Row icon={Film} title="A film or YouTube link" sub="It plays back; its captions or sound become lines" disabledWhy="Films and YouTube links come in on a computer for now: the film is uploaded or linked there, and its captions or sound become lines." />
              <Row icon={Link2} title="Another project" sub="Share its source, kept up to date" next onPress={() => setSub('link')} />
            </Group>
            <Group label="Other formats">
              <Row icon={FolderInput} title="A Paratext project (.zip)" sub="Every book, named in its own language" next onPress={() => void choose(PICK_ZIP)} />
              <Row icon={Layers} title="More importers" sub="Open Bible Stories, notes, spreadsheets" next onPress={moreImporters} />
            </Group>
            {reading ? (
              <View className="flex-row items-center gap-2 px-1">
                <Spinner size="sm" />
                <Text className="font-sans text-sm leading-5 text-muted">Reading the file…</Text>
              </View>
            ) : null}
          </>
        ) : null}

        {step === 2 && picked ? (
          <>
            <Card className="flex-row items-center gap-3.5">
              <Icon icon={FileText} size={24} tone="accent" />
              <View className="min-w-0 flex-1">
                <Card.Title numberOfLines={1}>{picked.label}</Card.Title>
                <Card.Description>
                  {picked.kind === 'verses'
                    ? `${picked.read.format === 'usfm' ? 'Scripture (USFM)' : 'Plain text'} · ${bytes(picked.size)} · ${plural(picked.read.verses.length, 'line')}`
                    : picked.files.length > 1
                      ? `${plural(picked.files.length, 'file')} · ${bytes(picked.size)} · ${plural(total, 'line')}`
                      : `${formatName(picked.files[0]!.fileType)} · ${bytes(picked.size)} · ${plural(total, 'line')}`}
                </Card.Description>
              </View>
            </Card>

            {verses ? (
              <Group label="How it was read">
                <Row
                  icon={Check}
                  title="Chapters and verses"
                  sub={`${plural(chapters, 'chapter')}, read from the ${verses.format === 'usfm' ? 'chapter and verse marks' : 'numbers before each line'}`}
                  trailing={<Text className="font-sans text-sm font-semibold leading-5 text-accent">Sure</Text>}
                />
                <Row
                  icon={book ? BookOpen : CircleAlert}
                  title={book ? `${bookNameOf(book)} (${book})` : 'Which book?'}
                  sub={book ? (verses.book ? 'From the file’s \\id line' : 'You named it') : 'The file doesn’t say; the lines are named by it'}
                  trailing={<Text className={`font-sans text-sm font-semibold leading-5 ${book ? 'text-accent' : 'text-warning'}`}>{book ? 'Change' : 'Check this'}</Text>}
                  onPress={askBook}
                />
              </Group>
            ) : null}

            {one && counts ? (
              <Group label="How it was read">
                <Row icon={Check} title={plural(counts.lines, 'line')} sub={one.bookCode ? `${bookNameOf(one.bookCode)} (${one.bookCode})` : formatName(one.fileType)} />
                {counts.headings ? <Row icon={Heading} title={`${plural(counts.headings, 'heading')} kept`} sub="Headings and titles stay their own lines" /> : null}
                {counts.cues ? <Row icon={Clock} title={`${plural(counts.cues, 'line')} with timings`} sub="Kept for subtitles and the timeline" /> : null}
                {counts.speakers ? <Row icon={Users} title={plural(counts.speakers, 'speaker')} sub="Each line keeps who speaks it" /> : null}
                {counts.translations ? <Row icon={Languages} title={`${plural(counts.translations, 'translation')} too`} sub="Brought in as the lines’ first translation, not validated" /> : null}
              </Group>
            ) : null}

            {picked.kind === 'files' && picked.files.length > 1 ? (
              <Group label={plural(picked.files.length, 'new file')}>
                {picked.files.map((f, i) => (
                  <Row
                    key={`${f.name}-${i}`}
                    icon={f.fileType === 'usfm' ? BookOpen : f.fileType === 'srt' || f.fileType === 'vtt' ? Captions : f.fileType === 'docx' ? BookImage : FileText}
                    title={f.name}
                    sub={`${plural(f.strings.length, 'line')}${f.corpusMarker ? ` · ${f.corpusMarker === 'OT' ? 'Old Testament' : 'New Testament'}` : ''}`}
                  />
                ))}
              </Group>
            ) : null}

            {verses ? (
              <Group label="First lines">
                {verses.verses.slice(0, 6).map((v) => (
                  <View key={`${v.chapter}:${v.verse}`} className="flex-row gap-2 px-4 py-3">
                    <Text className="font-sans text-sm font-semibold leading-6 text-accent">{manyChapters ? `${v.chapter}:${v.verse}` : String(v.verse)}</Text>
                    <Text className="flex-1 font-sans text-base leading-6 text-foreground">{v.text}</Text>
                  </View>
                ))}
              </Group>
            ) : preview ? (
              <Group label="First lines">
                {preview.map((s, i) => {
                  const heading = s.type === 'heading' || s.type === 'paratext'
                  return (
                    <View key={`${s.id}-${i}`} className="px-4 py-3">
                      <Text className={`font-sans text-base leading-6 ${heading ? 'font-semibold text-accent' : 'text-foreground'}`} numberOfLines={3}>
                        {s.original}
                      </Text>
                    </View>
                  )
                })}
              </Group>
            ) : null}
            {!session.canReach ? <Hint>Importing needs a connection. What you picked stays here until you’re back online.</Hint> : null}
          </>
        ) : null}

        {step === 3 && done ? (
          <DoneMessage title={done.files > 1 ? `${plural(done.files, 'file')} imported` : `${plural(done.count, 'line')} imported`}>
            {done.shown
              ? `${done.files > 1 ? `${plural(done.count, 'line')} in ${plural(done.files, 'new file')}` : `${done.name} is a new file`} in ${name}, ready to translate.`
              : 'They are on the server. They show here once this phone’s changes have gone out and the project is opened again.'}
            {done.translations ? ` ${plural(done.translations, 'translation')} came in with them.` : ''}
            {done.translationsLeft ? ` ${plural(done.translationsLeft, 'translation')} didn’t: this project has several translation languages and the phone couldn’t tell which one. Bring them in on a computer, choosing the language.` : ''}
          </DoneMessage>
        ) : null}
      </ScrollView>
      {step === 2 && picked ? (
        <Footer>
          <Button size="lg" className="flex-1" isDisabled={!!sending || !session.canReach} onPress={() => void send()}>
            {sending
              ? sending.total > 1
                ? `Sending ${Math.min(sending.done + 1, sending.total)} of ${sending.total}…`
                : 'Sending…'
              : !session.canReach
                ? 'Needs a connection'
                : picked.kind === 'files' && picked.files.length > 1
                  ? `Import ${plural(picked.files.length, 'file')}`
                  : `Import ${plural(total, 'line')}`}
          </Button>
        </Footer>
      ) : null}
      {step === 3 && done ? (
        <Footer>
          {done.shown && done.fileId ? (
            <Button size="lg" className="flex-1" onPress={openIt}>
              {done.files > 1 ? 'Open the first' : `Open ${done.name}`}
            </Button>
          ) : (
            <Button size="lg" variant="secondary" className="flex-1" onPress={() => router.back()}>
              Done
            </Button>
          )}
        </Footer>
      ) : null}
      {paste.sheet}
      {bookEdit.sheet}
      {more.sheet}
    </View>
  )
}
