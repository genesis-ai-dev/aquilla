// The editor's Audio-lens left rail: the CAST STUDIO. A show translating its
// subtitles often has only ONE voice actor; "Cast" is how that single actor
// becomes MANY distinct characters. This rail is the calm cast roster
// (VoiceLibraryPanel). Crafting a voice from the panel's "New voice" button
// still happens inside that roster's modal. Training from a line's take is
// hosted at the workspace root (CloneVoiceModalHost) so
// the modal opens in place without the Voices tab having to be mounted.
//
// AQU-2577: the rail is also where one clip is looked at and worked on. While a
// speech clip is selected on the timeline it shows the clip inspector in the
// roster's place; "New voice" opens the Add a voice panel; and Make speech is
// one button above the roster. Each has a back arrow to the roster.
//
// AQU-2811: clicking off the clip on the timeline closes the inspector and
// lands on Make speech (rail-view.ts), not a stale inspector.

import { useMemo, useState } from "react"
import { AudioLines } from "lucide-react"
import { VoiceLibraryPanel } from "../VoiceLibraryPanel"
import { Button } from "@/components/ui/button"
import { AddVoicePanel, type MakeVoiceMode } from "./inspector/AddVoicePanel"
import { ClipInspector } from "./inspector/ClipInspector"
import { MakeSpeechPanel, type MakeSpeechLine, type MakeSpeechTextActions } from "./inspector/MakeSpeechPanel"
import { viewAfterClipLeaves, type RailView } from "./rail-view"
import { useI18n, useT } from "@/lib/i18n/I18nProvider"
import { useElevenLabsKey } from "@/lib/audio/elevenlabs/key"
import { isElevenLabsVoice, projectElevenLabsModel } from "@/lib/audio/elevenlabs/settings"
import { ROLE } from "@/lib/frontier/roles"
import { ElevenLabsProjectModel } from "./elevenlabs/ElevenLabsProjectModel"
import { voiceBlocker, voiceUsableContext } from "@/lib/audio/voice-usable"
import { useCustomVoiceStates } from "@/hooks/useCustomVoiceStatus"
import { useTimelineSelection } from "@/lib/audio/timeline-selection"
import { canManageVoices } from "@/lib/audio/voice-permission"
import { upsertVoice } from "@/lib/audio/voices"
import type { MakeSpeechActions, MakeSpeechLineState, MakeSpeechSource } from "@/lib/audio/make-speech"
import type { CodexCellAttachment } from "@/lib/codex-editor/types"
import { liveTargetLaneLanguages } from "@/lib/lanes/lane-language"
import type { ProjectTtsApi } from "@/hooks/useProjectTts"
import type { CellData } from "@/hooks/useCells"
import type { FrontierSession } from "@/lib/frontier/types"
import type { LineDelivery, ProjectRecord as Project, Voice } from "@/lib/parsers/types"

interface VoiceSidebarProps {
  cells: CellData[]
  project: Project
  projectId: string
  /** The useProjectTts return — settings, voices, writers, cast stats. */
  tts: ProjectTtsApi
  session: FrontierSession | null
  username: string
  targetLanguage?: string
  fileId?: string | null
  /** AQU-2037: the open target lane's row id — the roster lists this lane's
   *  voices, and a voice made here is stamped with it. */
  laneId?: string | null
  /**
   * AQU-2041. When omitted, the project's own switch is used. The workspace
   * passes false when the open lane is not one this lead can write.
   */
  leadsManageVoices?: boolean
  /** COMEANDSEE batch 2 (M5): "Import character sheet" under New voice. */
  onImportCharacters?: () => void
  canImportCharacters?: boolean
  /** AQU-2577: the speech clip selected on the timeline, shown in the inspector. */
  clip?: {
    cell: CellData
    audioId: string
    fileId: string
    /** The line is being generated or re-voiced right now. */
    busy: boolean
    loadTake: (att: CodexCellAttachment) => Promise<Blob>
    onRegenerate: () => void
    onPickVoice: (voiceId: string) => void
    onTrainFromTake?: () => void
    onClose: () => void
  } | null
  /** AQU-2577: what Make speech runs on and with. Absent: the button is not offered. */
  makeSpeech?: {
    lines: MakeSpeechLine[]
    /** The lines selected on the timeline, in file order. */
    selectedCellIds: readonly string[]
    actions: MakeSpeechSource<MakeSpeechActions & Partial<MakeSpeechTextActions>>
    /** The lines picked on the timeline (their sparkles). */
    picked: readonly string[]
    onClearPicked: () => void
    onLineState: (cellId: string, state: MakeSpeechLineState) => void
  }
}

