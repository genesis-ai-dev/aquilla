import type {
  IdmlLayoutFont,
  IdmlLayoutTabStop,
  IdmlLayoutTextDefaults,
  IdmlLayoutTextProps,
  IdmlLayoutTextVariable,
  IdmlLayoutWrap,
} from "./layout-model-types.js"
import { elementDescendants, getAttribute } from "./xml.js"
import type { XmlDocument, XmlElement } from "./xml.js"

type PropKind = "number" | "boolean" | "string"

/** IDML attribute name to the kind of value it holds. The prop is the name, first letter lowered. */
const TEXT_ATTRIBUTES: ReadonlyMap<string, PropKind> = new Map<string, PropKind>([
  ...[
    "PointSize", "AutoLeading", "HorizontalScale", "VerticalScale", "Tracking", "BaselineShift",
    "Skew", "FillTint", "StrokeTint", "StrokeWeight", "FirstLineIndent", "LeftIndent", "RightIndent", "LastLineIndent",
    "SpaceBefore", "SpaceAfter", "DropCapCharacters", "DropCapLines", "KeepWithNext",
    "KeepFirstLines", "KeepLastLines", "HyphenateAfterFirst", "HyphenateBeforeLast",
    "HyphenateWordsLongerThan", "MinimumWordSpacing", "DesiredWordSpacing", "MaximumWordSpacing",
    "MinimumLetterSpacing", "DesiredLetterSpacing", "MaximumLetterSpacing", "MinimumGlyphScaling",
    "DesiredGlyphScaling", "MaximumGlyphScaling", "RuleAboveLineWeight", "RuleAboveTint",
    "RuleAboveOffset", "RuleAboveLeftIndent", "RuleAboveRightIndent", "RuleBelowLineWeight",
    "RuleBelowTint", "RuleBelowOffset", "RuleBelowLeftIndent", "RuleBelowRightIndent",
    "ParagraphShadingTint", "ParagraphShadingLeftOffset", "ParagraphShadingRightOffset",
    "ParagraphShadingTopOffset", "ParagraphShadingBottomOffset",
  ].map((name): [string, PropKind] => [name, "number"]),
  ...[
    "Underline", "StrikeThru", "NoBreak", "Ligatures", "KeepLinesTogether", "KeepAllLinesTogether",
    "Hyphenation", "RuleAbove", "RuleBelow", "ParagraphShadingOn",
  ].map((name): [string, PropKind] => [name, "boolean"]),
  ...[
    "FontStyle", "Capitalization", "Position", "FillColor", "StrokeColor", "ParagraphBreakType",
    "Justification", "StartParagraph", "SpanColumnType", "BulletsAndNumberingListType",
    "BulletsTextAfter", "NumberingExpression", "RuleAboveWidth", "RuleBelowWidth",
    "ParagraphShadingWidth",
  ].map((name): [string, PropKind] => [name, "string"]),
])

/** `<Properties>` children that hold one string the layout needs. */
const TEXT_PROPERTY_STRINGS: ReadonlySet<string> = new Set([
  "AppliedFont",
  "RuleAboveColor",
  "RuleBelowColor",
  "ParagraphShadingColor",
])

function lowerFirst(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1)
}

export function childElement(element: XmlElement, localName: string): XmlElement | undefined {
  for (const child of element.children) {
    if (child.kind === "element" && child.localName === localName) return child
  }
  return undefined
}

export function childElements(element: XmlElement, localName?: string): XmlElement[] {
  const found: XmlElement[] = []
  for (const child of element.children) {
    if (child.kind === "element" && (!localName || child.localName === localName)) found.push(child)
  }
  return found
}

export function textOf(element: XmlElement): string {
  let text = ""
  for (const child of element.children) {
    text += child.kind === "element" ? textOf(child) : child.value
  }
  return text
}

