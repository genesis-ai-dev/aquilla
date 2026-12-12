'use no memo'
// Area 2, getting in: sign in (email or username + password), the link-or-PIN card, and a personal PIN link with
// the app-drawn number pad (q203). The server choice sits at the foot of the page (Aquilla, a local test server,
// or the sample with no server). The sign-in page fits on one phone screen without scrolling.

import { useState } from 'react'
import { Image, View } from 'nitro-ui-renderer'
import { usePalette, useShadows } from '../../design/aquilla'
import { SERVERS, type ServerChoice } from '../../app/session'
import { useSession, useUi } from '../../app/state'
import { useNav, useParams } from '../../app/routes'
import { ServerError } from '../../data/server'
import { SAMPLE_PIN_LINK } from '../../data/sampleServer'
import { Icon } from '../../ui/Icon'
import { BigButton, Pressable, RoundButton, Segmented } from '../../ui/parts'
import { T } from '../../ui/T'
import { LabeledField, Page, Radio } from '../../ui/frame'
import { ToastView } from '../common'
import { Scroll } from '../../ui/frame'

import mark from '../../assets/mark.png'

export function Mark({ size = 72 }: { size?: number }) {
  return <Image image={mark} resizeMode="cover" layout={{ width: size, height: size }} style={{ cornerRadius: size * 0.22 }} />
}

function messageOf(e: unknown) {
  if (e instanceof ServerError && e.kind === 'offline') return 'No connection to the server. Check your signal and try again.'
  return e instanceof Error ? e.message : 'That didn’t work. Try again.'
}

/** An invitation link pasted before signing in, accepted right after. */
let pendingInvite: string | undefined

