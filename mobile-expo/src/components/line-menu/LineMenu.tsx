// The line ⋯ menu (the translation's), shared by the three sheets in the comparison (sheet-lab). The rows, groups
// and wording are the NitroUI app's TargetMenu (screens/sheets/LineSheets.tsx); the line is the sample project's
// Psalms 1:2. Label opens a nested step inside the same sheet (pick a label → Next → name it → Save), so each sheet
// shows back / next, a long scrolling list and a text field with the keyboard.

import { Button, Card, Input, ListGroup, Radio, RadioGroup, Separator, TextField, useToast } from 'heroui-native'
import {
  AudioLines,
  BookOpenText,
  CheckCheck,
  ChevronLeft,
  Copy,
  Flag,
  History,
  Layers,
  type LucideIcon,
  MessageSquare,
  Mic,
  Paperclip,
  Pencil,
  Sparkles,
  SquareCheck,
  Tag,
  Upload,
  Volume2,
  WandSparkles,
} from 'lucide-react-native'
import { useState, type ComponentRef, type ReactNode, type Ref } from 'react'
import { ScrollView, Text, View } from 'react-native'
import { makeSampleProject } from '../../data/sample'
import { lineState, shortRef, type Line } from '../../data/types'
import { CloseButton } from '../CloseButton'
import { Icon } from '../Icon'

const project = makeSampleProject()
const sampleLine: Line = project.lines['ps1.2'] ?? Object.values(project.lines).find((l) => l.kind === 'verse')!
const sampleChapter = project.chapters[sampleLine.chapterId]!

const LABELS = ['Poetry', 'Narrator', 'Speaker 1', 'Speaker 2', 'Quotation', 'Song', 'Prayer', 'Prophecy', 'Genealogy', 'List', 'Letter', 'Footnote needed']

export type Step = 'menu' | 'label' | 'name'

type Props = {
  onClose: () => void
  /** The sheet's scroll view, when the sheet needs a ref to it (HeroUI's scrollableRef). */
  scrollRef?: Ref<ComponentRef<typeof ScrollView>>
  /** Called when the step changes, so a sheet can grow for the keyboard step. */
  onStep?: (step: Step) => void
}

export function LineMenu({ onClose, scrollRef, onStep }: Props) {
  const { toast } = useToast()
  const [step, setStepState] = useState<Step>('menu')
  const [label, setLabel] = useState(sampleLine.label ?? 'Poetry')
  const [name, setName] = useState(label)
  const setStep = (s: Step) => {
    setStepState(s)
    onStep?.(s)
  }
  const ref = shortRef(sampleChapter, sampleLine)
  const pick = (what: string) => {
    onClose()
    toast.show(what)
  }

  if (step === 'label') {
    return (
      <Shell
        title="Label"
        sub={`Pick what kind of line ${ref} is`}
        onBack={() => setStep('menu')}
        onClose={onClose}
        scrollRef={scrollRef}
        footer={
          <Button
            onPress={() => {
              setName(label)
              setStep('name')
            }}
          >
            Next
          </Button>
        }
      >
        <ListGroup className="p-4">
          <RadioGroup value={label} onValueChange={setLabel} className="gap-0">
            {LABELS.map((l, i) => (
              <View key={l}>
                {i > 0 ? <Separator className="my-3" /> : null}
                <RadioGroup.Item value={l}>
                  <Text className="flex-1 font-sans text-base text-foreground">{l}</Text>
                  <Radio />
                </RadioGroup.Item>
              </View>
            ))}
          </RadioGroup>
        </ListGroup>
      </Shell>
    )
  }

  if (step === 'name') {
    return (
      <Shell
        title={`Label for ${ref}`}
        sub="Change the words if you like"
        onBack={() => setStep('label')}
        onClose={onClose}
        scrollRef={scrollRef}
        footer={
          <Button isDisabled={!name.trim()} onPress={() => pick(`Labelled ${ref} “${name.trim()}”`)}>
            Save
          </Button>
        }
      >
        <TextField>
          <Input value={name} onChangeText={setName} placeholder="e.g. Poetry, Speaker 2" autoFocus returnKeyType="done" />
        </TextField>
      </Shell>
    )
  }

  const state = lineState(sampleLine)
  return (
    <Shell title={`Translation of ${ref}`} sub={`Orrin: ${sampleLine.target.slice(0, 48)}${sampleLine.target.length > 48 ? '…' : ''}`} onClose={onClose} scrollRef={scrollRef}>
      <Card variant="secondary" className="gap-1">
        <View className="flex-row items-center gap-2">
          <Icon icon={state === 'validated' ? CheckCheck : Sparkles} tone={state === 'validated' ? 'success' : 'warning'} />
          <Card.Title>{state === 'validated' ? 'Validated by Bea, today' : 'Not validated yet'}</Card.Title>
        </View>
        <Card.Description>Tap for who and when.</Card.Description>
      </Card>

      <Group label="This line">
        <Row icon={CheckCheck} title="Remove my validation" onPress={() => pick('Removed my validation')} />
        <Row icon={Pencil} title="Edit translation" onPress={() => pick('Edit translation')} />
        <Row icon={Copy} title="Copy translation" onPress={() => pick('Copied')} />
        <Row icon={Sparkles} title="Another AI version" onPress={() => pick('New AI version')} />
        <Row icon={WandSparkles} title="Draft the paragraph" right="3 lines" onPress={() => pick('AI drafted 3 lines')} />
      </Group>
      <Group label="Add">
        <Row icon={MessageSquare} title="Comments" right="1" onPress={() => pick('Comments')} />
        <Row icon={Flag} title="Footnote" onPress={() => pick('Footnote')} />
        <Row icon={Tag} title="Label" right={label} next onPress={() => setStep('label')} />
        <Row icon={Paperclip} title="Attach a file" onPress={() => pick('Attach a file')} />
      </Group>
      <Group label="Look closer">
        <Row icon={History} title="Edit history" onPress={() => pick('Edit history')} />
        <Row icon={Layers} title="Details" sub="Context, health, back-translation, issues" onPress={() => pick('Details')} />
      </Group>
      <Group label="Audio">
        <Row icon={AudioLines} title="Listen" sub="Play its recording, approve it, go on through the chapter" onPress={() => pick('Listen')} />
        <Row icon={Mic} title="Record audio" onPress={() => pick('Record audio')} />
        <Row icon={BookOpenText} title="Takes" sub="Every recording of this line" onPress={() => pick('Takes')} />
        <Row icon={Upload} title="Upload audio file" onPress={() => pick('Upload audio file')} />
        <Row icon={Volume2} title="Generate and play voice" onPress={() => pick('Generate and play voice')} />
      </Group>
      <Group label="Select">
        <Row icon={SquareCheck} title="Select this line" onPress={() => pick('Selecting')} />
      </Group>
    </Shell>
  )
}

