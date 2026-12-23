// AQU-490: the project policy, applied client-side so the UI never offers a
// vote the server is about to refuse — and can say why instead.
//
// The server (sync-worker route.ts) is the authority; these rules mirror it.
// Where the two could drift, the test says which way the mistake must fall.
import { describe, it, expect } from "vitest"
import {
  audioBlockedReason,
  audioEntryFromCell,
  audioValidationScope,
  audioValidationTakes,
  canValidateTake,
  lineValidationTakes,
  myTakeVote,
  takeVoteState,
} from "./audio-validation-permissions"
import type { CellAudioEntry } from "@/lib/sync/cell-audio-read-types"
import { translate } from "@/lib/i18n/translate"
import type { RoleT } from "@/lib/frontier/roles"
import { ROLE } from "@/lib/sync/role-policy"

const reason = (r: string) => `blocked:${r}`
const policy = (over: Partial<{ roleLevel: number | null; username: string }> = {}) =>
  ({ roleLevel: 400, username: "ana", ...over })

describe("audioValidationScope", () => {
  it("allows everyone when the project sets no policy", () => {
    expect(audioValidationScope({}, policy())).toEqual({ canValidate: true, reason: null })
  })

  it("applies the audio role floor", () => {
    const project = { validationRoleFloorAudio: "project_lead" as const }
    expect(audioValidationScope(project, policy({ roleLevel: 400 })).canValidate).toBe(false)
    expect(audioValidationScope(project, policy({ roleLevel: 500 })).canValidate).toBe(true)
  })

  // A local or git project has no role ladder at all, exactly as for text.
  // Reading a null level as "below every floor" would make audio validation
  // impossible offline rather than unrestricted.
  it("ignores the floor on a project with no roles", () => {
    const project = { validationRoleFloorAudio: "maintainer" as const }
    expect(audioValidationScope(project, policy({ roleLevel: null })).canValidate).toBe(true)
  })

  it("applies the audio allowlist", () => {
    const project = { validationNamedUsersAudio: ["bo"] }
    expect(audioValidationScope(project, policy()).reason).toBe("allowlist")
    expect(audioValidationScope(project, policy({ username: "bo" })).canValidate).toBe(true)
  })

  // An EMPTY list is not a list of nobody — it is the absence of a rule, the
  // same reading the server takes. Otherwise clearing the field would lock
  // the whole project out.
  it("treats an empty allowlist as no allowlist", () => {
    expect(audioValidationScope({ validationNamedUsersAudio: [] }, policy()).canValidate).toBe(true)
  })

  // AQU-2588: the server refuses an audio vote below Reviewer whatever the
  // project sets, so a project with NO minimum still has that floor. Reading
  // only the project's own minimum offered Approve to a Viewer or Commenter,
  // and the press then did nothing.
  it("refuses a Viewer or Commenter on a project that sets no minimum", () => {
    expect(audioValidationScope({}, policy({ roleLevel: ROLE.VIEWER }))).toEqual({ canValidate: false, reason: "role" })
    expect(audioValidationScope({}, policy({ roleLevel: ROLE.COMMENTER }))).toEqual({ canValidate: false, reason: "role" })
  })

  it("allows a Reviewer on a project that sets no minimum, or sets Reviewer", () => {
    expect(audioValidationScope({}, policy({ roleLevel: ROLE.REVIEWER }))).toEqual({ canValidate: true, reason: null })
    expect(audioValidationScope({ validationRoleFloorAudio: "reviewer" }, policy({ roleLevel: ROLE.REVIEWER })).canValidate).toBe(true)
  })

  it("still applies a project minimum above Reviewer", () => {
    const project = { validationRoleFloorAudio: "maintainer" as const }
    expect(audioValidationScope(project, policy({ roleLevel: ROLE.REVIEWER }))).toEqual({ canValidate: false, reason: "role" })
    expect(audioValidationScope(project, policy({ roleLevel: ROLE.PROJECT_LEAD })).canValidate).toBe(false)
    expect(audioValidationScope(project, policy({ roleLevel: ROLE.MAINTAINER })).canValidate).toBe(true)
  })

  it("refuses nothing for a project with no roles and no minimum", () => {
    expect(audioValidationScope({}, policy({ roleLevel: null }))).toEqual({ canValidate: true, reason: null })
  })

  // A Viewer below the fixed floor is refused for their role, not for a
  // named-validator list they are on or off: the server's order.
  it("names the role before the allowlist for a Viewer", () => {
    const project = { validationNamedUsersAudio: ["ana"] }
    expect(audioValidationScope(project, policy({ roleLevel: ROLE.VIEWER })).reason).toBe("role")
  })
})

