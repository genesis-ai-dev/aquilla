/**
 * Which hot components the React Compiler skipped in a build (AQU-2655).
 *
 * The compiler skips a function it cannot prove safe and says nothing: the
 * build is green and nothing in the component is memoized any more. Only an
 * unminified build can be read this way, which is what the benchmark builds.
 * Compiling these files a second time to ask the compiler itself takes about a
 * minute, so the benchmark reads the output it already has.
 */
export const MUST_COMPILE = ["EditorTable", "EditorRow", "TranslatedEditor"] as const

/**
 * Per name: "compiled", "skipped", or "missing" (no such function in this
 * chunk). A compiled function opens by taking its cache:
 * `const $ = (0, import_compiler_runtime.c)(n)`.
 */
export function compileState(code: string, name: string): "compiled" | "skipped" | "missing" {
  const match = new RegExp(`\\bfunction ${name}\\(`).exec(code)
  if (!match) return "missing"
  const body = code.indexOf(") {\n", match.index)
  if (body < 0) return "missing"
  const firstStatement = code.slice(body + 4, code.indexOf("\n", body + 4))
  return /compiler_runtime\.c\)?\(/.test(firstStatement) ? "compiled" : "skipped"
}

/** One line per component that is not compiled in any of the build's chunks. */
export function uncompiledComponents(chunks: readonly string[], names: readonly string[] = MUST_COMPILE): string[] {
  return names.flatMap((name) => {
    const states = chunks.map((code) => compileState(code, name))
    if (states.includes("skipped")) return [`${name}: the React Compiler skipped it`]
    if (!states.includes("compiled")) return [`${name}: not found in the build (renamed?)`]
    return []
  })
}
