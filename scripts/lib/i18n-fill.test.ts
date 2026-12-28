// The checks a model's answer has to pass before the fill job imports it
// (AQU-2792). No model here: `complete` is a function the test writes.
import { describe, expect, it } from "vitest"
import { DEFAULT_LOCALE, LOCALES } from "../../src/lib/i18n/locales"
import { CATALOGS } from "../../src/lib/i18n/messages/all"
import { en, type MessageKey } from "../../src/lib/i18n/messages/en"
import {
  BATCH_SIZE,
  DEFAULT_PRIOR_ART_LIMIT,
  FatalModelError,
  LOCALE_BRIEFS,
  addedContactPoints,
  buildPrompt,
  fillPacket,
  formatUsage,
  keptKeys,
  keptLimit,
  leafIssue,
  maxTokensForBatch,
  parseFillArgs,
  parseReply,
  priorArt,
  type ChatMessage,
  type CompleteOptions,
  type Packet,
} from "./i18n-fill"

// Real keys: a plain one, one with a placeholder, and a plural one.
const SAVE = "common.save"
const ATTACHED = "editor.footnote.attachedTo"
const RESULTS_ONE = "search.resultCount#one"
const RESULTS_OTHER = "search.resultCount#other"

const packet = (locale: string, messages: Record<string, string>): Packet => ({
  locale,
  messages,
  notes: Object.fromEntries(Object.keys(messages).map((leaf) => [leaf, `note for ${leaf}`])),
})

/** A model that answers each request from a list, and records what it was sent. */
function scripted(...answers: Array<Record<string, string> | Error>) {
  const sent: ChatMessage[][] = []
  const options: Array<CompleteOptions | undefined> = []
  const complete = async (messages: ChatMessage[], opts?: CompleteOptions) => {
    sent.push(messages)
    options.push(opts)
    const answer = answers[sent.length - 1]
    if (answer === undefined) throw new Error("the test model was asked more often than it was scripted for")
    if (answer instanceof Error) throw answer
    return JSON.stringify(answer)
  }
  return { complete, sent, options }
}

describe("LOCALE_BRIEFS", () => {
  it("has a brief for every locale the interface ships, so a new locale cannot be filled without one", () => {
    const shipped = LOCALES.map((locale) => locale.code).filter((code) => code !== DEFAULT_LOCALE)
    expect(Object.keys(LOCALE_BRIEFS).sort()).toEqual([...shipped].sort())
  })
})

describe("leafIssue", () => {
  it("accepts a translation that keeps the placeholder", () => {
    expect(leafIssue("fr", ATTACHED, "Attached to {ref}.", "Rattachée à {ref}.")).toBeNull()
  })

  it("rejects a placeholder the app does not fill, and names the ones it does", () => {
    expect(leafIssue("fr", ATTACHED, "Attached to {ref}.", "Rattachée à {référence}.")).toMatch(
      /\{référence\}.*Allowed: \{ref\}/,
    )
  })

  it("rejects a plain string that drops its placeholder", () => {
    expect(leafIssue("fr", ATTACHED, "Attached to {ref}.", "Rattachée.")).toBe("drops {ref}")
  })

  it("lets a plural form drop the count, and not add another name", () => {
    expect(leafIssue("fr", RESULTS_ONE, "{count} result", "Un résultat")).toBeNull()
    expect(leafIssue("fr", RESULTS_ONE, "{count} result", "{total} résultat")).toMatch(/\{total\}/)
    // A translated name is still a name the app does not fill.
    expect(leafIssue("zh-Hans", RESULTS_OTHER, "{count} results", "{数量} 条结果")).toMatch(/\{数量\}/)
  })

  it("rejects an answer left in English for a locale with a script of its own", () => {
    expect(leafIssue("th", SAVE, "Save", "Save it")).toMatch(/script/)
    expect(leafIssue("th", SAVE, "Save", "บันทึก")).toBeNull()
    // Latin-script locales have no such check: French is not told from English by script.
    expect(leafIssue("fr", SAVE, "Save", "Save it")).toBeNull()
  })

  it("does not ask for a script from a string that has no letters to translate", () => {
    expect(leafIssue("th", ATTACHED, "{ref}:", "{ref} :")).toBeNull()
  })

  it("rejects an empty answer and a leaf that is not a message", () => {
    expect(leafIssue("fr", SAVE, "Save", "  ")).toBe("empty")
    expect(leafIssue("fr", "no.such.key", "Nothing", "Rien")).toBe("not a message key")
  })
})