export function SignInScreen() {
  const p = usePalette()
  const shadows = useShadows()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [server, setServer] = useState<ServerChoice>(SERVERS.find((s) => s.id === (session.server.kind === 'sample' ? 'sample' : 'local')) ?? SERVERS[0]!)
  const [user, setUser] = useState(server.id === 'local' ? 'dev' : '')
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [linkOpen, setLinkOpen] = useState(false)
  const [link, setLink] = useState('')
  const [servers, setServers] = useState(false)
  const sample = server.id === 'sample'
  const go = async () => {
    setBusy(true)
    setError('')
    try {
      await session.signIn(server, sample ? 'sample' : user.trim(), sample ? 'sample' : pw)
      nav.reset({ index: 0, routes: [{ name: 'Tabs' }] })
      const invite = pendingInvite
      pendingInvite = undefined
      if (invite && !sample) {
        session.acceptInvite(invite).then(
          () => uiStore.toast('The invitation is open: its project is on Home.'),
          (e: unknown) => uiStore.toast(messageOf(e)),
        )
      }
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }
  const openLink = () => {
    // An invitation (aquilla.app/join/…) needs an account: it is kept and accepted right after signing in
    const invite = /\/join\/([^/?#\s]+)/.exec(link.trim())
    if (invite) {
      pendingInvite = invite[1]
      setLink('')
      return setError('That’s an invitation. Sign in (or make an account on aquilla.app first), and it opens right after.')
    }
    const code = link.trim().replace(/^.*\/(l|link|access)\//, '').replace(/[/?#].*$/, '')
    if (!code) return setError('Paste the link you were sent.')
    nav.navigate('PinLink', { code: sample && !code ? SAMPLE_PIN_LINK : code })
  }
  // Everything fits on one phone screen (about 360×780) with the server list open; the scroll is only for small
  // screens and the keyboard.
  return (
    <Page>
      <Scroll bottom={16}>
        <View layout={{ paddingTop: 10, paddingHorizontal: 8 }}>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Mark size={44} />
            <T t="pickTitle" color={p.ink} layout={{ flex: 1, minWidth: 0 }}>{session.sessionEnded ? 'Your session ended' : 'Welcome back'}</T>
          </View>
          <T t="small" color={p.quiet} layout={{ marginTop: 8 }}>{session.sessionEnded ? 'Sign in to carry on. Nothing you typed is lost.' : 'Sign in to pick up your translation and recording work.'}</T>
          <Pressable onPress={() => uiStore.toast('Google sign-in on the phone needs a change on the server first; use your email or username for now.')} style={{ background: p.paper, cornerRadius: 14, boxShadow: shadows.card, opacity: 0.6 }} layout={{ height: 46, marginTop: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
            <Icon name="globe" size={18} color={p.ink} />
            <T t="buttonSmall" color={p.ink}>Continue with Google</T>
          </Pressable>
          <View layout={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10 }}>
            <View style={{ background: p.line }} layout={{ flex: 1, height: 1 }} />
            <T t="small" color={p.quiet} layout={{ flexShrink: 0, minWidth: 16 }}>or</T>
            <View style={{ background: p.line }} layout={{ flex: 1, height: 1 }} />
          </View>
          {sample ? (
            <T t="small" color={p.slate} layout={{ marginTop: 10 }}>The sample needs no account: it opens a made-up organization with the Orrin sample Bible, all on this phone.</T>
          ) : (
            <>
              <LabeledField compact label="Email or username" value={user} onChange={setUser} keyboard="email" />
              <LabeledField compact label="Password" value={pw} onChange={setPw} secure onSubmit={() => void go()} />
            </>
          )}
          {error ? <T t="small" color={p.red} layout={{ marginTop: 8 }}>{error}</T> : null}
          <BigButton small label={busy ? 'Signing in…' : sample ? 'Open the sample' : 'Sign in'} tone="primary" isDisabled={busy || (!sample && (!user.trim() || !pw))} onPress={() => void go()} layout={{ flex: 0, marginTop: 14, height: 48 }} />
          {!sample ? (
            <Pressable onPress={() => uiStore.toast('Reset your password from aquilla.app on any browser; the link comes by email.')} layout={{ height: 36, alignSelf: 'center', paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' }}>
              <T t="section" color={p.blue}>Forgot password?</T>
            </Pressable>
          ) : null}
          <Pressable onPress={() => setLinkOpen(!linkOpen)} style={{ background: p.paper, cornerRadius: 14, boxShadow: shadows.card }} layout={{ marginTop: sample ? 14 : 4, minHeight: 48, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <Icon name="link-2" size={18} color={p.blue} />
            <T t="label" color={p.ink} layout={{ flex: 1, minWidth: 0 }}>Got a link or a PIN from your team?</T>
            <Icon name={linkOpen ? 'chevron-up' : 'chevron-down'} size={16} color={p.quiet} />
          </Pressable>
          {linkOpen ? (
            <View layout={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
              <View layout={{ flex: 1, minWidth: 0 }}>
                <LabeledField compact label="Link (opens the project)" value={link} onChange={setLink} placeholder={sample ? `aquilla.app/l/${SAMPLE_PIN_LINK}` : 'aquilla.app/l/…'} />
              </View>
              <BigButton small label="Open" tone="primary" onPress={() => (sample && !link.trim() ? nav.navigate('PinLink', { code: SAMPLE_PIN_LINK }) : openLink())} layout={{ flex: 0, height: 46, paddingHorizontal: 18 }} />
            </View>
          ) : null}
          <Pressable onPress={() => setServers(!servers)} layout={{ marginTop: 6, height: 40, alignSelf: 'center', paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon name="globe" size={14} color={p.quiet} />
            <T t="small" color={p.quiet} layout={{ flexShrink: 0 }}>{`Server: ${server.label}`}</T>
            <Icon name={servers ? 'chevron-up' : 'chevron-down'} size={14} color={p.quiet} />
          </Pressable>
          {servers ? (
            <View style={{ background: p.paper, cornerRadius: 14 }} layout={{ overflow: 'hidden' }}>
              {SERVERS.map((s) => (
                <Pressable
                  key={s.id}
                  onPress={() => {
                    setServer(s)
                    setError('')
                    if (s.id === 'local' && !user) setUser('dev')
                  }}
                  layout={{ minHeight: 44, paddingHorizontal: 14, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 10 }}
                >
                  <View layout={{ flex: 1, minWidth: 0 }}>
                    <T t="label" color={p.ink} numberOfLines={1}>{s.label}</T>
                    {s.identity ? <T t="small" scale={0.86} color={p.quiet} numberOfLines={1}>{s.identity}</T> : null}
                  </View>
                  <Radio on={s.id === server.id} />
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      </Scroll>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '<']

/** A personal PIN link (q203): four boxes and a big drawn number pad; no system keyboard. */
export function PinLinkScreen() {
  const { code } = useParams('PinLink')
  const p = usePalette()
  const session = useSession()
  const [ui, uiStore] = useUi()
  const nav = useNav()
  const [digits, setDigits] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [how, setHow] = useState<'pad' | 'type'>('pad')
  const choice = SERVERS.find((s) => s.id === (code === SAMPLE_PIN_LINK ? 'sample' : session.server.kind === 'sample' ? 'local' : session.server.label === 'Aquilla' ? 'aquilla' : 'local')) ?? SERVERS[0]!
  const submit = async (pin: string) => {
    setBusy(true)
    try {
      await session.redeemPin(choice, code, pin)
      uiStore.toast('You’re in. This link opens only its project.')
      nav.reset({ index: 0, routes: [{ name: 'Tabs' }] })
    } catch (e) {
      setDigits('')
      setError(messageOf(e))
    } finally {
      setBusy(false)
    }
  }
  const press = (k: string) => {
    if (busy) return
    if (k === '<') return setDigits(digits.slice(0, -1))
    const v = (digits + k).slice(0, 4)
    setDigits(v)
    setError('')
    if (v.length === 4) setTimeout(() => void submit(v), 200)
  }
  return (
    <Page>
      <View layout={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingLeft: 12 }}>
        <RoundButton icon="chevron-left" onPress={() => (nav.canGoBack() ? nav.goBack() : nav.reset({ index: 0, routes: [{ name: 'SignIn' }] }))} />
      </View>
      <View layout={{ flex: 1, paddingHorizontal: 24, paddingBottom: 28 }}>
        <Mark size={56} />
        <T t="body" color={p.quiet} layout={{ marginTop: 18 }}>Your personal link</T>
        <T t="projectTitle" color={p.ink} layout={{ marginTop: 4, marginBottom: 6 }}>Open your project</T>
        <T t="body" color={p.quiet}>This link opens only the project it was made for, with the role your team gave you.</T>
        <T t="listTitle" color={p.ink} layout={{ marginTop: 22 }}>Type the 4-digit PIN you were given</T>
        {error ? <T t="body" color={p.red} layout={{ marginTop: 4 }}>{error}</T> : null}
        {how === 'pad' ? (
          <>
            <View layout={{ flexDirection: 'row', gap: 12, marginTop: 14, marginBottom: 22 }}>
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={{ background: p.wash, borderColor: i === digits.length ? p.blue : p.line, cornerRadius: 18 }} layout={{ width: 56, height: 64, borderWidth: 2, alignItems: 'center', justifyContent: 'center' }}>
                  <T t="pinBox" color={p.ink}>{digits[i] ? '•' : ''}</T>
                </View>
              ))}
            </View>
            <View layout={{ flex: 1 }} />
            <View layout={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between' }}>
              {KEYS.map((k, i) =>
                k === '' ? (
                  <View key={`e${i}`} layout={{ width: '31.5%', height: 62 }} />
                ) : (
                  <Pressable key={k} onPress={() => press(k)} pressedScale={0.95} style={{ background: p.wash, cornerRadius: 18 }} layout={{ width: '31.5%', height: 62, alignItems: 'center', justifyContent: 'center' }}>
                    {k === '<' ? <Icon name="delete" size={26} color={p.ink} /> : <T t="pinDigit" color={p.ink}>{k}</T>}
                  </Pressable>
                ),
              )}
            </View>
          </>
        ) : null}
        <Segmented options={[{ key: 'pad', label: 'Number pad' }, { key: 'type', label: 'Keyboard' }]} value={how} onChange={setHow} layout={{ marginTop: 14 }} />
        {how === 'type' ? (
          <View>
            <LabeledField label="PIN" value={digits} onChange={(v) => setDigits(v.replace(/\D/g, '').slice(0, 8))} keyboard="number" autoFocus />
            <BigButton label={busy ? 'Opening…' : 'Open'} tone="primary" isDisabled={busy || digits.length < 4} onPress={() => void submit(digits)} layout={{ flex: 0, marginTop: 12 }} />
          </View>
        ) : null}
      </View>
      <ToastView ui={ui} uiStore={uiStore} />
    </Page>
  )
}
