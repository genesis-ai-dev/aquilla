// AQU-1978: the cast roster's language list comes from the lane ROWS.
//
// It read the retired `targetLanes` / `archivedLanes` settings keys, which are
// absent on a project made since AQU-1594 — so the roster offered only the open
// lane's language — and which hold TAGS, so a lane tagged with its own id was
// offered as the language "a3f09c1e".

import { describe, it, expect, vi } from "vitest"
import { fireEvent, render } from "@testing-library/react"
import type { ProjectRecord } from "@/lib/parsers/types"
import type { ProjectTtsApi } from "@/hooks/useProjectTts"
import { ROLE } from "@/lib/frontier/roles"

const panelProps = vi.hoisted(() => [] as Array<Record<string, unknown>>)
vi.mock("../VoiceLibraryPanel", () => ({
  VoiceLibraryPanel: (props: Record<string, unknown>) => {
    panelProps.push(props)
    return null
  },
}))

import { VoiceSidebar } from "./VoiceSidebar"

const tts = { settings: {}, allVoices: [], saveTts: vi.fn(), castStats: new Map() } as unknown as ProjectTtsApi

describe("VoiceSidebar (AQU-1978)", () => {
  it("offers the live target lanes' languages, in switcher order, from the rows", () => {
    const project = {
      id: "p1",
      // What a new project still carries at the project level: nothing.
      targetLanguage: "",
      lanes: [
        { id: "src00001", role: "source", language: "English", name: null, langCode: null, legacyTag: null, position: 0, archivedAt: null },
        { id: "a3f09c1e", role: "target", language: "Portuguese", name: null, langCode: null, legacyTag: "a3f09c1e", position: 1, archivedAt: null },
        { id: "spa00001", role: "target", language: "Spanish", name: null, langCode: null, legacyTag: "Spanish", position: 0, archivedAt: null },
        { id: "frc00001", role: "target", language: "French", name: null, langCode: null, legacyTag: "French", position: 2, archivedAt: "2026-10-01" },
      ],
    } as unknown as ProjectRecord
    render(
      <VoiceSidebar
        cells={[]}
        project={project}
        projectId="p1"
        tts={tts}
        session={null}
        username="sam"
        targetLanguage="Spanish"
      />,
    )
    const props = panelProps.at(-1)!
    expect(props.targetLanguage).toBe("Spanish")
    expect(props.targetLanes).toEqual(["Spanish", "Portuguese"])
    expect(props.archivedLanes).toBeUndefined()
  })
})

// AQU-2038: the roster writes the WHOLE library back (AQU-2037) but draws — and
// passes back with every write — the LANE's starred default, because `saveTts`
// routes that key to the lane. The project-wide default here would be the
// wrong star, and the next voice edit would move the lane's star back onto it.
describe("VoiceSidebar (AQU-2038)", () => {
  it("hands the roster the whole library with the lane's starred default", () => {
    const project = { id: "p1", targetLanguage: "", lanes: [] } as unknown as ProjectRecord
    const narrator = { id: "v-narrator", name: "Narrator" }
    const sam = { id: "v-sam", name: "Samoan reader", laneId: "lane-sm" }
    const ara = { id: "v-ara", name: "Arabic reader", laneId: "lane-ar" }
    const settings = { voices: [narrator, sam, ara], defaultVoiceId: narrator.id }
    const laneTts = {
      settings,
      // The lane view: lane-ar's voices only, and its own star.
      laneSettings: { voices: [narrator, ara], defaultVoiceId: ara.id },
      allVoices: settings.voices,
      saveTts: vi.fn(),
      castStats: new Map(),
    } as unknown as ProjectTtsApi
    render(
      <VoiceSidebar
        cells={[]}
        project={project}
        projectId="p1"
        tts={laneTts}
        session={null}
        username="sam"
        laneId="lane-ar"
      />,
    )
    const props = panelProps.at(-1)!
    const panelSettings = props.settings as { voices: Array<{ id: string }>; defaultVoiceId?: string }
    expect(panelSettings.voices.map((v) => v.id)).toEqual([narrator.id, sam.id, ara.id])
    expect(panelSettings.defaultVoiceId).toBe(ara.id)
    expect(props.laneId).toBe("lane-ar")
  })
})

