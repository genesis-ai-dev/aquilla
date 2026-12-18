'use no memo'
// A project's Comments page (area 7, q216): threads grouped under their line, with the line's source and translation
// and Go to line. Logic as the NitroUI app's CommentsScreen: filters (Open / Resolved, file, written by, started,
// sort) and search; Export these threads (CSV) and Refresh.
// Phone layout (Dec 14): search at the top, Filters and ⋯ at the bottom (thumb zone), both opening bottom sheets.
// Tapping a thread, or its Reply, opens the line's comments in a sheet with the one field above the keyboard.

import { useBibleType } from '../../components/bibleFont'
import { LegendList } from '@legendapp/list/react-native'
import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Button, SearchField, Spinner, type BottomSheetRef } from 'heroui-native'
import { ArrowRight, Ellipsis, FileDown, ListFilter, RefreshCw } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Share, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChoiceGroup } from '../../components/comments/ChoiceGroup'
import { nameOf, plural } from '../../components/comments/format'
import { CommentComposer, LineCommentsBody, lineCommentsTitle, ThreadCard, useReplyTarget } from '../../components/comments/LineComments'
import { Icon } from '../../components/Icon'
import { Empty, Group, Row } from '../../components/rows'
import { Sheet } from '../../components/Sheet'
import { notify } from '../../components/toast'
import type { ProjectStore } from '../../data/store'
import { fileTitle, shortRef, type Line, type Thread } from '../../data/types'
import { useApp, useSession } from '../../state/app'
import { openFile } from '../../state/open'

type Filters = { status: 'open' | 'resolved' | 'all'; file: string; who: 'anyone' | 'started' | 'mention' | 'wrote'; since: 'any' | '7' | '30'; sort: 'open' | 'activity' | 'newest' }
const DEFAULTS: Filters = { status: 'open', file: 'all', who: 'anyone', since: 'any', sort: 'open' }
const LABEL = {
  status: { open: 'Open', resolved: 'Resolved', all: 'Open and resolved' },
  who: { anyone: 'Anyone', started: 'Started by me', mention: 'Mentioning me', wrote: 'I wrote in' },
  since: { any: 'Any time', '7': 'Last 7 days', '30': 'Last 30 days' },
  sort: { open: 'Open first', activity: 'Latest activity', newest: 'Newest first' },
} as const

// The page's filters last while the app is open (going to a line and back keeps them)
let kept: Filters = DEFAULTS

type Item = { line: Line; thread: Thread; last: number }

function filtered(store: ProjectStore, f: Filters, q: string, now = Date.now()): Item[] {
  const me = store.me
  const first = me.name.split(' ')[0]!.toLowerCase()
  const list = store.allThreads().filter(({ line, thread }) => {
    const { head, replies } = thread
    const all = [head, ...replies]
    if (f.status === 'open' && head.resolved) return false
    if (f.status === 'resolved' && !head.resolved) return false
    if (f.file !== 'all' && store.chapter(line.chapterId).fileId !== f.file) return false
    if (f.who === 'started' && head.author !== me.id) return false
    if (f.who === 'wrote' && !all.some((m) => m.author === me.id)) return false
    if (f.who === 'mention' && !all.some((m) => m.text.toLowerCase().includes('@' + first) || m.text.toLowerCase().includes('@' + me.id.toLowerCase()))) return false
    if (f.since !== 'any' && head.at < now - Number(f.since) * 86_400_000) return false
    if (q && !all.map((m) => m.text).join(' ').toLowerCase().includes(q.toLowerCase())) return false
    return true
  })
  return list.sort((a, b) =>
    f.sort === 'newest' ? b.thread.head.at - a.thread.head.at : f.sort === 'activity' ? b.last - a.last : Number(!!a.thread.head.resolved) - Number(!!b.thread.head.resolved) || b.last - a.last,
  )
}

/** The threads as a spreadsheet (CSV): one row per message. */
function threadsCsv(store: ProjectStore, items: Item[]) {
  const rows = [['File', 'Line', 'Status', 'Who', 'When', 'Text']]
  for (const { line, thread } of items) {
    const ch = store.chapter(line.chapterId)
    const file = store.project.files[ch.fileId]
    for (const m of [thread.head, ...thread.replies]) {
      rows.push([(file ? fileTitle(file) : ''), shortRef(ch, line), thread.head.resolved ? 'Resolved' : 'Open', nameOf(store, m.author), new Date(m.at).toISOString().slice(0, 16).replace('T', ' '), m.deleted ? '[deleted]' : m.text])
    }
  }
  return rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n')
}