export function numberAttribute(element: XmlElement, name: string): number | undefined {
  const raw = getAttribute(element, name)
  if (raw === undefined || raw === "") return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function tabList(element: XmlElement): IdmlLayoutTabStop[] {
  return childElements(element, "ListItem").map((item) => {
    const position = childElement(item, "Position")
    const alignment = childElement(item, "Alignment")
    const leader = childElement(item, "Leader")
    return {
      position: position ? Number(textOf(position)) || 0 : 0,
      alignment: alignment ? textOf(alignment).trim() : "LeftAlign",
      leader: leader ? textOf(leader) : "",
    }
  }).sort((left, right) => left.position - right.position)
}

/**
 * The formatting an element sets itself: its attributes and its own
 * `<Properties>`. Undefined when it sets nothing the layout reads.
 */
export function readTextProps(element: XmlElement): IdmlLayoutTextProps | undefined {
  const props: Record<string, unknown> = {}
  let any = false
  for (const attribute of element.attributes) {
    const kind = TEXT_ATTRIBUTES.get(attribute.name)
    if (!kind) continue
    if (kind === "number") {
      const value = Number(attribute.value)
      if (!Number.isFinite(value)) continue
      props[lowerFirst(attribute.name)] = value
    } else if (kind === "boolean") {
      props[lowerFirst(attribute.name)] = attribute.value === "true"
    } else {
      props[lowerFirst(attribute.name)] = attribute.value
    }
    any = true
  }
  const properties = childElement(element, "Properties")
  if (properties) {
    for (const child of properties.children) {
      if (child.kind !== "element") continue
      if (TEXT_PROPERTY_STRINGS.has(child.localName)) {
        props[lowerFirst(child.localName)] = textOf(child).trim()
        any = true
      } else if (child.localName === "Leading") {
        const raw = textOf(child).trim()
        const value = Number(raw)
        props.leading = raw === "Auto" || !Number.isFinite(value) ? "auto" : value
        any = true
      } else if (child.localName === "SameParaStyleSpacing") {
        // A length, or the word for "not set", which has to override a length the parent style set.
        const value = Number(textOf(child).trim())
        props.sameParaStyleSpacing = Number.isFinite(value) && value >= 0 ? value : -1
        any = true
      } else if (child.localName === "TabList") {
        props.tabList = tabList(child)
        any = true
      } else if (child.localName === "BulletChar") {
        const value = numberAttribute(child, "BulletCharacterValue")
        if (value !== undefined) {
          props.bulletChar = value
          any = true
        }
      }
    }
  }
  return any ? (props as IdmlLayoutTextProps) : undefined
}

/** Identical override sets share one object, so 40 000 ranges cost a few hundred. */
export function createPropsInterner(): (props: IdmlLayoutTextProps | undefined) => IdmlLayoutTextProps | undefined {
  const seen = new Map<string, IdmlLayoutTextProps>()
  return (props) => {
    if (!props) return undefined
    const key = JSON.stringify(props)
    const existing = seen.get(key)
    if (existing) return existing
    seen.set(key, props)
    return props
  }
}

type StyleKind = "ParagraphStyle" | "CharacterStyle" | "ObjectStyle"

function basedOn(element: XmlElement, kind: StyleKind): string | undefined {
  const properties = childElement(element, "Properties")
  const raw = getAttribute(element, "BasedOn")
    ?? (properties && childElement(properties, "BasedOn")
      ? textOf(childElement(properties, "BasedOn")!).trim()
      : undefined)
  if (!raw || raw === "n") return undefined
  return raw.startsWith(`${kind}/`) ? raw : `${kind}/${raw}`
}

function flatten<T extends object>(
  own: ReadonlyMap<string, { readonly basedOn?: string; readonly props: T }>,
  root?: string,
): Record<string, T> {
  const resolved = new Map<string, T>()
  const visiting = new Set<string>()
  const resolve = (id: string): T => {
    const cached = resolved.get(id)
    if (cached) return cached
    const entry = own.get(id)
    if (!entry || visiting.has(id)) return {} as T
    visiting.add(id)
    const parentId = entry.basedOn ?? (root && id !== root ? root : undefined)
    const merged = { ...(parentId ? resolve(parentId) : {}), ...entry.props } as T
    visiting.delete(id)
    resolved.set(id, merged)
    return merged
  }
  const result: Record<string, T> = {}
  for (const id of own.keys()) result[id] = resolve(id)
  return result
}

export const ROOT_PARAGRAPH_STYLE = "ParagraphStyle/$ID/[No paragraph style]"

export interface IdmlFrameProps {
  fillColor?: string
  fillTint?: number
  strokeColor?: string
  strokeTint?: number
  strokeWeight?: number
  columns?: number
  gutter?: number
  insets?: readonly [number, number, number, number]
  firstBaseline?: string
  minimumFirstBaseline?: number
  verticalJustification?: string
  ignoreWrap?: boolean
  wrap?: IdmlLayoutWrap
  anchoredPosition?: string
}

/** Fill, stroke and text-frame options an item or an object style sets itself. */
export function readFrameProps(element: XmlElement): IdmlFrameProps {
  const props: IdmlFrameProps = {}
  const fill = getAttribute(element, "FillColor")
  if (fill !== undefined) props.fillColor = fill
  const stroke = getAttribute(element, "StrokeColor")
  if (stroke !== undefined) props.strokeColor = stroke
  const fillTint = numberAttribute(element, "FillTint")
  if (fillTint !== undefined) props.fillTint = fillTint
  const strokeTint = numberAttribute(element, "StrokeTint")
  if (strokeTint !== undefined) props.strokeTint = strokeTint
  const strokeWeight = numberAttribute(element, "StrokeWeight")
  if (strokeWeight !== undefined) props.strokeWeight = strokeWeight

  const text = childElement(element, "TextFramePreference")
  if (text) {
    const columns = numberAttribute(text, "TextColumnCount")
    if (columns !== undefined) props.columns = Math.max(1, Math.round(columns))
    const gutter = numberAttribute(text, "TextColumnGutter")
    if (gutter !== undefined) props.gutter = gutter
    const firstBaseline = getAttribute(text, "FirstBaselineOffset")
    if (firstBaseline !== undefined) props.firstBaseline = firstBaseline
    const minimum = numberAttribute(text, "MinimumFirstBaselineOffset")
    if (minimum !== undefined) props.minimumFirstBaseline = minimum
    const vertical = getAttribute(text, "VerticalJustification")
    if (vertical !== undefined) props.verticalJustification = vertical
    const ignoreWrap = getAttribute(text, "IgnoreWrap")
    if (ignoreWrap !== undefined) props.ignoreWrap = ignoreWrap === "true"
    const properties = childElement(text, "Properties")
    const inset = properties && childElement(properties, "InsetSpacing")
    if (inset) {
      const values = childElements(inset, "ListItem").map((item) => Number(textOf(item)) || 0)
      if (values.length === 4) {
        props.insets = [values[0]!, values[1]!, values[2]!, values[3]!]
      } else {
        const all = Number(textOf(inset)) || 0
        props.insets = [all, all, all, all]
      }
    }
  }

  const wrap = childElement(element, "TextWrapPreference")
  const mode = wrap && getAttribute(wrap, "TextWrapMode")
  if (wrap && mode) {
    const properties = childElement(wrap, "Properties")
    const offset = properties && childElement(properties, "TextWrapOffset")
    props.wrap = {
      mode,
      side: getAttribute(wrap, "TextWrapSide") ?? "BothSides",
      offsets: [
        (offset && numberAttribute(offset, "Top")) || 0,
        (offset && numberAttribute(offset, "Left")) || 0,
        (offset && numberAttribute(offset, "Bottom")) || 0,
        (offset && numberAttribute(offset, "Right")) || 0,
      ],
    }
  }
  const anchored = childElement(element, "AnchoredObjectSetting")
  const position = anchored && getAttribute(anchored, "AnchoredPosition")
  if (position) props.anchoredPosition = position
  return props
}

export interface IdmlLayoutStyles {
  readonly paragraphStyles: Record<string, IdmlLayoutTextProps>
  readonly characterStyles: Record<string, IdmlLayoutTextProps>
  readonly objectStyles: Record<string, IdmlFrameProps>
}

export function extractLayoutStyles(document: XmlDocument | undefined): IdmlLayoutStyles {
  const paragraph = new Map<string, { basedOn?: string; props: IdmlLayoutTextProps }>()
  const character = new Map<string, { basedOn?: string; props: IdmlLayoutTextProps }>()
  const object = new Map<string, { basedOn?: string; props: IdmlFrameProps }>()
  if (document) {
    for (const element of elementDescendants(document.root)) {
      const self = getAttribute(element, "Self")
      if (!self) continue
      if (element.localName === "ParagraphStyle") {
        paragraph.set(self, { basedOn: basedOn(element, "ParagraphStyle"), props: readTextProps(element) ?? {} })
      } else if (element.localName === "CharacterStyle") {
        character.set(self, { basedOn: basedOn(element, "CharacterStyle"), props: readTextProps(element) ?? {} })
      } else if (element.localName === "ObjectStyle") {
        object.set(self, { basedOn: basedOn(element, "ObjectStyle"), props: readFrameProps(element) })
      }
    }
  }
  return {
    paragraphStyles: flatten(paragraph, paragraph.has(ROOT_PARAGRAPH_STYLE) ? ROOT_PARAGRAPH_STYLE : undefined),
    characterStyles: flatten(character),
    objectStyles: flatten(object),
  }
}

function channel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

function rgb(red: number, green: number, blue: number): string {
  return `rgb(${channel(red)} ${channel(green)} ${channel(blue)})`
}

function labToRgb(lightness: number, a: number, b: number): string {
  const fy = (lightness + 16) / 116
  const fx = fy + a / 500
  const fz = fy - b / 200
  const pivot = (value: number): number => (value ** 3 > 0.008856 ? value ** 3 : (value - 16 / 116) / 7.787)
  // D50 white, then the Bradford-adapted XYZ to linear sRGB matrix.
  const x = 0.9642 * pivot(fx)
  const y = pivot(fy)
  const z = 0.8249 * pivot(fz)
  const linear = [
    3.1338561 * x - 1.6168667 * y - 0.4906146 * z,
    -0.9787684 * x + 1.9161415 * y + 0.033454 * z,
    0.0719453 * x - 0.2289914 * y + 1.4052427 * z,
  ]
  const [red = 0, green = 0, blue = 0] = linear.map((value) => (
    255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * Math.max(0, value) ** (1 / 2.4) - 0.055)
  ))
  return rgb(red, green, blue)
}

