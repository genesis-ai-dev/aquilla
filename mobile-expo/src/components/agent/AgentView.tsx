'use no memo'
// The agent for the open project, as the file screen's Agent mode (it fills the space under the mode switcher; no
// header of its own). Logic and wording as the NitroUI app's AgentScreen (screens/agent/AgentScreen.tsx), drawn with
// HeroUI. The laptop's three tabs:
//   Conversation: suggested prompts while it is empty; each step listed while it works; Stop ends it and nothing
//     changes; proposals arrive as cards with Read them / Discard / Apply (then Undo); other wordings keep the
//     person's words first; AI drafts waiting for a person are cards with Accept, Edit and Reject.
//   Document: on the computer for now.
//   Knowledge: what the agent remembers; proposals a project lead accepts or turns down; leads add notes.
// The ⋯ opens the agent's menu (a bottom sheet): new chat, the next passage, past chats, copy the chat, what it does
// by itself, Draft as you read, and where the AI comes from.
// The ask field and Send sit at the bottom, above the keyboard. Every list is a LegendList.

import { bibleFont } from '../bibleFont'
import { LegendList } from '@legendapp/list/react-native'
import * as Clipboard from 'expo-clipboard'
import { useRouter } from 'expo-router'
import { Button, Card, Input, Radio, RadioGroup, Separator, Tabs, TextField, useThemeColor, type BottomSheetRef } from 'heroui-native'
import {
  ArrowRight,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Clock,
  CloudOff,
  Copy,
  FileText,
  Gauge,
  History,
  BookOpen,
  Ellipsis,
  Paperclip,
  Plus,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  User,
  ArrowUp,
} from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { finding, MODE_LINE, MODE_NAME, type AgentMode, type AgentMsg } from '../../data/agent'
import { atLeast, ROLE_NAME } from '../../data/server'
import type { ProjectStore } from '../../data/store'
import { lineState, shortRef, titleRef, type Line } from '../../data/types'
import { agentFor, useAgent } from '../../state/agentState'
import { useApp, useProject, useUi } from '../../state/app'
import { Icon, IconBadge } from '../Icon'
import { Group, GroupLabel, Hint, Row, SwitchRow } from '../rows'
import { Sheet, useSteps } from '../Sheet'
import { notify } from '../toast'

type Tab = 'chat' | 'document' | 'memory'

// Which tab is open survives a trip to the editor and back
let lastTab: Tab = 'chat'

/** A person's name as the app shows it ("bea" → "Bea"). */
export function nameOf(store: ProjectStore, id: string) {
  const name = store.person(id)?.name ?? id
  return name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name
}

type Props = {
  /** Shows a line in the file's Text mode (the file screen switches modes). Without it, the line is only revealed. */
  onShowLine?: (lineId: string) => void
}

