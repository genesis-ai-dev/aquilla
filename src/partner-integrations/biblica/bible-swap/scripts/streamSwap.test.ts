/**
 * The Bible-driven swap (`streamSwap/`).
 *
 * The scripture of the result is the translated Bible's, whatever the study's
 * chapter headings and markers say. The study's own paragraphs keep their
 * place. A result that lost a verse or a note is refused.
 */
import fs from "fs";
import { describe, it, expect } from "vitest";
import { applyBibleSwapWithShared, buildBibleSwapSharedResources } from "../index";
import {
    applyStreamSwap,
    assertScriptureConserved,
    assertStudyParagraphsKept,
    readStoryUnits,
    StreamSwapError,
} from "../streamSwap";
import {
    languageFixture,
    loadMainStory,
    volumeFilesExist,
    volumePaths,
} from "./bibleSwapValidation";
import { parseValidatorStory, runValidatorAnalysis } from "./validatorHarness";
import { normalizeBibleStoryXmlGlyphs } from "../bibleTextNormalization";

const NONE = "$ID/[No character style]";

const range = (style: string, body: string): string =>
    `<CharacterStyleRange AppliedCharacterStyle="CharacterStyle/${style}">${body}</CharacterStyleRange>`;
const text = (value: string): string => range(NONE, `<Content>${value}</Content>`);
const marker = (style: string, value: string): string =>
    range(style, `<Content>${value}</Content>`);
const RETURN = range(NONE, "<Br />");

const para = (style: string, ...ranges: string[]): string =>
    `<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle/${style}">${ranges.join("")}</ParagraphStyleRange>`;

/** One verse, without the paragraph around it. `chapter` adds the hidden chapter marker. */
function verseRanges(number: number, value: string, chapter?: number): string {
    return (
        marker("cv%3av", String(number)) +
        (chapter === undefined ? "" : marker("meta%3ac", `${chapter}:`)) +
        marker("meta%3av", String(number)) +
        text(value) +
        marker("meta%3av", String(number))
    );
}

/** `count` verses, one poetry line each, texts `{word} {chapter}:{verse}`. */
function chapter(word: string, number: number, count: number, from = 1): string[] {
    return Array.from({ length: count }, (_, i) =>
        para(
            "text%3aq1",
            verseRanges(from + i, `${word} ${number}:${from + i}`, i === 0 && from === 1 ? number : undefined),
            RETURN
        )
    );
}

const heading = (value: string): string => para("head%3acl", text(value), RETURN);
const note = (value: string, ...extra: string[]): string =>
    para("intro%3aipi", text(value), ...extra, RETURN);
/** A superscription the translation numbers as verse 1. */
const titleVerse = (word: string, number: number): string =>
    para("head%3ad_h", verseRanges(1, `${word} ${number}:1`, number), RETURN);

function story(book: string, units: string[]): string {
    return `<?xml version="1.0"?><Story Self="u1">\n${[para("meta%3abk", text(book), RETURN), ...units].join("\n")}\n</Story>`;
}

/** Every piece of text in the story, in reading order, markers left out. */
function reading(xml: string): string[] {
    const texts: string[] = [];
    for (const match of xml.matchAll(
        /AppliedCharacterStyle="CharacterStyle\/\$ID\/\[No character style\]"><Content>([^<]+)<\/Content>/g
    )) {
        texts.push(match[1]);
    }
    return texts;
}

interface Case {
    name: string;
    study: string[];
    bible: string[];
    /** Text of the result in reading order, after the book marker. */
    expected: string[];
}

const count = (xml: string, needle: string): number => xml.split(needle).length - 1;

