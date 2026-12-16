'use no memo'
// Search, and find and replace, for the open file (as the NitroUI app's SearchScreen): a full page with four tabs,
// Search, Passages, Replace and Bible data. Matches are highlighted inside small cards. Replace shows each change
// struck through with the new words beside it, a tick per line, and one button at the bottom that says how many
// will change. Results come 50 at a time in a LegendList. Tapping a result points the file screen at its chapter,
// brings the line into view (state/ui.ts reveal) and goes back.

import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, Card, Checkbox, SearchField, Tabs } from 'heroui-native'
import { BookMarked, BookOpen, ChevronDown, Replace as ReplaceIcon, TextSearch } from 'lucide-react-native'
import { useEffect, useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon } from '../components/Icon'
import { Hint } from '../components/rows'
import { notify } from '../components/toast'
import { previewReplace, search, type Replacement, type Run, type SearchOptions, type SearchResult } from '../data/search'
import { useApp, useSession, useUi } from '../state/app'
import { fileTitle } from '../data/types'
import { scopeLines, type SearchScope } from '../data/searchScope'
import { showChapter } from '../state/open'

const PAGE = 50
type Tab = 'search' | 'passages' | 'replace' | 'bible'
const FIELD_NAMES: Record<SearchOptions['field'], string> = { both: 'Source and translation', source: 'Source text', target: 'Translation' }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// Earlier searches, kept while the app is open ("Previously viewed")
let recentQueries: string[] = []

type Item = { kind: 'result'; r: SearchResult } | { kind: 'change'; r: Replacement; on: boolean } | { kind: 'more'; left: number }

