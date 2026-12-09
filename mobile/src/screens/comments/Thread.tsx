'use no memo'
// Area 7: one comment thread, as the Comments page and a line's comments sheet both show it. Every message has its
// own ⋯ (copy a link, edit your own, delete); the thread has a Reply field with @ to mention someone, and Resolve,
// which becomes "Reply and resolve" once something is typed. A resolved thread folds to one line on the page.
// Waiting, refused and "the translation changed" notes sit under the first message, in amber.

import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { useApp, useProject, useUi } from '../../app/state'
import { useNav } from '../../app/routes'
import { ROLE_NAME } from '../../data/server'
import { threadsOf, type Comment, type Thread } from '../../data/types'
import type { ProjectStore } from '../../data/store'
import { Icon } from '../../ui/Icon'
import { Avatar, BigButton, Pressable } from '../../ui/parts'
import { T } from '../../ui/T'
import { Field } from '../../ui/frame'
import { ago } from '../../ui/format'

/** A person's unsent reply stays on the phone until it is sent (per thread). */
const drafts: Record<string, string> = {}

/** A person's name; a bare username ("carol") reads with a capital, as names do. */
export function nameOf(store: ProjectStore, id: string) {
  const name = store.person(id)?.name ?? id
  return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name
}

/** The thread on a line with this first message (threads are rebuilt on every change). */
export function findThread(store: ProjectStore, lineId: string, headId: string): Thread | undefined {
  const line = store.line(lineId)
  return line ? threadsOf(line).find((t) => t.head.id === headId) : undefined
}

/** Comment words with @mentions in blue and **bold** in bold (Text has no spans, so each word is its own box). */
export function MessageText({ text, deleted }: { text: string; deleted?: boolean }) {
  const p = usePalette()
  if (deleted) return <T t="body" color={p.quiet} layout={{ marginTop: 3 }}>[deleted]</T>
  if (!/@\w|\*\*/.test(text)) return <T t="body" color={p.ink} layout={{ marginTop: 3 }}>{text}</T>
  const parts = text.split(/(\*\*[^*]+\*\*)/)
  const words: { w: string; kind: 'plain' | 'mention' | 'bold' }[] = []
  for (const part of parts) {
    const bold = part.startsWith('**') && part.endsWith('**') && part.length > 4
    for (const w of (bold ? part.slice(2, -2) : part).split(/\s+/)) {
      if (w) words.push({ w, kind: bold ? 'bold' : w.startsWith('@') ? 'mention' : 'plain' })
    }
  }
  return (
    <View layout={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 3 }}>
      {words.map((x, i) => (
        <T key={i} t={x.kind === 'plain' ? 'body' : 'bodyStrong'} color={x.kind === 'mention' ? p.blue : p.ink} layout={{ flexShrink: 0 }}>
          {x.w + (i < words.length - 1 ? ' ' : '')}
        </T>
      ))}
    </View>
  )
}

function Note({ icon, color, children }: { icon: 'clock' | 'circle-alert'; color: string; children: string }) {
  return (
    <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center', marginTop: 8, marginLeft: 42 }}>
      <Icon name={icon} size={16} color={color} />
      <T t="rowSub" color={color} layout={{ flex: 1 }}>{children}</T>
    </View>
  )
}

function Link({ label, icon, onPress }: { label: string; icon?: 'check' | 'rotate-ccw'; onPress: () => void }) {
  const p = usePalette()
  return (
    <Pressable onPress={onPress} layout={{ height: 44, flexDirection: 'row', alignItems: 'center', gap: 5 }}>
      {icon ? <Icon name={icon} size={16} color={p.blue} /> : null}
      <T t="rowRightStrong" color={p.blue}>{label}</T>
    </Pressable>
  )
}

/** Why someone can't comment here, in their words (role floor, or a read-only project). */
export function noCommentReason(store: ProjectStore) {
  return store.whyNot('comment')
}

