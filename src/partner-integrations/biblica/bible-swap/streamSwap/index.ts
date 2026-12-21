/**
 * Bible-driven swap.
 *
 * The translated Bible decides the scripture: its paragraphs, headings,
 * chapter and verse numbers are written out as they are, in its order. The
 * study decides only where its own paragraphs go between them. A chapter that
 * has more verses, fewer verses, a numbered superscription, or that the
 * translation joins to its neighbour needs no special case, because no verse
 * is ever looked up by number.
 *
 * Before the result is returned it is read back and compared with the Bible
 * and with the study's kept paragraphs (`conservationCheck.ts`).
 */

import { coverBookOpeningRunningHeads } from "../structureSwap";
import type { SwapStats } from "../types";
import { buildBibleStream, type BibleStream } from "./bibleStream";
import { assertScriptureConserved, assertStudyParagraphsKept } from "./conservationCheck";
import { mergeBook } from "./mergeStreams";
import { joinStoryUnits, readStoryUnits, StreamSwapError } from "./storyUnits";
import { buildStudyOutline } from "./studyOutline";

export { buildBibleStream, type BibleStream } from "./bibleStream";
export { pairChapters, type ChapterGroup } from "./chapterPairing";
export {
    assertScriptureConserved,
    assertStudyParagraphsKept,
    readScriptureEvents,
} from "./conservationCheck";
export { readStoryUnits, StreamSwapError } from "./storyUnits";

function emptyStats(): SwapStats {
    return {
        replacedCount: 0,
        skippedPsa: 0,
        psalmSubheaderOffsets: 0,
        psalmVersesInserted: 0,
        missingFromBible: [],
        extraInBibleAppended: [],
        chaptersReplaced: 0,
        chaptersMissing: [],
    };
}

const BOOK_MARKER = /AppliedParagraphStyle="ParagraphStyle\/meta(?:%3a|:)bk/;

export function applyStreamSwapToStudyXml(
    studyStoryXml: string,
    bible: BibleStream
): { xml: string; stats: SwapStats } {
    const stats = emptyStats();
    // Frames for captions, running heads and boxes hold no scripture.
    if (!BOOK_MARKER.test(studyStoryXml)) return { xml: studyStoryXml, stats };

    const story = readStoryUnits(studyStoryXml);
    const outline = buildStudyOutline(story.units);

    const pieces: string[] = story.units.slice(0, outline.preambleEnd).map((unit) => unit.xml);
    const kept: string[] = [...pieces];
    let expectedUnits = pieces.length;
    const swappedBooks: string[] = [];

    for (const studyBook of outline.books) {
        const bibleBook = bible.books.get(studyBook.code);
        if (!bibleBook || bibleBook.chapters.length === 0) {
            // The Bible file does not have this book: leave it as it is.
            for (let i = studyBook.start; i < studyBook.end; i++) {
                pieces.push(story.units[i].xml);
                kept.push(story.units[i].xml);
            }
            expectedUnits += studyBook.end - studyBook.start;
            if (studyBook.chapterVerseCounts.length > 0) {
                stats.chaptersMissing?.push({ book: studyBook.code, chapter: "*" });
            }
            continue;
        }
        const merged = mergeBook(studyBook, bibleBook);
        pieces.push(...merged.pieces);
        kept.push(...merged.kept);
        expectedUnits += merged.kept.length + merged.biblePieces;
        swappedBooks.push(studyBook.code);
        stats.replacedCount += merged.versesWritten;
        stats.chaptersReplaced = (stats.chaptersReplaced ?? 0) + merged.chaptersWritten;
    }

    if (swappedBooks.length === 0) return { xml: studyStoryXml, stats };

    const xml = joinStoryUnits(story, pieces);
    const written = readStoryUnits(xml).units;
    assertStudyParagraphsKept(kept, written, expectedUnits);
    assertScriptureConserved(bible.allUnits, written, swappedBooks);

    return { xml: coverBookOpeningRunningHeads(xml), stats };
}

/** Convenience for callers that hold only the two story strings. */
export function applyStreamSwap(
    studyStoryXml: string,
    bibleStoryXml: string
): { xml: string; stats: SwapStats } {
    return applyStreamSwapToStudyXml(studyStoryXml, buildBibleStream(bibleStoryXml));
}

export function isStreamSwapError(error: unknown): error is StreamSwapError {
    return error instanceof StreamSwapError;
}
