'use no memo'
// Project settings: one page in groups (General, Languages, Who can do what, Validation, AI, Linked to, Project: the
// manager, the deadline on a date row (q303, q305), Archive) with
// a search. Meeting Dec 14: no blue section links at the top, one short line per setting, no info buttons. Changes
// save as they're made: on the phone first, with Undo, then one versioned write (Maintainers and up). Anyone else sees
// every setting greyed with why. Set-ups done only on a computer show "Computer". Members are a row in General.

import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { ALargeSmall, Archive, AudioLines, BadgeCheck, BookMarked, BookOpen, Calendar, ChartColumn, FileUp, FlaskConical, GitBranch, Languages, LayoutGrid, Link2, MessageSquare, Mic, Pencil, Quote, Scissors, ShieldCheck, Smartphone, Sparkles, User, Users } from 'lucide-react-native'
import { useEffect, useState, type ReactElement } from 'react'
import { Group, Hint, Row, SwitchRow } from '../../../components/rows'
import { DateRow, monthsFromNow, useDatePick } from '../../../components/settings/DatePick'
import { dayOf, displayName, DropdownRow, SearchBox, SettingsPage, Stepper, useChoice, useMyRole, useTextEdit } from '../../../components/settings/parts'
import { usePeoplePick } from '../../../components/settings/PeoplePick'
import { notify } from '../../../components/toast'
import { agentModeOf, draftingOf, draftingWords, presetName } from '../../../data/agentSettings'
import { atLeast, ROLE_LINE, ROLE_NAME, ROLE_ORDER } from '../../../data/server'
import type { Role } from '../../../data/types'
import { useAdmin, useSession } from '../../../state/app'
import { addLane, changeLane, DELIVERS, grantCandidates, lanes as readLanes, linkableLanes, linkSource, sourceLink, unlinkSource, type Delivers, type Lane } from '../../../data/projectSetup'

const levelOf = (r: Role) => (ROLE_ORDER.indexOf(r) + 1) * 100
const roleAtLevel = (n: unknown, fallback: Role): Role => (typeof n === 'number' && n >= 100 ? (ROLE_ORDER[Math.min(ROLE_ORDER.length, Math.floor(n / 100)) - 1] ?? fallback) : fallback)

