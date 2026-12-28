import { describe, expect, it } from "vitest"
import type {
  IdmlLayoutInline,
  IdmlLayoutMaster,
  IdmlLayoutModel,
  IdmlLayoutPage,
  IdmlLayoutParagraph,
  IdmlLayoutTextFrame,
  IdmlLayoutTextProps,
} from "@aquilla/idml-roundtrip"
import { composeParagraph, layoutLine, lineLeft } from "./compose"
import type { DisplayLine, DisplayPage } from "./display"
import { PagedDocument } from "./document"
import { PagedFormats } from "./formats"
import { splitRange } from "./itemize"
import { formatRule } from "./markup"
import { DEFAULT_FACE_METRICS, WidthCache, type TextMeasurer } from "./measure"

// Every character is half its point size wide: at 10 pt a character is 5 pt
// and a column of 50 pt holds ten of them. Lines are 12 pt apart.
const measurer: TextMeasurer = {
  width: (_face, text) => text.length * 0.5,
  metrics: () => DEFAULT_FACE_METRICS,
}

const NONE = "CharacterStyle/$ID/[No character style]"
const MEMBER = "Stories/Story_s.xml"

const BODY: IdmlLayoutTextProps = {
  appliedFont: "Test",
  fontStyle: "Regular",
  pointSize: 10,
  leading: 12,
  justification: "LeftAlign",
  minimumWordSpacing: 80,
  desiredWordSpacing: 100,
  maximumWordSpacing: 150,
}

function text(value: string, extra: Partial<{ style: string; slot: number; props: IdmlLayoutTextProps }> = {}): IdmlLayoutInline {
  return {
    kind: "text",
    text: value,
    slot: extra.slot ?? 0,
    editable: true,
    style: extra.style ?? NONE,
    ...(extra.props ? { props: extra.props } : {}),
  }
}

const BREAK: IdmlLayoutInline = { kind: "break", style: NONE }

function range(index: number, value: string | IdmlLayoutInline[], props?: IdmlLayoutTextProps, style = "P"): IdmlLayoutParagraph {
  return {
    elementPath: `p${index}`,
    style,
    ...(props ? { props } : {}),
    items: typeof value === "string" ? [text(value), BREAK] : value,
  }
}

interface ModelOptions {
  readonly ranges: IdmlLayoutParagraph[]
  /** Frames in the chain, one per page. */
  readonly frames?: number
  readonly width?: number
  /** 60 pt holds five lines: baselines at 12, 24, 36, 48 and 60. */
  readonly height?: number
  readonly styles?: Record<string, IdmlLayoutTextProps>
  readonly master?: IdmlLayoutParagraph[]
}

function frame(id: string, story: string, page: number, width: number, height: number): IdmlLayoutTextFrame {
  return {
    id,
    story,
    page,
    box: { x: 10, y: 10, width, height },
    rotated: false,
    insets: [0, 0, 0, 0],
    columns: 1,
    gutter: 0,
    firstBaseline: "LeadingOffset",
    minimumFirstBaseline: 0,
    verticalJustification: "TopAlign",
    ignoreWrap: false,
  }
}

function page(index: number, items: IdmlLayoutPage["items"], master?: string): IdmlLayoutPage {
  return {
    id: `page${index}`,
    name: String(index + 1),
    spread: index,
    side: "right",
    width: 200,
    height: 300,
    spreadX: 0,
    margins: [0, 0, 0, 0],
    ...(master ? { master } : {}),
    masterOffset: [0, 0],
    origin: [0, 0],
    overrides: [],
    items,
  }
}

