import { describe, it, expect } from "vitest";
import {
    applyBibleSwapWithShared,
    buildBibleChapterBlockIndex,
    buildBibleSwapSharedResources,
} from "../index";
import { buildBibleVerseIndex } from "../surgicalSwap";
import { extractSliceByVerseRange } from "../chapterBlocks";
import {
    bookStory,
    chapterVerse,
    introNote,
} from "./boundaryTestHelpers";

const NO_STYLE = "CharacterStyle/$ID/[No character style]";

function danStory(body: string): string {
    return bookStory("DAN", body);
}

function jonStory(body: string): string {
    return bookStory("JON", body);
}

/**
 * The swap a Russian export runs. Russian follows the Bible's own chapters
 * (`streamSwap/`), so these cases hold without a versification plan: the
 * Bible's extra verses are simply part of what is written.
 */
function russianSwap(study: string, bible: string): string {
    return applyBibleSwapWithShared(
        study,
        bible,
        "structure",
        buildBibleSwapSharedResources(bible, "structure", "russian"),
        { language: "russian", studyVolume: "JOB-SNG" }
    ).xml;
}

describe("Russian swap writes the Bible's verses, however many the study has", () => {
    it("indexes bible verses when meta:c is omitted (single-chapter book)", () => {
        const bible = bookStory(
            "OBA",
            `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/text%3ap">
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/cv%3av"><Content>1</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>1</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>Russian OBA 1:1.</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>1</Content></CharacterStyleRange>
</ParagraphStyleRange>
<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/text%3ap">
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/cv%3av"><Content>2</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>2</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>Russian OBA 1:2.</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>2</Content></CharacterStyleRange>
</ParagraphStyleRange>`
        );
        const idx = buildBibleVerseIndex(bible);
        expect(idx.has("OBA|1|1")).toBe(true);
        expect(idx.has("OBA|1|2")).toBe(true);
    });

    it("ignores InDesign <?ACE?> anchors as chapter markers (PHM / 2JN)", () => {
        const bible = bookStory(
            "PHM",
            `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/text%3ap">
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/cv%3av"><Content>1</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3ac"><Content><?ACE 3?></Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>1</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>Russian PHM 1:1.</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>1</Content></CharacterStyleRange>
</ParagraphStyleRange>
<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/text%3ap">
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/cv%3av"><Content>2</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>2</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>Russian PHM 1:2.</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>2</Content></CharacterStyleRange>
</ParagraphStyleRange>`
        );
        const idx = buildBibleVerseIndex(bible);
        expect(idx.has("PHM|1|1")).toBe(true);
        expect(idx.has("PHM|1|2")).toBe(true);
        expect(idx.has("PHM|3|1")).toBe(false);

        const blocks = buildBibleChapterBlockIndex(bible);
        expect(blocks.get("PHM|1")).toBeDefined();
        expect(blocks.get("PHM|3")).toBeUndefined();
    });

    it("does not include trailing section headings in a verse-range slice", () => {
        const block =
            chapterVerse("1", "20", "Russian 1:20.", "ParagraphStyle/text%3ap", true) +
            chapterVerse("1", "21", "Russian 1:21.", "ParagraphStyle/text%3ap", false) +
            `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/head%3as1">
  <CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>Next section</Content><Br /></CharacterStyleRange>
</ParagraphStyleRange>`;
        const slice = extractSliceByVerseRange(block, 1, 21);
        expect(slice).toContain("Russian 1:21.");
        expect(slice).not.toContain("Next section");
    });

    it("appends DAN 3:31-33 when study ends at verse 30", () => {
        const studyVerses = Array.from({ length: 30 }, (_, i) =>
            chapterVerse("3", String(i + 1), `English 3:${i + 1}.`, "ParagraphStyle/text%3ap", i === 0)
        ).join("");
        const study = danStory(studyVerses);

        const bibleVerses =
            Array.from({ length: 33 }, (_, i) =>
                chapterVerse(
                    "3",
                    String(i + 1),
                    `Russian 3:${i + 1}.`,
                    "ParagraphStyle/text%3ap",
                    i === 0
                )
            ).join("");
        const bible = danStory(bibleVerses);

        const xml = russianSwap(study, bible);

        expect(xml).toContain("Russian 3:31.");
        expect(xml).toContain("Russian 3:33.");
        expect(xml).not.toContain("English 3:30.");
    });

    it("appends JON 2:11 when study ends at verse 10", () => {
        const study =
            jonStory(
                chapterVerse("2", "1", "English 2:1.", "ParagraphStyle/text%3ap", true) +
                    Array.from({ length: 9 }, (_, i) =>
                        chapterVerse(
                            "2",
                            String(i + 2),
                            `English 2:${i + 2}.`,
                            "ParagraphStyle/text%3ap",
                            false
                        )
                    ).join("")
            );
        const bible =
            jonStory(
                chapterVerse("2", "1", "Russian 2:1.", "ParagraphStyle/text%3ap", true) +
                    Array.from({ length: 10 }, (_, i) =>
                        chapterVerse(
                            "2",
                            String(i + 2),
                            `Russian 2:${i + 2}.`,
                            "ParagraphStyle/text%3ap",
                            false
                        )
                    ).join("")
            );

        const xml = russianSwap(study, bible);

        expect(xml).toContain("Russian 2:11.");
        expect(xml).not.toContain("English 2:10.");
    });

    it("appends PSA 62:13 onto the chapter content before trailing study notes", () => {
        const study = bookStory(
            "PSA",
            chapterVerse("62", "1", "English 62:1.", "ParagraphStyle/text%3aq1", true) +
                Array.from({ length: 11 }, (_, i) =>
                    chapterVerse(
                        "62",
                        String(i + 2),
                        `English 62:${i + 2}.`,
                        "ParagraphStyle/text%3aq1",
                        false
                    )
                ).join("") +
                introNote("Psalm study note.")
        );
        const bible = bookStory(
            "PSA",
            chapterVerse("62", "1", "Russian 62:1.", "ParagraphStyle/text%3aq1", true) +
                Array.from({ length: 12 }, (_, i) =>
                    chapterVerse(
                        "62",
                        String(i + 2),
                        `Russian 62:${i + 2}.`,
                        "ParagraphStyle/text%3aq1",
                        false
                    )
                ).join("")
        );

        const xml = russianSwap(study, bible);
        const exportIdx = buildBibleVerseIndex(xml);
        const expected = buildBibleVerseIndex(bible).get("PSA|62|13")?.text ?? "";

        expect(expected.length).toBeGreaterThan(0);
        expect(exportIdx.get("PSA|62|13")?.text).toBe(expected);
        expect(xml).toContain("Psalm study note.");
    });

    function psalmLabel(text: string): string {
        return `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/head%3acl"><CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>${text}</Content><Br /></CharacterStyleRange></ParagraphStyleRange>`;
    }

    function psalmVerses(
        chapter: string,
        count: number,
        word: string,
        markChapter: boolean
    ): string {
        return Array.from({ length: count }, (_, i) =>
            chapterVerse(
                chapter,
                String(i + 1),
                `${word} ${chapter}:${i + 1}.`,
                "ParagraphStyle/text%3aq1",
                markChapter && i === 0
            )
        ).join("");
    }

    it("writes a longer psalm whole and the next one under the Bible's own heading", () => {
        const study = bookStory(
            "PSA",
            psalmLabel("Psalm 9") +
                psalmVerses("9", 3, "English", true) +
                psalmLabel("Psalm 10") +
                psalmVerses("10", 3, "English", true)
        );
        const bible = bookStory(
            "PSA",
            psalmLabel("Псалом 9") +
                psalmVerses("9", 6, "Russian", true) +
                psalmLabel("Псалом 10") +
                psalmVerses("10", 2, "Russian", true)
        );

        const xml = russianSwap(study, bible);
        const exportIdx = buildBibleVerseIndex(xml);

        expect(exportIdx.get("PSA|9|1")?.text).toContain("Russian 9:1");
        expect(exportIdx.get("PSA|9|6")?.text).toContain("Russian 9:6");
        expect(exportIdx.get("PSA|9|6")?.text).not.toContain("Russian 10:");
        expect(exportIdx.get("PSA|10|1")?.text).toContain("Russian 10:1");
        expect(exportIdx.get("PSA|10|2")?.text).toContain("Russian 10:2");
        expect(exportIdx.has("PSA|10|3")).toBe(false);
        expect(xml).not.toContain("English 9:");
        expect(xml).not.toContain("English 10:");
        // Chapter headings are the Bible's; the study's are not read or kept.
        expect(xml).toContain("Псалом 10");
        expect(xml).not.toContain("Psalm 10");
    });

    it("fills a psalm whose study chapter number lives only on the chapter label", () => {
        const study = bookStory(
            "PSA",
            psalmLabel("Psalm 23") +
                psalmVerses("23", 2, "English", true) +
                psalmLabel("Psalm 24") +
                psalmVerses("24", 2, "English", false)
        );
        const bible = bookStory(
            "PSA",
            psalmLabel("Псалом 23") +
                psalmVerses("23", 2, "Russian", true) +
                psalmLabel("Псалом 24") +
                psalmVerses("24", 4, "Russian", true)
        );

        const xml = russianSwap(study, bible);
        const exportIdx = buildBibleVerseIndex(xml);

        expect(exportIdx.get("PSA|24|1")?.text).toContain("Russian 24:1");
        expect(exportIdx.get("PSA|24|4")?.text).toContain("Russian 24:4");
        expect(exportIdx.get("PSA|23|2")?.text).toContain("Russian 23:2");
        expect(exportIdx.get("PSA|23|2")?.text).not.toContain("Russian 24:");
    });

    it("keeps a psalm when its closing line names the previous psalm", () => {
        // Biblica study Psalms put the previous psalm's meta:c on the last
        // line (Psalm 52 ends with "51:"), and the notes export rewrites the
        // title ("Псалом 52"). The swap reads neither: a study chapter starts
        // where its verse numbers start again.
        const closingLine = (verse: string, text: string, marker: string) =>
            `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/text%3aq2">
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/cv%3av"><Content>${verse}</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>${verse}</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>${text}</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3ac"><Content>${marker}:</Content></CharacterStyleRange>
  <CharacterStyleRange AppliedCharacterStyle="CharacterStyle/meta%3av"><Content>${verse}</Content></CharacterStyleRange>
</ParagraphStyleRange>`;

        const study = bookStory(
            "PSA",
            psalmLabel("Псалом 51") +
                psalmVerses("51", 2, "English", true) +
                psalmLabel("Псалом 52") +
                `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/head%3ad_h"><CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>For the director of music.</Content></CharacterStyleRange></ParagraphStyleRange>` +
                psalmVerses("52", 1, "English", false) +
                closingLine("2", "English 52:2.", "51") +
                psalmLabel("Псалом 53") +
                psalmVerses("53", 1, "English", true)
        );
        const bible = bookStory(
            "PSA",
            psalmLabel("Псалом 51") +
                psalmVerses("51", 2, "Russian", true) +
                psalmLabel("Псалом 52") +
                psalmVerses("52", 2, "Russian", true) +
                psalmLabel("Псалом 53") +
                psalmVerses("53", 1, "Russian", true)
        );

        const studyIdx = buildBibleVerseIndex(study);
        expect(studyIdx.get("PSA|52|1")?.text).toContain("English 52:1");
        expect(studyIdx.get("PSA|52|2")?.text).toContain("English 52:2");
        expect(studyIdx.get("PSA|51|2")?.text).not.toContain("English 52:");

        const xml = russianSwap(study, bible);
        const exportIdx = buildBibleVerseIndex(xml);

        expect(exportIdx.get("PSA|52|1")?.text).toContain("Russian 52:1");
        expect(exportIdx.get("PSA|52|2")?.text).toContain("Russian 52:2");
        expect(exportIdx.get("PSA|52|2")?.text).not.toContain("Russian 53");
        expect(exportIdx.get("PSA|53|1")?.text).toContain("Russian 53:1");
        expect(exportIdx.get("PSA|51|2")?.text).not.toContain("Russian 52:");
        // The Bible's Psalm 52 prints no superscription, so the study's stays.
        expect(xml).toContain("For the director of music.");
        expect(xml).not.toContain("English 52:");
    });

    it("preserves SNG 1:1 superscription when study has English head:d_h", () => {
        const study = bookStory(
            "SNG",
            `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/head%3ad_h">
  <CharacterStyleRange AppliedCharacterStyle="${NO_STYLE}"><Content>The Song of Songs.</Content><Br /></CharacterStyleRange>
</ParagraphStyleRange>` +
                chapterVerse("1", "1", "English 1:1 title.", "ParagraphStyle/text%3ap", true) +
                chapterVerse("1", "2", "English 1:2.", "ParagraphStyle/text%3ap", false)
        );
        const bible = bookStory(
            "SNG",
            chapterVerse("1", "1", "Russian 1:1 full superscription.", "ParagraphStyle/text%3ap", true) +
                chapterVerse("1", "2", "Russian 1:2.", "ParagraphStyle/text%3ap", false)
        );

        const xml = russianSwap(study, bible);
        const exportIdx = buildBibleVerseIndex(xml);

        expect(xml).toContain("The Song of Songs.");
        expect(exportIdx.get("SNG|1|1")?.text).toBe(
            buildBibleVerseIndex(bible).get("SNG|1|1")?.text
        );
        expect(xml).not.toContain("English 1:1");
    });
});
