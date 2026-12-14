// Home (q199): the organization, a greeting, and its projects with their progress. Logic as the NitroUI app's
// HomePage (filters, sort, search, the list error); the list is a LegendList. Not ported yet: Pick up where you
// left off, Assigned to you, the filter sheet, file hits in search (stage 2).

import { LegendList } from '@legendapp/list/react-native'
import { useRouter } from 'expo-router'
import { BottomSheet, Button, Card, ListGroup, Radio, RadioGroup, SearchField, type BottomSheetRef } from 'heroui-native'
import { ChevronDown, CircleAlert, Search } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { CloseButton } from '../../components/CloseButton'
import { Icon } from '../../components/Icon'
import { ProgressBar, projectNumbers } from '../../components/ProgressBar'
import { TabPage } from '../../components/Screen'
import { DELIVERS_NAME, type ProjectSummary } from '../../data/server'
import { useSession } from '../../state/app'

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'
}

function ago(at: number) {
  const m = Math.round((Date.now() - at) / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}

export default function Home() {
  const session = useSession()
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const orgSheet = useRef<BottomSheetRef>(null)
  const prefs = session.prefs
  const org = session.org
  const show = prefs.homeShow
  const all = session.projects.filter((x) => !x.archived)
  let list = show === 'all' ? all : show === 'shared' ? all.filter((x) => x.isNewlyShared) : all.filter((x) => x.orgId === org?.id)
  const ql = q.trim().toLowerCase()
  if (ql) list = list.filter((x) => `${x.name} ${x.targetLanguage} ${x.managerName ?? ''} ${session.filesOf(x.id).map((f) => f.name).join(' ')}`.toLowerCase().includes(ql))
  if (prefs.homeSort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name))
  if (prefs.homeSort === 'updated') list = [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  if (prefs.homeSort === 'recent') {
    const rank = (x: ProjectSummary) => {
      const i = session.recent.findIndex((r) => r.projectId === x.id)
      return i < 0 ? 999 : i
    }
    list = [...list].sort((a, b) => rank(a) - rank(b))
  }

  const header = (
    <View className="gap-3 px-4 pb-3">
      {searching ? (
        <SearchField value={q} onChange={setQ}>
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder="Projects, files, languages, managers" autoFocus />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
      ) : (
        <Text className="font-sans text-lg text-muted">{`${greeting()}, ${session.me?.name ?? ''}`}</Text>
      )}
      {session.listError ? (
        <Card variant="secondary" className="flex-row items-center gap-3">
          <Icon icon={CircleAlert} tone="warning" />
          <View className="flex-1">
            <Card.Title>The list didn’t load</Card.Title>
            <Card.Description>{session.listError}</Card.Description>
          </View>
          <Button size="sm" variant="secondary" onPress={() => (session.sessionEnded ? void session.signOut() : void session.refresh())}>
            {session.sessionEnded ? 'Sign in' : 'Retry'}
          </Button>
        </Card>
      ) : null}
      <Text className="pt-2 font-sans text-sm font-medium text-muted">Projects</Text>
    </View>
  )

  return (
    <TabPage
      title={show === 'all' ? 'All organizations' : (org?.name ?? 'No organization yet')}
      right={
        <View className="flex-row items-center">
          <Pressable accessibilityRole="button" accessibilityLabel="Change organization" onPress={() => orgSheet.current?.present()} className="h-11 w-11 items-center justify-center">
            <Icon icon={ChevronDown} />
          </Pressable>
          {searching ? (
            <CloseButton onPress={() => { setSearching(false); setQ('') }} />
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel="Search" onPress={() => setSearching(true)} className="h-11 w-11 items-center justify-center">
              <Icon icon={Search} tone="foreground" />
            </Pressable>
          )}
        </View>
      }
    >
      <LegendList
        data={list}
        keyExtractor={(x) => x.id}
        estimatedItemSize={96}
        recycleItems
        ListHeaderComponent={header}
        refreshing={session.isRefreshing}
        onRefresh={() => void session.refresh()}
        contentContainerStyle={{ paddingBottom: 24 }}
        renderItem={({ item }) => <ProjectRow x={item} showOrg={show === 'all'} />}
        ListEmptyComponent={
          <Text className="p-8 text-center font-sans text-base text-muted">
            {ql ? `No project matches “${q}”.` : session.isRefreshing ? 'Loading your projects…' : show !== 'org' ? 'No project fits these filters.' : `No projects in ${org?.name ?? 'this organization'} yet.`}
          </Text>
        }
        ListFooterComponent={
          session.listsAt && !session.canReach ? (
            <Text className="p-4 text-center font-sans text-xs text-muted">{`Lists as of ${ago(session.listsAt)}. They refresh when you’re back online.`}</Text>
          ) : null
        }
      />
      <OrgSheet sheet={orgSheet} />
    </TabPage>
  )
}

function ProjectRow({ x, showOrg }: { x: ProjectSummary; showOrg: boolean }) {
  const session = useSession()
  const router = useRouter()
  const s = projectNumbers(session.filesOf(x.id))
  const pct = (a: number) => Math.round((a / Math.max(1, s.n)) * 100)
  const kept = session.isKept(x.id)
  const sub = `${showOrg ? `${x.orgName} · ` : ''}${x.targetLanguage || 'Language not set'} · ${DELIVERS_NAME[x.delivers]}${x.isNewlyShared ? ' · shared with you' : ''}${kept ? ' · on this phone' : ''}`
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push({ pathname: '/project/[id]', params: { id: x.id } })}
      className="mx-4 mb-2 rounded-2xl bg-surface px-4 py-3 active:opacity-80"
    >
      <Text className="font-sans text-base font-medium text-foreground" numberOfLines={2}>{x.name}</Text>
      <Text className="mt-0.5 font-sans text-sm text-muted" numberOfLines={1}>{sub}</Text>
      <View className="mt-2 gap-1.5">
        {x.delivers !== 'audio' ? <ProgressBar done={s.v} waiting={s.t - s.v} total={s.n} /> : null}
        {x.delivers !== 'text' ? <ProgressBar done={s.aok} waiting={s.rec - s.aok} total={s.n} audio /> : null}
      </View>
      <View className="mt-1.5 flex-row flex-wrap gap-x-3">
        {x.delivers !== 'audio' ? <Text className="font-sans text-xs text-progress-text-validated">{`Text ${pct(s.v)}% validated`}</Text> : null}
        {x.delivers !== 'text' ? <Text className="font-sans text-xs text-progress-audio-validated">{`Recordings ${pct(s.aok)}% approved`}</Text> : null}
      </View>
    </Pressable>
  )
}