function colorValue(space: string, raw: string): string | undefined {
  const values = raw.trim().split(/\s+/).map(Number)
  if (values.some((value) => !Number.isFinite(value))) return undefined
  if (space === "CMYK" && values.length === 4) {
    const [cyan = 0, magenta = 0, yellow = 0, black = 0] = values
    const key = 1 - black / 100
    return rgb(255 * (1 - cyan / 100) * key, 255 * (1 - magenta / 100) * key, 255 * (1 - yellow / 100) * key)
  }
  if (space === "RGB" && values.length === 3) return rgb(values[0]!, values[1]!, values[2]!)
  if (space === "LAB" && values.length === 3) return labToRgb(values[0]!, values[1]!, values[2]!)
  return undefined
}

/** Mix a CSS `rgb()` colour toward paper. A tint of -1 (IDML's "unset") is 100. */
export function tintColor(color: string, tint: number | undefined): string {
  if (tint === undefined || tint < 0 || tint >= 100) return color
  const match = color.match(/^rgb\((\d+) (\d+) (\d+)\)$/)
  if (!match) return color
  const mix = (value: string): number => 255 - (255 - Number(value)) * (tint / 100)
  return rgb(mix(match[1]!), mix(match[2]!), mix(match[3]!))
}

/** Swatch id to CSS colour. `Swatch/None` and unreadable swatches are left out. */
export function extractLayoutColors(document: XmlDocument | undefined): Record<string, string> {
  const colors: Record<string, string> = {}
  if (!document) return colors
  const elements = elementDescendants(document.root)
  for (const element of elements) {
    if (element.localName !== "Color") continue
    const self = getAttribute(element, "Self")
    const value = colorValue(getAttribute(element, "Space") ?? "", getAttribute(element, "ColorValue") ?? "")
    if (self && value) colors[self] = value
  }
  for (const element of elements) {
    const self = getAttribute(element, "Self")
    if (!self) continue
    if (element.localName === "Tint") {
      const base = colors[getAttribute(element, "BaseColor") ?? ""]
      if (base) colors[self] = tintColor(base, numberAttribute(element, "TintValue"))
    } else if (element.localName === "Gradient") {
      // A gradient is drawn as its first stop: close enough to place the shape.
      const stop = childElement(element, "GradientStop")
      const base = stop && colors[getAttribute(stop, "StopColor") ?? ""]
      if (base) colors[self] = base
    }
  }
  return colors
}

