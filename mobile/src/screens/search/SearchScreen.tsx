'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// Search, and find and replace (mock-up "search", "replace"): a full page. Matches are highlighted in yellow inside
// small cards set in the scripture font. Replace shows each change struck through in red with the new words in
// green, a tick per match, and one button that says how many will change. Results come 50 at a time.

import { useEffect, useMemo, useRef, useState } from 'react'
import { createListDataSource, List, useSafeAreaInsets, View, type ListItem, type TextInputRef } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { previewReplace, search, type Replacement, type SearchOptions, type SearchResult } from '../../data/search'
import { useApp, useProject, useUi } from '../../app/state'
import { useNav, useParams, type SearchTab } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { BigButton, CheckWord, Pressable, RunsText, Tick } from '../../ui/parts'
import { Hint } from '../../ui/sheet'
import { T } from '../../ui/T'
import { Input } from '../../ui/Input'
import { plural } from '../../ui/format'
import { ToastView } from '../common'

const PAGE = 50
const FIELD_NAMES: Record<SearchOptions['field'], string> = { both: 'Source and translation', source: 'Source text', target: 'Translation' }

type Items = {
  result: { r: SearchResult }
  change: { r: Replacement; on: boolean }
  more: { left: number }
}

export function SearchScreen() {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const params = useParams('Search')
  const { ui: uiStore } = useApp()
  const [ui] = useUi()
  const store = useProject()
  const nav = useNav()
  const [tab, setTab] = useState<SearchTab>(params?.tab ?? 'search')
  const [query, setQuery] = useState('')
  const [replaceWith, setReplaceWith] = useState('')
  const [queryKey, setQueryKey] = useState(0)
  const [opts, setOpts] = useState<SearchOptions>({ matchCase: false, wholeWord: true, pattern: false, field: 'both' })
  const [preserveCase, setPreserveCase] = useState(true)
  const [shown, setShown] = useState(PAGE)
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set())
  const [recent, setRecent] = useState<string[]>([])
  const file = store.file(ui.fileId)
  const field = useRef<TextInputRef>(null)
  useEffect(() => {
    const id = setTimeout(() => field.current?.focus(), 300)
    return () => clearTimeout(id)
  }, [queryKey])

  const lines = useMemo(
    () => file.chapterIds.flatMap((cid) => store.chapterLines(cid).map((line) => ({ line, chapter: store.chapter(cid) }))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store.getRevision(), file],
  )
  const results = useMemo(() => (tab === 'search' ? search(lines, query, opts) : []), [lines, query, opts, tab])
  const changes = useMemo(() => (tab === 'replace' ? previewReplace(lines, query, replaceWith, { ...opts, preserveCase }) : []), [lines, query, replaceWith, opts, preserveCase, tab])
  const ticked = changes.filter((c) => !unticked.has(c.lineId))

  useEffect(() => setShown(PAGE), [query, tab, opts])

  const dataSource = useMemo(() => createListDataSource<Items>(), [])
  useEffect(() => {
    const items: ListItem<Items>[] = []
    if (tab === 'search') {
      results.slice(0, shown).forEach((r) => items.push({ type: 'result', key: `${r.lineId}.${r.field}`, data: { r } }))
      if (results.length > shown) items.push({ type: 'more', key: 'more', data: { left: results.length - shown } })
    } else if (tab === 'replace') {
      changes.slice(0, shown).forEach((r) => items.push({ type: 'change', key: r.lineId, data: { r, on: !unticked.has(r.lineId) } }))
      if (changes.length > shown) items.push({ type: 'more', key: 'more', data: { left: changes.length - shown } })
    }
    dataSource.replaceData(items)
  }, [results, changes, shown, tab, unticked, dataSource])

  const open = (lineId: string) => {
    const line = store.line(lineId)
    if (!line) return
    if (query && !recent.includes(query)) setRecent((r) => [query, ...r].slice(0, 5))
    uiStore.set({ chapterId: line.chapterId, focus: { lineId, half: 'target' } })
    uiStore.reveal(lineId)
    setTimeout(() => {
      if (uiStore.get().focus?.lineId === lineId) uiStore.set({ focus: undefined })
    }, 2500)
    nav.goBack()
  }
  const openRef = useRef(open)
  openRef.current = open

  const renderers = useMemo(
    () => ({
      result: ({ item }: { item: ListItem<Items, 'result'> }) => <ResultCard r={item.data.r} onPress={() => openRef.current(item.data.r.lineId)} />,
      change: ({ item }: { item: ListItem<Items, 'change'> }) => (
        <ResultCard
          r={item.data.r}
          ticked={item.data.on}
          onPress={() =>
            setUnticked((s) => {
              const n = new Set(s)
              if (n.has(item.data.r.lineId)) n.delete(item.data.r.lineId)
              else n.add(item.data.r.lineId)
              return n
            })
          }
        />
      ),
      more: ({ item }: { item: ListItem<Items, 'more'> }) => (
        <View layout={{ paddingVertical: 8, flexDirection: 'row' }}>
          <BigButton label={`Show ${Math.min(PAGE, item.data.left)} more`} onPress={() => setShown((s) => s + PAGE)} />
        </View>
      ),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const doReplace = () => {
    const r = store.replaceTargets(ticked.map((c) => ({ lineId: c.lineId, text: c.newText })))
    if (r.ok) {
      uiStore.toast(`Replaced in ${plural(r.count ?? 0, 'line', 'lines')}`, { label: 'Undo', run: () => store.undo() })
      setUnticked(new Set())
      nav.goBack()
    } else uiStore.toast(r.reason)
  }

  const count = tab === 'search' ? results.length : changes.length
  return (
    <View style={{ background: p.mist }} layout={{ flex: 1, paddingTop: insets.top }}>
      {/* .sfield */}
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 8, paddingBottom: 10, paddingLeft: 14, paddingRight: 12 }}>
        <View style={{ background: p.inputFill, cornerRadius: 17, boxShadow: shadows.card }} layout={{ flex: 1, height: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
          <Icon name="search" size={20} color={p.quiet} />
          <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} key={queryKey} ref={field} placeholder={tab === 'replace' ? 'Find' : 'Search this file'} onTextChanged={(c) => setQuery(c.text)} layout={{ flex: 1, height: 46 }} />
          {query ? (
            <Pressable
              onPress={() => {
                setQuery('')
                setQueryKey((k) => k + 1)
              }}
              layout={{ width: 32, height: 40, alignItems: 'center', justifyContent: 'center' }}
            >
              <Icon name="x" size={19} color={p.quiet} />
            </Pressable>
          ) : null}
        </View>
        <Pressable onPress={() => nav.goBack()} layout={{ height: 44, justifyContent: 'center' }}>
          <T t="rowStrong" color={p.blue}>Cancel</T>
        </Pressable>
      </View>

      {/* .tabs2 */}
      <View layout={{ flexDirection: 'row', gap: 2, paddingHorizontal: 12, paddingBottom: 8 }}>
        {(
          [
            ['search', 'Search'],
            ['passages', 'Passages'],
            ['replace', 'Replace'],
            ['bible', 'Bible data'],
          ] as [SearchTab, string][]
        ).map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} style={{ background: tab === k ? p.ink : undefined, cornerRadius: 13 }} layout={{ height: 40, paddingHorizontal: 10, justifyContent: 'center', flexShrink: 0 }}>
            <T t="tab" color={tab === k ? p.paper : p.quiet}>{label}</T>
          </Pressable>
        ))}
      </View>

      {tab === 'replace' ? (
        <View layout={{ paddingLeft: 14, paddingRight: 12, paddingBottom: 10 }}>
          <View style={{ background: p.inputFill, cornerRadius: 17, boxShadow: shadows.card }} layout={{ height: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 }}>
            <Icon name="replace" size={20} color={p.quiet} />
            <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} placeholder="Replace with" onTextChanged={(c) => setReplaceWith(c.text)} layout={{ flex: 1, height: 46 }} />
          </View>
        </View>
      ) : null}

      {tab === 'search' || tab === 'replace' ? (
        <>
          {/* .opts */}
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 2, paddingHorizontal: 16, paddingBottom: 6 }}>
            {tab === 'search' ? (
              <>
                <CheckWord label="Match case" on={opts.matchCase} onPress={() => setOpts({ ...opts, matchCase: !opts.matchCase })} />
                <CheckWord label="Whole word" on={opts.wholeWord} onPress={() => setOpts({ ...opts, wholeWord: !opts.wholeWord })} />
                <CheckWord label="Pattern" on={opts.pattern} onPress={() => setOpts({ ...opts, pattern: !opts.pattern })} />
              </>
            ) : (
              <>
                <CheckWord label="Preserve case" on={preserveCase} onPress={() => setPreserveCase(!preserveCase)} />
                <View layout={{ flex: 1 }} />
                <Pressable onPress={() => setUnticked(new Set(changes.map((c) => c.lineId)))} layout={{ height: 36, justifyContent: 'center' }}>
                  <T t="rowRightStrong" color={p.blue}>Select none</T>
                </Pressable>
              </>
            )}
          </View>
          {tab === 'search' ? (
            // .scope
            <View layout={{ flexDirection: 'row', gap: 18, paddingTop: 4, paddingHorizontal: 20, paddingBottom: 8 }}>
              <Pressable onPress={() => uiStore.toast('This sample project has one file, so the project and the file are the same.')} layout={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <T t="rowRightStrong" color={p.blue}>This file</T>
                <Icon name="chevron-down" size={17} color={p.blue} />
              </Pressable>
              <Pressable onPress={() => setOpts({ ...opts, field: opts.field === 'both' ? 'source' : opts.field === 'source' ? 'target' : 'both' })} layout={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <T t="rowRightStrong" color={p.blue}>{FIELD_NAMES[opts.field]}</T>
                <Icon name="chevron-down" size={17} color={p.blue} />
              </Pressable>
            </View>
          ) : (
            <Hint>Replacing text removes the validation on the lines it changes.</Hint>
          )}
          {query === '' ? (
            recent.length > 0 && tab === 'search' ? (
              <View layout={{ paddingHorizontal: 20, gap: 8 }}>
                <T t="groupLabel" color={p.quiet}>Previously viewed</T>
                {recent.map((q) => (
                  <T key={q} t="row" color={p.ink}>{q}</T>
                ))}
              </View>
            ) : (
              <Hint icon="text-search">{tab === 'search' ? `Type to search ${file.book}, in the source and the translation.` : 'Type what to find, then what to put in its place.'}</Hint>
            )
          ) : (
            <T t="groupLabel" color={p.quiet} layout={{ paddingTop: 2, paddingHorizontal: 20, paddingBottom: 8 }}>
              {tab === 'search' ? `${plural(count, 'match', 'matches')} in ${file.book}` : `${plural(count, 'line', 'lines')} would change`}
            </T>
          )}
          <List dataSource={dataSource} renderers={renderers} estimatedItemSize={110} contentPadding={{ left: 12, right: 12, bottom: insets.bottom + (tab === 'replace' ? 96 : 24) }} layout={{ flex: 1 }} />
          {tab === 'replace' ? (
            <View layout={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 16, flexDirection: 'row' }}>
              <BigButton tone="primary" label={`Replace ${ticked.length} of ${changes.length}`} isDisabled={ticked.length === 0 || !store.can('replace')} onPress={doReplace} />
            </View>
          ) : null}
        </>
      ) : tab === 'passages' ? (
        <Hint icon="book-open">Passages finds parallel passages (the same story or saying told elsewhere) for the verse you are on. It asks the server, so it is not in this sample.</Hint>
      ) : (
        <Hint icon="book-marked">Bible data searches word studies and place names, with Back to results and Open on bibletranslation.org. It asks the server, so it is not in this sample.</Hint>
      )}
      <ToastView ui={ui} uiStore={uiStore} />
    </View>
  )
}

/** .res — a result card: the reference in blue, then the words with the match marked. */
function ResultCard({ r, onPress, ticked }: { r: SearchResult | Replacement; onPress: () => void; ticked?: boolean }) {
  const p = usePalette()
  const shadows = useShadows()
  const field = 'field' in r ? (r.field === 'source' ? 'Source' : 'Translation') : undefined
  return (
    <Pressable onPress={onPress} pressedScale={0.99} style={{ background: p.paper, cornerRadius: 20, boxShadow: shadows.card }} layout={{ paddingTop: 12, paddingHorizontal: 16, paddingBottom: 14, marginBottom: 10 }}>
      <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: ticked === undefined ? 0 : 36 }}>
        <T t="resultRef" color={p.blue}>{r.ref}</T>
        {field ? <T t="resultField" color={p.quiet}>{field}</T> : null}
      </View>
      <View layout={{ marginTop: 4, paddingRight: ticked === undefined ? 0 : 36 }}>
        <RunsText runs={r.runs} t="result" color={p.ink} />
      </View>
      {ticked !== undefined ? (
        <View layout={{ position: 'absolute', right: 14, top: 12 }}>
          <Tick on={ticked} />
        </View>
      ) : null}
    </Pressable>
  )
}
