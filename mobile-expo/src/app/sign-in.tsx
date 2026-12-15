// Getting in (area 2): email or username and password. The server picker at the foot of the page (Aquilla, Aquilla
// dev, a local test server, or the sample with no server) shows only on test builds, or after an admin chose a server
// in Preferences (components/signInServers.ts); everyone else signs in to Aquilla. Logic as the NitroUI app's SignInScreen; HeroUI parts.
// Not ported yet: the "link or PIN from your team" card and its number pad (stage 2).

import { Image } from 'expo-image'
import { Button, Description, FieldError, Input, Label, Radio, RadioGroup, Separator, TextField, useToast } from 'heroui-native'
import { ChevronDown, ChevronUp, Globe } from 'lucide-react-native'
import { useState } from 'react'
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ServerError } from '../data/server'
import { Icon } from '../components/Icon'
import { useSession } from '../state/app'
import { SERVERS, type ServerChoice } from '../state/session'
import { takeNextServer } from '../state/serverChoice'
import { signInServers } from '../components/signInServers'
import { adminServerChoice, TEST_BUILD } from '../platform/testBuild'

function messageOf(e: unknown) {
  if (e instanceof ServerError && e.kind === 'offline') return 'No connection to the server. Check your signal and try again.'
  return e instanceof Error ? e.message : 'That didn’t work. Try again.'
}

export default function SignIn() {
  const session = useSession()
  const { toast } = useToast()
  const insets = useSafeAreaInsets()
  const [policy] = useState(() => signInServers({ testBuild: TEST_BUILD, adminChoice: adminServerChoice() }))
  const [server, setServer] = useState<ServerChoice>(() => takeNextServer(policy.start))
  const [user, setUser] = useState('')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [servers, setServers] = useState(false)
  const sample = server.id === 'sample'

  const go = async () => {
    setBusy(true)
    setError('')
    try {
      // Signing in flips the guard in the root layout, which shows the tabs
      await session.signIn(server, sample ? 'sample' : user.trim(), sample ? 'sample' : pw)
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <KeyboardAvoidingView className="flex-1 bg-background" behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, paddingHorizontal: 20 }} keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-3">
          <Image source={require('../../assets/images/mark.png')} style={{ width: 44, height: 44, borderRadius: 10 }} />
          <Text className="flex-1 font-sans text-2xl font-semibold text-foreground">{session.sessionEnded ? 'Your session ended' : 'Welcome back'}</Text>
        </View>
        <Text className="mt-2 font-sans text-sm text-muted">
          {session.sessionEnded ? 'Sign in to carry on. Nothing you typed is lost.' : 'Sign in to pick up your translation and recording work.'}
        </Text>

        <View className="mt-6 gap-4">
          {sample ? (
            <Text className="font-sans text-sm text-muted">The sample needs no account: it opens a made-up organization with the Orrin sample Bible, all on this phone.</Text>
          ) : (
            <>
              <TextField isRequired>
                <Label>Email or username</Label>
                <Input value={user} onChangeText={setUser} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="username" />
              </TextField>
              <TextField isRequired isInvalid={!!error}>
                <Label>Password</Label>
                <Input value={pw} onChangeText={setPw} secureTextEntry textContentType="password" autoComplete="password" returnKeyType="go" onSubmitEditing={() => void go()} />
                <FieldError>{error}</FieldError>
              </TextField>
            </>
          )}
          {sample && error ? <Text className="font-sans text-sm text-danger">{error}</Text> : null}
          <Button variant="primary" isDisabled={busy || (!sample && (!user.trim() || !pw))} onPress={() => void go()}>
            {busy ? 'Signing in…' : sample ? 'Open the sample' : 'Sign in'}
          </Button>
          {!sample ? (
            <Button variant="ghost" size="sm" onPress={() => toast.show('Reset your password from aquilla.app on any browser; the link comes by email.')}>
              Forgot password?
            </Button>
          ) : null}
        </View>

        {policy.showPicker ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setServers(!servers)}
          className="mt-6 flex-row items-center justify-center gap-2 self-center px-3 py-2"
        >
          <Icon icon={Globe} size={14} />
          <Text className="font-sans text-sm text-muted">{`Server: ${server.label}`}</Text>
          <Icon icon={servers ? ChevronUp : ChevronDown} size={14} />
        </Pressable>
        ) : null}
        {policy.showPicker && servers ? (
          <View className="mt-1 rounded-2xl bg-surface p-4">
            <RadioGroup
              value={server.id}
              onValueChange={(id) => {
                setServer(SERVERS.find((s) => s.id === id) ?? SERVERS[0]!)
                setError('')
              }}
            >
              {SERVERS.map((s, i) => (
                <View key={s.id}>
                  {i > 0 ? <Separator className="my-2" /> : null}
                  <RadioGroup.Item value={s.id}>
                    <View className="flex-1">
                      <Label>{s.label}</Label>
                      {s.identity ? <Description numberOfLines={1}>{s.identity}</Description> : null}
                    </View>
                    <Radio />
                  </RadioGroup.Item>
                </View>
              ))}
            </RadioGroup>
          </View>
        ) : null}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}
