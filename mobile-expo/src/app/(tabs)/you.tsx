// You: who is signed in and where, the account menu (Log out lives with the account, meeting Dec 14), and for now
// the bottom-sheet comparison (stage 1's open question).

import { useRouter } from 'expo-router'
import { Avatar, Button, Card, ListGroup, Separator } from 'heroui-native'
import { Layers, LogOut, Server } from 'lucide-react-native'
import { ScrollView, Text, View } from 'react-native'
import Constants from 'expo-constants'
import { Icon } from '../../components/Icon'
import { TabPage } from '../../components/Screen'
import { useApp, useSession } from '../../state/app'

export default function You() {
  const session = useSession()
  const { storageKept } = useApp()
  const router = useRouter()
  const me = session.me
  return (
    <TabPage title="You">
      <ScrollView contentContainerClassName="gap-4 px-4 pb-8">
        <Card className="flex-row items-center gap-3">
          <Avatar alt={me?.name ?? ''}>
            <Avatar.Fallback>{(me?.name ?? '?').slice(0, 1).toUpperCase()}</Avatar.Fallback>
          </Avatar>
          <View className="flex-1">
            <Card.Title>{me?.name ?? ''}</Card.Title>
            <Card.Description>{me?.email || me?.username}</Card.Description>
          </View>
        </Card>

        <ListGroup>
          <ListGroup.Item disabled>
            <ListGroup.ItemPrefix>
              <Icon icon={Server} />
            </ListGroup.ItemPrefix>
            <ListGroup.ItemContent>
              <ListGroup.ItemTitle>Server</ListGroup.ItemTitle>
              <ListGroup.ItemDescription>{session.server.label}</ListGroup.ItemDescription>
            </ListGroup.ItemContent>
          </ListGroup.Item>
          <Separator className="mx-4" />
          <ListGroup.Item onPress={() => router.push('/sheet-lab')}>
            <ListGroup.ItemPrefix>
              <Icon icon={Layers} />
            </ListGroup.ItemPrefix>
            <ListGroup.ItemContent>
              <ListGroup.ItemTitle>Bottom-sheet comparison</ListGroup.ItemTitle>
              <ListGroup.ItemDescription>The line ⋯ menu, built three ways</ListGroup.ItemDescription>
            </ListGroup.ItemContent>
            <ListGroup.ItemSuffix />
          </ListGroup.Item>
        </ListGroup>

        <Button variant="danger-soft" onPress={() => void session.signOut()}>
          <Icon icon={LogOut} tone="danger" size={18} />
          <Button.Label>Log out</Button.Label>
        </Button>

        <Text className="text-center font-sans text-xs text-muted">
          {`Aquilla (Expo) ${Constants.expoConfig?.version ?? ''}${storageKept ? '' : ' · storage unavailable: nothing is kept'}`}
        </Text>
      </ScrollView>
    </TabPage>
  )
}
