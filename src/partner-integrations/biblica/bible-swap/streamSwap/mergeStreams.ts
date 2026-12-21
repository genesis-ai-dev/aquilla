/**
 * Writes one book: the translated Bible's paragraphs in their own order, with
 * the study's paragraphs slotted between them.
 *
 * Nothing here chooses which verses to write. Every Bible paragraph goes out
 * once, so a wrong decision in this file can only put a study note beside the
 * wrong verse.
 */

import {
    boundaryCut,
    compareCuts,
    cutAfterRange,
    cutChangesReading,
    type BibleBook,
    type BibleChapter,
    type BibleVerse,
    type RangeLocation,
    type StreamCut,
} from "./bibleStream";
import { pairChapters, type ChapterGroup } from "./chapterPairing";
import {
    isHeadingStyle,
    isMajorHeadingStyle,
    isSpacerStyle,
    unitHasVerseMarker,
} from "./storyUnits";
import type { StudyBook } from "./studyOutline";

export interface MergedBook {
    /** Paragraph ranges of the book, in output order. */
    pieces: string[];
    /** Study paragraphs written, in study order. */
    kept: string[];
    /** How many of `pieces` came from the Bible (a cut paragraph counts once per part). */
    biblePieces: number;
    versesWritten: number;
    chaptersWritten: number;
}

interface Placed {
    index: number;
    xml: string;
    cut: StreamCut;
}

function total(values: readonly number[], from: number, to: number): number {
    let result = 0;
    for (let i = from; i < to; i++) result += values[i];
    return result;
}

function lastNumber(verse: BibleVerse): number {
    return verse.numbers[verse.numbers.length - 1];
}

/** Where each group of paired chapters ends in the Bible's units. */
function groupEnds(bible: BibleBook, groups: readonly ChapterGroup[]): StreamCut[] {
    const ends: StreamCut[] = [];
    let previous = boundaryCut(0);
    for (const group of groups) {
        let end = previous;
        if (group.bibleTo > group.bibleFrom) {
            const chapter = bible.chapters[group.bibleTo - 1];
            const closing = chapter.verses[chapter.verses.length - 1]?.close ?? null;
            const next: BibleChapter | undefined = bible.chapters[group.bibleTo];
            const afterLastVerse = closing ? cutAfterRange(bible, closing) : null;
            end =
                afterLastVerse && !cutChangesReading(bible, afterLastVerse)
                    ? afterLastVerse
                    : boundaryCut(next ? next.leadStart : bible.units.length);
            if (compareCuts(end, previous) < 0) end = previous;
        }
        ends.push(end);
        previous = end;
    }
    return ends;
}

/**
 * The cut after the Bible verse that stands where study verse number `position`
 * stood, counted through the group's chapters. Verses the Bible numbers as a
 * title are not counted, and neither is a verse that never closes: a note
 * written inside an open verse would be read as part of it.
 */
function cutAtPosition(
    bible: BibleBook,
    group: ChapterGroup,
    position: number,
    fallback: StreamCut
): StreamCut {
    const closes: RangeLocation[] = [];
    let at = -1;
    let offset = 0;
    for (let c = group.bibleFrom; c < group.bibleTo; c++) {
        const chapter = bible.chapters[c];
        for (const verse of chapter.verses) {
            if (verse.isTitle || !verse.close) continue;
            if (offset + lastNumber(verse) - chapter.titleCount <= position) at = closes.length;
            closes.push(verse.close);
        }
        offset += chapter.contentCount;
    }
    if (at < 0) return fallback;
    return readableCutNear(bible, closes, at) ?? fallback;
}

/** How far a note may move from its verse to find a place that reads the same. */
const MAX_VERSE_SHIFT = 6;

/**
 * The cut after `closes[at]`, or after the nearest verse where a cut leaves
 * the validator's reading alone. A later verse is tried before an earlier one:
 * a note may trail the passage it explains, it should not interrupt it.
 */
function readableCutNear(
    bible: BibleBook,
    closes: readonly RangeLocation[],
    at: number
): StreamCut | null {
    for (let shift = 0; shift <= MAX_VERSE_SHIFT; shift++) {
        for (const index of shift === 0 ? [at] : [at + shift, at - shift]) {
            if (index < 0 || index >= closes.length) continue;
            const cut = cutAfterRange(bible, closes[index]);
            if (!cutChangesReading(bible, cut)) return cut;
        }
    }
    return null;
}

/**
 * A study note that stood under a book-part title ("Book II", "Psalms 42—72")
 * goes under the Bible's title for that part, as long as another heading
 * follows. It never lands between a heading and that heading's first verse.
 */
