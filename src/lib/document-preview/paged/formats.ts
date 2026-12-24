import {
  tintIdmlLayoutColor,
  type IdmlLayoutModel,
  type IdmlLayoutTabStop,
  type IdmlLayoutTextProps,
} from "@aquilla/idml-roundtrip"

/** A font file the page needs: one family in one style. Text is measured per face. */
export interface PagedFace {
  readonly id: number
  readonly family: string
  readonly style: string
  /** Standard ligatures on. Part of the face because it changes advances. */
  readonly ligatures: boolean
  /** What the package's font list calls this face, when it lists it: the surest way to find its file. */
  readonly postScriptName?: string
}

/** How one run of glyphs is drawn. Interned: equal formats are the same object. */
export interface PagedCharFormat {
  readonly id: number
  readonly face: number
  /** Points, after superscript and small-cap scaling. */
  readonly size: number
  /** 1 is unscaled. */
  readonly horizontalScale: number
  /** Points added after every character. */
  readonly tracking: number
  /** Points above the baseline. */
  readonly shift: number
  readonly skew: number
  /** CSS colour; undefined paints nothing (the text still takes its room). */
  readonly color?: string
  /** CSS colour of the outline drawn behind the glyphs; undefined draws none. */
  readonly stroke?: string
  /** Points, centred on the glyph's edge. 0 with no outline. */
  readonly strokeWidth: number
  readonly underline: boolean
  readonly strike: boolean
}

/** What a character style range resolves to, before its text is cut into boxes. */
export interface PagedRunFormat {
  readonly base: PagedCharFormat
  /** The format lower-case letters take under small caps. */
  readonly small?: PagedCharFormat
  readonly caps: "normal" | "small" | "all"
  readonly noBreak: boolean
  /** Baseline-to-baseline distance this run asks its line for. */
  readonly leading: number
  /** Unscaled point size: drop caps and auto leading work from it. */
  readonly pointSize: number
}

export type PagedAlignment = "left" | "center" | "right" | "justify" | "justify-all"

export interface PagedRule {
  readonly weight: number
  readonly offset: number
  readonly leftIndent: number
  readonly rightIndent: number
  /** Measure from the column edges rather than the text's. */
  readonly columnWidth: boolean
  readonly color?: string
}

export interface PagedShading {
  readonly color: string
  readonly columnWidth: boolean
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

export interface PagedParaFormat {
  readonly alignment: PagedAlignment
  /** How the last line of a justified paragraph sits. */
  readonly lastLine: "left" | "center" | "right"
  readonly firstLineIndent: number
  readonly leftIndent: number
  readonly rightIndent: number
  readonly spaceBefore: number
  readonly spaceAfter: number
  /** The space after a paragraph of the same style, in place of its space after and this space before. */
  readonly sameStyleSpacing?: number
  readonly dropCapCharacters: number
  readonly dropCapLines: number
  /** Lines of the next paragraph this one must stay with. */
  readonly keepWithNext: number
  readonly keepTogether: boolean
  readonly keepFirst: number
  readonly keepLast: number
  /** Anywhere | NextColumn | NextFrame | NextPage | NextOddPage | NextEvenPage */
  readonly start: string
  /** Fractions of a space: smallest, wanted, largest. */
  readonly wordSpacing: readonly [number, number, number]
  /** Fractions of the point size added per character: smallest, largest. */
  readonly letterSpacing: readonly [number, number]
  /** Glyph width factors: smallest, largest. */
  readonly glyphScaling: readonly [number, number]
  readonly tabStops: readonly IdmlLayoutTabStop[]
  readonly spanColumns: boolean
  /** Text set before the paragraph: a bullet, or a number pattern with `^#` for the number. */
  readonly listPrefix?: string
  readonly numbered: boolean
  readonly ruleAbove?: PagedRule
  readonly ruleBelow?: PagedRule
  readonly shading?: PagedShading
  /** The paragraph style's own character formatting: an empty line takes its height from it. */
  readonly run: PagedRunFormat
}

const DEFAULT_CHARACTER_STYLE = "CharacterStyle/$ID/[No character style]"

function alignmentOf(justification: string | undefined): Pick<PagedParaFormat, "alignment" | "lastLine"> {
  switch (justification) {
    case "CenterAlign": return { alignment: "center", lastLine: "center" }
    case "RightAlign": return { alignment: "right", lastLine: "right" }
    case "LeftJustified": return { alignment: "justify", lastLine: "left" }
    case "CenterJustified": return { alignment: "justify", lastLine: "center" }
    case "RightJustified": return { alignment: "justify", lastLine: "right" }
    case "FullyJustified": return { alignment: "justify-all", lastLine: "left" }
    default: return { alignment: "left", lastLine: "left" }
  }
}

/**
 * Turns the model's styles and local overrides into the formats the composer
 * and the drawing code share. Everything is cached, so a story of 40 000
 * ranges resolves a few hundred formats.
 */
export class PagedFormats {
  readonly faces: PagedFace[] = []
  readonly formats: PagedCharFormat[] = []
  private readonly faceIds = new Map<string, number>()
  private readonly formatIds = new Map<string, PagedCharFormat>()
  private readonly runs = new Map<string, PagedRunFormat>()
  private readonly paragraphs = new Map<string, PagedParaFormat>()
  private readonly propIds = new WeakMap<object, number>()
  private nextPropId = 1

