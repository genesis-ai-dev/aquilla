'use no memo'
// Area 9, Import on a phone (q222: short steps): What → File → Into → Review → Done. A translation file (USFM or
// plain text) comes in as proposals (q226): every line arrives "not validated yet"; a line that differs shows
// both versions; a validated line keeps its words unless the person ticks it. One Undo takes it all back.
// The file comes from the phone's own picker (PhoneNative.pickFiles) or is pasted, for phones that can't pick.
// A new source text (USFM or plain text) goes through SourceImport.tsx; recordings through RecordingsImport.tsx.

import { useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { matchTranslation, readTranslation, tickedAtFirst, type Matched, type ReadFile } from '../../data/importText'
import { lineState } from '../../data/types'
import { byteSize } from '../../data/export'
import { pickFiles } from '../../native/phone'
import { Icon, type IconName } from '../../ui/Icon'
import { BigButton, Pressable, Segmented, Tick } from '../../ui/parts'
import { T } from '../../ui/T'
import { Header, Page, Panel, Radio, SearchField } from '../../ui/frame'
import { Hint, Row } from '../../ui/sheet'
import { openTextEdit } from '../../ui/choice'
import { size } from '../../ui/format'
import { openPlace } from '../getin/open'
import { ToastView } from '../common'
import { SourceImport } from './SourceImport'
import { RecordingsImport } from './RecordingsImport'

const STEPS = ['What', 'File', 'Into', 'Review', 'Done'] as const

export function StepBar({ steps, at, color }: { steps: readonly string[]; at: number; /** Plum for recordings. */ color?: string }) {
  const p = usePalette()
  const c = color ?? p.blue
  return (
    <View layout={{ flexDirection: 'row', gap: 6, paddingHorizontal: 20, marginBottom: 8 }}>
      {steps.map((s, i) => (
        <View key={s} layout={{ flex: 1, gap: 6 }}>
          <View style={{ background: i < at ? `${c}80` : i === at ? c : p.track, cornerRadius: 3 }} layout={{ height: 5 }} />
          <T t={i === at ? 'rowRightStrong' : 'rowSub'} color={i === at ? p.ink : p.quiet}>{s}</T>
        </View>
      ))}
    </View>
  )
}

export function ImportScreen() {
  const { projectId, fileId: startFile } = useParams('Import')
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const store = session.project && session.project.project.id === projectId ? session.project : undefined
  const [step, setStep] = useState(startFile ? 1 : 0)
  const [fileName, setFileName] = useState('')
  const [bytes, setBytes] = useState(0)
  const [read, setRead] = useState<ReadFile | undefined>(undefined)
  const [into, setInto] = useState<string | undefined>(startFile)
  const [matched, setMatched] = useState<Matched | undefined>(undefined)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [view, setView] = useState<'all' | 'check'>('all')
  const [done, setDone] = useState<{ count: number; label: string } | undefined>(undefined)
  const name = session.projectById(projectId)?.name ?? store?.project.name ?? ''
  const [source, setSource] = useState(false)
  const [recordings, setRecordings] = useState(false)
  const [kind, setKind] = useState<'source' | 'translation' | 'recordings'>('source')
  const [filter, setFilter] = useState('')

  if (recordings) return <RecordingsImport projectId={projectId} fileId={startFile} onBack={() => setRecordings(false)} />
  if (source) return <SourceImport projectId={projectId} onBack={() => setSource(false)} />
  if (!store)
    return (
      <Page>
        <Header title="Import" sub={name} onBack={() => nav.goBack()} />
        <Hint icon="cloud-off">Open the project once so its lines are on this phone; a translation is matched to them here.</Hint>
      </Page>
    )
  const files = Object.values(store.project.files)
  const canEdit = store.can('editTranslation')

  const took = (n: string, text: string) => {
    const r = readTranslation(n, text)
    if (!r.verses.length) return uiStore.toast('No verses found. The phone reads USFM, or plain text like “1:1 words”.')
    setFileName(n)
    setBytes(byteSize(text))
    setRead(r)
    setStep(into ? 3 : 2)
    if (into) match(r, into)
  }
  const choose = async () => {
    const picked = await pickFiles(['text/*', 'application/octet-stream', '*/*'], false)
    if (picked === undefined) return uiStore.toast('This phone can’t open its file picker. Paste the text instead.')
    const f = picked[0]
    if (!f) return
    if (!f.text) return uiStore.toast(f.size > 8 * 1024 * 1024 ? 'That file is too big for a phone; import it on a computer.' : 'That isn’t a text file. Word, subtitles and other formats come in on a computer.')
    took(f.name, f.text)
  }
  const match = (r: ReadFile, fileId: string) => {
    const f = store.project.files[fileId]!
    const m = matchTranslation(r, f.chapterIds.map((c) => ({ number: store.chapter(c).number, lines: store.chapterLines(c) })), (l) => lineState(l) === 'validated')
    setMatched(m)
    setTicked(new Set(m.matches.filter(tickedAtFirst).map((x) => x.line.id)))
    setStep(3)
  }
  const bringIn = () => {
    if (!matched || !into) return
    const items = matched.matches.filter((x) => ticked.has(x.line.id)).map((x) => ({ lineId: x.line.id, text: x.text }))
    const r = store.importTranslation(items, fileName)
    if (!r.ok) return uiStore.toast(r.reason)
    setDone({ count: r.count ?? items.length, label: store.undoEntries[0]?.label ?? '' })
    setStep(4)
  }
  const kinds: { key: typeof kind; title: string; sub: string; why?: string }[] = [
    { key: 'source', title: 'New source text', sub: 'Adds new files to translate from.', why: session.server.kind === 'sample' ? 'The sample can’t make new files. Sign in to a server to import source text.' : store.can('changeLines') ? undefined : store.whyNot('changeLines') },
    { key: 'translation', title: 'A translation', sub: 'Target text for a file already in this project.', why: canEdit ? undefined : store.whyNot('editTranslation') },
    { key: 'recordings', title: 'Recordings', sub: 'Audio for lines here, matched by file name.', why: session.audio?.canRecord ? undefined : 'Adding recordings needs Contributor or above.' },
  ]
  // A choice someone can't use is never the one Upload opens: the first allowed one is picked to start with
  const chosen = kinds.find((k) => k.key === kind && !k.why) ?? kinds.find((k) => !k.why)
  const upload = () => {
    if (!chosen) return uiStore.toast(kinds[1]!.why ?? 'You can’t import into this project.')
    if (chosen.key === 'source') setSource(true)
    else if (chosen.key === 'recordings') setRecordings(true)
    else setStep(1)
  }
  const back = () => (step === 0 || step === 4 || (startFile && step === 1) ? nav.goBack() : setStep(step === 3 && startFile ? 1 : step - 1))

  const target = into ? store.project.files[into] : undefined
  const counts = matched ? { new: matched.matches.filter((m) => m.kind === 'new').length, different: matched.matches.filter((m) => m.kind === 'different').length, same: matched.matches.filter((m) => m.kind === 'same').length } : undefined
  const shownMatches = matched ? matched.matches.filter((m) => m.kind !== 'same' || view === 'all').filter((m) => view === 'all' || m.kind === 'different') : []
  const LIMIT = 80

  return (
    <Page>
      <Header title={step === 0 ? 'Import' : 'Import a translation'} sub={target ? `${target.book} · ${name}` : name} onBack={back} />
      <StepBar steps={STEPS} at={step} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 24 }}>
          {step === 0 ? (
            <>
              {/* Dec 12: the laptop's Import window — the three choices as radio cards, then format tiles */}
              <T t="sheetTitle" color={p.ink} layout={{ marginHorizontal: 8, marginTop: 6, marginBottom: 10 }}>What are you importing?</T>
              <View layout={{ gap: 8 }}>
                {kinds.map((k) => (
                  <RadioCard key={k.key} on={chosen?.key === k.key} title={k.title} sub={k.sub} tint={k.key === 'recordings' ? p.plum : undefined} dimmedWhy={k.why} onPress={() => (k.why ? uiStore.toast(k.why) : setKind(k.key))} />
                ))}
              </View>
              <T t="sheetTitle" color={p.ink} layout={{ marginHorizontal: 8, marginTop: 20, marginBottom: 10 }}>Most popular</T>
              <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Tile icon="upload" title="Upload files" sub={chosen?.key === 'recordings' ? 'MP3, WAV, M4A…' : 'USFM, TXT…'} onPress={upload} />
                <Tile icon="cloud-download" title="Google Drive" beta sub={COMPUTER} />
                <Tile icon="library" title="eBible corpus" sub={COMPUTER} />
                <Tile icon="globe" title="Bible API" sub={COMPUTER} />
                <Tile icon="video" title="YouTube video" sub={COMPUTER} />
                <Tile icon="link-2" title="From another project" sub={COMPUTER} />
              </View>
              <T t="sheetTitle" color={p.ink} layout={{ marginHorizontal: 8, marginTop: 20, marginBottom: 6 }}>Specialized</T>
              <SearchField value={filter} onChange={setFilter} placeholder="Filter importers" />
              <Panel inset={56}>
                {SPECIALIZED.filter((x) => !filter.trim() || `${x[0]} ${x[1]}`.toLowerCase().includes(filter.trim().toLowerCase())).map(([title, what, icon]) => (
                  <Row key={title} icon={icon} label={title} disabledWhy={`${what}. On the computer for now.`} />
                ))}
              </Panel>
            </>
          ) : null}

          {step === 1 ? (
            <>
              <T t="agentTitle" color={p.ink} layout={{ marginHorizontal: 10, marginTop: 6, marginBottom: 12 }}>Upload files</T>
              <Panel inset={56}>
                <Row icon="folder-open" label="Choose a file on this phone" sub="USFM (.usfm, .sfm) or plain text (.txt)" rightIcon="chevron-right" onPress={() => void choose()} />
                <Row icon="copy" label="Paste the text" sub="For when the file is in a message or email" rightIcon="chevron-right" onPress={() => openTextEdit(nav, { title: 'Paste the translation', value: '', label: 'Text', placeholder: '1:1 Feliz el hombre…', hint: 'USFM, or one verse per line like “1:1 words”.' }, (t) => t && took('Pasted text', t))} />
              </Panel>
              <Hint>Word, subtitles, IDML, Open Bible Stories and Door43 come in on a computer, where the server reads them.</Hint>
            </>
          ) : null}

          {step === 2 && read ? (
            <>
              <T t="agentTitle" color={p.ink} layout={{ marginHorizontal: 10, marginTop: 6, marginBottom: 12 }}>Which file does it translate?</T>
              <Panel inset={56}>
                {files.map((f) => (
                  <Row key={f.id} icon="file-text" label={f.book} sub={`${f.chapterIds.length} chapter${f.chapterIds.length === 1 ? "" : "s"}`} trailing={<Radio on={into === f.id} />} onPress={() => { setInto(f.id); match(read, f.id) }} />
                ))}
              </Panel>
            </>
          ) : null}

          {step === 3 && matched && counts && target ? (
            <>
              <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ flexDirection: 'row', gap: 14, padding: 16, alignItems: 'center' }}>
                <Icon name="languages" size={24} color={p.blue} />
                <View layout={{ flex: 1 }}>
                  <T t="listTitle" color={p.ink} numberOfLines={1}>{`${fileName} → ${target.book}`}</T>
                  <T t="rowSub" color={p.quiet}>{`${target.targetLanguage} · ${read?.verses.length ?? 0} lines read · ${size(bytes)}`}</T>
                </View>
              </View>
              <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ marginTop: 10, overflow: 'hidden' }}>
                {[
                  ['New, the line is empty', counts.new, p.ink],
                  ['Different from what’s there', counts.different, p.amber],
                  ['Already there, the same', counts.same, p.ink],
                ].map(([l, n, c], i) => (
                  <View key={String(l)} layout={{ minHeight: 52, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center' }}>
                    {i ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 16, right: 0, height: 1 }} /> : null}
                    <T t="row" color={c as string} layout={{ flex: 1 }}>{String(l)}</T>
                    <T t="rowStrong" color={c as string} align="end" layout={{ minWidth: 44, flexShrink: 0 }}>{String(n)}</T>
                  </View>
                ))}
                <View layout={{ minHeight: 60, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center' }}>
                  <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 16, right: 0, height: 1 }} />
                  <View layout={{ flex: 1 }}>
                    <T t="row" color={p.ink}>Not matched</T>
                    <T t="rowSub" color={p.quiet}>{`${matched.noLine.length} in the file with no line here · ${matched.notInFile.length} here not in the file`}</T>
                  </View>
                  <T t="rowStrong" color={p.ink} align="end" layout={{ minWidth: 44, flexShrink: 0 }}>{String(matched.noLine.length + matched.notInFile.length)}</T>
                </View>
              </View>
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, marginBottom: 8 }}>
                <Segmented options={[{ key: 'all', label: `All ${matched.matches.length}` }, { key: 'check', label: `To check ${counts.different}` }]} value={view} onChange={setView} layout={{ flex: 1 }} />
                <Pressable onPress={() => setTicked(ticked.size ? new Set() : new Set(matched.matches.filter((m) => m.kind !== 'same').map((m) => m.line.id)))} layout={{ paddingHorizontal: 8, paddingVertical: 10 }}>
                  <T t="rowRightStrong" color={p.blue}>{ticked.size ? 'Untick all' : 'Tick all'}</T>
                </Pressable>
              </View>
              {shownMatches.slice(0, LIMIT).map((m) => {
                const on = ticked.has(m.line.id)
                const word = m.kind === 'new' ? 'New' : m.kind === 'same' ? 'Already there' : m.validated ? 'Validated, kept' : 'Different'
                return (
                  <Pressable
                    key={m.line.id}
                    onPress={m.kind === 'same' ? undefined : () => setTicked((t) => { const n = new Set(t); if (n.has(m.line.id)) n.delete(m.line.id); else n.add(m.line.id); return n })}
                    pressedScale={0.99}
                    style={{ background: p.paper, cornerRadius: 22 }}
                    layout={{ padding: 16, marginBottom: 8, gap: 6 }}
                  >
                    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      {m.kind === 'same' ? <Icon name="check" size={18} color={p.quiet} /> : <Tick on={on} />}
                      <T t="rowStrong" color={p.blue} layout={{ flex: 1 }}>{`${target.book} ${m.chapter}:${m.line.verse}`}</T>
                      <T t="rowSub" color={m.kind === 'different' ? p.amber : p.quiet} layout={{ flexShrink: 0 }}>{word}</T>
                    </View>
                    <T t="lineSource" color={p.slate}>{m.line.source}</T>
                    {m.kind === 'different' ? <T t="rowSub" color={p.quiet}>{`Now: ${m.line.target}`}</T> : null}
                    <T t="lineTarget" color={m.kind === 'same' ? p.quiet : p.ink}>{m.text}</T>
                  </Pressable>
                )
              })}
              {shownMatches.length > LIMIT ? <Hint>{`And ${shownMatches.length - LIMIT} more lines, ticked as shown in the counts.`}</Hint> : null}
            </>
          ) : null}

          {step === 4 && done ? (
            <View layout={{ alignItems: 'center', paddingTop: 30, gap: 10, paddingHorizontal: 16 }}>
              <Icon name="circle-check" size={44} color={p.leaf} />
              <T t="agentTitle" color={p.ink} align="center">{`${done.count} line${done.count === 1 ? "" : "s"} brought in`}</T>
              <T t="body" color={p.quiet} align="center">Each is a person’s words, not validated yet. They are sent with your other changes.</T>
            </View>
          ) : null}
        </ScrollViewContent>
      </ScrollView>
      {step === 3 && matched ? (
        <View layout={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 14, flexDirection: 'row' }}>
          <BigButton label={ticked.size ? `Propose ${ticked.size} line${ticked.size === 1 ? '' : 's'}` : 'Tick lines to bring in'} tone="primary" isDisabled={!ticked.size} onPress={bringIn} />
        </View>
      ) : null}
      {step === 4 && done ? (
        <View layout={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: insets.bottom + 14, flexDirection: 'row', gap: 10 }}>
          <BigButton label="Undo" icon="undo-2" onPress={() => { if (store.undoIf(done.label)) { uiStore.toast('Taken back.'); nav.goBack() } else uiStore.toast('Something else changed since; use the undo list.') }} layout={{ flex: 0.8 }} />
          <BigButton label={`Open ${target?.book ?? 'it'}`} tone="primary" onPress={() => { nav.goBack(); if (target) void openPlace(nav, session, uiStore, { projectId, fileId: target.id, chapterId: target.chapterIds[0] }) }} layout={{ flex: 1.2 }} />
        </View>
      ) : null}
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