export function AgentView({ onShowLine }: Props) {
  const store = useProject()
  const [ui, uiStore] = useUi()
  const agent = useAgent(store)
  const insets = useSafeAreaInsets()
  const menu = useRef<BottomSheetRef>(null)
  const accentFg = useThemeColor('accent-foreground')
  const [tab, setTabState] = useState<Tab>(lastTab)
  const [text, setText] = useState('')
  const setTab = (t: Tab) => {
    lastTab = t
    setTabState(t)
  }
  const offline = store.status.kind === 'offline'
  const hasWaiting = agent.msgs.some((m) => m.waiting)
  // A question asked offline is answered when the connection is back
  useEffect(() => {
    if (!offline && hasWaiting && !agent.working) agent.run(ui.chapterId || undefined)
  }, [offline, hasWaiting, agent, ui.chapterId])

  const showLine = (lineId: string) => {
    const line = store.line(lineId)
    if (!line) return
    const ch = store.chapter(line.chapterId)
    uiStore.set({ fileId: ch.fileId, chapterId: ch.id, selection: undefined, focus: undefined })
    uiStore.reveal(lineId)
    onShowLine?.(lineId)
  }

  const send = (q?: string) => {
    const body = (q ?? text).trim()
    if (!body) return
    agent.ask(body, ui.chapterId || undefined)
    if (q === undefined) setText('')
    setTab('chat')
  }

  return (
    <View className="flex-1">
      <View className="flex-row items-center gap-2 px-4 pb-2">
        <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} variant="secondary" className="flex-1">
          <Tabs.List>
            <Tabs.Indicator />
            <Tabs.Trigger value="chat">
              <Tabs.Label>Conversation</Tabs.Label>
            </Tabs.Trigger>
            <Tabs.Trigger value="document">
              <Tabs.Label>Document</Tabs.Label>
            </Tabs.Trigger>
            <Tabs.Trigger value="memory">
              <Tabs.Label>Knowledge</Tabs.Label>
            </Tabs.Trigger>
          </Tabs.List>
        </Tabs>
        <Button variant="ghost" size="sm" isIconOnly accessibilityLabel="Agent menu" onPress={() => void menu.current?.present()}>
          <Icon icon={Ellipsis} tone="foreground" />
        </Button>
      </View>

      {tab === 'chat' ? (
        <ChatTab onAsk={send} onShowLine={showLine} />
      ) : tab === 'document' ? (
        <View className="px-4 pt-2">
          <Hint icon={FileText}>The agent’s working document (its plan and notes for this project) opens on the computer for now.</Hint>
        </View>
      ) : (
        <MemoryTab />
      )}

      {tab === 'chat' ? (
        <View className="flex-row items-center gap-2 border-t border-separator bg-background px-3 pt-2" style={{ paddingBottom: insets.bottom + 8 }}>
          <Button variant="ghost" size="md" isIconOnly accessibilityLabel="Attach a file" onPress={() => notify('Attaching a file for the agent is done on a computer for now.')}>
            <Icon icon={Paperclip} />
          </Button>
          <TextField className="flex-1">
            <Input
              value={text}
              onChangeText={setText}
              placeholder={agent.working ? 'It answers this next' : offline ? 'Asks when you’re back online' : 'Ask the agent'}
              returnKeyType="send"
              onSubmitEditing={() => send()}
              multiline
              className="max-h-32 font-sans leading-6"
            />
          </TextField>
          {agent.working && !text.trim() ? (
            <Button variant="secondary" onPress={() => agent.stop()}>
              <Icon icon={Square} tone="foreground" size={16} />
              <Button.Label>Stop</Button.Label>
            </Button>
          ) : (
            <Button isIconOnly accessibilityLabel="Send" isDisabled={!text.trim()} onPress={() => send()}>
              <Send size={20} color={accentFg} strokeWidth={1.75} />
            </Button>
          )}
        </View>
      ) : null}

      <AgentMenu sheetRef={menu} />
    </View>
  )
}

// ------------------------------------------------------------------ Conversation

type Item =
  | { kind: 'intro'; id: string }
  | { kind: 'msg'; id: string; m: AgentMsg }
  | { kind: 'working'; id: string; steps: string[] }
  | { kind: 'drafts'; id: string }

function ChatTab({ onAsk, onShowLine }: { onAsk: (q: string) => void; onShowLine: (lineId: string) => void }) {
  const store = useProject()
  const agent = useAgent(store)
  const [ui] = useUi()
  const [steps, setSteps] = useState<Record<string, boolean>>({})
  const msgs = agent.msgs
  const drafts = Object.values(store.project.files).flatMap((f) => f.chapterIds.flatMap((c) => store.chapterLines(c).filter((l) => lineState(l) === 'ai')))

  const items: Item[] = []
  if (msgs.length === 0) items.push({ kind: 'intro', id: 'intro' })
  for (const m of msgs) items.push({ kind: 'msg', id: m.id, m })
  if (agent.working) items.push({ kind: 'working', id: 'working', steps: agent.working })
  if (drafts.length > 0) items.push({ kind: 'drafts', id: 'drafts' })

  const openChapterId = ui.chapterId && store.project.chapters[ui.chapterId] ? ui.chapterId : Object.values(store.project.files)[0]?.chapterIds[0]
  const firstChapter = openChapterId ? store.chapter(openChapterId) : undefined
  const sampleLine = firstChapter ? store.chapterLines(firstChapter.id).find((l) => l.kind === 'verse' && l.target) : undefined
  const starters = [
    'Draft the untranslated lines',
    firstChapter ? `Check ${firstChapter.title} for consistent wording` : 'Check this chapter for consistent wording',
    sampleLine && firstChapter ? `Show other ways to say ${firstChapter.title}:${sampleLine.verse}` : 'Show other ways to say a line',
    'Summarize this chapter',
    'Summarize this book',
    'What’s left to do in this project?',
  ]

  return (
    <LegendList
      data={items}
      keyExtractor={(x) => x.id}
      estimatedItemSize={120}
      alignItemsAtEnd
      maintainScrollAtEnd
      maintainVisibleContentPosition
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 }}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1 }}
      extraData={[agent.getRev(), store.getRevision(), steps]}
      renderItem={({ item }) => {
        if (item.kind === 'intro') return <Intro starters={starters} onAsk={onAsk} />
        if (item.kind === 'working') return <Working steps={item.steps} />
        if (item.kind === 'drafts') return <DraftCards drafts={drafts} onShowLine={onShowLine} />
        const m = item.m
        return (
          <View className="mb-3">
            {m.who === 'me' ? <MyMessage m={m} /> : <AgentReply m={m} isTraceOpen={!!steps[m.id]} onTrace={() => setSteps({ ...steps, [m.id]: !steps[m.id] })} onAsk={onAsk} onShowLine={onShowLine} />}
          </View>
        )
      }}
    />
  )
}