/** The organization switcher: a native bottom sheet (HeroUI, TrueSheet) with every organization and "All". */
function OrgSheet({ sheet }: { sheet: React.RefObject<BottomSheetRef | null> }) {
  const session = useSession()
  const value = session.prefs.homeShow === 'all' ? 'all' : (session.org?.id ?? '')
  return (
    <BottomSheet ref={sheet}>
      <BottomSheet.Content>
        <BottomSheet.Header className="flex-row items-center justify-between pb-3">
          <BottomSheet.Title>Organization</BottomSheet.Title>
          <BottomSheet.Close />
        </BottomSheet.Header>
        <BottomSheet.Body>
          <ListGroup variant="secondary" className="p-4">
            <RadioGroup
              value={value}
              onValueChange={(v) => {
                if (v === 'all') session.setPrefs({ homeShow: 'all' })
                else session.setOrg(v)
                void sheet.current?.dismiss()
              }}
              className="gap-4"
            >
              {session.orgs.map((o) => (
                <RadioGroup.Item key={o.id} value={o.id}>
                  {o.name}
                </RadioGroup.Item>
              ))}
              <RadioGroup.Item value="all">All organizations</RadioGroup.Item>
            </RadioGroup>
          </ListGroup>
        </BottomSheet.Body>
      </BottomSheet.Content>
    </BottomSheet>
  )
}
