'use no memo'
// The React Compiler would cache what this reads from the session store, whose objects never change identity; it
// re-renders on every store change instead (useSession subscribes).

// Open Bible Stories as new source text (Dec 16), the website's importer on a phone: one page saying what comes in,
// then the stories come down from Door43 (data/obs.ts) and go to the server as one file, a line per frame with its
// picture.

import { Button, Card, Spinner } from 'heroui-native'
import { BookImage } from 'lucide-react-native'
import { useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { Stopped } from '../../data/limit'
import { obsFile } from '../../data/obs'
import { importFileOf } from '../../data/sourceParse'
import { useSession } from '../../state/app'
import { Icon } from '../Icon'
import { Hint } from '../rows'
import { notify } from '../toast'
import { plural } from './logic'
import { DoneMessage, Footer, ImportHeader, StepBar, useHardwareBack } from './StepBar'

const STEPS = ['Stories', 'Done'] as const

export function ObsImport({ projectId, onBack }: { projectId: string; onBack: () => void }) {
  const session = useSession()
  const [sending, setSending] = useState<string | undefined>(undefined)
  const [done, setDone] = useState<{ lines: number; shown: boolean } | undefined>(undefined)
  const name = session.projectById(projectId)?.name ?? ''
  // The download from Door43 can be stopped by going back; sending to the server can't
  const download = useRef<AbortController | undefined>(undefined)
  const [downloading, setDownloading] = useState(false)
  const back = () => (downloading ? download.current?.abort() : onBack())
  useHardwareBack(!sending || downloading, back)

  const send = async () => {
    setSending('Downloading the stories…')
    const ac = new AbortController()
    download.current = ac
    setDownloading(true)
    try {
      const parsed = await obsFile((p) => setSending(`Downloading story ${Math.min(p.done + 1, p.total)} of ${p.total}…`), undefined, ac.signal)
      setDownloading(false)
      setSending('Sending…')
      const r = await session.importFiles(projectId, [importFileOf(parsed)])
      setDone({ lines: r.count, shown: r.shown })
    } catch (e) {
      if (!(e instanceof Stopped)) notify(e instanceof Error ? e.message : 'The stories didn’t come in.')
    } finally {
      setDownloading(false)
      download.current = undefined
      setSending(undefined)
    }
  }

  return (
    <View className="flex-1 bg-background">
      <ImportHeader title="Open Bible Stories" sub={name} onBack={sending && !downloading ? undefined : back} />
      <StepBar steps={STEPS} at={done ? 1 : 0} />
      <ScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pb-8 pt-1">
        {done ? (
          <DoneMessage title={`${plural(done.lines, 'frame')} imported`}>
            {done.shown ? `Open Bible Stories is a new file in ${name}, ready to translate.` : 'It is on the server. It shows here once this phone’s changes have gone out and the project is opened again.'}
          </DoneMessage>
        ) : (
          <>
            <Card className="flex-row items-center gap-3.5">
              <Icon icon={BookImage} size={24} tone="accent" />
              <View className="min-w-0 flex-1">
                <Card.Title>The 50 stories, in English</Card.Title>
                <Card.Description>From unfoldingWord on Door43 · one line per frame, with its picture</Card.Description>
              </View>
            </Card>
            <Hint>They come in as one new file, “Open Bible Stories”.</Hint>
          </>
        )}
      </ScrollView>
      <Footer>
        {done ? (
          <Button size="lg" className="flex-1" onPress={onBack}>
            Done
          </Button>
        ) : (
          <Button size="lg" className="flex-1" isDisabled={!!sending || !session.canReach} onPress={() => void send()}>
            {sending ? <Spinner size="sm" /> : null}
            <Button.Label>{sending ?? (session.canReach ? 'Import the stories' : 'Needs a connection')}</Button.Label>
          </Button>
        )}
      </Footer>
    </View>
  )
}