export default function SearchPage() {
  const params = useLocalSearchParams<{ tab?: Tab }>()
  const session = useSession()
  const { ui: uiStore } = useApp()
  const [ui] = useUi()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const store = session.project
  const [tab, setTab] = useState<Tab>(params.tab ?? 'search')
  const [query, setQuery] = useState('')
  const [replaceWith, setReplaceWith] = useState('')
  const [opts, setOpts] = useState<SearchOptions>({ matchCase: false, wholeWord: true, pattern: false, field: 'both' })
  const [preserveCase, setPreserveCase] = useState(true)
  const [shown, setShown] = useState(PAGE)
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set())
  // This file, or every file of the project on the phone (the website searches the whole project; the phone has it)
  const [scope, setScope] = useState<SearchScope>('file')
  const file = store && ui.fileId ? store.project.files[ui.fileId] : undefined
  const rev = store?.getRevision() ?? 0

  const fileCount = store ? Object.keys(store.project.files).length : 0
  // Replace stays in the open file: changing many files at once is easier to check on a bigger screen
  const scopeNow: SearchScope = tab === 'search' && fileCount > 1 ? scope : 'file'
  const lines = useMemo(
    () => (store && file ? scopeLines(store, scopeNow === 'file' ? [file.id] : Object.keys(store.project.files)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rev, file, store, scopeNow],
  )
  const notHere = store && scopeNow === 'project' ? store.pendingFiles() : []
  const results = useMemo(() => (tab === 'search' ? search(lines, query, opts) : []), [lines, query, opts, tab])
  const changes = useMemo(() => (tab === 'replace' ? previewReplace(lines, query, replaceWith, { ...opts, preserveCase }) : []), [lines, query, replaceWith, opts, preserveCase, tab])
  const ticked = changes.filter((c) => !unticked.has(c.lineId))
  useEffect(() => setShown(PAGE), [query, tab, opts, scope])

  if (!store || !file)
    return (
      <View className="flex-1 bg-background p-4">
        <Stack.Screen options={{ headerShown: true, title: 'Search' }} />
        <Hint>Open a file to search it.</Hint>
      </View>
    )

  const open = (lineId: string) => {
    const line = store.line(lineId)
    if (!line) return
    if (query && !recentQueries.includes(query)) recentQueries = [query, ...recentQueries].slice(0, 5)
    // A line in another file: the file screen moves to that file
    const inFile = store.chapter(line.chapterId).fileId
    if (inFile !== file.id) showChapter(session, uiStore, store, inFile, line.chapterId)
    uiStore.set({ chapterId: line.chapterId, focus: { lineId, half: 'target' } })
    uiStore.reveal(lineId)
    setTimeout(() => {
      if (uiStore.get().focus?.lineId === lineId) uiStore.set({ focus: undefined })
    }, 2500)
    router.back()
  }
  const toggle = (lineId: string) =>
    setUnticked((s) => {
      const n = new Set(s)
      if (n.has(lineId)) n.delete(lineId)
      else n.add(lineId)
      return n
    })
  const doReplace = () => {
    const r = store.replaceTargets(ticked.map((c) => ({ lineId: c.lineId, text: c.newText })))
    if (r.ok) {
      notify(`Replaced in ${plural(r.count ?? 0, 'line', 'lines')}`, { label: 'Undo', run: () => store.undo() })
      setUnticked(new Set())
      router.back()
    } else notify(r.reason)
  }

  const items: Item[] = []
  if (tab === 'search') {
    results.slice(0, shown).forEach((r) => items.push({ kind: 'result', r }))
    if (results.length > shown) items.push({ kind: 'more', left: results.length - shown })
  } else if (tab === 'replace') {
    changes.slice(0, shown).forEach((r) => items.push({ kind: 'change', r, on: !unticked.has(r.lineId) }))
    if (changes.length > shown) items.push({ kind: 'more', left: changes.length - shown })
  }
  const count = tab === 'search' ? results.length : changes.length

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: 'Search' }} />
      <View className="gap-2 px-4 pb-2 pt-1">
        <SearchField value={query} onChange={setQuery}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={tab === 'replace' ? 'Find' : `Search ${fileTitle(file)}`} autoFocus />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        {tab === 'replace' ? (
          <SearchField value={replaceWith} onChange={setReplaceWith}>
            <SearchField.Group>
              <View className="pl-3">
                <Icon icon={ReplaceIcon} size={18} />
              </View>
              <SearchField.Input placeholder="Replace with" />
              <SearchField.ClearButton />
            </SearchField.Group>
          </SearchField>
        ) : null}
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} variant="secondary">
          <Tabs.List>
            <Tabs.ScrollView>
              <Tabs.Indicator />
              <Tabs.Trigger value="search">
                <Tabs.Label>Search</Tabs.Label>
              </Tabs.Trigger>
              <Tabs.Trigger value="passages">
                <Tabs.Label>Passages</Tabs.Label>
              </Tabs.Trigger>
              <Tabs.Trigger value="replace">
                <Tabs.Label>Replace</Tabs.Label>
              </Tabs.Trigger>
              <Tabs.Trigger value="bible">
                <Tabs.Label>Bible data</Tabs.Label>
              </Tabs.Trigger>
            </Tabs.ScrollView>
          </Tabs.List>
        </Tabs>
      </View>

      {tab === 'search' || tab === 'replace' ? (
        <>
          <View className="flex-row flex-wrap items-center gap-x-4 gap-y-2 px-4 pb-1">
            {tab === 'search' ? (
              <>
                <CheckWord label="Match case" on={opts.matchCase} onChange={(v) => setOpts({ ...opts, matchCase: v })} />
                <CheckWord label="Whole word" on={opts.wholeWord} onChange={(v) => setOpts({ ...opts, wholeWord: v })} />
                <CheckWord label="Pattern" on={opts.pattern} onChange={(v) => setOpts({ ...opts, pattern: v })} />
              </>
            ) : (
              <>
                <CheckWord label="Preserve case" on={preserveCase} onChange={setPreserveCase} />
                <View className="flex-1" />
                <Button variant="ghost" size="sm" onPress={() => setUnticked(new Set(changes.map((c) => c.lineId)))}>
                  Select none
                </Button>
              </>
            )}
          </View>
          {tab === 'search' ? (
            <View className="flex-row gap-5 px-4 pb-1">
              <Pressable onPress={() => (fileCount === 1 ? notify('This project has one file, so the project and the file are the same.') : setScope(scope === 'file' ? 'project' : 'file'))} className="h-10 flex-row items-center gap-1" accessibilityRole="button" accessibilityHint="Search this file or the whole project">
                <Text className="font-sans text-sm font-medium leading-5 text-accent">{scopeNow === 'project' ? 'Whole project' : 'This file'}</Text>
                <Icon icon={ChevronDown} size={16} tone="accent" />
              </Pressable>
              <Pressable onPress={() => setOpts({ ...opts, field: opts.field === 'both' ? 'source' : opts.field === 'source' ? 'target' : 'both' })} className="h-10 flex-row items-center gap-1" accessibilityRole="button">
                <Text className="font-sans text-sm font-medium leading-5 text-accent">{FIELD_NAMES[opts.field]}</Text>
                <Icon icon={ChevronDown} size={16} tone="accent" />
              </Pressable>
            </View>
          ) : (
            <View className="px-4">
              <Hint>Replacing text removes the validation on the lines it changes.</Hint>
            </View>
          )}
          {query === '' ? (
            <View className="px-4 pt-1">
              {recentQueries.length > 0 && tab === 'search' ? (
                <View className="gap-1">
                  <Text className="pb-1 font-sans text-sm font-medium leading-5 text-muted">Previously viewed</Text>
                  {recentQueries.map((q) => (
                    <Pressable key={q} onPress={() => setQuery(q)} className="h-11 justify-center" accessibilityRole="button">
                      <Text className="font-sans text-base leading-6 text-foreground">{q}</Text>
                    </Pressable>
                  ))}
                </View>
              ) : (
                <Hint icon={TextSearch}>{tab === 'search' ? `Type to search ${scopeNow === 'project' ? store.project.name : fileTitle(file)}, in the source and the translation.` : 'Type what to find, then what to put in its place.'}</Hint>
              )}
            </View>
          ) : (
            <Text className="px-5 pb-2 pt-1 font-sans text-sm font-medium leading-5 text-muted">
              {tab === 'search' ? `${plural(count, 'match', 'matches')} in ${scopeNow === 'project' ? plural(fileCount - notHere.length, 'file', 'files') : fileTitle(file)}` : `${plural(count, 'line', 'lines')} would change`}
            </Text>
          )}
          {notHere.length ? (
            <View className="flex-row items-center gap-2 px-4 pb-2">
              <View className="flex-1">
                <Hint>{`${plural(notHere.length, 'file isn’t', 'files aren’t')} on this phone yet, so ${notHere.length === 1 ? 'it isn’t' : 'they aren’t'} searched.`}</Hint>
              </View>
              <Button
                size="sm"
                variant="secondary"
                isDisabled={notHere.some((id) => store.fileState(id).kind === 'loading')}
                onPress={() => (session.canReach ? void store.loadAllFiles() : notify('Getting files needs a connection.'))}
              >
                {notHere.some((id) => store.fileState(id).kind === 'loading') ? 'Getting…' : 'Get them'}
              </Button>
            </View>
          ) : null}
          <LegendList
            data={items}
            keyExtractor={(it) => (it.kind === 'more' ? 'more' : it.kind === 'result' ? `${it.r.lineId}.${it.r.field}` : it.r.lineId)}
            estimatedItemSize={110}
            recycleItems
            keyboardShouldPersistTaps="handled"
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + (tab === 'replace' ? 96 : 24) }}
            renderItem={({ item }) =>
              item.kind === 'more' ? (
                <Button variant="secondary" className="my-2" onPress={() => setShown((s) => s + PAGE)}>
                  {`Show ${Math.min(PAGE, item.left)} more`}
                </Button>
              ) : item.kind === 'result' ? (
                <ResultCard r={item.r} onPress={() => open(item.r.lineId)} />
              ) : (
                <ResultCard r={item.r} ticked={item.on} onPress={() => toggle(item.r.lineId)} />
              )
            }
          />
          {tab === 'replace' ? (
            <View className="border-t border-separator bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
              <Button isDisabled={ticked.length === 0 || !store.can('replace')} onPress={doReplace}>
                {`Replace ${ticked.length} of ${changes.length}`}
              </Button>
            </View>
          ) : null}
        </>
      ) : tab === 'passages' ? (
        <View className="px-4 pt-2">
          <Hint icon={BookOpen}>Passages finds parallel passages (the same story or saying told elsewhere) for the verse you are on. It asks the server, so it is not in this sample.</Hint>
        </View>
      ) : (
        <View className="px-4 pt-2">
          <Hint icon={BookMarked}>Bible data searches word studies and place names, with Back to results and Open on bibletranslation.org. It asks the server, so it is not in this sample.</Hint>
        </View>
      )}
    </View>
  )
}