// AQU-2811: clicking off a clip on the timeline drops it from the rail. The
// rail must not stay on that clip's inspector (or go blank): it lands on Make
// speech. The inspector's own back arrow still goes to the roster.
vi.mock("./inspector/ClipInspector", () => ({
  ClipInspector: ({ onBack }: { onBack: () => void }) => (
    <button type="button" data-testid="clip-inspector" onClick={onBack}>inspector</button>
  ),
}))
vi.mock("./inspector/MakeSpeechPanel", () => ({
  MakeSpeechPanel: () => <div data-testid="make-speech-panel" />,
}))
vi.mock("@/hooks/useCustomVoiceStatus", () => ({ useCustomVoiceStates: () => new Map() }))

describe("VoiceSidebar click-off (AQU-2811)", () => {
  const project = { id: "p1", targetLanguage: "", lanes: [] } as unknown as ProjectRecord
  const railTts = { settings: {}, laneSettings: {}, voices: [], allVoices: [], saveTts: vi.fn(), castStats: new Map() } as unknown as ProjectTtsApi
  const makeSpeech = {
    lines: [],
    selectedCellIds: [],
    actions: {} as never,
    picked: [],
    onClearPicked: vi.fn(),
    onLineState: vi.fn(),
  }
  const clipFor = (onClose = vi.fn()) => ({
    cell: { id: "c1" } as never,
    audioId: "a1",
    fileId: "f1",
    busy: false,
    loadTake: vi.fn(),
    onRegenerate: vi.fn(),
    onPickVoice: vi.fn(),
    onClose,
  })
  const rail = (clip: ReturnType<typeof clipFor> | null, withSpeech = true) => (
    <VoiceSidebar
      cells={[]}
      project={project}
      projectId="p1"
      tts={railTts}
      session={null}
      username="sam"
      fileId="f1"
      clip={clip}
      makeSpeech={withSpeech ? makeSpeech : undefined}
    />
  )

  it("falls back to Make speech when the clip is deselected", () => {
    const { rerender, queryByTestId } = render(rail(clipFor()))
    expect(queryByTestId("clip-inspector")).not.toBeNull()
    rerender(rail(null))
    expect(queryByTestId("clip-inspector")).toBeNull()
    expect(queryByTestId("make-speech-panel")).not.toBeNull()
  })

  it("goes back to the roster from the inspector's back arrow", () => {
    const onClose = vi.fn()
    const { rerender, getByTestId, queryByTestId } = render(rail(clipFor(onClose)))
    fireEvent.click(getByTestId("clip-inspector"))
    expect(onClose).toHaveBeenCalledTimes(1)
    rerender(rail(null))
    expect(queryByTestId("make-speech-panel")).toBeNull()
    expect(queryByTestId("make-speech-open")).not.toBeNull()
  })

  it("shows the roster when Make speech is not offered", () => {
    const { rerender, queryByTestId } = render(rail(clipFor(), false))
    rerender(rail(null, false))
    expect(queryByTestId("clip-inspector")).toBeNull()
    expect(queryByTestId("make-speech-panel")).toBeNull()
  })
})

// AQU-2698: the project's ElevenLabs model sits above the roster. It is a
// project-wide setting, and the server refuses a project lead's save of one
// (leadMaySaveTtsSettings), so offering it to a lead would be a picker whose
// choice silently rolls back.
describe("VoiceSidebar project model (AQU-2698)", () => {
  const mazen = { id: "mazen", name: "Mazen", provider: "elevenlabs", elevenLabs: { voiceId: "el1" } }
  const narrator = { id: "narrator", name: "Narrator" }
  const sidebar = (level: number | undefined, voices: object[]) => (
    <VoiceSidebar
      cells={[]}
      project={{ id: "p1", targetLanguage: "", lanes: [], ...(level == null ? {} : { syncRole: { level } }), projectLeadsManageVoices: true } as unknown as ProjectRecord}
      projectId="p1"
      tts={{ settings: { voices, elevenLabsModel: "eleven_v3" }, laneSettings: {}, voices, allVoices: voices, saveTts: vi.fn(), castStats: new Map() } as unknown as ProjectTtsApi}
      session={null}
      username="sam"
    />
  )

  it("shows the project's model to a maintainer once the project has an ElevenLabs voice", () => {
    const { getByTestId } = render(sidebar(ROLE.MAINTAINER, [narrator, mazen]))
    expect(getByTestId("elevenlabs-project-model")).toHaveTextContent("Eleven v3")
  })

  it("is not offered to a project lead, or on a project with no ElevenLabs voice", () => {
    expect(render(sidebar(ROLE.PROJECT_LEAD, [narrator, mazen])).queryByTestId("elevenlabs-project-model")).toBeNull()
    expect(render(sidebar(ROLE.MAINTAINER, [narrator])).queryByTestId("elevenlabs-project-model")).toBeNull()
  })
})
