'use no memo'
// Area 9, a new source text on a phone (q222, m-io-from / m-io-preview): From where → Check → Done. The phone reads
// USFM and plain "1:1 words" text itself; each verse becomes a source line on the server, in order. Section
// headings are left out for now (the server's importers on a computer keep them). Other sources (Google Drive, a
// published Bible, a film link, another project, Paratext, the specialist importers) stay on a computer for now.

import { useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { parseScriptureReference } from '@/lib/scripture-reference'
import { usePalette, useShadows } from '../../design/aquilla'
import { useSession, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { readTranslation, type ReadFile } from '../../data/importText'
import { byteSize } from '../../data/export'
import { pickFiles } from '../../native/phone'
import { Icon } from '../../ui/Icon'
import { BigButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { Header, Page, Panel } from '../../ui/frame'
import { Hint, Row } from '../../ui/sheet'
import { openTextEdit } from '../../ui/choice'
import { size } from '../../ui/format'
import { openPlace } from '../getin/open'
import { ToastView } from '../common'
import { StepBar } from './ImportScreen'

const STEPS = ['What', 'From where', 'Check', 'Done'] as const

/** "GEN" → "Genesis"; a code the phone doesn't know stays as it is. */
export function bookNameOf(code: string): string {
  return parseScriptureReference(`${code} 1:1`)?.bookName ?? code
}

export function SourceImport({ projectId, onBack }: { projectId: string; onBack: () => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [step, setStep] = useState(1)
  const [fileName, setFileName] = useState('')
  const [bytes, setBytes] = useState(0)
  const [read, setRead] = useState<ReadFile | undefined>(undefined)
  const [book, setBook] = useState('')
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState<{ fileId: string; count: number; shown: boolean } | undefined>(undefined)
  const name = session.projectById(projectId)?.name ?? ''

  const took = (n: string, text: string) => {
    const r = readTranslation(n, text)
    if (!r.verses.length) return uiStore.toast('No verses found. The phone reads USFM, or plain text like “1:1 words”.')
    setFileName(n)
    setBytes(byteSize(text))
    setRead(r)
    setBook(r.book ?? '')
    setStep(2)
  }
  const choose = async () => {
    const picked = await pickFiles(['text/*', 'application/octet-stream', '*/*'], false)
    if (picked === undefined) return uiStore.toast('This phone can’t open its file picker. Paste the text instead.')
    const f = picked[0]
    if (!f) return
    if (!f.text) return uiStore.toast(f.size > 8 * 1024 * 1024 ? 'That file is too big for a phone; import it on a computer.' : 'That isn’t a text file. Word, subtitles and other formats come in on a computer.')
    took(f.name, f.text)
  }
  const askBook = (then?: () => void) =>
    openTextEdit(nav, { title: 'Which book is it?', value: book, label: 'Book code', placeholder: 'MRK', hint: 'Three letters, like GEN, RUT or MRK. The lines are named by it (Mark 1:1).' }, (t) => {
      const code = t.trim().toUpperCase()
      if (!/^[A-Z0-9]{3}$/.test(code)) return uiStore.toast('Three letters or numbers, like MRK.')
      setBook(code)
      then?.()
    })
  const send = async () => {
    if (!read) return
    if (!book) return askBook()
    setSending(true)
    try {
      const base = fileName === 'Pasted text' ? bookNameOf(book) : fileName.replace(/\.[^.]+$/, '')
      const r = await session.importSource(projectId, { name: base, bookCode: book, format: read.format, verses: read.verses })
      setDone(r)
      setStep(3)
    } catch (e) {
      uiStore.toast(e instanceof Error ? e.message : 'The file didn’t go to the server.')
    } finally {
      setSending(false)
    }
  }

  const chapters = read ? new Set(read.verses.map((v) => v.chapter)).size : 0
  const back = () => (step === 1 || step === 3 ? onBack() : setStep(step - 1))

  return (
    <Page>
      <Header title="Import source text" sub={name} onBack={back} />
      <StepBar steps={STEPS} at={step} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 24 }}>
          {step === 1 ? (
            <>
              <T t="agentTitle" color={p.ink} layout={{ marginHorizontal: 10, marginTop: 6, marginBottom: 12 }}>Upload files</T>
              <Panel inset={56}>
                <Row icon="smartphone" label="This phone" sub="Files, Google Drive, Downloads" rightIcon="chevron-right" onPress={() => void choose()} />
                <Row icon="copy" label="Paste the text" sub="For when the file is in a message or email" rightIcon="chevron-right" onPress={() => openTextEdit(nav, { title: 'Paste the source text', value: '', label: 'Text', placeholder: '\\id MRK …', hint: 'USFM, or one verse per line like “1:1 words”.' }, (t) => t && took('Pasted text', t))} />
                <Row icon="book-open" label="A published Bible" sub="Open translations; pick the books" disabledWhy="Published Bibles come in on a computer for now." />
                <Row icon="film" label="A film or YouTube link" sub="It plays back; its captions or sound become lines" disabledWhy="Films come in on a computer for now." />
                <Row icon="link-2" label="Another project" sub="Share its source, live or as a copy" disabledWhy="Sharing a project’s source is set up on a computer for now." />
              </Panel>
              <T t="section" color={p.quiet} layout={{ marginTop: 16, marginBottom: 8, marginHorizontal: 10 }}>Other formats</T>
              <Panel inset={56}>
                <Row icon="folder-input" label="A Paratext project (.zip)" sub="Export books as USFM from Paratext for now" disabledWhy="Paratext projects come in on a computer." />
                <Row icon="layers" label="More importers" sub="Spreadsheets, Door43, notes, lexicons, your team’s" disabledWhy="The specialist importers run on a computer." />
              </Panel>
            </>
          ) : null}

          {step === 2 && read ? (
            <>
              <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ flexDirection: 'row', gap: 14, padding: 16, alignItems: 'center' }}>
                <Icon name="file-text" size={24} color={p.blue} />
                <View layout={{ flex: 1 }}>
                  <T t="listTitle" color={p.ink} numberOfLines={1}>{fileName}</T>
                  <T t="rowSub" color={p.quiet}>{`${read.format === 'usfm' ? 'Scripture (USFM)' : 'Plain text'} · ${size(bytes)} · ${read.verses.length} line${read.verses.length === 1 ? '' : 's'}`}</T>
                </View>
              </View>
              <T t="section" color={p.quiet} layout={{ marginTop: 16, marginBottom: 8, marginHorizontal: 10 }}>How it was read</T>
              <Panel inset={56}>
                <Row icon="check" label="Chapters and verses" sub={`${chapters} chapter${chapters === 1 ? '' : 's'}, read from the ${read.format === 'usfm' ? 'chapter and verse marks' : 'numbers before each line'}`} trailing={<T t="rowRightStrong" color={p.blue} align="end" layout={{ flexShrink: 0, minWidth: 48 }}>Sure</T>} />
                <Row icon={book ? 'book-open' : 'circle-alert'} label={book ? `${bookNameOf(book)} (${book})` : 'Which book?'} sub={book ? (read.book ? 'From the file’s \\id line' : 'You named it') : 'The file doesn’t say; the lines are named by it'} trailing={<T t="rowRightStrong" color={book ? p.blue : p.amber} align="end" layout={{ flexShrink: 0, minWidth: book ? 66 : 92 }}>{book ? 'Change' : 'Check this'}</T>} onPress={() => askBook()} />
              </Panel>
              <Hint>Section headings are left out on a phone; import on a computer to keep them as their own lines.</Hint>
              <T t="section" color={p.quiet} layout={{ marginTop: 16, marginBottom: 8, marginHorizontal: 10 }}>First lines</T>
              {read.verses.slice(0, 6).map((v) => (
                <View key={`${v.chapter}:${v.verse}`} style={{ background: p.paper, cornerRadius: 20 }} layout={{ padding: 16, marginBottom: 8, flexDirection: 'row', gap: 8 }}>
                  <T t="rowRightStrong" color={p.blue}>{read.verses.some((x) => x.chapter !== read.verses[0]!.chapter) ? `${v.chapter}:${v.verse}` : String(v.verse)}</T>
                  <T t="body" color={p.ink} layout={{ flex: 1 }}>{v.text}</T>
                </View>
              ))}
            </>
          ) : null}

          {step === 3 && done ? (
            <View layout={{ alignItems: 'center', paddingTop: 30, gap: 10, paddingHorizontal: 16 }}>
              <Icon name="circle-check" size={44} color={p.leaf} />
              <T t="agentTitle" color={p.ink} align="center">{`${done.count} line${done.count === 1 ? '' : 's'} imported`}</T>
              <T t="body" color={p.quiet} align="center">{done.shown ? `${bookNameOf(book)} is a new file in ${name}, ready to translate.` : `${bookNameOf(book)} is on the server. It shows here once this phone’s changes have gone out and the project is opened again.`}</T>
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
      {step === 2 && read ? (
        <View layout={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 14, flexDirection: 'row' }}>
          <BigButton label={sending ? 'Sending…' : `Import ${read.verses.length} line${read.verses.length === 1 ? '' : 's'}`} tone="primary" isDisabled={sending} onPress={() => void send()} />
        </View>
      ) : null}
      {step === 3 && done?.shown ? (
        <View layout={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 14, flexDirection: 'row' }}>
          <BigButton label={`Open ${bookNameOf(book)}`} tone="primary" onPress={() => { onBack(); void openPlace(nav, session, uiStore, { projectId, fileId: done.fileId }) }} />
        </View>
      ) : null}
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}
