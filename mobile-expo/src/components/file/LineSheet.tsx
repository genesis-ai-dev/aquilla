'use no memo'
// A line's sheet (option B, components/Sheet.tsx): the translation's ⋯ or the source's ⋯ (status first, then every
// action in words), with next steps that open as sheets on top (q301) — Label (pick → name → Save), Comments, Edit
// history and Other Bibles — so Back takes the top one away and the step's buttons ride above the keyboard. The card stays outlined while
// the sheet is open. Rows and wording as the NitroUI app's LineSheets.tsx.
//
// Edit history is ONE view (meeting Dec 14: it had shown the line split across views): every version of the
// translation and every validation, newest first, in a single timeline.

import { useBibleType } from '../bibleFont'
import { Button, Input, Label, TextField, type BottomSheetRef } from 'heroui-native'
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  BookText,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Copy,
  Download,
  EyeOff,
  Flag,
  Headphones,
  History,
  Layers,
  MessageSquare,
  Mic,
  Milestone,
  Paperclip,
  Pencil,
  Sparkles,
  Split,
  SquareCheck,
  Tag,
  Trash2,
  Users,
  WandSparkles,
} from 'lucide-react-native'
import { forwardRef, useImperativeHandle, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import type { ProjectStore } from '../../data/store'
import { lineState, shortRef, type Line } from '../../data/types'
import { fmtTimecode, readTimecode } from '../../data/timecode'
import { useApp, useDataSaver, useProject, useSession } from '../../state/app'
import { CommentComposer, LineCommentsBody } from '../comments/LineComments'
import { Icon } from '../Icon'
import { Group, Hint, Row } from '../rows'
import { Sheet, SheetText, StepSheets, useSteps } from '../Sheet'
import { CheckList } from '../choice'
import { notify, report } from '../toast'
import { copyLines, plural } from './copy'
import { EndPicker, MilestoneForm, saveMilestone } from './Milestones'
import { VerseHelps, VersePeople } from './VerseHelps'
import { LineDetails } from './LineDetails'
import { attachToLine, LineAttachments } from './LineAttachments'
import { canonicalRefOf } from '../../data/helps'
import { footnotesIn, withFootnote, withFootnoteText, withoutFootnote } from '../../data/footnotes'
import { useTextWork } from '../../state/textWork'

export type LineSheetStep = 'target' | 'source' | 'label' | 'labelName' | 'comments' | 'history' | 'bibles' | 'milestone' | 'milestoneEnd' | 'footnotes' | 'footnote' | 'helps' | 'people' | 'details' | 'attachments' | 'times'
export type LineSheetHandle = { open(lineId: string, step: LineSheetStep): void }

const LABELS = ['Poetry', 'Narrator', 'Speaker 1', 'Speaker 2', 'Quotation', 'Song', 'Prayer', 'Prophecy', 'Genealogy', 'List', 'Letter']
const NO_AUDIO = 'Audio opens once the project has finished loading.'

function day(at: number) {
  const d = new Date(at)
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return `today ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

function quoteStart(text: string) {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > 48 ? `${t.slice(0, 48)}…` : t
}

/**
 * `inEditor`: the line editor's own ⋯. No Validate there (meeting Dec 14: validation lives on the line card, Done stays
 * in the editor) and no Edit translation (it is already open).
 */
/**
 * `beforeLeave`: the file screen's card written in place (q324) saves and lets the line go before any row acts (an
 * editor or the recorder opening, a line inserted, hidden or removed), so nothing else holds or changes it meanwhile.
 */
export const LineSheet = forwardRef<LineSheetHandle, { inEditor?: boolean; beforeLeave?: () => void }>(function LineSheet({ inEditor, beforeLeave }, ref) {
  const sheet = useRef<BottomSheetRef>(null)
  const { ui } = useApp()
  const store = useProject()
  const [lineId, setLineId] = useState<string | undefined>(undefined)
  const steps = useSteps<LineSheetStep>('target')
  const [label, setLabel] = useState('')
  const [labelName, setLabelName] = useState('')
  const [reply, setReply] = useState<string | undefined>(undefined)
  const tw = useTextWork()
  const [ms, setMs] = useState({ name: '', start: '', end: '' })
  // The footnote being written: its place in the line (-1 = a new one), its words and its reference
  const [fn, setFn] = useState({ i: -1, text: '', ref: '' })
  const [times, setTimes] = useState<[string, string]>(['', ''])
  const [timesWhy, setTimesWhy] = useState<string | undefined>(undefined)

  useImperativeHandle(ref, () => ({
    open(id, step) {
      setLineId(id)
      steps.reset(step)
      setReply(undefined)
      ui.set({ focus: { lineId: id, half: step === 'source' || step === 'bibles' ? 'source' : 'target' } })
      ui.reveal(id)
      void sheet.current?.present()
    },
  }))

  const line = lineId ? store.line(lineId) : undefined
  const close = (then?: () => void) => {
    void sheet.current?.dismiss()
    if (then) beforeLeave?.()
    then?.()
  }
  const onDismissed = () => {
    if (ui.get().focus?.lineId === lineId) ui.set({ focus: undefined })
  }
  const walk = (delta: number) => {
    if (!line) return
    const lines = store.chapterLines(line.chapterId)
    const next = lines[lines.findIndex((l) => l.id === line.id) + delta]
    if (!next) return
    setLineId(next.id)
    ui.set({ focus: { lineId: next.id, half: steps.step === 'bibles' ? 'source' : 'target' } })
    ui.reveal(next.id)
  }

  // Always through StepSheets, so the sheet open() presents is the one that stays once the line is set
  if (!line) {
    return (
      <StepSheets
        steps={steps}
        sheetRef={sheet}
        render={(_, r) => (
          <Sheet sheetRef={r} title="Line" onDismissed={r === sheet ? onDismissed : undefined}>
            <Hint>This line isn’t in the file any more.</Hint>
          </Sheet>
        )}
      />
    )
  }
  const chapter = store.chapter(line.chapterId)
  const file = store.file(chapter.fileId)
  const ref_ = shortRef(chapter, line)
  const render = (step: LineSheetStep, stepRef: RefObject<BottomSheetRef | null>) => {
  let title = ''
  let sub: string | undefined
  let body: ReactNode = null
  let footer: ReactNode = undefined
  let detents: (number | 'auto')[] = ['auto']
  switch (step) {
    case 'target':
      title = `Translation of ${ref_}`
      sub = line.target ? `${file.targetLanguage}: ${quoteStart(line.target)}` : file.targetLanguage
      detents = [0.6, 1]
      body = (
        <TargetMenu
          line={line}
          inEditor={inEditor}
          close={close}
          go={(s) => {
            if (s === 'footnotes') setFn({ i: -1, text: '', ref: '' })
            if (s === 'label') {
              const current = line.label ?? ''
              setLabel(LABELS.includes(current) ? current : current ? 'other' : LABELS[0]!)
              setLabelName(current || LABELS[0]!)
            }
            steps.go(s)
          }}
        />
      )
      break
    case 'source':
      title = `Source of ${ref_}`
      sub = `${file.sourceLanguage}: ${quoteStart(line.source)}`
      detents = [0.6, 1]
      body = (
        <SourceMenu
          line={line}
          close={close}
          go={(s) => {
            if (s === 'milestone') {
              const lines = store.chapterLines(line.chapterId)
              setMs({ name: '', start: line.id, end: lines[lines.length - 1]?.id ?? line.id })
            } else if (s === 'times' && line.startMs !== undefined && line.endMs !== undefined) {
              setTimes([fmtTimecode(line.startMs), fmtTimecode(line.endMs)])
              setTimesWhy(undefined)
            }
            steps.go(s)
          }}
        />
      )
      break
    case 'attachments':
      title = `Files on ${ref_}`
      sub = 'Pictures and PDFs'
      detents = [0.6, 1]
      body = <LineAttachments store={store} line={line} />
      footer = (
        <Button className="flex-1" onPress={() => void attachToLine(store, line, tw)}>
          Attach a file
        </Button>
      )
      break
    case 'details':
      title = `Details of ${ref_}`
      sub = 'Health, issues, back-translation'
      detents = [0.6, 1]
      body = (
        <>
          <LineWalk store={store} line={line} onWalk={walk} />
          <LineDetails store={store} line={line} />
        </>
      )
      break
    case 'helps':
      title = `Helps for ${ref_}`
      sub = 'From the Aquifer (bibletranslation.org)'
      detents = [0.6, 1]
      body = (
        <>
          <LineWalk store={store} line={line} onWalk={walk} />
          <VerseHelps projectId={store.project.id} canonicalRef={canonicalRefOf(chapter, line)} />
        </>
      )
      break
    case 'people':
      title = `People and places in ${ref_}`
      sub = 'From the Aquifer (bibletranslation.org)'
      detents = [0.6, 1]
      body = (
        <>
          <LineWalk store={store} line={line} onWalk={walk} />
          <VersePeople projectId={store.project.id} canonicalRef={canonicalRefOf(chapter, line)} />
        </>
      )
      break
    case 'footnotes': {
      const notes = footnotesIn(line.target)
      const fnWhy = store.can('editTranslation') ? (store.editingBy(line.id) ? `${store.editingBy(line.id)} is editing this line.` : undefined) : store.whyNot('editTranslation')
      title = `Footnotes on ${ref_}`
      sub = plural(notes.length, 'footnote', 'footnotes')
      body = (
        <>
          {notes.length === 0 ? <SheetText>No footnotes on this line yet. A footnote explains a word or gives another reading; it prints at the bottom of the page.</SheetText> : null}
          {notes.length ? (
            <Group>
              {notes.map((n) => (
                <Row
                  key={n.index}
                  icon={Flag}
                  title={n.text || '(empty)'}
                  sub={n.ref || undefined}
                  next={!fnWhy}
                  disabledWhy={fnWhy}
                  onPress={() => {
                    setFn({ i: n.index, text: n.text, ref: n.ref })
                    steps.go('footnote')
                  }}
                />
              ))}
            </Group>
          ) : null}
        </>
      )
      footer = (
        <Button
          className="flex-1"
          onPress={() => {
            if (fnWhy) return notify(fnWhy)
            if (!line.target.trim()) return notify('Write the translation first; the footnote goes with it.')
            setFn({ i: -1, text: '', ref: line.kind === 'verse' ? `${chapter.number}:${line.verse}` : '' })
            steps.go('footnote')
          }}
        >
          Add a footnote
        </Button>
      )
      break
    }
    case 'footnote':
      title = fn.i < 0 ? 'New footnote' : 'Footnote'
      sub = `${ref_}. Saving changes the translation, so it needs validating again.`
      body = (
        <>
          <TextField>
            <Input value={fn.text} onChangeText={(text) => setFn({ ...fn, text })} placeholder="The note, e.g. Or “young woman”" multiline autoFocus />
          </TextField>
          <TextField>
            <Input value={fn.ref} onChangeText={(r) => setFn({ ...fn, ref: r })} placeholder="Reference, e.g. 1:2 (optional)" autoCapitalize="none" />
          </TextField>
        </>
      )
      footer = (
        <>
          {fn.i >= 0 ? (
            <Button variant="secondary" className="flex-1" onPress={() => { report(store.editTarget(line.id, withoutFootnote(line.target, fn.i)), 'Footnote removed', () => store.undo()); steps.back() }}>
              Remove
            </Button>
          ) : null}
          <Button
            className="flex-1"
            isDisabled={!fn.text.trim()}
            onPress={() => {
              const next = fn.i < 0 ? withFootnote(line.target, fn.text, fn.ref) : withFootnoteText(line.target, fn.i, fn.text)
              report(store.editTarget(line.id, next), fn.i < 0 ? 'Footnote added' : 'Footnote saved', () => store.undo())
              steps.back()
            }}
          >
            Save
          </Button>
        </>
      )
      break
    case 'milestone':
      title = 'New milestone'
      sub = `From ${ref_} to the end of the chapter, unless you change it`
      body = <MilestoneForm store={store} startId={ms.start} endId={ms.end} name={ms.name} setName={(name) => setMs({ ...ms, name })} onPickEnd={() => steps.go('milestoneEnd')} />
      footer = (
        <Button
          className="flex-1"
          isDisabled={!ms.name.trim()}
          onPress={() => {
            const r = saveMilestone(store, file.id, ms.name, ms.start, ms.end, tw)
            notify(r.said)
            if (r.ok) close()
          }}
        >
          Save
        </Button>
      )
      break
    case 'milestoneEnd':
      title = 'Ends at'
      sub = ms.name || 'New milestone'
      detents = [0.7, 1]
      body = (
        <EndPicker
          store={store}
          fileId={file.id}
          startId={ms.start}
          value={ms.end}
          onPick={(end) => {
            setMs({ ...ms, end })
            steps.back()
          }}
        />
      )
      break
    case 'label':
      title = 'Label'
      sub = `What kind of line ${ref_} is`
      detents = [0.6, 1]
      body = (
        <CheckList value={label} options={[...LABELS, 'other'].map((l) => ({ key: l, label: l === 'other' ? 'Something else…' : l }))} onChange={setLabel} />
      )
      footer = (
        <>
          {line.label ? (
            <Button variant="secondary" className="flex-1" onPress={() => close(() => report(store.setLabel(line.id, ''), 'Label removed'))}>
              Remove
            </Button>
          ) : null}
          <Button
            className="flex-1"
            onPress={() => {
              setLabelName(label === 'other' ? (LABELS.includes(line.label ?? '') ? '' : (line.label ?? '')) : label)
              steps.go('labelName')
            }}
          >
            Next
          </Button>
        </>
      )
      break
    case 'labelName':
      title = `Label for ${ref_}`
      sub = 'Shown above the translation'
      body = (
        <TextField>
          <Input value={labelName} onChangeText={setLabelName} placeholder="e.g. Poetry, Speaker 2" autoFocus returnKeyType="done" />
        </TextField>
      )
      footer = (
        <Button className="flex-1" isDisabled={!labelName.trim()} onPress={() => close(() => report(store.setLabel(line.id, labelName.trim()), `Labelled ${ref_} “${labelName.trim()}”`))}>
          Save
        </Button>
      )
      break
    case 'comments':
      title = `Comments on ${ref_}`
      sub = line.target ? quoteStart(line.target) : undefined
      detents = [0.6, 1]
      body = (
        <>
          <LineWalk store={store} line={line} onWalk={walk} />
          <LineCommentsBody lineId={line.id} />
        </>
      )
      footer = <CommentComposer lineId={line.id} parentId={reply} onSent={() => setReply(undefined)} />
      break
    case 'history':
      title = `Edit history of ${ref_}`
      sub = plural(line.history.length, 'version', 'versions')
      detents = [0.6, 1]
      body = (
        <>
          <LineWalk store={store} line={line} onWalk={walk} />
          <HistoryTimeline line={line} />
        </>
      )
      break
    case 'times': {
      title = `Times of ${ref_}`
      sub = 'Where the line starts and ends in the film'
      const start = readTimecode(times[0])
      const end = readTimecode(times[1])
      const typedWhy = start === null ? 'The start isn’t a time. Type it like 1:02.5.' : end === null ? 'The end isn’t a time. Type it like 1:04.' : undefined
      const field = (i: 0 | 1, label: string) => (
        <TextField>
          <Label>{label}</Label>
          <Input
            value={times[i]}
            onChangeText={(t) => {
              setTimes(i === 0 ? [t, times[1]] : [times[0], t])
              setTimesWhy(undefined)
            }}
            keyboardType="numbers-and-punctuation"
            returnKeyType="done"
            className="font-sans"
          />
        </TextField>
      )
      body = (
        <>
          <View className="flex-row gap-3">
            <View className="flex-1">{field(0, 'Start')}</View>
            <View className="flex-1">{field(1, 'End')}</View>
          </View>
          {timesWhy || typedWhy ? <Text className="font-sans text-sm leading-5 text-danger">{timesWhy ?? typedWhy}</Text> : null}
          <Hint>{`Now ${line.startMs !== undefined ? fmtTimecode(line.startMs) : '?'} to ${line.endMs !== undefined ? fmtTimecode(line.endMs) : '?'}. It may overlap the lines either side; its start stays between theirs. Undo puts it back.`}</Hint>
        </>
      )
      footer = (
        <Button
          className="flex-1"
          isDisabled={!!typedWhy}
          onPress={() => {
            if (start === null || end === null) return
            const r = store.setTimes(line.id, start, end)
            if (!r.ok) return setTimesWhy(r.reason)
            close(() => report(r, `New times for ${ref_}`, () => store.undo()))
          }}
        >
          Save
        </Button>
      )
      break
    }
    case 'bibles':
      title = 'Other Bibles'
      sub = ref_
      detents = [0.6, 1]
      body = (
        <>
          <LineWalk store={store} line={line} onWalk={walk} />
          <OtherBibles line={line} />
        </>
      )
      break
  }

  return (
    <Sheet sheetRef={stepRef} title={title} sub={sub} footer={footer} detents={detents} onDismissed={stepRef === sheet ? onDismissed : undefined} scroll={step !== 'milestoneEnd'}>
      {body}
    </Sheet>
  )
  }
  return <StepSheets steps={steps} sheetRef={sheet} render={render} />
})

type MenuProps = { line: Line; close: (then?: () => void) => void; go: (s: LineSheetStep) => void; inEditor?: boolean }

function TargetMenu({ line, close, go, inEditor }: MenuProps) {
  const store = useProject()
  const tw = useTextWork()
  const { ui } = useApp()
  const router = useRouter()
  const chapter = store.chapter(line.chapterId)
  const state = lineState(line)
  const mine = line.validations.some((v) => v.by === store.me.id)
  const why = (a: Parameters<ProjectStore['can']>[0]) => (store.can(a) ? undefined : store.whyNot(a))
  const emptyLater = store.chapterLines(chapter.id).filter((l) => lineState(l) === 'empty')
  const latest = line.validations[line.validations.length - 1]
  const health = state === 'validated' ? 'Health 100%, checked by a person.' : state === 'translated' ? 'Health 60%: translated, not checked yet.' : state === 'ai' ? 'Health 40%: an AI draft no one has checked.' : 'Health 0%: not translated yet.'
  const ref_ = shortRef(chapter, line)
  // Someone else holding the line: nothing here may change its words
  const heldBy = store.editingBy(line.id)
  return (
    <>
      <Pressable accessibilityRole="button" onPress={() => go('history')} className="gap-1 rounded-2xl bg-surface shadow-surface px-4 py-3 active:opacity-70">
        <View className="flex-row items-center gap-2">
          <Icon icon={state === 'validated' ? CheckCheck : state === 'translated' ? Circle : Sparkles} tone={state === 'validated' ? 'success' : state === 'translated' ? 'warning' : 'accent'} />
          <Text className="flex-1 font-sans text-base font-medium leading-6 text-foreground">
            {state === 'validated' && latest
              ? `Validated by ${store.person(latest.by)?.name ?? latest.by}${line.validations.length > 1 ? ` and ${line.validations.length - 1} more` : ''}, ${day(latest.at)}`
              : state === 'translated'
                ? 'Not validated yet'
                : state === 'ai'
                  ? 'AI draft, not checked yet'
                  : 'Not translated yet'}
          </Text>
          <Icon icon={ChevronRight} size={18} />
        </View>
        <Text className="font-sans text-sm leading-5 text-muted">{health}</Text>
        {line.remoteChange ? <Text className="font-sans text-sm leading-5 text-accent">{`${line.remoteChange.by} changed this line.`}</Text> : null}
      </Pressable>

      <Group label="This line">
        {inEditor ? null : (
        <Row
          icon={CheckCheck}
          title={mine ? 'Remove my validation' : 'Validate'}
          disabledWhy={mine ? undefined : (why('validate') ?? (state === 'empty' ? 'Write the translation first.' : undefined))}
          onPress={() =>
            close(() => {
              const r = store.toggleValidation(line.id)
              report(r, r.ok && r.validated ? `Validated ${ref_}` : 'Removed my validation', () => store.undo())
            })
          }
        />
        )}
        {inEditor ? null : <Row icon={Pencil} title="Edit translation" disabledWhy={why('editTranslation')} onPress={() => close(() => router.push({ pathname: '/editor/[lineId]', params: { lineId: line.id } }))} />}
        <Row icon={Copy} title="Copy translation" onPress={() => close(() => copyLines([line], 'target'))} />
        <Row
          icon={Sparkles}
          title={state === 'empty' ? 'Draft with AI' : 'Another AI version'}
          disabledWhy={heldBy ? `${heldBy} is editing this line.` : why('draftAI')}
          onPress={() => close(() => report(store.draftWithAI([line.id], state === 'empty' ? 'empty-only' : 'replace'), 'New AI version. Your earlier words are in Edit history.', () => store.undo()))}
        />
        <Row
          icon={WandSparkles}
          title="Draft the paragraph"
          right={plural(emptyLater.length, 'line', 'lines')}
          disabledWhy={why('draftAI') ?? (emptyLater.length === 0 ? 'Every line in this chapter already has a translation.' : undefined)}
          onPress={() =>
            close(() => {
              const r = store.draftWithAI(
                emptyLater.map((l) => l.id),
                'empty-only',
              )
              report(r, `AI drafted ${plural(r.ok ? (r.count ?? 0) : 0, 'line', 'lines')}`, () => store.undo())
            })
          }
        />
      </Group>

      <Group label="Add">
        <Row icon={MessageSquare} title="Comments" right={line.comments.length > 0 ? String(line.comments.length) : undefined} next onPress={() => go('comments')} />
        <Row icon={Tag} title="Label" right={line.label} next disabledWhy={why('setLabel')} onPress={() => go('label')} />
        <Row icon={Flag} title="Footnotes" right={footnotesIn(line.target).length ? String(footnotesIn(line.target).length) : undefined} next onPress={() => go('footnotes')} />
        <Row icon={Paperclip} title="Attached files" right={tw.attachments(store.project.id, line.id)?.length ? String(tw.attachments(store.project.id, line.id)!.length) : undefined} next onPress={() => go('attachments')} />
      </Group>

      <Group label="Look closer">
        <Row icon={History} title="Edit history" sub="Every version and validation" next onPress={() => go('history')} />
        <Row icon={Layers} title="Details" sub="Health, issues, back-translation" next onPress={() => go('details')} />
      </Group>

      <AudioRows line={line} close={close} />

      <Group label="Select">
        <Row icon={SquareCheck} title="Select this line" onPress={() => close(() => ui.startSelecting(line.id))} />
      </Group>
    </>
  )
}

function SourceMenu({ line, close, go }: MenuProps) {
  const store = useProject()
  const { ui } = useApp()
  const router = useRouter()
  const why = (a: Parameters<ProjectStore['can']>[0]) => (store.can(a) ? undefined : store.whyNot(a))
  const bibles = store.otherBibles().length
  const linesWhy = why('changeLines')
  const run = (r: { ok: true } | { ok: false; reason: string }, done: string) => report(r, done, () => store.undo())
  return (
    <>
      <Group label="This verse">
        <Row icon={Copy} title="Copy source text" onPress={() => close(() => copyLines([line], 'source'))} />
        <Row icon={Pencil} title="Edit source text" disabledWhy={why('editSource')} onPress={() => close(() => router.push({ pathname: '/editor/[lineId]', params: { lineId: line.id, editSource: '1' } }))} />
        <Row icon={BookOpen} title="Other Bibles for this verse" right={String(bibles)} next onPress={() => go('bibles')} />
        <Row icon={BookText} title="Helps for this verse" next onPress={() => go('helps')} />
        <Row icon={Users} title="People and places in this verse" next onPress={() => go('people')} />
      </Group>

      <Group label="Lines">
        <Row icon={ArrowUp} title="Insert a line above" disabledWhy={linesWhy} onPress={() => close(() => run(store.insertLine(line.id, 'above'), 'Inserted a line above'))} />
        <Row icon={ArrowDown} title="Insert a line below" disabledWhy={linesWhy} onPress={() => close(() => run(store.insertLine(line.id, 'below'), 'Inserted a line below'))} />
        <Row icon={Split} title="Split at quotes" disabledWhy={linesWhy} onPress={() => close(() => run(store.splitAtQuotes(line.id), 'Split at the quotation'))} />
        <Row icon={EyeOff} title="Hide this line" disabledWhy={why('hideLine')} onPress={() => close(() => run(store.setHidden(line.id, true), 'Hid the line'))} />
        <Row icon={Trash2} title="Remove this line" tone="danger" disabledWhy={linesWhy} onPress={() => close(() => run(store.removeLine(line.id), 'Removed the line'))} />
      </Group>

      <Group label="Marks">
        <Row icon={Milestone} title="Set a new milestone…" sub="Starting at this line" next disabledWhy={why('setMilestone')} onPress={() => go('milestone')} />
        <Row
          icon={Clock}
          title="Edit timestamps"
          right={line.startMs !== undefined ? fmtTimecode(line.startMs) : undefined}
          next
          disabledWhy={line.startMs === undefined || line.endMs === undefined ? 'Subtitle and other timed files only.' : store.can('retime', line.id) ? undefined : store.whyNot('retime', line.id)}
          onPress={() => go('times')}
        />
      </Group>

      <Group label="Select">
        <Row icon={SquareCheck} title="Select this line" onPress={() => close(() => ui.startSelecting(line.id))} />
      </Group>
      {linesWhy ? <Hint>{linesWhy}</Hint> : null}
    </>
  )
}

/**
 * Listen, Record audio and Takes: the same screens as the line card's play and mic (Listen from this line, the
 * recorder, and the recorder with its Takes sheet open).
 */
function AudioRows({ line, close }: { line: Line; close: (then?: () => void) => void }) {
  const session = useSession()
  const router = useRouter()
  const audio = session.audio
  const takes = audio ? audio.takes(line.id) : []
  const recordWhy = !audio ? NO_AUDIO : audio.canRecord ? undefined : 'Recording is for Contributors and up.'
  return (
    <Group label="Audio">
      <Row
        icon={Headphones}
        tone="audio"
        title="Listen"
        sub={audio?.playing(line.id) ? 'From this line on' : 'No recording of this line yet'}
        disabledWhy={!audio ? NO_AUDIO : undefined}
        onPress={() => close(() => router.push({ pathname: '/listen', params: { lineId: line.id } }))}
      />
      <Row icon={Mic} tone="audio" title="Record audio" disabledWhy={recordWhy} onPress={() => close(() => router.push({ pathname: '/record/[lineId]', params: { lineId: line.id } }))} />
      <Row
        icon={Layers}
        tone="audio"
        title="Takes"
        right={takes.length ? String(takes.length) : undefined}
        disabledWhy={!audio ? NO_AUDIO : undefined}
        onPress={() => close(() => router.push({ pathname: '/record/[lineId]', params: { lineId: line.id, takes: '1' } }))}
      />
    </Group>
  )
}

/** ‹ the line before · the line after › inside a line's step, as the NitroUI sheets' walk. */
function LineWalk({ store, line, onWalk }: { store: ProjectStore; line: Line; onWalk: (delta: number) => void }) {
  const lines = store.chapterLines(line.chapterId)
  const at = lines.findIndex((l) => l.id === line.id)
  const chapter = store.chapter(line.chapterId)
  const prev = lines[at - 1]
  const next = lines[at + 1]
  return (
    <View className="flex-row items-center justify-between">
      <Button variant="ghost" size="sm" isDisabled={!prev} onPress={() => onWalk(-1)}>
        <Icon icon={ChevronLeft} size={18} tone={prev ? 'accent' : 'muted'} />
        <Button.Label>{prev ? shortRef(chapter, prev) : 'First line'}</Button.Label>
      </Button>
      <Button variant="ghost" size="sm" isDisabled={!next} onPress={() => onWalk(1)}>
        <Button.Label>{next ? shortRef(chapter, next) : 'Last line'}</Button.Label>
        <Icon icon={ChevronRight} size={18} tone={next ? 'accent' : 'muted'} />
      </Button>
    </View>
  )
}

/** Every version and every validation of the line, newest first, in one list. */
function HistoryTimeline({ line }: { line: Line }) {
  const store = useProject()
  const bible = useBibleType()
  const canRestore = store.can('editTranslation') && !store.editingBy(line.id)
  type Entry = { at: number; key: string; kind: 'version'; version: Line['history'][number]; isCurrent: boolean } | { at: number; key: string; kind: 'validated'; by: string }
  const entries: Entry[] = [
    ...line.history.map((v, i) => ({ at: v.at, key: `v${v.id}`, kind: 'version' as const, version: v, isCurrent: i === 0 })),
    ...line.validations.map((v) => ({ at: v.at, key: `ok${v.by}${v.at}`, kind: 'validated' as const, by: v.by })),
  ].sort((a, b) => b.at - a.at)
  if (entries.length === 0) return <Hint>Nothing written on this line yet.</Hint>
  return (
    <View className="gap-2">
      {entries.map((e) => {
        if (e.kind === 'validated')
          return (
            <View key={e.key} className="flex-row items-center gap-2 px-2 py-1">
              <Icon icon={CheckCheck} size={18} tone="success" />
              <Text className="flex-1 font-sans text-sm leading-5 text-foreground">{`Validated by ${store.person(e.by)?.name ?? e.by}`}</Text>
              <Text className="font-sans text-sm leading-5 text-muted">{day(e.at)}</Text>
            </View>
          )
        const v = e.version
        const isAi = v.author === 'ai'
        const name = isAi ? 'AI draft' : (store.person(v.author)?.name ?? v.author)
        return (
          <View key={e.key} className="gap-1.5 rounded-2xl bg-surface shadow-surface px-4 py-3">
            <View className="flex-row items-center gap-2">
              {isAi ? <Icon icon={Sparkles} size={18} tone="ai" /> : null}
              <Text className="font-sans text-base font-medium leading-6 text-foreground">{name}</Text>
              <Text className="flex-1 font-sans text-sm leading-5 text-muted">{e.isCurrent ? `${day(v.at)} · current` : day(v.at)}</Text>
              {!e.isCurrent && canRestore ? (
                <Button size="sm" variant="ghost" onPress={() => report(store.restoreVersion(line.id, v.id), 'Restored. The version it replaced is kept here.', () => store.undo())}>
                  Restore
                </Button>
              ) : null}
            </View>
            <Text className="font-serif-text text-base text-foreground" style={[{ lineHeight: bible.line(28) }, bible.font(v.text)]}>{v.text || '(empty)'}</Text>
          </View>
        )
      })}
    </View>
  )
}

function OtherBibles({ line }: { line: Line }) {
  const store = useProject()
  const saver = useDataSaver(store.settings.saveMobileData)
  const list = store.otherBibles()
  if (list.length === 0) return <SheetText>No other Bibles in this project yet.</SheetText>
  return (
    <View className="gap-2">
      {list.map((b) => {
        const text = b.verses?.[line.id]
        const loading = store.isBibleLoading(b.id)
        return (
          <View key={b.id} className="gap-1.5 rounded-2xl bg-surface shadow-surface px-4 py-3">
            <View className="flex-row items-center gap-2">
              <Text className="shrink font-sans text-base font-medium leading-6 text-foreground" numberOfLines={1}>
                {b.name}
              </Text>
              <Text className="flex-1 font-sans text-sm leading-5 text-muted">{b.language}</Text>
              {!b.verses ? (
                <Button size="sm" variant="ghost" isDisabled={loading} onPress={() => report(store.loadBible(b.id), 'Loading…')}>
                  {loading ? null : <Icon icon={Download} size={16} tone="accent" />}
                  <Button.Label>{loading ? 'Loading…' : `Load ${(b.sizeBytes / 1_000_000).toFixed(1)} MB`}</Button.Label>
                </Button>
              ) : null}
            </View>
            {b.verses ? (
              <Text className={`font-sans text-base leading-6 ${text ? 'text-foreground' : 'text-muted'}`}>{text ?? 'This verse isn’t in this Bible.'}</Text>
            ) : (
              <Text className="font-sans text-sm leading-5 text-muted">{saver.holdBack ? 'Not loaded, because Data saver is on.' : 'Not loaded yet.'}</Text>
            )}
          </View>
        )
      })}
    </View>
  )
}