describe("canValidateTake — self-validation", () => {
  const scope = { canValidate: true, reason: null } as const

  it("lets the recorder validate their own take by default", () => {
    expect(canValidateTake({ recordedBy: "ana" }, {}, scope, "ana").canValidate).toBe(true)
  })

  it("refuses the recorder when the project turns self-validation off", () => {
    const project = { allowSelfValidationAudio: false }
    expect(canValidateTake({ recordedBy: "ana" }, project, scope, "ana")).toEqual({
      canValidate: false, reason: "self",
    })
    expect(canValidateTake({ recordedBy: "bo" }, project, scope, "ana").canValidate).toBe(true)
  })

  // THE UNKNOWN RECORDER. Takes whose attach event is gone carry null, and so
  // do projects the rollout script has not reached. Unknown must never match
  // the viewer, or self-validation-off would lock everybody out of exactly the
  // oldest recordings — the ones least likely to be noticed.
  it("never reads an unknown recorder as the viewer", () => {
    const project = { allowSelfValidationAudio: false }
    expect(canValidateTake({ recordedBy: null }, project, scope, "ana").canValidate).toBe(true)
    expect(canValidateTake({ recordedBy: "" }, project, scope, "").canValidate).toBe(true)
  })

  it("keeps the project-wide refusal rather than replacing it", () => {
    const blocked = { canValidate: false, reason: "role" } as const
    expect(canValidateTake({ recordedBy: "bo" }, {}, blocked, "ana")).toEqual({
      canValidate: false, reason: "role",
    })
  })
})

// AQU-2588 (review question 2): taking back your OWN vote. The server's
// cell.audio.unvalidate applies only its Reviewer floor to that; the project's
// minimum, its named-validator list and the self-validation switch are rules
// about CASTING a vote (route.ts). So one rule on every surface: you may take
// back a vote you hold when your role reaches the unvalidate floor.
describe("taking back your own audio vote", () => {
  const entry = (validators: string[], recordedBy = "bo") =>
    ({
      attachments: { a: { audioId: "a", slot: "recording", validatorCount: validators.length, validators, recordedBy } },
      selectedBySlot: { recording: "a" },
      selectedAudioId: "a",
      selectedGeneratedVoiceAudioId: null,
      audioTimings: {},
    }) as unknown as CellAudioEntry
  const strict = {
    validationRoleFloorAudio: "maintainer" as const,
    validationNamedUsersAudio: ["cy"],
    allowSelfValidationAudio: false,
  }

  it("lets a Reviewer take theirs back below a higher minimum, off the list, on their own recording", () => {
    const [take] = audioValidationTakes(entry(["ana"], "ana"), strict, policy({ roleLevel: ROLE.REVIEWER }), reason)
    expect(take.canValidate).toBe(false)
    expect(take.canWithdraw).toBe(true)
    expect(takeVoteState(entry(["ana"], "ana"), strict, policy({ roleLevel: ROLE.REVIEWER }), "a"))
      .toEqual({ canVote: true, voted: true, auto: false })
  })

  it("refuses a Viewer or Commenter who still holds a vote from a higher role", () => {
    for (const roleLevel of [ROLE.VIEWER, ROLE.COMMENTER]) {
      const [take] = audioValidationTakes(entry(["ana"]), {}, policy({ roleLevel }), reason)
      expect(take.canWithdraw).toBe(false)
      expect(takeVoteState(entry(["ana"]), {}, policy({ roleLevel }), "a")).toEqual({ canVote: false, voted: true, auto: false })
    }
  })

  it("lets anyone take theirs back on a project with no roles", () => {
    const [take] = audioValidationTakes(entry(["ana"], "ana"), strict, policy({ roleLevel: null }), reason)
    expect(take.canWithdraw).toBe(true)
  })

  it("still offers a vote only to who may cast one, when there is none to take back", () => {
    expect(takeVoteState(entry([]), strict, policy({ roleLevel: ROLE.REVIEWER }), "a")).toEqual({ canVote: false, voted: false, auto: false })
    expect(takeVoteState(entry([]), {}, policy({ roleLevel: ROLE.REVIEWER }), "a")).toEqual({ canVote: true, voted: false, auto: false })
  })
})