export default function CommentsPage() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>()
  const session = useSession()
  const bible = useBibleType()
  const { ui } = useApp()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const [f, setF] = useState<Filters>(kept)
  const [q, setQ] = useState('')
  const [lineId, setLineId] = useState<string | undefined>(undefined)
  const filterSheet = useRef<BottomSheetRef>(null)
  const menuSheet = useRef<BottomSheetRef>(null)
  const lineSheet = useRef<BottomSheetRef>(null)
  const open = session.open
  const store = open.kind === 'open' && open.projectId === projectId ? session.project : undefined

  useEffect(() => {
    if (!store) void session.openProject(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  const setFilters = (next: Filters) => {
    kept = next
    setF(next)
  }
  const header = <Stack.Screen options={{ headerShown: true, title: 'Comments' }} />

  if (!store) {
    return (
      <View className="flex-1 items-center justify-center gap-3 bg-background px-8">
        {header}
        {open.kind === 'failed' && open.projectId === projectId ? (
          <>
            <Text className="text-center font-sans text-base leading-6 text-foreground">{open.message}</Text>
            <Button variant="secondary" onPress={() => void session.openProject(projectId)}>
              Try again
            </Button>
          </>
        ) : (
          <>
            <Spinner />
            <Text className="text-center font-sans text-base leading-6 text-muted">Opening the project’s comments…</Text>
          </>
        )}
      </View>
    )
  }

  const items = filtered(store, f, q)
  const groups: { line: Line; items: Item[] }[] = []
  for (const it of items) {
    const g = groups.find((x) => x.line.id === it.line.id)
    if (g) g.items.push(it)
    else groups.push({ line: it.line, items: [it] })
  }
  const on = (['status', 'file', 'who', 'since'] as const).filter((k) => f[k] !== DEFAULTS[k]).length
  const files = Object.values(store.project.files)
  const total = store.allThreads().length

  const goTo = (line: Line) => {
    const ch = store.chapter(line.chapterId)
    void openFile(session, ui, router, store, ch.fileId, ch.id, line.id)
  }
  const openLine = (id: string) => {
    setLineId(id)
    void lineSheet.current?.present()
  }
  const lineTitle = lineId ? lineCommentsTitle(store, lineId) : { title: 'Comments', sub: undefined }

  return (
    <View className="flex-1 bg-background">
      {header}
      <LegendList
        data={groups}
        keyExtractor={(g) => g.line.id}
        estimatedItemSize={220}
        recycleItems={false}
        extraData={bible.sans}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 96 }}
        ListHeaderComponent={
          <View className="gap-2 pb-3 pt-2">
            <SearchField value={q} onChange={setQ}>
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder="Search comments" />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
            <Text className="px-1 font-sans text-sm leading-5 text-muted">
              {`${store.project.name} · ${LABEL.status[f.status]} · ${plural(items.length, 'thread', 'threads')}${on > 0 ? ` · ${plural(on, 'filter', 'filters')} on` : ''}`}
            </Text>
          </View>
        }
        renderItem={({ item: { line, items: inLine } }) => {
          const ch = store.chapter(line.chapterId)
          const file = store.project.files[ch.fileId]
          return (
            <View className="mb-4 gap-2">
              <Pressable accessibilityRole="button" onPress={() => openLine(line.id)} className="gap-1 rounded-3xl bg-surface px-4 py-3 shadow-surface active:opacity-80">
                <View className="flex-row items-center gap-2">
                  <Text className="flex-1 font-sans text-sm font-semibold leading-5 text-accent" numberOfLines={1}>{`${(file ? fileTitle(file) : '')} ${shortRef(ch, line)}`}</Text>
                  <Pressable accessibilityRole="button" onPress={() => goTo(line)} className="h-9 flex-row items-center gap-1 pl-3 active:opacity-60">
                    <Text className="font-sans text-sm font-medium leading-5 text-accent">Go to line</Text>
                    <Icon icon={ArrowRight} size={16} tone="accent" />
                  </Pressable>
                </View>
                <Text className="font-serif text-[15px] text-slate" style={[{ lineHeight: bible.line(24) }, bible.font(line.source, 'regular')]} numberOfLines={2}>{line.source}</Text>
                <Text className={`${line.target ? 'font-serif-text text-foreground' : 'font-sans text-muted'} text-base`} style={[{ lineHeight: line.target ? bible.line(28) : 28 }, line.target ? bible.font(line.target) : undefined]} numberOfLines={2}>{line.target || 'Not translated yet'}</Text>
              </Pressable>
              {inLine.map(({ thread }) => (
                <ThreadCard key={thread.head.id} lineId={line.id} headId={thread.head.id} compact onReply={() => openLine(line.id)} />
              ))}
            </View>
          )
        }}
        ListEmptyComponent={
          <View className="items-center gap-3">
            <Empty>{total ? 'Nothing matches. Try other filters.' : 'No comments yet. Comments people leave on lines show up here.'}</Empty>
            {on > 0 ? (
              <Button variant="secondary" onPress={() => setFilters(DEFAULTS)}>
                Clear filters
              </Button>
            ) : null}
          </View>
        }
      />

      {/* Thumb zone: Filters and the page's ⋯ */}
      <View className="absolute inset-x-0 bottom-0 flex-row gap-3 bg-background px-4 pt-2" style={{ paddingBottom: insets.bottom + 12 }}>
        <Button variant="secondary" className="flex-1" onPress={() => void filterSheet.current?.present()}>
          <Icon icon={ListFilter} tone="accent" size={18} />
          <Button.Label>{on > 0 ? `Filters (${on} on)` : 'Filters'}</Button.Label>
        </Button>
        <Button variant="secondary" isIconOnly accessibilityLabel="More" onPress={() => void menuSheet.current?.present()}>
          <Icon icon={Ellipsis} tone="accent" />
        </Button>
      </View>

      <Sheet
        sheetRef={filterSheet}
        title="Filters"
        sub={plural(items.length, 'thread', 'threads')}
        detents={[0.6, 1]}
        footer={
          <>
            <Button variant="secondary" className="flex-1" isDisabled={on === 0 && f.sort === DEFAULTS.sort} onPress={() => setFilters(DEFAULTS)}>
              Clear filters
            </Button>
            <Button className="flex-1" onPress={() => void filterSheet.current?.dismiss()}>
              {`Show ${items.length}`}
            </Button>
          </>
        }
      >
        <ChoiceGroup label="Show" value={f.status} options={Object.entries(LABEL.status) as [Filters['status'], string][]} onChange={(status) => setFilters({ ...f, status })} />
        <ChoiceGroup label="File" value={f.file} options={[['all', 'All files'], ...files.map((x) => [x.id, fileTitle(x)] as [string, string])]} onChange={(file) => setFilters({ ...f, file })} />
        <ChoiceGroup label="Written by" value={f.who} options={Object.entries(LABEL.who) as [Filters['who'], string][]} onChange={(who) => setFilters({ ...f, who })} />
        <ChoiceGroup label="Started" value={f.since} options={Object.entries(LABEL.since) as [Filters['since'], string][]} onChange={(since) => setFilters({ ...f, since })} />
        <ChoiceGroup label="Sort" value={f.sort} options={Object.entries(LABEL.sort) as [Filters['sort'], string][]} onChange={(sort) => setFilters({ ...f, sort })} />
      </Sheet>

      <Sheet sheetRef={menuSheet} title="Comments" sub={store.project.name}>
        <Group>
          <Row
            icon={FileDown}
            title="Export these threads"
            sub={`${plural(items.length, 'thread', 'threads')} as a spreadsheet (CSV)`}
            onPress={() => {
              void menuSheet.current?.dismiss()
              if (items.length === 0) return notify('Nothing to export.')
              void Share.share({ title: `Comments, ${store.project.name}`, message: threadsCsv(store, items) }).catch(() => notify('This phone couldn’t share the file.'))
            }}
          />
          <Row
            icon={RefreshCw}
            title="Refresh"
            sub={session.canReach ? 'Brings in new comments now' : 'Waits until you’re back online'}
            onPress={() => {
              void menuSheet.current?.dismiss()
              void store.syncNow()
              notify(session.canReach ? 'Up to date.' : 'Offline: it checks when you’re back.')
            }}
          />
        </Group>
      </Sheet>

      <LineSheet lineSheet={lineSheet} lineId={lineId} title={lineTitle.title} sub={lineTitle.sub} onGo={() => {
        const line = lineId ? store.line(lineId) : undefined
        void lineSheet.current?.dismiss()
        if (line) goTo(line)
      }} />
    </View>
  )
}

/** A line's comments over the page, with the one field in the footer. */
function LineSheet({ lineSheet, lineId, title, sub, onGo }: { lineSheet: React.RefObject<BottomSheetRef | null>; lineId?: string; title: string; sub?: string; onGo: () => void }) {
  const [, setTarget] = useReplyTarget(lineId ?? '')
  return (
    <Sheet
      sheetRef={lineSheet}
      title={title}
      sub={sub}
      detents={[0.7, 1]}
      onDismissed={() => setTarget(undefined)}
      footer={lineId ? <CommentComposer lineId={lineId} /> : undefined}
    >
      {lineId ? (
        <>
          <LineCommentsBody lineId={lineId} />
          <Button variant="ghost" onPress={onGo}>
            <Button.Label>Go to line</Button.Label>
            <Icon icon={ArrowRight} size={16} tone="accent" />
          </Button>
        </>
      ) : null}
    </Sheet>
  )
}
