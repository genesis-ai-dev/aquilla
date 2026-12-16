'use no memo'
// The React Compiler would cache what this reads from the session store, whose objects never change identity; it
// re-renders on every store change instead (useSession subscribes).

// A published Bible as new source text (Dec 16), the website's "Bible API" importer on a phone: Translation → Books →
// Done. The open translations come from bible.helloao.org (data/publishedBible.ts); the person searches, picks one,
// ticks the books (the whole Bible, a testament, or single books) and each book becomes its own file.

import { LegendList } from '@legendapp/list/react-native'
import { Button, Checkbox, Spinner } from 'heroui-native'
import { BookOpen, ChevronRight, CloudOff } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { bibleBooks, bibleFiles, bibleTranslations, filterTranslations, testamentOf, type BibleBook, type BibleTranslation } from '../../data/publishedBible'
import { Stopped } from '../../data/limit'
import { importFileOf, type ImportFile } from '../../data/sourceParse'
import { useSession } from '../../state/app'
import { Icon } from '../Icon'
import { Hint } from '../rows'
import { SearchBox } from '../settings/parts'
import { useLoad } from '../settings/useLoad'
import { notify } from '../toast'
import { plural, withoutSent } from './logic'
import { DoneMessage, Footer, ImportHeader, StepBar, StepTitle, useHardwareBack } from './StepBar'

const STEPS = ['Translation', 'Books', 'Done'] as const