describe("audioValidationTakes", () => {
  const entry = (attachments: Record<string, unknown>, selected: Record<string, string>) =>
    ({
      attachments,
      selectedBySlot: selected,
      selectedAudioId: selected.recording ?? null,
      selectedGeneratedVoiceAudioId: selected.generatedVoice ?? null,
      audioTimings: {},
    }) as unknown as CellAudioEntry

  it("returns nothing for a cell with no audio at all", () => {
    expect(audioValidationTakes(undefined, {}, policy(), reason)).toEqual([])
  })

  // The source clip is filtered by selectedDubTakes, not here — one definition
  // of "which takes count", shared with the server's SQL.
  it("leaves out the imported source clip", () => {
    const e = entry(
      {
        src: { audioId: "src", slot: "recording", role: "source", validatorCount: 0, validators: [] },
        dub: { audioId: "dub", slot: "track-2", validatorCount: 1, validators: ["bo"] },
      },
      { recording: "src", "track-2": "dub" },
    )
    expect(audioValidationTakes(e, {}, policy(), reason).map((t) => t.audioId)).toEqual(["dub"])
  })

  it("carries the vote count, the validators and the refusal reason", () => {
    const e = entry(
      { a: { audioId: "a", slot: "recording", validatorCount: 2, validators: ["bo", "cy"], recordedBy: "ana" } },
      { recording: "a" },
    )
    const [take] = audioValidationTakes(e, { allowSelfValidationAudio: false }, policy(), reason)
    expect(take).toMatchObject({
      audioId: "a", validatorCount: 2, validators: ["bo", "cy"],
      canValidate: false, blockedReason: "blocked:self",
    })
  })

  it("marks a generated voice, which never auto-validates", () => {
    const e = entry(
      { g: { audioId: "g", slot: "generatedVoice", voiceId: "v1", validatorCount: 0, validators: [] } },
      { generatedVoice: "g" },
    )
    expect(audioValidationTakes(e, {}, policy(), reason)[0].isGenerated).toBe(true)
  })

  // A worker predating AQU-490 sends none of the fields. The control must read
  // that as "nobody has validated anything", never as a crash.
  it("reads a pre-AQU-490 response as unvalidated", () => {
    const e = entry({ a: { audioId: "a", slot: "recording" } }, { recording: "a" })
    expect(audioValidationTakes(e, {}, policy(), reason)[0]).toMatchObject({
      validatorCount: 0, validators: [], isGenerated: false, canValidate: true,
    })
  })

  // AQU-2296: the seam the date line arrives through. The route sends the
  // stamps on the attachment; the control reads them off the TAKE, and this
  // is the one hop between — exactly where a new field gets silently dropped
  // and leaves every name in the popover undated.
  it("carries each validator's timestamp through to the take, and absent as empty", () => {
    const withStamps = entry(
      { a: { audioId: "a", slot: "recording", validatorCount: 2, validators: ["bo", "cy"], validatorDecidedTs: { bo: 1700, cy: 1800 } } },
      { recording: "a" },
    )
    expect(audioValidationTakes(withStamps, {}, policy(), reason)[0].validatorDecidedTs)
      .toEqual({ bo: 1700, cy: 1800 })

    const noStamps = entry(
      { a: { audioId: "a", slot: "recording", validatorCount: 1, validators: ["bo"] } },
      { recording: "a" },
    )
    expect(audioValidationTakes(noStamps, {}, policy(), reason)[0].validatorDecidedTs).toEqual({})
  })
})

