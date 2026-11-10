/**
 * AQU-2497 (review, Nov 9): a Biblica study Bible or Treasure Hunt Bible volume
 * is a book of the Bible, so the media view opens it with a scripture book's
 * layout and the chat offers "Summarize book", in its sidebar folder or out of
 * it. Its lines carry places in the InDesign document, not verse addresses, so
 * the app's Scripture-content check never counts it; before AQU-2497 only its
 * folder did. What counts now is the import profile the Biblica importer
 * stamps on the file, the same ids the Bible Swap export is offered for.
 *
 * WHY this lives here: it asserts what THIS partner's files are, which is only
 * true in a tree that carries this folder (see register.test.ts). The generic
 * cases (a sermon in a folder, an ordinary IDML file) are also kept in
 * media-layout-start.test.ts and summary-prompts.test.ts.
 */

import { describe, expect, it } from "vitest"
import { isScriptureBook, mediaFileKind, startingLayout } from "@/components/timeline/media-layout-start"
import { bibleSummaryFor } from "@/lib/summary-prompts"
import {
  BIBLICA_NOTES_PROFILE_ID,
  EBL_PROFILE_ID,
  REACH4LIFE_PROFILE_ID,
  TREASURE_HUNT_PROFILE_ID,
} from "../editions"

interface OpenFile {
  name: string
  type: string
  corpusMarker?: string
  importProfile?: string
}

/** What the media view opens a file with no film with. */
function opensAs(file: OpenFile) {
  const kind = mediaFileKind({
    hasVideo: false,
    isSubtitleFile: false,
    hasAudioCues: false,
    isScripture: isScriptureBook(file),
  })
  return { kind, timelineHeight: startingLayout(kind).timelineHeight }
}

const SCRIPTURE = { kind: "scripture", timelineHeight: 460 }
const PLAIN = { kind: "plain", timelineHeight: 304 }

describe("a Biblica Bible edition is a scripture book, by its import profile", () => {
  const editions: OpenFile[] = [
    { name: "Genesis", type: "idml", importProfile: BIBLICA_NOTES_PROFILE_ID, corpusMarker: "Biblica Study Notes" },
    { name: "Genesis", type: "idml", importProfile: BIBLICA_NOTES_PROFILE_ID },
    { name: "GEN TH", type: "idml", importProfile: TREASURE_HUNT_PROFILE_ID, corpusMarker: "Treasure Hunt Bible" },
    // Moved into a folder of the team's own naming, then out of every folder.
    { name: "GEN TH", type: "idml", importProfile: TREASURE_HUNT_PROFILE_ID, corpusMarker: "Kids 2027" },
    { name: "GEN TH", type: "idml", importProfile: TREASURE_HUNT_PROFILE_ID },
  ]

  it("opens with the scripture layout in its folder and out of it", () => {
    for (const file of editions) expect(opensAs(file), JSON.stringify(file)).toEqual(SCRIPTURE)
  })

  it("is offered Summarize book in its folder and out of it", () => {
    for (const file of editions) {
      expect(bibleSummaryFor(file, null), JSON.stringify(file)).toEqual({ bookName: file.name, chapterRef: null })
    }
  })
})

describe("what is not a Biblica Bible edition is not a scripture book", () => {
  const others: OpenFile[] = [
    // An ordinary IDML file, even one sitting in a Biblica edition's folder.
    { name: "Spring brochure", type: "idml", importProfile: "builtin:idml-roundtrip" },
    { name: "Spring brochure", type: "idml", importProfile: "builtin:idml-roundtrip", corpusMarker: "Biblica Study Notes" },
    // Biblica titles that are not a Bible: an EBL guide and a Reach 4 Life workbook.
    { name: "EBL Facilitator Guide 1", type: "idml", importProfile: EBL_PROFILE_ID, corpusMarker: "Equipping Biblical Leaders" },
    { name: "R4L Section 2", type: "idml", importProfile: REACH4LIFE_PROFILE_ID, corpusMarker: "Reach 4 Life" },
    // A sermon in a sidebar folder (the bug AQU-2497 fixed).
    { name: "LOTE 01 Arabic", type: "vtt", corpusMarker: "Series 1" },
  ]

  it("opens with the plain layout", () => {
    for (const file of others) expect(opensAs(file), JSON.stringify(file)).toEqual(PLAIN)
  })

  it("is not offered Summarize book", () => {
    for (const file of others) expect(bibleSummaryFor(file, null), JSON.stringify(file)).toBeNull()
  })
})