export function extractLayoutFonts(document: XmlDocument | undefined): IdmlLayoutFont[] {
  if (!document) return []
  const fonts: IdmlLayoutFont[] = []
  for (const font of elementDescendants(document.root, (element) => element.localName === "Font")) {
    const family = getAttribute(font, "FontFamily")
    if (!family) continue
    fonts.push({
      family,
      style: getAttribute(font, "FontStyleName") ?? "Regular",
      postScriptName: getAttribute(font, "PostScriptName") ?? "",
      type: getAttribute(font, "FontType") ?? "",
    })
  }
  return fonts
}

export function extractTextDefaults(document: XmlDocument | undefined): IdmlLayoutTextDefaults {
  const preference = document
    ? elementDescendants(document.root, (element) => element.localName === "TextPreference")[0]
    : undefined
  const read = (name: string, fallback: number): number => (
    (preference && numberAttribute(preference, name)) ?? fallback
  )
  return {
    superscriptSize: read("SuperscriptSize", 58.3),
    superscriptPosition: read("SuperscriptPosition", 33.3),
    subscriptSize: read("SubscriptSize", 58.3),
    subscriptPosition: read("SubscriptPosition", 33.3),
    smallCapSize: read("SmallCap", 70),
  }
}

export function extractTextVariables(
  documents: readonly XmlDocument[],
): Record<string, IdmlLayoutTextVariable> {
  const variables: Record<string, IdmlLayoutTextVariable> = {}
  for (const document of documents) {
    for (const element of elementDescendants(document.root, (candidate) => candidate.localName === "TextVariable")) {
      const id = getAttribute(element, "Self")
      const type = getAttribute(element, "VariableType")
      if (!id || !type) continue
      const preference = childElements(element).find((child) => child.localName.endsWith("Preference"))
      const literal = elementDescendants(element, (candidate) => candidate.localName === "Contents")[0]
      const appliedStyle = preference
        && (getAttribute(preference, "AppliedParagraphStyle") ?? getAttribute(preference, "AppliedCharacterStyle"))
      variables[id] = {
        id,
        name: getAttribute(element, "Name") ?? id,
        type,
        ...(appliedStyle ? { appliedStyle } : {}),
        ...(preference && getAttribute(preference, "SearchStrategy")
          ? { searchStrategy: getAttribute(preference, "SearchStrategy") }
          : {}),
        textBefore: (preference && getAttribute(preference, "TextBefore")) ?? "",
        textAfter: (preference && getAttribute(preference, "TextAfter")) ?? "",
        ...(preference && getAttribute(preference, "ChangeCase")
          ? { changeCase: getAttribute(preference, "ChangeCase") }
          : {}),
        deleteEndPunctuation: (preference && getAttribute(preference, "DeleteEndPunctuation")) === "true",
        ...(literal ? { contents: textOf(literal) } : {}),
      }
    }
  }
  return variables
}
