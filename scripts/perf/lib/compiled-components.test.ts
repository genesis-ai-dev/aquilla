import { describe, expect, it } from "vitest"
import { uncompiledComponents } from "./compiled-components"

const compiled = "function Row(t0) {\n\tconst $ = (0, import_compiler_runtime.c)(376);\n\treturn null;\n}\n"
const skipped = "var Row = memo(function Row({ a, onB = () => {} }) {\n\tconst t = useT();\n});\n"

describe("uncompiledComponents (AQU-2655)", () => {
  it.each([
    ["compiled", [compiled], []],
    ["compiled, in another chunk", ["const x = 1\n", compiled], []],
    ["skipped", [skipped], ["Row: the React Compiler skipped it"]],
    ["skipped, next to a compiled function", [skipped + compiled.replace("Row", "Other")], ["Row: the React Compiler skipped it"]],
    ["gone", ["const x = 1\n"], ["Row: not found in the build (renamed?)"]],
  ])("%s", (_case, chunks, expected) => {
    expect(uncompiledComponents(chunks, ["Row"])).toEqual(expected)
  })
})