function model(options: ModelOptions): IdmlLayoutModel {
  const count = options.frames ?? 1
  const width = options.width ?? 50
  const height = options.height ?? 60
  const frames: IdmlLayoutTextFrame[] = []
  const pages: IdmlLayoutPage[] = []
  for (let index = 0; index < count; index += 1) {
    frames.push(frame(`f${index}`, "s", index, width, height))
    pages.push(page(index, [{ kind: "text", id: `f${index}`, frame: index, box: frames[index]!.box }], options.master ? "m" : undefined))
  }
  const masters: Record<string, IdmlLayoutMaster> = {}
  if (options.master) {
    frames.push({ ...frame("head", "h", -1, 100, 20), box: { x: 10, y: 270, width: 100, height: 20 } })
    masters.m = {
      id: "m",
      name: "M",
      pages: [page(0, [{ kind: "text", id: "head", frame: count, box: frames[count]!.box }])],
    }
  }
  return {
    pages,
    masters,
    frames,
    stories: {
      s: { id: "s", memberPath: MEMBER, paragraphs: options.ranges, frames: pages.map((_, index) => index) },
      ...(options.master
        ? { h: { id: "h", memberPath: "Stories/Story_h.xml", paragraphs: options.master, frames: [count] } }
        : {}),
    },
    paragraphStyles: { P: BODY, ...options.styles },
    characterStyles: { ref: { fontStyle: "Bold" } },
    colors: {},
    textVariables: {
      first: {
        id: "first",
        name: "first",
        type: "MatchCharacterStyleType",
        appliedStyle: "ref",
        searchStrategy: "FirstOnPage",
        textBefore: "",
        textAfter: "",
        deleteEndPunctuation: false,
      },
    },
    fonts: [],
    defaults: { superscriptSize: 58.3, superscriptPosition: 33.3, subscriptSize: 58.3, subscriptPosition: 33.3, smallCapSize: 70 },
  }
}

function paginated(options: ModelOptions): PagedDocument {
  const document = new PagedDocument(model(options), measurer)
  document.paginate()
  return document
}

function lineTexts(display: DisplayPage): string[] {
  return display.ops
    .filter((op): op is DisplayLine => op.op === "line")
    .map((line) => line.runs.map((run) => run.text).join(""))
}

/** The lines one paragraph breaks into, and the composed paragraph for closer looks. */
function compose(value: string | IdmlLayoutInline[], props: IdmlLayoutTextProps = {}, width = 50) {
  const source = model({ ranges: [range(0, value, props)] })
  const [paragraph] = splitRange(source.stories.s!.paragraphs[0]!)
  const composed = composeParagraph(paragraph!, width, { formats: new PagedFormats(source), measurer })
  const lines = composed.starts.map((_, line) => layoutLine(composed, line))
  return { composed, lines, texts: lines.map((line) => line.runs.map((run) => run.text).join("")) }
}

