'use no memo'
// Area 7, the Comments page for a project (q216: threads grouped under their line, with the line's source and
// translation and Go to line). Filters are plain-text menus (Open ▾, All files ▾, Anyone ▾, Any time ▾, Sort ▾); one
// quiet line says how many are on, with Clear filters. The ⋯ holds Export these threads and Refresh.
// Also here: a message's ⋯ sheet, and the line's comments sheet opened from a card in the file.

import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useApp, useProject, useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { shortRef, threadsOf, type Line, type Thread } from '../../data/types'
import { Icon } from '../../ui/Icon'
import { BigButton, Pressable, RoundButton } from '../../ui/parts'
import { T } from '../../ui/T'
import { EmptyNote, Header, Page, SearchField } from '../../ui/frame'
import { Group, GroupLabel, Hint, Row, SheetScreen } from '../../ui/sheet'
import { openChoice } from '../../ui/choice'
import { copyText, shareFile } from '../../native/phone'
import { ScrollView, ScrollViewContent, useSafeAreaInsets } from 'nitro-ui-renderer'
import { ToastView } from '../common'
import { showChapter } from '../getin/open'
import { nameOf, noCommentReason, ThreadView } from './Thread'
import { Field } from '../../ui/frame'
import type { ProjectStore } from '../../data/store'

type Filters = { status: 'open' | 'resolved' | 'all'; file: string; who: 'anyone' | 'started' | 'mention' | 'wrote'; since: 'any' | '7' | '30'; sort: 'open' | 'activity' | 'newest' }
const DEFAULTS: Filters = { status: 'open', file: 'all', who: 'anyone', since: 'any', sort: 'open' }
const LABEL = {
  status: { open: 'Open', resolved: 'Resolved', all: 'Open and resolved' },
  who: { anyone: 'Anyone', started: 'Started by me', mention: 'Mentioning me', wrote: 'I wrote in' },
  since: { any: 'Any time', '7': 'Last 7 days', '30': 'Last 30 days' },
  sort: { open: 'Sort: open first', activity: 'Sort: latest activity', newest: 'Sort: newest first' },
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
  const last = (x: Item) => x.last
  return list.sort((a, b) => (f.sort === 'newest' ? b.thread.head.at - a.thread.head.at : f.sort === 'activity' ? last(b) - last(a) : Number(!!a.thread.head.resolved) - Number(!!b.thread.head.resolved) || last(b) - last(a)))
}

