import { describe, expect, it } from "vitest";
import { seedJsonParam } from "./lib/seed-json-param";

describe("seedJsonParam", () => {
    it("quotes plain strings for postgres json columns", () => {
        expect(seedJsonParam("ef94d067-ecad-4046-aabf-f316147fec39")).toBe(
            '"ef94d067-ecad-4046-aabf-f316147fec39"',
        );
    });

    it("passes through already-valid JSON text", () => {
        expect(seedJsonParam('{"a":1}')).toBe('{"a":1}');
    });

    it("serializes objects", () => {
        expect(seedJsonParam({ a: 1 })).toBe('{"a":1}');
    });
});