function Intro({ starters, onAsk }: { starters: string[]; onAsk: (q: string) => void }) {
  const store = useProject()
  const [why, setWhy] = useState(false)
  return (
    <View className="px-1 pt-4">
      <View className="flex-row items-center gap-3">
        <IconBadge icon={Sparkles} tone="ai" size={44} />
        <Text className="flex-1 font-serif-strong text-[24px] leading-[34px] text-foreground">{`Ask about ${store.project.name}`}</Text>
      </View>
      <Pressable onPress={() => setWhy((w) => !w)} className="mb-4 mt-2" accessibilityRole="button">
        <Text className="font-sans text-sm leading-5 text-muted">It suggests; you decide.</Text>
        {why ? <Text className="mt-1 font-sans text-sm leading-5 text-muted">The agent reads the project and suggests. Nothing changes until someone taps Apply, it never writes over a person’s words, and anything it does can be undone.</Text> : null}
      </Pressable>
      {/* Starters as one white card of tappable rows (not pills): full width, easy to reach and to read */}
      <View className="overflow-hidden rounded-3xl bg-surface shadow-surface">
        {starters.map((s, i) => (
          <Pressable key={s} accessibilityRole="button" onPress={() => onAsk(s)} className={`min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-default ${i ? 'border-t border-separator' : ''}`}>
            <Icon icon={Sparkles} size={18} tone="ai" />
            <Text className="flex-1 font-sans text-base leading-6 text-foreground" numberOfLines={2}>
              {s}
            </Text>
            <Icon icon={ArrowUp} size={18} tone="muted" />
          </Pressable>
        ))}
      </View>
    </View>
  )
}

function MyMessage({ m }: { m: AgentMsg }) {
  const store = useProject()
  return (
    <View className="items-end">
      <View className="max-w-[86%] rounded-3xl bg-accent px-4 py-2.5">
        <Text className="font-sans text-base leading-6 text-accent-foreground">{m.text}</Text>
      </View>
      {m.waiting ? (
        <View className="mt-1.5 flex-row items-center gap-1.5">
          <Icon icon={Clock} size={15} tone="warning" />
          <Text className="font-sans text-sm leading-5 text-warning">{store.status.kind === 'offline' ? 'Waits on this phone; asked when you’re back online' : 'Waits its turn'}</Text>
        </View>
      ) : null}
    </View>
  )
}

function Working({ steps }: { steps: string[] }) {
  return (
    <Card className="mb-3 max-w-[86%] gap-1.5 self-start">
      <Text className="font-sans text-base font-semibold leading-6 text-accent">Working…</Text>
      {steps.map((s, i) => (
        <View key={s} className="flex-row items-center gap-1.5">
          <Icon icon={i < steps.length - 1 ? Check : CircleDot} size={14} />
          <Text className="flex-1 font-sans text-sm leading-5 text-muted">{s}</Text>
        </View>
      ))}
    </Card>
  )
}