/** The threads as a spreadsheet (CSV): one row per message. */
export function threadsCsv(store: ProjectStore, items: Item[]) {
  const rows = [['File', 'Line', 'Status', 'Who', 'When', 'Text']]
  for (const { line, thread } of items) {
    const ch = store.chapter(line.chapterId)
    const file = store.project.files[ch.fileId]
    for (const m of [thread.head, ...thread.replies]) {
      rows.push([file?.book || file?.targetBook || '', shortRef(ch, line), thread.head.resolved ? 'Resolved' : 'Open', nameOf(store, m.author), new Date(m.at).toISOString().slice(0, 16).replace('T', ' '), m.deleted ? '[deleted]' : m.text])
    }
  }
  return rows.map((r) => r.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n')
}

export function CommentsScreen() {
  const p = usePalette()
  const shadows = useShadows()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [f, setF] = useState<Filters>(kept)
  const [q, setQ] = useState('')
  const store = session.project
  const setFilters = (next: Filters) => {
    kept = next
    setF(next)
  }
  const back = () => nav.goBack()
  if (!store) {
    return (
      <Page>
        <Header title="Comments" onBack={back} />
        <EmptyNote icon="message-square" title="Open the project first" text="Comments come with the project’s copy on this phone." />
      </Page>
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
  const fileName = (id: string) => {
    const x = store.project.files[id]
    return x ? x.book || x.targetBook : 'File'
  }
  const menu = <K extends keyof Filters>(key: K, title: string, options: [string, string][]) => () =>
    openChoice(nav, { title, value: f[key], options: options.map(([k, label]) => ({ key: k, label })) }, (k) => setFilters({ ...f, [key]: k }))
  const filterButton = (label: string, onPress: () => void) => (
    <Pressable key={label} onPress={onPress} layout={{ height: 44, marginRight: 16, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
      <T t="rowRightStrong" color={p.blue}>{label}</T>
      <Icon name="chevron-down" size={16} color={p.blue} />
    </Pressable>
  )
  const goTo = (line: Line) => {
    const ch = store.chapter(line.chapterId)
    showChapter(session, uiStore, store, ch.fileId, ch.id, line.id)
    nav.navigate('Work')
  }
  const total = store.allThreads().length
  return (
    <Page>
      <Header
        title="Comments"
        sub={store.project.name}
        onBack={back}
        right={<RoundButton icon="ellipsis" onPress={() => nav.navigate('CommentsMenu', { count: items.length, filters: JSON.stringify(f), q })} />}
      />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingTop: 4, paddingBottom: insets.bottom + 40 }}>
          <View layout={{ paddingHorizontal: 12, paddingBottom: 4 }}>
            <SearchField value={q} onChange={setQ} placeholder="Search comments" />
          </View>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 20, paddingTop: 4 }}>
            {filterButton(LABEL.status[f.status], menu('status', 'Show', Object.entries(LABEL.status)))}
            {filterButton(f.file === 'all' ? 'All files' : fileName(f.file), menu('file', 'File', [['all', 'All files'], ...files.map((x) => [x.id, x.book || x.targetBook] as [string, string])]))}
            {filterButton(LABEL.who[f.who], menu('who', 'Written by', Object.entries(LABEL.who)))}
            {filterButton(LABEL.since[f.since], menu('since', 'Started', Object.entries(LABEL.since)))}
            {filterButton(LABEL.sort[f.sort], menu('sort', 'Sort', Object.entries(LABEL.sort)))}
          </View>
          {on > 0 ? (
            <View layout={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 4 }}>
              <T t="rowSub" color={p.quiet}>{`${on} filter${on > 1 ? 's' : ''} on · `}</T>
              <Pressable onPress={() => setFilters(DEFAULTS)} layout={{ height: 32, justifyContent: 'center' }}>
                <T t="rowRightStrong" color={p.blue}>Clear filters</T>
              </Pressable>
            </View>
          ) : null}
          <View layout={{ paddingTop: 8 }}>
            {groups.map(({ line, items: inLine }) => {
              const ch = store.chapter(line.chapterId)
              const file = store.project.files[ch.fileId]
              return (
                <View key={line.id} style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ marginHorizontal: 12, marginBottom: 16, overflow: 'hidden' }}>
                  <View style={{ background: p.wash }} layout={{ paddingTop: 12, paddingBottom: 12, paddingLeft: 16, paddingRight: 14 }}>
                    <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <T t="resultRef" color={p.blue} layout={{ flex: 1 }} numberOfLines={1}>{`${file?.book || file?.targetBook || ''} ${shortRef(ch, line)}`}</T>
                      <Pressable onPress={() => goTo(line)} layout={{ height: 36, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <T t="rowRightStrong" color={p.blue}>Go to line</T>
                        <Icon name="arrow-right" size={16} color={p.blue} />
                      </Pressable>
                    </View>
                    <T t="lineSource" color={p.slate} layout={{ marginTop: 4 }}>{line.source}</T>
                    {line.target ? <T t="lineTarget" color={p.ink} layout={{ marginTop: 4 }}>{line.target}</T> : <T t="lineTarget" color={p.quiet} layout={{ marginTop: 4 }}>Not translated yet</T>}
                  </View>
                  {inLine.map(({ thread }) => (
                    <ThreadView key={thread.head.id} lineId={line.id} headId={thread.head.id} compact flat />
                  ))}
                </View>
              )
            })}
            {groups.length === 0 ? (
              <EmptyNote icon="message-square" title={total ? 'Nothing matches' : 'No comments yet'} text={total ? 'Try other filters.' : 'Comments people leave on lines show up here.'}>
                {on > 0 ? <BigButton label="Clear filters" onPress={() => setFilters(DEFAULTS)} layout={{ flex: 0, width: 200, marginTop: 14 }} /> : null}
              </EmptyNote>
            ) : null}
          </View>
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

/** The Comments page's ⋯: Export these threads, Refresh. */
export function CommentsMenuSheet() {
  const { filters, q } = useParams('CommentsMenu')
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const store = session.project
  const items = store ? filtered(store, { ...DEFAULTS, ...(JSON.parse(filters) as Partial<Filters>) }, q) : []
  return (
    <SheetScreen title="Comments" onClose={() => nav.goBack()}>
      <Group>
        <Row
          icon="file-down"
          label="Export these threads"
          sub={`${items.length} thread${items.length === 1 ? '' : 's'} as a spreadsheet (CSV)`}
          onPress={() => {
            nav.goBack()
            if (!store || items.length === 0) return ui.toast('Nothing to export.')
            const ok = shareFile(`comments-${store.project.name.replace(/\s+/g, '-')}.csv`, threadsCsv(store, items), 'text/csv', 'Comments')
            if (!ok) ui.toast('This phone can’t share files from the app.')
          }}
        />
        <Row
          icon="refresh-cw"
          label="Refresh"
          sub={session.canReach ? 'Brings in new comments now' : 'Waits until you’re back online'}
          onPress={() => {
            nav.goBack()
            void store?.syncNow()
            ui.toast(session.canReach ? 'Up to date.' : 'Offline: it checks when you’re back.')
          }}
        />
      </Group>
    </SheetScreen>
  )
}

/** A message's ⋯: copy a link, edit your own, delete; on a thread's first message, delete the whole thread. */
export function CommentMenuSheet() {
  const { lineId, commentId, isHead } = useParams('CommentMenu')
  const store = useProject()
  const { ui } = useApp()
  const nav = useNav()
  const line = store.line(lineId)
  const m = line?.comments.find((c) => c.id === commentId)
  if (!line || !m) return <SheetScreen title="This message" onClose={() => nav.goBack()}><Hint>This message is gone.</Hint></SheetScreen>
  const ch = store.chapter(line.chapterId)
  const words = m.deleted ? '[deleted]' : m.text
  return (
    <SheetScreen title="This message" sub={`${nameOf(store, m.author)}: “${words.slice(0, 40)}${words.length > 40 ? '…' : ''}”`} onClose={() => nav.goBack()}>
      <Group>
        <Row
          icon="link-2"
          label="Copy a link to it"
          onPress={() => {
            nav.goBack()
            copyText(`https://aquilla.app/p/${store.project.id}/f/${ch.fileId}?line=${encodeURIComponent(lineId)}&comment=${commentId}`)
            ui.toast('Link copied.')
          }}
        />
        {store.canEditComment(lineId, commentId) ? (
          <Row icon="pencil" label="Edit" onPress={() => { nav.goBack(); ui.set({ editingComment: commentId }) }} />
        ) : (
          <Row icon="pencil" label="Edit" disabledWhy={m.deleted ? 'This message was deleted.' : 'You can edit only your own words.'} />
        )}
        {store.canDeleteComment(lineId, commentId) ? (
          <Row
            icon="trash-2"
            label="Delete this message"
            tone="danger"
            onPress={() => {
              nav.goBack()
              const r = store.deleteComment(lineId, commentId)
              if (r.ok) ui.toast('Message deleted.', { label: 'Undo', run: () => store.undo() })
              else ui.toast(r.reason)
            }}
          />
        ) : (
          <Row icon="trash-2" label="Delete this message" disabledWhy={m.deleted ? 'This message was deleted.' : 'Your own messages, or Maintainers for anyone’s.'} />
        )}
      </Group>
      {isHead ? (
        <>
          <GroupLabel>The whole thread</GroupLabel>
          <Group>
            {store.canDeleteThread(lineId, commentId) ? (
              <Row
                icon="trash-2"
                label="Delete the whole thread"
                tone="danger"
                onPress={() => {
                  nav.goBack()
                  const r = store.deleteThread(lineId, commentId)
                  if (r.ok) ui.toast('Thread deleted.', { label: 'Undo', run: () => store.undo() })
                  else ui.toast(r.reason)
                }}
              />
            ) : (
              <Row icon="trash-2" label="Delete the whole thread" disabledWhy="Maintainers delete resolved threads." />
            )}
          </Group>
        </>
      ) : null}
    </SheetScreen>
  )
}

/**
 * A line's comments, as a half sheet over the file: the line's source and translation, its threads (each with its
 * own Reply), one field pinned at the bottom for a new thread, and ‹ › to walk to the previous or next line.
 */
export function LineCommentsSheet({ lineId, walk, onClose }: { lineId: string; walk: { onPrev?: () => void; onNext?: () => void }; onClose: () => void }) {
  const p = usePalette()
  const { ui } = useApp()
  const store = useProject()
  const [text, setText] = useState('')
  const [showResolved, setShowResolved] = useState(false)
  const line = store.line(lineId)
  if (!line) return null
  const ch = store.chapter(line.chapterId)
  const threads = threadsOf(line).filter((t) => !(t.head.deleted && t.replies.every((r) => r.deleted)))
  const open = threads.filter((t) => !t.head.resolved)
  const resolved = threads.length - open.length
  const shown = threads.filter((t) => showResolved || !t.head.resolved)
  const canComment = store.can('comment')
  const post = () => {
    const r = store.addComment(lineId, text)
    if (!r.ok) return ui.toast(r.reason)
    setText('')
  }
  return (
    <SheetScreen
      title={`Comments on ${shortRef(ch, line)}`}
      sub={`${open.length} open${resolved ? `, ${resolved} resolved` : ''}`}
      onClose={onClose}
      nav={walk}
      pinned={
        canComment ? (
          <View layout={{ flex: 1, flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <View style={{ background: p.paper, borderColor: p.line, cornerRadius: 17 }} layout={{ flex: 1, minWidth: 0, height: 50, borderWidth: 1, paddingLeft: 14, paddingRight: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Field value={text} onChange={setText} placeholder="New comment on this line" layout={{ flex: 1, minWidth: 0, height: 46 }} />
              <Pressable onPress={() => setText(text + (text && !text.endsWith(' ') ? ' @' : '@'))} layout={{ width: 32, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="at-sign" size={18} color={p.quiet} />
              </Pressable>
            </View>
            <Pressable onPress={post} isDisabled={text.trim() === ''} style={{ background: p.blue, cornerRadius: 17, opacity: text.trim() === '' ? 0.5 : 1 }} layout={{ width: 50, height: 50, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="send" size={20} color={p.onBlue} />
            </Pressable>
          </View>
        ) : (
          <T t="hint" color={p.quiet} layout={{ flex: 1, paddingHorizontal: 6 }}>{noCommentReason(store)}</T>
        )
      }
    >
      <View style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 10, paddingVertical: 14, paddingHorizontal: 16 }}>
        <T t="lineSource" color={p.slate}>{line.source}</T>
        {line.target ? <T t="lineTarget" color={p.ink} layout={{ marginTop: 6 }}>{line.target}</T> : <T t="lineTarget" color={p.quiet} layout={{ marginTop: 6 }}>Not translated yet</T>}
      </View>
      {shown.map((t) => (
        <ThreadView key={t.head.id} lineId={lineId} headId={t.head.id} replyButton />
      ))}
      {threads.length === 0 ? <Hint icon="message-square">No comments on this line yet. Start one below; everyone on the project sees it.</Hint> : null}
      {resolved > 0 ? (
        <Pressable onPress={() => setShowResolved(!showResolved)} layout={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 22, marginVertical: 4, height: 44 }}>
          <Icon name="ellipsis" size={18} color={p.blue} />
          <T t="rowRightStrong" color={p.blue}>{showResolved ? 'Hide resolved' : `Show resolved (${resolved})`}</T>
        </Pressable>
      ) : null}
    </SheetScreen>
  )
}
