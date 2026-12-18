'use no memo'
// A line's comments (area 7), for the line's ⋯ sheet and the project's Comments page. Logic as the NitroUI app's
// Thread.tsx and LineCommentsSheet (screens/comments/): threads with their replies, Resolve / Reopen, each message's
// ⋯ (Copy a link, Edit your own, Delete; Delete the whole thread on a first message), Try again for a refused
// message, the amber "Waiting to send" and "The translation changed since this was written" notes, @mentions.
//
// One field writes everything: CommentComposer goes in the sheet's footer (above the keyboard, thumb zone). It starts
// a new thread, or replies to the thread whose Reply was tapped (it says "Replying to …" with an X). A message's ⋯
// opens its actions in place under it, so there is never a sheet on top of a sheet.

import { useBibleType } from '../bibleFont'
import * as Clipboard from 'expo-clipboard'
import { Button, Input, TextField, useThemeColor } from 'heroui-native'
import { AtSign, Check, CheckCheck, CircleAlert, Clock, Link2, MessageSquare, Pencil, RotateCcw, Send, Trash2 } from 'lucide-react-native'
import { useState, useSyncExternalStore } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ROLE_NAME } from '../../data/server'
import type { ProjectStore } from '../../data/store'
import { shortRef, threadsOf, type Comment, type Thread } from '../../data/types'
import { useProject } from '../../state/app'
import { CloseButton } from '../CloseButton'
import { PersonAvatar } from '../Avatar'
import { Icon } from '../Icon'
import { Hint } from '../rows'
import { notify, report } from '../toast'
import { ago, nameOf } from './format'
import { holdMenu } from '../hold'

// ------------------------------------------------------------------ who the composer answers, and unsent words