// Decision 7: the timeline's "Approve this piece" asks about one piece only.
describe("takeVoteState", () => {
  const entry = (attachments: Record<string, unknown>, selected: Record<string, string>) =>
    ({
      attachments,
      selectedBySlot: selected,
      selectedAudioId: selected.recording ?? null,
      selectedGeneratedVoiceAudioId: selected.generatedVoice ?? null,
      audioTimings: {},
    }) as unknown as CellAudioEntry
  const cut = entry(
    {
      p1: { audioId: "p1", slot: "recording", trimStartMs: 0, validatorCount: 0, validators: [], recordedBy: "bo" },
      p2: { audioId: "p2", slot: "recording", trimStartMs: 1000, pieceOf: "p1", validatorCount: 1, validators: ["ana"], recordedBy: "bo" },
      p3: { audioId: "p3", slot: "recording", trimStartMs: 2000, pieceOf: "p1", validatorCount: 0, validators: [], recordedBy: "bo" },
    },
    { recording: "p1" },
  )

  it("answers for the one piece asked about, never for its siblings", () => {
    expect(takeVoteState(cut, {}, policy(), "p2")).toEqual({ canVote: true, voted: true, auto: false })
    expect(takeVoteState(cut, {}, policy(), "p1")).toEqual({ canVote: true, voted: false, auto: false })
    expect(takeVoteState(cut, {}, policy(), "p3")).toEqual({ canVote: true, voted: false, auto: false })
  })

  it("refuses the person who recorded the take on every piece when self-validation is off", () => {
    for (const id of ["p1", "p2", "p3"]) {
      expect(takeVoteState(cut, { allowSelfValidationAudio: false }, policy({ username: "bo" }), id).canVote).toBe(false)
    }
  })

  // Slice 3A: the line's control needs to know a cut take's pieces, so a
  // press opens them one by one instead of approving them all.
  it("marks each piece of a cut take with its group, and a take never cut not at all", () => {
    const withTrack = entry(
      {
        ...(cut.attachments as Record<string, unknown>),
        n: { audioId: "n", slot: "track-2", validatorCount: 0, validators: [] },
      },
      { recording: "p1", "track-2": "n" },
    )
    const marks = Object.fromEntries(audioValidationTakes(withTrack, {}, policy(), () => "").map((t) => [t.audioId, t.pieceOf]))
    expect(marks).toEqual({ n: undefined, p1: "p1", p2: "p1", p3: "p1" })
  })

  // AQU-2585: a take the project's rules refuse is greyed with the rule's
  // reason, not hidden; so is one outside the person's assignment.
  it("says why a take refuses the vote, when asked for the reason", () => {
    const why = (r: string) => `why:${r}`
    expect(takeVoteState(cut, { allowSelfValidationAudio: false }, policy({ username: "bo" }), "p1", { reasonText: why }))
      .toEqual({ canVote: false, voted: false, auto: false, refusal: "why:self" })
    const whole = entry({ a: { audioId: "a", slot: "recording", validatorCount: 0, validators: [] } }, { recording: "a" })
    expect(takeVoteState(whole, { validationRoleFloorAudio: "project_lead" }, policy(), "a", { reasonText: why }))
      .toEqual({ canVote: false, voted: false, auto: false, refusal: "why:role" })
    expect(takeVoteState(whole, {}, policy(), "a", { reasonText: why, outOfScope: "Outside your assigned files" }))
      .toEqual({ canVote: false, voted: false, auto: false, refusal: "Outside your assigned files" })
    // A take the line does not measure takes no vote and gives no reason.
    expect(takeVoteState(whole, {}, policy(), "nope", { reasonText: why, outOfScope: "Outside your assigned files" }))
      .toEqual({ canVote: false, voted: false, auto: false })
  })

  it("answers for a take never cut exactly as before", () => {
    const whole = entry({ a: { audioId: "a", slot: "recording", validatorCount: 1, validators: ["ana"] } }, { recording: "a" })
    expect(takeVoteState(whole, {}, policy(), "a")).toEqual({ canVote: true, voted: true, auto: false })
    expect(takeVoteState(whole, {}, policy({ username: "cy" }), "a")).toEqual({ canVote: true, voted: false, auto: false })
    // Below the project's minimum: no vote to cast, but your own may still be
    // taken back (AQU-2588; the server's unvalidate ignores the minimum).
    expect(takeVoteState(whole, { validationRoleFloorAudio: "project_lead" }, policy({ username: "cy" }), "a")).toEqual({ canVote: false, voted: false, auto: false })
    expect(takeVoteState(whole, { validationRoleFloorAudio: "project_lead" }, policy(), "a")).toEqual({ canVote: true, voted: true, auto: false })
  })

  // AQU-2588: the timeline take menu's Approve, for a Viewer on a project
  // with no minimum. It used to read canVote: true.
  it("takes no vote from a Viewer or Commenter on a project with no minimum", () => {
    const whole = entry({ a: { audioId: "a", slot: "recording", validatorCount: 0, validators: [] } }, { recording: "a" })
    expect(takeVoteState(whole, {}, policy({ roleLevel: ROLE.VIEWER }), "a")).toEqual({ canVote: false, voted: false, auto: false })
    expect(takeVoteState(whole, {}, policy({ roleLevel: ROLE.COMMENTER }), "a")).toEqual({ canVote: false, voted: false, auto: false })
    expect(takeVoteState(whole, {}, policy({ roleLevel: ROLE.REVIEWER }), "a")).toEqual({ canVote: true, voted: false, auto: false })
  })
})

