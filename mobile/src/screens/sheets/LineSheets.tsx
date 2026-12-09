'use no memo'
// The React Compiler would cache what these screens read from the project store, whose object never changes
// identity; they re-render on every store change instead (useProject subscribes), and lists bind rows lazily.

// A line's sheets: the translation's ⋯ and the source's ⋯ (status first, then every action in words), Comments,
// Edit history, Other Bibles and Label. The card the sheet came from stays outlined in blue above it.

import { useEffect, useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { lineState, shortRef, type Line } from '../../data/types'
import type { ProjectStore } from '../../data/store'
import { useApp, useProject, type UiStore } from '../../app/state'
import { useNav, useParams, type Nav } from '../../app/routes'
import { Icon } from '../../ui/Icon'
import { Avatar, BigButton, Pressable } from '../../ui/parts'
import { Group, GroupLabel, Hint, InfoCard, Row, SheetScreen } from '../../ui/sheet'
import { T } from '../../ui/T'
import { copyLines } from '../common'
import { Input } from '../../ui/Input'
import { ago, countWord, day, quoteStart, size } from '../../ui/format'


/** Clears the blue outline when the sheet closes. */
function useFocusOutline(lineId: string, half: 'source' | 'target') {
  const { ui } = useApp()
  useEffect(() => {
    ui.set({ focus: { lineId, half } })
    return () => {
      if (ui.get().focus?.lineId === lineId) ui.set({ focus: undefined })
    }
  }, [ui, lineId, half])
}

/** ‹ › in a line's sheet: the line before or after in the chapter. */
function lineWalk(store: ProjectStore, line: Line, nav: Nav, ui: UiStore, half: 'source' | 'target') {
  const lines = store.chapterLines(line.chapterId)
  const at = lines.findIndex((l) => l.id === line.id)
  const go = (delta: number) => {
    const next = lines[at + delta]
    if (!next) return
    ui.reveal(next.id)
    ui.set({ focus: { lineId: next.id, half } })
    nav.setParams({ lineId: next.id })
  }
  return { onPrev: at > 0 ? () => go(-1) : undefined, onNext: at < lines.length - 1 ? () => go(1) : undefined }
}

function elsewhere(nav: Nav, title: string, text: string) {
  nav.goBack()
  nav.navigate('Elsewhere', { title, text })
}

// ------------------------------------------------------------------ the two ⋯

export function LineMenuSheet() {
  const { lineId, half } = useParams('LineMenu')
  const store = useProject()
  const line = store.line(lineId)
  useFocusOutline(lineId, half)
  if (!line) return null
  return half === 'target' ? <TargetMenu line={line} /> : <SourceMenu line={line} />
}

function TargetMenu({ line }: { line: Line }) {
  const p = usePalette()
  const { ui } = useApp()
  const store = useProject()
  const nav = useNav()
  const chapter = store.chapter(line.chapterId)
  const file = store.file(chapter.fileId)
  const state = lineState(line)
  const mine = line.validations.some((v) => v.by === store.me.id)
  const why = (a: Parameters<ProjectStore['can']>[0]) => (store.can(a) ? undefined : store.whyNot(a))
  const close = (then?: () => void) => {
    nav.goBack()
    then?.()
  }
  const emptyLater = store.chapterLines(chapter.id).filter((l) => lineState(l) === 'empty')
  const latest = line.validations[line.validations.length - 1]
  const health = state === 'validated' ? 'Health 100%, checked by a person.' : state === 'translated' ? 'Health 60%: translated, not checked yet.' : state === 'ai' ? 'Health 40%: an AI draft no one has checked.' : 'Health 0%: not translated yet.'

  return (
    <SheetScreen
      title={`Translation of ${shortRef(chapter, line)}`}
      sub={line.target ? `${file.targetLanguage}: ${quoteStart(line.target)}` : file.targetLanguage}
      onClose={() => nav.goBack()}
    >
      <InfoCard onPress={() => close(() => nav.navigate('History', { lineId: line.id }))}>
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Icon
            name={state === 'validated' ? 'check-check' : state === 'translated' ? 'circle' : 'sparkles'}
            size={20}
            color={state === 'validated' ? p.leaf : state === 'translated' ? p.amber : p.violet}
          />
          <T t="bodyStrong" color={p.ink} layout={{ flex: 1 }}>
            {state === 'validated' && latest
              ? `Validated by ${store.person(latest.by)?.name ?? latest.by}${line.validations.length > 1 ? ` and ${line.validations.length - 1} more` : ''}, ${day(latest.at)}`
              : state === 'translated'
                ? 'Not validated yet'
                : state === 'ai'
                  ? 'AI draft, not checked yet'
                  : 'Not translated yet'}
          </T>
        </View>
        <T t="hint" color={p.quiet}>{`${health} Tap for who and when.`}</T>
        {line.remoteChange ? <T t="hint" color={p.blue}>{`${line.remoteChange.by} changed this line ${ago(line.remoteChange.at)}.`}</T> : null}
      </InfoCard>

      <GroupLabel>This line</GroupLabel>
      <Group>
        <Row
          icon="check-check"
          label={mine ? 'Remove my validation' : 'Validate'}
          disabledWhy={why('validate') ?? (state === 'empty' ? 'Write the translation first.' : undefined)}
          onPress={() =>
            close(() => {
              const r = store.toggleValidation(line.id)
              if (r.ok) ui.toast(r.validated ? `Validated ${shortRef(chapter, line)}` : 'Removed my validation', { label: 'Undo', run: () => store.undo() })
              else ui.toast(r.reason)
            })
          }
        />
        <Row icon="pencil" label="Edit translation" disabledWhy={why('editTranslation')} onPress={() => close(() => nav.navigate('Editor', { lineId: line.id }))} />
        <Row icon="copy" label="Copy translation" onPress={() => close(() => copyLines(ui, [line], 'target'))} />
        <Row
          icon="sparkles"
          label={state === 'empty' ? 'Draft with AI' : 'Another AI version'}
          disabledWhy={why('draftAI')}
          onPress={() =>
            close(() => {
              const r = store.draftWithAI([line.id], state === 'empty' ? 'empty-only' : 'replace')
              if (r.ok) ui.toast('New AI version. Your earlier words are in Edit history.', { label: 'Undo', run: () => store.undo() })
              else ui.toast(r.reason)
            })
          }
        />
        <Row
          icon="wand-sparkles"
          label="Draft the paragraph"
          right={`${emptyLater.length} ${emptyLater.length === 1 ? 'line' : 'lines'}`}
          disabledWhy={why('draftAI') ?? (emptyLater.length === 0 ? 'Every line in this chapter already has a translation.' : undefined)}
          onPress={() =>
            close(() => {
              const r = store.draftWithAI(
                emptyLater.map((l) => l.id),
                'empty-only',
              )
              if (r.ok) ui.toast(`AI drafted ${r.count} lines`, { label: 'Undo', run: () => store.undo() })
              else ui.toast(r.reason)
            })
          }
        />
      </Group>

      <GroupLabel>Add</GroupLabel>
      <Group>
        <Row icon="message-square" label="Comments" right={line.comments.length > 0 ? String(line.comments.length) : undefined} onPress={() => close(() => nav.navigate('Comments', { lineId: line.id }))} />
        <Row icon="flag" label="Footnote" disabledWhy={why('editTranslation')} onPress={() => elsewhere(nav, 'Footnote', 'Footnotes open as a full-height sheet with numbering or lettering and bold, italic and underline. That sheet is designed with rich text, which the phone editor does not have yet.')} />
        <Row icon="tag" label="Label" right={line.label} disabledWhy={why('setLabel')} onPress={() => close(() => nav.navigate('Label', { lineId: line.id }))} />
        <Row icon="paperclip" label="Attach a file" disabledWhy={why('editTranslation')} onPress={() => elsewhere(nav, 'Attach a file', "Attaching opens the phone's file picker. It comes with the media work (areas 5 and 6).")} />
      </Group>

      <GroupLabel>Look closer</GroupLabel>
      <Group>
        <Row icon="history" label="Edit history" onPress={() => close(() => nav.navigate('History', { lineId: line.id }))} />
        <Row icon="layers" label="Details" sub="Context, health, back-translation, issues" onPress={() => elsewhere(nav, 'Details', 'A sheet with tabs in words (Context, Health, Back-translation, Footnotes, Recording, Issues, Metadata, Extensions) and ‹ › for the next line. Not built in this step.')} />
      </Group>

      <GroupLabel>Audio</GroupLabel>
      <Group>
        <Row icon="headphones" label="Listen" sub="Play its recording, approve it, go on through the chapter" onPress={() => close(() => nav.navigate('Listen', { lineId: line.id }))} />
        <Row icon="mic" label="Record audio" onPress={() => close(() => nav.navigate('Record', { lineId: line.id }))} />
        <Row icon="layers" label="Takes" sub="Every recording of this line" onPress={() => close(() => nav.navigate('Takes', { lineId: line.id }))} />
        <Row icon="upload" label="Upload audio file" sub="In the recorder, beside the big button" onPress={() => close(() => nav.navigate('Record', { lineId: line.id }))} />
        <Row icon="volume-2" label="Generate and play voice" onPress={() => elsewhere(nav, 'Generate and play voice', 'AI voice is designed with listening (area 5).')} />
      </Group>

      <GroupLabel>Select</GroupLabel>
      <Group>
        <Row icon="square-check" label="Select this line" onPress={() => close(() => ui.startSelecting(line.id))} />
      </Group>
    </SheetScreen>
  )
}

function SourceMenu({ line }: { line: Line }) {
  const { ui } = useApp()
  const store = useProject()
  const nav = useNav()
  const chapter = store.chapter(line.chapterId)
  const file = store.file(chapter.fileId)
  const why = (a: Parameters<ProjectStore['can']>[0]) => (store.can(a) ? undefined : store.whyNot(a))
  const close = (then?: () => void) => {
    nav.goBack()
    then?.()
  }
  const run = (r: { ok: true } | { ok: false; reason: string }, done: string) => {
    if (r.ok) ui.toast(done, { label: 'Undo', run: () => store.undo() })
    else ui.toast(r.reason)
  }
  const bibles = store.otherBibles().length
  const linesWhy = why('changeLines')
  return (
    <SheetScreen title={`Source of ${shortRef(chapter, line)}`} sub={`${file.sourceLanguage}: ${quoteStart(line.source)}`} onClose={() => nav.goBack()}>
      <GroupLabel>This verse</GroupLabel>
      <Group>
        <Row icon="copy" label="Copy source text" onPress={() => close(() => copyLines(ui, [line], 'source'))} />
        <Row icon="pencil" label="Edit source text" disabledWhy={why('editSource')} onPress={() => close(() => nav.navigate('Editor', { lineId: line.id, editSource: true }))} />
        <Row icon="book-open" label="Other Bibles for this verse" right={String(bibles)} onPress={() => close(() => nav.navigate('OtherBibles', { lineId: line.id }))} />
        <Row icon="book-text" label="Helps for this verse" onPress={() => elsewhere(nav, 'Helps for this verse', 'Verse resources (notes, pictures, word studies) open here as a half sheet. With Save mobile data on, pictures say their size and load only when asked. Not built in this step.')} />
        <Row icon="users" label="People and places in this verse" onPress={() => elsewhere(nav, 'People and places', "Who's Who for this verse: the people and places it names, each with a short note. Not built in this step.")} />
      </Group>

      <GroupLabel>Lines</GroupLabel>
      <Group>
        <Row icon="arrow-up" label="Insert a line above" disabledWhy={linesWhy} onPress={() => close(() => run(store.insertLine(line.id, 'above'), 'Inserted a line above'))} />
        <Row icon="arrow-down" label="Insert a line below" disabledWhy={linesWhy} onPress={() => close(() => run(store.insertLine(line.id, 'below'), 'Inserted a line below'))} />
        <Row icon="split" label="Split at quotes" disabledWhy={linesWhy} onPress={() => close(() => run(store.splitAtQuotes(line.id), 'Split at the quotation'))} />
        <Row icon="scissors" label="Split into lines…" disabledWhy={linesWhy} onPress={() => elsewhere(nav, 'Split into lines', 'Choose where the source breaks into separate lines. Not built in this step; Split at quotes works now.')} />
        <Row icon="eye-off" label="Hide this line" disabledWhy={why('hideLine')} onPress={() => close(() => run(store.setHidden(line.id, true), 'Hid the line. A "1 hidden line · Show" row marks where it was.'))} />
        <Row icon="trash-2" label="Remove this line" tone="danger" disabledWhy={linesWhy} onPress={() => close(() => run(store.removeLine(line.id), 'Removed the line'))} />
      </Group>

      <GroupLabel>Marks</GroupLabel>
      <Group>
        <Row icon="milestone" label="Set a new milestone…" disabledWhy={why('setMilestone')} onPress={() => elsewhere(nav, 'Set a new milestone', 'Milestones split a book into parts people can be assigned. The sheet is designed with project management (area 7).')} />
        <Row icon="clock" label="Edit timestamps" disabledWhy="Subtitle files only. This is a Bible file." />
      </Group>

      <GroupLabel>Select</GroupLabel>
      <Group>
        <Row icon="square-check" label="Select this line" onPress={() => close(() => ui.startSelecting(line.id))} />
      </Group>
      {linesWhy ? <Hint>{`Changing lines is for Maintainers. ${linesWhy.replace('This is for Maintainers. ', '')}`}</Hint> : null}
    </SheetScreen>
  )
}

// ------------------------------------------------------------------ comments, history, other Bibles, label

export function CommentsSheet() {
  const p = usePalette()
  const { lineId } = useParams('Comments')
  const { ui } = useApp()
  const store = useProject()
  const nav = useNav()
  const [draft, setDraft] = useState('')
  const [inputKey, setInputKey] = useState(0)
  useFocusOutline(lineId, 'target')
  const line = store.line(lineId)
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const walk = lineWalk(store, line, nav, ui, 'target')
  const canComment = store.can('comment')
  const send = () => {
    const r = store.addComment(line.id, draft)
    if (r.ok) {
      setDraft('')
      setInputKey((k) => k + 1)
    } else ui.toast(r.reason)
  }
  const sub = line.comments.length === 0 ? 'No comments yet' : line.commentsResolved ? 'Resolved' : 'One open thread'
  return (
    <SheetScreen
      title={`Comments on ${shortRef(chapter, line)}`}
      sub={sub}
      onClose={() => nav.goBack()}
      nav={walk}
      pinned={
        canComment ? (
          <View layout={{ flex: 1, flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <View style={{ background: p.inputFill, borderColor: p.line, cornerRadius: 17 }} layout={{ flex: 1, height: 50, borderWidth: 1, paddingHorizontal: 14, justifyContent: 'center' }}>
              <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} key={inputKey} placeholder="Add a comment…" onTextChanged={(c) => setDraft(c.text)} layout={{ height: 44 }} />
            </View>
            <Pressable onPress={send} isDisabled={draft.trim() === ''} style={{ background: p.blue, cornerRadius: 17, opacity: draft.trim() === '' ? 0.5 : 1 }} layout={{ width: 50, height: 50, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="arrow-up" size={20} color={p.onBlue} />
            </Pressable>
          </View>
        ) : (
          <T t="hint" color={p.quiet} layout={{ flex: 1 }}>Viewers cannot perform this action. You need at least Commenter access.</T>
        )
      }
    >
      {line.comments.map((c) => (
        <View key={c.id} style={{ background: p.paper, cornerRadius: 20 }} layout={{ flexDirection: 'row', gap: 12, paddingTop: 12, paddingHorizontal: 16, paddingBottom: 14, marginHorizontal: 14, marginBottom: 10 }}>
          <Avatar name={store.person(c.author)?.name ?? c.author} large />
          <View layout={{ flex: 1, minWidth: 0 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <T t="bodyStrong" color={p.ink}>{store.person(c.author)?.name ?? c.author}</T>
              <T t="hint" color={p.quiet}>{ago(c.at)}</T>
            </View>
            <T t="body" color={p.ink} layout={{ marginTop: 3 }}>{c.text}</T>
          </View>
        </View>
      ))}
      {line.comments.length > 0 && !line.commentsResolved && store.canResolveComments(line.id) ? (
        <Group>
          <Row
            icon="circle-check"
            label="Resolve thread"
            tone="primary"
            onPress={() => {
              const r = store.resolveComments(line.id)
              if (!r.ok) ui.toast(r.reason)
            }}
          />
        </Group>
      ) : null}
      {line.comments.length === 0 ? <Hint icon="message-square">Start the thread below. Everyone on the project sees it.</Hint> : null}
    </SheetScreen>
  )
}

export function HistorySheet() {
  const p = usePalette()
  const { lineId } = useParams('History')
  const { ui } = useApp()
  const store = useProject()
  const nav = useNav()
  useFocusOutline(lineId, 'target')
  useEffect(() => store.markSeen(lineId), [store, lineId])
  const line = store.line(lineId)
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const walk = lineWalk(store, line, nav, ui, 'target')
  const canRestore = store.can('editTranslation')
  return (
    <SheetScreen title={`Edit history of ${shortRef(chapter, line)}`} sub={`${countWord(line.history.length)} ${line.history.length === 1 ? 'version' : 'versions'}`} onClose={() => nav.goBack()} nav={walk}>
      {line.validations.length > 0 ? (
        <Hint icon="check-check">{`Validated by ${line.validations.map((v) => `${store.person(v.by)?.name ?? v.by} (${day(v.at)})`).join(', ')}.`}</Hint>
      ) : null}
      {line.history.length === 0 ? <Hint>Nothing written on this line yet.</Hint> : null}
      {line.history.map((v, i) => {
        const isAi = v.author === 'ai'
        const name = isAi ? 'AI draft' : (store.person(v.author)?.name ?? v.author)
        return (
          <View key={v.id} style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 10, paddingTop: 12, paddingHorizontal: 16, paddingBottom: 14 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {isAi ? <Icon name="sparkles" size={18} color={p.violet} /> : <Avatar name={name} />}
              <T t="bodyStrong" color={p.ink}>{name}</T>
              <T t="hint" color={p.quiet}>{i === 0 ? `${day(v.at)}, now` : day(v.at)}</T>
              <View layout={{ flex: 1 }} />
              {i > 0 && canRestore ? (
                <Pressable
                  onPress={() => {
                    const r = store.restoreVersion(line.id, v.id)
                    if (r.ok) ui.toast('Restored. The version it replaced is kept here.', { label: 'Undo', run: () => store.undo() })
                    else ui.toast(r.reason)
                  }}
                  layout={{ height: 36, justifyContent: 'center', paddingLeft: 8 }}
                >
                  <T t="bodyStrong" color={p.blue}>Restore</T>
                </Pressable>
              ) : null}
            </View>
            <T t="version" color={p.ink} layout={{ marginTop: 6 }}>{v.text}</T>
          </View>
        )
      })}
    </SheetScreen>
  )
}

export function OtherBiblesSheet() {
  const p = usePalette()
  const { lineId } = useParams('OtherBibles')
  const { ui } = useApp()
  const store = useProject()
  const nav = useNav()
  useFocusOutline(lineId, 'source')
  const line = store.line(lineId)
  // With Save mobile data off, open Bibles load by themselves
  useEffect(() => {
    if (!store.settings.saveMobileData) for (const b of store.otherBibles()) if (!b.verses) store.loadBible(b.id)
  }, [store])
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const walk = lineWalk(store, line, nav, ui, 'source')
  return (
    <SheetScreen title="Other Bibles" sub={`${chapter.title}:${line.verse ?? ''}`} onClose={() => nav.goBack()} nav={walk}>
      {store.otherBibles().map((b) => {
        const text = b.verses?.[line.id]
        const loading = store.isBibleLoading(b.id)
        return (
          <View key={b.id} style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 10, paddingTop: 12, paddingHorizontal: 16, paddingBottom: 14 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <T t="bodyStrong" color={p.ink} layout={{ flexShrink: 1 }} numberOfLines={1}>{b.name}</T>
              <T t="hint" color={p.quiet}>{b.language}</T>
              <View layout={{ flex: 1 }} />
              {!b.verses ? (
                <Pressable
                  onPress={() => {
                    const r = store.loadBible(b.id)
                    if (!r.ok) ui.toast(r.reason)
                  }}
                  layout={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 36 }}
                >
                  {loading ? null : <Icon name="download" size={17} color={p.blue} />}
                  <T t="bodyStrong" color={p.blue}>{loading ? 'Loading…' : `Load ${size(b.sizeBytes)}`}</T>
                </Pressable>
              ) : null}
            </View>
            {b.verses ? (
              <T t="version" color={text ? p.ink : p.quiet} layout={{ marginTop: 6 }}>{text ?? 'This verse is not in this sample of the Bible.'}</T>
            ) : (
              <T t="hint" color={p.quiet} layout={{ marginTop: 6 }}>{store.settings.saveMobileData ? 'Not loaded, because Save mobile data is on.' : 'Not loaded yet.'}</T>
            )}
          </View>
        )
      })}
      <Group>
        <Row icon="plus" label="Add a Bible" tone="primary" onPress={() => elsewhere(nav, 'Add a Bible', 'View options → Languages → Add a Bible lists the Bibles you can add, each with its download size first. The list comes from the server; not built in this step.')} />
      </Group>
    </SheetScreen>
  )
}

export function LabelSheet() {
  const p = usePalette()
  const { lineId } = useParams('Label')
  const { ui } = useApp()
  const store = useProject()
  const nav = useNav()
  useFocusOutline(lineId, 'target')
  const line = store.line(lineId)
  const [text, setText] = useState(line?.label ?? '')
  if (!line) return null
  const chapter = store.chapter(line.chapterId)
  const save = (value: string) => {
    const r = store.setLabel(line.id, value)
    nav.goBack()
    if (!r.ok) ui.toast(r.reason)
  }
  return (
    <SheetScreen
      title={`Label for ${shortRef(chapter, line)}`}
      sub="Shown above the translation"
      onClose={() => nav.goBack()}
      pinned={
        <>
          {line.label ? <BigButton label="Remove" onPress={() => save('')} /> : null}
          <BigButton label="Save" tone="primary" onPress={() => save(text)} />
        </>
      }
    >
      <View style={{ background: p.inputFill, cornerRadius: 17 }} layout={{ marginHorizontal: 14, height: 54, paddingHorizontal: 14, justifyContent: 'center' }}>
        <Input t="row" color={p.inputInk} placeholderColor={p.inputPlaceholder} accentColor={p.blue} defaultValue={line.label ?? ''} placeholder="e.g. Poetry, Speaker 2" onTextChanged={(c) => setText(c.text)} layout={{ height: 46 }} />
      </View>
    </SheetScreen>
  )
}