/** Per line: the thread the composer replies to (undefined = a new thread). Shared by the body and the composer. */
const replyTo = new Map<string, string | undefined>()
/** Unsent words per line and thread, kept while the app is open. */
const drafts: Record<string, string> = {}
const listeners = new Set<() => void>()
let rev = 0
function emit() {
  rev += 1
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** The thread the line's composer is replying to, and a setter. */
export function useReplyTarget(lineId: string): [string | undefined, (headId: string | undefined) => void] {
  useSyncExternalStore(subscribe, () => rev)
  return [
    replyTo.get(lineId),
    (headId) => {
      replyTo.set(lineId, headId)
      emit()
    },
  ]
}

/** The thread with this first message on a line (threads are rebuilt on every change). */
export function findThread(store: ProjectStore, lineId: string, headId: string): Thread | undefined {
  const line = store.line(lineId)
  return line ? threadsOf(line).find((t) => t.head.id === headId) : undefined
}

// ------------------------------------------------------------------ message words

/** Comment words with @mentions in the accent colour and **bold** in bold. */
export function MessageText({ text, deleted, lines }: { text: string; deleted?: boolean; lines?: number }) {
  if (deleted) return <Text className="font-sans text-base leading-6 text-muted">[deleted]</Text>
  const parts = text.split(/(\*\*[^*]+\*\*|@[\w.-]+)/)
  return (
    <Text className="font-sans text-base leading-6 text-foreground" numberOfLines={lines}>
      {parts.map((part, i) =>
        part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
          <Text key={i} className="font-semibold">
            {part.slice(2, -2)}
          </Text>
        ) : part.startsWith('@') && part.length > 1 ? (
          <Text key={i} className="font-medium text-accent">
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </Text>
  )
}

function Note({ icon, children }: { icon: typeof Clock; children: string }) {
  return (
    <View className="mt-2 flex-row items-center gap-1.5">
      <Icon icon={icon} size={16} tone="warning" />
      <Text className="flex-1 font-sans text-sm leading-5 text-warning">{children}</Text>
    </View>
  )
}

/** A text action under a message or thread (Reply, Resolve, Try again). */
function Act({ label, icon, tone = 'accent', onPress }: { label: string; icon?: typeof Check; tone?: 'accent' | 'danger'; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="h-11 flex-row items-center gap-1.5 pr-4 active:opacity-60">
      {icon ? <Icon icon={icon} size={16} tone={tone} /> : null}
      <Text className={`font-sans text-sm font-medium leading-5 ${tone === 'danger' ? 'text-danger' : 'text-accent'}`}>{label}</Text>
    </Pressable>
  )
}

function Person({ store, id, size = 'sm' }: { store: ProjectStore; id: string; size?: 'sm' | 'md' }) {
  const name = nameOf(store, id)
  return (
    <PersonAvatar name={name} size={size} />
  )
}

// ------------------------------------------------------------------ one thread

type ThreadProps = {
  lineId: string
  headId: string
  /** On the Comments page: fold a resolved thread to one line, and show at most two lines per message. */
  compact?: boolean
  /** Replying happens in the composer: Reply points it at this thread. Without it (the page), Reply opens the line. */
  onReply?: () => void
}

export function ThreadCard({ lineId, headId, compact, onReply }: ThreadProps) {
  const store = useProject()
  const thread = findThread(store, lineId, headId)
  const [unfolded, setUnfolded] = useState(false)
  const [menuFor, setMenuFor] = useState<string | undefined>(undefined)
  const [editing, setEditing] = useState<{ id: string; text: string } | undefined>(undefined)
  const [replyTarget, setReplyTarget] = useReplyTarget(lineId)
  const line = store.line(lineId)
  if (!thread || !line) return null
  const { head, replies } = thread
  const canComment = store.can('comment')
  const canResolve = store.canResolveThread(lineId, headId)

  if (head.resolved && compact && !unfolded) {
    const who = [...new Set([head.author, ...replies.map((r) => r.author)])].map((id) => nameOf(store, id))
    const n = 1 + replies.length
    return (
      <Pressable accessibilityRole="button" onPress={() => setUnfolded(true)} className="flex-row items-center gap-2.5 rounded-2xl bg-surface px-4 py-3 active:opacity-80">
        <Icon icon={CheckCheck} size={18} tone="success" />
        <Text className="flex-1 font-sans text-sm leading-5 text-muted">{`Resolved: ${n} comment${n === 1 ? '' : 's'} from ${who.join(' and ')}`}</Text>
        <Text className="font-sans text-sm font-medium leading-5 text-accent">Show</Text>
      </Pressable>
    )
  }

  const toggleResolved = () => {
    const r = store.setThreadResolved(lineId, headId, !head.resolved)
    report(r, head.resolved ? 'Thread reopened.' : 'Thread resolved.', () => store.undo())
  }

  const menu = (m: Comment, isHead: boolean) => {
    const ch = store.chapter(line.chapterId)
    const canEdit = store.canEditComment(lineId, m.id)
    const canDelete = store.canDeleteComment(lineId, m.id)
    const canDeleteThread = isHead && store.canDeleteThread(lineId, m.id)
    return (
      <View className="mt-1 flex-row flex-wrap">
        <Act
          icon={Link2}
          label="Copy a link"
          onPress={() => {
            setMenuFor(undefined)
            void Clipboard.setStringAsync(`https://aquilla.app/p/${store.project.id}/f/${ch.fileId}?line=${encodeURIComponent(lineId)}&comment=${m.id}`).then(
              () => notify('Link copied.'),
              () => notify('Couldn’t reach the phone’s clipboard.'),
            )
          }}
        />
        <Act
          icon={Pencil}
          label="Edit"
          onPress={() => {
            setMenuFor(undefined)
            if (!canEdit) return notify(m.deleted ? 'This message was deleted.' : 'You can edit only your own words.')
            setEditing({ id: m.id, text: m.text })
          }}
        />
        <Act
          icon={Trash2}
          tone="danger"
          label="Delete"
          onPress={() => {
            setMenuFor(undefined)
            if (!canDelete) return notify(m.deleted ? 'This message was deleted.' : 'Your own messages, or Maintainers for anyone’s.')
            report(store.deleteComment(lineId, m.id), 'Message deleted.', () => store.undo())
          }}
        />
        {isHead ? (
          <Act
            icon={Trash2}
            tone="danger"
            label="Delete the whole thread"
            onPress={() => {
              setMenuFor(undefined)
              if (!canDeleteThread) return notify('Maintainers delete resolved threads.')
              report(store.deleteThread(lineId, m.id), 'Thread deleted.', () => store.undo())
            }}
          />
        ) : null}
      </View>
    )
  }

  const message = (m: Comment, isHead: boolean) => {
    const isEditing = editing?.id === m.id
    return (
      // Hold a message for its actions (q302: no ⋯ on rows); only the held message reacts
      <Pressable
        key={m.id}
        onLongPress={() => setMenuFor(menuFor === m.id ? undefined : m.id)}
        disabled={isEditing}
        accessibilityHint="Hold for the message’s actions"
        {...holdMenu(() => setMenuFor(menuFor === m.id ? undefined : m.id))}
        className={`flex-row gap-3 rounded-xl active:bg-default ${isHead ? '' : 'ml-10 mt-3'}`}
      >
        <Person store={store} id={m.author} />
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-2">
            <Text className="shrink font-sans text-sm font-semibold leading-5 text-foreground" numberOfLines={1}>
              {nameOf(store, m.author)}
            </Text>
            <Text className="font-sans text-xs leading-4 text-muted">{`${ago(m.at)}${m.edited && !m.deleted ? ' · edited' : ''}`}</Text>
            {isHead && head.resolved ? (
              <View className="flex-row items-center gap-1">
                <Icon icon={Check} size={14} tone="success" />
                <Text className="font-sans text-xs leading-4 text-success">Resolved</Text>
              </View>
            ) : null}
          </View>
          {isEditing ? (
            <View className="mt-1 gap-2">
              <TextField>
                <Input value={editing.text} onChangeText={(t) => setEditing({ id: m.id, text: t })} autoFocus multiline />
              </TextField>
              <View className="flex-row gap-2">
                <Button size="sm" variant="secondary" onPress={() => setEditing(undefined)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  isDisabled={!editing.text.trim()}
                  onPress={() => {
                    const r = store.editComment(lineId, m.id, editing.text)
                    if (!r.ok) return notify(r.reason)
                    setEditing(undefined)
                    notify('Comment edited.', { label: 'Undo', run: () => store.undo() })
                  }}
                >
                  Save
                </Button>
              </View>
            </View>
          ) : (
            <MessageText text={m.text} deleted={m.deleted} lines={compact ? 3 : undefined} />
          )}
          {menuFor === m.id ? menu(m, isHead) : null}
        </View>
      </Pressable>
    )
  }

  const stale = head.forTranslation !== undefined && head.forTranslation !== line.target
  const mine = [head, ...replies].filter((m) => m.author === store.me.id)
  const waiting = mine.some((m) => m.pending) && store.status.kind === 'offline'
  const failed = mine.find((m) => m.failed)
  const isTarget = replyTarget === headId
  return (
    <View className={`rounded-2xl bg-surface px-4 pb-1 pt-3 ${isTarget ? 'border-2 border-accent' : ''} ${head.resolved ? 'opacity-90' : ''}`}>
      {message(head, true)}
      <View className="ml-10">
        {waiting ? <Note icon={Clock}>Waiting to send: saved on this phone</Note> : null}
        {failed ? (
          <>
            <Note icon={CircleAlert}>{`Not sent: ${failed.failed}`}</Note>
            <View className="flex-row">
              {!failed.deleted ? <Act label="Edit" onPress={() => setEditing({ id: failed.id, text: failed.text })} /> : null}
              <Act label="Try again" onPress={() => report(store.retryComment(lineId, failed.id), 'Sending again.')} />
            </View>
          </>
        ) : null}
        {stale ? <Note icon={CircleAlert}>The translation changed since this was written.</Note> : null}
      </View>
      {replies.map((r) => message(r, false))}
      {canComment ? (
        <View className="ml-10 mt-1 flex-row">
          <Act
            label={isTarget ? 'Replying below' : 'Reply'}
            onPress={() => {
              if (onReply) return onReply()
              setReplyTarget(isTarget ? undefined : headId)
            }}
          />
          {canResolve ? <Act icon={head.resolved ? RotateCcw : Check} label={head.resolved ? 'Reopen' : 'Resolve'} onPress={toggleResolved} /> : null}
        </View>
      ) : (
        <Text className="mb-2 ml-10 mt-2 font-sans text-sm leading-5 text-muted">{store.whyNot('comment')}</Text>
      )}
    </View>
  )
}

// ------------------------------------------------------------------ the line's comments (sheet body)

/** The line's source and translation, then its threads (open first; resolved behind "Show resolved"). */
export function LineCommentsBody({ lineId }: { lineId: string }) {
  const store = useProject()
  const bible = useBibleType()
  const [showResolved, setShowResolved] = useState(false)
  const line = store.line(lineId)
  if (!line) return <Hint>This line is gone.</Hint>
  const threads = threadsOf(line).filter((t) => !(t.head.deleted && t.replies.every((r) => r.deleted)))
  const open = threads.filter((t) => !t.head.resolved)
  const resolved = threads.length - open.length
  const shown = threads.filter((t) => showResolved || !t.head.resolved)
  return (
    <View className="gap-3">
      <View className="gap-1.5 rounded-2xl bg-surface shadow-surface px-4 py-3">
        <Text className="font-serif text-[15px] text-slate" style={[{ lineHeight: bible.line(24) }, bible.font(line.source, 'regular')]}>{line.source}</Text>
        <Text className={`${line.target ? 'font-serif-text text-foreground' : 'font-sans text-muted'} text-base`} style={[{ lineHeight: line.target ? bible.line(28) : 28 }, line.target ? bible.font(line.target) : undefined]}>{line.target || 'Not translated yet'}</Text>
      </View>
      {shown.map((t) => (
        <ThreadCard key={t.head.id} lineId={lineId} headId={t.head.id} />
      ))}
      {threads.length === 0 ? <Hint icon={MessageSquare}>No comments on this line yet. Start one below; everyone on the project sees it.</Hint> : null}
      {resolved > 0 ? (
        <Pressable accessibilityRole="button" onPress={() => setShowResolved(!showResolved)} className="h-11 flex-row items-center gap-1.5 px-1 active:opacity-60">
          <Icon icon={CheckCheck} size={18} tone="accent" />
          <Text className="font-sans text-sm font-medium leading-5 text-accent">{showResolved ? 'Hide resolved' : `Show resolved (${resolved})`}</Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** The sheet's title words for a line's comments: "Comments on Psalms 1:2" and "2 open, 1 resolved". */
export function lineCommentsTitle(store: ProjectStore, lineId: string) {
  const line = store.line(lineId)
  if (!line) return { title: 'Comments', sub: undefined }
  const threads = threadsOf(line).filter((t) => !(t.head.deleted && t.replies.every((r) => r.deleted)))
  const open = threads.filter((t) => !t.head.resolved).length
  const resolved = threads.length - open
  return { title: `Comments on ${shortRef(store.chapter(line.chapterId), line)}`, sub: `${open} open${resolved ? `, ${resolved} resolved` : ''}` }
}

// ------------------------------------------------------------------ the composer (sheet footer)

/**
 * The one field: a new thread on the line, or a reply to the thread whose Reply was tapped (or `parentId`). @ offers
 * the project's people. While replying, the thread's Resolve rides along as "Send and resolve" for those allowed.
 */
export function CommentComposer({ lineId, parentId, onSent }: { lineId: string; parentId?: string; onSent?: () => void }) {
  const store = useProject()
  const [target, setTarget] = useReplyTarget(lineId)
  const headId = parentId ?? target
  const key = `${lineId}#${headId ?? 'new'}`
  const [text, setTextState] = useState(drafts[key] ?? '')
  const [lastKey, setLastKey] = useState(key)
  if (lastKey !== key) {
    // The composer moved to another thread or line: show that one's unsent words
    setLastKey(key)
    setTextState(drafts[key] ?? '')
  }
  const setText = (v: string) => {
    drafts[key] = v
    setTextState(v)
  }
  const onAccent = useThemeColor('accent-foreground')
  if (!store.line(lineId)) return null
  if (!store.can('comment')) {
    return <Text className="flex-1 py-2 font-sans text-sm leading-5 text-muted">{store.whyNot('comment')}</Text>
  }
  const thread = headId ? findThread(store, lineId, headId) : undefined
  const canResolve = !!thread && store.canResolveThread(lineId, thread.head.id)
  const mention = /(^|\s)@([\w.-]*)$/.exec(text)
  const query = mention?.[2]?.toLowerCase() ?? ''
  const people = mention ? store.project.people.filter((x) => x.id !== store.me.id && (x.name.toLowerCase().startsWith(query) || x.id.toLowerCase().startsWith(query))).slice(0, 4) : []

  const send = (andResolve: boolean) => {
    const words = text.trim()
    if (words) {
      const r = store.addComment(lineId, words, thread?.head.id)
      if (!r.ok) return notify(r.reason)
      setText('')
    }
    if (andResolve && thread) {
      const r = store.setThreadResolved(lineId, thread.head.id, !thread.head.resolved)
      if (!r.ok) notify(r.reason)
    }
    onSent?.()
  }

  return (
    <View className="flex-1 gap-2">
      {people.length > 0 ? (
        <View className="overflow-hidden rounded-2xl bg-surface shadow-surface">
          {people.map((x) => (
            <Pressable
              key={x.id}
              accessibilityRole="button"
              onPress={() => setText(text.replace(/@[\w.-]*$/, `@${x.id} `))}
              className="min-h-12 flex-row items-center gap-3 px-3 active:opacity-70"
            >
              <Person store={store} id={x.id} />
              <Text className="flex-1 font-sans text-base leading-6 text-foreground" numberOfLines={1}>
                {nameOf(store, x.id)}
              </Text>
              <Text className="font-sans text-sm leading-5 text-muted">{ROLE_NAME[x.role]}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {thread && !parentId ? (
        <View className="flex-row items-center gap-2 pl-1">
          <Text className="flex-1 font-sans text-sm leading-5 text-muted" numberOfLines={1}>{`Replying to ${nameOf(store, thread.head.author)}`}</Text>
          <CloseButton accessibilityLabel="Stop replying" onPress={() => setTarget(undefined)} />
        </View>
      ) : null}
      <View className="flex-row items-end gap-2">
        <View className="min-w-0 flex-1">
          <TextField>
            <Input value={text} onChangeText={setText} placeholder={thread ? 'Reply, @ to mention' : 'New comment on this line'} multiline className="max-h-32" />
          </TextField>
        </View>
        <Button variant="ghost" isIconOnly accessibilityLabel="Mention someone" onPress={() => setText(text + (text && !text.endsWith(' ') ? ' @' : '@'))}>
          <Icon icon={AtSign} />
        </Button>
        <Button isIconOnly accessibilityLabel="Send" isDisabled={!text.trim()} onPress={() => send(false)}>
          <Send size={18} color={onAccent} strokeWidth={1.75} />
        </Button>
      </View>
      {canResolve && thread ? (
        <Button variant="secondary" size="sm" onPress={() => send(true)}>
          {thread.head.resolved ? (text.trim() ? 'Send and reopen' : 'Reopen thread') : text.trim() ? 'Send and resolve' : 'Resolve thread'}
        </Button>
      ) : null}
    </View>
  )
}
