'use no memo'
// The bodies of two steps in a line's sheet: Helps for this verse, and People and places in this verse
// (data/helps.ts, the website's Aquifer passage page). They need a connection; with none they say so.

import { Spinner } from 'heroui-native'
import { MapPin, User, BookText } from 'lucide-react-native'
import { useEffect, useState } from 'react'
import { Linking, Text, View } from 'react-native'
import { passageEntities, passageHelps, type Entity, type Passage } from '../../data/helps'
import { useSession } from '../../state/app'
import { Group, Hint, Row } from '../rows'

function useLoad<T>(run: () => Promise<T>, key: string) {
  const session = useSession()
  const [state, setState] = useState<{ key: string; data?: T; error?: string }>({ key })
  useEffect(() => {
    let live = true
    setState({ key })
    if (!session.canReach) {
      setState({ key, error: 'Helps need a connection.' })
      return
    }
    run().then(
      (data) => live && setState({ key, data }),
      (e: unknown) => live && setState({ key, error: e instanceof Error ? e.message : 'The helps didn’t come.' }),
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, session.canReach])
  return state.key === key ? state : { key }
}

export function VerseHelps({ projectId, canonicalRef }: { projectId: string; canonicalRef?: string }) {
  const session = useSession()
  const s = useLoad<Passage>(() => passageHelps(session.server, projectId, canonicalRef!), `h|${projectId}|${canonicalRef}`)
  if (!canonicalRef) return <Hint>Helps are for a verse of the Bible.</Hint>
  if (s.error) return <Hint>{s.error}</Hint>
  if (!s.data) return <Loading />
  return (
    <View className="gap-3">
      <Text className="font-sans text-base leading-6 text-foreground">{s.data.text || 'No helps for this verse.'}</Text>
      {s.data.truncated ? <Hint>Only the start of the page is shown.</Hint> : null}
      <Group>
        <Row icon={BookText} title="Open the full page" sub="bibletranslation.org" next onPress={() => void Linking.openURL(s.data!.url)} />
      </Group>
    </View>
  )
}

export function VersePeople({ projectId, canonicalRef }: { projectId: string; canonicalRef?: string }) {
  const session = useSession()
  const s = useLoad<Entity[]>(() => passageEntities(session.server, projectId, canonicalRef!), `p|${projectId}|${canonicalRef}`)
  if (!canonicalRef) return <Hint>People and places are for a verse of the Bible.</Hint>
  if (s.error) return <Hint>{s.error}</Hint>
  if (!s.data) return <Loading />
  if (!s.data.length) return <Hint>No people or places are listed for this verse.</Hint>
  return (
    <Group>
      {s.data.map((e) => (
        <Row key={e.path} icon={e.kind === 'place' ? MapPin : User} title={e.title} sub={e.summary ?? e.kind} onPress={() => void Linking.openURL(`https://bibletranslation.org${e.path}`)} />
      ))}
    </Group>
  )
}

function Loading() {
  return (
    <View className="flex-row items-center gap-3 py-2">
      <Spinner size="sm" />
      <Text className="font-sans text-sm leading-5 text-muted">Getting the helps…</Text>
    </View>
  )
}
