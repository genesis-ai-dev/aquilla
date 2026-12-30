'use no memo'
// Area 7, the agent, with the laptop's three tabs (Dec 12): Conversation (suggested prompts as text chips while it is
// empty; each step listed while it works; Stop ends it and nothing changes; AI drafts arrive as cards in it with
// Accept, Edit and Reject, as on the laptop), Document (on the computer for now) and Knowledge (the old Memory:
// proposals a project lead accepts or turns down). Opened from a chapter's switcher it is that chapter's Agent view.
// The ⋯ holds chats, the next passage, what it does by itself and where the AI comes from.

import { useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { useApp, useProject, useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { atLeast, ROLE_NAME } from '../../data/server'
import { finding, MODE_LINE, MODE_NAME, type AgentMsg, type AgentMode } from '../../data/agent'
import { lineState, shortRef, titleRef, type Line } from '../../data/types'
import { copyText } from '../../native/phone'
import { Icon } from '../../ui/Icon'
import { BigButton, Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { Field, Header, Page } from '../../ui/frame'
import { Group, GroupLabel, Hint, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { openChoice } from '../../ui/choice'
import { ToastView } from '../common'
import { ChapterTop } from '../chapterTop'
import { showChapter } from '../getin/open'
import { nameOf } from '../comments/Thread'
import { agentFor, useAgent } from './agentState'

type Tab = 'chat' | 'document' | 'memory'

// Which tab is open survives a trip to the editor and back
let lastTab: Tab = 'chat'

function Info({ text }: { text: string }) {
  const p = usePalette()
  const [open, setOpen] = useState(false)
  return (
    <View>
      <Pressable onPress={() => setOpen(!open)} layout={{ padding: 4 }}>
        <Icon name="info" size={19} color={p.quiet} />
      </Pressable>
      {open ? <T t="rowSub" color={p.slate} layout={{ position: 'absolute', top: 30, left: -140, width: 260 }}>{text}</T> : null}
    </View>
  )
}

export function AgentScreen() {
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const store = useProject()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const agent = useAgent(store)
  const inFile = useParams('Agent')?.inFile === true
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

  const drafts = Object.values(store.project.files).flatMap((f) => f.chapterIds.flatMap((c) => store.chapterLines(c).filter((l) => lineState(l) === 'ai')))
  const send = (q?: string) => {
    const body = (q ?? text).trim()
    if (!body) return
    agent.ask(body, ui.chapterId || undefined)
    if (q === undefined) setText('')
    setTab('chat')
  }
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
    <Page>
      {inFile ? (
        <ChapterTop view="agent" right={<RoundButton icon="ellipsis" onPress={() => nav.navigate('AgentMenu')} />} />
      ) : (
        <Header title="Agent" sub={store.project.name} onBack={() => nav.goBack()} right={<RoundButton icon="ellipsis" onPress={() => nav.navigate('AgentMenu')} />} />
      )}
      <View layout={{ paddingHorizontal: 12, paddingBottom: 4 }}>
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { key: 'chat', label: 'Conversation', flex: 1.3 },
            { key: 'document', label: 'Document' },
            { key: 'memory', label: 'Knowledge' },
          ]}
        />
      </View>
      {tab === 'chat' ? (
        <ChatTab starters={starters} drafts={drafts} onAsk={send} />
      ) : tab === 'document' ? (
        <ScrollView layout={{ flex: 1 }}>
          <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 8 }}>
            <Hint icon="file-text">The agent’s working document (its plan and notes for this project) opens on the computer for now.</Hint>
          </ScrollViewContent>
        </ScrollView>
      ) : (
        <MemoryTab />
      )}
      {tab === 'chat' ? (
        <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingTop: 8, paddingBottom: insets.bottom + 12 }}>
          <RoundButton icon="paperclip" onPress={() => uiStore.toast('Attaching a file for the agent is done on a computer for now.')} />
          <View style={{ background: p.paper, cornerRadius: 22 }} layout={{ flex: 1, minWidth: 0, height: 50, paddingHorizontal: 14, justifyContent: 'center' }}>
            <Field value={text} onChange={setText} placeholder={agent.working ? 'It answers this next' : offline ? 'Asks when you’re back online' : 'Ask the agent'} layout={{ height: 46 }} />
          </View>
          {agent.working && !text.trim() ? (
            <Pressable onPress={() => agent.stop()} style={{ background: p.ink, cornerRadius: 22 }} layout={{ height: 50, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name="square" size={16} color={p.paper} />
              <T t="buttonSmall" color={p.paper}>Stop</T>
            </Pressable>
          ) : (
            <Pressable onPress={() => send()} style={{ background: p.blue, cornerRadius: 22, opacity: text.trim() ? 1 : 0.6 }} layout={{ width: 50, height: 50, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="send" size={20} color={p.onBlue} />
            </Pressable>
          )}
        </View>
      ) : null}
      <ToastView ui={ui} uiStore={uiStore} />
      {void session}
    </Page>
  )
}

function ChatTab({ starters, drafts, onAsk }: { starters: string[]; drafts: Line[]; onAsk: (q: string) => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const store = useProject()
  const agent = useAgent(store)
  const [steps, setSteps] = useState<Record<string, boolean>>({})
  const msgs = agent.msgs
  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 24 }}>
        {msgs.length === 0 ? (
          <View layout={{ paddingHorizontal: 8 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 18 }}>
              <Icon name="sparkles" size={28} color={p.violet} />
              <T t="agentTitle" color={p.ink} layout={{ flex: 1 }}>{`Ask about ${store.project.name}`}</T>
            </View>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8, marginBottom: 16 }}>
              <T t="listSub" color={p.quiet}>It suggests; you decide.</T>
              <Info text="The agent reads the project and suggests. Nothing changes until someone taps Apply, it never writes over a person’s words, and anything it does can be undone." />
            </View>
            {/* Suggested prompts, as plain text chips, only while the conversation is empty */}
            <View layout={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {starters.map((s) => (
                <Pressable key={s} onPress={() => onAsk(s)} pressedScale={0.97} style={{ background: p.paper, borderColor: p.line, cornerRadius: 12 }} layout={{ borderWidth: 1, paddingVertical: 8, paddingHorizontal: 12, maxWidth: '100%' }}>
                  <T t="body" color={p.ink}>{s}</T>
                </Pressable>
              ))}
            </View>
          </View>
        ) : null}
        {msgs.map((m) => (
          <View key={m.id} layout={{ marginBottom: 12 }}>
            {m.who === 'me' ? (
              <View layout={{ alignItems: 'flex-end' }}>
                <View style={{ background: p.blue, cornerRadius: 22 }} layout={{ maxWidth: '86%', paddingVertical: 11, paddingHorizontal: 15 }}>
                  <T t="body" color={p.onBlue}>{m.text}</T>
                </View>
                {m.waiting ? (
                  <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center', marginTop: 6 }}>
                    <Icon name="clock" size={15} color={p.amber} />
                    <T t="rowSub" color={p.amber}>{store.status.kind === 'offline' ? 'Waits on this phone; asked when you’re back online' : 'Waits its turn'}</T>
                  </View>
                ) : null}
              </View>
            ) : (
              <AgentReply m={m} isTraceOpen={!!steps[m.id]} onTrace={() => setSteps({ ...steps, [m.id]: !steps[m.id] })} onAsk={onAsk} />
            )}
          </View>
        ))}
        {agent.working ? (
          <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ alignSelf: 'flex-start', maxWidth: '86%', paddingVertical: 12, paddingHorizontal: 15, gap: 6 }}>
            <T t="bodyStrong" color={p.violet}>Working…</T>
            {agent.working.map((s, i) => (
              <View key={s} layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Icon name={i < agent.working!.length - 1 ? 'check' : 'circle-dot'} size={14} color={p.quiet} />
                <T t="rowSub" color={p.quiet}>{s}</T>
              </View>
            ))}
          </View>
        ) : null}
        {drafts.length > 0 ? <DraftCards drafts={drafts} /> : null}
      </ScrollViewContent>
    </ScrollView>
  )
}

