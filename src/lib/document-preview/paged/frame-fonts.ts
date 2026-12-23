// Puts the organization's font files into the preview frame.
//
// A face of the package is looked up in the library; its file is fetched as
// bytes and handed to the frame's own FontFace constructor. Nothing is given a
// URL, so the frame's content security policy (which allows no network) is
// untouched, and the bytes live only as long as the frame does.
//
// A face with no file falls back to a font of that family on the machine, and
// failing that to a generic serif or sans. That face is "missing": its text is
// measured and drawn in the fallback, so lines break elsewhere than InDesign
// breaks them, and every page using it is flagged.

import { findOrgFont, type OrgFontDto } from "../../../../shared/org-fonts"
import { faceCss, faceFamily, plainFamily } from "./fonts"
import type { PagedFace } from "./formats"
import { familyAvailable } from "./probe"

/** Where the library's list and files come from. Both may reject; a rejected file leaves its face missing. */
export interface FrameFontSource {
  list(): Promise<readonly OrgFontDto[]>
  bytes(font: OrgFontDto): Promise<ArrayBuffer>
}

export interface FrameFontStatus {
  readonly face: PagedFace
  /** `library`: the organization's file. `system`: a font installed on this machine. `missing`: a generic fallback. */
  readonly source: "library" | "system" | "missing"
}

export interface FrameFonts {
  /**
   * Make these faces drawable, as far as the library allows. Resolves with
   * whether a font was added to the frame, in which case text measured before
   * has to be measured again.
   */
  load(faces: readonly PagedFace[]): Promise<boolean>
  /** Every face `load` has been asked about, in the order asked. */
  status(): readonly FrameFontStatus[]
  isMissing(faceId: number): boolean
  destroy(): void
}

/** Files fetched at once: a book uses a dozen faces, and each is a separate request. */
const PARALLEL = 4

type FontFaceCtor = new (family: string, source: ArrayBuffer, descriptors?: FontFaceDescriptors) => FontFace

export function createFrameFonts(doc: Document, source: FrameFontSource): FrameFonts {
  const view = doc.defaultView as (Window & { FontFace?: FontFaceCtor }) | null
  const added = new Map<string, FontFace>()
  const statuses = new Map<number, FrameFontStatus>()
  let library: Promise<readonly OrgFontDto[]> | undefined
  let destroyed = false

  const listOnce = (): Promise<readonly OrgFontDto[]> => {
    // A list that could not be read is an empty library for this frame: the
    // preview still draws, in fallbacks, and says so.
    library ??= source.list().catch(() => [])
    return library
  }

  const addFace = async (face: PagedFace, font: OrgFontDto): Promise<boolean> => {
    const Ctor = view?.FontFace
    if (!Ctor) return false
    const family = faceFamily(face)
    if (added.has(family)) return false
    try {
      const css = faceCss(face)
      // The descriptors match what the drawing asks for, so the browser uses
      // this file as it is instead of thickening or slanting it.
      const loaded = await new Ctor(family, await source.bytes(font), {
        weight: String(css.weight),
        style: css.italic ? "italic" : "normal",
      }).load()
      if (destroyed) return false
      doc.fonts.add(loaded)
      added.set(family, loaded)
      return true
    } catch {
      return false
    }
  }

  const sourceOf = (face: PagedFace): FrameFontStatus["source"] => {
    if (added.has(faceFamily(face))) return "library"
    return familyAvailable(doc, plainFamily(face.family)) ? "system" : "missing"
  }

  return {
    async load(faces) {
      const fonts = await listOnce()
      const wanted: [PagedFace, OrgFontDto][] = []
      const seen = new Set<string>()
      for (const face of faces) {
        const family = faceFamily(face)
        if (added.has(family) || seen.has(family)) continue
        const font = findOrgFont(fonts, face)
        if (!font) continue
        seen.add(family)
        wanted.push([face, font])
      }
      let changed = false
      let next = 0
      const worker = async (): Promise<void> => {
        while (next < wanted.length && !destroyed) {
          const [face, font] = wanted[next]!
          next += 1
          if (await addFace(face, font)) changed = true
        }
      }
      await Promise.all(Array.from({ length: Math.min(PARALLEL, wanted.length) }, worker))
      if (!destroyed) for (const face of faces) statuses.set(face.id, { face, source: sourceOf(face) })
      return changed
    },
    status: () => [...statuses.values()],
    isMissing: (faceId) => statuses.get(faceId)?.source === "missing",
    destroy() {
      destroyed = true
      for (const font of added.values()) doc.fonts.delete(font)
      added.clear()
      statuses.clear()
    },
  }
}