const CASES: Case[] = [
    {
        // The project's headings carry the translation's numbers ("Псалом 51"
        // sits over the study's Psalm 52). Neither they nor the study's
        // markers choose a chapter.
        name: "translated headings one lower than the study's own chapter numbers",
        study: [
            heading("Псалом 51"),
            ...chapter("EN", 52, 2),
            note("NOTE 52"),
            heading("Псалом 52"),
            ...chapter("EN", 53, 2),
            note("NOTE 53"),
        ],
        bible: [
            heading("Псалом 51"),
            ...chapter("RU", 51, 2),
            heading("Псалом 52"),
            ...chapter("RU", 52, 2),
        ],
        expected: [
            "Псалом 51", "RU 51:1", "RU 51:2", "NOTE 52",
            "Псалом 52", "RU 52:1", "RU 52:2", "NOTE 53",
        ],
    },
    {
        // English Psalms 9 and 10 are one psalm in the translation. Its text
        // appears once, the study's second heading goes, both notes stay.
        name: "two study chapters the translation joins",
        study: [
            heading("Psalm 9"),
            ...chapter("EN", 9, 3),
            note("NOTE 9"),
            heading("Psalm 10"),
            ...chapter("EN", 10, 2),
            note("NOTE 10"),
            heading("Psalm 11"),
            ...chapter("EN", 11, 2),
            note("NOTE 11"),
        ],
        bible: [
            heading("Псалом 9"),
            ...chapter("RU", 9, 5),
            heading("Псалом 10"),
            ...chapter("RU", 10, 2),
        ],
        expected: [
            "Псалом 9", "RU 9:1", "RU 9:2", "RU 9:3", "NOTE 9", "RU 9:4", "RU 9:5", "NOTE 10",
            "Псалом 10", "RU 10:1", "RU 10:2", "NOTE 11",
        ],
    },
    {
        // English Psalm 116 is two psalms in the translation.
        name: "one study chapter the translation splits",
        study: [
            heading("Psalm 116"),
            ...chapter("EN", 116, 2),
            note("NOTE 116:2"),
            ...chapter("EN", 116, 3, 3),
            note("NOTE 116"),
            heading("Psalm 117"),
            ...chapter("EN", 117, 2),
            note("NOTE 117"),
        ],
        bible: [
            heading("Псалом 114"),
            ...chapter("RU", 114, 2),
            heading("Псалом 115"),
            ...chapter("RU", 115, 3),
            heading("Псалом 116"),
            ...chapter("RU", 116, 2),
        ],
        expected: [
            "Псалом 114", "RU 114:1", "RU 114:2", "NOTE 116:2",
            "Псалом 115", "RU 115:1", "RU 115:2", "RU 115:3", "NOTE 116",
            "Псалом 116", "RU 116:1", "RU 116:2", "NOTE 117",
        ],
    },
    {
        name: "a chapter with more verses, then one with fewer, and a note in the middle",
        study: [
            ...chapter("EN", 1, 2),
            note("NOTE 1:2"),
            ...chapter("EN", 1, 1, 3),
            note("NOTE 1 END"),
            ...chapter("EN", 2, 4),
            note("NOTE 2"),
        ],
        bible: [...chapter("RU", 1, 5), ...chapter("RU", 2, 3)],
        expected: [
            "RU 1:1", "RU 1:2", "NOTE 1:2", "RU 1:3", "RU 1:4", "RU 1:5", "NOTE 1 END",
            "RU 2:1", "RU 2:2", "RU 2:3", "NOTE 2",
        ],
    },
    {
        // The translation numbers the psalm title as verse 1, so its verses
        // run one ahead. The note stays behind the same sentence.
        name: "a note after its verse when the translation numbers the title",
        study: [
            heading("Psalm 3"),
            para("head%3ad_h", text("EN TITLE"), RETURN),
            ...chapter("EN", 3, 2),
            note("NOTE 3:2"),
            ...chapter("EN", 3, 1, 3),
        ],
        bible: [heading("Псалом 3"), titleVerse("RU", 3), ...chapter("RU", 3, 3, 2)],
        expected: ["Псалом 3", "RU 3:1", "RU 3:2", "RU 3:3", "NOTE 3:2", "RU 3:4"],
    },
    {
        // The Bible packs verses 1–3 into one paragraph. The note goes between
        // two of its verses; no verse is cut.
        name: "a note after a verse in the middle of a Bible paragraph",
        study: [...chapter("EN", 1, 2), note("NOTE 1:2"), ...chapter("EN", 1, 1, 3)],
        bible: [
            para(
                "text%3ap",
                verseRanges(1, "RU 1:1", 1),
                verseRanges(2, "RU 1:2"),
                verseRanges(3, "RU 1:3"),
                RETURN
            ),
        ],
        expected: ["RU 1:1", "RU 1:2", "NOTE 1:2", "RU 1:3"],
    },
    {
        // The study parks the next chapter's opening marker at the end of the
        // note before it. The note stays; the marker would name a chapter the
        // translation numbers differently.
        name: "a note that ends with a leftover chapter marker",
        study: [
            ...chapter("EN", 1, 2),
            note("NOTE 1", marker("meta%3ac", "2:"), marker("meta%3av", "1")),
            ...chapter("EN", 2, 2),
        ],
        bible: [...chapter("RU", 1, 2), ...chapter("RU", 2, 2)],
        expected: ["RU 1:1", "RU 1:2", "NOTE 1", "RU 2:1", "RU 2:2"],
    },
    {
        name: "a paragraph in a style the swap does not know",
        study: [
            ...chapter("EN", 1, 1),
            para("box%3asidebar", text("BOX"), RETURN),
            ...chapter("EN", 1, 1, 2),
        ],
        bible: [...chapter("RU", 1, 2)],
        expected: ["RU 1:1", "BOX", "RU 1:2"],
    },
];

