import {
  IDENTITY_TRANSFORM,
  applyTransform,
  multiplyTransforms,
  parseItemTransform,
} from "./engine.js"
import type { ItemTransform } from "./engine.js"
import {
  childElement,
  childElements,
  numberAttribute,
  readFrameProps,
  textOf,
  tintColor,
} from "./layout-model-styles.js"
import type { IdmlFrameProps } from "./layout-model-styles.js"
import type {
  IdmlLayoutAnchoredObject,
  IdmlLayoutBox,
  IdmlLayoutImage,
  IdmlLayoutPage,
  IdmlLayoutPageItem,
  IdmlLayoutTextFrame,
} from "./layout-model-types.js"
import { getAttribute } from "./xml.js"
import type { XmlElement } from "./xml.js"

export interface SpreadExtractionContext {
  readonly colors: Readonly<Record<string, string>>
  readonly objectStyles: Readonly<Record<string, IdmlFrameProps>>
  readonly hiddenLayers: ReadonlySet<string>
  /** Every text frame found is appended here; page items point at it by index. */
  readonly frames: IdmlLayoutTextFrame[]
}

const SHAPES: ReadonlySet<string> = new Set(["Rectangle", "Oval", "Polygon", "GraphicLine"])
const PLACED_GRAPHICS: ReadonlySet<string> = new Set(["Image", "EPS", "PDF", "ImportedPage", "SVG", "WMF", "PICT"])
/** Above this an embedded picture is left as a placeholder rather than held in memory. */
const MAX_EMBEDDED_IMAGE_CHARS = 4_000_000

interface Point {
  readonly x: number
  readonly y: number
}

interface PathPoint {
  readonly anchor: Point
  readonly left: Point
  readonly right: Point
}

interface SubPath {
  readonly open: boolean
  readonly points: readonly PathPoint[]
}

/** A leaf item measured in its spread's (or its own) coordinates, not yet on a page. */
interface Placed {
  readonly element: XmlElement
  readonly groups: readonly string[]
  readonly transform: ItemTransform
  readonly paths: readonly SubPath[]
  readonly bounds: Bounds
}

