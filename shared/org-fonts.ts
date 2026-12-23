/**
 * The organization font library: the licensed font files a publisher uploads so
 * the paged InDesign preview can set text in the faces the file names.
 *
 * Runtime-neutral (no Cloudflare, Node, or browser imports): the auth worker
 * reads a font's names from its bytes with `readFontNames`, and the SPA uses
 * the same matching rule to decide which library font a face of a file takes.
 */

/** One uploaded face. The bytes are fetched separately, and only by people the org lets read them. */
export interface OrgFontDto {
  id: string
  /** Name ID 6, e.g. `MinionPro-BoldIt`. Unique within an organization. */
  postScriptName: string
  /** The family as a layout program lists it, e.g. `Minion Pro`. */
  family: string
  /** The style within that family, e.g. `Bold Italic`. */
  style: string
  byteSize: number
  sha256: string
  uploadedAt: string
}

export interface OrgFontsPayload {
  fonts: OrgFontDto[]
  /** The viewer may upload and delete. */
  canManage: boolean
}

/** One font file. Latin text faces are well under 1 MB; a CJK face can pass 20. */
export const MAX_ORG_FONT_BYTES = 32 * 1024 * 1024

/** Faces one organization may keep. A ceiling on storage, far above any real library. */
export const MAX_ORG_FONTS = 500

export interface FontNames {
  postScriptName: string
  family: string
  style: string
}

export type FontNamesResult =
  | { ok: true; names: FontNames }
  /** `collection`: several faces in one file. `compressed`: WOFF or WOFF2. `unreadable`: not a font, or no names. */
  | { ok: false; reason: "collection" | "compressed" | "unreadable" }

const NAME_FAMILY = 1
const NAME_STYLE = 2
const NAME_POSTSCRIPT = 6
const NAME_TYPOGRAPHIC_FAMILY = 16
const NAME_TYPOGRAPHIC_STYLE = 17

const TAG_TRUETYPE = 0x00010000
const TAG_OTTO = 0x4f54544f
const TAG_TRUE = 0x74727565
const TAG_TTCF = 0x74746366
const TAG_WOFF = 0x774f4646
const TAG_WOF2 = 0x774f4632
const TAG_NAME = 0x6e616d65

/** Lower is better. Windows US English first: it is the record every shipped font carries. */
function recordRank(platform: number, encoding: number, language: number): number | null {
  if (platform === 3 && (encoding === 1 || encoding === 10)) return language === 0x409 ? 0 : 3
  if (platform === 0) return 1
  if (platform === 1 && encoding === 0) return language === 0 ? 2 : 4
  return null
}

function decodeName(view: DataView, offset: number, length: number, platform: number): string {
  let text = ""
  if (platform === 1) {
    // Mac Roman. Names are ASCII in practice; the upper half is read as Latin-1.
    for (let index = 0; index < length; index += 1) text += String.fromCharCode(view.getUint8(offset + index))
  } else {
    for (let index = 0; index + 1 < length; index += 2) text += String.fromCharCode(view.getUint16(offset + index))
  }
  return text.replace(/\0/g, "").trim()
}

/**
 * The names a single-face OpenType or TrueType file gives itself.
 *
 * The typographic family and style (IDs 16 and 17) win over the legacy pair
 * (1 and 2): a layout program lists "Minion Pro" / "Semibold Italic", where the
 * legacy pair would say "Minion Pro SmBd" / "Italic".
 */
export function readFontNames(bytes: Uint8Array): FontNamesResult {
  const unreadable: FontNamesResult = { ok: false, reason: "unreadable" }
  if (bytes.byteLength < 12) return unreadable
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = view.getUint32(0)
  if (tag === TAG_TTCF) return { ok: false, reason: "collection" }
  if (tag === TAG_WOFF || tag === TAG_WOF2) return { ok: false, reason: "compressed" }
  if (tag !== TAG_TRUETYPE && tag !== TAG_OTTO && tag !== TAG_TRUE) return unreadable

  const tables = view.getUint16(4)
  let nameOffset = -1
  let nameLength = 0
  for (let index = 0; index < tables; index += 1) {
    const record = 12 + index * 16
    if (record + 16 > bytes.byteLength) return unreadable
    if (view.getUint32(record) === TAG_NAME) {
      nameOffset = view.getUint32(record + 8)
      nameLength = view.getUint32(record + 12)
      break
    }
  }
  if (nameOffset < 0 || nameLength < 6 || nameOffset + nameLength > bytes.byteLength) return unreadable

  const count = view.getUint16(nameOffset + 2)
  const strings = nameOffset + view.getUint16(nameOffset + 4)
  const best = new Map<number, { rank: number; text: string }>()
  for (let index = 0; index < count; index += 1) {
    const record = nameOffset + 6 + index * 12
    if (record + 12 > nameOffset + nameLength) break
    const platform = view.getUint16(record)
    const rank = recordRank(platform, view.getUint16(record + 2), view.getUint16(record + 4))
    if (rank === null) continue
    const id = view.getUint16(record + 6)
    const held = best.get(id)
    if (held && held.rank <= rank) continue
    const length = view.getUint16(record + 8)
    const offset = strings + view.getUint16(record + 10)
    if (offset + length > bytes.byteLength) continue
    const text = decodeName(view, offset, length, platform)
    if (text) best.set(id, { rank, text })
  }

  const name = (id: number): string | undefined => best.get(id)?.text
  const family = name(NAME_TYPOGRAPHIC_FAMILY) ?? name(NAME_FAMILY)
  if (!family) return unreadable
  const style = name(NAME_TYPOGRAPHIC_STYLE) ?? name(NAME_STYLE) ?? "Regular"
  const postScriptName = name(NAME_POSTSCRIPT) ?? `${family}-${style}`.replace(/\s+/g, "")
  return {
    ok: true,
    names: {
      postScriptName: postScriptName.slice(0, 127),
      family: family.slice(0, 200),
      style: style.slice(0, 200),
    },
  }
}

/** What a file calls a face: InDesign's family and style, and the PostScript name when the file records one. */
export interface FontFaceRef {
  family: string
  style: string
  postScriptName?: string
}

function squash(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "")
}

/**
 * A family and style as one comparable word. InDesign appends the font format
 * to a family it has in two formats ("Times New Roman (TT)"); the file itself
 * does not, so the suffix is dropped before comparing.
 */
export function fontFaceKey(family: string, style: string): string {
  return `${squash(family.replace(/\s*\((OTF|TT|T1|OTC|TTC)\)\s*$/i, ""))}|${squash(style)}`
}

/** The library font a face of a file is set in: by PostScript name when the file gives one, else by family and style. */
export function findOrgFont<F extends FontNames>(fonts: readonly F[], face: FontFaceRef): F | undefined {
  const wanted = face.postScriptName?.trim().toLowerCase()
  if (wanted) {
    const exact = fonts.find((font) => font.postScriptName.toLowerCase() === wanted)
    if (exact) return exact
  }
  const key = fontFaceKey(face.family, face.style)
  return fonts.find((font) => fontFaceKey(font.family, font.style) === key)
}