describe("audioEntryFromCell", () => {
  it("puts the audio id back, since the editor keeps it as the map key", () => {
    const entry = audioEntryFromCell({
      attachments: { "take-1": { slot: "recording", validatorCount: 2, validators: ["bo"] } },
      selectedBySlot: { recording: "take-1" },
      selectedAudioId: "take-1",
    })!
    expect(entry.attachments["take-1"].audioId).toBe("take-1")
    expect(audioValidationTakes(entry, {}, policy(), reason)[0]).toMatchObject({
      audioId: "take-1", validatorCount: 2, validators: ["bo"],
    })
  })

  // AQU-2296, second pass: the stamps were on the wire and in the control,
  // and dropped HERE in between — so the audio popover shipped with names and
  // no dates while the text popover beside it had both.
  it("carries each validator's stamp through, for the date under their name", () => {
    const entry = audioEntryFromCell({
      attachments: {
        "take-1": { slot: "recording", validatorCount: 1, validators: ["bo"], validatorDecidedTs: { bo: 1700 } },
      },
      selectedBySlot: { recording: "take-1" },
      selectedAudioId: "take-1",
    })!
    expect(audioValidationTakes(entry, {}, policy(), reason)[0].validatorDecidedTs).toEqual({ bo: 1700 })
  })

  it("carries role through, so a source clip still does not count", () => {
    const entry = audioEntryFromCell({
      attachments: { src: { slot: "recording", role: "source" } },
      selectedBySlot: { recording: "src" },
      selectedAudioId: "src",
    })!
    expect(audioValidationTakes(entry, {}, policy(), reason)).toEqual([])
  })

  it("returns nothing for a cell that has no attachments at all", () => {
    expect(audioEntryFromCell({})).toBeUndefined()
    expect(audioEntryFromCell(undefined)).toBeUndefined()
  })

  // A hand-built cell stub (the recording modal makes one) has no slot on its
  // attachment. Defaulting to the main track keeps it visible rather than
  // parking it under a slot nothing selects.
  it("defaults a slotless attachment to the main track", () => {
    const entry = audioEntryFromCell({
      attachments: { a: {} },
      selectedBySlot: { recording: "a" },
    })!
    expect(entry.attachments.a.slot).toBe("recording")
  })
})

// Sam, 2026-09-30: in a dubbing file a subtitle line's takes live on the heard
// lines performing it, and the line's audio check read only the row — "No
// audio to validate" everywhere, and a vote on the heard line never showed.
describe("lineValidationTakes — a line and the heard lines performing it", () => {
  const cue = (id: string, audioId: string | null, over: { validators?: string[]; original?: string } = {}) => ({
    id,
    fileId: "cues",
    original: over.original ?? id,
    attachments: audioId
      ? { [audioId]: { slot: "recording", validators: over.validators ?? [], validatorCount: over.validators?.length ?? 0 } }
      : undefined,
    selectedAudioId: audioId,
  })
  const row = { id: "line-1", fileId: "subs" }
  const name = (c: { id: string; original?: string }) => `“${c.original ?? c.id}”`
  const track = (_: unknown, slot: string) => (slot === "recording" ? "Target audio" : slot === "t2" ? "Track" : "?")

  it("is the row's own takes, owned by the row, when nothing performs it", () => {
    const own = {
      ...row,
      attachments: { t1: { slot: "recording" } },
      selectedAudioId: "t1",
    }
    const { takes, ownerOf } = lineValidationTakes(own, undefined, {}, policy(), reason, name, track)
    expect(takes.map((t) => t.audioId)).toEqual(["t1"])
    expect(ownerOf.get("t1")).toEqual({ fileId: "subs", cellId: "line-1" })
  })

  it("takes the heard line's selected take, named by its words, voted on its cue", () => {
    const heard = cue("cue-a", "ta", { validators: ["bo"], original: "Bring back some bread," })
    const { takes, ownerOf } = lineValidationTakes(row, [{ cell: heard, hasTake: true }], {}, policy(), reason, name, track)
    expect(takes).toEqual([
      expect.objectContaining({ audioId: "ta", label: "“Bring back some bread,”", validators: ["bo"], canValidate: true }),
    ])
    expect(ownerOf.get("ta")).toEqual({ fileId: "cues", cellId: "cue-a" })
  })

  it("lists every part of a split line, and a part not yet recorded takes no vote", () => {
    const { takes, ownerOf } = lineValidationTakes(
      row,
      [{ cell: cue("cue-a", "ta"), hasTake: true }, { cell: cue("cue-b", null), hasTake: false }],
      {},
      policy(),
      reason,
      name,
      track,
    )
    expect(takes.map((t) => t.audioId)).toEqual(["ta", "unrecorded:cue-b"])
    expect(takes[1]).toMatchObject({
      unrecorded: true, canValidate: false, blockedReason: "blocked:unrecorded", label: "“cue-b”",
    })
    expect(ownerOf.get("unrecorded:cue-b")).toEqual({ fileId: "cues", cellId: "cue-b" })
  })

  it("applies the project's policy to a heard line's take as to the row's own", () => {
    const heard = { ...cue("cue-a", "ta"), attachments: { ta: { slot: "recording", recordedBy: "ana" } } }
    const { takes } = lineValidationTakes(
      row, [{ cell: heard, hasTake: true }], { allowSelfValidationAudio: false }, policy(), reason, name, track,
    )
    expect(takes[0]).toMatchObject({ canValidate: false, blockedReason: "blocked:self" })
  })
})

