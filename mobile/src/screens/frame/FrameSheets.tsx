'use no memo'
// The frame's and Home's sheets (areas 1 and 2, fresh mock-ups): Organizations, Recent places, Assigned to you,
// Show and sort projects, a project row's ⋯, the Inbox's Edit and a notice's ⋯, Invitations, Accounts, Sign out,
// App language, the beta note, example messages and the tour. All are native bottom sheets (SheetScreen).

import { useState } from 'react'
import { View } from 'nitro-ui-renderer'
import { usePalette } from '../../design/aquilla'
import { useApp, useSession } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { atLeast, DELIVERS_NAME, ROLE_NAME } from '../../data/server'
import { BigButton } from '../../ui/parts'
import { Group, GroupLabel, Hint, Row, SheetScreen, SwitchRow } from '../../ui/sheet'
import { Radio, SearchField } from '../../ui/frame'
import { T } from '../../ui/T'
import { openPlace } from '../getin/open'
import { ago } from '../../ui/format'

export function OrgSheet() {
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const [q, setQ] = useState('')
  const org = session.org
  const all = session.prefs.homeShow === 'all'
  const close = () => nav.goBack()
  const orgs = session.orgs.filter((o) => o.name.toLowerCase().includes(q.toLowerCase()))
  const lead = org ? atLeast(org.role, 'maintainer') : false
  return (
    <SheetScreen title="Organizations" sub="Switch, or go to this organization’s pages" onClose={close}>
      <View layout={{ paddingHorizontal: 14, paddingBottom: 6 }}>
        <SearchField value={q} onChange={setQ} placeholder="Find an organization" flat />
      </View>
      <Group>
        {orgs.map((o) => {
          const n = session.projects.filter((x) => x.orgId === o.id && !x.archived).length
          return (
            <Row
              key={o.id}
              icon={o.personal ? 'circle-user' : 'building'}
              label={o.personal ? `${o.name} (personal)` : o.name}
              sub={`${ROLE_NAME[o.role]} · ${n} project${n === 1 ? '' : 's'}`}
              trailing={<Radio on={o.id === org?.id && !all} />}
              onPress={() => {
                session.setOrg(o.id)
                close()
              }}
            />
          )
        })}
        <Row
          icon="layout-grid"
          label="All organizations"
          sub="Every project you can reach, grouped on Home"
          trailing={<Radio on={all} />}
          onPress={() => {
            session.setPrefs({ homeShow: 'all' })
            close()
          }}
        />
        <Row icon="hard-drive" label="This computer" disabledWhy="Paratext files on a computer open in the desktop app only." />
        <Row icon="plus" label="New organization" tone="primary" disabledWhy="A new organization needs a name, an owner and billing; make it on a computer for now." />
      </Group>
      {org ? (
        <>
          <GroupLabel>{org.name}</GroupLabel>
          <Group>
            <Row icon="layout-grid" label="Overview" sub="Totals, team workload, usage" onPress={() => ui.toast('The organization overview is part of area 8 on the phone.')} />
            <Row icon="users" label="People and access" onPress={() => ui.toast('People and access is part of area 8 on the phone.')} />
            <Row icon="clipboard-list" label="Assigned to me" onPress={() => nav.navigate('AssignedSheet')} />
            <Row icon="archive" label="Archived projects" right={String(session.projects.filter((x) => x.orgId === org.id && x.archived).length)} onPress={() => nav.navigate('HomeFilterSheet')} />
            {lead ? <Row icon="shield-check" label="Access audit" sub="Who can reach what, for Maintainers" disabledWhy="The access audit is a long table; it opens on a computer." /> : null}
          </Group>
        </>
      ) : null}
    </SheetScreen>
  )
}

