'use no memo'
// Autopilot, as the website's Project settings → Experimental switch, the agent's autonomy dial (AgentModeControl) and
// the project overview's Autopilot panel (ProjectAutopilotPanel), on one phone page:
//   - Autopilot in this project: the autopilotEnabled switch (Project leads and up; the server allows them this key).
//   - What it does by itself: the website's five presets over the stored agentMode (Maintainers and up). A combination
//     set elsewhere shows as Custom and is never overwritten unless a person picks a preset.
//   - Runs: Start (the whole project, the default language), what each file's run is doing, read again every 4 s while
//     one works, and Pause, Resume or Stop for each. Start and Stop sit in the footer, in thumb reach.
// Nothing here writes a person's words: Autopilot's drafts wait as proposals for a person to accept.

import { Stack, useLocalSearchParams } from 'expo-router'
import { Button } from 'heroui-native'
import { Bot, CirclePause, CirclePlay, CircleStop, FileText, Power } from 'lucide-react-native'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../components/Icon'
import { Group, Hint, Row, SwitchRow } from '../../components/rows'
import { RadioCard, SettingsPage, useChoice, useMyRole } from '../../components/settings/parts'
import { notify } from '../../components/toast'
import { newestOnly } from '../../data/poll'
import { autopilotBusy, autopilotWords, type AutopilotFile, type AutopilotOverview } from '../../data/agentApi'
import { AGENT_PRESETS, agentModeOf, presetOf, type PresetId } from '../../data/agentSettings'
import { atLeast, ROLE_NAME, ServerError } from '../../data/server'
import { useAdmin, useSession } from '../../state/app'

const STATUS: Record<string, string> = {
  running: 'Working',
  queued: 'Waiting its turn',
  starting: 'Starting',
  pausing: 'Pausing',
  paused: 'Paused',
  done: 'Done',
  completed: 'Done',
  failed: 'Stopped with a problem',
  terminated: 'Stopped',
  parked: 'Waiting for a person',
}

