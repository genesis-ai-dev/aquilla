'use no memo'
// Area 8, Project settings: one scrolling page in sections (General, Languages, Who can do what, Validation, AI,
// Linked to, Project), a search, and section words at the top that show one section. Changes save as they are
// made: on the phone first, with Undo, then one versioned write to the server (Maintainers and up). Anyone
// else sees every setting greyed with why ("read-only for you"). Set-ups done only on a computer (Door43,
// LangQuest, Monday.com, Airtable, the AI model, Autopilot) show their state and "Computer" (q220).

import { useEffect, useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { useAdmin, useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { atLeast, ROLE_LINE, ROLE_NAME, ROLE_ORDER } from '../../data/server'
import type { Role } from '../../data/types'
import { openChoice, openTextEdit } from '../../ui/choice'
import { Header, Page, SearchField } from '../../ui/frame'
import { Pressable, Segmented } from '../../ui/parts'
import { Hint } from '../../ui/sheet'
import { SettingGroup, SettingRow, Stepper } from '../../ui/settingRows'
import { T } from '../../ui/T'
import { day } from '../../ui/format'
import { useMyRole } from '../people/PeopleScreen'
import { ToastView } from '../common'

const SECTIONS = ['General', 'Languages', 'Who can do what', 'Validation', 'AI', 'Linked to', 'Project'] as const
type SectionName = (typeof SECTIONS)[number]

/** Role floors the server stores by name (cellEditingFloor) or by level (comment floors). */
const levelOf = (r: Role) => (ROLE_ORDER.indexOf(r) + 1) * 100
const roleAtLevel = (n: unknown, fallback: Role): Role => (typeof n === 'number' && n >= 100 ? (ROLE_ORDER[Math.min(ROLE_ORDER.length, Math.floor(n / 100)) - 1] ?? fallback) : fallback)

export function ProjectSettingsScreen() {
  const { projectId } = useParams('ProjectSettings')
  const p = usePalette()
  const insets = useSafeAreaInsets()
  const session = useSession()
  const admin = useAdmin()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [q, setQ] = useState('')
  const [only, setOnly] = useState<SectionName | undefined>(undefined)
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
    if (locked) return uiStore.toast(locked)
    const undo = admin.changeSetting(projectId, key, value)
    uiStore.toast(session.canReach ? said : `${said} It’s sent when you’re back online.`, { label: 'Undo', run: undo })
  }
  const pickRole = (title: string, value: Role, options: Role[], onPick: (r: Role) => void) =>
    openChoice(nav, { title, value, options: options.map((r) => ({ key: r, label: ROLE_NAME[r], sub: ROLE_LINE[r] })) }, (k) => onPick(k as Role))
  const changed = (key: string) => {
    const c = x.changedBy[key]
    return c ? ` Last changed by ${c.by === session.me?.username ? 'you' : c.by}, ${day(c.at)}.` : ''
  }

  const deadline = x.settings && 'deadline' in x.settings.settings ? (x.settings.settings.deadline as string | null) : (project?.deadline ?? null)
  const editFloor = get<Role | 'none' | 'commenter'>('cellEditingFloor', 'contributor')
  const commentFloor = roleAtLevel(get('commentCreateMinRole', 200), 'commenter')
  const resolveFloor = roleAtLevel(get('commentResolveMinRole', 400), 'contributor')
  const named = get<string[]>('validationNamedUsers', [])
  const namedAudio = get<string[]>('validationNamedUsersAudio', [])

  const sections: Record<SectionName, { label: string; row: ReactNode }[]> = {
    General: [
      // Dec 12: People live here, as the laptop's Members tab
      { label: 'Members', row: <SettingRow icon="users" label="Members" sub="Roles and invitations" chevron onPress={() => nav.navigate('People', { projectId })} /> },
      { label: 'Name', row: <SettingRow icon="pencil" label="Name" sub={name} chevron locked={locked} onPress={() => openTextEdit(nav, { title: 'Project name', value: name, label: 'Name' }, async (t) => { if (!t) return; const err = await admin.rename(projectId, t); uiStore.toast(err ?? 'Renamed.') })} /> },
      { label: 'Smart quotes', row: <SettingRow icon="quote" label="Smart quotes" sub="“Curly” quotes as you type" locked={locked} value={get('smartQuotes', true)} onChange={(v) => set('smartQuotes', v, v ? 'Smart quotes on.' : 'Smart quotes off.')} /> },
      { label: 'Headings count as lines', row: <SettingRow icon="a-large-small" label="Headings count as lines" sub="They show in progress" locked={locked} value={get('countStructuralCells', false)} onChange={(v) => set('countStructuralCells', v, v ? 'Headings count now.' : 'Headings don’t count now.')} /> },
      { label: 'Skip USFM front matter', row: <SettingRow icon="file-up" label="Skip USFM front matter" sub="When importing" locked={locked} value={get('importExcludeFrontMatter', false)} onChange={(v) => set('importExcludeFrontMatter', v, v ? 'Front matter is skipped on import.' : 'Front matter comes in on import.')} /> },
      {
        label: 'Split lines by',
        row: (
          <SettingRow icon="scissors" label="Split lines by" sub="When importing" locked={locked}>
            <Segmented options={[{ key: 'sentence', label: 'Sentence' }, { key: 'paragraph', label: 'Paragraph' }]} value={get('importCellUnit', 'sentence')} onChange={(k) => set('importCellUnit', k, `New imports split by ${k}.`)} />
          </SettingRow>
        ),
      },
      { label: 'Bible data', row: <SettingRow icon="book-marked" label="Bible data" sub="Names, places, cross-references" info="Shows names, places and cross-references beside Bible lines." locked={locked} value={get('bibleResourcesEnabled', true)} onChange={(v) => set('bibleResourcesEnabled', v, v ? 'Bible data on.' : 'Bible data off.')} /> },
    ],
    Languages: [
      { label: 'Source', row: <SettingRow icon="languages" label={project?.sourceLanguage ? `From ${project.sourceLanguage}` : 'Source language'} sub="The language translated from" /> },
      { label: 'Target', row: <SettingRow icon="languages" label={project?.targetLanguage || 'Target language'} sub="Adding or changing languages" info="Adding a language moves files and people, so it’s done on a computer, where each step is shown first." computer /> },
    ],
    'Who can do what': [
      {
        label: 'Edit lines',
        row: <SettingRow icon="pencil" label="Who can edit lines" sub={`${ROLE_NAME[(editFloor === 'none' ? 'viewer' : editFloor) as Role]} and up`} chevron locked={locked} onPress={() => pickRole('Who can edit lines', editFloor as Role, ['commenter', 'reviewer', 'contributor', 'project_lead', 'maintainer'], (r) => set('cellEditingFloor', r, `${ROLE_NAME[r]}s and up edit lines now.`))} />,
      },
      {
        label: 'Write comments',
        row: <SettingRow icon="message-square" label="Who can comment" sub={`${ROLE_NAME[commentFloor]} and up`} chevron locked={locked} onPress={() => pickRole('Who can comment', commentFloor, ['viewer', 'commenter', 'reviewer', 'contributor'], (r) => set('commentCreateMinRole', levelOf(r), `${ROLE_NAME[r]}s and up comment now.`))} />,
      },
      {
        label: 'Resolve comments',
        row: <SettingRow icon="badge-check" label="Who can resolve threads" sub={`${ROLE_NAME[resolveFloor]} and up, and the person who started it`} chevron locked={locked} onPress={() => pickRole('Who can resolve threads', resolveFloor, ['commenter', 'reviewer', 'contributor', 'project_lead', 'maintainer'], (r) => set('commentResolveMinRole', levelOf(r), `${ROLE_NAME[r]}s and up resolve threads now.`))} />,
      },
    ],
    Validation: [
      {
        label: 'Validators per line',
        row: (
          <SettingRow icon="shield-check" label="Validators per line" sub="Before its text counts as done" info={`How many people validate a line before it counts as done.${changed('validationCount')}`} locked={locked}>
            <Stepper value={get('validationCount', 1)} min={1} max={5} isDisabled={!!locked} onChange={(v) => set('validationCount', v, `${v} validator${v === 1 ? '' : 's'} per line now.`)} />
          </SettingRow>
        ),
      },
      { label: 'Validate your own text', row: <SettingRow icon="shield-check" label="Validate your own text" sub={get('allowSelfValidation', true) ? 'Allowed' : 'Someone else must check it'} locked={locked} value={get('allowSelfValidation', true)} onChange={(v) => set('allowSelfValidation', v, v ? 'People can validate their own text now.' : 'Someone else checks each line now.')} /> },
      { label: 'Only these people validate', row: <SettingRow icon="users" label="Only these people validate" sub={named.length ? named.join(', ') : 'Anyone with the role'} info="Choosing named people is done on a computer for now." computer /> },
      {
        label: 'Approvals per recording',
        row: (
          <SettingRow icon="audio-lines" iconColor={p.plum} label="Approvals per recording" sub="Before its audio counts as done" info={`How many people approve a take before it counts as done.${changed('validationCountAudio')}`} locked={locked}>
            <Stepper value={get('validationCountAudio', 1)} min={1} max={5} isDisabled={!!locked} onChange={(v) => set('validationCountAudio', v, `${v} approval${v === 1 ? '' : 's'} per recording now.`)} />
          </SettingRow>
        ),
      },
      { label: 'Approve your own recordings', row: <SettingRow icon="mic" iconColor={p.plum} label="Approve your own recordings" sub={get('allowSelfValidationAudio', true) ? 'Allowed' : 'Someone else must approve'} locked={locked} value={get('allowSelfValidationAudio', true)} onChange={(v) => set('allowSelfValidationAudio', v, v ? 'People can approve their own takes now.' : 'Someone else approves each take now.')} /> },
      { label: 'Only these people approve', row: <SettingRow icon="users" label="Only these people approve" sub={namedAudio.length ? namedAudio.join(', ') : 'Anyone with the role'} info="Choosing named people is done on a computer for now." computer /> },
    ],
    AI: [
      {
        label: 'Project instructions',
        row: (
          <SettingRow
            icon="book-open"
            label="Project instructions"
            sub={get<string>('translationInstructions', '') ? String(get<string>('translationInstructions', '')).slice(0, 60) : 'What the AI should know'}
            chevron
            locked={locked}
            onPress={() => openTextEdit(nav, { title: 'Project instructions', sub: 'The AI reads these before every draft', value: get<string>('translationInstructions', ''), label: 'Instructions', placeholder: 'Keep sentences short; use “Yahweh” for LORD…' }, (t) => set('translationInstructions', t, 'Instructions saved.'))}
          />
        ),
      },
      { label: 'AI model', row: <SettingRow icon="sparkles" label="AI model" sub="Aquilla AI" info="The AI provider and keys are chosen on a computer." computer /> },
      { label: 'Autopilot', row: <SettingRow icon="flask-conical" label="Autopilot" sub={get('autopilotEnabled', false) ? 'On' : 'Off'} info="What the agents may do by themselves is set up on a computer; its status shows on the Overview." computer /> },
    ],
    'Linked to': [
      { label: 'Source project', row: <SettingRow icon="link-2" label="Source project" sub={get<string | null>('sourceProjectId', null) ? 'Linked' : 'Not linked'} info="Linking a source project is done on a computer." computer /> },
      { label: 'Git', row: <SettingRow icon="git-branch" label="Sync with Git" sub="See it on a computer" info="Git sync is set up on a computer." computer /> },
      { label: 'Door43', row: <SettingRow icon="link-2" label="Door43" sub="See it on a computer" info="Door43 links are set up on a computer." computer /> },
      { label: 'LangQuest', row: <SettingRow icon="smartphone" label="LangQuest" sub="See it on a computer" info="LangQuest is set up on a computer." computer /> },
      { label: 'Monday.com', row: <SettingRow icon="chart-column" label="Monday.com" sub="See it on a computer" info="Monday.com boards are set up on a computer; progress goes there by itself." computer /> },
      { label: 'Airtable', row: <SettingRow icon="layout-grid" label="Airtable" sub="See it on a computer" info="Airtable is set up on a computer." computer /> },
    ],
    Project: [
      {
        label: 'Deadline',
        row: (
          <SettingRow
            icon="calendar"
            label="Deadline"
            sub={deadline ? day(Date.parse(deadline)) : 'None'}
            chevron
            locked={locked}
            onPress={() => {
              const now = new Date()
              const opts: [string, string | null][] = [['None', null], ...[1, 3, 6, 12].map((m): [string, string] => { const d = new Date(now.getFullYear(), now.getMonth() + m, now.getDate()); return [`In ${m} month${m > 1 ? 's' : ''} (${day(d.getTime())})`, d.toISOString().slice(0, 10)] })]
              openChoice(nav, { title: 'Deadline', sub: 'An exact date is picked on a computer', value: String(deadline), options: opts.map(([l, v]) => ({ key: String(v), label: l })) }, async (k) => {
                const err = await admin.setDeadline(projectId, k === 'null' ? null : k)
                uiStore.toast(err ?? 'Deadline saved.')
              })
            }}
          />
        ),
      },
      { label: 'Archive project', row: <SettingRow icon="archive" label="Archive project" locked="Archiving hides the project from everyone, so it’s done on a computer by a Maintainer or Owner." /> },
    ],
  }

  const words = q.trim().toLowerCase()
  const shown = SECTIONS.filter((s) => !only || s === only)
    .map((s) => ({ s, rows: sections[s].filter((r) => !words || r.label.toLowerCase().includes(words) || s.toLowerCase().includes(words)) }))
    .filter((x) => x.rows.length)
  const waiting = Object.keys(x.pending).length
  return (
    <Page>
      <Header title="Project settings" sub={`${name}${canWrite ? '' : ' · read-only for you'}`} onBack={() => nav.goBack()} />
      <ScrollView layout={{ flex: 1 }}>
        <ScrollViewContent layout={{ paddingTop: 4, paddingBottom: insets.bottom + 40 }}>
          <View layout={{ paddingHorizontal: 12 }}>
            <SearchField value={q} onChange={setQ} placeholder="Find a setting" />
          </View>
          <View layout={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, paddingHorizontal: 20, marginTop: 4 }}>
              {SECTIONS.map((s) => (
                <Pressable key={s} onPress={() => setOnly((o) => (o === s ? undefined : s))} layout={{ paddingVertical: 10 }}>
                  <T t="rowRightStrong" color={only && only !== s ? p.quiet : p.blue}>{s}</T>
                </Pressable>
              ))}
          </View>
          {!x.settings && admin.loading.has(projectId) ? <Hint icon="refresh-cw">Getting this project’s settings…</Hint> : null}
          {!x.settings && !admin.loading.has(projectId) ? <Hint icon="cloud-off">{session.canReach ? 'Showing the usual settings; the project’s own come when the server answers.' : 'Offline: showing what this phone saw last, or the usual settings.'}</Hint> : null}
          {shown.map(({ s, rows }) => (
            <View key={s}>
              <T t="section" color={p.quiet} layout={{ marginTop: 14, marginBottom: 8, marginHorizontal: 22 }}>{s}</T>
              <SettingGroup>{rows.map((r) => <View key={r.label}>{r.row}</View>)}</SettingGroup>
            </View>
          ))}
          {!shown.length ? <Hint icon="search">No setting matches.</Hint> : null}
          <Hint icon="info">{waiting ? `${waiting} change${waiting > 1 ? 's' : ''} saved on this phone, sent when you’re back online.` : 'Changes save as you make them.'}</Hint>
        </ScrollViewContent>
      </ScrollView>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

