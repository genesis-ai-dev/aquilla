'use no memo'
// Record over (the Station's "Record over from the playhead"): a bottom sheet that records from the microphone and
// makes the take again — its start up to the playhead, then the new recording (and, when a part was chosen, the
// take's end after that part). The website does this as delete + insert, then renders the take; here the phone
// renders it (native renderWav, 48 kHz WAV) and keeps it as a new version that uploads like any take, so it works
// offline. The old version goes, and Undo brings it back. Controls sit at the bottom of the sheet.

import { Button, type BottomSheetRef } from 'heroui-native'
import { Mic, RotateCcw, Square } from 'lucide-react-native'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { recordOverParts } from '../../data/transcribe'
import type { Take } from '../../data/audio'
import { deleteFile, filePeaks, fileSize, player, projectRecordingsDir, transcribeGlue } from '../../platform/audio'
import { useAudio, useSession } from '../../state/app'
import { Icon } from '../Icon'
import { Hint } from '../rows'
import { Sheet } from '../Sheet'
import { notify } from '../toast'
import { useRecorder, type Recorded } from './useRecorder'
import { LiveWave } from './Wave'

export function RecordOverSheet({ sheetRef, take, fromSec, untilSec, onMade }: { sheetRef: React.RefObject<BottomSheetRef | null>; take: Take; fromSec: number; untilSec?: number; onMade: (takeId: string) => void }) {
  const audio = useAudio()
  const session = useSession()
  const [got, setGot] = useState<Recorded | undefined>()
  const [working, setWorking] = useState(false)
  const [why, setWhy] = useState<string | undefined>()
  const R = useRecorder(audio.settings, (r) => setGot(r), (m) => notify(`Stopped at ${m} minutes, the longest one take can be.`), () => take.lineId)
  const busy = R.phase === 'rec' || R.phase === 'count' || R.phase === 'saving'
  const what = untilSec !== undefined ? `${fromSec.toFixed(2)}–${untilSec.toFixed(2)} s` : `${fromSec.toFixed(2)} s to the end`

  const throwAway = () => {
    if (got) deleteFile(got.file)
    setGot(undefined)
  }
  const keep = async () => {
    if (!got) return
    const glue = transcribeGlue()
    const source = audio.source(take)
    if (!glue.render) return setWhy('This phone’s app can’t join recordings yet. Update the app.')
    if (!source) return setWhy('The take’s sound can’t be reached right now. Try again when you’re online.')
    setWorking(true)
    setWhy(undefined)
    const dir = projectRecordingsDir(session.open.kind === 'open' ? session.open.projectId : undefined)
    const out = `${dir}/over-${Date.now().toString(36)}.wav`
    try {
      player.stop()
      const durationSec = await glue.render(recordOverParts(take, source, got.file, fromSec, untilSec), 48000, out)
      const peaks = (await filePeaks(out, 120)) ?? got.peaks
      const made = audio.recordOver(take.id, { file: out, format: 'wav', durationSec, sizeBytes: fileSize(out), peaks }, `Recorded over ${what} on a phone`)
      if (!made) throw new Error('Recording over is for Contributors and up.')
      deleteFile(got.file)
      setGot(undefined)
      void sheetRef.current?.dismiss()
      notify(`${take.name} recorded over from ${fromSec.toFixed(2)} s. Approvals start again: the sound changed.`, made.undo)
      onMade(made.take.id)
    } catch (e) {
      deleteFile(out)
      setWhy(e instanceof Error ? e.message : 'The recordings couldn’t be joined.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <Sheet
      sheetRef={sheetRef}
      title="Record over"
      sub={`${take.name}, ${what}`}
      detents={['auto']}
      onDismissed={() => {
        if (R.phase === 'rec' || R.phase === 'count') R.cancel()
        throwAway()
      }}
      footer={
        got ? (
          <>
            <Button variant="secondary" className="flex-1" isDisabled={working} onPress={throwAway}>
              <Icon icon={RotateCcw} size={18} tone="foreground" />
              <Button.Label>Again</Button.Label>
            </Button>
            <Button className="flex-1" isDisabled={working} onPress={() => void keep()}>
              {working ? 'Joining…' : 'Keep it'}
            </Button>
          </>
        ) : R.phase === 'rec' ? (
          <Button className="flex-1 bg-danger" onPress={() => void R.stop()}>
            <Icon icon={Square} size={18} tone="danger-foreground" />
            <Button.Label>Stop</Button.Label>
          </Button>
        ) : R.phase === 'count' ? (
          <Button variant="secondary" className="flex-1" onPress={() => R.cancelCount()}>
            {`Starting in ${R.count}… Cancel`}
          </Button>
        ) : (
          <Button className="flex-1 bg-audio" isDisabled={busy} onPress={() => void R.start()}>
            <Icon icon={Mic} size={18} tone="audio-foreground" />
            <Button.Label>Record</Button.Label>
          </Button>
        )
      }
    >
      {R.phase === 'rec' || R.phase === 'count' || got ? (
        <View className="rounded-2xl bg-surface px-3 py-3">
          <LiveWave levels={R.levels.current} elapsed={got ? got.durationSec : R.elapsed} height={64} />
          <Text className="mt-1 font-sans text-sm leading-5 text-muted">{got ? `New recording, ${got.durationSec.toFixed(1)} s` : `${R.elapsed.toFixed(1)} s`}</Text>
        </View>
      ) : null}
      {why ? <Text className="font-sans text-sm leading-5 text-danger">{why}</Text> : null}
      {R.problem ? <Text className="font-sans text-sm leading-5 text-danger">{R.problem === 'denied' || R.problem === 'blocked' ? 'The microphone isn’t allowed. Allow it in the phone’s settings for Aquilla.' : 'The microphone couldn’t start.'}</Text> : null}
      <Hint>{untilSec !== undefined ? 'The take’s start and end stay; the chosen part is replaced by what you record.' : 'The take’s start stays; everything after the playhead is replaced by what you record.'}</Hint>
    </Sheet>
  )
}