export function VoiceSidebar({
  project, projectId, tts, session, username,
  targetLanguage, fileId, cells, laneId, leadsManageVoices, clip, makeSpeech,
  onImportCharacters, canImportCharacters,
}: VoiceSidebarProps) {
  const t = useT()
  const { locale } = useI18n()
  // The lane's language as a person reads it ("Arabic"), where the tag is one the browser knows.
  const languageLabel = useMemo(() => {
    if (!targetLanguage) return undefined
    try {
      return new Intl.DisplayNames([locale], { type: "language" }).of(targetLanguage) ?? targetLanguage
    } catch {
      return targetLanguage
    }
  }, [targetLanguage, locale])
  const [view, setView] = useState<RailView>("cast")
  // AQU-2811: when the inspected clip goes away, pick the view it leaves for.
  // The back arrow names the clip it closed; any other exit is a click-off.
  const clipKey = clip ? `${clip.cell.id}:${clip.audioId}` : null
  const [shownClipKey, setShownClipKey] = useState(clipKey)
  const [closedByBack, setClosedByBack] = useState<string | null>(null)
  if (clipKey !== shownClipKey) {
    setShownClipKey(clipKey)
    if (clipKey === null && shownClipKey !== null) {
      setView((cur) => viewAfterClipLeaves(cur, {
        byBackArrow: closedByBack === shownClipKey,
        makeSpeechOffered: Boolean(makeSpeech),
      }))
      setClosedByBack(null)
    }
  }
  const [createRequest, setCreateRequest] = useState<{ mode: MakeVoiceMode; seq: number } | null>(null)
  const canEdit = canManageVoices(project.syncRole?.level ?? null, leadsManageVoices ?? project.projectLeadsManageVoices === true)
  const laneVoices = tts.voices
  // AQU-2698: the project's ElevenLabs model, for whoever may change a
  // project-wide voice setting, once the project has an ElevenLabs voice.
  const showProjectModel = (project.syncRole?.level == null || project.syncRole.level >= ROLE.MAINTAINER)
    && tts.allVoices.some(isElevenLabsVoice)
  // Every line selected on the timeline; the workspace only knows the primary one.
  const timelineSelection = useTimelineSelection()
  // Which voices can speak this lane's lines now; Make speech won't offer the rest.
  const elevenLabsKey = useElevenLabsKey()
  const customStates = useCustomVoiceStates(makeSpeech ? laneVoices : [], { projectId, fileId, session })
  const blockerOf = useMemo(() => {
    const ctx = voiceUsableContext(tts.settings, {
      hasElevenLabsKey: Boolean(elevenLabsKey),
      laneLanguage: targetLanguage,
      customState: (voice) => customStates.get(voice.id),
    })
    return (voice: Voice) => voiceBlocker(voice, ctx)
  }, [tts.settings, elevenLabsKey, targetLanguage, customStates])
  const makeNew = (mode: MakeVoiceMode) => {
    setView("cast")
    setCreateRequest((cur) => ({ mode, seq: (cur?.seq ?? 0) + 1 }))
  }
  // `username` is part of the rail's contract (the studio is project-scoped)
  // but the cast roster reads everything else it needs off `tts`.
  // AQU-365: `project.syncRole?.level` gates character CRUD in VoiceLibraryPanel.
  void username
  // AQU-1978: the languages the roster offers come from the lane ROWS — the
  // live target lanes, in switcher order. `targetLanes` / `archivedLanes` are
  // retired settings keys (AQU-1594/1595): absent on a new project, and tags
  // rather than languages on a lane tagged with its own id. Archived lanes are
  // already left out, so no archive list is passed on.
  const laneLanguages = useMemo(() => liveTargetLaneLanguages(project.lanes), [project.lanes])
  // AQU-2038: the roster's star is the LANE's default, while its voice list
  // stays the whole library — a write from the panel carries every voice back
  // (AQU-2037), and `saveTts` routes the `defaultVoiceId` it sends to this
  // lane's own star. Handing it the project-wide default instead would draw
  // the wrong star and move the lane's star back on the next voice edit.
  const panelSettings = useMemo(
    () => (tts.settings ? { ...tts.settings, defaultVoiceId: tts.laneSettings?.defaultVoiceId } : tts.settings),
    [tts.settings, tts.laneSettings],
  )

  const frame = (panel: React.ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-hidden rounded-xl border bg-background">{panel}</div>
    </div>
  )

  if (view === "add") {
    return frame(
      <AddVoicePanel
        projectId={projectId}
        fileId={fileId}
        session={session}
        voices={tts.allVoices}
        language={targetLanguage}
        languageLabel={languageLabel}
        canEdit={canEdit}
        onBack={() => setView("cast")}
        onAdd={async (voice) => {
          const next = upsertVoice(tts.allVoices, voice, tts.laneSettings?.defaultVoiceId)
          await tts.saveTts({ voices: next.voices, defaultVoiceId: next.defaultVoiceId })
        }}
        onMakeNew={makeNew}
      />,
    )
  }
  // AQU-2577: the delivery set in Make speech stays on the lines it ran on.
  const saveDelivery = (cellIds: readonly string[], delivery: LineDelivery) => {
    if (!canEdit) return
    return tts.saveTts({
      lineDelivery: { ...(tts.laneSettings?.lineDelivery ?? {}), ...Object.fromEntries(cellIds.map((id) => [id, delivery])) },
    })
  }
  // Lines picked on the timeline come first: the rail is about what was just clicked.
  const pickedLines = makeSpeech?.picked ?? []
  if (makeSpeech && pickedLines.length > 0) {
    return frame(
      <MakeSpeechPanel
        projectId={projectId}
        voices={laneVoices}
        lines={makeSpeech.lines}
        selectedCellIds={timelineSelection.length > 0 ? timelineSelection : makeSpeech.selectedCellIds}
        picked={pickedLines}
        actions={makeSpeech.actions}
        onSaveDelivery={saveDelivery}
        onLineState={makeSpeech.onLineState}
        blockerOf={blockerOf}
        projectModelId={projectElevenLabsModel(tts.settings)}
        onBack={() => { makeSpeech.onClearPicked(); setView("cast") }}
      />,
    )
  }
  if (clip && fileId) {
    return frame(
      <ClipInspector
        key={`${clip.cell.id}:${clip.audioId}`}
        cell={clip.cell}
        audioId={clip.audioId}
        settings={tts.laneSettings}
        allVoices={tts.allVoices}
        voices={laneVoices}
        projectId={projectId}
        fileId={clip.fileId}
        session={session}
        language={targetLanguage}
        canEdit={canEdit}
        busy={clip.busy}
        onBack={() => { setClosedByBack(clipKey); clip.onClose() }}
        onSaveSettings={tts.saveTts}
        loadTake={clip.loadTake}
        onRegenerate={clip.onRegenerate}
        onPickVoice={clip.onPickVoice}
        onTrainFromTake={clip.onTrainFromTake}
        onAddVoice={() => setView("add")}
      />,
    )
  }
  if (view === "speech" && makeSpeech) {
    return frame(
      <MakeSpeechPanel
        projectId={projectId}
        voices={laneVoices}
        lines={makeSpeech.lines}
        selectedCellIds={timelineSelection.length > 0 ? timelineSelection : makeSpeech.selectedCellIds}
        picked={pickedLines}
        actions={makeSpeech.actions}
        onSaveDelivery={saveDelivery}
        onLineState={makeSpeech.onLineState}
        blockerOf={blockerOf}
        projectModelId={projectElevenLabsModel(tts.settings)}
        onBack={() => setView("cast")}
      />,
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {makeSpeech && (
        <Button type="button" variant="outline" className="w-full shrink-0" onClick={() => setView("speech")} data-testid="make-speech-open">
          <AudioLines data-icon="inline-start" />
          {t("audio.makeSpeech.title")}
        </Button>
      )}
      {showProjectModel && (
        <ElevenLabsProjectModel settings={tts.settings} allVoices={tts.allVoices} onSaveSettings={tts.saveTts} />
      )}
      <div className="min-h-0 flex-1 overflow-hidden rounded-xl border bg-background">
        <div className="h-full w-full overflow-x-hidden">
          <VoiceLibraryPanel
            onNewVoice={() => setView("add")}
            createRequest={createRequest}
            settings={panelSettings}
            laneId={laneId}
            onSettingsChange={tts.saveTts}
            targetLanguage={targetLanguage}
            targetLanes={laneLanguages}
            projectId={projectId}
            fileId={fileId}
            session={session}
            castStats={tts.castStats}
            cells={cells}
            roleLevel={project.syncRole?.level ?? null}
            leadsManageVoices={leadsManageVoices ?? project.projectLeadsManageVoices === true}
            onImportCharacters={onImportCharacters}
            canImportCharacters={canImportCharacters}
          />
        </div>
      </div>
    </div>
  )
}