// Sam, 2026-09-30: every track numbers its own takes, so two tracks' takes
// both read "Take 1" in the hover list.
describe("lineValidationTakes — takes on more than one track", () => {
  const name = (c: { id: string; original?: string }) => `“${c.original ?? c.id}”`
  const track = (_: unknown, slot: string) => (slot === "recording" ? "Target audio" : "Track")
  const twoTracks = (id: string, fileId: string, original?: string) => ({
    id, fileId, original,
    attachments: {
      a: { slot: "recording", label: "Take 1" },
      b: { slot: "t2", label: "Take 1" },
    },
    selectedBySlot: { recording: "a", t2: "b" },
    selectedAudioId: "a",
  })

  it("names a line's own takes by track and take", () => {
    const { takes } = lineValidationTakes(twoTracks("line-1", "subs"), undefined, {}, policy(), reason, name, track)
    expect(new Set(takes.map((t) => t.label))).toEqual(new Set(["Target audio · Take 1", "Track · Take 1"]))
  })

  // AQU-3025: "Take 1" inside a joined label cannot be translated afterwards.
  it("words the take's name for the reader before joining it to its track", () => {
    const { takes } = lineValidationTakes(
      twoTracks("line-1", "subs"), undefined, {}, policy(), reason, name, track,
      (label) => label?.replace("Take", "Prise") ?? null,
    )
    expect(new Set(takes.map((t) => t.label))).toEqual(new Set(["Target audio · Prise 1", "Track · Prise 1"]))
  })

  it("names a heard line's takes by its words, track and take", () => {
    const heard = twoTracks("cue-a", "cues", "Bring back some bread,")
    const { takes } = lineValidationTakes({ id: "line-1", fileId: "subs" }, [{ cell: heard, hasTake: true }], {}, policy(), reason, name, track)
    expect(new Set(takes.map((t) => t.label))).toEqual(new Set([
      "“Bring back some bread,” · Target audio · Take 1",
      "“Bring back some bread,” · Track · Take 1",
    ]))
  })

  it("keeps a single take's plain name", () => {
    const one = { id: "line-1", fileId: "subs", attachments: { a: { slot: "recording", label: "Take 3" } }, selectedAudioId: "a" }
    const { takes } = lineValidationTakes(one, undefined, {}, policy(), reason, name, track)
    expect(takes[0].label).toBe("Take 3")
  })
})