describe("paragraph composer", () => {
  it.each<{ name: string; value: string; props?: IdmlLayoutTextProps; width?: number; lines: string[] }>([
    { name: "breaks at spaces", value: "aaaa bbbb cccc dddd", lines: ["aaaa bbbb", "cccc dddd"] },
    { name: "breaks after a hyphen", value: "aaaa bbbb-cccc", lines: ["aaaa bbbb-", "cccc"] },
    { name: "shows a discretionary hyphen only where it breaks", value: "aaaa bbbb\u00ADcccc dd\u00ADee", lines: ["aaaa bbbb-", "cccc ddee"] },
    { name: "never breaks at a no-break space", value: "aaaa\u00A0bbbb cc", width: 40, lines: ["aaaa bbbb", "cc"] },
    { name: "lets a word wider than the column overhang", value: "aa bbbbbbbbbbbbbb cc", lines: ["aa", "bbbbbbbbbbbbbb", "cc"] },
    { name: "honours a forced line break", value: "aa\u2028bb cc", lines: ["aa", "bb cc"] },
    { name: "keeps a no-break run whole", value: "aaaa bb cc", props: { noBreak: true }, width: 30, lines: ["aaaa bb cc"] },
    {
      // Filling the first line ("aaaa bbbb cc") would strand "ddddddd" alone on a line with no
      // space to justify it by; the composer looks at the whole paragraph and sends "cc" down.
      name: "chooses breaks for the whole paragraph, not line by line",
      value: "aaaa bbbb cc ddddddd eeeeeee ff",
      props: { justification: "LeftJustified", maximumWordSpacing: 300 },
      width: 60,
      lines: ["aaaa bbbb", "cc ddddddd", "eeeeeee ff"],
    },
    { name: "sets an empty paragraph as one empty line", value: "", lines: [""] },
  ])("$name", ({ value, props, width, lines }) => {
    expect(compose(value, props, width).texts).toEqual(lines)
  })

  it("fills a justified line by opening its spaces, and leaves the last line alone", () => {
    const { lines } = compose("aaaa bbb cccc dddd", { justification: "LeftJustified" })
    // "aaaa bbb" is 40 pt in a 50 pt column: the one space takes the missing 10.
    expect(lines[0]!.runs[0]!.wordSpacing).toBeCloseTo(10)
    expect(lines[0]!.right).toBeCloseTo(50)
    expect(lines[1]!.runs[0]!.wordSpacing).toBeCloseTo(0)
  })

  it.each<{ name: string; props: IdmlLayoutTextProps; left: number[] }>([
    { name: "indents", props: { leftIndent: 10, firstLineIndent: 5 }, left: [15, 10] },
    { name: "a hanging indent", props: { leftIndent: 10, firstLineIndent: -10 }, left: [0, 10] },
    { name: "right alignment", props: { justification: "RightAlign" }, left: [5, 5] },
    { name: "centring", props: { justification: "CenterAlign" }, left: [2.5, 2.5] },
  ])("places lines for $name", ({ props, left }) => {
    const { lines } = compose("aaaa bbbb cccc dddd", props)
    expect(lines.slice(0, 2).map((line) => line.runs[0]!.x)).toEqual(left)
  })

  it("sets what stands before a tab at the hanging indent, and aligns text to a right stop", () => {
    const hanging = compose([text("1."), { kind: "tab", style: NONE }, text("aaaa bbbb cc"), BREAK], { leftIndent: 15, firstLineIndent: -15 })
    expect(hanging.texts).toEqual(["1.aaaa", "bbbb cc"])
    expect(hanging.lines[0]!.runs.map((run) => run.x)).toEqual([0, 15])
    expect(hanging.lines[1]!.runs[0]!.x).toBe(15)

    const stops = compose([{ kind: "tab", style: NONE }, text("12"), { kind: "tab", style: NONE }, text("aaaa"), BREAK], {
      tabList: [{ position: 20, alignment: "RightAlign", leader: "" }, { position: 25, alignment: "LeftAlign", leader: "" }],
    })
    expect(stops.lines[0]!.runs.map((run) => run.x)).toEqual([10, 25])
  })

  it("passes over a right stop its text cannot stand against, and lets text before a late tab wrap", () => {
    // A list style: a right stop for a number, then a left stop for the text. A bullet's text is
    // far too long for the right stop, so it starts at the left one and wraps under itself.
    const bullet = compose([text("*"), { kind: "tab", style: NONE }, text("aaaa bbbb cccc"), BREAK], {
      leftIndent: 10,
      firstLineIndent: -10,
      tabList: [{ position: 8, alignment: "RightAlign", leader: "" }, { position: 10, alignment: "LeftAlign", leader: "" }],
    }, 60)
    expect(bullet.texts).toEqual(["*aaaa bbbb", "cccc"])
    expect(bullet.lines[0]!.runs.map((run) => run.x)).toEqual([0, 10])
    expect(bullet.lines[1]!.runs[0]!.x).toBe(10)

    // The tab falls after the first line is full: it holds nothing on that line.
    expect(compose([text("aaaa bbbb cccc"), { kind: "tab", style: NONE }, BREAK]).texts).toEqual(["aaaa bbbb", "cccc"])
  })

  it("draws a character's outline behind its fill, and none for the swatch None", () => {
    const source = {
      ...model({ ranges: [range(0, [text("Job"), text("x", { props: { strokeColor: "Swatch/None" } }), BREAK], { strokeColor: "Color/Paper", strokeWeight: 4 })] }),
      colors: { "Color/Paper": "rgb(255 255 255)" },
    }
    const document = new PagedDocument(source, measurer)
    document.paginate()
    const formats = new Map(document.displayFormats(0).map((format) => [format.id, format]))
    const [title, plain] = document.page(0).ops
      .filter((op): op is DisplayLine => op.op === "line")[0]!
      .runs.map((run) => formatRule(formats.get(run.format)!))
    expect(title).toContain("stroke:rgb(255 255 255);stroke-width:4px;paint-order:stroke")
    expect(plain).not.toContain("stroke")
  })

  it("sets a drop cap beside the lines it spans and indents only those", () => {
    const { composed, texts } = compose("Abbb cccc dd eeee ffff gggg", { dropCapCharacters: 1, dropCapLines: 2 }, 60)
    expect(composed.dropCount).toBe(1)
    expect(composed.dropWidth).toBeGreaterThan(5)
    expect(texts[0]).toBe("bbb cccc")
    expect([0, 1, 2].map((line) => lineLeft(composed, line))).toEqual([composed.dropWidth, composed.dropWidth, 0])
  })
})

