// Scratch scorer (deleted before finishing).
import fs from "node:fs";
import JSZip from "jszip";
import { normalizeBibleStoryXmlGlyphs } from "./src/partner-integrations/biblica/bible-swap/index";
import {
    parseValidatorStory,
    runValidatorAnalysis,
    VALIDATOR_STATUS_LABELS,
} from "./src/partner-integrations/biblica/bible-swap/scripts/validatorHarness";
import { readStoryUnits } from "./src/partner-integrations/biblica/bible-swap/streamSwap/index";

async function story(p: string): Promise<string> {
    const zip = await JSZip.loadAsync(fs.readFileSync(p));
    let big = "";
    for (const [k, e] of Object.entries(zip.files)) {
        if (!k.startsWith("Stories/") || e.dir) continue;
        const x = await e.async("string");
        if (x.length > big.length) big = x;
    }
    return big;
}

const styleOf = (xml: string) =>
    /AppliedParagraphStyle="ParagraphStyle\/([^"]*)"/.exec(xml)?.[1] ?? "";

const [studyPath, biblePath, ...exportPaths] = process.argv.slice(2);
const studyXml = await story(studyPath);
const bibleXml = normalizeBibleStoryXmlGlyphs(await story(biblePath));
const lines: string[] = [];
const studyStyles = new Map<string, number>();
for (const u of readStoryUnits(studyXml).units) {
    const s = styleOf(u.xml);
    studyStyles.set(s, (studyStyles.get(s) ?? 0) + 1);
}
for (const exportPath of exportPaths) {
    const exportXml = await story(exportPath);
    const analysis = runValidatorAnalysis(
        parseValidatorStory(studyXml),
        parseValidatorStory(bibleXml),
        parseValidatorStory(exportXml)
    );
    lines.push(`=== ${exportPath}`);
    lines.push(`${JSON.stringify(analysis.verseCounts)} issues ${analysis.issues.length}`);
    const by = new Map<string, string[]>();
    for (const r of analysis.issues) {
        const label = VALIDATOR_STATUS_LABELS[r.status];
        by.set(label, [...(by.get(label) ?? []), `${r.book} ${r.chapter}:${r.verse}`]);
    }
    for (const [label, keys] of by) lines.push(`  ${label} (${keys.length}): ${keys.slice(0, 12).join(", ")}`);
    const outStyles = new Map<string, number>();
    for (const u of readStoryUnits(exportXml).units) {
        const s = styleOf(u.xml);
        outStyles.set(s, (outStyles.get(s) ?? 0) + 1);
    }
    const noteLines: string[] = [];
    for (const [s, n] of studyStyles) {
        if (/^(text|head|notes|meta)%3a/.test(s) || /^b(_|$)/.test(s) || /^bb_/.test(s)) continue;
        const got = outStyles.get(s) ?? 0;
        if (got !== n) noteLines.push(`${s}: study ${n}, export ${got}`);
    }
    lines.push(`  study paragraph styles with a different count in the export: ${noteLines.length}`);
    lines.push(...noteLines.slice(0, 20).map((l) => `    ${l}`));
    lines.push(`  English psalm headings left: ${(exportXml.match(/>Psalm \d+</g) ?? []).length}`);
}
fs.writeFileSync("tmp-stream-score.txt", lines.join("\n"), "utf8");