describe("addedContactPoints", () => {
  it("refuses a link, an address or a phone number the English does not have", () => {
    expect(leafIssue("fr", SAVE, "Save", "Enregistrer — aide : https://help-desk.example.net/fr")).toMatch(
      /adds https:\/\/help-desk\.example\.net\/fr/,
    )
    expect(addedContactPoints("Save", "Enregistrer. Questions ? support@aquilla-help.net")).toEqual(["aquilla-help.net"])
    expect(addedContactPoints("Save", "Enregistrer (www.evil.co)")).toEqual(["www.evil.co"])
    expect(addedContactPoints("Save", "Enregistrer, appelez le +1 (555) 010-9999")).toEqual(["15550109999"])
    // Thai, with the URL in an otherwise correct script, is still refused.
    expect(leafIssue("th", SAVE, "Save", "บันทึก evil.example.co")).toMatch(/adds evil\.example\.co/)
  })

  it("allows what the English has, hosts the interface names elsewhere, and example domains", () => {
    expect(addedContactPoints("Read docs.aquilla.app/start", "Lire docs.aquilla.app/start")).toEqual([])
    expect(addedContactPoints("Opens https://aquilla.app/help", "Ouvre https://aquilla.app/help")).toEqual([])
    expect(addedContactPoints("Connect it in {settingsLink}.", "Connectez Monday.com dans {settingsLink}.")).toEqual([])
    expect(addedContactPoints("name@example.com", "nom@example.com")).toEqual([])
    expect(addedContactPoints("you@company.test", "vous@entreprise.test")).toEqual([])
    // A host name in the English does not let the path change.
    expect(addedContactPoints("Opens https://aquilla.app/help", "Ouvre https://aquilla.app.evil.net/help")).not.toEqual([])
  })

  it("leaves numbers, versions and placeholders alone", () => {
    expect(addedContactPoints("{count} of 1,000,000 used", "{count} sur 1 000 000 utilisés")).toEqual([])
    expect(addedContactPoints("Version {version}", "Version {version}")).toEqual([])
    expect(addedContactPoints("Up to 25 MB", "Jusqu'à 25 Mo")).toEqual([])
    expect(addedContactPoints("e.g. Genesis 1:1", "p. ex. Genèse 1:1")).toEqual([])
  })
})

describe("parseReply", () => {
  it("reads the object out of a fenced or chatty answer and keeps only strings", () => {
    const text = 'Here you go:\n```json\n{"a": "un", "b": 2, "c": "trois"}\n```'
    expect(parseReply(text)).toEqual({ a: "un", c: "trois" })
  })

  it("reads nothing from an answer that is not an object", () => {
    expect(parseReply("I cannot translate this.")).toEqual({})
    expect(parseReply('["un"]')).toEqual({})
    expect(parseReply('{"a": "un"')).toEqual({})
  })
})

describe("priorArt", () => {
  it("offers strings the locale already ships, each with its English", () => {
    const art = priorArt([ATTACHED], CATALOGS.fr)
    expect(art.length).toBeGreaterThan(0)
    expect(art.length).toBeLessThanOrEqual(DEFAULT_PRIOR_ART_LIMIT)
    for (const { english, translation } of art) {
      expect(english).not.toBe("")
      expect(translation).not.toBe("")
    }
  })

  it("never offers the string being asked for, and nothing from an empty catalog", () => {
    expect(priorArt([SAVE], { [SAVE]: "Enregistrer" })).toEqual([])
    expect(priorArt([SAVE], {})).toEqual([])
  })
})

