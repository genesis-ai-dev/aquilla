'use no memo'
// Project settings: one page in groups (General, Languages, Who can do what, Validation, AI, Linked to, Project) with
// a search. Meeting Dec 14: no blue section links at the top, one short line per setting, no info buttons. Changes
// save as they're made: on the phone first, with Undo, then one versioned write (Maintainers and up). Anyone else sees
// every setting greyed with why. Set-ups done only on a computer show "Computer". Members are a row in General.

import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { ALargeSmall, Archive, AudioLines, BadgeCheck, BookMarked, BookOpen, Calendar, ChartColumn, FileUp, FlaskConical, GitBranch, Languages, LayoutGrid, Link2, MessageSquare, Mic, Pencil, Quote, Scissors, ShieldCheck, Smartphone, Sparkles, Users } from 'lucide-react-native'
import { useEffect, useState, type ReactElement } from 'react'
import { Group, Hint, Row, SwitchRow } from '../../../components/rows'
import { isoDay, useDatePick } from '../../../components/settings/DatePick'
import { day, SearchBox, SettingsPage, Stepper, useChoice, useMyRole, useTextEdit } from '../../../components/settings/parts'
import { usePeoplePick } from '../../../components/settings/PeoplePick'
import { notify } from '../../../components/toast'
import { atLeast, ROLE_LINE, ROLE_NAME, ROLE_ORDER } from '../../../data/server'
import type { Role } from '../../../data/types'
import { useAdmin, useSession } from '../../../state/app'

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

  const deadline = x.settings && 'deadline' in x.settings.settings ? (x.settings.settings.deadline as string | null) : (project?.deadline ?? null)
  const editFloor = get<Role | 'none' | 'commenter'>('cellEditingFloor', 'contributor')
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
          <Row
            key="split"
            icon={Scissors}
            title="Split lines by"
            right={get<string>('importCellUnit', 'sentence') === 'paragraph' ? 'Paragraph' : 'Sentence'}
            next={!locked}
            disabledWhy={locked}
            onPress={() => choice.open({ title: 'Split lines by', sub: 'When importing', value: get<string>('importCellUnit', 'sentence'), options: [{ key: 'sentence', label: 'Sentence' }, { key: 'paragraph', label: 'Paragraph' }] }, (k) => set('importCellUnit', k, `New imports split by ${k}.`))}
          />,
        ],
        ['Bible data', <SwitchRow key="bible" icon={BookMarked} title="Bible data" sub="Names, places, cross-references" disabledWhy={locked} value={get('bibleResourcesEnabled', true)} onChange={(v) => set('bibleResourcesEnabled', v, v ? 'Bible data on.' : 'Bible data off.')} />],
      ],
    },
    {
      title: 'Languages',
      rows: [
        ['Source', <Row key="src" icon={Languages} title="Source" right={project?.sourceLanguage || 'Not set'} />],
        ['Target', <Row key="tgt" icon={Languages} title="Target" {...computer('Adding a language moves files and people, so it’s done on a computer.')} sub={project?.targetLanguage || 'Not set'} />],
      ],
    },
    {
      title: 'Who can do what',
      rows: [
        ['Edit lines', <Row key="edit" icon={Pencil} title="Edit lines" right={`${ROLE_NAME[(editFloor === 'none' ? 'viewer' : editFloor) as Role]} and up`} next={!locked} disabledWhy={locked} onPress={() => pickRole('Who can edit lines', editFloor as Role, ['commenter', 'reviewer', 'contributor', 'project_lead', 'maintainer'], (r) => set('cellEditingFloor', r, `${ROLE_NAME[r]}s and up edit lines now.`))} />],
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
        ['AI model', <Row key="model" icon={Sparkles} title="AI model" sub="Aquilla AI" {...computer('The AI provider and keys are chosen on a computer.')} />],
        ['Autopilot', <Row key="auto" icon={FlaskConical} title="Autopilot" sub={get('autopilotEnabled', false) ? 'On' : 'Off'} {...computer('What the agents may do by themselves is set up on a computer.')} />],
      ],
    },
    {
      title: 'Linked to',
      rows: [
        ['Source project', <Row key="srcp" icon={Link2} title="Source project" sub={get<string | null>('sourceProjectId', null) ? 'Linked' : 'Not linked'} {...computer('Linking a source project is done on a computer.')} />],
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
        [
          'Deadline',
          <Row
            key="deadline"
            icon={Calendar}
            title="Deadline"
            right={deadline ? day(Date.parse(deadline)) : 'None'}
            next={!locked}
            disabledWhy={locked}
            onPress={() => {
              const now = new Date()
              const save = async (k: string | null) => {
                const err = await admin.setDeadline(projectId, k)
                notify(err ?? (k ? `Deadline ${day(Date.parse(k))}.` : 'No deadline now.'))
              }
              const opts: [string, string | null][] = [['Pick a date…', 'pick'], ['None', null], ...[1, 3, 6, 12].map((m): [string, string] => { const d = new Date(now.getFullYear(), now.getMonth() + m, now.getDate()); return [`In ${m} month${m > 1 ? 's' : ''} (${day(d.getTime())})`, isoDay(d)] })]
              choice.open({ title: 'Deadline', value: String(deadline), options: opts.map(([l, v]) => ({ key: String(v), label: l })) }, (k) => {
                if (k === 'pick') datePick.open(deadline, (iso) => void save(iso))
                else void save(k === 'null' ? null : k)
              })
            }}
          />,
        ],
        ['Archive project', <Row key="archive" icon={Archive} title="Archive project" right="Computer" disabledWhy="Archiving hides the project from everyone, so a Maintainer or Owner does it on a computer." />],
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