/** Title row (‹ back, title, X), the scrolling body, and an optional footer with the step's button. */
function Shell({ title, sub, onBack, onClose, scrollRef, footer, children }: { title: string; sub?: string; onBack?: () => void; onClose: () => void; scrollRef?: Ref<ComponentRef<typeof ScrollView>>; footer?: ReactNode; children: ReactNode }) {
  return (
    <View className="flex-1">
      <View className="flex-row items-center gap-2 px-4 pb-3 pt-2">
        {onBack ? (
          <Button variant="ghost" size="sm" isIconOnly accessibilityLabel="Back" onPress={onBack}>
            <Icon icon={ChevronLeft} tone="foreground" />
          </Button>
        ) : null}
        <View className="flex-1">
          <Text className="font-sans text-lg font-semibold text-foreground" numberOfLines={1}>{title}</Text>
          {sub ? <Text className="font-sans text-sm text-muted" numberOfLines={1}>{sub}</Text> : null}
        </View>
        <CloseButton onPress={onClose} />
      </View>
      <ScrollView ref={scrollRef} className="flex-1" contentContainerClassName="gap-2 px-4 pb-6" keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        {children}
      </ScrollView>
      {footer ? <View className="px-4 pb-4 pt-2">{footer}</View> : null}
    </View>
  )
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  const items = Array.isArray(children) ? children : [children]
  return (
    <View className="mt-3 gap-1.5">
      <Text className="px-1 font-sans text-xs font-medium uppercase text-muted">{label}</Text>
      <ListGroup>
        {items.map((c, i) => (
          <View key={i}>
            {i > 0 ? <Separator className="mx-4" /> : null}
            {c}
          </View>
        ))}
      </ListGroup>
    </View>
  )
}

function Row({ icon, title, sub, right, next, onPress }: { icon: LucideIcon; title: string; sub?: string; right?: string; next?: boolean; onPress: () => void }) {
  return (
    <ListGroup.Item onPress={onPress}>
      <ListGroup.ItemPrefix>
        <Icon icon={icon} />
      </ListGroup.ItemPrefix>
      <ListGroup.ItemContent>
        <ListGroup.ItemTitle>{title}</ListGroup.ItemTitle>
        {sub ? <ListGroup.ItemDescription>{sub}</ListGroup.ItemDescription> : null}
      </ListGroup.ItemContent>
      {right ? <Text className="font-sans text-sm text-muted">{right}</Text> : null}
      {next ? <ListGroup.ItemSuffix /> : null}
    </ListGroup.Item>
  )
}