export function ThreadView({ lineId, headId, compact, replyButton, flat }: { lineId: string; headId: string; compact?: boolean; replyButton?: boolean; flat?: boolean }) {
  const p = usePalette()
  const store = useProject()
  const { ui } = useApp()
  const [uiState] = useUi()
  const nav = useNav()
  const thread = findThread(store, lineId, headId)
  const [reply, setReply] = useState(drafts[headId] ?? '')
  const [open, setOpen] = useState(!compact || !thread?.head.resolved)
  const [replying, setReplying] = useState(!replyButton || !!drafts[headId])
  const [editText, setEditText] = useState<string | undefined>(undefined)
  const line = store.line(lineId)
  if (!thread || !line) return null
  const { head, replies } = thread
  const canComment = store.can('comment')
  const canResolve = store.canResolveThread(lineId, headId)
  const setDraft = (v: string) => {
    setReply(v)
    drafts[headId] = v
  }
  const mention = /(^|\s)@(\w*)$/.exec(reply)
  const people = mention ? store.project.people.filter((x) => x.id !== store.me.id && (x.name.toLowerCase().startsWith(mention[2]!.toLowerCase()) || x.id.toLowerCase().startsWith(mention[2]!.toLowerCase()))) : []
  const send = (andResolve: boolean) => {
    const text = reply.trim()
    if (text) {
      const r = store.addComment(lineId, text, headId)
      if (!r.ok) return ui.toast(r.reason)
      setDraft('')
    }
    if (andResolve) {
      const r = store.setThreadResolved(lineId, headId, !head.resolved)
      if (!r.ok) ui.toast(r.reason)
    }
  }
  const card = { background: p.paper, cornerRadius: flat ? 0 : 20 }
  const cardLayout = flat ? { paddingTop: 12, paddingHorizontal: 16, paddingBottom: 14 } : { paddingTop: 12, paddingHorizontal: 16, paddingBottom: 14, marginHorizontal: 14, marginBottom: 10 }

  if (head.resolved && !open) {
    const who = [...new Set([head.author, ...replies.map((r) => r.author)])].map((id) => nameOf(store, id))
    const n = 1 + replies.length
    return (
      <Pressable onPress={() => setOpen(true)} style={card} layout={{ ...cardLayout, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Icon name="check-check" size={18} color={p.leaf} />
        <T t="rowSub" color={p.quiet} layout={{ flex: 1 }}>{`Resolved: ${n} comment${n === 1 ? '' : 's'} from ${who.join(' and ')}`}</T>
        <T t="rowRightStrong" color={p.blue}>Show</T>
      </Pressable>
    )
  }

  const message = (m: Comment, root: boolean) => {
    const isEditing = uiState.editingComment === m.id
    return (
      <View key={m.id} layout={{ flexDirection: 'row', gap: root ? 12 : 10, marginTop: root ? 0 : 12, marginLeft: root ? 0 : 42 }}>
        <Avatar name={store.person(m.author)?.name ?? m.author} />
        <View layout={{ flex: 1, minWidth: 0 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <T t="bodyStrong" color={p.ink} numberOfLines={1} layout={{ flexShrink: 1 }}>{nameOf(store, m.author)}</T>
            <T t="rowSub" color={p.quiet}>{ago(m.at)}</T>
            {m.edited && !m.deleted ? <T t="rowSub" color={p.quiet}>(edited)</T> : null}
            {root && head.resolved ? (
              <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Icon name="check" size={15} color={p.leaf} />
                <T t="rowSub" color={p.leaf}>Resolved</T>
              </View>
            ) : null}
            <View layout={{ flex: 1 }} />
            <Pressable onPress={() => nav.navigate('CommentMenu', { lineId, commentId: m.id, isHead: root })} layout={{ width: 44, height: 36, alignItems: 'flex-end', justifyContent: 'center' }}>
              <Icon name="ellipsis" size={19} color={p.quiet} />
            </Pressable>
          </View>
          {isEditing ? (
            <View layout={{ gap: 8, marginTop: 4 }}>
              <View style={{ background: p.paper, borderColor: p.line, cornerRadius: 14 }} layout={{ borderWidth: 1.5, paddingHorizontal: 12, minHeight: 48, justifyContent: 'center' }}>
                <Field value={editText ?? m.text} onChange={setEditText} autoFocus layout={{ minHeight: 44 }} />
              </View>
              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <BigButton label="Cancel" small onPress={() => { setEditText(undefined); ui.set({ editingComment: undefined }) }} />
                <BigButton label="Save" tone="primary" small onPress={() => {
                  const r = store.editComment(lineId, m.id, editText ?? m.text)
                  if (!r.ok) return ui.toast(r.reason)
                  setEditText(undefined)
                  ui.set({ editingComment: undefined })
                  ui.toast('Comment edited.', { label: 'Undo', run: () => store.undo() })
                }} />
              </View>
            </View>
          ) : (
            <MessageText text={m.text} deleted={m.deleted} />
          )}
        </View>
      </View>
    )
  }

  const stale = head.forTranslation !== undefined && head.forTranslation !== line.target
  const mine = [head, ...replies].filter((m) => m.author === store.me.id)
  const waiting = mine.some((m) => m.pending) && store.status.kind === 'offline'
  const failed = mine.find((m) => m.failed)
  return (
    <View style={{ ...card, opacity: head.resolved ? 0.86 : 1 }} layout={cardLayout}>
      {flat ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 0, right: 0, height: 1 }} /> : null}
      {message(head, true)}
      {waiting ? <Note icon="clock" color={p.amber}>Waiting to send: saved on this phone</Note> : null}
      {failed ? (
        <View layout={{ marginLeft: 42 }}>
          <Note icon="circle-alert" color={p.amber}>{`Not sent: ${failed.failed}`}</Note>
          <View layout={{ flexDirection: 'row', gap: 18 }}>
            {!failed.deleted ? <Link label="Edit" onPress={() => ui.set({ editingComment: failed.id })} /> : null}
            <Link label="Try again" onPress={() => store.retryComment(lineId, failed.id)} />
          </View>
        </View>
      ) : null}
      {stale ? <Note icon="circle-alert" color={p.amber}>The translation changed since this was written.</Note> : null}
      {replies.map((r) => message(r, false))}
      {mention && people.length > 0 ? (
        <View style={{ background: p.wash, cornerRadius: 16 }} layout={{ marginTop: 10, marginLeft: 42, paddingVertical: 6, overflow: 'hidden' }}>
          <T t="small" color={p.quiet} layout={{ paddingHorizontal: 14, paddingTop: 4, paddingBottom: 2 }}>People in this project you can see</T>
          {people.slice(0, 6).map((x) => (
            <Pressable key={x.id} onPress={() => setDraft(reply.replace(/@\w*$/, '@' + nameOf(store, x.id).split(' ')[0] + ' '))} layout={{ minHeight: 48, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Avatar name={x.name} />
              <T t="row" color={p.ink} layout={{ flex: 1 }} numberOfLines={1}>{nameOf(store, x.id)}</T>
              <T t="rowRight" color={p.quiet}>{ROLE_NAME[x.role]}</T>
            </Pressable>
          ))}
        </View>
      ) : null}
      {canComment ? (
        replying ? (
          <View>
            <View layout={{ flexDirection: 'row', gap: 8, marginTop: 10, marginLeft: 42, alignItems: 'center' }}>
              <View style={{ background: p.paper, borderColor: p.line, cornerRadius: 14 }} layout={{ flex: 1, minWidth: 0, minHeight: 44, borderWidth: 1.5, paddingHorizontal: 12, justifyContent: 'center' }}>
                <Field value={reply} onChange={setDraft} placeholder="Reply, @ to mention" autoFocus={!!replyButton && replying && !drafts[headId]} layout={{ minHeight: 42 }} />
              </View>
              <Pressable onPress={() => send(false)} isDisabled={!reply.trim()} style={{ background: reply.trim() ? p.blue : p.chip, cornerRadius: 14 }} layout={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="send" size={17} color={reply.trim() ? p.onBlue : p.quiet} />
              </Pressable>
            </View>
            {canResolve ? (
              <View layout={{ flexDirection: 'row', gap: 18, marginTop: 2, marginLeft: 42 }}>
                {head.resolved ? (
                  <Link icon="rotate-ccw" label={reply.trim() ? 'Reply and reopen' : 'Reopen'} onPress={() => send(true)} />
                ) : (
                  <Link icon="check" label={reply.trim() ? 'Reply and resolve' : 'Resolve'} onPress={() => send(true)} />
                )}
              </View>
            ) : null}
          </View>
        ) : (
          <View layout={{ flexDirection: 'row', gap: 18, marginTop: 6, marginLeft: 42 }}>
            <Link label="Reply" onPress={() => setReplying(true)} />
            {canResolve ? <Link icon={head.resolved ? 'rotate-ccw' : 'check'} label={head.resolved ? 'Reopen' : 'Resolve'} onPress={() => send(true)} /> : null}
          </View>
        )
      ) : (
        <T t="rowSub" color={p.quiet} layout={{ marginTop: 8, marginLeft: 42 }}>{noCommentReason(store)}</T>
      )}
    </View>
  )
}
