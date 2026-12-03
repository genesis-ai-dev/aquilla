import { useState, type ReactNode } from 'react'
import { ScrollView, ScrollViewContent, useSafeAreaInsets, View } from 'nitro-ui-renderer'
import { ColorSchemeOverride, useColors, type ColorScheme } from './design/colors'
import { space } from './design/tokens'
import { Button } from './ui/Button'
import { Card } from './ui/Card'
import { Switch } from './ui/Switch'
import { Text } from './ui/Text'
import { TextField } from './ui/TextField'
// Shared with the web and desktop app: proves mobile/ reads the repo's own src/lib.
import { formatDbValue } from '../../src/lib/audio/fader-scale'
import { canPerform, ROLE } from '@/lib/sync/role-policy'

// A gallery of the starter components, drawn once in light and once in dark.
export function App() {
  const insets = useSafeAreaInsets()
  return (
    <ScrollView>
      <ScrollViewContent layout={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <ColorSchemeOverride.Provider value="light">
          <Gallery scheme="light" />
        </ColorSchemeOverride.Provider>
        <ColorSchemeOverride.Provider value="dark">
          <Gallery scheme="dark" />
        </ColorSchemeOverride.Provider>
      </ScrollViewContent>
    </ScrollView>
  )
}

function Gallery({ scheme }: { scheme: ColorScheme }) {
  const colors = useColors()
  const [isAutoplay, setAutoplay] = useState(true)
  const [isOffline, setOffline] = useState(false)
  const [presses, setPresses] = useState(0)

  return (
    <View style={{ background: colors.background }} layout={{ padding: space(4), gap: space(5) }}>
      <Text type="h2">{scheme === 'light' ? 'Light' : 'Dark'}</Text>

      <Section title="Text">
        <Text type="h1">Heading 1</Text>
        <Text type="h3">Heading 3</Text>
        <Text type="h6">Heading 6</Text>
        <Text>Body text for a verse or a note about a line.</Text>
        <Text type="body-sm" color="muted">Small muted body text</Text>
        <Text type="code">{`${formatDbValue(-6)} · contributor can set volume: ${canPerform('cell.audio.gain', ROLE.CONTRIBUTOR)}`}</Text>
      </Section>

      <Section title="Buttons">
        <Button onPress={() => setPresses((count) => count + 1)}>{`Primary (pressed ${presses})`}</Button>
        <Row>
          <Button variant="secondary">Secondary</Button>
          <Button variant="tertiary">Tertiary</Button>
        </Row>
        <Row>
          <Button variant="outline">Outline</Button>
          <Button variant="ghost">Ghost</Button>
        </Row>
        <Row>
          <Button variant="danger">Delete</Button>
          <Button variant="danger-soft">Discard</Button>
        </Row>
        <Row>
          <Button size="sm">Small</Button>
          <Button size="md">Medium</Button>
          <Button size="lg">Large</Button>
        </Row>
        <Button isDisabled>Disabled</Button>
      </Section>

      <Section title="Cards">
        <Card>
          <Card.Header>
            <Card.Label>John 3:16</Card.Label>
            <Card.Description>Validated by two reviewers</Card.Description>
          </Card.Header>
          <Card.Footer>
            <Button size="sm">Open</Button>
            <Button size="sm" variant="ghost">Skip</Button>
          </Card.Footer>
        </Card>
        <Card variant="secondary">
          <Card.Label>Secondary surface</Card.Label>
        </Card>
        <Card variant="tertiary">
          <Card.Label>Tertiary surface</Card.Label>
        </Card>
      </Section>

      <Section title="Text fields">
        <TextField label="Project name" placeholder="e.g. Bible · Spanish" description="Shown to everyone on the project." />
        <TextField label="Email" isRequired isInvalid defaultValue="sam@" errorMessage="Enter a full email address." />
        <TextField label="Secondary" variant="secondary" placeholder="On a grey fill" />
        <TextField label="Disabled" isDisabled defaultValue="Can't edit this" />
      </Section>

      <Section title="Switches">
        <Row>
          <Switch isSelected={isAutoplay} onSelectedChange={setAutoplay} />
          <Text>Play the next line automatically</Text>
        </Row>
        <Row>
          <Switch isSelected={isOffline} onSelectedChange={setOffline} />
          <Text>Keep this project offline</Text>
        </Row>
        <Row>
          <Switch isSelected isDisabled />
          <Text color="muted">Disabled</Text>
        </Row>
      </Section>
    </View>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View layout={{ gap: space(3) }}>
      <Text type="h5" color="muted">{title}</Text>
      {children}
    </View>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <View layout={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: space(2) }}>{children}</View>
}