interface Bounds {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function parsePoint(raw: string | undefined, transform: ItemTransform): Point {
  const [x = 0, y = 0] = (raw ?? "0 0").trim().split(/\s+/).map(Number)
  return applyTransform(transform, Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0)
}

function readPaths(element: XmlElement, transform: ItemTransform): SubPath[] {
  const properties = childElement(element, "Properties")
  const geometry = properties && childElement(properties, "PathGeometry")
  if (!geometry) return []
  return childElements(geometry, "GeometryPathType").map((path) => {
    const array = childElement(path, "PathPointArray")
    return {
      open: getAttribute(path, "PathOpen") === "true",
      points: (array ? childElements(array, "PathPointType") : []).map((point) => ({
        anchor: parsePoint(getAttribute(point, "Anchor"), transform),
        left: parsePoint(getAttribute(point, "LeftDirection") ?? getAttribute(point, "Anchor"), transform),
        right: parsePoint(getAttribute(point, "RightDirection") ?? getAttribute(point, "Anchor"), transform),
      })),
    }
  }).filter((path) => path.points.length > 0)
}

function boundsOf(points: readonly Point[]): Bounds | undefined {
  if (points.length === 0) return undefined
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  return { minX, minY, maxX, maxY }
}

function boxOf(bounds: Bounds, originX: number, originY: number): IdmlLayoutBox {
  return {
    x: round(bounds.minX - originX),
    y: round(bounds.minY - originY),
    width: round(bounds.maxX - bounds.minX),
    height: round(bounds.maxY - bounds.minY),
  }
}

function samePoint(left: Point, right: Point): boolean {
  return Math.abs(left.x - right.x) < 1e-6 && Math.abs(left.y - right.y) < 1e-6
}

function pathData(paths: readonly SubPath[], originX: number, originY: number): string {
  const at = (point: Point): string => `${round(point.x - originX)} ${round(point.y - originY)}`
  const segment = (from: PathPoint, to: PathPoint): string => (
    samePoint(from.right, from.anchor) && samePoint(to.left, to.anchor)
      ? `L${at(to.anchor)}`
      : `C${at(from.right)} ${at(to.left)} ${at(to.anchor)}`
  )
  let data = ""
  for (const path of paths) {
    const first = path.points[0]!
    data += `M${at(first.anchor)}`
    for (let index = 1; index < path.points.length; index += 1) {
      data += segment(path.points[index - 1]!, path.points[index]!)
    }
    if (!path.open) data += `${segment(path.points[path.points.length - 1]!, first)}Z`
  }
  return data
}

function isHidden(element: XmlElement, context: SpreadExtractionContext): boolean {
  return getAttribute(element, "Visible") === "false"
    || context.hiddenLayers.has(getAttribute(element, "ItemLayer") ?? "")
}

/** Leaves under `parent`, groups flattened, each with the transform that takes it to `parent`'s space. */
function collectPlaced(
  parent: XmlElement,
  base: ItemTransform,
  groups: readonly string[],
  context: SpreadExtractionContext,
  into: Placed[],
): void {
  for (const child of parent.children) {
    if (child.kind !== "element") continue
    placeElement(child, base, groups, context, into)
  }
}

function placeElement(
  element: XmlElement,
  base: ItemTransform,
  groups: readonly string[],
  context: SpreadExtractionContext,
  into: Placed[],
): void {
  const name = element.localName
  if (name !== "Group" && name !== "TextFrame" && !SHAPES.has(name)) return
  if (isHidden(element, context)) return
  const transform = multiplyTransforms(base, parseItemTransform(getAttribute(element, "ItemTransform")))
  if (name === "Group") {
    collectPlaced(element, transform, [...groups, getAttribute(element, "Self") ?? ""], context, into)
    return
  }
  const paths = readPaths(element, transform)
  const bounds = boundsOf(paths.flatMap((path) => path.points.map((point) => point.anchor)))
  if (bounds) into.push({ element, groups, transform, paths, bounds })
}

function mimeOfBase64(data: string): string | undefined {
  if (data.startsWith("/9j/")) return "image/jpeg"
  if (data.startsWith("iVBOR")) return "image/png"
  if (data.startsWith("R0lG")) return "image/gif"
  if (data.startsWith("Qk")) return "image/bmp"
  if (data.startsWith("UklGR")) return "image/webp"
  return undefined
}

function imageOf(placed: Placed, originX: number, originY: number): IdmlLayoutImage | undefined {
  const graphic = childElements(placed.element).find((child) => PLACED_GRAPHICS.has(child.localName))
  if (!graphic) return undefined
  const link = childElement(graphic, "Link")
  const uri = (link && getAttribute(link, "LinkResourceURI")) ?? ""
  let name = uri.split("/").pop() ?? ""
  try {
    name = decodeURIComponent(name)
  } catch {
    // A name that is not valid percent-encoding is shown as written.
  }
  const properties = childElement(graphic, "Properties")
  const graphicBounds = properties && childElement(properties, "GraphicBounds")
  const transform = multiplyTransforms(placed.transform, parseItemTransform(getAttribute(graphic, "ItemTransform")))
  const corners = graphicBounds
    ? [
        ["Left", "Top"], ["Right", "Top"], ["Left", "Bottom"], ["Right", "Bottom"],
      ].map(([x, y]) => applyTransform(
        transform,
        numberAttribute(graphicBounds, x!) ?? 0,
        numberAttribute(graphicBounds, y!) ?? 0,
      ))
    : []
  const contents = properties && childElement(properties, "Contents")
  const data = contents ? textOf(contents).replace(/\s+/g, "") : ""
  const mime = data && data.length <= MAX_EMBEDDED_IMAGE_CHARS ? mimeOfBase64(data) : undefined
  return {
    name,
    ...(mime ? { href: `data:${mime};base64,${data}` } : {}),
    box: boxOf(boundsOf(corners) ?? placed.bounds, originX, originY),
  }
}

function materialize(
  placed: Placed,
  originX: number,
  originY: number,
  page: number,
  context: SpreadExtractionContext,
): IdmlLayoutPageItem {
  const { element } = placed
  const style = context.objectStyles[getAttribute(element, "AppliedObjectStyle") ?? ""] ?? {}
  const own = readFrameProps(element)
  const props: IdmlFrameProps = { ...style, ...own }
  const fill = context.colors[props.fillColor ?? ""]
  const stroke = (props.strokeWeight ?? 0) > 0 ? context.colors[props.strokeColor ?? ""] : undefined
  const wrap = props.wrap && props.wrap.mode !== "None" ? props.wrap : undefined
  const box = boxOf(placed.bounds, originX, originY)
  const base = {
    id: getAttribute(element, "Self") ?? "",
    ...(placed.groups.length > 0 ? { groups: placed.groups } : {}),
    box,
    ...(fill ? { fill: tintColor(fill, props.fillTint) } : {}),
    ...(stroke ? { stroke: tintColor(stroke, props.strokeTint), strokeWeight: props.strokeWeight } : {}),
    ...(wrap ? { wrap } : {}),
  }
  if (element.localName !== "TextFrame") {
    const image = imageOf(placed, originX, originY)
    return { ...base, kind: "shape", path: pathData(placed.paths, originX, originY), ...(image ? { image } : {}) }
  }
  const previous = getAttribute(element, "PreviousTextFrame")
  const next = getAttribute(element, "NextTextFrame")
  const { transform } = placed
  context.frames.push({
    id: base.id,
    story: getAttribute(element, "ParentStory") ?? "",
    ...(previous && previous !== "n" ? { previous } : {}),
    ...(next && next !== "n" ? { next } : {}),
    page,
    box,
    rotated: Math.abs(transform.b) > 1e-6 || Math.abs(transform.c) > 1e-6,
    insets: props.insets ?? [0, 0, 0, 0],
    columns: props.columns ?? 1,
    gutter: props.gutter ?? 12,
    firstBaseline: props.firstBaseline ?? "AscentOffset",
    minimumFirstBaseline: props.minimumFirstBaseline ?? 0,
    verticalJustification: props.verticalJustification ?? "TopAlign",
    ignoreWrap: props.ignoreWrap ?? false,
  })
  return { ...base, kind: "text", frame: context.frames.length - 1 }
}

function intersects(left: Bounds, right: Bounds): boolean {
  return left.minX <= right.maxX && left.maxX >= right.minX && left.minY <= right.maxY && left.maxY >= right.minY
}

function overlapArea(left: Bounds, right: Bounds): number {
  const width = Math.min(left.maxX, right.maxX) - Math.max(left.minX, right.minX)
  const height = Math.min(left.maxY, right.maxY) - Math.max(left.minY, right.minY)
  return width > 0 && height > 0 ? width * height : 0
}

function pageBounds(page: XmlElement): Bounds {
  const transform = parseItemTransform(getAttribute(page, "ItemTransform"))
  const [top = 0, left = 0, bottom = 0, right = 0] = (getAttribute(page, "GeometricBounds") ?? "0 0 0 0")
    .trim()
    .split(/\s+/)
    .map(Number)
  return boundsOf([
    applyTransform(transform, left, top),
    applyTransform(transform, right, top),
    applyTransform(transform, left, bottom),
    applyTransform(transform, right, bottom),
  ].filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y)))
    ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 }
}