  private readonly model: IdmlLayoutModel
  private readonly postScriptNames = new Map<string, string>()

  constructor(model: IdmlLayoutModel) {
    this.model = model
    for (const font of model.fonts) {
      if (font.postScriptName) this.postScriptNames.set(`${font.family}\n${font.style}`, font.postScriptName)
    }
  }

  private propId(props: IdmlLayoutTextProps | undefined): number {
    if (!props) return 0
    let id = this.propIds.get(props)
    if (!id) {
      id = this.nextPropId
      this.nextPropId += 1
      this.propIds.set(props, id)
    }
    return id
  }

  face(family: string, style: string, ligatures: boolean): number {
    const key = `${family}\n${style}\n${ligatures ? 1 : 0}`
    let id = this.faceIds.get(key)
    if (id === undefined) {
      id = this.faces.length
      const postScriptName = this.postScriptNames.get(`${family}\n${style}`)
      this.faces.push({ id, family, style, ligatures, ...(postScriptName ? { postScriptName } : {}) })
      this.faceIds.set(key, id)
    }
    return id
  }

  /** The interned format equal to `format` (its `id` is ignored). */
  format(format: Omit<PagedCharFormat, "id">): PagedCharFormat {
    const key = [
      format.face, format.size, format.horizontalScale, format.tracking, format.shift, format.skew,
      format.color ?? "", format.underline ? 1 : 0, format.strike ? 1 : 0, format.stroke ?? "", format.strokeWidth,
    ].join("|")
    let existing = this.formatIds.get(key)
    if (!existing) {
      existing = { ...format, id: this.formats.length }
      this.formats.push(existing)
      this.formatIds.set(key, existing)
    }
    return existing
  }

  private color(id: string | undefined, tint: number | undefined): string | undefined {
    if (id === undefined) return "rgb(0 0 0)"
    const color = this.model.colors[id]
    return color ? tintIdmlLayoutColor(color, tint) : undefined
  }

  /** Paragraph style, then the range's overrides, then the character style, then the run's overrides. */
  private merged(
    paragraphStyle: string,
    paragraphProps: IdmlLayoutTextProps | undefined,
    runStyle: string,
    runProps: IdmlLayoutTextProps | undefined,
  ): IdmlLayoutTextProps {
    return {
      ...this.model.paragraphStyles[paragraphStyle],
      ...paragraphProps,
      ...(runStyle === DEFAULT_CHARACTER_STYLE ? undefined : this.model.characterStyles[runStyle]),
      ...runProps,
    }
  }