function AgentReply({ m, isTraceOpen, onTrace, onAsk }: { m: AgentMsg; isTraceOpen: boolean; onTrace: () => void; onAsk: (q: string) => void }) {
  const p = usePalette()
  const shadows = useShadows()
  const store = useProject()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const agent = agentFor(store)
  const card = m.card
  const open = (lineId: string) => {
    const line = store.line(lineId)
    if (!line) return
    const ch = store.chapter(line.chapterId)
    showChapter(session, ui, store, ch.fileId, ch.id, lineId)
    nav.navigate('Work')
  }
  const say = (r: string | undefined, ok: string) => ui.toast(r ?? ok)
  const ids = card?.kind === 'drafts' ? card.lineIds : card?.kind === 'changes' ? card.changes.map((c) => c.lineId) : []
  const blocked = card?.kind === 'drafts' ? store.draftBlocked : undefined
  const title = !card || card.kind === 'wording' ? '' : card.state === 'applied' ? (card.kind === 'drafts' ? card.title.replace(/^Add/, 'Added') : `Applied: ${card.title}`) : card.state === 'discarded' ? `${card.title}: discarded` : card.title
  return (
    <View>
      <View style={{ background: p.paper, cornerRadius: 22, boxShadow: shadows.card }} layout={{ alignSelf: 'flex-start', maxWidth: '86%', paddingVertical: 11, paddingHorizontal: 15 }}>
        <T t="body" color={m.stopped ? p.quiet : p.ink}>{m.text}</T>
      </View>
      {m.steps?.length ? (
        <Pressable onPress={onTrace} layout={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 44, marginLeft: 4 }}>
          <Icon name={isTraceOpen ? 'chevron-down' : 'chevron-right'} size={16} color={p.blue} />
          <T t="rowRightStrong" color={p.blue}>{`What it did (${m.steps.length} step${m.steps.length === 1 ? '' : 's'})`}</T>
        </Pressable>
      ) : null}
      {isTraceOpen && m.steps ? (
        <View layout={{ marginLeft: 8, gap: 4, marginBottom: 6 }}>
          {m.steps.map((s) => (
            <View key={s} layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
              <Icon name="check" size={14} color={p.quiet} />
              <T t="rowSub" color={p.quiet} layout={{ flex: 1 }}>{s}</T>
            </View>
          ))}
        </View>
      ) : null}
      {card ? (
        <View style={{ background: p.paper, cornerRadius: 20, boxShadow: shadows.card }} layout={{ marginTop: 8, overflow: 'hidden' }}>
          {card.kind === 'drafts' || card.kind === 'changes' ? (
            <>
              <View layout={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingTop: 12, paddingHorizontal: 14, paddingBottom: 6 }}>
                <Icon name="file-text" size={22} color={p.violet} />
                <View layout={{ flex: 1, minWidth: 0 }}>
                  <T t="listTitle" color={p.ink}>{title}</T>
                  <T t="rowSub" color={p.quiet} layout={{ marginTop: 3 }}>{card.refs}</T>
                  {card.kind === 'changes' && card.notOnPhone > 0 ? <T t="rowSub" color={p.amber} layout={{ marginTop: 6 }}>{`${card.notOnPhone} more change${card.notOnPhone === 1 ? '' : 's'} can only be applied on a computer.`}</T> : null}
                  {card.state === 'open' ? <T t="rowSub" color={p.blue} layout={{ marginTop: 6 }}>{`Suggested ${new Date(card.at).toDateString() === new Date().toDateString() ? 'today' : 'earlier'} · open 7 days`}</T> : null}
                  {card.state === 'open' && blocked ? <T t="rowSub" color={p.amber} layout={{ marginTop: 6 }}>{blocked}</T> : null}
                </View>
              </View>
              {card.state === 'open' ? (
                <View layout={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 }}>
                  <BigButton label="Read them" small isDisabled={!ids.length} onPress={() => ids[0] && open(ids[0])} />
                  <BigButton label="Discard" small onPress={() => agent.discard(m.id)} />
                  <BigButton label="Apply" icon="check" tone="primary" small isDisabled={!!blocked || (card.kind === 'changes' && !card.changes.length)} onPress={() => say(agent.apply(m.id), card.kind === 'changes' && !card.changes.some((c) => c.ai) ? 'Applied. A person still validates each line.' : 'Applied. Each draft needs a person to check it.')} />
                </View>
              ) : card.state === 'applied' ? (
                <View layout={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12 }}>
                  <BigButton label="Undo" icon="rotate-ccw" small onPress={() => say(agent.undo(m.id), 'Undone.')} />
                  <BigButton label="See them" small onPress={() => ids[0] && open(ids[0])} />
                </View>
              ) : null}
            </>
          ) : (
            <WordingCard msgId={m.id} />
          )}
        </View>
      ) : null}
      {m.follow?.length ? (
        <View style={{ background: p.paper, cornerRadius: 20, boxShadow: shadows.card }} layout={{ marginTop: 8, overflow: 'hidden' }}>
          {m.follow.map((f, i) => (
            <Pressable key={f} onPress={() => onAsk(f)} layout={{ minHeight: 52, paddingVertical: 8, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              {i ? <View style={{ background: p.line }} layout={{ position: 'absolute', top: 0, left: 50, right: 0, height: 1 }} /> : null}
              <Icon name="arrow-right" size={20} color={p.violet} />
              <T t="row" color={p.ink} layout={{ flex: 1 }}>{f}</T>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  )
}

/** Another wording for a person's line: their words as they are, first; the agent's below, each with Use this. */
function WordingCard({ msgId }: { msgId: string }) {
  const p = usePalette()
  const store = useProject()
  const { ui } = useApp()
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
    <View layout={{ paddingTop: 12, paddingHorizontal: 14, paddingBottom: 12, gap: 8 }}>
      <T t="listTitle" color={p.ink}>{`${shortRef(ch, line)}: other wordings`}</T>
      <View style={{ background: p.wash, cornerRadius: 14 }} layout={{ padding: 12 }}>
        <T t="small" color={p.quiet}>{`${who}’s words, as they are`}</T>
        <T t="lineTarget" color={p.ink} layout={{ marginTop: 4 }}>{card.current}</T>
      </View>
      {changed ? (
        <View layout={{ gap: 6 }}>
          <T t="rowSub" color={p.amber}>The line changed since this was suggested.</T>
          <BigButton label="Refresh" icon="refresh-cw" small onPress={() => agent.refresh(msgId)} layout={{ flex: 0 }} />
        </View>
      ) : card.state === 'open' ? (
        <>
          <BigButton label={`Keep ${who}’s words`} tone="primary" small onPress={() => agent.discard(msgId)} layout={{ flex: 0 }} />
          {card.options.map((o, i) => (
            <View key={i} style={{ borderColor: p.line, cornerRadius: 14 }} layout={{ borderWidth: 1, padding: 12, gap: 8 }}>
              <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Icon name="sparkles" size={15} color={p.violet} />
                <T t="small" color={p.violet}>The agent’s suggestion</T>
              </View>
              <T t="lineTarget" color={p.ink}>{o}</T>
              <BigButton label="Use the suggestion" small onPress={() => ui.toast(agent.apply(msgId, i) ?? 'Used. It is an AI draft on the line now, for someone to check.')} layout={{ flex: 0 }} />
            </View>
          ))}
        </>
      ) : card.state === 'applied' ? (
        <View layout={{ flexDirection: 'row', gap: 8 }}>
          <T t="rowSub" color={p.quiet} layout={{ flex: 1 }}>The suggestion is on the line now.</T>
          <BigButton label="Undo" icon="rotate-ccw" small onPress={() => ui.toast(agent.undo(msgId) ?? 'Undone.')} layout={{ flex: 0, paddingHorizontal: 16 }} />
        </View>
      ) : (
        <T t="rowSub" color={p.quiet}>{`Kept ${who}’s words.`}</T>
      )}
    </View>
  )
}

/**
 * The AI drafts waiting for a person, as cards in the conversation (the laptop's proposal cards): the line, the
 * draft, what the phone found, then Accept (keeps it; it still needs validating), Edit and Reject. The first few show;
 * the rest open with "Show more".
 */
function DraftCards({ drafts }: { drafts: Line[] }) {
  const p = usePalette()
  const shadows = useShadows()
  const store = useProject()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const [shown, setShown] = useState(5)
  const clean = drafts.filter((l) => !finding(l))
  const accept = (ids: string[]) => {
    const r = store.keepDrafts(ids)
    if (!r.ok) return ui.toast(r.reason)
    ui.toast(`Accepted ${r.count === 1 ? 'it' : `${r.count} drafts`}. ${r.count === 1 ? 'It' : 'Each'} still needs validating.`, { label: 'Undo', run: () => store.undo() })
  }
  const edit = (l: Line) => {
    const ch = store.chapter(l.chapterId)
    showChapter(session, ui, store, ch.fileId, ch.id, l.id)
    // Back to the chapter's Text view if it is below (opened from the switcher), else open it, then the line
    if (nav.getState().routes.some((r) => r.name === 'Work')) nav.popTo('Work')
    else nav.navigate('Work')
    nav.navigate('Editor', { lineId: l.id })
  }
  return (
    <View layout={{ gap: 10, marginTop: 4 }}>
      <View style={{ background: p.paper, cornerRadius: 20, boxShadow: shadows.card }} layout={{ alignSelf: 'flex-start', maxWidth: '86%', paddingVertical: 11, paddingHorizontal: 15 }}>
        <T t="body" color={p.ink}>{`${drafts.length} AI draft${drafts.length === 1 ? ' is' : 's are'} waiting. Check each one before it goes in.`}</T>
      </View>
      {drafts.slice(0, shown).map((l) => {
        const f = finding(l)
        const ch = store.chapter(l.chapterId)
        return (
          <View key={l.id} style={{ background: p.paper, cornerRadius: 18, boxShadow: shadows.card }} layout={{ padding: 14, gap: 6 }}>
            <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Icon name="sparkles" size={15} color={p.violet} />
              <T t="metaStrong" color={p.violet} numberOfLines={1} layout={{ flex: 1 }}>{`Draft · ${titleRef(ch, l)}`}</T>
            </View>
            <T t="rowSub" color={p.slate} numberOfLines={2}>{l.source}</T>
            <T t="body" color={p.ink}>{l.target}</T>
            {f ? (
              <View layout={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Icon name="circle-alert" size={15} color={p.amber} />
                <T t="rowSub" color={p.amber} layout={{ flex: 1 }}>{f}</T>
              </View>
            ) : null}
            <View layout={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
              <Pressable onPress={() => accept([l.id])} style={{ background: p.blue, cornerRadius: 12 }} layout={{ height: 40, paddingHorizontal: 16, justifyContent: 'center' }}>
                <T t="buttonSmall" color={p.onBlue}>Accept</T>
              </Pressable>
              <Pressable onPress={() => edit(l)} style={{ background: p.chip, cornerRadius: 12 }} layout={{ height: 40, paddingHorizontal: 16, justifyContent: 'center' }}>
                <T t="buttonSmall" color={p.ink}>Edit</T>
              </Pressable>
              <Pressable
                onPress={() => {
                  const r = store.throwAwayDraft(l.id)
                  ui.toast(r.ok ? 'Rejected.' : r.reason, r.ok ? { label: 'Undo', run: () => store.undo() } : undefined)
                }}
                style={{ background: p.chip, cornerRadius: 12 }}
                layout={{ height: 40, paddingHorizontal: 16, justifyContent: 'center' }}
              >
                <T t="buttonSmall" color={p.ink}>Reject</T>
              </Pressable>
            </View>
          </View>
        )
      })}
      <View layout={{ flexDirection: 'row', gap: 16, paddingHorizontal: 6, flexWrap: 'wrap' }}>
        {drafts.length > shown ? (
          <Pressable onPress={() => setShown(shown + 10)} layout={{ height: 44, justifyContent: 'center' }}>
            <T t="rowRightStrong" color={p.blue}>{`Show more (${drafts.length - shown})`}</T>
          </Pressable>
        ) : null}
        {clean.length > 1 ? (
          <Pressable onPress={() => accept(clean.map((l) => l.id))} layout={{ height: 44, justifyContent: 'center' }}>
            <T t="rowRightStrong" color={p.blue}>{clean.length === drafts.length ? `Accept all ${clean.length}` : `Accept the ${clean.length} with no problems`}</T>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
}

function MemoryTab() {
  const p = usePalette()
  const store = useProject()
  const { ui } = useApp()
  const agent = useAgent(store)
  const [note, setNote] = useState('')
  const lead = atLeast(store.me.role, 'project_lead')
  const proposed = agent.state.memory.filter((m) => !m.accepted)
  const kept = agent.state.memory.filter((m) => m.accepted)
  const why = 'Project leads decide what the agent remembers.'
  // Real servers: the project's agent memory, read when the tab opens (the last copy shows offline)
  useEffect(() => {
    void agent.loadMemory()
  }, [agent])
  const tell = (p: Promise<string | undefined>, ok?: string) => void p.then((err) => (err ? ui.toast(err) : ok ? ui.toast(ok) : undefined))
  return (
    <ScrollView layout={{ flex: 1 }}>
      <ScrollViewContent layout={{ paddingTop: 4, paddingBottom: 120 }}>
        <Hint icon="brain">What the agent has learned about this project. It reads these before every answer.</Hint>
        {agent.memoryError ? <Hint icon="cloud-off">{agent.memoryError}</Hint> : null}
        {proposed.length ? <GroupLabel>Proposed by the agent</GroupLabel> : null}
        {proposed.map((m) => (
          <View key={m.id} style={{ background: p.paper, cornerRadius: 20 }} layout={{ marginHorizontal: 14, marginBottom: 8, padding: 14, gap: 8 }}>
            <T t="body" color={p.ink}>{m.text}</T>
            {lead ? (
              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <BigButton label="Turn down" small onPress={() => {
                  const before = agent.state.memory.map((x) => ({ ...x }))
                  void agent.remember(m.id, false).then((err) => {
                    if (err) return ui.toast(err)
                    ui.toast('Proposal turned down.', agent.canUndoMemory ? { label: 'Undo', run: () => agent.restoreMemory(before) } : undefined)
                  })
                }} />
                <BigButton label="Remember it" tone="primary" small onPress={() => tell(agent.remember(m.id, true), 'Remembered. The agent reads it before every answer.')} />
              </View>
            ) : (
              <T t="rowSub" color={p.quiet}>{why}</T>
            )}
          </View>
        ))}
        <GroupLabel>Remembered</GroupLabel>
        <Group>
          {kept.length === 0 ? <Row label="Nothing yet" sub="Notes people add, and proposals a lead accepts, show here." /> : null}
          {kept.map((m) => (
            <Row key={m.id} icon={m.by === 'agent' ? 'sparkles' : 'user'} label={m.text} sub={m.by === 'agent' ? 'Learned by the agent; accepted by a lead' : `A person’s note (${nameOf(store, m.by)}): the agent can’t change it`} />
          ))}
        </Group>
        {lead ? (
          <View layout={{ flexDirection: 'row', gap: 8, marginHorizontal: 14, marginTop: 10, alignItems: 'center' }}>
            <View style={{ background: p.paper, borderColor: p.line, cornerRadius: 16 }} layout={{ flex: 1, minWidth: 0, minHeight: 50, borderWidth: 1, paddingHorizontal: 14, justifyContent: 'center' }}>
              <Field value={note} onChange={setNote} placeholder="Add a note for the agent" layout={{ minHeight: 46 }} />
            </View>
            <BigButton label="Add" tone="primary" small isDisabled={!note.trim()} onPress={() => { tell(agent.addNote(note.trim(), store.me.id)); setNote('') }} layout={{ flex: 0, paddingHorizontal: 18 }} />
          </View>
        ) : (
          <Hint>{why}</Hint>
        )}
      </ScrollViewContent>
    </ScrollView>
  )
}

/** The agent's ⋯: chats, the next passage, what it does by itself, Draft as you read, where the AI comes from. */
export function AgentMenuSheet() {
  const store = useProject()
  const { ui } = useApp()
  const nav = useNav()
  const agent = useAgent(store)
  const lead = atLeast(store.me.role, 'project_lead')
  const maintainer = atLeast(store.me.role, 'maintainer')
  const askedThisWeek = agent.state.chats.flatMap((c) => c.msgs).filter((m) => m.who === 'me' && m.at > Date.now() - 7 * 86_400_000).length
  return (
    <SheetScreen title="Agent" sub={store.project.name} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="plus" label="New chat" onPress={() => { agent.newChat(); nav.goBack() }} />
        {store.can('editTranslation') ? (
          <Row icon="arrow-right" label="Start the next passage" sub="Drafts the next chapter that has empty lines, as a card to Apply" onPress={() => { nav.goBack(); agent.ask('Start the next passage', ui.get().chapterId || undefined) }} />
        ) : (
          <Row icon="arrow-right" label="Start the next passage" disabledWhy={`Contributors and above. You are ${ROLE_NAME[store.me.role].toLowerCase()}.`} />
        )}
        <Row icon="history" label="Past chats" sub={agent.state.chats.length > 1 ? `${agent.state.chats.length} chats on this phone` : 'Only this one so far'} rightIcon="chevron-right" onPress={() => openChoice(nav, { title: 'Past chats', value: agent.state.current, options: agent.state.chats.map((c) => ({ key: c.id, label: c.title, sub: `${c.msgs.length} message${c.msgs.length === 1 ? '' : 's'} · ${new Date(c.at).toDateString().slice(4, 10)}` })) }, (id) => agent.openChat(id))} />
        <Row icon="copy" label="Copy this chat" onPress={() => {
          copyText(agent.msgs.map((m) => `${m.who === 'me' ? 'Me' : 'Agent'}: ${m.text}`).join('\n\n'))
          nav.goBack()
          ui.toast('Chat copied.')
        }} />
      </Group>
      <GroupLabel>What it does by itself</GroupLabel>
      <Group>
        {lead ? (
          <Row icon="sliders-horizontal" label="What it does by itself" sub={MODE_NAME[agent.state.mode]} rightIcon="chevron-right" onPress={() => openChoice(nav, {
            title: 'What it does by itself',
            value: agent.state.mode,
            options: [
              ...(Object.keys(MODE_NAME) as AgentMode[]).map((k) => ({ key: k, label: MODE_NAME[k], sub: MODE_LINE[k] })),
              { key: 'autopilot', label: 'Autopilot', sub: 'Drafts and checks on its own', disabledWhy: 'Autopilot is set on a computer, where its runs can be watched.' },
            ],
            hint: 'On this phone only for now: the desktop’s agent settings are kept on the server and changed on a computer.',
          }, (k) => agent.setMode(k as AgentMode))} />
        ) : (
          <Row icon="sliders-horizontal" label="What it does by itself" sub={MODE_NAME[agent.state.mode]} disabledWhy="Project leads choose this." />
        )}
        <SwitchRow icon="book-open" label="Draft as you read" sub="Empty lines get a draft as you scroll" value={store.settings.draftAsYouRead} onChange={(v) => store.updateSettings({ draftAsYouRead: v })} info="Pauses offline and on servers where drafting from the phone isn’t available yet." />
      </Group>
      <GroupLabel>Where the AI comes from</GroupLabel>
      <Group>
        <Row icon="sparkles" label="Aquilla AI" sub="The team’s AI provider" disabledWhy={maintainer ? 'Changing the provider, keys and endpoints is done on a computer.' : 'The team’s AI provider is chosen by a Maintainer.'} />
        <Row icon="gauge" label="Asked this week, on this phone" right={String(askedThisWeek)} />
        <Row icon="smartphone" label="AI on this phone, offline" disabledWhy="Not on phones: the models are 1 to 4 GB. Offline, questions wait on the phone and are answered when the connection is back." />
      </Group>
    </SheetScreen>
  )
}