export function BibleImport({ projectId, onBack }: { projectId: string; onBack: () => void }) {
  const session = useSession()
  const [step, setStep] = useState(0)
  const [typed, setTyped] = useState('')
  const [chosen, setChosen] = useState<BibleTranslation | undefined>(undefined)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const [sending, setSending] = useState<string | undefined>(undefined)
  const [done, setDone] = useState<{ files: number; lines: number; shown: boolean } | undefined>(undefined)
  const list = useLoad('helloao:translations', bibleTranslations)
  const books = useLoad(`helloao:books:${chosen?.id ?? ''}`, () => (chosen ? bibleBooks(chosen.id) : Promise.resolve([] as BibleBook[])))
  const name = session.projectById(projectId)?.name ?? ''

  // The download from bible.helloao.org can be stopped by going back; sending to the server can't
  const download = useRef<AbortController | undefined>(undefined)
  const [downloading, setDownloading] = useState(false)
  const back = () => {
    if (downloading) return download.current?.abort()
    return step === 0 || step === 2 ? onBack() : setStep(step - 1)
  }
  useHardwareBack(!sending || downloading, back)

  const pick = (t: BibleTranslation) => {
    setChosen(t)
    setTicked(new Set())
    setStep(1)
  }
  const all = books.data ?? []
  const setAll = (which: 'all' | 'OT' | 'NT' | 'none') => setTicked(new Set(which === 'none' ? [] : all.filter((b) => which === 'all' || testamentOf(b) === which).map((b) => b.id)))
  const toggle = (id: string) =>
    setTicked((t) => {
      const n = new Set(t)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  const send = async () => {
    if (!chosen || !ticked.size) return
    setSending('Downloading the translation…')
    const ac = new AbortController()
    download.current = ac
    setDownloading(true)
    let files: ImportFile[] = []
    try {
      const parsed = await bibleFiles(chosen, ticked, new Map(all.map((b) => [b.id, b.order])), {
        all,
        signal: ac.signal,
        onProgress: (d, t) => setSending(`Downloading chapter ${Math.min(d + 1, t)} of ${t}…`),
      })
      setDownloading(false)
      files = parsed.map(importFileOf)
      setSending(`Sending ${plural(files.length, 'book')}…`)
      const r = await session.importFiles(projectId, files, (d, t) => setSending(t > 1 ? `Sending ${Math.min(d + 1, t)} of ${t} books…` : 'Sending…'))
      setDone({ files: r.files.length, lines: r.count, shown: r.shown })
      setStep(2)
    } catch (e) {
      // Books already in are unticked, so trying again sends only the rest (never a second copy of a book)
      const sent = (e as { sent?: number }).sent
      if (sent) setTicked((t) => withoutSent(t, files, sent))
      if (!(e instanceof Stopped)) notify(e instanceof Error ? e.message : 'The Bible didn’t come in.')
    } finally {
      setDownloading(false)
      download.current = undefined
      setSending(undefined)
    }
  }

  const shown = filterTranslations(list.data ?? [], typed)
  const header = (
    <>
      <ImportHeader title="A published Bible" sub={chosen && step > 0 ? `${chosen.englishName || chosen.name} · ${name}` : name} onBack={sending && !downloading ? undefined : back} />
      <StepBar steps={STEPS} at={step} />
    </>
  )

  if (step === 0)
    return (
      <View className="flex-1 bg-background">
        {header}
        <View className="gap-3 px-4 pb-2">
          <StepTitle>Which translation?</StepTitle>
          <SearchBox value={typed} onChange={setTyped} placeholder="Language or name" />
          {list.loading && !list.data ? <Spinner size="sm" /> : null}
          {list.error ? <Hint icon={CloudOff}>{list.error}</Hint> : null}
        </View>
        <LegendList
          data={shown}
          keyExtractor={(t) => t.id}
          estimatedItemSize={72}
          contentContainerStyle={{ paddingBottom: 24 }}
          renderItem={({ item: t }) => (
            <Pressable accessibilityRole="button" onPress={() => pick(t)} className="mx-4 mb-2 flex-row items-center gap-3 rounded-3xl bg-surface px-4 py-3 shadow-surface active:opacity-70">
              <Icon icon={BookOpen} size={20} tone="accent" />
              <View className="min-w-0 flex-1">
                <Text className="font-sans text-base font-medium leading-6 text-foreground" numberOfLines={1}>
                  {t.englishName || t.name}
                </Text>
                <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={1}>
                  {`${t.languageEnglishName || t.languageName || t.language} · ${plural(t.numberOfBooks, 'book')}`}
                </Text>
              </View>
              <Icon icon={ChevronRight} size={18} tone="muted" />
            </Pressable>
          )}
        />
      </View>
    )

  if (step === 2 && done)
    return (
      <View className="flex-1 bg-background">
        {header}
        <DoneMessage title={`${plural(done.files, 'book')} imported`}>
          {done.shown ? `${plural(done.lines, 'line')} from ${chosen?.englishName || chosen?.name}, ready to translate in ${name}.` : 'They are on the server. They show here once this phone’s changes have gone out and the project is opened again.'}
        </DoneMessage>
        <View className="flex-1" />
        <Footer>
          <Button size="lg" className="flex-1" onPress={onBack}>
            Done
          </Button>
        </Footer>
      </View>
    )

  return (
    <View className="flex-1 bg-background">
      {header}
      <View className="gap-2 px-4 pb-2">
        <StepTitle>Which books?</StepTitle>
        <View className="flex-row flex-wrap gap-2">
          <Button size="sm" variant="secondary" onPress={() => setAll('all')}>
            Whole Bible
          </Button>
          <Button size="sm" variant="secondary" onPress={() => setAll('OT')}>
            Old Testament
          </Button>
          <Button size="sm" variant="secondary" onPress={() => setAll('NT')}>
            New Testament
          </Button>
          {ticked.size ? (
            <Button size="sm" variant="ghost" onPress={() => setAll('none')}>
              Untick all
            </Button>
          ) : null}
        </View>
        {books.loading && !books.data?.length ? <Spinner size="sm" /> : null}
        {books.error ? <Hint icon={CloudOff}>{books.error}</Hint> : null}
      </View>
      <LegendList
        data={all}
        keyExtractor={(b) => b.id}
        estimatedItemSize={60}
        extraData={ticked}
        contentContainerStyle={{ paddingBottom: 16 }}
        renderItem={({ item: b }) => {
          const on = ticked.has(b.id)
          return (
            <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => toggle(b.id)} className="mx-4 mb-2 flex-row items-center gap-3 rounded-3xl bg-surface px-4 py-3 shadow-surface active:opacity-80">
              <Checkbox isSelected={on} onSelectedChange={() => toggle(b.id)} />
              <Text className="flex-1 font-sans text-base leading-6 text-foreground" numberOfLines={1}>
                {b.commonName || b.name}
              </Text>
              <Text className="font-sans text-sm leading-5 text-muted">{plural(b.numberOfChapters, 'chapter')}</Text>
            </Pressable>
          )
        }}
      />
      <Footer>
        <Button size="lg" className="flex-1" isDisabled={!ticked.size || !!sending || !session.canReach} onPress={() => void send()}>
          {sending ? <Spinner size="sm" /> : null}
          <Button.Label>{sending ?? (!session.canReach ? 'Needs a connection' : ticked.size ? `Import ${plural(ticked.size, 'book')}` : 'Tick the books to bring in')}</Button.Label>
        </Button>
      </Footer>
    </View>
  )
}