  run(
    paragraphStyle: string,
    paragraphProps: IdmlLayoutTextProps | undefined,
    runStyle: string,
    runProps: IdmlLayoutTextProps | undefined,
  ): PagedRunFormat {
    const key = `${paragraphStyle}\n${this.propId(paragraphProps)}\n${runStyle}\n${this.propId(runProps)}`
    const cached = this.runs.get(key)
    if (cached) return cached

    const props = this.merged(paragraphStyle, paragraphProps, runStyle, runProps)
    const { defaults } = this.model
    const pointSize = props.pointSize ?? 12
    const raised = props.position === "Superscript" || props.position === "OTSuperscript"
    const lowered = props.position === "Subscript" || props.position === "OTSubscript"
    const size = pointSize * (raised ? defaults.superscriptSize : lowered ? defaults.subscriptSize : 100) / 100
    const shift = (props.baselineShift ?? 0)
      + (raised ? pointSize * defaults.superscriptPosition / 100 : 0)
      - (lowered ? pointSize * defaults.subscriptPosition / 100 : 0)
    // An outline with no swatch, or the swatch None, is not drawn; one with no weight set is 1 pt, as in InDesign.
    const strokeColor = props.strokeColor === undefined ? undefined : this.model.colors[props.strokeColor]
    const strokeWidth = strokeColor ? props.strokeWeight ?? 1 : 0
    const base = this.format({
      face: this.face(props.appliedFont ?? "Times New Roman", props.fontStyle ?? "Regular", props.ligatures !== false),
      size,
      horizontalScale: (props.horizontalScale ?? 100) / 100,
      tracking: (props.tracking ?? 0) / 1000 * size,
      shift,
      skew: props.skew ?? 0,
      color: this.color(props.fillColor, props.fillTint),
      ...(strokeColor && strokeWidth > 0 ? { stroke: tintIdmlLayoutColor(strokeColor, props.strokeTint) } : {}),
      strokeWidth: strokeColor && strokeWidth > 0 ? strokeWidth : 0,
      underline: props.underline === true,
      strike: props.strikeThru === true,
    })
    const caps = props.capitalization === "AllCaps"
      ? "all"
      : props.capitalization === "SmallCaps" || props.capitalization === "CapToSmallCap"
        ? "small"
        : "normal"
    const smallSize = size * defaults.smallCapSize / 100
    const resolved: PagedRunFormat = {
      base,
      ...(caps === "small"
        ? { small: this.format({ ...base, size: smallSize, tracking: (props.tracking ?? 0) / 1000 * smallSize }) }
        : {}),
      caps,
      noBreak: props.noBreak === true,
      leading: typeof props.leading === "number" ? props.leading : pointSize * (props.autoLeading ?? 120) / 100,
      pointSize,
    }
    this.runs.set(key, resolved)
    return resolved
  }

  /** The raised, reduced format of a footnote reference set in `run`. */
  reference(run: PagedRunFormat): PagedCharFormat {
    const { defaults } = this.model
    const size = run.pointSize * defaults.superscriptSize / 100
    return this.format({
      ...run.base,
      size,
      tracking: 0,
      shift: run.pointSize * defaults.superscriptPosition / 100,
    })
  }

  private rule(props: IdmlLayoutTextProps, above: boolean, textColor: string | undefined): PagedRule | undefined {
    if ((above ? props.ruleAbove : props.ruleBelow) !== true) return undefined
    const colorId = above ? props.ruleAboveColor : props.ruleBelowColor
    const color = !colorId || colorId === "Text Color"
      ? textColor
      : this.color(colorId, above ? props.ruleAboveTint : props.ruleBelowTint)
    return {
      weight: (above ? props.ruleAboveLineWeight : props.ruleBelowLineWeight) ?? 1,
      offset: (above ? props.ruleAboveOffset : props.ruleBelowOffset) ?? 0,
      leftIndent: (above ? props.ruleAboveLeftIndent : props.ruleBelowLeftIndent) ?? 0,
      rightIndent: (above ? props.ruleAboveRightIndent : props.ruleBelowRightIndent) ?? 0,
      columnWidth: (above ? props.ruleAboveWidth : props.ruleBelowWidth) !== "TextWidth",
      ...(color ? { color } : {}),
    }
  }