const COMPUTER = 'On the computer for now'

/** The laptop's Specialized importers; none are on the phone yet. */
const SPECIALIZED: [string, string, IconName][] = [
  ['Paratext project', 'A whole project, with its books', 'book-open'],
  ['Word document', 'DOCX, one line per paragraph', 'file-text'],
  ['Subtitles', 'SRT or VTT, with their timing', 'captions'],
  ['Spreadsheet', 'CSV or TSV, a column per language', 'table-2'],
  ['Biblica IDML', 'InDesign stories', 'book-image'],
  ['Open Bible Stories', 'Stories with their pictures', 'book-a'],
  ['Notes and markdown', 'Markdown files as lines', 'sticky-note'],
]

/** A radio card (the laptop's): a plain selection circle — a thin ring with a dot when chosen — and no bold outline. */
function RadioCard({ on, title, sub, tint, dimmedWhy, onPress }: { on: boolean; title: string; sub: string; tint?: string; dimmedWhy?: string; onPress: () => void }) {
  const p = usePalette()
  const ring = tint ?? p.blue
  return (
    <Pressable onPress={onPress} pressedScale={0.99} style={{ background: p.paper, cornerRadius: 16, borderColor: p.line, opacity: dimmedWhy ? 0.5 : 1 }} layout={{ borderWidth: 1, paddingVertical: 12, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
      <View style={{ borderColor: on ? ring : p.quiet, cornerRadius: 10 }} layout={{ width: 20, height: 20, borderWidth: 1.5, marginTop: 1, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        {on ? <View style={{ background: ring, cornerRadius: 5 }} layout={{ width: 10, height: 10 }} /> : null}
      </View>
      <View layout={{ flex: 1, minWidth: 0 }}>
        <T t="cardTitle" color={p.ink}>{title}</T>
        <T t="cardSub" color={p.quiet} layout={{ marginTop: 2 }}>{sub}</T>
      </View>
    </Pressable>
  )
}

/** A format tile, two to a row: the laptop's icon in a small square, the name (and Beta), one short line under it. */
function Tile({ icon, title, sub, beta, onPress }: { icon: IconName; title: string; sub: string; beta?: boolean; onPress?: () => void }) {
  const p = usePalette()
  const [, uiStore] = useUi()
  const dim = !onPress
  return (
    <Pressable onPress={onPress ?? (() => uiStore.toast(`${title} is on the computer for now.`))} pressedScale={0.98} style={{ background: p.paper, cornerRadius: 14, borderColor: p.line, opacity: dim ? 0.5 : 1 }} layout={{ width: '48.8%', minHeight: 92, borderWidth: 1, padding: 12, gap: 6 }}>
      <View style={{ background: p.tint, cornerRadius: 8 }} layout={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name={icon} size={16} color={p.blue} />
      </View>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <T t="cardTitle" color={p.ink} numberOfLines={2} layout={{ flexShrink: 1 }}>{title}</T>
        {beta ? <T t="tileSub" color={p.violet}>Beta</T> : null}
      </View>
      {/* Wraps rather than cut off ("On the computer for now" takes two lines in a narrow tile) */}
      <T t="cardSub" color={p.quiet}>{sub}</T>
    </Pressable>
  )
}
