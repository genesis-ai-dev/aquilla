// What the batch audio dialog offers, and that its count is the run's count:
// both read the list built here.
import { describe, expect, it } from "vitest"
import type { ProjectRecord } from "@/lib/parsers/types"
import { WHOLE_BOOK } from "@/lib/review/batch-scope"
import { ROLE } from "@/lib/sync/role-policy"
import {
  audioSignatureCopy,
  listBatchAudioTakes,
  offeredBatchAudioCount,
  selectBatchAudio,
  type BatchAudioChoices,
  type BatchAudioLine,
  type BatchAudioRules,
} from "./batch-audio-summary"

type Attachment = NonNullable<BatchAudioLine["attachments"]>[string]

const line = (id: string, over: Partial<Attachment> | null = {}, more: Partial<BatchAudioLine> = {}): BatchAudioLine => ({
  id,
  fileId: "f1",
  group: "GEN 1:1",
  ...(over ? {
    attachments: { [`${id}-take`]: { slot: "recording", validatorCount: over.validators?.length ?? 0, ...over } },
    selectedBySlot: { recording: `${id}-take` },
  } : {}),
  ...more,
})

const rules = (
  level: number = ROLE.REVIEWER,
  project: Partial<ProjectRecord> = {},
  more: Partial<BatchAudioRules> = {},
): BatchAudioRules => ({
  project: { syncRole: { level, name: "r", source: "server", fetchedAt: "2026-01-01T00:00:00Z" }, ...project },
  username: "ana",
  myScopes: [],
  activeLane: "fr",
  ...more,
})

const all: BatchAudioChoices = {
  includeNeedsValidation: true,
  includeValidatedByOthers: true,
  includeGeneratedVoices: true,
  chapter: WHOLE_BOOK,
}
const defaults: BatchAudioChoices = { ...all, includeGeneratedVoices: false }
const standing = (over: Partial<Attachment>, r = rules()) => listBatchAudioTakes([line("a", over)], r)[0]?.standing

describe("listBatchAudioTakes", () => {
  it("has nothing for a line without a recording", () => {
    expect(listBatchAudioTakes([line("a", null)], rules())).toEqual([])
  })

  it("splits on whether somebody else has validated the take", () => {
    expect(standing({})).toBe("needsValidation")
    expect(standing({ validators: ["bo"] })).toBe("validatedByOthers")
    expect(standing({ validators: ["bo", "ana"] })).toBe("alreadyMine")
  })

  // AQU-2733: the vote the app cast when you recorded it is not your verdict.
  it("offers a take carrying only your automatic vote, as one nobody else has validated", () => {
    expect(standing({ validators: ["ana"], autoValidators: ["ana"] })).toBe("needsValidation")
    expect(standing({ validators: ["ana", "bo"], autoValidators: ["ana"] })).toBe("validatedByOthers")
  })

  it("measures a project that needs two validations against two", () => {
    const two = rules(ROLE.REVIEWER, { validationCountAudio: 2 })
    expect(standing({ validators: ["bo"] }, two)).toBe("needsValidation")
    expect(standing({ validators: ["bo", "cy"] }, two)).toBe("validatedByOthers")
  })

  // So the default run never grows past what the old one did.
  it("keeps a generated voice apart whoever has validated it", () => {
    expect(standing({ voiceId: "v1" })).toBe("generatedVoice")
    expect(standing({ voiceId: "v1", validators: ["bo"] })).toBe("generatedVoice")
    expect(standing({ voiceId: "v1", validators: ["ana"] })).toBe("alreadyMine")
  })

  it("names why a take is not offered", () => {
    const noSelf = rules(ROLE.REVIEWER, { allowSelfValidationAudio: false })
    expect(standing({ recordedBy: "ana" }, noSelf)).toBe("ownRecording")
    expect(standing({}, rules(ROLE.REVIEWER, { validationNamedUsersAudio: ["bo"] }))).toBe("notAllowed")
    expect(standing({}, rules(ROLE.REVIEWER, {}, {
      myScopes: [{ kind: "file", value: "another-file" }],
    }))).toBe("outOfScope")
  })
})

describe("selectBatchAudio", () => {
  const takes = listBatchAudioTakes([
    line("new", {}),
    line("seen", { validators: ["bo"] }),
    line("tts", { voiceId: "v1" }),
    line("later", {}, { group: "GEN 2:1" }),
  ], rules())
  const ids = (choices: BatchAudioChoices, level: number = ROLE.REVIEWER) =>
    selectBatchAudio(takes, choices, level).map((take) => take.cellId)

  it("leaves generated voices out until they are asked for", () => {
    expect(ids(defaults)).toEqual(["new", "seen", "later"])
    expect(ids(all)).toEqual(["new", "seen", "tts", "later"])
  })

  it("takes one kind at a time", () => {
    expect(ids({ ...defaults, includeValidatedByOthers: false })).toEqual(["new", "later"])
    expect(ids({ ...defaults, includeNeedsValidation: false })).toEqual(["seen"])
  })

  it("stops at the chosen chapter", () => {
    expect(ids({ ...all, chapter: "GEN 2" })).toEqual(["later"])
    expect(ids({ ...all, chapter: "GEN 1" })).toEqual(["new", "seen", "tts"])
  })

  // The box is disabled for them; the run must not trust only the box.
  it("never sweeps up generated voices for a contributor", () => {
    expect(ids(all, ROLE.CONTRIBUTOR)).toEqual(["new", "seen", "later"])
  })
})

describe("offeredBatchAudioCount", () => {
  it("counts generated voices only for someone who may include them", () => {
    const takes = listBatchAudioTakes([line("tts", { voiceId: "v1" })], rules())
    expect(offeredBatchAudioCount(takes, ROLE.REVIEWER)).toBe(1)
    expect(offeredBatchAudioCount(takes, ROLE.CONTRIBUTOR)).toBe(0)
  })

  it("is zero when every take is already yours", () => {
    const takes = listBatchAudioTakes([line("a", { validators: ["ana"] })], rules())
    expect(offeredBatchAudioCount(takes, ROLE.REVIEWER)).toBe(0)
  })
})

describe("audioSignatureCopy", () => {
  it("talks about a signature still needed only when a project needs more than one", () => {
    expect(audioSignatureCopy(1).label).toBe("editor.batchAudio.includeUnsigned")
    expect(audioSignatureCopy(2).label).toBe("editor.batchAudio.includeStillShort")
  })
})
