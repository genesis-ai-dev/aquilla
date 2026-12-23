// The faces the last InDesign file previewed on this device asked for, per
// organization. The paged preview writes it when it opens a file; the
// organization's Fonts page reads it to say which of those faces the library
// still lacks. Names only — no font data is kept here.

import type { FontFaceRef } from "../../../shared/org-fonts"

const KEY_PREFIX = "aquilla:org-fonts-needed:"

export interface NeededFaces {
  fileName: string
  faces: FontFaceRef[]
}

function isFace(value: unknown): value is FontFaceRef {
  if (typeof value !== "object" || value === null) return false
  const face = value as Record<string, unknown>
  return typeof face.family === "string" && typeof face.style === "string"
    && (face.postScriptName === undefined || typeof face.postScriptName === "string")
}

export function readNeededFaces(orgId: number): NeededFaces | null {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(`${KEY_PREFIX}${orgId}`) ?? "null")
    if (typeof parsed !== "object" || parsed === null) return null
    const { fileName, faces } = parsed as Record<string, unknown>
    if (typeof fileName !== "string" || !Array.isArray(faces)) return null
    return { fileName, faces: faces.filter(isFace) }
  } catch {
    return null
  }
}

/** One entry per family and style: a face with ligatures on and off is the same file. */
export function writeNeededFaces(orgId: number, fileName: string, faces: readonly FontFaceRef[]): void {
  const unique = new Map<string, FontFaceRef>()
  for (const face of faces) {
    const key = `${face.family}\n${face.style}`
    if (unique.has(key)) continue
    unique.set(key, {
      family: face.family,
      style: face.style,
      ...(face.postScriptName ? { postScriptName: face.postScriptName } : {}),
    })
  }
  try {
    window.localStorage.setItem(`${KEY_PREFIX}${orgId}`, JSON.stringify({ fileName, faces: [...unique.values()] }))
  } catch {
    // Without storage the Fonts page simply has no file to compare against.
  }
}