describe("buildPrompt", () => {
  it("names the language, its variety and each string with its note", () => {
    const [system, user] = buildPrompt("pt", [{ leaf: SAVE, english: "Save", note: "A button." }], [])
    expect(system.content).toContain("Portuguese (pt)")
    expect(system.content).toContain(LOCALE_BRIEFS.pt)
    expect(JSON.parse(user.content).strings).toEqual([{ id: SAVE, english: "Save", note: "A button." }])
  })

  it("on a retry sends back why each answer was refused", () => {
    const [, user] = buildPrompt("pt", [{ leaf: SAVE, english: "Save", note: "" }], [], { [SAVE]: "empty" })
    const body = JSON.parse(user.content)
    expect(body.retry).toBeTruthy()
    expect(body.strings[0].rejected).toBe("empty")
  })

  it("sends compact JSON without indentation whitespace", () => {
    const [, user] = buildPrompt("pt", [{ leaf: SAVE, english: "Save", note: "A button." }], [{ english: "Cancel", translation: "Cancelar" }])
    expect(user.content).not.toContain("\n")
  })
})

describe("maxTokensForBatch & formatUsage", () => {
  it("scales maxTokens with batch size within [1024, 12000]", () => {
    expect(maxTokensForBatch([{ leaf: SAVE, english: "Save" }])).toBe(1_024)
    const medium = Array.from({ length: 32 }, (_, i) => ({ leaf: `section.item.${i}`, english: "A medium sentence for the workspace." }))
    const mediumTokens = maxTokensForBatch(medium)
    expect(mediumTokens).toBeGreaterThan(1_024)
    expect(mediumTokens).toBeLessThan(8_000)
    const huge = Array.from({ length: 60 }, (_, i) => ({ leaf: `section.long.${i}`, english: "x".repeat(200) }))
    expect(maxTokensForBatch(huge)).toBe(12_000)
  })

  it("formats token usage with and without provider USD cost", () => {
    expect(formatUsage({ requests: 18, promptTokens: 42_150, completionTokens: 11_320, costUsd: 0.0099 })).toBe(
      "Usage: 18 request(s), 42,150 prompt + 11,320 completion tokens ($0.0099).",
    )
    expect(formatUsage({ requests: 2, promptTokens: 500, completionTokens: 120 })).toBe(
      "Usage: 2 request(s), 500 prompt + 120 completion tokens.",
    )
  })
})