describe("Bible-driven swap", () => {
    it.each(CASES)("$name", ({ study, bible, expected }) => {
        const studyXml = story("PSA", study);
        const bibleXml = story("PSA", bible);
        const { xml } = applyStreamSwap(studyXml, bibleXml);

        expect(reading(xml)).toEqual(["PSA", ...expected]);
        expect(xml).not.toContain("EN ");
        // The only chapter and verse markers are the Bible's.
        for (const style of ['CharacterStyle/meta%3ac"', 'CharacterStyle/meta%3av"']) {
            expect(count(xml, style)).toBe(count(bibleXml, style));
        }

        // The delivery validator reads the result as it reads the Bible.
        const bibleVerses = parseValidatorStory(bibleXml).verses;
        const exportVerses = parseValidatorStory(xml).verses;
        expect(
            Object.fromEntries(Object.entries(exportVerses).map(([key, v]) => [key, v.text]))
        ).toEqual(Object.fromEntries(Object.entries(bibleVerses).map(([key, v]) => [key, v.text])));
    });

    it("refuses a result that lost a study paragraph or changed a verse", () => {
        const bibleXml = story("PSA", [...chapter("RU", 1, 2)]);
        const { xml } = applyStreamSwap(
            story("PSA", [...chapter("EN", 1, 1), note("NOTE"), ...chapter("EN", 1, 1, 2)]),
            bibleXml
        );
        const written = readStoryUnits(xml).units;
        const bibleUnits = readStoryUnits(bibleXml).units;
        const noteXml = note("NOTE");
        const kept = [written[0].xml, noteXml];

        expect(() => assertStudyParagraphsKept(kept, written, written.length)).not.toThrow();
        expect(() => assertScriptureConserved(bibleUnits, written, ["PSA"])).not.toThrow();

        const withoutNote = written.filter((unit) => unit.xml !== noteXml);
        expect(() => assertStudyParagraphsKept(kept, withoutNote, withoutNote.length)).toThrow(
            StreamSwapError
        );

        const withoutVerse = written.filter((unit) => !unit.xml.includes("RU 1:2"));
        expect(() => assertScriptureConserved(bibleUnits, withoutVerse, ["PSA"])).toThrow(
            /missing PSA 1:2/
        );
    });
});

// ---------------------------------------------------------------------------
// The real volume that kept failing: Russian JOB-SNG
// ---------------------------------------------------------------------------

const RUSSIAN_PSALMS = languageFixture("russian").volumes.find(
    (pair) => pair.volume === "JOB-SNG"
)!;

/**
 * The project the bug came from had its psalm headings translated, with the
 * Russian numbers: "Псалом 51" over the study's Psalm 52. The English study
 * file is put in that shape here.
 */
function withRussianPsalmHeadings(studyXml: string): string {
    return studyXml.replace(
        /(<ParagraphStyleRange AppliedParagraphStyle="ParagraphStyle\/head%3acl[^>]*>[\s\S]*?<Content>)Psalm (\d+)/g,
        (_whole, lead: string, digits: string) => {
            const english = Number(digits);
            return `${lead}Псалом ${english >= 10 && english <= 147 ? english - 1 : english}`;
        }
    );
}

/**
 * Text of every paragraph in the given styles, in order. Leftover chapter and
 * verse markers are left out on both sides: the swap removes them.
 */
function paragraphTexts(xml: string, style: RegExp): string[] {
    const markers =
        /<CharacterStyleRange AppliedCharacterStyle="CharacterStyle\/meta%3a[cv]"[^>]*>[\s\S]*?<\/CharacterStyleRange>/g;
    return readStoryUnits(xml)
        .units.filter((unit) => style.test(unit.style))
        .map((unit) =>
            [...unit.xml.replace(markers, "").matchAll(/<Content>([\s\S]*?)<\/Content>/g)]
                .map((match) => match[1])
                .join("")
        );
}

describe.skipIf(!volumeFilesExist(RUSSIAN_PSALMS, "russian"))(
    "Bible-driven swap on the real Russian JOB-SNG",
    () => {
        it("writes every verse of the Russian Bible and keeps every study note", async () => {
            const paths = volumePaths(RUSSIAN_PSALMS, "russian");
            expect(fs.existsSync(paths.study)).toBe(true);
            const studyXml = withRussianPsalmHeadings(await loadMainStory(paths.study));
            expect(studyXml).toContain("Псалом 51");
            const bibleXml = normalizeBibleStoryXmlGlyphs(await loadMainStory(paths.bible));

            // The export's own path: language and volume choose the engine.
            const shared = buildBibleSwapSharedResources(bibleXml, "structure", "russian");
            const { xml } = applyBibleSwapWithShared(studyXml, bibleXml, "structure", shared, {
                language: "russian",
                studyVolume: "JOB-SNG",
            });

            const analysis = runValidatorAnalysis(
                parseValidatorStory(studyXml),
                parseValidatorStory(bibleXml),
                parseValidatorStory(xml)
            );
            expect(analysis.verseCounts.export).toBe(analysis.verseCounts.bible);
            expect(analysis.issues.map((r) => `${r.book} ${r.chapter}:${r.verse}`)).toEqual([]);

            const kept = /^(?:intro:|bb$)/;
            expect(paragraphTexts(xml, kept)).toEqual(paragraphTexts(studyXml, kept));
        }, 600000);
    }
);