  paragraph(style: string, props: IdmlLayoutTextProps | undefined): PagedParaFormat {
    const key = `${style}\n${this.propId(props)}`
    const cached = this.paragraphs.get(key)
    if (cached) return cached

    const merged: IdmlLayoutTextProps = { ...this.model.paragraphStyles[style], ...props }
    const run = this.run(style, props, DEFAULT_CHARACTER_STYLE, undefined)
    const keeps = merged.keepLinesTogether === true
    const shadingColor = merged.paragraphShadingOn === true
      ? this.color(merged.paragraphShadingColor, merged.paragraphShadingTint)
      : undefined
    const list = merged.bulletsAndNumberingListType
    const after = (merged.bulletsTextAfter ?? "^t").replace(/\^t/g, "\t")
    const ruleAbove = this.rule(merged, true, run.base.color)
    const ruleBelow = this.rule(merged, false, run.base.color)
    const resolved: PagedParaFormat = {
      ...alignmentOf(merged.justification),
      firstLineIndent: merged.firstLineIndent ?? 0,
      leftIndent: merged.leftIndent ?? 0,
      rightIndent: merged.rightIndent ?? 0,
      spaceBefore: merged.spaceBefore ?? 0,
      spaceAfter: merged.spaceAfter ?? 0,
      ...((merged.sameParaStyleSpacing ?? -1) >= 0 ? { sameStyleSpacing: merged.sameParaStyleSpacing } : {}),
      dropCapCharacters: (merged.dropCapLines ?? 0) >= 2 ? merged.dropCapCharacters ?? 0 : 0,
      dropCapLines: merged.dropCapLines ?? 0,
      keepWithNext: merged.keepWithNext ?? 0,
      keepTogether: keeps && merged.keepAllLinesTogether === true,
      keepFirst: keeps ? Math.max(1, merged.keepFirstLines ?? 2) : 1,
      keepLast: keeps ? Math.max(1, merged.keepLastLines ?? 2) : 1,
      start: merged.startParagraph ?? "Anywhere",
      wordSpacing: [
        (merged.minimumWordSpacing ?? 80) / 100,
        (merged.desiredWordSpacing ?? 100) / 100,
        (merged.maximumWordSpacing ?? 133) / 100,
      ],
      letterSpacing: [(merged.minimumLetterSpacing ?? 0) / 100, (merged.maximumLetterSpacing ?? 0) / 100],
      glyphScaling: [(merged.minimumGlyphScaling ?? 100) / 100, (merged.maximumGlyphScaling ?? 100) / 100],
      tabStops: merged.tabList ?? [],
      spanColumns: merged.spanColumnType === "SpanColumns",
      ...(list === "BulletList"
        ? { listPrefix: String.fromCodePoint(merged.bulletChar ?? 0x2022) + after }
        : list === "NumberedList"
          ? { listPrefix: (merged.numberingExpression ?? "^#.^t").replace(/\^t/g, "\t") }
          : {}),
      numbered: list === "NumberedList",
      ...(ruleAbove ? { ruleAbove } : {}),
      ...(ruleBelow ? { ruleBelow } : {}),
      ...(shadingColor
        ? {
            shading: {
              color: shadingColor,
              columnWidth: merged.paragraphShadingWidth !== "TextWidth",
              left: merged.paragraphShadingLeftOffset ?? 0,
              right: merged.paragraphShadingRightOffset ?? 0,
              top: merged.paragraphShadingTopOffset ?? 0,
              bottom: merged.paragraphShadingBottomOffset ?? 0,
            },
          }
        : {}),
      run,
    }
    this.paragraphs.set(key, resolved)
    return resolved
  }
}