/**
 * The pages of one `<Spread>` or `<MasterSpread>`, left to right, each with
 * the items that sit on it in page coordinates.
 *
 * A text frame belongs to one page (the one that holds most of it). A shape
 * is drawn on every page it touches, so a band across a spread shows on both.
 *
 * @param firstPageIndex index the first page takes in `model.pages`, or -1 on a master
 */
export function extractSpreadPages(
  spread: XmlElement,
  spreadIndex: number,
  firstPageIndex: number,
  context: SpreadExtractionContext,
): IdmlLayoutPage[] {
  const pages = childElements(spread, "Page")
    .map((element) => ({ element, bounds: pageBounds(element) }))
    .sort((left, right) => left.bounds.minX - right.bounds.minX || left.bounds.minY - right.bounds.minY)
  const spreadLeft = Math.min(...pages.map((page) => page.bounds.minX))
  const items: IdmlLayoutPageItem[][] = pages.map(() => [])

  const placed: Placed[] = []
  collectPlaced(spread, IDENTITY_TRANSFORM, [], context, placed)
  for (const entry of placed) {
    if (entry.element.localName === "TextFrame") {
      let best = -1
      let bestArea = 0
      pages.forEach((page, index) => {
        const area = overlapArea(entry.bounds, page.bounds)
        if (area > bestArea) {
          best = index
          bestArea = area
        }
      })
      // A frame left on the pasteboard prints nothing.
      if (best === -1) continue
      const page = pages[best]!
      items[best]!.push(materialize(
        entry,
        page.bounds.minX,
        page.bounds.minY,
        firstPageIndex === -1 ? -1 : firstPageIndex + best,
        context,
      ))
      continue
    }
    pages.forEach((page, index) => {
      if (!intersects(entry.bounds, page.bounds)) return
      items[index]!.push(materialize(entry, page.bounds.minX, page.bounds.minY, -1, context))
    })
  }

  return pages.map(({ element, bounds }, index): IdmlLayoutPage => {
    const margin = childElement(element, "MarginPreference")
    const master = getAttribute(element, "AppliedMaster")
    const offset = parseItemTransform(getAttribute(element, "MasterPageTransform"))
    const [top = 0, left = 0] = (getAttribute(element, "GeometricBounds") ?? "0 0")
      .trim()
      .split(/\s+/)
      .map((value) => Number(value) || 0)
    return {
      id: getAttribute(element, "Self") ?? "",
      name: getAttribute(element, "Name") ?? "",
      spread: spreadIndex,
      side: pages.length === 1 ? (bounds.minX < -1 ? "left" : "right") : index === 0 ? "left" : "right",
      width: round(bounds.maxX - bounds.minX),
      height: round(bounds.maxY - bounds.minY),
      spreadX: round(bounds.minX - spreadLeft),
      margins: [
        (margin && numberAttribute(margin, "Top")) || 0,
        (margin && numberAttribute(margin, "Left")) || 0,
        (margin && numberAttribute(margin, "Bottom")) || 0,
        (margin && numberAttribute(margin, "Right")) || 0,
      ],
      ...(master && master !== "n" ? { master } : {}),
      masterOffset: [offset.tx - left, offset.ty - top],
      origin: [left, top],
      overrides: (getAttribute(element, "OverrideList") ?? "").split(/\s+/).filter(Boolean),
      items: items[index]!,
    }
  })
}

/** A frame, shape or group inside a story, measured from its own top-left corner. */
export function extractAnchoredObject(
  element: XmlElement,
  context: SpreadExtractionContext,
): IdmlLayoutAnchoredObject | undefined {
  const placed: Placed[] = []
  placeElement(element, IDENTITY_TRANSFORM, [], context, placed)
  const bounds = boundsOf(placed.flatMap((entry) => [
    { x: entry.bounds.minX, y: entry.bounds.minY },
    { x: entry.bounds.maxX, y: entry.bounds.maxY },
  ]))
  if (!bounds) return undefined
  const style = context.objectStyles[getAttribute(element, "AppliedObjectStyle") ?? ""] ?? {}
  return {
    position: readFrameProps(element).anchoredPosition ?? style.anchoredPosition ?? "InlinePosition",
    width: round(bounds.maxX - bounds.minX),
    height: round(bounds.maxY - bounds.minY),
    items: placed.map((entry) => materialize(entry, bounds.minX, bounds.minY, -1, context)),
  }
}