describe("paginator", () => {
  const four = "aaaa bbbb cccc dddd eeee ffff gggg hhhh"
  const three = "aaaa bbbb cccc dddd eeee ffff"
  const one = "Heading"

  it.each<{ name: string; ranges: IdmlLayoutParagraph[]; frames?: number; starts: [number, number][]; overset?: number }>([
    { name: "splits a paragraph where the column ends", ranges: [range(0, four), range(1, three)], frames: 2, starts: [[0, 0], [1, 1], [2, 0]] },
    {
      name: "moves a paragraph whose first lines would be orphaned",
      ranges: [range(0, four), range(1, three, { keepLinesTogether: true, keepFirstLines: 2, keepLastLines: 2 })],
      frames: 2,
      starts: [[0, 0], [1, 0], [2, 0]],
    },
    {
      name: "does not leave a widow",
      ranges: [range(0, "aaaa bbbb cccc dddd eeee ffff"), range(1, three, { keepLinesTogether: true, keepFirstLines: 1, keepLastLines: 2 })],
      frames: 2,
      starts: [[0, 0], [1, 1], [2, 0]],
    },
    {
      name: "keeps all lines of a paragraph together",
      ranges: [range(0, three), range(1, three, { keepLinesTogether: true, keepAllLinesTogether: true })],
      frames: 2,
      starts: [[0, 0], [1, 0], [2, 0]],
    },
    {
      name: "moves a heading with the paragraph it is kept with",
      ranges: [range(0, four), range(1, one, { keepWithNext: 1 }), range(2, three)],
      frames: 2,
      starts: [[0, 0], [1, 0], [3, 0]],
    },
    {
      name: "starts the next column at a column break character",
      ranges: [range(0, [text("aaaa"), { kind: "break", style: NONE, props: { paragraphBreakType: "NextColumn" } }]), range(1, three)],
      frames: 2,
      starts: [[0, 0], [1, 0], [2, 0]],
    },
    {
      name: "starts a paragraph on the next page when its style says so",
      ranges: [range(0, "aaaa"), range(1, three, { startParagraph: "NextPage" })],
      frames: 2,
      starts: [[0, 0], [1, 0], [2, 0]],
    },
    {
      name: "adds columns for text that does not fit",
      ranges: [range(0, four), range(1, four), range(2, four)],
      frames: 2,
      starts: [[0, 0], [1, 1], [2, 2], [3, 0]],
      overset: 1,
    },
  ])("$name", ({ ranges, frames, starts, overset }) => {
    const document = paginated({ ranges, ...(frames ? { frames } : {}) })
    const [flow] = document.flows
    expect(flow!.starts.map((start) => [start.paragraph, start.line])).toEqual(starts)
    expect(flow!.overset).toBe(overset ?? 0)
    expect(document.pageCount).toBe((frames ?? 1) + (overset ?? 0))
    if (overset) expect(document.page(frames ?? 1).notes).toContain("overset")
  })

  it("sets lines on their baselines, with paragraph spacing between paragraphs and none at a column top", () => {
    const document = paginated({
      ranges: [range(0, "aaaa bbbb cccc", { spaceBefore: 6 }), range(1, "dddd", { spaceBefore: 6, spaceAfter: 3 }), range(2, "eeee")],
    })
    const lines = document.page(0).ops.filter((op): op is DisplayLine => op.op === "line")
    // The frame's top is at 10; first baseline one leading below it.
    expect(lines.map((line) => line.y)).toEqual([22, 34, 52, 67])
    expect(lines.map((line) => line.key)).toEqual([`${MEMBER}#p0`, `${MEMBER}#p0`, `${MEMBER}#p1`, `${MEMBER}#p2`])

    // A style with its own space between its paragraphs: 1 pt between the two list paragraphs,
    // and the style's space before and after only where it meets another style.
    const list = paginated({
      ranges: [range(0, "aaaa"), range(1, "bbbb", undefined, "List"), range(2, "cccc", undefined, "List"), range(3, "dddd")],
      styles: { List: { ...BODY, spaceBefore: 6, spaceAfter: 3, sameParaStyleSpacing: 1 } },
    })
    expect(list.page(0).ops.filter((op): op is DisplayLine => op.op === "line").map((line) => line.y)).toEqual([22, 40, 53, 68])
  })

  const words = ["aa", "bbbb", "cccccc", "ddd", "e", "fffff"]
  const filler = (seed: number, count: number): string => (
    Array.from({ length: count }, (_, index) => words[(seed * 7 + index * 5) % words.length]).join(" ")
  )
  const book = (): IdmlLayoutParagraph[] => Array.from({ length: 40 }, (_, index) => range(
    index,
    filler(index, 4 + (index * 5) % 17),
    index % 9 === 4
      ? { keepWithNext: 1 }
      : index % 7 === 3
        ? { keepLinesTogether: true, keepFirstLines: 2, keepLastLines: 2, spaceBefore: 4 }
        : undefined,
  ))

  it.each<{ name: string; edit: number; value: string }>([
    { name: "a paragraph grows", edit: 5, value: filler(3, 40) },
    { name: "a paragraph shrinks to a word", edit: 12, value: "a" },
    { name: "the first paragraph changes", edit: 0, value: filler(1, 25) },
    { name: "the last paragraph grows into new columns", edit: 39, value: filler(2, 120) },
    { name: "a kept heading grows", edit: 22, value: filler(5, 30) },
    { name: "an edit changes nothing on the page", edit: 8, value: filler(8, 4 + (8 * 5) % 17).replace("cccccc", "cccccd") },
  ])("repaginating after $name equals paginating from scratch", ({ edit, value }) => {
    const frames = 48
    const live = paginated({ ranges: book(), frames })
    const change = live.repaginate(live.apply([{ key: `${MEMBER}#p${edit}`, slots: [[0, value]] }]))

    const ranges = book()
    ranges[edit] = range(edit, value, ranges[edit]!.props)
    const fresh = paginated({ ranges, frames })
    expect(live.flows[0]!.starts).toEqual(fresh.flows[0]!.starts)
    expect(live.pageCount).toBe(fresh.pageCount)

    // Every page it did not report is drawn as before; the ones it did match a fresh layout.
    const before = paginated({ ranges: book(), frames })
    for (let index = 0; index < fresh.pageCount; index += 1) {
      const expected = lineTexts(fresh.page(index))
      expect(lineTexts(live.page(index))).toEqual(expected)
      if (!change.all && !change.pages.includes(index)) expect(lineTexts(before.page(index))).toEqual(expected)
    }
  })

  it("puts the source text back when a patch clears a slot", () => {
    const document = paginated({ ranges: [range(0, "aaaa bbbb")] })
    document.repaginate(document.apply([{ key: `${MEMBER}#p0`, slots: [[0, "zz"]] }]))
    expect(lineTexts(document.page(0))).toEqual(["zz"])
    document.repaginate(document.apply([{ key: `${MEMBER}#p0`, slots: [[0, null]] }]))
    expect(lineTexts(document.page(0))).toEqual(["aaaa bbbb"])
  })

  it("draws the master's running header from the text on each page, with the page's number", () => {
    const verse = (index: number, label: string): IdmlLayoutParagraph => range(index, [
      text(label, { style: "ref", slot: 0 }),
      text(" aaaa bbbb cccc dddd eeee ffff gggg", { slot: 1 }),
      BREAK,
    ])
    const document = paginated({
      ranges: [verse(0, "1:1"), verse(1, "1:2"), verse(2, "1:3")],
      frames: 3,
      master: [range(0, [
        { kind: "variable", variable: "first", resultText: "stale", style: NONE },
        text(" p", { slot: 0 }),
        { kind: "marker", marker: "page-number", style: NONE },
        BREAK,
      ])],
    })
    // Page 2 starts in the middle of 1:2 and holds the start of 1:3; page 3 has no reference of
    // its own and keeps the last one before it.
    expect([0, 1, 2].map((index) => lineTexts(document.page(index))[0])).toEqual(["1:1 p1", "1:3 p2", "1:3 p3"])
  })

  it("sets again whatever was set while the measurer was guessing", () => {
    const cache = new WidthCache()
    const document = new PagedDocument(model({ ranges: [range(0, "aaaa bbbb cccc dddd")] }), cache)
    document.warm()
    const asked = cache.takeMisses()
    expect(asked.flatMap((request) => request.texts).sort()).toEqual([" ", "aaaa", "bbbb", "cccc", "dddd"])
    // Paginating before the widths arrive uses guesses; once they are stored, settle() redoes it.
    document.paginate()
    for (const request of asked) cache.store(request.face, request.texts, request.texts.map((each) => each.length * 0.25))
    cache.takeMisses()
    expect(document.settle()).toBe(true)
    expect(lineTexts(document.page(0))).toEqual(["aaaa bbbb cccc dddd"])
    expect(document.settle()).toBe(false)
  })
})
