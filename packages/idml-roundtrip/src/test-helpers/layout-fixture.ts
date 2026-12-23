import { makeIdml } from "./idml-fixture.js"

const PACKAGING = `xmlns:idPkg="http://ns.adobe.com/AdobeInDesign/idml/1.0/packaging"`

function rectangle(left: number, top: number, right: number, bottom: number): string {
  const point = (x: number, y: number): string => (
    `<PathPointType Anchor="${x} ${y}" LeftDirection="${x} ${y}" RightDirection="${x} ${y}"/>`
  )
  return `<Properties><PathGeometry><GeometryPathType PathOpen="false"><PathPointArray>${
    point(left, top)}${point(left, bottom)}${point(right, bottom)}${point(right, top)
  }</PathPointArray></GeometryPathType></PathGeometry></Properties>`
}

/** Two facing pages, a threaded body story over both, and a master with a running header. */
export async function makeFacingPagesIdml(): Promise<Uint8Array> {
  const frame = (id: string, story: string, previous: string, next: string, x: number): string => (
    `<TextFrame Self="${id}" ParentStory="${story}" PreviousTextFrame="${previous}" NextTextFrame="${next}" `
    + `AppliedObjectStyle="ObjectStyle/body" ItemTransform="1 0 0 1 ${x} -250">${rectangle(0, 0, 160, 500)}`
    + `<TextFramePreference TextColumnCount="2"/></TextFrame>`
  )
  return makeIdml({
    "designmap.xml": `<?xml version="1.0"?><Document ${PACKAGING}>`
      + `<Layer Self="hidden" Visible="false"/>`
      + `<TextVariable Self="vBook" Name="book" VariableType="MatchParagraphStyleType">`
      + `<MatchParagraphStylePreference AppliedParagraphStyle="ParagraphStyle/Title" SearchStrategy="FirstOnPage" TextBefore="" TextAfter=""/></TextVariable>`
      + `<idPkg:Graphic src="Resources/Graphic.xml"/><idPkg:Styles src="Resources/Styles.xml"/>`
      + `<idPkg:MasterSpread src="MasterSpreads/MasterSpread_m.xml"/><idPkg:Spread src="Spreads/Spread_s.xml"/>`
      + `<idPkg:Story src="Stories/Story_body.xml"/><idPkg:Story src="Stories/Story_head.xml"/></Document>`,
    "Resources/Graphic.xml": `<?xml version="1.0"?><idPkg:Graphic ${PACKAGING}>`
      + `<Color Self="Color/Ink" Space="CMYK" ColorValue="100 20 0 43"/><Color Self="Color/Paper" Space="CMYK" ColorValue="0 0 0 0"/>`
      + `</idPkg:Graphic>`,
    "Resources/Styles.xml": `<?xml version="1.0"?><idPkg:Styles ${PACKAGING}>`
      + `<ParagraphStyle Self="ParagraphStyle/$ID/[No paragraph style]" PointSize="12" Justification="LeftAlign"><Properties><AppliedFont type="string">Root Serif</AppliedFont></Properties></ParagraphStyle>`
      + `<ParagraphStyle Self="ParagraphStyle/Base" PointSize="9.5" HorizontalScale="92"><Properties><BasedOn type="string">$ID/[No paragraph style]</BasedOn><Leading type="unit">10</Leading></Properties></ParagraphStyle>`
      + `<ParagraphStyle Self="ParagraphStyle/Body" FirstLineIndent="8" Justification="LeftJustified"><Properties><BasedOn type="object">ParagraphStyle/Base</BasedOn></Properties></ParagraphStyle>`
      + `<ParagraphStyle Self="ParagraphStyle/Title" PointSize="14" StrokeColor="Color/Paper" StrokeWeight="4"><Properties><SameParaStyleSpacing type="unit">0</SameParaStyleSpacing></Properties></ParagraphStyle>`
      + `<CharacterStyle Self="CharacterStyle/Bold" FontStyle="Bold"/>`
      + `<CharacterStyle Self="CharacterStyle/Verse" Position="Superscript"><Properties><BasedOn type="string">CharacterStyle/Bold</BasedOn></Properties></CharacterStyle>`
      + `<ObjectStyle Self="ObjectStyle/body" FillColor="Color/Paper"><TextFramePreference TextColumnCount="1" TextColumnGutter="9" FirstBaselineOffset="LeadingOffset">`
      + `<Properties><InsetSpacing type="list"><ListItem type="unit">1</ListItem><ListItem type="unit">2</ListItem><ListItem type="unit">3</ListItem><ListItem type="unit">4</ListItem></InsetSpacing></Properties></TextFramePreference></ObjectStyle>`
      + `</idPkg:Styles>`,
    "MasterSpreads/MasterSpread_m.xml": `<?xml version="1.0"?><idPkg:MasterSpread ${PACKAGING}><MasterSpread Self="m" Name="A-Body">`
      + `<Page Self="mp1" Name="A" GeometricBounds="-1 -2 599 398" ItemTransform="1 0 0 1 -398 -299"/>`
      + `<Page Self="mp2" Name="A" GeometricBounds="0 0 600 400" ItemTransform="1 0 0 1 0 -300"/>`
      + `<TextFrame Self="mh" ParentStory="head" ItemTransform="1 0 0 1 20 -290">${rectangle(0, 0, 300, 20)}</TextFrame>`
      + `<Rectangle Self="band" FillColor="Color/Ink" FillTint="50" ItemTransform="1 0 0 1 0 0">${rectangle(-400, -300, 400, -295)}</Rectangle>`
      + `<Rectangle Self="ghost" ItemLayer="hidden" FillColor="Color/Ink">${rectangle(0, 0, 10, 10)}</Rectangle>`
      + `</MasterSpread></idPkg:MasterSpread>`,
    "Spreads/Spread_s.xml": `<?xml version="1.0"?><idPkg:Spread ${PACKAGING}><Spread Self="s" ItemTransform="1 0 0 1 0 900">`
      + `<Page Self="p1" Name="8" GeometricBounds="-0.5 0.25 599.5 400.25" ItemTransform="1 0 0 1 -400.25 -299.5" AppliedMaster="m" OverrideList="mx" MasterPageTransform="1 0 0 1 2.25 0.5"><MarginPreference Top="33" Bottom="22" Left="39" Right="21"/></Page>`
      + `<Page Self="p2" Name="9" GeometricBounds="0 0 600 400" ItemTransform="1 0 0 1 0 -300" AppliedMaster="m" MasterPageTransform="1 0 0 1 3 4"/>`
      // Written out of thread order: the model must follow the thread, not the file.
      + frame("f2", "body", "f1", "n", 40) + frame("f1", "body", "n", "f2", -360)
      + `</Spread></idPkg:Spread>`,
    "Stories/Story_body.xml": `<?xml version="1.0"?><idPkg:Story ${PACKAGING}><Story Self="body">`
      + `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Title"><CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]" ParagraphBreakType="NextPage"><Content>Genesis</Content><Br/></CharacterStyleRange></ParagraphStyleRange>`
      + `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Body" SpaceBefore="4"><CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Verse"><Content>1</Content></CharacterStyleRange>`
      + `<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/$ID/[No character style]"><Content>In the\tbeginning</Content><Br/><Content>second</Content></CharacterStyleRange></ParagraphStyleRange>`
      + `</Story></idPkg:Story>`,
    "Stories/Story_head.xml": `<?xml version="1.0"?><idPkg:Story ${PACKAGING}><Story Self="head">`
      + `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/Base"><CharacterStyleRange AppliedCharacterStyle="CharacterStyle/Bold"><Content><?ACE 18?></Content><Content>\tpage </Content>`
      + `<TextVariableInstance Self="tv" Name="book" ResultText="Genesis" AssociatedTextVariable="vBook"/></CharacterStyleRange></ParagraphStyleRange>`
      + `</Story></idPkg:Story>`,
    "Stories/Story_u1.xml": null,
    "Stories/Story_u3.xml": null,
    "Stories/Story_u9.xml": null,
    "Spreads/Spread_u1.xml": null,
    "Resources/TextVariables.xml": null,
  })
}