export function RecentSheet() {
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const go = (place: Parameters<typeof openPlace>[3]) => {
    nav.goBack()
    void openPlace(nav, session, ui, place)
  }
  return (
    <SheetScreen title="Recent places" sub="Where you were lately, newest first" onClose={() => nav.goBack()}>
      <Group>
        {session.recent.map((r) => (
          <Row key={`${r.projectId}/${r.chapterId}`} icon="book-open" label={r.title} sub={`${r.projectName} · ${ago(r.at)}`} rightIcon="chevron-right" onPress={() => go(r)} />
        ))}
        {session.recent.length === 0 ? <Row label="Nowhere yet. Open a file and it shows here." /> : null}
      </Group>
      <GroupLabel>Projects</GroupLabel>
      <Group>
        {[...new Set(session.recent.map((r) => r.projectId))].slice(0, 3).map((id) => (
          <Row key={id} icon="layout-grid" label={session.projectById(id)?.name ?? id} sub="Project" rightIcon="chevron-right" onPress={() => go({ projectId: id })} />
        ))}
      </Group>
    </SheetScreen>
  )
}

export function AssignedSheet() {
  const p = usePalette()
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const [q, setQ] = useState('')
  const all = session.prefs.homeShow === 'all'
  const list = session.assignments.filter((a) => (all || a.orgId === session.org?.id) && `${a.title} ${a.sub}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <SheetScreen title="Assigned to you" sub="Soonest first" onClose={() => nav.goBack()}>
      <View layout={{ paddingHorizontal: 14, paddingBottom: 8 }}>
        <SearchField value={q} onChange={setQ} placeholder="Project, file or language" flat />
      </View>
      <Group>
        {list.map((a) => (
          <Row
            key={a.id}
            icon={a.what === 'record' ? 'mic' : a.what === 'validate' ? 'check' : 'pencil'}
            label={a.title}
            sub={all ? `${session.orgs.find((o) => o.id === a.orgId)?.name ?? ''} · ${a.sub}` : a.sub}
            rightIcon="chevron-right"
            onPress={() => {
              nav.goBack()
              void openPlace(nav, session, ui, a.to)
            }}
          />
        ))}
        {list.length === 0 ? <Row label={q ? `Nothing matches “${q}”.` : 'Nothing is assigned to you here.'} /> : null}
      </Group>
      <Hint>Each one opens at the first line still to do.</Hint>
      {void p}
    </SheetScreen>
  )
}

export function HomeFilterSheet() {
  const session = useSession()
  const nav = useNav()
  const prefs = session.prefs
  const org = session.org
  const archived = session.projects.filter((x) => x.archived && (prefs.homeShow === 'all' || x.orgId === org?.id))
  const sorts: [typeof prefs.homeSort, string][] = [
    ['recent', 'Recently opened'],
    ['updated', 'Last changed'],
    ['name', 'A to Z'],
    ['progress', 'Most done first'],
  ]
  const whose: [typeof prefs.homeShow, string][] = [
    ['org', `${org?.name ?? 'This organization'}’s projects`],
    ['all', 'Every organization’s projects'],
    ['shared', 'Shared with me from elsewhere'],
  ]
  return (
    <SheetScreen
      title="Show and sort projects"
      sub="Remembered on this phone"
      onClose={() => nav.goBack()}
      pinned={
        <>
          <BigButton label="Clear filters" onPress={() => session.setPrefs({ homeShow: 'org', homeSort: 'recent' })} />
          <BigButton label="Done" tone="primary" onPress={() => nav.goBack()} />
        </>
      }
    >
      <GroupLabel>Sort</GroupLabel>
      <Group>
        {sorts.map(([k, l]) => (
          <Row key={k} label={l} trailing={<Radio on={prefs.homeSort === k} />} onPress={() => session.setPrefs({ homeSort: k })} />
        ))}
      </Group>
      <Hint>The computer’s table also sorts by language, units done and project manager. On a phone those live in each project’s Overview.</Hint>
      <GroupLabel>Whose</GroupLabel>
      <Group>
        {whose.map(([k, l]) => (
          <Row key={k} label={l} trailing={<Radio on={prefs.homeShow === k} />} onPress={() => session.setPrefs({ homeShow: k })} />
        ))}
      </Group>
      <GroupLabel>Archived</GroupLabel>
      <Group>
        {archived.map((x) => (
          <Row key={x.id} icon="archive" label={x.name} sub={`${x.targetLanguage} · archived · read only`} />
        ))}
        {archived.length === 0 ? <Row label="No archived projects here." /> : null}
      </Group>
      {archived.length ? <Hint>Only the Owner restores an archived project, on a computer.</Hint> : null}
    </SheetScreen>
  )
}

export function ProjectRowMenu() {
  const { projectId } = useParams('ProjectRowMenu')
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const x = session.projectById(projectId)
  if (!x) return <SheetScreen title="Project" onClose={() => nav.goBack()}><Hint>This project isn’t in your list any more.</Hint></SheetScreen>
  const lead = atLeast(x.role, 'project_lead')
  const kept = session.isKept(x.id)
  const go = (route: 'Project') => {
    nav.goBack()
    nav.navigate(route, { projectId: x.id })
  }
  return (
    <SheetScreen title={x.name} sub={`${x.targetLanguage} · ${DELIVERS_NAME[x.delivers]} · you are ${ROLE_NAME[x.role].toLowerCase()}`} onClose={() => nav.goBack()}>
      <Group>
        <Row icon="layout-grid" label="Open" sub="Its files, tools and people" onPress={() => go('Project')} />
        <Row icon="clipboard-list" label="Assign work" disabledWhy={lead ? 'Handing out work is part of area 8 on the phone.' : 'Project leads and up hand out work.'} />
        <Row icon="user-plus" label="Add a person" disabledWhy={lead ? 'Adding people is part of area 8 on the phone.' : 'Project leads and up add people.'} />
      </Group>
      <GroupLabel>On this phone</GroupLabel>
      <Group>
        <SwitchRow
          icon="hard-drive-download"
          label="Keep on this phone"
          sub={kept ? 'Kept: opens and edits with no signal' : 'Downloads the text so it opens with no signal'}
          value={kept}
          onChange={(on) => {
            if (on) {
              nav.goBack()
              nav.navigate('Project', { projectId: x.id })
              void session.openProject(x.id).then((s) => s && ui.toast(`${x.name} is kept on this phone.`))
            } else {
              const r = session.removeKept(x.id)
              ui.toast(r.ok ? 'Removed from this phone. It downloads again when you open it.' : (r.reason ?? ''))
            }
          }}
        />
      </Group>
      <GroupLabel>Project</GroupLabel>
      <Group>
        <Row icon="archive" label="Archive project" tone="danger" disabledWhy={x.role === 'owner' ? 'Archiving is done on a computer, where you can see what it affects.' : 'Only the Owner can archive a project.'} />
      </Group>
    </SheetScreen>
  )
}

export function InboxMenu() {
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  return (
    <SheetScreen title="Notifications" onClose={() => nav.goBack()}>
      <Group>
        <Row
          icon="check-check"
          label="Mark all as read"
          onPress={() => {
            const undo = session.markAllRead()
            nav.goBack()
            ui.toast('All marked as read.', { label: 'Undo', run: undo })
          }}
        />
        <Row
          icon="trash-2"
          tone="danger"
          label="Delete the read ones"
          onPress={() => {
            const undo = session.deleteNotices(session.notices.filter((n) => n.read).map((n) => n.id))
            nav.goBack()
            ui.toast('Read notifications deleted.', { label: 'Undo', run: undo })
          }}
        />
        <Row
          icon="trash-2"
          tone="danger"
          label="Delete all"
          onPress={() => {
            const undo = session.deleteNotices(session.notices.map((n) => n.id))
            nav.goBack()
            ui.toast('All notifications deleted.', { label: 'Undo', run: undo })
          }}
        />
      </Group>
      <GroupLabel>Get told by email</GroupLabel>
      <Group>
        <SwitchRow icon="mail" label="Email me about comments" sub="Mentions and replies to my comments" value={session.prefs.notifyEmail} onChange={(v) => session.setPrefs({ notifyEmail: v })} />
      </Group>
    </SheetScreen>
  )
}

export function NoticeMenu() {
  const { id } = useParams('NoticeMenu')
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const n = session.notices.find((x) => x.id === id)
  if (!n) return <SheetScreen title="Notification" onClose={() => nav.goBack()}><Hint>Already deleted.</Hint></SheetScreen>
  return (
    <SheetScreen title="Notification" sub={n.text} onClose={() => nav.goBack()}>
      <Group>
        <Row
          icon="check"
          label={n.read ? 'Mark unread' : 'Mark read'}
          onPress={() => {
            session.markNotice(n.id, !n.read)
            nav.goBack()
          }}
        />
        <Row
          icon="trash-2"
          tone="danger"
          label="Delete"
          onPress={() => {
            const undo = session.deleteNotices([n.id])
            nav.goBack()
            ui.toast('Notification deleted.', { label: 'Undo', run: undo })
          }}
        />
      </Group>
    </SheetScreen>
  )
}

export function InvitationsSheet() {
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  return (
    <SheetScreen title="Invitations" sub="Ones you haven’t opened yet" onClose={() => nav.goBack()}>
      <Group>
        {session.invitations.map((i) => (
          <Row
            key={i.id}
            icon="mail"
            label={i.orgName ? `${i.orgName} · ${i.projectName}` : i.projectName}
            sub={`${i.by} invited you as ${ROLE_NAME[i.role]} · ${ago(i.at)}`}
            onPress={() => ui.toast('Accept the invitation from its email link; the project then shows on Home.')}
          />
        ))}
        {session.invitations.length === 0 ? <Row label="No invitations waiting." /> : null}
      </Group>
    </SheetScreen>
  )
}

export function AccountsSheet() {
  const session = useSession()
  const nav = useNav()
  const me = session.me
  return (
    <SheetScreen title="Accounts" sub="Signed in on this phone" onClose={() => nav.goBack()}>
      <Group>
        <Row icon="circle-user" label={me?.name ?? ''} sub={me?.email || me?.username} trailing={<Radio on />} />
        <Row icon="user-plus" tone="primary" label="Add another account" disabledWhy="One account at a time on a phone for now: sign out, then sign in with the other." />
      </Group>
      <GroupLabel>Sign-in</GroupLabel>
      <Group>
        <Row icon="mail" label="Email" right={me?.email || me?.username} />
        <Row icon="globe" label="Server" right={session.server.label} />
      </Group>
    </SheetScreen>
  )
}

export function SignOutSheet() {
  const session = useSession()
  const nav = useNav()
  const waiting = session.project?.waitingCount ?? 0
  return (
    <SheetScreen
      title="Sign out?"
      sub={waiting ? 'Your changes are saved on this phone first' : 'You can sign back in any time'}
      onClose={() => nav.goBack()}
      pinned={
        <>
          <BigButton label="Cancel" onPress={() => nav.goBack()} />
          <BigButton
            label="Sign out"
            tone="primary"
            onPress={() => {
              // Close the sheet first: NitroUI's native stack can't drop a sheet that is still showing in a reset
              nav.goBack()
              setTimeout(() => {
                void session.signOut()
                nav.reset({ index: 0, routes: [{ name: 'SignIn' }] })
              }, 400)
            }}
          />
        </>
      }
    >
      {waiting > 0 ? <Hint icon="triangle-alert">{`${waiting} change${waiting === 1 ? ' hasn’t' : 's haven’t'} been sent yet. They send when you sign back in on this phone.`}</Hint> : <Hint>Projects kept on this phone stay here for when you sign back in.</Hint>}
    </SheetScreen>
  )
}

export function AppLanguageSheet() {
  const { ui } = useApp()
  const nav = useNav()
  return (
    <SheetScreen title="App language" sub="The words of the app, not your project" onClose={() => nav.goBack()}>
      <Group>
        {['English', 'Español', 'Français', 'Português', 'Bahasa Indonesia', 'العربية'].map((l, i) => (
          <Row
            key={l}
            label={l}
            trailing={<Radio on={i === 0} />}
            onPress={() => {
              nav.goBack()
              if (i) ui.toast('The phone app is in English for now; the website has the other languages.')
            }}
          />
        ))}
      </Group>
    </SheetScreen>
  )
}

export function BetaSheet() {
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  return (
    <SheetScreen title="Heads up: Aquilla is in beta" sub="Android app" onClose={() => nav.goBack()}>
      <Group>
        <Row icon="users" label="Join our Discord" sub="Tell us what works and what doesn’t" onPress={() => ui.toast('Discord opens in the browser.')} />
        <Row icon="globe" label="Server" right={session.server.label} />
      </Group>
    </SheetScreen>
  )
}

const MSGS: [string, string][] = [
  ['Session ended. Nothing you typed is lost.', 'Sign in'],
  ['This phone is almost full.', 'Open'],
  ['Offline. Your changes will send later.', ''],
  ['Bringing in other people’s changes…', ''],
  ['The server refused 1 change.', 'Retry'],
  ['You no longer have this project.', 'Remove'],
  ['This project is paused.', ''],
  ['You can read this project, not change it.', ''],
]

export function MessagesSheet() {
  const { ui } = useApp()
  const nav = useNav()
  return (
    <SheetScreen title="Messages the app can show" sub="Tap one to see it" onClose={() => nav.goBack()}>
      <Group>
        {MSGS.map(([t, a]) => (
          <Row
            key={t}
            label={t}
            right={a || undefined}
            rightStrong
            onPress={() => {
              nav.goBack()
              ui.toast(t, a ? { label: a, run: () => ui.toast('Done.') } : undefined)
            }}
          />
        ))}
      </Group>
    </SheetScreen>
  )
}

const STEPS: [string, string][] = [
  ['Home', 'Pick up where you left off, see what’s assigned to you, and every project.'],
  ['A line', 'Each card is one line: the source on the blue wash, your translation below. Tap to write.'],
  ['Swipe', 'Swipe a card right to validate it; left for comments and more.'],
  ['The dock', 'Search, the chapter, and More sit where your thumb rests.'],
  ['Inbox', 'Mentions, replies and work handed to you; a blue dot when something is new.'],
  ['Offline', 'Everything you do is saved on the phone first and sent later.'],
]

export function TourSheet() {
  const p = usePalette()
  const nav = useNav()
  const [i, setI] = useState(0)
  const step = STEPS[i]!
  return (
    <SheetScreen
      title={`${i + 1} of ${STEPS.length}: ${step[0]}`}
      onClose={() => nav.goBack()}
      pinned={
        <>
          <BigButton label={i ? 'Back' : 'Skip'} onPress={() => (i ? setI(i - 1) : nav.goBack())} />
          <BigButton label={i < STEPS.length - 1 ? 'Next' : 'Done'} tone="primary" onPress={() => (i < STEPS.length - 1 ? setI(i + 1) : nav.goBack())} />
        </>
      }
    >
      <T t="reading" color={p.ink} layout={{ paddingHorizontal: 22, paddingVertical: 6 }}>{step[1]}</T>
    </SheetScreen>
  )
}

/** Connection and data for the whole app (area 1): whether it reaches the server, the projects kept here, and data use. */
export function DataSheet() {
  const session = useSession()
  const { ui } = useApp()
  const nav = useNav()
  const store = session.project
  const waiting = store?.waitingCount ?? 0
  const kept = Object.entries(session.kept)
  const mb = (b: number) => (b < 1e6 ? `${Math.max(1, Math.round(b / 1e3))} KB` : `${(b / 1e6).toFixed(1)} MB`)
  return (
    <SheetScreen title="Connection and data" sub={session.server.label} onClose={() => nav.goBack()}>
      <Group>
        <Row
          icon={session.canReach ? 'wifi' : 'cloud-off'}
          label={session.canReach ? (waiting ? `Online, ${waiting} sending` : 'Online and up to date') : waiting ? `Offline, ${waiting} change${waiting === 1 ? '' : 's'} waiting` : 'Offline'}
          sub={session.listsAt ? `Lists refreshed ${ago(session.listsAt)}` : undefined}
          right={session.canReach ? 'Refresh' : undefined}
          rightStrong
          onPress={() => {
            if (!session.canReach) return
            void session.refresh()
            void store?.syncNow()
            ui.toast('Checking for changes…')
          }}
        />
        <SwitchRow icon="cloud-off" label="Pretend to be offline" sub="Work keeps saving on the phone and sends when you turn this off" value={session.pretendOffline} onChange={(v) => session.setPretendOffline(v)} />
        <SwitchRow icon="wifi" label="Save mobile data" sub="Recordings and films download on Wi-Fi only" value={session.prefs.saveMobileData} onChange={(v) => session.setPrefs({ saveMobileData: v })} />
      </Group>
      <GroupLabel>Kept on this phone</GroupLabel>
      <Group>
        {kept.map(([id, k]) => (
          <Row
            key={id}
            icon="hard-drive"
            label={session.projectById(id)?.name ?? id}
            sub={`${mb(k.bytes)} · kept ${ago(k.at)}`}
            right="Remove"
            onPress={() => {
              const r = session.removeKept(id)
              ui.toast(r.ok ? 'Removed from this phone.' : (r.reason ?? ''))
            }}
          />
        ))}
        {kept.length === 0 ? <Row label="Nothing yet. A project is kept here once you open it." /> : null}
      </Group>
      <Hint>Kept projects open, edit, validate and unvalidate with no signal. Everything else waits for a connection.</Hint>
    </SheetScreen>
  )
}

/** Preferences that apply to this phone (area 8, the phone's share of them). */
export function PrefsSheet() {
  const session = useSession()
  const nav = useNav()
  const prefs = session.prefs
  return (
    <SheetScreen title="Preferences" sub="On this phone" onClose={() => nav.goBack()}>
      <GroupLabel>Look</GroupLabel>
      <Group>
        {(['system', 'light', 'dark'] as const).map((t) => (
          <Row key={t} label={t === 'system' ? 'Match the phone' : t === 'light' ? 'Light' : 'Dark'} trailing={<Radio on={prefs.theme === t} />} onPress={() => session.setPrefs({ theme: t })} />
        ))}
      </Group>
      <GroupLabel>Notifications</GroupLabel>
      <Group>
        <SwitchRow icon="mail" label="Email me about comments" value={prefs.notifyEmail} onChange={(v) => session.setPrefs({ notifyEmail: v })} />
      </Group>
      <GroupLabel>This phone</GroupLabel>
      <Group>
        <SwitchRow icon="brain" label="Use less memory" sub="For older phones: fewer chapters kept ready" value={prefs.lowMemory} onChange={(v) => session.setPrefs({ lowMemory: v })} />
        <SwitchRow icon="wifi" label="Save mobile data" value={prefs.saveMobileData} onChange={(v) => session.setPrefs({ saveMobileData: v })} />
      </Group>
      <Hint>Text size is set inside a file (Aa). Your profile, password and the rest of your preferences are on the website.</Hint>
    </SheetScreen>
  )
}

/** Send feedback: opens the email app's address for now. */
export function FeedbackSheet() {
  const { ui } = useApp()
  const nav = useNav()
  return (
    <SheetScreen title="Send feedback" sub="What works, what doesn’t" onClose={() => nav.goBack()}>
      <Group>
        <Row icon="mail" label="Email the team" sub="feedback@aquilla.app" onPress={() => ui.toast('Write to feedback@aquilla.app from your email app.')} />
        <Row icon="users" label="Join our Discord" onPress={() => ui.toast('Discord opens in the browser.')} />
      </Group>
    </SheetScreen>
  )
}