/** A checkbox with its word; the whole thing is the tap target. */
function CheckWord({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!on)} className="h-11 flex-row items-center gap-2" accessibilityRole="checkbox" accessibilityState={{ checked: on }}>
      <Checkbox isSelected={on} onSelectedChange={onChange} />
      <Text className="font-sans text-sm leading-5 text-foreground">{label}</Text>
    </Pressable>
  )
}

/** The words with the match marked (yellow), or a change: removed words struck through, added words in green. */
function Runs({ runs }: { runs: Run[] }) {
  return (
    <Text className="font-sans text-base leading-6 text-foreground">
      {runs.map((r, i) =>
        r.kind === 'match' ? (
          <Text key={i} className="bg-warning/30 font-semibold">
            {r.text}
          </Text>
        ) : r.kind === 'removed' ? (
          <Text key={i} className="text-danger line-through">
            {r.text}
          </Text>
        ) : r.kind === 'added' ? (
          <Text key={i} className="font-semibold text-success">
            {r.text}
          </Text>
        ) : (
          <Text key={i}>{r.text}</Text>
        ),
      )}
    </Text>
  )
}

/** A result card: the reference in blue, then the words with the match marked; a change has a tick. */
function ResultCard({ r, onPress, ticked }: { r: SearchResult | Replacement; onPress: () => void; ticked?: boolean }) {
  const field = 'field' in r ? (r.field === 'source' ? 'Source' : 'Translation') : undefined
  return (
    <Pressable onPress={onPress} accessibilityRole="button" className="mb-2.5 active:opacity-80">
      <Card className="gap-1">
        <View className="flex-row items-center gap-1.5">
          <Text className="font-sans text-sm font-semibold leading-5 text-accent">{r.ref}</Text>
          {field ? <Text className="flex-1 font-sans text-xs leading-4 text-muted">{field}</Text> : <View className="flex-1" />}
          {ticked !== undefined ? <Checkbox isSelected={ticked} onSelectedChange={onPress} /> : null}
        </View>
        <Runs runs={r.runs} />
      </Card>
    </Pressable>
  )
}
