'use no memo'
// The React Compiler would cache what this reads from the session store, whose objects never change identity; it
// re-renders on every store change instead (useSession subscribes).

// Area 9, a new source text on a phone (q222, m-io-from / m-io-preview), as the NitroUI app's screens/io/SourceImport:
// What → From where → Check → Done. The phone reads USFM and plain "1:1 words" text itself; each verse becomes a source
// line on the server, in order. Section headings are left out for now (the server's importers on a computer keep
// them). Other sources (Google Drive, a published Bible, a film link, another project, Paratext, the specialist
// importers) stay on a computer for now.

import { useRouter } from 'expo-router'
import { Button, Card } from 'heroui-native'
import { BookOpen, Check, CircleAlert, Copy, FileText, Film, FolderInput, Layers, Link2, Smartphone } from 'lucide-react-native'
import { useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { byteSize } from '../../data/export'
import { readTranslation, type ReadFile } from '../../data/importText'
import { pickFiles } from '../../platform/files'
import { useApp, useSession } from '../../state/app'
import { openFile } from '../../state/open'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { bytes, useTextEdit } from '../settings/parts'
import { notify } from '../toast'
import { bookCode, bookNameOf, NO_PICKER, NO_VERSES, PASTED, pickedTextProblem, plural, sourceFileName } from './logic'
import { DoneMessage, Footer, ImportHeader, StepBar, StepTitle, useHardwareBack, usePaste } from './StepBar'

const STEPS = ['What', 'From where', 'Check', 'Done'] as const

export function SourceImport({ projectId, onBack }: { projectId: string; onBack: () => void }) {
  const session = useSession()
  const { ui } = useApp()
  const router = useRouter()
  const paste = usePaste()
  const bookEdit = useTextEdit()
  const [step, setStep] = useState(1)
  const [fileName, setFileName] = useState('')
  const [size, setSize] = useState(0)
  const [read, setRead] = useState<ReadFile | undefined>(undefined)
  const [book, setBook] = useState('')
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState<{ fileId: string; count: number; shown: boolean } | undefined>(undefined)
  const name = session.projectById(projectId)?.name ?? ''

  const back = () => (step === 1 || step === 3 ? onBack() : setStep(step - 1))
  useHardwareBack(step !== 3 && !sending, back)

  const took = (n: string, text: string) => {
    const r = readTranslation(n, text)
    if (!r.verses.length) return notify(NO_VERSES)
    setFileName(n)
    setSize(byteSize(text))
    setRead(r)
    setBook(r.book ?? '')
    setStep(2)
  }
  const pastePrompt = () => paste.open({ title: 'Paste the source text', placeholder: '\\id MRK …', hint: 'USFM, or one verse per line like “1:1 words”.' }, (t) => took(PASTED, t))
  const choose = async () => {
    const picked = await pickFiles(['text/*', 'application/octet-stream', '*/*'], false)
    if (picked === undefined) return notify(NO_PICKER, { label: 'Paste', run: pastePrompt })
    const f = picked[0]
    if (!f) return
    const problem = pickedTextProblem(f)
    if (problem) return notify(problem)
    took(f.name, f.text)
  }
  const askBook = () =>
    bookEdit.open({ title: 'Which book is it?', sub: 'Three letters, like GEN, RUT or MRK. The lines are named by it (Mark 1:1).', value: book, label: 'Book code', placeholder: 'MRK' }, (t) => {
      const code = bookCode(t)
      if (!code) return notify('Three letters or numbers, like MRK.')
      setBook(code)
    })
  const send = async () => {
    if (!read) return
    if (!book) return askBook()
    setSending(true)
    try {
      const r = await session.importSource(projectId, { name: sourceFileName(fileName, book), bookCode: book, format: read.format, verses: read.verses })
      setDone(r)
      setStep(3)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'The file didn’t go to the server.')
    } finally {
      setSending(false)
    }
  }
  const openIt = () => {
    if (!done) return
    router.back()
    const store = session.project
    if (store && store.project.id === projectId && store.project.files[done.fileId]) void openFile(session, ui, router, store, done.fileId)
  }

  const chapters = read ? new Set(read.verses.map((v) => v.chapter)).size : 0
  const manyChapters = !!read && read.verses.some((x) => x.chapter !== read.verses[0]!.chapter)

  return (
    <View className="flex-1 bg-background">
      <ImportHeader title="Import source text" sub={name} onBack={sending ? undefined : back} />
      <StepBar steps={STEPS} at={step} />
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pb-8 pt-1">
        {step === 1 ? (
          <>
            <StepTitle>Upload files</StepTitle>
            <Group>
              <Row icon={Smartphone} title="This phone" sub="Files, Google Drive, Downloads" next onPress={() => void choose()} />
              <Row icon={Copy} title="Paste the text" sub="For when the file is in a message or email" next onPress={pastePrompt} />
              <Row icon={BookOpen} title="A published Bible" sub="Open translations; pick the books" disabledWhy="Published Bibles come in on a computer for now." />
              <Row icon={Film} title="A film or YouTube link" sub="It plays back; its captions or sound become lines" disabledWhy="Films come in on a computer for now." />
              <Row icon={Link2} title="Another project" sub="Share its source, live or as a copy" disabledWhy="Sharing a project’s source is set up on a computer for now." />
            </Group>
            <Group label="Other formats">
              <Row icon={FolderInput} title="A Paratext project (.zip)" sub="Export books as USFM from Paratext for now" disabledWhy="Paratext projects come in on a computer." />
              <Row icon={Layers} title="More importers" sub="Spreadsheets, Door43, notes, lexicons, your team’s" disabledWhy="The specialist importers run on a computer." />
            </Group>
          </>
        ) : null}

        {step === 2 && read ? (
          <>
            <Card className="flex-row items-center gap-3.5">
              <Icon icon={FileText} size={24} tone="accent" />
              <View className="min-w-0 flex-1">
                <Card.Title numberOfLines={1}>{fileName}</Card.Title>
                <Card.Description>{`${read.format === 'usfm' ? 'Scripture (USFM)' : 'Plain text'} · ${bytes(size)} · ${plural(read.verses.length, 'line')}`}</Card.Description>
              </View>
            </Card>
            <Group label="How it was read">
              <Row
                icon={Check}
                title="Chapters and verses"
                sub={`${plural(chapters, 'chapter')}, read from the ${read.format === 'usfm' ? 'chapter and verse marks' : 'numbers before each line'}`}
                trailing={<Text className="font-sans text-sm font-semibold leading-5 text-accent">Sure</Text>}
              />
              <Row
                icon={book ? BookOpen : CircleAlert}
                title={book ? `${bookNameOf(book)} (${book})` : 'Which book?'}
                sub={book ? (read.book ? 'From the file’s \\id line' : 'You named it') : 'The file doesn’t say; the lines are named by it'}
                trailing={<Text className={`font-sans text-sm font-semibold leading-5 ${book ? 'text-accent' : 'text-warning'}`}>{book ? 'Change' : 'Check this'}</Text>}
                onPress={askBook}
              />
            </Group>
            <Hint>Section headings are left out on a phone; import on a computer to keep them as their own lines.</Hint>
            <Group label="First lines">
              {read.verses.slice(0, 6).map((v) => (
                <View key={`${v.chapter}:${v.verse}`} className="flex-row gap-2 px-4 py-3">
                  <Text className="font-sans text-sm font-semibold leading-6 text-accent">{manyChapters ? `${v.chapter}:${v.verse}` : String(v.verse)}</Text>
                  <Text className="flex-1 font-sans text-base leading-6 text-foreground">{v.text}</Text>
                </View>
              ))}
            </Group>
          </>
        ) : null}

        {step === 3 && done ? (
          <DoneMessage title={`${plural(done.count, 'line')} imported`}>
            {done.shown ? `${bookNameOf(book)} is a new file in ${name}, ready to translate.` : `${bookNameOf(book)} is on the server. It shows here once this phone’s changes have gone out and the project is opened again.`}
          </DoneMessage>
        ) : null}
      </ScrollView>
      {step === 2 && read ? (
        <Footer>
          <Button size="lg" className="flex-1" isDisabled={sending} onPress={() => void send()}>
            {sending ? 'Sending…' : `Import ${plural(read.verses.length, 'line')}`}
          </Button>
        </Footer>
      ) : null}
      {step === 3 && done ? (
        <Footer>
          {done.shown ? (
            <Button size="lg" className="flex-1" onPress={openIt}>
              {`Open ${bookNameOf(book)}`}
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
    </View>
  )
}