function pastMajorHeadings(bible: BibleBook, cut: StreamCut): StreamCut {
    if (cut.offset !== 0) return cut;
    let lastMajor = -1;
    let u = cut.unit;
    for (; u < bible.units.length; u++) {
        const unit = bible.units[u];
        if (unitHasVerseMarker(unit)) break;
        if (isMajorHeadingStyle(unit.style)) lastMajor = u;
        else if (!isSpacerStyle(unit.style)) break;
    }
    if (lastMajor < 0 || u >= bible.units.length) return cut;
    return isHeadingStyle(bible.units[u].style) ? boundaryCut(lastMajor + 1) : cut;
}

/** Behind the chapter's last heading, ahead of its first verse. */
function cutUnderChapterHeadings(bible: BibleBook, chapter: BibleChapter): StreamCut {
    for (let u = chapter.firstUnit - 1; u >= chapter.leadStart; u--) {
        if (isHeadingStyle(bible.units[u].style)) return boundaryCut(u + 1);
    }
    return boundaryCut(chapter.leadStart);
}

function placeStudyUnits(study: StudyBook, bible: BibleBook): Placed[] {
    const groups = pairChapters(
        study.chapterVerseCounts,
        bible.chapters.map((chapter) => chapter.contentCount)
    );
    const ends = groupEnds(bible, groups);
    const groupOfStudyChapter: number[] = [];
    groups.forEach((group, g) => {
        for (let c = group.studyFrom; c < group.studyTo; c++) groupOfStudyChapter[c] = g;
    });

    const placed: Placed[] = [];
    const lastChapter = study.chapterVerseCounts.length;
    const lastVerse = study.chapterVerseCounts[lastChapter - 1] ?? 0;

    for (const kept of study.kept) {
        let cut = boundaryCut(0);
        if (lastChapter > 0 && kept.chapter === lastChapter && kept.verse >= lastVerse) {
            // After the book's last verse: nothing of this book may follow it,
            // the next book's opening paragraphs are among these.
            cut = boundaryCut(bible.units.length);
        } else if (kept.chapter > 0) {
            const g = groupOfStudyChapter[kept.chapter - 1];
            const group = groups[g];
            const start = g > 0 ? ends[g - 1] : boundaryCut(0);
            const position =
                total(study.chapterVerseCounts, group.studyFrom, kept.chapter - 1) + kept.verse;
            const groupVerses = total(study.chapterVerseCounts, group.studyFrom, group.studyTo);
            cut =
                position >= groupVerses
                    ? ends[g]
                    : cutAtPosition(bible, group, position, start);
        }
        if (kept.afterMajorHeading) cut = pastMajorHeadings(bible, cut);
        placed.push({ index: kept.index, xml: kept.xml, cut });
    }

    // A study superscription stays only where the Bible chapter prints none.
    for (const superscription of study.superscriptions) {
        const group = groups[groupOfStudyChapter[superscription.chapter - 1]];
        if (group.studyTo - group.studyFrom !== 1 || group.bibleTo - group.bibleFrom !== 1) {
            continue;
        }
        const chapter = bible.chapters[group.bibleFrom];
        if (chapter.hasSuperscription) continue;
        placed.push({
            index: superscription.index,
            xml: superscription.xml,
            cut: cutUnderChapterHeadings(bible, chapter),
        });
    }

    // Study order is kept: a paragraph never moves ahead of one that stood before it.
    placed.sort((a, b) => a.index - b.index);
    for (let i = 1; i < placed.length; i++) {
        if (compareCuts(placed[i].cut, placed[i - 1].cut) < 0) {
            placed[i].cut = placed[i - 1].cut;
        }
    }
    return placed;
}

export function mergeBook(study: StudyBook, bible: BibleBook): MergedBook {
    const placed = placeStudyUnits(study, bible);
    const pieces: string[] = [];
    let biblePieces = 0;
    let next = 0;

    const writeStudyUnitsAt = (unit: number, offset: number): void => {
        while (
            next < placed.length &&
            placed[next].cut.unit === unit &&
            placed[next].cut.offset === offset
        ) {
            pieces.push(placed[next].xml);
            next++;
        }
    };

    bible.units.forEach((unit, u) => {
        writeStudyUnitsAt(u, 0);
        let consumed = 0;
        let reopen = "";
        while (next < placed.length && placed[next].cut.unit === u) {
            const cut = placed[next].cut;
            pieces.push(reopen + unit.xml.slice(consumed, cut.offset) + cut.closeBefore);
            biblePieces++;
            reopen = cut.openAfter;
            consumed = cut.offset;
            writeStudyUnitsAt(u, cut.offset);
        }
        pieces.push(reopen + unit.xml.slice(consumed));
        biblePieces++;
    });
    // Whatever is left stood after the book's last verse.
    while (next < placed.length) pieces.push(placed[next++].xml);

    return {
        pieces,
        kept: placed.map((entry) => entry.xml),
        biblePieces,
        versesWritten: bible.chapters.reduce((sum, chapter) => sum + chapter.verses.length, 0),
        chaptersWritten: bible.chapters.length,
    };
}
