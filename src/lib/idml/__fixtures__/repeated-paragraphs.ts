// AQU-2923 — the production shape of the repetition bug, as a parsed IDML
// package: two paragraphs that read "Objectives", one of which ends in a
// forced line break the other does not have, plus a third that splits the same
// words across two character styles.
//
// Parsed rather than hand-written because `validateIdmlTranslation` checks the
// anchor-sequence hash, so only the real parser's metadata validates.

import JSZip from "jszip"
import { parseIdml, renderIdmlUnitHtml, type IdmlTranslationUnit } from "@aquilla/idml-roundtrip"

const IDML_MIME = "application/vnd.adobe.indesign-idml-package"
const IDPKG = 'xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"'
const PLAIN = 'AppliedCharacterStyle="CharacterStyle/Plain"'
const BOLD = 'AppliedCharacterStyle="CharacterStyle/Bold"'
const STORY_PATH = "Stories/Story_u100.xml"

export interface RepeatedParagraphUnits {
  /** "Objectives" in one editable run, no protected token. */
  readonly plain: IdmlTranslationUnit
  /** The same words, followed by a <Br/> token. */
  readonly withBreak: IdmlTranslationUnit
  /** The same words split across two editable runs. */
  readonly twoSlots: IdmlTranslationUnit
}

export async function parseRepeatedParagraphUnits(): Promise<RepeatedParagraphUnits> {
  const parsed = await parseIdml(await fixtureBytes())
  const unit = (elementId: string): IdmlTranslationUnit => {
    const found = parsed.units.find((candidate) => candidate.locator.elementId === elementId)
    if (!found) throw new Error(`Missing IDML fixture unit ${elementId}`)
    return found
  }
  return { plain: unit("plain"), withBreak: unit("withBreak"), twoSlots: unit("twoSlots") }
}

/** The unit's target HTML with `text` in its first editable slot. */
export function repeatedParagraphTargetHtml(unit: IdmlTranslationUnit, text: string): string {
  let first = true
  return renderIdmlUnitHtml({
    ...unit,
    slots: unit.slots.map((slot) => {
      if (!slot.editable) return slot
      const next = { ...slot, text: first ? text : "" }
      first = false
      return next
    }),
  })
}

async function fixtureBytes(): Promise<ArrayBuffer> {
  const story = [
    '<ParagraphStyleRange Self="plain" AppliedParagraphStyle="ParagraphStyle/Body">',
    `<CharacterStyleRange ${PLAIN}><Content>Objectives</Content></CharacterStyleRange>`,
    "</ParagraphStyleRange>",
    '<ParagraphStyleRange Self="withBreak" AppliedParagraphStyle="ParagraphStyle/Body">',
    `<CharacterStyleRange ${PLAIN}><Content>Objectives</Content><Br/></CharacterStyleRange>`,
    "</ParagraphStyleRange>",
    '<ParagraphStyleRange Self="twoSlots" AppliedParagraphStyle="ParagraphStyle/Body">',
    `<CharacterStyleRange ${PLAIN}><Content>Objec</Content></CharacterStyleRange>`,
    `<CharacterStyleRange ${BOLD}><Content>tives</Content></CharacterStyleRange>`,
    "</ParagraphStyleRange>",
  ].join("")
  const zip = new JSZip()
  zip.file("mimetype", IDML_MIME, { compression: "STORE", createFolders: false })
  zip.file(
    "designmap.xml",
    `<?xml version="1.0"?><Document ${IDPKG}><idPkg:Story src="${STORY_PATH}"/></Document>`,
    { compression: "DEFLATE", createFolders: false },
  )
  zip.file(
    STORY_PATH,
    `<?xml version="1.0"?><idPkg:Story ${IDPKG}><Story Self="u100">${story}</Story></idPkg:Story>`,
    { compression: "DEFLATE", createFolders: false },
  )
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}