export default function AutopilotPage() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>()
  const session = useSession()
  const admin = useAdmin()
  const choice = useChoice()
  const mine = useMyRole(projectId)
  const project = session.projectById(projectId)
  const names = Object.fromEntries((session.project?.project.id === projectId ? Object.values(session.project.project.files) : []).map((f) => [f.id, f.book]))
  const backend = useRef(session.server.agentFor?.(projectId)).current
  const [overview, setOverview] = useState<AutopilotOverview | undefined | 'none'>(undefined)
  const [problem, setProblem] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void admin.load(projectId)
  }, [admin, projectId])

  const enabled = admin.setting<boolean>(projectId, 'autopilotEnabled', false) === true
  const mode = agentModeOf({ agentMode: admin.setting(projectId, 'agentMode', undefined) })
  const preset = presetOf(mode)
  const leadWhy = atLeast(mine, 'project_lead') ? undefined : `Project leads and up turn Autopilot on or off. You are ${ROLE_NAME[mine].toLowerCase()} here.`
  const modeWhy = atLeast(mine, 'maintainer') ? undefined : `Maintainers and Owners choose what the agent does by itself. You are ${ROLE_NAME[mine].toLowerCase()} here.`
  const startWhy = !backend ? 'Autopilot runs on a real server; the sample has none.' : !atLeast(mine, 'contributor') ? 'Contributors and up start Autopilot.' : !session.canReach ? 'Starting Autopilot needs a connection.' : undefined

  // The overview: now, then every 4 s while a file is working (the website's rhythm)
  // One read at a time from the timer, and only the newest answer shows (data/poll.ts)
  const reader = useRef(
    newestOnly(
      () => backend!.autopilot!(),
      (o) => {
        setOverview(o ?? 'none')
        setProblem(undefined)
      },
      (e) => setProblem(e instanceof ServerError ? e.message : 'Autopilot couldn’t be reached.'),
    ),
  ).current
  const read = async (o: { timed?: boolean } = {}) => {
    if (!backend?.autopilot || !session.canReach) return
    await reader(o)
  }
  useEffect(() => {
    if (enabled) void read()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, session.canReach])
  const working = overview !== 'none' && autopilotBusy(overview)
  useEffect(() => {
    if (!working) return
    const t = setInterval(() => void read({ timed: true }), 4000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [working])

  const setSetting = (key: string, value: unknown, said: string) => {
    const undo = admin.changeSetting(projectId, key, value)
    notify(session.canReach ? said : `${said} It’s sent when you’re back online.`, { label: 'Undo', run: undo })
  }
  const start = async () => {
    if (startWhy) return notify(startWhy)
    setBusy(true)
    try {
      const r = await backend!.startAutopilot!()
      notify(r.started.length ? `Autopilot started on ${r.started.length} file${r.started.length === 1 ? '' : 's'}.` : r.skipped.length ? 'Nothing to start: every file is done or already running.' : 'Nothing to start.')
      await read()
    } catch (e) {
      notify(e instanceof ServerError ? e.message : 'Autopilot couldn’t be started.')
    } finally {
      setBusy(false)
    }
  }
  const control = async (f: AutopilotFile, action: 'pause' | 'resume' | 'terminate') => {
    if (!session.canReach) return notify('This needs a connection.')
    try {
      await backend!.controlRun!(f.runId, action)
      notify(action === 'pause' ? 'Pausing after the passage it’s on.' : action === 'resume' ? 'Carrying on.' : 'Stopped. Drafts it made stay for a person to check.')
      await read()
    } catch (e) {
      notify(e instanceof ServerError ? e.message : 'That didn’t work. Try again.')
    }
  }
  const fileMenu = (f: AutopilotFile) => {
    if (!atLeast(mine, 'contributor')) return notify('Contributors and up pause or stop Autopilot.')
    const paused = f.status === 'paused'
    choice.open(
      {
        title: names[f.fileId] ?? 'This file',
        sub: STATUS[f.status] ?? f.status,
        options: [paused ? { key: 'resume', label: 'Resume', sub: 'Carry on from where it paused' } : { key: 'pause', label: 'Pause', sub: 'After the passage it’s on' }, { key: 'terminate', label: 'Stop this run', sub: 'Drafts it made stay for a person to check' }],
      },
      (k) => void control(f, k as 'pause' | 'resume' | 'terminate'),
    )
  }
  const running = overview && overview !== 'none' ? overview.files.filter((f) => /^(running|queued|starting|pausing|paused)$/.test(f.status)) : []

  return (
    <SettingsPage
      footer={
        enabled && overview !== 'none' ? (
          <Button className="flex-1" isDisabled={busy} onPress={() => void start()}>
            <Icon icon={CirclePlay} tone="accent-foreground" />
            <Button.Label>{busy ? 'Starting…' : working ? 'Start more files' : 'Start Autopilot'}</Button.Label>
          </Button>
        ) : undefined
      }
    >
      <Stack.Screen options={{ headerShown: true, title: 'Autopilot' }} />
      <Group>
        <SwitchRow icon={Power} title="Autopilot in this project" sub={project?.name ?? session.project?.project.name} disabledWhy={leadWhy} value={enabled} onChange={(v) => setSetting('autopilotEnabled', v, v ? 'Autopilot is on for this project.' : 'Autopilot is off for this project.')} />
      </Group>
      <Hint>It drafts and checks passages by itself. Its drafts wait for a person to accept; it never writes over anyone’s words.</Hint>

      <Group label="What the agent does by itself">
        <RadioCard<PresetId | 'custom'>
          value={preset}
          options={[
            ...AGENT_PRESETS.map((p) => ({ key: p.id as PresetId | 'custom', label: p.name, sub: p.line, disabledWhy: modeWhy })),
            ...(preset === 'custom' ? [{ key: 'custom' as const, label: 'Custom', sub: 'Set on a computer; pick one above to replace it', disabledWhy: modeWhy }] : []),
          ]}
          onChange={(k) => {
            const p = AGENT_PRESETS.find((x) => x.id === k)
            if (p) setSetting('agentMode', p.mode, `The agent: ${p.name}.`)
          }}
        />
      </Group>

      {enabled ? (
        <Group label="Runs">
          {overview === 'none' ? (
            <Row icon={Bot} title="Not on this server yet" sub="This server doesn’t run Autopilot" />
          ) : (
            <>
              <Row icon={Bot} title={overview ? autopilotWords(overview) : session.canReach ? 'Reading…' : 'Shows when you’re back online'} sub={working ? 'Updates every few seconds' : undefined} />
              {running.map((f) => (
                <Row
                  key={f.runId}
                  icon={f.status === 'paused' ? CirclePause : f.status === 'running' ? CirclePlay : FileText}
                  title={names[f.fileId] ?? 'A file'}
                  sub={`${STATUS[f.status] ?? f.status} · ${f.doneSpans} of ${f.totalSpans}${f.currentSpanLabel ? ` · ${f.currentSpanLabel}` : ''}`}
                  next
                  onPress={() => fileMenu(f)}
                />
              ))}
              {running.length > 1 && atLeast(mine, 'contributor') ? (
                <Row
                  icon={CircleStop}
                  tone="danger"
                  title="Stop every run"
                  onPress={() => {
                    for (const f of running) void control(f, 'terminate')
                  }}
                />
              ) : null}
            </>
          )}
        </Group>
      ) : null}
      {problem ? <Hint>{problem}</Hint> : null}
      {startWhy && enabled ? <Hint>{startWhy}</Hint> : null}
      {choice.sheet}
    </SettingsPage>
  )
}
