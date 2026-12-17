// Getting in (area 2): email or username and password, in the middle of the screen, rising out of the keyboard's way
// when it opens (q321, Sam Dec 17). Nothing about servers here, on any build: admins switch servers in Preferences,
// and Sign in then opens on the server they chose (components/signInServers.ts). Logic as the NitroUI app's
// SignInScreen; HeroUI parts.
// Not ported yet: the "link or PIN from your team" card and its number pad (stage 2).

import { Image } from 'expo-image'
import { Button, FieldError, Input, Label, TextField, useThemeColor, useToast } from 'heroui-native'
import { Eye, EyeOff } from 'lucide-react-native'
import { useState } from 'react'
import { KeyboardAvoidingView, Pressable, ScrollView, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ServerError } from '../data/server'
import { useSession } from '../state/app'
import type { ServerChoice } from '../state/session'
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
  const [server] = useState<ServerChoice>(() => takeNextServer(policy.start))
  const [user, setUser] = useState('')
  const [pw, setPw] = useState('')
  const [showPw, setShowPw] = useState(false)
  const muted = useThemeColor('muted')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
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
    // The page is centred in the space above the keyboard: when it opens, that space shrinks and the fields rise with it
    <KeyboardAvoidingView className="flex-1 bg-background" behavior="padding">
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24, paddingHorizontal: 20 }} keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-3">
          <Image source={require('../../assets/images/mark.png')} style={{ width: 44, height: 44, borderRadius: 10 }} />
          <Text className="flex-1 font-serif-strong text-[26px] leading-[37px] text-foreground">{session.sessionEnded ? 'Your session ended' : 'Welcome back'}</Text>
        </View>
        <Text className="mt-2 font-sans text-sm text-muted">
          {session.sessionEnded ? 'Sign in to carry on. Nothing you typed is lost.' : 'Sign in to pick up your translation and recording work.'}
        </Text>

        <View className="mt-6 gap-4">
          {sample ? (
            <Text className="font-sans text-sm text-muted">The sample needs no account: it opens a made-up organization with the Orrin sample Bible, all on this phone.</Text>
          ) : (
            <>
              <TextField>
                <Label>Email or username</Label>
                <Input value={user} onChangeText={setUser} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" textContentType="username" autoComplete="username" />
              </TextField>
              <TextField isInvalid={!!error}>
                <Label>Password</Label>
                {/* Sam, Dec 17: the eye beside the password shows and hides it. */}
                <View className="justify-center">
                  <Input value={pw} onChangeText={setPw} secureTextEntry={!showPw} textContentType="password" autoComplete="password" autoCapitalize="none" autoCorrect={false} returnKeyType="go" onSubmitEditing={() => void go()} style={{ paddingRight: 48 }} />
                  <Pressable
                    onPress={() => setShowPw((v) => !v)}
                    accessibilityRole="button"
                    accessibilityLabel={showPw ? 'Hide password' : 'Show password'}
                    hitSlop={8}
                    className="absolute right-1 h-11 w-11 items-center justify-center"
                  >
                    {showPw ? <EyeOff size={20} color={muted} /> : <Eye size={20} color={muted} />}
                  </Pressable>
                </View>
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

      </ScrollView>
    </KeyboardAvoidingView>
  )
}