function AgentReply({ m, isTraceOpen, onTrace, onAsk, onShowLine }: { m: AgentMsg; isTraceOpen: boolean; onTrace: () => void; onAsk: (q: string) => void; onShowLine: (lineId: string) => void }) {
  const store = useProject()
  const agent = agentFor(store)
  const card = m.card
  const say = (r: string | undefined, ok: string) => notify(r ?? ok)
  const ids = card?.kind === 'drafts' ? card.lineIds : card?.kind === 'changes' ? card.changes.map((c) => c.lineId) : []
  const blocked = card?.kind === 'drafts' ? store.draftBlocked : undefined
  const title = !card || card.kind === 'wording' ? '' : card.state === 'applied' ? (card.kind === 'drafts' ? card.title.replace(/^Add/, 'Added') : `Applied: ${card.title}`) : card.state === 'discarded' ? `${card.title}: discarded` : card.title
  return (
    <View>
      <Card className="max-w-[86%] self-start px-4 py-2.5">
        <Text className={`font-sans text-base leading-6 ${m.stopped ? 'text-muted' : 'text-foreground'}`}>{m.text}</Text>
      </Card>
      {m.steps?.length ? (
        <Pressable onPress={onTrace} className="ml-1 h-11 flex-row items-center gap-1" accessibilityRole="button">
          <Icon icon={isTraceOpen ? ChevronDown : ChevronRight} size={16} tone="accent" />
          <Text className="font-sans text-sm font-medium leading-5 text-accent">{`What it did (${m.steps.length} step${m.steps.length === 1 ? '' : 's'})`}</Text>
        </Pressable>
      ) : null}
      {isTraceOpen && m.steps ? (
        <View className="mb-1.5 ml-2 gap-1">
          {m.steps.map((s) => (
            <View key={s} className="flex-row items-center gap-1.5">
              <Icon icon={Check} size={14} />
              <Text className="flex-1 font-sans text-sm leading-5 text-muted">{s}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {card ? (
        <Card className="mt-2 gap-2">
          {card.kind === 'drafts' || card.kind === 'changes' ? (
            <>
              <View className="flex-row items-start gap-2.5">
                <Icon icon={FileText} size={22} tone="accent" />
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="font-sans text-base font-semibold leading-6 text-foreground">{title}</Text>
                  <Text className="font-sans text-sm leading-5 text-muted">{card.refs}</Text>
                  {card.kind === 'changes' && card.notOnPhone > 0 ? <Text className="font-sans text-sm leading-5 text-warning">{`${card.notOnPhone} more change${card.notOnPhone === 1 ? '' : 's'} can only be applied on a computer.`}</Text> : null}
                  {card.state === 'open' ? <Text className="font-sans text-sm leading-5 text-accent">{`Suggested ${new Date(card.at).toDateString() === new Date().toDateString() ? 'today' : 'earlier'} · open 7 days`}</Text> : null}
                  {card.state === 'open' && blocked ? <Text className="font-sans text-sm leading-5 text-warning">{blocked}</Text> : null}
                </View>
              </View>
              {card.state === 'open' ? (
                <View className="flex-row gap-2">
                  <Button size="sm" variant="secondary" className="flex-1" isDisabled={!ids.length} onPress={() => ids[0] && onShowLine(ids[0])}>
                    Read them
                  </Button>
                  <Button size="sm" variant="secondary" className="flex-1" onPress={() => agent.discard(m.id)}>
                    Discard
                  </Button>
                  <Button
                    size="sm"
                    className="flex-1"
                    isDisabled={!!blocked || (card.kind === 'changes' && !card.changes.length)}
                    onPress={() => say(agent.apply(m.id), card.kind === 'changes' && !card.changes.some((c) => c.ai) ? 'Applied. A person still validates each line.' : 'Applied. Each draft needs a person to check it.')}
                  >
                    Apply
                  </Button>
                </View>
              ) : card.state === 'applied' ? (
                <View className="flex-row gap-2">
                  <Button size="sm" variant="secondary" className="flex-1" onPress={() => say(agent.undo(m.id), 'Undone.')}>
                    <Icon icon={RotateCcw} size={16} tone="accent" />
                    <Button.Label>Undo</Button.Label>
                  </Button>
                  <Button size="sm" variant="secondary" className="flex-1" onPress={() => ids[0] && onShowLine(ids[0])}>
                    See them
                  </Button>
                </View>
              ) : null}
            </>
          ) : (
            <WordingCard msgId={m.id} />
          )}
        </Card>
      ) : null}
      {m.follow?.length ? (
        <Card className="mt-2 px-0 py-1">
          {m.follow.map((f, i) => (
            <View key={f}>
              {i ? <Separator className="ml-12" /> : null}
              <Pressable onPress={() => onAsk(f)} className="min-h-12 flex-row items-center gap-3 px-4 py-2" accessibilityRole="button">
                <Icon icon={ArrowRight} tone="accent" />
                <Text className="flex-1 font-sans text-base leading-6 text-foreground">{f}</Text>
              </Pressable>
            </View>
          ))}
        </Card>
      ) : null}
    </View>
  )
}

/** Another wording for a person's line: their words as they are, first; the agent's below, each with Use this. */
function WordingCard({ msgId }: { msgId: string }) {
  const store = useProject()
  const agent = useAgent(store)
  const m = agent.msgs.find((x) => x.id === msgId)
  const card = m?.card
  if (!card || card.kind !== 'wording') return null
  const line = store.line(card.lineId)
  if (!line) return null
  const ch = store.chapter(line.chapterId)
  const author = line.history.find((h) => h.author !== 'ai')?.author
  const who = author ? nameOf(store, author).split(' ')[0] : 'the person'
  const changed = line.target !== card.current && card.state === 'open'
  return (
    <View className="gap-2">
      <Text className="font-sans text-base font-semibold leading-6 text-foreground">{`${shortRef(ch, line)}: other wordings`}</Text>
      <View className="rounded-2xl bg-surface shadow-surface p-3">
        <Text className="font-sans text-xs leading-4 text-muted">{`${who}’s words, as they are`}</Text>
        <Text className="mt-1 font-serif-text text-[17px] leading-7 text-foreground" style={bibleFont(card.current)}>{card.current}</Text>
      </View>
      {changed ? (
        <View className="gap-1.5">
          <Text className="font-sans text-sm leading-5 text-warning">The line changed since this was suggested.</Text>
          <Button size="sm" variant="secondary" onPress={() => agent.refresh(msgId)}>
            Refresh
          </Button>
        </View>
      ) : card.state === 'open' ? (
        <>
          <Button size="sm" onPress={() => agent.discard(msgId)}>
            {`Keep ${who}’s words`}
          </Button>
          {card.options.map((o, i) => (
            <View key={i} className="gap-2 rounded-2xl border border-border p-3">
              <View className="flex-row items-center gap-1.5">
                <Icon icon={Sparkles} size={15} tone="accent" />
                <Text className="font-sans text-xs leading-4 text-accent">The agent’s suggestion</Text>
              </View>
              <Text className="font-sans text-base leading-6 text-foreground">{o}</Text>
              <Button size="sm" variant="secondary" onPress={() => notify(agent.apply(msgId, i) ?? 'Used. It is an AI draft on the line now, for someone to check.')}>
                Use the suggestion
              </Button>
            </View>
          ))}
        </>
      ) : card.state === 'applied' ? (
        <View className="flex-row items-center gap-2">
          <Text className="flex-1 font-sans text-sm leading-5 text-muted">The suggestion is on the line now.</Text>
          <Button size="sm" variant="secondary" onPress={() => notify(agent.undo(msgId) ?? 'Undone.')}>
            Undo
          </Button>
        </View>
      ) : (
        <Text className="font-sans text-sm leading-5 text-muted">{`Kept ${who}’s words.`}</Text>
      )}
    </View>
  )
}

/**
 * The AI drafts waiting for a person, as cards in the conversation (the laptop's proposal cards): the line, the
 * draft, what the phone found, then Accept (keeps it; it still needs validating), Edit and Reject. The first few show;
 * the rest open with "Show more".
 */
function DraftCards({ drafts, onShowLine }: { drafts: Line[]; onShowLine: (lineId: string) => void }) {
  const store = useProject()
  const router = useRouter()
  const [shown, setShown] = useState(5)
  const clean = drafts.filter((l) => !finding(l))
  const accept = (ids: string[]) => {
    const r = store.keepDrafts(ids)
    if (!r.ok) return notify(r.reason)
    notify(`Accepted ${r.count === 1 ? 'it' : `${r.count} drafts`}. ${r.count === 1 ? 'It' : 'Each'} still needs validating.`, { label: 'Undo', run: () => store.undo() })
  }
  const edit = (l: Line) => {
    onShowLine(l.id)
    router.push({ pathname: '/editor/[lineId]', params: { lineId: l.id } } as never)
  }
  return (
    <View className="mt-1 gap-2.5">
      <Card className="max-w-[86%] self-start px-4 py-2.5">
        <Text className="font-sans text-base leading-6 text-foreground">{`${drafts.length} AI draft${drafts.length === 1 ? ' is' : 's are'} waiting. Check each one before it goes in.`}</Text>
      </Card>
      {drafts.slice(0, shown).map((l) => {
        const f = finding(l)
        const ch = store.chapter(l.chapterId)
        return (
          <Card key={l.id} className="gap-1.5">
            <View className="flex-row items-center gap-1.5">
              <Icon icon={Sparkles} size={15} tone="accent" />
              <Text className="flex-1 font-sans text-sm font-medium leading-5 text-accent" numberOfLines={1}>{`Draft · ${titleRef(ch, l)}`}</Text>
            </View>
            <Text className="font-sans text-sm leading-5 text-muted" numberOfLines={2}>{l.source}</Text>
            <Text className="font-sans text-base leading-6 text-foreground">{l.target}</Text>
            {f ? (
              <View className="flex-row items-center gap-1.5">
                <Icon icon={CircleAlert} size={15} tone="warning" />
                <Text className="flex-1 font-sans text-sm leading-5 text-warning">{f}</Text>
              </View>
            ) : null}
            <View className="mt-1 flex-row gap-2">
              <Button size="sm" onPress={() => accept([l.id])}>
                Accept
              </Button>
              <Button size="sm" variant="secondary" onPress={() => edit(l)}>
                Edit
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  const r = store.throwAwayDraft(l.id)
                  notify(r.ok ? 'Rejected.' : r.reason, r.ok ? { label: 'Undo', run: () => store.undo() } : undefined)
                }}
              >
                Reject
              </Button>
            </View>
          </Card>
        )
      })}
      <View className="flex-row flex-wrap gap-4 px-1">
        {drafts.length > shown ? (
          <Button variant="ghost" size="sm" onPress={() => setShown(shown + 10)}>
            {`Show more (${drafts.length - shown})`}
          </Button>
        ) : null}
        {clean.length > 1 ? (
          <Button variant="ghost" size="sm" onPress={() => accept(clean.map((l) => l.id))}>
            {clean.length === drafts.length ? `Accept all ${clean.length}` : `Accept the ${clean.length} with no problems`}
          </Button>
        ) : null}
      </View>
    </View>
  )
}

// ------------------------------------------------------------------ Knowledge

type MemItem = { kind: 'head'; id: string; text: string } | { kind: 'proposal'; id: string } | { kind: 'kept'; id: string } | { kind: 'none'; id: string } | { kind: 'add'; id: string }

function MemoryTab() {
  const store = useProject()
  const agent = useAgent(store)
  const insets = useSafeAreaInsets()
  const [note, setNote] = useState('')
  const lead = atLeast(store.me.role, 'project_lead')
  const proposed = agent.state.memory.filter((m) => !m.accepted)
  const kept = agent.state.memory.filter((m) => m.accepted)
  const why = 'Project leads decide what the agent remembers.'
  // Real servers: the project's agent memory, read when the tab opens (the last copy shows offline)
  useEffect(() => {
    void agent.loadMemory()
  }, [agent])
  const tell = (p: Promise<string | undefined>, ok?: string) => void p.then((err) => (err ? notify(err) : ok ? notify(ok) : undefined))
  const items: MemItem[] = [
    ...(proposed.length ? [{ kind: 'head' as const, id: 'h1', text: 'Proposed by the agent' }] : []),
    ...proposed.map((m) => ({ kind: 'proposal' as const, id: m.id })),
    { kind: 'head', id: 'h2', text: 'Remembered' },
    ...(kept.length ? kept.map((m) => ({ kind: 'kept' as const, id: m.id })) : [{ kind: 'none' as const, id: 'none' }]),
    { kind: 'add', id: 'add' },
  ]
  return (
    <LegendList
      data={items}
      keyExtractor={(x) => x.id}
      estimatedItemSize={72}
      extraData={[agent.getRev(), note]}
      keyboardShouldPersistTaps="handled"
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 40 }}
      ListHeaderComponent={
        <View className="gap-1 pb-2 pt-1">
          <Hint icon={Brain}>What the agent has learned about this project. It reads these before every answer.</Hint>
          {agent.memoryError ? <Hint icon={CloudOff}>{agent.memoryError}</Hint> : null}
        </View>
      }
      renderItem={({ item }) => {
        if (item.kind === 'head') return <GroupLabel>{item.text}</GroupLabel>
        if (item.kind === 'none') return <Hint>Nothing yet. Notes people add, and proposals a lead accepts, show here.</Hint>
        if (item.kind === 'add')
          return lead ? (
            <View className="mt-3 flex-row items-center gap-2">
              <TextField className="flex-1">
                <Input value={note} onChangeText={setNote} placeholder="Add a note for the agent" className="font-sans leading-6" />
              </TextField>
              <Button
                isDisabled={!note.trim()}
                onPress={() => {
                  tell(agent.addNote(note.trim(), store.me.id))
                  setNote('')
                }}
              >
                Add
              </Button>
            </View>
          ) : (
            <Hint>{why}</Hint>
          )
        const m = agent.state.memory.find((x) => x.id === item.id)
        if (!m) return null
        if (item.kind === 'kept')
          return (
            <Card className="mb-2 flex-row items-start gap-3">
              <Icon icon={m.by === 'agent' ? Sparkles : User} />
              <View className="flex-1 gap-0.5">
                <Text className="font-sans text-base leading-6 text-foreground">{m.text}</Text>
                <Text className="font-sans text-sm leading-5 text-muted">{m.by === 'agent' ? 'Learned by the agent; accepted by a lead' : `A person’s note (${nameOf(store, m.by)}): the agent can’t change it`}</Text>
              </View>
            </Card>
          )
        return (
          <Card className="mb-2 gap-2">
            <Text className="font-sans text-base leading-6 text-foreground">{m.text}</Text>
            {lead ? (
              <View className="flex-row gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  className="flex-1"
                  onPress={() => {
                    const before = agent.state.memory.map((x) => ({ ...x }))
                    void agent.remember(m.id, false).then((err) => {
                      if (err) return notify(err)
                      notify('Proposal turned down.', agent.canUndoMemory ? { label: 'Undo', run: () => agent.restoreMemory(before) } : undefined)
                    })
                  }}
                >
                  Turn down
                </Button>
                <Button size="sm" className="flex-1" onPress={() => tell(agent.remember(m.id, true), 'Remembered. The agent reads it before every answer.')}>
                  Remember it
                </Button>
              </View>
            ) : (
              <Text className="font-sans text-sm leading-5 text-muted">{why}</Text>
            )}
          </Card>
        )
      }}
    />
  )
}

// ------------------------------------------------------------------ the ⋯ menu

type MenuStep = 'menu' | 'chats' | 'mode'

/** The agent's ⋯: chats, the next passage, what it does by itself, Draft as you read, where the AI comes from. */
function AgentMenu({ sheetRef }: { sheetRef: React.RefObject<BottomSheetRef | null> }) {
  const store = useProject()
  const { ui } = useApp()
  const agent = useAgent(store)
  const steps = useSteps<MenuStep>('menu')
  const lead = atLeast(store.me.role, 'project_lead')
  const maintainer = atLeast(store.me.role, 'maintainer')
  const close = () => void sheetRef.current?.dismiss()
  const askedThisWeek = agent.state.chats.flatMap((c) => c.msgs).filter((m) => m.who === 'me' && m.at > Date.now() - 7 * 86_400_000).length
  const onBack = steps.isRoot ? undefined : steps.back

  if (steps.step === 'chats')
    return (
      <Sheet sheetRef={sheetRef} title="Past chats" sub="On this phone" onBack={onBack} onDismissed={() => steps.reset()} detents={[0.6, 1]}>
        <Group>
          <RadioGroup
            value={agent.state.current}
            onValueChange={(id) => {
              agent.openChat(id)
              close()
            }}
            className="gap-0 px-4 py-3"
          >
            {agent.state.chats.map((c, i) => (
              <View key={c.id}>
                {i > 0 ? <Separator className="my-3" /> : null}
                <RadioGroup.Item value={c.id}>
                  <View className="flex-1">
                    <Text className="font-sans text-base leading-6 text-foreground" numberOfLines={1}>{c.title}</Text>
                    <Text className="font-sans text-sm leading-5 text-muted">{`${c.msgs.length} message${c.msgs.length === 1 ? '' : 's'} · ${new Date(c.at).toDateString().slice(4, 10)}`}</Text>
                  </View>
                  <Radio />
                </RadioGroup.Item>
              </View>
            ))}
          </RadioGroup>
        </Group>
      </Sheet>
    )

  if (steps.step === 'mode')
    return (
      <Sheet sheetRef={sheetRef} title="What it does by itself" sub={store.project.name} onBack={onBack} onDismissed={() => steps.reset()} detents={[0.6, 1]}>
        <Group>
          <RadioGroup
            value={agent.state.mode}
            onValueChange={(k) => {
              agent.setMode(k as AgentMode)
              steps.back()
            }}
            className="gap-0 px-4 py-3"
          >
            {(Object.keys(MODE_NAME) as AgentMode[]).map((k, i) => (
              <View key={k}>
                {i > 0 ? <Separator className="my-3" /> : null}
                <RadioGroup.Item value={k}>
                  <View className="flex-1">
                    <Text className="font-sans text-base leading-6 text-foreground">{MODE_NAME[k]}</Text>
                    <Text className="font-sans text-sm leading-5 text-muted">{MODE_LINE[k]}</Text>
                  </View>
                  <Radio />
                </RadioGroup.Item>
              </View>
            ))}
          </RadioGroup>
        </Group>
        <Group>
          <Row icon={Sparkles} title="Autopilot" sub="Drafts and checks on its own" disabledWhy="Autopilot is set on a computer, where its runs can be watched." />
        </Group>
        <Hint>On this phone only for now: the desktop’s agent settings are kept on the server and changed on a computer.</Hint>
      </Sheet>
    )

  return (
    <Sheet sheetRef={sheetRef} title="Agent" sub={store.project.name} onDismissed={() => steps.reset()} detents={[0.6, 1]}>
      <Group>
        <Row
          icon={Plus}
          title="New chat"
          onPress={() => {
            agent.newChat()
            close()
          }}
        />
        {store.can('editTranslation') ? (
          <Row
            icon={ArrowRight}
            title="Start the next passage"
            sub="Drafts the next chapter that has empty lines, as a card to Apply"
            onPress={() => {
              close()
              agent.ask('Start the next passage', ui.get().chapterId || undefined)
            }}
          />
        ) : (
          <Row icon={ArrowRight} title="Start the next passage" disabledWhy={`Contributors and above. You are ${ROLE_NAME[store.me.role].toLowerCase()}.`} />
        )}
        <Row icon={History} title="Past chats" sub={agent.state.chats.length > 1 ? `${agent.state.chats.length} chats on this phone` : 'Only this one so far'} next onPress={() => steps.go('chats')} />
        <Row
          icon={Copy}
          title="Copy this chat"
          onPress={() => {
            void Clipboard.setStringAsync(agent.msgs.map((m) => `${m.who === 'me' ? 'Me' : 'Agent'}: ${m.text}`).join('\n\n')).then(
              () => notify('Chat copied.'),
              () => notify('Couldn’t reach the phone’s clipboard.'),
            )
            close()
          }}
        />
      </Group>
      <Group label="What it does by itself">
        {lead ? (
          <Row icon={SlidersHorizontal} title="What it does by itself" sub={MODE_NAME[agent.state.mode]} next onPress={() => steps.go('mode')} />
        ) : (
          <Row icon={SlidersHorizontal} title="What it does by itself" sub={MODE_NAME[agent.state.mode]} disabledWhy="Project leads choose this." />
        )}
        <SwitchRow icon={BookOpen} title="Draft as you read" sub="Empty lines get a draft as you scroll" value={store.settings.draftAsYouRead} onChange={(v) => store.updateSettings({ draftAsYouRead: v })} />
      </Group>
      <Group label="Where the AI comes from">
        <Row icon={Sparkles} title="Aquilla AI" sub="The team’s AI provider" disabledWhy={maintainer ? 'Changing the provider, keys and endpoints is done on a computer.' : 'The team’s AI provider is chosen by a Maintainer.'} />
        <Row icon={Gauge} title="Asked this week, on this phone" right={String(askedThisWeek)} />
        <Row icon={Smartphone} title="AI on this phone, offline" disabledWhy="Not on phones: the models are 1 to 4 GB. Offline, questions wait on the phone and are answered when the connection is back." />
      </Group>
    </Sheet>
  )
}
