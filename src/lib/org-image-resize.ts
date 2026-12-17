/**
 * q307: an organization's image is shown small (20–40 px), so the browser
 * crops it to a centred square and shrinks it to 256 px before it is sent:
 * a phone photo of several MB becomes a few KB, and the server (which has no
 * image library) only checks the type and caps the size.
 *
 * Fallback: when the browser can't decode or re-encode it (an old engine, a
 * low-memory tablet giving up on a huge photo), the original file goes as it
 * is, provided it is already a PNG, JPEG or WebP under the server's cap.
 */

export const ORG_IMAGE_SIZE = 256
/** Mirrors auth-worker's MAX_ORG_IMAGE_BYTES. */
export const ORG_IMAGE_MAX_BYTES = 2 * 1024 * 1024
export const ORG_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const
export const ORG_IMAGE_ACCEPT = ORG_IMAGE_TYPES.join(",")

export type PreparedOrgImage = { blob: Blob; fileName: string }

export type OrgImageProblem = "unsupported_type" | "file_too_large"

/** Why this file can't become the org's image as it is, or null when it can be sent untouched. */
export function orgImageProblem(file: Pick<File, "type" | "size">): OrgImageProblem | null {
  if (!(ORG_IMAGE_TYPES as readonly string[]).includes(file.type)) return "unsupported_type"
  if (file.size > ORG_IMAGE_MAX_BYTES) return "file_too_large"
  return null
}

/** The centred square of a w×h picture, as [sx, sy, side]. */
export function centredSquare(width: number, height: number): [number, number, number] {
  const side = Math.min(width, height)
  return [Math.floor((width - side) / 2), Math.floor((height - side) / 2), side]
}

async function decode(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file)
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => undefined }
  } finally {
    URL.revokeObjectURL(url)
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, 0.9))
}

/**
 * The picture to upload: the centred square at 256 px as WebP (PNG where the
 * browser can't write WebP), or the original file when shrinking isn't
 * possible here. Throws an Error whose message is an OrgImageProblem when the
 * file can't be used at all.
 */
export async function prepareOrgImage(file: File): Promise<PreparedOrgImage> {
  // Only pictures; the shrink would also turn a GIF or HEIC into a PNG, but the
  // settings row promises PNG, JPEG or WebP and the server keeps to the same three.
  if (!(ORG_IMAGE_TYPES as readonly string[]).includes(file.type)) throw new Error("unsupported_type")
  try {
    const picture = await decode(file)
    try {
      const canvas = document.createElement("canvas")
      canvas.width = ORG_IMAGE_SIZE
      canvas.height = ORG_IMAGE_SIZE
      const ctx = canvas.getContext("2d")
      if (!ctx) throw new Error("no 2d context")
      const [sx, sy, side] = centredSquare(picture.width, picture.height)
      ctx.imageSmoothingQuality = "high"
      ctx.drawImage(picture.source, sx, sy, side, side, 0, 0, ORG_IMAGE_SIZE, ORG_IMAGE_SIZE)
      const webp = await toBlob(canvas, "image/webp")
      if (webp && webp.type === "image/webp") return { blob: webp, fileName: "org-image.webp" }
      const png = await toBlob(canvas, "image/png")
      if (png) return { blob: png, fileName: "org-image.png" }
    } finally {
      picture.close()
    }
  } catch {
    // Fall through to sending the original.
  }
  const problem = orgImageProblem(file)
  if (problem) throw new Error(problem)
  return { blob: file, fileName: file.name || "org-image" }
}