describe("fillPacket", () => {
  it("keeps what passes, and reports what the model left in English", async () => {
    const model = scripted({ [SAVE]: "Enregistrer", [ATTACHED]: "Attached to {ref}." })
    const input = packet("fr", { [SAVE]: "Save", [ATTACHED]: "Attached to {ref}." })

    const result = await fillPacket(input, CATALOGS.fr, model.complete)

    expect(result.translated).toEqual({ [SAVE]: "Enregistrer" })
    expect(result.kept).toEqual([ATTACHED])
    expect(result.failed).toEqual([])
    expect(model.sent).toHaveLength(1)
    expect(model.options[0]?.maxTokens).toBe(1_024)
  })

  it("asks once more for an answer it refused, with the reason, and takes the second", async () => {
    const model = scripted({ [ATTACHED]: "Rattachée." }, { [ATTACHED]: "Rattachée à {ref}." })

    const result = await fillPacket(packet("fr", { [ATTACHED]: "Attached to {ref}." }), CATALOGS.fr, model.complete)

    expect(result.translated).toEqual({ [ATTACHED]: "Rattachée à {ref}." })
    expect(JSON.parse(model.sent[1][1].content).strings).toEqual([
      expect.objectContaining({ id: ATTACHED, rejected: "drops {ref}" }),
    ])
  })

  it("gives up on a string after two refusals and says why", async () => {
    const model = scripted({ [SAVE]: "Save now" }, { [SAVE]: "Save now" })

    const result = await fillPacket(packet("th", { [SAVE]: "Save" }), CATALOGS.th, model.complete)

    expect(result.translated).toEqual({})
    expect(result.failed).toEqual([{ leaf: SAVE, issue: expect.stringMatching(/script/) }])
  })

  it("survives a request that fails: the retry can still answer", async () => {
    const model = scripted(new Error("HTTP 503 from the model"), { [SAVE]: "Enregistrer" })

    const result = await fillPacket(packet("fr", { [SAVE]: "Save" }), CATALOGS.fr, model.complete)

    expect(result.translated).toEqual({ [SAVE]: "Enregistrer" })
  })

  it("reports a request that fails twice against each of its strings", async () => {
    const model = scripted(new Error("HTTP 503"), new Error("HTTP 503"))

    const result = await fillPacket(packet("fr", { [SAVE]: "Save" }), CATALOGS.fr, model.complete)

    expect(result.failed).toEqual([{ leaf: SAVE, issue: "the request failed: HTTP 503" }])
  })

  it("fails fast on a FatalModelError without retrying or sending further batches", async () => {
    const messages = Object.fromEntries(Array.from({ length: BATCH_SIZE + 1 }, (_, n) => [`made.up.${n}`, `English ${n}`]))
    const model = scripted(new FatalModelError(402, "HTTP 402 from the model: out of credits"))
    const fatal: FatalModelError[] = []

    const result = await fillPacket(packet("fr", messages), CATALOGS.fr, model.complete, {
      onFatalError: (err) => fatal.push(err),
    })

    // Only one request made: no retry on batch 1, and batch 2 never started.
    expect(model.sent).toHaveLength(1)
    expect(fatal).toHaveLength(1)
    expect(result.failed).toHaveLength(BATCH_SIZE + 1)
    expect(result.failed[0].issue).toContain("HTTP 402")
    expect(result.failed[BATCH_SIZE].issue).toContain("HTTP 402")
  })

  it("skips all requests when the caller signal is already aborted", async () => {
    const model = scripted()
    const abort = new AbortController()
    abort.abort("HTTP 403 from the model: daily limit")

    const result = await fillPacket(packet("fr", { [SAVE]: "Save" }), CATALOGS.fr, model.complete, {
      signal: abort.signal,
    })

    expect(model.sent).toHaveLength(0)
    expect(result.failed).toEqual([{ leaf: SAVE, issue: "the request failed: HTTP 403 from the model: daily limit" }])
  })

  it("puts back the whitespace the English starts or ends with", async () => {
    const model = scripted({ [SAVE]: "Enregistrer" })

    const result = await fillPacket(packet("fr", { [SAVE]: "Save " }), CATALOGS.fr, model.complete)

    expect(result.translated[SAVE]).toBe("Enregistrer ")
  })

  it("shows a string whose English changed the translation it has now", async () => {
    const model = scripted({ [SAVE]: "Sauvegarder" })

    await fillPacket(packet("fr", { [SAVE]: "Save" }), CATALOGS.fr, model.complete)

    expect(JSON.parse(model.sent[0][1].content).strings[0].current).toBe(CATALOGS.fr[SAVE])
  })

  it("does not believe a model that returns most of a packet unchanged", async () => {
    // Made-up ids are enough: an unchanged answer is counted before any other check.
    const messages = Object.fromEntries(Array.from({ length: 8 }, (_, n) => [`made.up.${n}`, `English ${n}`]))
    const model = scripted(messages)

    const result = await fillPacket(packet("fr", messages), CATALOGS.fr, model.complete)

    expect(keptLimit(8)).toBe(3)
    expect(result.kept).toEqual([])
    expect(result.failed).toHaveLength(8)
    expect(result.failed[0].issue).toMatch(/unchanged/)
  })

  it("sends a large packet in batches", async () => {
    const messages = Object.fromEntries(Array.from({ length: BATCH_SIZE + 1 }, (_, n) => [`made.up.${n}`, `English ${n}`]))
    // Unchanged answers need no retry, so each request is one batch.
    const model = scripted(messages, messages)

    await fillPacket(packet("fr", messages), CATALOGS.fr, model.complete)

    expect(model.sent).toHaveLength(2)
    expect(JSON.parse(model.sent[0][1].content).strings).toHaveLength(BATCH_SIZE)
    expect(JSON.parse(model.sent[1][1].content).strings).toHaveLength(1)
  })

  it("refuses a locale it has no brief for", async () => {
    await expect(fillPacket(packet("en", { [SAVE]: "Save" }), {}, scripted().complete)).rejects.toThrow(/brief/)
  })

  describe("with several batches at once", () => {
    // Three full batches of real strings, so every answer below is importable.
    const leaves = (Object.keys(en) as MessageKey[]).filter((key) => typeof en[key] === "string").slice(0, BATCH_SIZE * 3)
    const messages = Object.fromEntries(leaves.map((leaf) => [leaf, en[leaf] as string]))
    const batchOf = (sent: ChatMessage[]) =>
      (JSON.parse(sent[1].content) as { strings: Array<{ id: string; english: string }> }).strings

    /** Answers every string, the first batch last, and counts the requests in flight. */
    function slowestFirst() {
      const flight = { now: 0, most: 0 }
      const complete = async (sent: ChatMessage[]) => {
        const strings = batchOf(sent)
        flight.most = Math.max(flight.most, ++flight.now)
        const batch = leaves.indexOf(strings[0].id as MessageKey) / BATCH_SIZE
        await new Promise((done) => setTimeout(done, (3 - batch) * 10))
        flight.now--
        return JSON.stringify(Object.fromEntries(strings.map(({ id, english }) => [id, `Fr ${english.trim()}`])))
      }
      return { complete, flight }
    }

    it("sends them together and still reports every string in packet order", async () => {
      const model = slowestFirst()
      const progress: string[] = []

      const result = await fillPacket(packet("fr", messages), CATALOGS.fr, model.complete, {
        batchesAtOnce: 3,
        onBatch: (done, total) => progress.push(`${done}/${total}`),
      })

      expect(model.flight.most).toBe(3)
      expect(Object.keys(result.translated)).toEqual(leaves)
      expect(result.failed).toEqual([])
      expect(progress).toEqual(["1/3", "2/3", "3/3"])
    })

    it("sends one at a time unless asked for more", async () => {
      const model = slowestFirst()

      const result = await fillPacket(packet("fr", messages), CATALOGS.fr, model.complete)

      expect(model.flight.most).toBe(1)
      expect(Object.keys(result.translated)).toEqual(leaves)
    })

    it("loses only the batch whose request fails", async () => {
      const model = slowestFirst()
      const second = leaves.slice(BATCH_SIZE, BATCH_SIZE * 2)
      const complete = async (sent: ChatMessage[]) => {
        if (batchOf(sent)[0].id === second[0]) throw new Error("HTTP 529")
        return model.complete(sent)
      }

      const result = await fillPacket(packet("fr", messages), CATALOGS.fr, complete, { batchesAtOnce: 3 })

      expect(result.failed.map((entry) => entry.leaf)).toEqual(second)
      expect(result.failed[0].issue).toMatch(/HTTP 529/)
      expect(Object.keys(result.translated)).toEqual([...leaves.slice(0, BATCH_SIZE), ...leaves.slice(BATCH_SIZE * 2)])
    })
  })
})