export default function ProjectSettings() {
  const { projectId } = useLocalSearchParams<{ projectId: string }>()
  const session = useSession()
  const admin = useAdmin()
  const router = useRouter()
  const choice = useChoice()
  const edit = useTextEdit()
  const people = usePeoplePick()
  const datePick = useDatePick('Deadline')
  const [q, setQ] = useState('')
  const mine = useMyRole(projectId)
  const canWrite = atLeast(mine, 'maintainer')
  const x = admin.project(projectId)
  const project = session.projectById(projectId)
  const name = x.name ?? project?.name ?? session.project?.project.name ?? ''
  useEffect(() => {
    void admin.load(projectId)
  }, [admin, projectId])
  // Languages and the source link come straight from the server (each change needs a connection)
  const [langs, setLangs] = useState<Lane[] | undefined>(undefined)
  const [linked, setLinked] = useState<string | null | undefined>(undefined)
  const reread = () => {
    if (!session.canReach) return
    void readLanes(session.server, projectId).then(setLangs, () => undefined)
    void sourceLink(session.server, projectId).then(setLinked, () => undefined)
  }
  useEffect(reread, [session.server, projectId, session.canReach])

  const locked = canWrite ? undefined : `Maintainers and Owners change settings. You are ${ROLE_NAME[mine].toLowerCase()} here.`
  const get = <T,>(key: string, fallback: T) => admin.setting<T>(projectId, key, fallback)
  const set = (key: string, value: unknown, said: string) => {
    if (locked) return notify(locked)
    const undo = admin.changeSetting(projectId, key, value)
    notify(session.canReach ? said : `${said} It’s sent when you’re back online.`, { label: 'Undo', run: undo })
  }
  const pickRole = (title: string, value: Role, options: Role[], onPick: (r: Role) => void) =>
    choice.open({ title, value, options: options.map((r) => ({ key: r, label: ROLE_NAME[r], sub: ROLE_LINE[r] })) }, (k) => onPick(k as Role))
  const computer = (why: string) => ({ right: 'Computer', disabledWhy: why })
  const archive = () =>
    choice.open({ title: `Archive ${name}?`, sub: 'It leaves everyone’s Home and turns read-only; a Maintainer can restore it', options: [{ key: 'keep', label: 'Keep it' }, { key: 'archive', label: 'Archive it' }] }, async (k) => {
      if (k !== 'archive') return
      if (!session.canReach) return notify('Archiving needs a connection; nothing was changed.')
      try {
        await session.server.manage.archiveProject(projectId)
        await session.refresh()
        router.dismissTo('/')
        notify(`${name} is archived. Restore it from Home → Show and sort.`)
      } catch (e) {
        notify(e instanceof Error ? e.message : 'It wasn’t archived.')
      }
    })
  const leadWhy = atLeast(mine, 'project_lead') ? undefined : `Project leads and up change this. You are ${ROLE_NAME[mine].toLowerCase()} here.`
  const online = (what: string) => (session.canReach ? undefined : `${what} needs a connection.`)
  const run = async (job: () => Promise<void>, said: string) => {
    try {
      await job()
      notify(said)
    } catch (e) {
      notify(e instanceof Error ? e.message : 'It didn’t save.')
    }
    reread()
  }
  const editLane = (lane: Lane) =>
    edit.open({ title: lane.role === 'source' ? 'Source language' : 'Translation language', sub: 'Files and people stay as they are', value: lane.language, label: 'Language' }, (t) => {
      if (t && t !== lane.language) void run(() => changeLane(session.server, projectId, lane, t), `${t} now.`)
    })
  // As the website's Languages form: the language, what it delivers, then who else gets it (people and teams on the
  // other languages, none ticked: only Maintainers and up see it)
  const newLane = () =>
    edit.open({ title: 'Add a translation language', sub: 'A second translation of the same source', value: '', label: 'Language', placeholder: 'e.g. Quechua' }, (t) => {
      if (!t) return
      choice.open({ title: `${t} delivers`, sub: 'What counts as done in it', value: 'text', options: DELIVERS.map((d) => ({ key: d.key, label: d.label, sub: d.sub })) }, async (k) => {
        const delivers = k as Delivers
        const c = await grantCandidates(session.server, projectId)
        const names = [...c.people.map((p) => p.username), ...c.teams.map((p) => `Team · ${p.name}`)]
        if (names.length === 0) return void run(() => addLane(session.server, projectId, t, { delivers }), `${t} added.`)
        people.open(
          { title: `Who else gets ${t}`, sub: 'People and teams on the other languages', members: names, saved: [], clearLabel: 'Nobody', saveLabel: 'Add', note: (n) => (n ? `${n} ticked: each keeps the role they have on the other languages.` : 'None ticked: only Maintainers and Owners see it at first.') },
          (picked) => {
            const userIds = c.people.filter((p) => picked.includes(p.username)).map((p) => p.userId)
            const teamIds = c.teams.filter((p) => picked.includes(`Team · ${p.name}`)).map((p) => p.groupId)
            void run(() => addLane(session.server, projectId, t, { delivers, grants: { userIds, teamIds } }), `${t} added.`)
          },
        )
      })
    })
  const others = session.projects.filter((p) => p.id !== projectId && !p.archived)
  const linkedName = linked ? (session.projectById(linked)?.name ?? 'Another project') : undefined
  const pickSource = () => {
    const why = leadWhy ?? online('Linking a source')
    if (why) return notify(why)
    if (linked)
      return choice.open({ title: 'Source project', sub: linkedName, options: [{ key: 'unlink', label: 'Unlink', sub: 'Its files stay here; they stop following it' }] }, () => void run(() => unlinkSource(session.server, projectId), 'Unlinked.'))
    if (!others.length) return notify('You have no other project to link.')
    choice.open({ title: 'Link a source project', sub: 'Its files come into this project and follow it', options: others.map((p) => ({ key: p.id, label: p.name, sub: `${p.orgName ? `${p.orgName} · ` : ''}${p.targetLanguage || p.sourceLanguage || ''}` })) }, (pid) => {
      const p = session.projectById(pid)
      choice.open(
        { title: `Use ${p?.name ?? 'it'} as`, sub: 'What this project translates from', options: [{ key: 'source', label: 'Its source text', sub: p?.sourceLanguage || undefined }, { key: 'target', label: 'Its translation', sub: p?.targetLanguage || undefined }] },
        async (k) => {
          const done = `Linked to ${p?.name ?? 'the project'}. Its files are coming in.`
          if (k === 'source') return void run(() => linkSource(session.server, projectId, pid, 'source'), done)
          // Its translation: which one, when it has several (the server won't guess)
          const ls = await linkableLanes(session.server, pid)
          if (ls.length <= 1) return void run(() => linkSource(session.server, projectId, pid, 'target', ls[0]?.id), done)
          choice.open({ title: 'Which translation', sub: p?.name, options: ls.map((l) => ({ key: l.id, label: l.name || l.language, sub: l.name && l.name !== l.language ? l.language : undefined })) }, (laneId) =>
            void run(() => linkSource(session.server, projectId, pid, 'target', laneId), done),
          )
        },
      )
    })
  }

  const deadline = x.settings && 'deadline' in x.settings.settings ? (x.settings.settings.deadline as string | null) : (project?.deadline ?? null)
  const saveDeadline = async (k: string | null) => {
    const err = await admin.setDeadline(projectId, k)
    notify(err ?? (k ? `Deadline ${dayOf(k)}.` : 'No deadline now.'))
  }
  /** The project manager (Maintainer and up, the server's rule): anyone in the project; they become at least a Project lead. */
  const maintainerHere = !!project && atLeast(project.role, 'maintainer')
  const pickManager = () => {
    if (!maintainerHere) return notify(project?.managerName ? `${displayName(project.managerName)} manages this project. A Maintainer or Owner changes it.` : 'A Maintainer or Owner chooses the manager.')
    const members = x.members ?? []
    if (!members.length) return notify(session.canReach ? 'Getting the people in this project…' : 'The people show once this phone has been online here.')
    const current = members.find((m) => m.username === project?.managerName)?.userId ?? 'none'
    choice.open(
      { title: 'Project manager', sub: 'They become at least a Project lead', value: current, options: [...members.map((m) => ({ key: m.userId, label: `${displayName(m.username)}${m.isMe ? ' (you)' : ''}`, sub: ROLE_NAME[m.role] })), { key: 'none', label: 'No manager' }] },
      async (k) => {
        if (k === current) return
        if (!session.canReach) return notify('Choosing the manager needs a connection; nothing was changed.')
        try {
          await session.server.manage.setManager(projectId, k === 'none' ? null : k)
          await session.refresh()
          void admin.load(projectId)
          const who = members.find((m) => m.userId === k)
          notify(who ? `${displayName(who.username)} manages this project now.` : 'This project has no manager now.')
        } catch (e) {
          notify(e instanceof Error ? e.message : 'It didn’t change.')
        }
      },
    )
  }
  // Unset follows the organization's default; unset there too = no one adds or removes lines (the website's reading)
  const orgEditFloor = x.settings?.orgMediaDefaults?.cellEditingFloor
  const editFloor = get<Role | 'none' | 'commenter'>('cellEditingFloor', typeof orgEditFloor === 'string' ? (orgEditFloor as Role | 'none') : 'none')
  const commentFloor = roleAtLevel(get('commentCreateMinRole', 200), 'commenter')
  const resolveFloor = roleAtLevel(get('commentResolveMinRole', 400), 'contributor')
  const named = get<string[]>('validationNamedUsers', [])
  const namedAudio = get<string[]>('validationNamedUsersAudio', [])
  const memberNames = (x.members ?? []).map((m) => m.username)
  const pickNamed = (key: 'validationNamedUsers' | 'validationNamedUsersAudio', saved: string[], what: string) => {
    if (locked) return notify(locked)
    people.open({ title: `Only these people ${what}`, sub: 'They still need the role', members: memberNames, saved }, (names) => set(key, names, names.length ? `Only ${names.length === 1 ? names[0] : `${names.length} people`} ${what} now.` : `Anyone with the role can ${what} now.`))
  }
  const instructions = String(get<string>('translationInstructions', '') ?? '')

  const sections: { title: string; rows: [string, ReactElement][] }[] = [
    {
      title: 'General',
      rows: [
        ['Members people', <Row key="members" icon={Users} title="Members" sub="Roles and invitations" next onPress={() => router.push({ pathname: '/project-settings/[projectId]/members', params: { projectId } })} />],
        [
          'Name',
          <Row
            key="name"
            icon={Pencil}
            title="Name"
            right={name}
            next={!locked}
            disabledWhy={locked}
            onPress={() =>
              edit.open({ title: 'Project name', value: name, label: 'Name' }, async (t) => {
                if (!t) return
                const err = await admin.rename(projectId, t)
                notify(err ?? 'Renamed.')
              })
            }
          />,
        ],
        ['Smart quotes', <SwitchRow key="quotes" icon={Quote} title="Smart quotes" sub="“Curly” quotes as you type" disabledWhy={locked} value={get('smartQuotes', true)} onChange={(v) => set('smartQuotes', v, v ? 'Smart quotes on.' : 'Smart quotes off.')} />],
        ['Headings count as lines', <SwitchRow key="headings" icon={ALargeSmall} title="Headings count as lines" sub="They show in progress" disabledWhy={locked} value={get('countStructuralCells', false)} onChange={(v) => set('countStructuralCells', v, v ? 'Headings count now.' : 'Headings don’t count now.')} />],
        ['Skip USFM front matter', <SwitchRow key="front" icon={FileUp} title="Skip USFM front matter" sub="When importing" disabledWhy={locked} value={get('importExcludeFrontMatter', false)} onChange={(v) => set('importExcludeFrontMatter', v, v ? 'Front matter is skipped on import.' : 'Front matter comes in on import.')} />],
        [
          'Split lines by',
          <DropdownRow
            key="split"
            icon={Scissors}
            title="Split lines by"
            value={get<string>('importCellUnit', 'sentence') === 'paragraph' ? 'paragraph' : 'sentence'}
            options={[{ key: 'sentence', label: 'Sentence' }, { key: 'paragraph', label: 'Paragraph' }]}
            disabledWhy={locked}
            onChange={(k) => set('importCellUnit', k, `New imports split by ${k}.`)}
          />,
        ],
        ['Bible data', <SwitchRow key="bible" icon={BookMarked} title="Bible data" sub="Names, places, cross-references" disabledWhy={locked} value={get('bibleResourcesEnabled', true)} onChange={(v) => set('bibleResourcesEnabled', v, v ? 'Bible data on.' : 'Bible data off.')} />],
      ],
    },
    {
      title: 'Languages',
      rows: [
        ...(langs ?? [{ id: 'src', role: 'source' as const, language: project?.sourceLanguage ?? '', name: '', archived: false }, { id: 'tgt', role: 'target' as const, language: project?.targetLanguage ?? '', name: '', archived: false }])
          .filter((l) => !l.archived)
          .map((l): [string, ReactElement] => [
            l.role === 'source' ? 'Source' : 'Translation',
            <Row key={l.id} icon={Languages} title={l.role === 'source' ? 'Source' : 'Translation'} right={l.language || 'Not set'} next={!leadWhy && !!langs} disabledWhy={leadWhy ?? (langs ? undefined : online('Changing a language') ?? 'Getting the languages…')} onPress={() => editLane(l)} />,
          ]),
        ['Add a translation language', <Row key="addlang" icon={Languages} title="Add a translation language" next={!leadWhy} disabledWhy={leadWhy ?? online('Adding a language')} onPress={newLane} />],
      ],
    },
    {
      title: 'Who can do what',
      rows: [
        ['Edit lines', <Row key="edit" icon={Pencil} title="Edit lines" right={editFloor === 'none' ? 'No one' : `${ROLE_NAME[editFloor as Role]} and up`} next={!locked} disabledWhy={locked} onPress={() => pickRole('Who can edit lines', (editFloor === 'none' ? undefined : editFloor) as Role, ['commenter', 'reviewer', 'contributor', 'project_lead', 'maintainer'], (r) => set('cellEditingFloor', r, `${ROLE_NAME[r]}s and up edit lines now.`))} />],
        ['Write comments', <Row key="comment" icon={MessageSquare} title="Comment" right={`${ROLE_NAME[commentFloor]} and up`} next={!locked} disabledWhy={locked} onPress={() => pickRole('Who can comment', commentFloor, ['viewer', 'commenter', 'reviewer', 'contributor'], (r) => set('commentCreateMinRole', levelOf(r), `${ROLE_NAME[r]}s and up comment now.`))} />],
        ['Resolve comments', <Row key="resolve" icon={BadgeCheck} title="Resolve threads" sub="And whoever started one" right={`${ROLE_NAME[resolveFloor]} and up`} next={!locked} disabledWhy={locked} onPress={() => pickRole('Who can resolve threads', resolveFloor, ['commenter', 'reviewer', 'contributor', 'project_lead', 'maintainer'], (r) => set('commentResolveMinRole', levelOf(r), `${ROLE_NAME[r]}s and up resolve threads now.`))} />],
      ],
    },
    {
      title: 'Validation',
      rows: [
        ['Validators per line', <Row key="vc" icon={ShieldCheck} title="Validators per line" trailing={<Stepper value={get('validationCount', 1)} min={1} max={5} isDisabled={!!locked} onChange={(v) => set('validationCount', v, `${v} validator${v === 1 ? '' : 's'} per line now.`)} />} />],
        ['Validate your own text', <SwitchRow key="self" icon={ShieldCheck} title="Validate your own text" disabledWhy={locked} value={get('allowSelfValidation', true)} onChange={(v) => set('allowSelfValidation', v, v ? 'People can validate their own text now.' : 'Someone else checks each line now.')} />],
        ['Only these people validate', <Row key="named" icon={Users} title="Only these people validate" sub={named.length ? named.join(', ') : 'Anyone with the role'} next={!locked} disabledWhy={locked} onPress={() => pickNamed('validationNamedUsers', named, 'validate')} />],
        ['Approvals per recording', <Row key="ac" icon={AudioLines} title="Approvals per recording" trailing={<Stepper value={get('validationCountAudio', 1)} min={1} max={5} isDisabled={!!locked} onChange={(v) => set('validationCountAudio', v, `${v} approval${v === 1 ? '' : 's'} per recording now.`)} />} />],
        ['Approve your own recordings', <SwitchRow key="selfa" icon={Mic} title="Approve your own recordings" disabledWhy={locked} value={get('allowSelfValidationAudio', true)} onChange={(v) => set('allowSelfValidationAudio', v, v ? 'People can approve their own takes now.' : 'Someone else approves each take now.')} />],
        ['Only these people approve', <Row key="nameda" icon={Users} title="Only these people approve" sub={namedAudio.length ? namedAudio.join(', ') : 'Anyone with the role'} next={!locked} disabledWhy={locked} onPress={() => pickNamed('validationNamedUsersAudio', namedAudio, 'approve')} />],
      ],
    },
    {
      title: 'AI',
      rows: [
        [
          'Project instructions',
          <Row
            key="instr"
            icon={BookOpen}
            title="Project instructions"
            sub={instructions ? instructions.slice(0, 60) : 'What the AI should know'}
            next={!locked}
            disabledWhy={locked}
            onPress={() => edit.open({ title: 'Project instructions', sub: 'The AI reads these before every draft', value: instructions, label: 'Instructions', multiline: true, placeholder: 'Keep sentences short; use “Yahweh” for LORD…' }, (t) => set('translationInstructions', t, 'Instructions saved.'))}
          />,
        ],
        ['AI model provider', <Row key="model" icon={Sparkles} title="AI model" sub={draftingWords(draftingOf({ draftingSettings: get('draftingSettings', {}) }))} next onPress={() => router.push({ pathname: '/ai-model/[projectId]', params: { projectId } })} />],
        ['Autopilot agent', <Row key="auto" icon={FlaskConical} title="Autopilot" sub={`${get('autopilotEnabled', false) ? 'On' : 'Off'} · ${presetName(agentModeOf({ agentMode: get('agentMode', undefined) }))}`} next onPress={() => router.push({ pathname: '/autopilot/[projectId]', params: { projectId } })} />],
      ],
    },
    {
      title: 'Linked to',
      rows: [
        ['Source project', <Row key="srcp" icon={Link2} title="Source project" sub={linked === undefined ? (get<string | null>('sourceProjectId', null) ? 'Linked' : 'Not linked') : (linkedName ?? 'Not linked')} next={!leadWhy} disabledWhy={leadWhy} onPress={pickSource} />],
        ['Git', <Row key="git" icon={GitBranch} title="Sync with Git" {...computer('Git sync is set up on a computer.')} />],
        ['Door43', <Row key="d43" icon={Link2} title="Door43" {...computer('Door43 links are set up on a computer.')} />],
        ['LangQuest', <Row key="lq" icon={Smartphone} title="LangQuest" {...computer('LangQuest is set up on a computer.')} />],
        ['Monday.com', <Row key="monday" icon={ChartColumn} title="Monday.com" {...computer('Monday.com boards are set up on a computer; progress goes there by itself.')} />],
        ['Airtable', <Row key="air" icon={LayoutGrid} title="Airtable" {...computer('Airtable is set up on a computer.')} />],
      ],
    },
    {
      title: 'Project',
      rows: [
        // The manager and the deadline live here, not on Overview (q305, Sam Dec 17; the website moves them too, its
        // own ticket)
        ['Project manager', <Row key="manager" icon={User} title="Project manager" right={project?.managerName ? displayName(project.managerName) : 'Not chosen'} next={maintainerHere} onPress={pickManager} />],
        [
          'Deadline',
          <DateRow
            key="deadline"
            icon={Calendar}
            title="Deadline"
            value={deadline}
            disabledWhy={locked}
            onOpen={() => datePick.open(deadline, (iso) => void saveDeadline(iso))}
            onClear={() => void saveDeadline(null)}
            quick={monthsFromNow([1, 3, 6, 12])}
            onQuick={(d) => void saveDeadline(d)}
          />,
        ],
        ['Archive project', <Row key="archive" icon={Archive} tone="danger" title="Archive project" sub="Read-only, off everyone’s Home" disabledWhy={canWrite ? undefined : 'A project’s Maintainers and Owners archive it.'} onPress={archive} />],
      ],
    },
  ]

  const words = q.trim().toLowerCase()
  const shown = sections.map((s) => ({ ...s, rows: s.rows.filter(([label]) => !words || label.toLowerCase().includes(words) || s.title.toLowerCase().includes(words)) })).filter((s) => s.rows.length)
  const waiting = Object.keys(x.pending).length
  return (
    <SettingsPage>
      <Stack.Screen options={{ headerShown: true, title: 'Project settings' }} />
      <SearchBox value={q} onChange={setQ} placeholder="Find a setting" />
      {!canWrite ? <Hint>{`Read-only for you: you are ${ROLE_NAME[mine].toLowerCase()} here.`}</Hint> : null}
      {!x.settings && admin.loading.has(projectId) ? <Hint>Getting this project’s settings…</Hint> : null}
      {!x.settings && !admin.loading.has(projectId) ? <Hint>{session.canReach ? 'Showing the usual settings until the server answers.' : 'Offline: showing what this phone saw last.'}</Hint> : null}
      {shown.map((s) => (
        <Group key={s.title} label={s.title}>
          {s.rows.map(([, row]) => row)}
        </Group>
      ))}
      {!shown.length ? <Hint>No setting matches.</Hint> : null}
      <Hint>{waiting ? `${waiting} change${waiting > 1 ? 's' : ''} saved on this phone, sent when you’re back online.` : 'Changes save as you make them.'}</Hint>
      {choice.sheet}
      {edit.sheet}
      {people.sheet}
      {datePick.picker}
    </SettingsPage>
  )
}