// AQU-2733 review: the recorder's automatic vote on a fresh take shows as
// their approval, but a press must turn it into theirs, not take it away.
describe("your automatic vote is not yet your own approval", () => {
  const fresh = audioEntryFromCell({
    attachments: { t: { slot: "recording", validatorCount: 1, validators: ["ana"], autoValidators: ["ana"], recordedBy: "ana" } },
    selectedBySlot: { recording: "t" },
    selectedAudioId: "t",
  })

  it("tells none, automatic and your own apart", () => {
    expect(myTakeVote({ validators: [] }, "ana")).toBe("none")
    expect(myTakeVote({ validators: ["ana"], autoValidators: ["ana"] }, "ana")).toBe("auto")
    expect(myTakeVote({ validators: ["ana"] }, "ana")).toBe("mine")
    expect(myTakeVote({ validators: ["ana", "bo"], autoValidators: ["bo"] }, "ana")).toBe("mine")
  })

  it("carries the automatic mark from the editor's cell to the control's take", () => {
    expect(audioValidationTakes(fresh, {}, policy(), reason)[0].autoValidators).toEqual(["ana"])
  })

  it("the timeline menu still offers Approve on a take carrying only your automatic vote", () => {
    expect(takeVoteState(fresh, {}, policy(), "t")).toEqual({ canVote: true, voted: false, auto: true })
    expect(takeVoteState(fresh, {}, policy({ username: "bo" }), "t")).toEqual({ canVote: true, voted: false, auto: false })
  })
})

// AQU-2585 (browser pass, Nov 27): a project rule that stops a person
// validating audio said only "Audio validation unavailable". The reason names
// the rule: the project's role floor, read from the same setting the check
// uses, or its list of named validators.
describe("audioBlockedReason — names the project's rule", () => {
  const t = ((key: string, vars?: Record<string, string | number>) => translate(undefined, key as never, vars)) as RoleT

  it.each([
    ["project_lead", "Only Project Leads and above can validate recordings in this project."],
    ["maintainer", "Only Maintainers and above can validate recordings in this project."],
    ["reviewer", "Only Reviewers and above can validate recordings in this project."],
  ])("names the role floor (%s)", (floor, text) => {
    expect(audioBlockedReason(t, { validationRoleFloorAudio: floor as never })("role")).toBe(text)
  })

  it("says only the people the project names can validate", () => {
    expect(audioBlockedReason(t, {})("allowlist"))
      .toBe("Only the people named in this project's settings can validate recordings.")
  })

  it("keeps the own-recording reason", () => {
    expect(audioBlockedReason(t, {})("self")).toBe("You recorded this — someone else must validate it")
  })

  // AQU-2588 meets AQU-2585 (joined branch, Nov 27): an audio vote needs
  // Reviewer even when the project sets no minimum, or one this client cannot
  // read. The role reason names that floor, not "Audio validation unavailable",
  // so a Viewer or Commenter is told which role validates.
  it("names Reviewer when the project sets no minimum or one it cannot read", () => {
    for (const project of [{}, { validationRoleFloorAudio: "someday" as never }, null]) {
      expect(audioBlockedReason(t, project)("role")).toBe("Only Reviewers and above can validate recordings in this project.")
    }
  })

  it("gives a Viewer and a Commenter the Reviewer reason on a project with no minimum", () => {
    const whole: CellAudioEntry = {
      attachments: { a: { audioId: "a", url: "", slot: "recording", mimeType: null, voiceId: null, referenceAudioId: null, durationMs: null, label: null, trimStartMs: null, trimEndMs: null } },
      selectedBySlot: { recording: "a" }, selectedAudioId: "a", selectedGeneratedVoiceAudioId: null, audioTimings: {},
    } as CellAudioEntry
    for (const roleLevel of [ROLE.VIEWER, ROLE.COMMENTER]) {
      expect(takeVoteState(whole, {}, policy({ roleLevel }), "a", { reasonText: audioBlockedReason(t, {}) }))
        .toEqual({ canVote: false, voted: false, auto: false, refusal: "Only Reviewers and above can validate recordings in this project." })
    }
  })

  it("reaches the take menu's refusal through takeVoteState", () => {
    const project = { validationRoleFloorAudio: "project_lead" as const }
    const whole: CellAudioEntry = {
      attachments: { a: { audioId: "a", url: "", slot: "recording", mimeType: null, voiceId: null, referenceAudioId: null, durationMs: null, label: null, trimStartMs: null, trimEndMs: null } },
      selectedBySlot: { recording: "a" }, selectedAudioId: "a", selectedGeneratedVoiceAudioId: null, audioTimings: {},
    } as CellAudioEntry
    expect(takeVoteState(whole, project, policy({ roleLevel: 300 }), "a", { reasonText: audioBlockedReason(t, project) }).refusal)
      .toBe("Only Project Leads and above can validate recordings in this project.")
  })
})