describe("parseFillArgs", () => {
  it("is the fill after a merge when given nothing", () => {
    expect(parseFillArgs([])).toEqual({ locales: [], backlog: false, dryRun: false })
  })

  it("reads the backlog sweep, the locales it is for, and where the packets go", () => {
    expect(parseFillArgs(["out", "--backlog", "--locale", "zh-Hant", "--locale", "zh-Hans", "--dry-run"])).toEqual({
      dir: "out",
      locales: ["zh-Hant", "zh-Hans"],
      backlog: true,
      dryRun: true,
    })
  })

  it("names a locale once however often it is asked for", () => {
    expect(parseFillArgs(["--locale", "fr", "--locale", "fr"]).locales).toEqual(["fr"])
  })

  it("stops on a locale the fill does not translate, and says which it does", () => {
    expect(() => parseFillArgs(["--locale", "zh"])).toThrow(/"zh" is not a locale.*zh-Hans, zh-Hant/)
    expect(() => parseFillArgs(["--locale", DEFAULT_LOCALE])).toThrow(/not a locale/)
    expect(() => parseFillArgs(["--locale"])).toThrow(/needs a locale code/)
    expect(() => parseFillArgs(["--locale", "--backlog"])).toThrow(/needs a locale code/)
  })

  it("stops on an option it does not know, so a typo cannot run as a different fill", () => {
    expect(() => parseFillArgs(["--backlogs"])).toThrow(/unknown option --backlogs/)
    expect(() => parseFillArgs(["out", "elsewhere"])).toThrow(/unexpected argument "elsewhere"/)
  })
})

describe("keptKeys", () => {
  it("names a key only when every one of its forms was kept", () => {
    const input = packet("fr", { [SAVE]: "Save", [RESULTS_ONE]: "{count} result", [RESULTS_OTHER]: "{count} results" })
    const result = { locale: "fr", translated: {}, kept: [SAVE, RESULTS_ONE], failed: [] }
    expect(keptKeys(input, result)).toEqual([SAVE])
  })
})
