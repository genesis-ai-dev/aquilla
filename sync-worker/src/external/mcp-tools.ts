// MCP tool catalog for the Aquilla Agent API (AQU-533 §4).
//
// The DESCRIPTIONS ARE THE PUBLIC DOCS — per the spec, an agent must be able to
// learn the whole API from `get_capabilities` + these tool descriptions alone
// (the cold-start gate, §6.10). Keep them outcome-oriented and specific: name
// the workflow each tool sits in, the error codes it can return, and the next
// tool to call. `inputSchema` is JSON Schema (draft 2020-12 subset) so hosts can
// validate arguments before dispatch.

import { PROJECT_SETTINGS_KEYS } from '../../../db/shared/project-settings-keys'
import {
  CLIENT_ONLY_PROSE,
  FILE_TYPE_OVERRIDE_HINT,
  SERVER_PARSEABLE_PROSE,
} from './import-parse-formats'

/** MCP tool annotations (spec `ToolAnnotations`). Hosts use them to decide
 *  when to ask the user before a call: ChatGPT's "ask before changes" setting
 *  keys off readOnlyHint / destructiveHint, and app review requires them. */
export interface McpToolAnnotations {
  title: string
  /** True when the tool never changes Aquilla state (staging included). */
  readOnlyHint: boolean
  /** True when the tool can overwrite or remove committed project content. */
  destructiveHint: boolean
  /** True when repeating the same call has no further effect. */
  idempotentHint: boolean
  /** Aquilla is a closed system: no tool reaches the open web. */
  openWorldHint: false
}

/** Per-tool auth requirement (OpenAI Apps SDK `securitySchemes`). Every
 *  Aquilla tool needs a signed-in user; OAuth scopes are the ask/act modes,
 *  which the human picks on the consent page, so none is demanded per tool. */
export interface McpSecurityScheme {
  type: 'oauth2'
  scopes: string[]
}

/** A tool as authored below, before annotations are attached. */
interface McpToolSpec {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties?: boolean
  }
}

/** A single MCP tool definition as returned by tools/list. */
export interface McpToolDef extends McpToolSpec {
  annotations: McpToolAnnotations
  securitySchemes: McpSecurityScheme[]
  _meta: { securitySchemes: McpSecurityScheme[] }
}

const projectIdProp = {
  projectId: { type: 'string', description: 'Aquilla project id (TEXT primary key).' },
}

const TOOL_SPECS: McpToolSpec[] = [
  {
    name: 'get_capabilities',
    description:
      'Discover what this API and THIS credential can do before attempting anything. ' +
      'Returns the API version, the autonomy mode of the calling credential (ask|act), ' +
      'the domain command kinds available (SetTranslation, PlanImport, CreateOrg, ' +
      'CreateProject, UpdateProjectSettings, LinkMedia, and the cell-structure commands ' +
      'InsertCell / DeleteCell / SplitCell — PlanImport stages via preview_import/' +
      'prepare_import or REST, everything else stages/commits via ' +
      'prepare_translations/confirm_changeset — see the returned importing, ' +
      'projectLifecycle, linkMedia and structure fields for per-kind rules), the operational limits (changeset ' +
      'expiry, PlanImport max cells, artifact max bytes, max commands per changeset), the ' +
      'full list of stable machine-actionable error codes, and an explanation of the ' +
      'ask-mode approval flow (prepare -> approvalUrl -> a human approves in a browser -> ' +
      'confirm_changeset). The returned uiOnly field lists what this API deliberately does ' +
      'NOT expose and never will (credential minting, project deletion, billing, approving ' +
      'your own changeset) — read it instead of probing for those endpoints. This is the ' +
      'recommended first call: it tells an agent its ceiling so it does not attempt commits ' +
      'it cannot make. Takes no arguments.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_identity_and_scope',
    description:
      'Return the scope resolved from the calling credential: the credentialId, autonomy ' +
      'mode (ask|act), and the org and/or project the credential is scoped to (null means ' +
      'unscoped/any). Use this to confirm which resources you may touch. The human behind ' +
      'the token (userId/username) is returned only if the credential was minted with pii ' +
      'enabled — assume you do not know who you are acting as. Takes no arguments.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_orgs',
    description:
      'List up to 100 organizations the credential covers — the workspace-level entry point ' +
      'when you manage a whole partner account rather than one project. Each item has ' +
      '{ id, name, role, role_source } where role is your live org role level and ' +
      'role_source is owner|member. Scope narrows this and never widens it: an ORG-scoped ' +
      'credential sees only that org, a PROJECT-scoped credential sees only the org owning ' +
      'its project (nothing if that project is personal/org-less), and an unscoped ' +
      'credential sees every org you belong to. Follow with list_projects { orgId } to ' +
      'enumerate one org\'s projects. Takes no arguments.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_projects',
    description:
      'List the projects the credential owner can access (via project membership, ' +
      'project creation, or org membership), further narrowed to the credential org/project ' +
      'scope. Archived projects are excluded. Returns { projects, total, nextCursor }: total ' +
      'is how many projects the owner can see in all, not just this page; a non-null ' +
      'nextCursor means there are more — pass it back as cursor (limit default 100, max 500). ' +
      'Always report total when telling the user how many projects they have. ' +
      'Each item has { id, name, org_id, role_source } ' +
      'where role_source hints how access is granted (creator|member|org). Use before ' +
      'get_project / search_project to find a project id. Optional orgId restricts the list ' +
      'to one org (get ids from list_orgs) — naming an org outside the credential\'s scope ' +
      'returns scope_denied rather than an empty list.',
    inputSchema: {
      type: 'object',
      properties: {
        orgId: {
          type: 'string',
          description: 'Restrict to one org (from list_orgs). Omit for every accessible project.',
        },
        limit: { type: 'number', description: 'Page size, 1–500 (default 100).' },
        cursor: { type: 'string', description: 'Opaque nextCursor from the previous page.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_project',
    description:
      'Fetch a single project by id after checking the credential scope and that the owner ' +
      'has at least VIEWER role on it. Returns { id, name, org_id, archived, role, settings, ' +
      'settingsVersion, settingsUpdatedAt, lanes } — lanes are { id, name, language, role } ' +
      'for the lanes this caller may use — or a not_found / scope_denied / permission_denied ' +
      'tool error. `settingsVersion` is the live project-settings version — read it here ' +
      'before staging a PatchSettings/UpdateProjectSettings command, whose ifMatchVersion ' +
      'must equal it or prepare returns plan_stale. (REST: GET .../projects/:projectId.)',
    inputSchema: {
      type: 'object',
      properties: { ...projectIdProp },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_project_settings',
    description:
      'Read a project\'s settings blob and its LIVE settings version (AQU-1176). Returns ' +
      '{ projectId, settings, builtinChecks, builtinChecksByLane, version, updatedAt, ' +
      'translationInstructions, translationInstructionsStored }. `settings` is the raw stored ' +
      'blob and holds only OVERRIDES. `builtinChecks` is READ-ONLY — every check in force as ' +
      '[{ id, name, enabled, severity, overridden }], defaults with the project\'s ' +
      '`algorithmicChecks` laid over them (`builtinChecksByLane` does the same per lane). ' +
      'Turn a check on or off by patching `algorithmicChecks` (per lane: ' +
      '`algorithmicChecksByLane`) — patching `builtinChecks` is refused, it is not a settings ' +
      'key (AQU-2402). `translationInstructions` is the RESOLVED project ' +
      'instructions — the exact text every drafting prompt carries (copilot, in-app agent ' +
      'and its draft tool, DraftCells, Autopilot); `translationInstructionsStored: false` ' +
      'means it is composed on read from the brief, a customized systemPrompt, Living Memory ' +
      'instruction entries and the legacy agent brief until someone writes the key. ' +
      'Call this BEFORE patch_settings: ' +
      '`version` is the value you pass as that tool\'s ifMatchVersion, and `settings` shows ' +
      'you the keys that already exist so you replace the right one. A project with no ' +
      'settings row yet reads as {} at version 0 (patch against 0 to create it). Needs ' +
      'VIEWER; scope errors mirror every other project read (not_found / scope_denied / ' +
      'permission_denied). Args: projectId.',
    inputSchema: {
      type: 'object',
      properties: { ...projectIdProp },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'patch_settings',
    description:
      'Stage a FIELD-SCOPED project-settings change as a changeset (AQU-926 PatchSettings) — ' +
      'the safe replacement for the deprecated whole-blob UpdateProjectSettings: keys you ' +
      'do not name are left byte-identical, so you cannot clobber settings you never read. ' +
      'Args: projectId, ops (array of { key, value } — top-level settings keys only; each op ' +
      'replaces that key\'s value wholesale; one op per key, duplicates are rejected), ' +
      'ifMatchVersion (the version from get_project_settings — stale values return ' +
      'plan_stale at prepare AND again at commit), changesetId (optional UUIDv7 for ' +
      'idempotency). JSON cannot express undefined, so a key cannot be deleted — write null. ' +
      'Floors: every key needs MAINTAINER 600 (the language keys use the org language-edit ' +
      'floor, default 600). `terminology` is retired (AQU-1724) and rejected — write key ' +
      'terms with term.create / term.update events in an EmitEvents changeset. The policy ' +
      'keys that govern agent oversight ' +
      'itself (agentMemoryAutonomy, validationRoleFloor, validationNamedUsers, ' +
      'validationCount, validationCountAudio, allowSelfValidation, validationRoleFloorAudio, ' +
      'validationNamedUsersAudio, allowSelfValidationAudio, harmonize_min_role, ' +
      'contributeToGlobalTm, cellEditingFloor, agentAuthorship) are writable in the ' +
      'RESTRICTIVE direction ONLY (AQU-1282): an op that TIGHTENS oversight stages like any ' +
      'other write (still ask-mode, still human-approved), and one that would LOOSEN it ' +
      'returns permission_denied naming the key in details.loosening. Call ' +
      'describe_command({ kind: "PatchSettings" }) for the per-key direction table. ' +
      'PatchSettings must be the SOLE command in its changeset. ' +
      'Returns { changesetId, summary, digest, mode, approvalUrl? } exactly like ' +
      'prepare_translations — nothing is applied until confirm_changeset (ask mode: a human ' +
      'approves at the approvalUrl first).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        ops: {
          type: 'array',
          description: 'Top-level settings keys to replace.',
          items: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                // AQU-2402: the writable keys are NAMED here, generated from the
                // registry so they cannot drift. This schema is the only place an
                // agent on the OAuth connector can learn them: that surface
                // rewrites this tool's description and drops describe_command
                // altogether (external/mcp-chatgpt-tools.ts), so a key name had to
                // be guessed one validation_failed at a time.
                enum: [...PROJECT_SETTINGS_KEYS],
                description:
                  'Top-level settings key, e.g. "translationInstructions" (the one text every ' +
                  'drafting prompt reads). The writable keys are: ' + PROJECT_SETTINGS_KEYS.join(', ') + '. ' +
                  'Built-in checks are written as "algorithmicChecks" — ' +
                  '{ "<checkId>": { "enabled": boolean, "severity"?: "major" | "minor" } } — which is NOT the ' +
                  '`builtinChecks` shape get_project_settings reads them back as; per-lane overrides are ' +
                  '"algorithmicChecksByLane". sourceLanguage, targetLanguage, targetLanes, and archivedLanes ' +
                  'are not settings, and "terminology" is retired (AQU-1724) — write key terms with ' +
                  'term.create / term.update events in an EmitEvents changeset. An unknown key is refused at ' +
                  'prepare with the full key list and, where one is obvious, the key you meant.',
              },
              value: { description: 'Any JSON value; replaces that key wholesale.' },
            },
            required: ['key', 'value'],
          },
        },
        ifMatchVersion: {
          type: 'number',
          description: 'Live settings version from get_project_settings.',
        },
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
      },
      required: ['projectId', 'ops', 'ifMatchVersion'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_orthography_exceptions',
    description:
      'Stage a change to the words the project’s spelling rules must LEAVE ALONE as a ' +
      'changeset (AQU-2642 — the MCP door onto the PatchOrthographyExceptions command). ' +
      'Use this instead of patch_settings { key: "languageProfile" }: that replaces the whole ' +
      'profile wholesale, so two people proposing exceptions around the same time is ' +
      'last-write-wins on a list that records WHO asked for each word. Here you send OPS, and ' +
      'the list is recomputed at commit from the then-current stored value, so an entry someone ' +
      'else added meanwhile survives. Only an APPROVED exception affects the converter and the ' +
      '"Old orthography" check — a pending one is a proposal and changes no text. ' +
      'Contributor and up may add (lands pending); maintainer and up add as approved, and an ' +
      'add naming an already-pending word APPROVES it, keeping the original proposer’s ' +
      'credit. remove is maintainer-only: dropping an approved exception re-exposes the word to ' +
      'the rules, which rewrites text. Args: projectId (required), ops (required: up to 200 ' +
      '{ action: "add" | "remove", word, ref? }), ifMatchVersion (optional — unlike ' +
      'patch_settings this is NOT required, because a version bump under a merge is not a ' +
      'conflict; pass it to assert nothing changed since you read the profile), changesetId ' +
      '(optional UUIDv7 for idempotency). A project with no languageProfile.orthography block ' +
      'is validation_failed — a maintainer sets the rules and the canonical apostrophe ' +
      'first. Sole command in its changeset. Returns { changesetId, summary, digest, mode, ' +
      'approvalUrl? } like prepare_translations — nothing is applied until ' +
      'confirm_changeset (ask mode: a human approves first). Call describe_command({ kind: ' +
      '"PatchOrthographyExceptions" }) for the folding and no-op rules.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        ops: {
          type: 'array',
          description:
            'Up to 200 add/remove ops. Words are compared folded (lowercase, apostrophes ' +
            'dropped), the way the converter matches, so naming the same word twice is ' +
            'validation_failed.',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['add', 'remove'], description: 'add proposes or approves; remove is maintainer-only.' },
              word: {
                type: 'string',
                description:
                  'The word in the spelling the rules must NOT rewrite (≤ 32 characters, no ' +
                  'whitespace). Stored with the profile’s canonical apostrophe substituted; ' +
                  'the rules are deliberately not applied to it.',
              },
              ref: {
                type: 'string',
                description: 'Where the word was found (a cell id, a verse reference, a note) — shown in the Language profile panel.',
              },
            },
            required: ['action', 'word'],
            additionalProperties: false,
          },
        },
        ifMatchVersion: {
          type: 'number',
          description:
            'Optional live SETTINGS version from get_project_settings. Omit it and the merge ' +
            'runs against whatever the list holds at commit; pass it to get plan_stale if the ' +
            'settings changed since you read them.',
        },
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
      },
      required: ['projectId', 'ops'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_set_terms',
    description:
      'Stage a whole term list as glossary changes in one changeset (AQU-2968). Use this, not ' +
      'one term at a time, when the user has a list of terms or asks to apply a term list. Give ' +
      'either artifactId (a file from upload_artifact or create_upload_url: .csv, .tsv or .txt ' +
      'with source, target and note columns, or a .md or .docx holding a table or a list of ' +
      '"source - target" lines) or terms (an inline array). Nothing is ever deleted: a term ' +
      'already in the glossary is matched by its source text and gains the listed rendering and ' +
      'note beside what it has, a new one is added, and one that already says the same is left ' +
      'out. status sets new terms only: "active" is enforced for every translator at once, ' +
      '"draft" waits for review; ask the user which when they have not said. laneId names the ' +
      'target language the renderings are in and is required when the project has more than one. ' +
      'Needs the Project Lead role or higher (more when the org has raised its glossary floor). ' +
      'Returns { changesetId, summary, digest, mode, approvalUrl?, terms } where terms holds ' +
      'added / updated / unchanged counts and a sample of the first rows AS READ: check the ' +
      'sample against the file before confirming. One changeset holds 200 terms; when ' +
      'terms.remaining is present, confirm this one and call again with the same list. A null ' +
      'changesetId means there was nothing to change. Applies on confirm_changeset.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        artifactId: { type: 'string', description: 'An uploaded term list. Give this or terms.' },
        terms: {
          type: 'array',
          minItems: 1,
          description: 'An inline term list. Give this or artifactId.',
          items: {
            type: 'object',
            properties: {
              source: { type: 'string', description: 'The source term.' },
              target: { type: 'string', description: 'One rendering. Repeat the source in another item for a second.' },
              note: { type: 'string', description: 'Definition or guidance for translators.' },
              targetStatus: {
                type: 'string',
                enum: ['preferred', 'admitted', 'forbidden'],
                description: 'How the rendering may be used. Default preferred.',
              },
            },
            required: ['source'],
            additionalProperties: false,
          },
        },
        status: { type: 'string', enum: ['draft', 'active'], description: 'Status for terms that are new.' },
        laneId: { type: 'string', description: 'Target lane id (get_project lists them). Optional with one target language.' },
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
      },
      required: ['projectId', 'status'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_add_knowledge_document',
    description:
      'Stage an uploaded file as a knowledge-base document (AQU-2968): a style guide, a ' +
      'reference translation, a glossary to read from, or other background the copilot should ' +
      'be able to look up. Upload the file first with upload_artifact or create_upload_url and ' +
      'pass its artifactId. Reads .md, .txt and .docx (Word files up to 2 MB); a PDF is refused, ' +
      'so send its text as .txt or .md. To enforce terms, use prepare_set_terms instead: a ' +
      'glossary stored here is reference text and checks nothing. Needs the Maintainer role or ' +
      'higher. Returns { changesetId, summary, digest, mode, approvalUrl? } like ' +
      'prepare_translations; the document is added on confirm_changeset, and indexing then runs ' +
      'for a short while before it can be searched.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        artifactId: { type: 'string', description: 'The uploaded file.' },
        title: { type: 'string', description: 'Name shown in the knowledge base, up to 200 characters. The file extension is added.' },
        documentType: {
          type: 'string',
          enum: ['style_guide', 'reference_translation', 'glossary', 'other'],
          description: 'What the document is.',
        },
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
      },
      required: ['projectId', 'artifactId', 'title', 'documentType'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_set_brief',
    description:
      'Stage a SECTION-SCOPED write of the project translation brief as a changeset ' +
      '(AQU-2407 — the MCP door onto the SetBrief command). Use this instead of ' +
      'patch_settings { key: "translationBrief" }: that replaces the whole brief record ' +
      'wholesale, so you must hand-write l2Markdown, l1Summary, version and updatedBy and ' +
      'nothing checks they agree with the answers. Here you send ANSWERS ONLY — the server ' +
      'merges them into the live brief (unnamed sections keep their value), reassembles ' +
      'l2Markdown from the code-owned section order, stamps version / updatedAt / updatedBy ' +
      'from this credential, and re-renders the L1 summary on commit so the brief reaches ' +
      'the copilot. That last part holds only WHILE the project has not written ' +
      'translationInstructions: once it has, the saved instructions are what every drafting ' +
      'prompt reads, this write reaches no prompt, and the staged changeset says so with an ' +
      'inert_write warning (AQU-2425). The brief document still changes — to change what the ' +
      'AI reads, use patch_settings { key: "translationInstructions" }. Check which case a ' +
      'project is in with get_prompt_preview → parts.instructions before promising a brief ' +
      'edit will change the AI. Args: projectId (required), parameters (partial map of section id → ' +
      'answer text; call describe_command({ kind: "SetBrief" }) for the section ids — an ' +
      'unknown id is validation_failed and stages nothing), freeformNotes (replaces the ' +
      'notes block), ifMatchVersion (optional settings version from get_project_settings; ' +
      'omitted, the live version is read and pinned for you), changesetId (optional ' +
      'UUIDv7 for idempotency). At least one of parameters / freeformNotes is required. ' +
      'Floor MAINTAINER; SetBrief must be the SOLE command in its changeset. Returns ' +
      '{ changesetId, summary, digest, mode, approvalUrl? } exactly like prepare_translations ' +
      '— nothing is applied until confirm_changeset (ask mode: a human approves first). The ' +
      "commit receipt's briefSummary says whether the L1 summary rendered; if it did not, " +
      'the sections are still committed — call regenerate_brief_summary.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        parameters: {
          type: 'object',
          description:
            'Brief section id → answer text. Partial: only the named sections are written. ' +
            'Section ids come from describe_command({ kind: "SetBrief" }); each answer caps ' +
            'at 4000 characters.',
          additionalProperties: { type: 'string' },
        },
        freeformNotes: {
          type: 'string',
          description: 'Replaces the brief\'s freeform notes block (≤ 8000 characters).',
        },
        ifMatchVersion: {
          type: 'number',
          description:
            'Optional live SETTINGS version from get_project_settings (not the brief\'s own ' +
            'version). Omit it and the server reads and pins the live version; pass it to ' +
            'assert nothing changed since you read the brief (plan_stale on drift).',
        },
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'regenerate_brief_summary',
    description:
      "Stage a re-render of the translation brief's L1 summary from its CURRENT sections " +
      '(AQU-2407 — the MCP door onto the RegenerateBriefSummary command). This is the ' +
      'in-app "Regenerate summary" button: the server renders the summary with its own ' +
      'prompt and 1600-char cap and writes l1Summary / l1GeneratedAt / l1ModelId back. Call ' +
      'it when a brief was edited without a render, or when a prepare_set_brief receipt ' +
      'reported briefSummary.rendered: false. While a project has not written ' +
      'translationInstructions, this summary is what the brief contributes to every drafting ' +
      'prompt (see parts.instructions in get_prompt_preview); once instructions are written ' +
      'the summary reaches no prompt and this is a no-op for the AI. Args: projectId ' +
      '(required), ifMatchVersion (optional settings version from get_project_settings; ' +
      'omitted, the live version is read and pinned for you), changesetId (optional UUIDv7). ' +
      'Floor MAINTAINER; sole command in its changeset. A brief with no filled section and no ' +
      'notes is validation_failed ("nothing to summarize") — write it with prepare_set_brief ' +
      'first. The model call runs at commit BEFORE the approval is consumed, so a failed ' +
      'render answers job_failed / rate_limited and leaves the changeset committable for a ' +
      'retry.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        ifMatchVersion: {
          type: 'number',
          description:
            'Optional live SETTINGS version from get_project_settings. Omit it and the ' +
            'server reads and pins the live version.',
        },
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'describe_command',
    description:
      'Look up the full parameter documentation for one changeset command kind — its params, ' +
      'role floor, gotchas, and a worked example — so you can build a command correctly ' +
      'instead of discovering its shape one validation_failed at a time. Args: kind ' +
      '(optional). Omit kind to get the index of every command you may stage ' +
      '({ kind, title, tier, minRoleLevel, oneLiner }); pass one (e.g. "PatchSettings", ' +
      '"SetTranslation", "EmitEvents") to get that command\'s paramsDoc. An unknown kind ' +
      'returns a not_found tool error listing the valid ones. Static documentation — it ' +
      'reads no project data and needs no projectId. (REST: GET /api/v1/external/commands ' +
      'and GET /api/v1/external/commands/:kind.)',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          description: 'Command kind to document. Omit for the index of all command kinds.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_skill',
    description:
      'Fetch an agent skill — a server-owned playbook that sequences existing commands and ' +
      'tools for one workflow, so the ordering lives here and not in your chat history. Args: ' +
      'name (optional). Omit name for the index ({ name, title, oneLiner }); pass one (e.g. ' +
      '"project-setup") for its full Markdown body. Read project-setup BEFORE standing up a ' +
      'partner project: it covers the intake template (GET /api/v1/external/setup-template + ' +
      'POST .../setup-template/parse), the four fields you must never guess, the markup ' +
      'refusal, the single ProjectSetup command, and the verification receipt. A skill stages ' +
      'nothing on its own. An unknown name returns a not_found tool error listing the valid ' +
      'ones. Static documentation — no projectId. (REST: GET /api/v1/external/skills and ' +
      'GET /api/v1/external/skills/:name.)',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Skill name (e.g. "project-setup"). Omit for the index of all skills.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_help',
    description:
      'Read the public Aquilla help site (https://help.aquilla.app), the user guide to the app. ' +
      'Use it when the user asks how to do something in Aquilla or where a control or setting is ' +
      'in the interface, for example "where is Export?" or "what can a Viewer do?". This is app ' +
      'help, not API help: for API commands use describe_command, and for API workflows use ' +
      'get_skill. Args: page (optional). Omit page for the index ({ site, pages: [{ path, title, ' +
      'description, section, url }] }). Pass one page path ("/export/", "export" or a full ' +
      'help.aquilla.app URL) for its Markdown ({ path, title, url, markdown }). Start with the ' +
      'index, fetch the pages that answer the question, and give the user each page\'s url so they ' +
      'can read it. The whole site is also in one file at https://help.aquilla.app/llms-full.txt ' +
      'if you prefer to read everything. An unknown page returns a not_found tool error; a help ' +
      'site outage returns a job_failed tool error. Reads no project data and needs no projectId. ' +
      '(REST: GET /api/v1/external/help and GET /api/v1/external/help/:page.)',
    inputSchema: {
      type: 'object',
      properties: {
        page: {
          type: 'string',
          description:
            'Help page path or URL (e.g. "/export/", "export", "https://help.aquilla.app/export/"). ' +
            'Omit for the index of all pages.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_project',
    description:
      'Full-text search a project\'s cells (the read/grep primitive). Returns matching ' +
      'source and/or target cells so an agent can assemble translation context (prior ' +
      'renderings, glossary hits, adjacent cells). Args: projectId (required), q (required, ' +
      'the query), side (optional, "source"|"target"), limit (optional). Returns ' +
      '{ data, nextCursor }. An invalid query returns a validation_failed tool error.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        q: { type: 'string', description: 'Search query string.' },
        side: { type: 'string', enum: ['source', 'target'], description: 'Restrict to one side.' },
        limit: { type: 'number', description: 'Max results (default 50).' },
      },
      required: ['projectId', 'q'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_similar_cells',
    description:
      'Translation memory (the "how did we render lines like this before?" primitive). ' +
      'Returns the source cells most SIMILAR to a given line, each with its current ' +
      'target and a score in [0,1] (1 = identical wording), so you can reuse an existing ' +
      'rendering instead of inventing one. Args: projectId (required), then exactly one of ' +
      'cellId (a source cell in the project — it is excluded from its own results) or text ' +
      '(free text); limit (optional, default 10, max 50). Returns { data, nextCursor } where ' +
      'each row is { cellId, fileId, sourceValue, targetValue, targetLang, score }; cells ' +
      'with no target yet are never returned. SIMILARITY IS LEXICAL (shared terms), NOT ' +
      'semantic — a paraphrase with no words in common scores 0. Prefer search_project when ' +
      'you already know which words to look for.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        cellId: { type: 'string', description: 'Source cell to find precedents for.' },
        text: { type: 'string', description: 'Free text to find precedents for.' },
        limit: { type: 'number', description: 'Max results (default 10, max 50).' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'transcribe_audio',
    description:
      'Speech to text with word timings for supported languages, including low-resource languages. ' +
      'Transcribes a cell\'s selected recorded take (fileId + cellId + laneId) or raw ' +
      'audio { data: <base64>, format: "wav" } (16 kHz mono PCM16; long audio is cut into windows ' +
      'for you). model: "auto" (default — Whisper for its 99 languages, Qwen3-ASR for Chinese ' +
      'varieties, Omnilingual CTC for 1,600+ others), or force "whisper" | "qwen3-asr" | "omni-ctc" | ' +
      '"omni-zs" | "omni-fast". "omni-fast" is the fast first pass: Omnilingual CTC 300M, CPU, no GPU queue; less accurate than zero-shot; "auto" never picks it. ' +
      '"omni-zs" (Omnilingual zero-shot) learns the language from up to 10 of this lane\'s ' +
      'own recorded + transcribed cells (picked automatically by source-text overlap, or name them ' +
      'in exampleCellIds) — use it for a language no model has seen. It cold-starts: call ' +
      'transcription_status { model: "omni-zs", warm: true } first and poll until state is "ready"; ' +
      'a cold call fails with reason "asr_warming". language (BCP-47) defaults to the lane\'s. ' +
      'Returns { text, words: [{ text, start, end }] (seconds), model, timingsApproximate, ' +
      'creditsCharged }. SPENDS WORKSPACE CREDITS (metered GPU time for Omnilingual) and needs a ' +
      'read-write project credential or an authorized organization-scoped MCP OAuth grant. WRITES NOTHING: to store the transcript, stage it with ' +
      'prepare_translations (SetTranslation for a target take, SetTranscription for a source media ' +
      'cell) so it goes through the normal approval gate. A stored webm take can ' +
      'only go to omni-ctc / omni-zs / omni-fast, and must be at most 30 s (60 s for Whisper/Qwen WAV).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        laneId: { type: 'string', description: 'Target lane id (from get_project). Required with cellId, and for omni-zs.' },
        fileId: { type: 'string', description: 'File of the cell whose selected take to transcribe.' },
        cellId: { type: 'string', description: 'Cell whose selected recorded take to transcribe.' },
        audio: {
          type: 'object',
          description: 'Raw audio instead of a cell: { data: base64, format: "wav" } — 16 kHz mono PCM16, up to 10 min.',
          properties: { data: { type: 'string' }, format: { type: 'string', enum: ['wav'] } },
          required: ['data', 'format'],
          additionalProperties: false,
        },
        model: { type: 'string', enum: ['auto', 'whisper', 'qwen3-asr', 'omni-ctc', 'omni-zs', 'omni-fast'], description: 'Default "auto". "omni-fast": fast first pass: Omnilingual CTC 300M, CPU, no GPU queue; less accurate than zero-shot.' },
        language: { type: 'string', description: 'BCP-47 tag, e.g. "luo" or "tpi-Latn". Defaults to the lane\'s language.' },
        exampleCellIds: {
          type: 'array', items: { type: 'string' },
          description: 'omni-zs only: up to 10 cells in this lane whose recordings + text to learn from (2–30 s each). Omit to pick automatically.',
        },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'transcription_status',
    description:
      'Is an Omnilingual model ready? The zero-shot model ("omni-zs") takes about 2 minutes to start ' +
      'when cold. Pass warm: true to start it; warm-up uses workspace AI capacity. ' +
      'Poll with warm: false every ~5 s until state is "ready" ' +
      'before calling transcribe_audio with model "omni-zs". Returns { state: "cold"|"starting"|"ready", ' +
      'estGpuSecPerAudioSec } — the second is the measured GPU-seconds per audio-second, for ' +
      'estimating a batch\'s cost. Whisper and Qwen3-ASR need no warm-up. Refused when the ' +
      'organization has turned zero-shot off.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        model: { type: 'string', enum: ['omni-zs', 'omni-ctc', 'omni-fast'], description: 'Default "omni-zs". "omni-fast" starts in seconds and needs no warm-up.' },
        warm: { type: 'boolean', description: 'Start the model if it is cold. Default false.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_projects',
    description:
      'Full-text search SEVERAL projects in one call — the cross-project form of ' +
      'search_project, for answering "where does this term appear across this partner\'s ' +
      'workspace?" without one request per project. Args: projectIds (required, an explicit ' +
      'array of 1-10 project ids — get them from list_projects), q (required), side ' +
      '(optional, "source"|"target"), limit (optional). Returns { data, nextCursor, ' +
      'projectIds } where every result carries the projectId it came from, merged and ranked ' +
      'across projects. Scoping is strict: if ANY requested project is unknown, outside the ' +
      'credential\'s scope, or one you have no membership on, the whole call fails ' +
      '(not_found / scope_denied / permission_denied) — results are never silently partial. ' +
      'Counts against the search rate limit once PER PROJECT searched.',
    inputSchema: {
      type: 'object',
      properties: {
        projectIds: {
          type: 'array',
          description: 'Explicit list of project ids to search (1-10).',
          items: { type: 'string' },
        },
        q: { type: 'string', description: 'Search query string.' },
        side: { type: 'string', enum: ['source', 'target'], description: 'Restrict to one side.' },
        limit: { type: 'number', description: 'Max merged results (default 50).' },
      },
      required: ['projectIds', 'q'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_content',
    description:
      'Read project content. Omit fileId to LIST the project\'s files; provide fileId to ' +
      'READ that file\'s cells (source + target). Supports incremental reads: pass since ' +
      '(a server sequence) to fetch only changed cells, and limit/cursor for pagination. ' +
      'Multi-language projects: a cell can carry one target per lane. Pass lane, a lane id ' +
      'from get_project\'s lanes array (not a language tag). It is required. Each target ' +
      'row carries its laneId. Every cell row carries `hidden` (AQU-1426): `true` means a ' +
      'Project Lead PARKED that cell — it is out of the editor and out of every export, it ' +
      'is not work, and you should not draft or report it. Bring one back with the ShowCell ' +
      'command, or park one with HideCell. Returns { data, nextCursor, ... }. Use this ' +
      'together with search_project to gather context before staging translations.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        fileId: { type: 'string', description: 'Omit to list files; provide to read its cells.' },
        since: { type: 'number', description: 'Only cells changed after this server seq (delta read).' },
        limit: { type: 'number', description: 'Page size.' },
        cursor: { type: 'string', description: 'Opaque pagination cursor from a prior nextCursor.' },
        lane: {
          type: 'string',
          description:
            'Required lane id (lanes.id from get_project). A language tag is not accepted.',
        },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_history',
    description:
      'Read history. With cellId: the append-only event history for one cell (the git-log/blame primitive): every ' +
      'source and target event on that cell, newest first, with author, timestamps, kind, ' +
      'and payload. Without cellId: what connectors and API tokens have written to the project, ' +
      'newest first, one entry per committed changeset with its command kinds, counts, author ' +
      'and time. Glossary terms and knowledge documents show there, since they belong to no ' +
      'cell. Args: projectId; cellId; and, without cellId, limit (default 25, max 100) and cursor. Use to understand how a translation reached its ' +
      'current state before overwriting it. `author` is a pseudonymous per-project id, not a ' +
      'name, and is absent entirely on projects that set agentAuthorship: none.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        cellId: { type: 'string', description: 'Cell id whose history to read. Omit for the project’s connector writes.' },
        limit: { type: 'number', description: 'Page size for connector writes (default 25, max 100).' },
        cursor: { type: 'string', description: 'nextCursor from the previous page of connector writes.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_comments',
    description:
      'Read reviewer comment threads (the feedback primitive) — the same threads the people ' +
      'on this project see in the app. Args: projectId (required); fileId to narrow to one ' +
      "file; fileId + cellId to read one cell's threads; limit (default 50, max 200) and " +
      'cursor to page. Returns { data, nextCursor } ordered oldest-first, each item ' +
      '{ commentId, scopeKind, fileId, cellId, cellRef, parentCommentId, body, resolved, ' +
      'author, viaAgent, createdAt, updatedAt, deletedAt }. parentCommentId null means the ' +
      'item IS a thread root; the replies to it carry its commentId. `author` is a stable ' +
      'per-project pseudonym (u_3f9ab21c) unless this credential was minted to see real ' +
      'identities — the same author is the same id within a project and a different one ' +
      'across projects. `viaAgent` marks a comment posted through this API rather than typed ' +
      'by a person, so you can tell your own earlier replies from a reviewer\'s. Read a ' +
      "cell's threads before rewriting it: a reviewer may already have said what they want. " +
      'To ANSWER a thread, stage an EmitEvents changeset (REST ' +
      'POST .../projects/:projectId/changesets) with one comment.create carrying the thread ' +
      "root's commentId as parentCommentId, plus that cell's fileId/cellId — it posts as you " +
      '(the credential\'s minting user), marked "via agent", and notifies the thread the ' +
      'normal way. A parentCommentId that does not exist fails at prepare with ' +
      'validation_failed.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        fileId: { type: 'string', description: 'Restrict to one file.' },
        cellId: { type: 'string', description: "Restrict to one cell's threads (requires fileId)." },
        limit: { type: 'number', description: 'Page size (default 50, max 200).' },
        cursor: { type: 'string', description: "Opaque cursor from a previous page's nextCursor." },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_prompt_preview',
    description:
      'See the prompt the project copilot would ACTUALLY send when drafting one cell — base ' +
      'role text after language substitution, the project instructions, the Checks hint ' +
      '(project/lane/org rules, style rules, Language-profile slots), the terminology block, ' +
      'passages from uploaded documents (only with knowledgeBaseEnabled on), the retrieved few-shot examples, and the ' +
      'preceding approved-target discourse window — as both the assembled system+user ' +
      'messages and the same content labeled by origin (parts.brief / parts.rules / ' +
      'parts.styleRules are deprecated aliases kept for one release — read parts.instructions, ' +
      'parts.checks and parts.terminology). Args: projectId, cellId, optional ' +
      'targetLang (required lane id from get_project, not a language tag) and fileId (only needed when ' +
      'the same cellId exists in more than one file). This is the verification half of prompt ' +
      'tuning: after PatchSettings changes translationInstructions / draftingSettings / ' +
      'rules, or after a terminology entry lands, call this on a ' +
      'representative cell to confirm the change actually reached the model instead of ' +
      'inferring it from a draft. Read-only — it drafts nothing and spends no credits. ' +
      'Returns not_found if the cell has no source row in this project, and ' +
      'scope_denied / permission_denied like every other read. `warnings` names anything the ' +
      'live draft call adds that a read cannot reproduce (footnote output contracts, ' +
      'per-device provider overrides).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        cellId: { type: 'string', description: 'Cell id to preview the prompt for.' },
        targetLang: {
          type: 'string',
          description: 'Required lane id (lanes.id from get_project). A language tag is not accepted.',
        },
        fileId: {
          type: 'string',
          description: 'Disambiguates a cellId present in more than one file.',
        },
      },
      required: ['projectId', 'cellId', 'targetLang'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_memory',
    description:
      'Read a project’s Living Memory: the resolved project instructions (`instructions`, ' +
      'what every drafting prompt carries), the brief interview record, plus every memory ' +
      'entry the in-app agent learns from — examples (source→target pairs), decisions (standing ' +
      'rendering rules), notes (per-cell rationale), and observations. Same rows a human ' +
      'sees on the project’s Memory page, newest first. Each entry carries its path, kind, ' +
      'status (proposed|approved|rejected|archived), full content, humanEdited, and ' +
      '`inRetrieval` — whether the in-app agent is ACTUALLY being given it (only approved entries ' +
      'within the index render cap are). Call this BEFORE proposing a memory entry: it shows ' +
      'whether one already exists at that path, whether a human approved it, and whether a ' +
      'human has edited it (human-edited entries are human-owned — raise a question instead ' +
      'of re-proposing over them). Author fields are per-project pseudonyms, never usernames. ' +
      'Args: projectId, optional status, kind, limit, cursor. Errors: permission_denied, ' +
      'scope_denied, validation_failed (unknown status/kind), rate_limited.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        status: {
          type: 'string',
          enum: ['proposed', 'approved', 'rejected', 'archived'],
          description: 'Only entries in this state. Omit for all states (what the in-app page shows).',
        },
        kind: {
          type: 'string',
          enum: ['example', 'decision', 'note', 'observation', 'other'],
          description: 'Only entries of this kind (derived from the path prefix).',
        },
        limit: { type: 'number', description: 'Entries per page (1-200, default 50).' },
        cursor: { type: 'string', description: 'Opaque cursor from a previous nextCursor.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_style_rules',
    description:
      'Read a project’s style rules: the natural-language rules in the Rules page’s Style rules ' +
      'section, including the ones “Extract from knowledge base” proposed. Newest first, org-shared ' +
      'rules included. Each row has id, instruction, category, scope, severity, enabled, status ' +
      '(proposed|approved|rejected|archived), version, source (with sourceDocTitle when it cites a ' +
      'knowledge document) and `inherited` (true = the org owns it; it cannot be reviewed through ' +
      'this project). Only approved, enabled rules reach the copilot. To approve, reject or edit, ' +
      'stage a ReviewStyleRules changeset (describe_command) and send each row’s version as ' +
      'ifMatchVersion. Args: projectId, optional status, limit (1-500, default 100), cursor. ' +
      'Errors: permission_denied, scope_denied, validation_failed (unknown status), rate_limited.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        status: {
          type: 'string',
          enum: ['proposed', 'approved', 'rejected', 'archived'],
          description: 'Only rules in this state. Omit for all states (what the in-app list shows).',
        },
        limit: { type: 'number', description: 'Rules per page (1-500, default 100).' },
        cursor: { type: 'string', description: 'Opaque cursor from a previous nextCursor.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_cell_memory',
    description:
      'Show what the in-app agent’s memory retrieval would inject for ONE cell: the ' +
      'project instructions plus the approved-memory index it is given (path + first line per ' +
      'entry, which is all the prompt carries — full text is fetched just-in-time). The ' +
      'drafting prompts carry the instructions but not this index. Use it ' +
      'to predict what the agent is working from, or to explain ' +
      'a draft after the fact. NOTE the `retrieval.scope` field: retrieval is currently ' +
      'PROJECT-scoped, i.e. the same instructions and index for every cell in the project, with no ' +
      'per-cell ranking or filtering — do not assume this returned set was narrowed to your ' +
      'cell. `retrieval.truncated` tells you approved entries exist that are NOT being ' +
      'injected. Args: projectId, fileId, cellId. Errors: not_found (no such cell), ' +
      'permission_denied, scope_denied, rate_limited.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        fileId: { type: 'string', description: 'File the cell lives in.' },
        cellId: { type: 'string', description: 'Cell whose retrieval context to preview.' },
      },
      required: ['projectId', 'fileId', 'cellId'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_quality',
    description:
      'Audit a project\'s quality WITHOUT recomputing anything: per-file health score ' +
      '(0-100, the mean confidence over translated cells) plus coverage — total, filled ' +
      'and validated cell counts and their percentages — and the project-level rollup. ' +
      'These are the SAME numbers the human sees on the in-app health ring and progress ' +
      'surfaces (this tool delegates to the routes those surfaces read), so never derive ' +
      'health or coverage yourself from read_content: your denominators will not match ' +
      'theirs. Args: projectId; optional fileId to scope to one file, lane for one ' +
      'target-language lane, limit/offset to page the per-file list. Returns ' +
      '{ laneId, projectHealth, coverage, data: [{ fileId, name, health, coverage, ... }], ' +
      'nextCursor }. health is null for a file with no translated cells (not started, ' +
      'not unhealthy). Errors: scope_denied (403) if your credential is scoped to a ' +
      'different project, not_found (404) for an unknown fileId, rate_limited (429).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        fileId: { type: 'string', description: 'Scope to one file; omit for the whole project (up to 200 files).' },
        lane: { type: 'string', description: 'Required lane id (lanes.id from get_project). A language tag is not accepted.' },
        limit: { type: 'number', description: 'Per-file page size.' },
        offset: { type: 'number', description: 'Per-file page offset.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_term_consistency',
    description:
      'Answer "which terms are rendered inconsistently, and where?". For every ACTIVE ' +
      'termbase concept with at least one approved (preferred|admitted) rendering, returns ' +
      'totalOccurrences (translated cells whose SOURCE matches the concept\'s source term), ' +
      'consistentCount + consistencyPercent, renderingUsage (which approved rendering was ' +
      'used in which cellIds — the variant map), and flaggedCells (occurrences whose target ' +
      'used NONE of the approved renderings — the drift). Runs the same scan as the in-app ' +
      '"Check file" pass, so your findings match what a reviewer sees. Args: projectId; ' +
      'optional fileId to scope to one book/file, lane, onlyDrift=true to return only ' +
      'concepts with flagged cells, limit/offset. Feed flaggedCells straight into ' +
      'prepare_translations to propose fixes. Errors: scope_denied (403), not_found (404), ' +
      'rate_limited (429).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        fileId: { type: 'string', description: 'Scope the scan to one file; omit for the whole project.' },
        lane: { type: 'string', description: 'Required lane id (lanes.id from get_project). A language tag is not accepted.' },
        onlyDrift: { type: 'boolean', description: 'Return only concepts that have flagged cells.' },
        limit: { type: 'number', description: 'Findings page size.' },
        offset: { type: 'number', description: 'Findings page offset.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_terms',
    description:
      'Read the project TERMBASE — the glossary concepts the copilot is told to honour and ' +
      'the QA pass checks against. One entry per concept: conceptId, sourceTerm, renderings ' +
      '(each preferred|admitted|forbidden), status (active = enforced now, draft = suggested ' +
      'and awaiting review, deprecated = retired), notes, caseSensitive, matchOptions, and ' +
      'created/updated timestamps. Same rows, same order (oldest first) as the in-app ' +
      'Terminology page. Args: projectId; optional status to filter, includeDeleted to see ' +
      'tombstoned entries (audit only), limit/cursor to page.\n\n' +
      'READ THIS BEFORE STAGING A TERM. Two things it tells you that you cannot guess:\n' +
      '1. Whether the concept already exists — staging a second concept for the same ' +
      'sourceTerm does not merge, it gives the project two competing entries. To change an ' +
      'existing one, send term.update with its conceptId.\n' +
      '2. `matchOptions` — how the term MATCHES, which decides whether it fires at all. ' +
      '`forms` are extra literal source forms treated as alternates of sourceTerm; ' +
      '`excludedForms` are surfaces a human rejected; `affixes` allows the project\'s ' +
      'configured prefixes/suffixes; `foldMarks` ignores combining marks. Matching is ' +
      'otherwise EXACT, so in an inflected language a concept with no forms matches only the ' +
      'lemma: "Боже Слово" with empty matchOptions flags none of its inflected forms. An ' +
      'entry reporting `matchOptions: {}` is configured for exactly one surface form — if ' +
      'read_term_consistency shows drift on it, missing `forms` is the first thing to check, ' +
      'and the fix is a term.update carrying match.forms, not a new concept.\n\n' +
      'To add or update terms, use prepare_set_terms: it does that matching for you and takes ' +
      'a whole list. For the rest, write an EmitEvents changeset (REST POST .../projects/:projectId/changesets) ' +
      'carrying term.create / term.update / term.approve / term.reject / term.delete — ' +
      'describe_command({ kind: "EmitEvents" }) has the payloads. Every write goes through ' +
      'the normal approval gate. Errors: scope_denied (403), not_found (404), ' +
      'rate_limited (429).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        status: {
          type: 'string',
          enum: ['active', 'draft', 'deprecated'],
          description: 'Only entries with this status; omit for all live entries.',
        },
        includeDeleted: {
          type: 'boolean',
          description: 'Include tombstoned entries (they carry deletedAt). Audit views only.',
        },
        limit: { type: 'number', description: 'Page size (default 50).' },
        cursor: { type: 'string', description: "Opaque cursor from a previous page's nextCursor." },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_members',
    description:
      'Read the project MEMBERSHIP ROSTER — who has access, at what effective role, by which ' +
      'grant path. One entry per person: userId, username, role (the canonical level: 100 ' +
      'viewer · 200 commenter · 300 reviewer · 400 contributor · 500 project_lead · ' +
      '600 maintainer · 700 owner), roleName, roleSource and direct. Highest role first. ' +
      'Requires project MAINTAINER (600) — the same floor as changing membership; below it ' +
      'you get permission_denied, not an empty list.\n\n' +
      'READ THIS BEFORE STAGING A MEMBERSHIP CHANGE. Two fields decide which command is ' +
      'legal, and neither can be guessed:\n' +
      '1. `direct` — true when the person holds a `project_members` row. SetRole and ' +
      'RemoveMember act ONLY on that row and are rejected with conflict ' +
      '`not_a_direct_member` without one; somebody whose access comes from the org, a team ' +
      'or being the project creator (direct: false) is given a row with InviteMember ' +
      'instead. Conversely InviteMember on a direct member is rejected with conflict ' +
      '`already_member` — re-role them with SetRole.\n' +
      '2. `role` — the EFFECTIVE (max-wins) level the target cap is judged against: unless ' +
      'you are OWNER (700) you cannot touch anyone whose role is >= your own, and never ' +
      'yourself. Check here rather than discovering it as permission_denied on a staged plan.\n\n' +
      'roleSource names the winning path: `override` (a direct row), `group` (a team grant), ' +
      '`org` (an organization role), `creator` (they created the project). RemoveMember drops ' +
      'the direct row only — org / team / creator paths are additive (AD-12) and still confer ' +
      'access afterwards, so a removal can legitimately leave the person on this list at a ' +
      'lower role.\n\n' +
      'People who were emailed an invite and have not joined yet are in `pendingInvites`: ' +
      '[{ email, role, roleName, invitedAt, expiresAt }]. They are not members, so SetRole ' +
      'and RemoveMember do not apply to them. Check it before inviting, so nobody is ' +
      'invited twice.\n\n' +
      'The response is { data, total, truncated, pendingInvites, nextCursor: null }. This read does not page: ' +
      'at most 500 rows come back, highest role first, and `truncated: true` with a larger ' +
      '`total` means the project is reached by more people than that (an org whose every ' +
      'member holds its projects through the org path) — the rows you get are the top of the ' +
      'ladder, so the people a membership command could be aimed at are never the ones cut. ' +
      'Errors: permission_denied (403), scope_denied (403), not_found (404), ' +
      'rate_limited (429). This tool performs no membership writes.',
    inputSchema: {
      type: 'object',
      properties: { ...projectIdProp },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_org_members',
    description:
      'Read the ORGANIZATION membership roster (AQU-2662) — who holds an org role, at what ' +
      'level, and who sits in the org\'s owner seat. One entry per person: userId, username, ' +
      'role (the canonical level: 100 viewer \u00b7 200 commenter \u00b7 300 reviewer \u00b7 ' +
      '400 contributor \u00b7 500 project_lead \u00b7 600 maintainer \u00b7 700 owner), ' +
      'roleName, roleSource, direct and orgOwner. Highest role first. Requires org OWNER ' +
      '(700) \u2014 the same floor as changing org membership; below it you get ' +
      'permission_denied, not an empty list, and a project-scoped credential gets ' +
      'scope_denied (org governance is out of its reach entirely).\n\n' +
      'READ THIS BEFORE STAGING AN ORG MEMBERSHIP CHANGE. Three fields decide what is ' +
      'legal:\n' +
      '1. `direct` \u2014 true when the person holds an `org_members` row. SetOrgRole and ' +
      'RemoveOrgMember act on that row and are refused without one; AddOrgMember is refused ' +
      'when there is one.\n' +
      '2. `role` \u2014 the level the gate judges: you can never grant above your own, and ' +
      'never target yourself.\n' +
      '3. `orgOwner` \u2014 true for the holder of the organization\'s owner seat. That seat ' +
      'cannot be demoted or removed through this API at all, nor can the last remaining ' +
      'owner. roleSource is `member` (an org_members row) or `owner` (the seat held without ' +
      'one).\n\n' +
      'THIS IS THE READ THAT MAKES "confine an org maintainer to N projects" plannable: an ' +
      'org-level role reaches EVERY project in the org, so somebody who shows up here at ' +
      'maintainer is on all of them. The fix is RemoveOrgMember once, then InviteMember on ' +
      'each of the N projects they should keep \u2014 and list_members on a project will show ' +
      'them as roleSource `org`, direct: false until you do.\n\n' +
      'The response is { data, total, truncated, nextCursor: null }. This read does not page: ' +
      'at most 500 rows come back, highest role first, and `truncated: true` with a larger ' +
      '`total` means the org has more members than that \u2014 the rows you get are the top of ' +
      'the ladder. No email addresses are returned; the membership commands name people by ' +
      'username, exactly as this tool reports them. Errors: permission_denied (403), ' +
      'scope_denied (403), validation_failed (400), not_found (404), rate_limited (429). ' +
      'This tool performs no membership writes.',
    inputSchema: {
      type: 'object',
      properties: {
        orgId: {
          type: 'string',
          description: 'The organization id, as list_orgs reports it.',
        },
      },
      required: ['orgId'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_translations',
    description:
      'Stage a batch of commands as an immutable changeset (execution plan) WITHOUT applying ' +
      'them — the generic propose step for every MCP-stageable command kind (Agent API v1.1). ' +
      'Pass `translations` for a SetTranslation batch (as before), and/or `commands` for ' +
      'CreateOrg, CreateProject, UpdateProjectSettings, or LinkMedia. Resolves preconditions from live ' +
      'state and computes a server-side effect summary (nothing is silently dropped) before ' +
      'returning { changesetId, summary, digest, mode, approvalUrl? }. If mode is "ask" you ' +
      'CANNOT commit directly: first DESCRIBE the staged plan in the conversation — the ' +
      'summary counts plus 2-3 representative before/after samples — so the human can review ' +
      'without leaving the chat, and give them the approvalUrl (the full approval page shows ' +
      'every per-cell diff). Wait for them to approve, then call confirm_changeset. If mode ' +
      'is "act", call confirm_changeset to commit immediately.\n\n' +
      'PlanImport is NOT accepted via `commands` — stage file imports with the dedicated ' +
      'preview_import / prepare_import tools (or REST; see get_capabilities.importing).\n\n' +
      '`commands` shapes (each enforced server-side; a validation_failed error names the ' +
      'violated rule):\n' +
      '  { kind: "CreateOrg", name } — receipt-only (a plain row write, not an event); ' +
      'must be the SOLE command in the changeset, and `name` is the ONLY field it accepts. ' +
      'Creates a NEW organization owned by this credential\'s minting user (role 700) — ' +
      'there is no owner parameter, and the agent never becomes a member itself. Requires an ' +
      'UNSCOPED credential: an org-scoped or project-scoped one gets scope_denied. Any ' +
      'tier/billing/entitlement field (plan, tier, addonPacks, …) is rejected with ' +
      'validation_failed naming the field — a new org always gets the default tier. Capped ' +
      'at 5 staged creations per credential per 15 minutes (rate_limited). Prepare ALWAYS ' +
      'stages it ask-mode, so it always needs human approval at the approvalUrl. This tool ' +
      'call still needs a `projectId` argument, but for CreateOrg it is only the changeset\'s ' +
      'filing id — no project is created, and the receipt carries `orgId` instead of ' +
      '`projectId`. Feed that orgId to a follow-up CreateProject to populate the new org.\n' +
      '  { kind: "CreateProject", name, projectId?, orgId? } — receipt-only (a plain row ' +
      'write, not an event); must be the SOLE command in the changeset. `name` must be a ' +
      'REAL name derived from what you are importing (source folder or file name, the ' +
      'publication/curriculum title, the language pair) or asked of the human — ' +
      'content-free placeholders ("default", "untitled", "new project", …) are rejected ' +
      'with validation_failed. `projectId` is ' +
      'optional: when omitted, the DEFINITIVE new project id is this tool call\'s own ' +
      '`projectId` argument (the changeset\'s URL project id) — set BOTH to the same value ' +
      'to avoid ambiguity, or omit the command\'s `projectId` and rely on the top-level one. ' +
      'Requires an unscoped or org-scoped credential with org role >= MAINTAINER in the ' +
      'target org (a project-scoped credential gets scope_denied) — and prepare ALWAYS ' +
      'stages CreateProject in ask-mode regardless of credential mode, so it always needs ' +
      'human approval at the approvalUrl before commit. A project id already taken between ' +
      'prepare and commit surfaces as `conflict`.\n' +
      '  { kind: "UpdateProjectSettings", projectId, settings, ifMatchVersion } — ' +
      'receipt-only; must be the SOLE command in the changeset. Requires project role >= ' +
      'MAINTAINER. `ifMatchVersion` must equal the live settings version or you get ' +
      'plan_stale (re-fetch the current version and re-prepare); the receipt carries the new ' +
      'version.\n' +
      '  { kind: "LinkMedia", fileId, cellId, artifactId, laneId, slot?, durationMs? } — ' +
      'event-native (compiles to cell.audio.attach + cell.audio.select in the named lane). ' +
      '`laneId` is REQUIRED and is a target lane\'s id from get_project — a take with no ' +
      'lane is filed under the legacy default lane and never shows in a tagged lane\'s ' +
      'Takes. `slot` is "recording" (default: a recorded take) or "generatedVoice" ' +
      '(externally synthesized voice, reviewed and exported like in-app TTS); `durationMs` ' +
      'is the clip length when you know it (the upload does no decoding). `artifactId` must ' +
      'reference an audio-kind artifact uploaded to this project with upload_artifact ' +
      '(or a separately authorized REST upload). The receipt\'s `media[]` ' +
      'carries the native take audioId the app now plays (not the artifact\'s). Multiple ' +
      'LinkMedia commands may share one changeset with each other, but LinkMedia cannot mix ' +
      'with SetTranslation/CreateProject/UpdateProjectSettings in the same changeset. ' +
      'Requires CONTRIBUTOR.\n' +
      '  { kind: "DraftCells", fileId, cellIds, laneId?, instructions? } — ask the PROJECT\'S ' +
      'OWN copilot to draft those cells instead of writing the text yourself, so the result ' +
      'carries this project\'s example pairs, preceding validated context and project ' +
      'instructions (key terms are not in the drafting prompt — name term choices in ' +
      '`instructions`, which reach it as "Directions for this run"). Must be the SOLE command ' +
      'in the changeset. `cellIds` is explicit and non-empty — wildcards are rejected; the ' +
      'per-changeset cap is the project\'s configured completion batch size (default 10, max ' +
      '50) and an over-cap request names the cap so you can split the work. Drafting spends ' +
      'the org\'s credits (an exhausted org returns rate_limited and stages NOTHING). The ' +
      'staged cells commit as AI drafts awaiting human review — `aiDrafted`/`aiDraft` show ' +
      'up in cell reads until a person edits or validates them. Requires CONTRIBUTOR.\n' +
      '  { kind: "InsertCell", fileId, value, afterCellId?, cellId?, type?, canonicalRef?, ' +
      'startMs?, endMs?, metadata? } — add a source cell. `afterCellId` names the cell it ' +
      'follows; null/omitted inserts at the head of the file. Whatever was anchored there is ' +
      're-pointed onto the new cell so document order survives.\n' +
      '  { kind: "DeleteCell", fileId, cellId } — remove a source cell and its translations, ' +
      'closing the order chain over the gap. Refused while the cell still owns validators, ' +
      'waivers, comments, back-translations, audio takes, links or assignment rows (the ' +
      'error names them) — clear those first.\n' +
      '  { kind: "SplitCell", fileId, cellId, offset, targets, targetOffsets?, newCellId? } — ' +
      'cut the source text at `offset` into two cells. `targets` is REQUIRED: "blank" drops ' +
      'the existing translations, "divide" cuts each lane at an explicit offset in ' +
      '`targetOffsets: [{ laneId?, offset }]`, which must name EVERY translated lane. Both ' +
      'halves end up unvalidated either way.\n' +
      'All three are STRUCTURAL: each must be the SOLE command in its changeset, each ' +
      'requires PROJECT_LEAD, and all three are refused on a file imported with preserved ' +
      'export slots (IDML/OOXML locators) because a structural change would break its ' +
      'round-trip export. Call describe_command for the full rules.\n' +
      '  { kind: "HideCell", fileId, cellId } / { kind: "ShowCell", fileId, cellId } — PARK a ' +
      'cell, reversibly, or bring it back. Hiding takes the row out of the editor for ' +
      'everyone, in every language lane, and out of every export, but DELETES NOTHING: the ' +
      'source text, every lane\'s translation, recordings, comments and validations survive ' +
      'and return untouched on ShowCell. Prefer this over DeleteCell for a stray heading, an ' +
      'import artefact, or a paragraph the client does not want translated — DeleteCell is ' +
      'the destructive one. Both require PROJECT_LEAD. Several may share one changeset, but ' +
      'they cannot mix with other kinds and hides cannot mix with shows (stage two plans). ' +
      'Refused at prepare when the cell does not exist or is already in the state you asked ' +
      'for. Cell reads carry `hidden` so you can see what is already parked and skip it.\n' +
      '  { kind: "InviteMember", projectId, username, role } / ' +
      '{ kind: "SetRole", projectId, username, role } / ' +
      '{ kind: "RemoveMember", projectId, username } — MEMBERSHIP (AQU-2403). Call ' +
      'list_members first: its `direct` field picks InviteMember (no row yet) over SetRole ' +
      '(row exists), and its `role` is the effective level the caps are judged against. ' +
      'AQU-2576: `username` may be an email address, and `email` is an accepted alias for ' +
      'it — the target resolves by username first, then by verified account email. Do not guess a ' +
      'handle you were not given. An InviteMember email with no verified account is sent an ' +
      'emailed invite at commit (role 400 at most) and shows in list_members `pendingInvites`. ' +
      'An unknown username is refused with not_found here, before any approval. ' +
      'Requires project MAINTAINER (600), and prepare ALWAYS stages these ask-mode whatever ' +
      'the credential\'s mode — membership is governance, so every change passes a human at ' +
      'the approvalUrl. You cannot grant a role above your own (permission_denied ' +
      '`role_above_caller`), act on yourself (`self_target`), or touch anyone whose effective ' +
      'role is >= yours unless you are OWNER (`target_outranks_caller`). Membership commands ' +
      'batch with each other — at most 25, one per person — but never with other kinds, and ' +
      'each command\'s projectId must equal the changeset\'s. RemoveMember drops the direct ' +
      'row only; org / team / creator paths are additive (AD-12) and keep conferring access.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
        translations: {
          type: 'array',
          description:
            'SetTranslation entries to stage. laneId is required and is a lane id from ' +
            'get_project (lanes[].id), not a language tag. Omitting it, or passing a tag, ' +
            'is validation_failed. See get_capabilities.multiLanguage.',
          items: {
            type: 'object',
            properties: {
              cellId: { type: 'string' },
              fileId: { type: 'string' },
              value: { type: 'string', description: 'Plain-text translation value.' },
              valueHtml: { type: 'string', description: 'Optional rich-text HTML value.' },
              laneId: {
                type: 'string',
                description:
                  'Required lane id (lanes.id from get_project). A language tag is not accepted.',
              },
              externalAiDraft: {
                type: 'object',
                description:
                  'Optional external AI-draft attribution so AI-generated translations land ' +
                  'with aiDrafted = true for human review (server builds canonical mode = "agent" provenance).',
                properties: {
                  model: { type: 'string', description: 'Model identifier (1-120 chars).' },
                  provider: { type: 'string', description: 'Optional provider/pipeline name (1-80 chars).' },
                },
                required: ['model'],
                additionalProperties: false,
              },
              overwriteHuman: {
                type: 'boolean',
                description:
                  'Default false: a translation a person wrote, approved or cleared is skipped with a ' +
                  'human_owned warning. Set true only when the user asked to replace it. The whole ' +
                  'changeset then needs a person to approve it, even in act mode.',
              },
            },
            required: ['cellId', 'fileId', 'value', 'laneId'],
            additionalProperties: false,
          },
        },
        commands: {
          type: 'array',
          description:
            'CreateOrg / CreateProject / UpdateProjectSettings / LinkMedia / DraftCells / ' +
            'InsertCell / DeleteCell / SplitCell / HideCell / ShowCell / InviteMember / ' +
            'SetRole / RemoveMember commands to stage ' +
            '(Agent API v1.1) — see this ' +
            'tool\'s description for per-kind shape, role gates, and sole-command rules. ' +
            'PlanImport is not accepted here (REST-only).',
          items: {
            type: 'object',
            oneOf: [
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['CreateOrg'] },
                  name: {
                    type: 'string',
                    description:
                      'Organization name. The ONLY accepted field — tier/billing/entitlement fields are rejected.',
                  },
                },
                required: ['kind', 'name'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['CreateProject'] },
                  name: {
                    type: 'string',
                    description:
                      'The project\'s human-facing name. Derive it from what is being ' +
                      'imported (source folder/file name, publication or curriculum ' +
                      'title, language pair) or ask the human — placeholders like ' +
                      '"default" or "untitled" are rejected.',
                  },
                  projectId: {
                    type: 'string',
                    description: 'Optional — defaults to this call\'s top-level projectId.',
                  },
                  orgId: {
                    type: ['string', 'number'],
                    description: 'Target org id; omit for a personal (org-less) project.',
                  },
                  lanes: {
                    type: 'array',
                    description: 'Language lanes to create with the project. Omit for an unnamed source lane.',
                    items: {
                      type: 'object',
                      properties: {
                        role: { type: 'string', enum: ['source', 'target'] },
                        language: { type: 'string', description: 'Language as entered by the user.' },
                        name: { type: ['string', 'null'], description: 'Optional display-name override.' },
                        code: { type: ['string', 'null'], description: 'Optional language-code override.' },
                      },
                      required: ['role', 'language'],
                      additionalProperties: false,
                    },
                  },
                },
                required: ['kind', 'name'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['UpdateProjectSettings'] },
                  projectId: { type: 'string' },
                  settings: { type: 'object', description: 'Settings blob to write (replaces the stored blob).' },
                  ifMatchVersion: {
                    type: 'number',
                    description: 'Must equal the live settings version, else plan_stale.',
                  },
                },
                required: ['kind', 'projectId', 'settings', 'ifMatchVersion'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['LinkMedia'] },
                  fileId: { type: 'string' },
                  cellId: { type: 'string' },
                  artifactId: {
                    type: 'string',
                    description: 'An audio-kind artifact id returned by upload_artifact or a separately authorized REST upload.',
                  },
                  laneId: {
                    type: 'string',
                    description:
                      'Required lane id (lanes.id from get_project) of the target lane the take ' +
                      'belongs to. A language tag is not accepted.',
                  },
                  slot: {
                    type: 'string',
                    enum: ['recording', 'generatedVoice'],
                    description:
                      'Which take slot the clip lands in: "recording" (default) for a recorded ' +
                      'take, "generatedVoice" for externally synthesized voice, reviewed and ' +
                      'exported like in-app TTS.',
                  },
                  durationMs: {
                    type: 'integer',
                    minimum: 1,
                    description: "The clip's length in milliseconds, when known — the upload does no decoding.",
                  },
                },
                required: ['kind', 'fileId', 'cellId', 'artifactId', 'laneId'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['DraftCells'] },
                  fileId: { type: 'string' },
                  cellIds: {
                    type: 'array',
                    items: { type: 'string' },
                    minItems: 1,
                    description:
                      'Explicit cell ids to draft. Wildcards ("*", "all") are rejected; the cap is ' +
                      "the project's configured completion batch size (default 10, max 50).",
                  },
                  laneId: {
                    type: 'string',
                    description:
                      'Required lane id (lanes.id from get_project). A language tag is not accepted.',
                  },
                  instructions: {
                    type: 'string',
                    description: 'Optional extra steer for this batch, passed to the drafting prompt.',
                  },
                },
                required: ['kind', 'fileId', 'cellIds', 'laneId'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['InsertCell'] },
                  fileId: { type: 'string' },
                  afterCellId: {
                    type: ['string', 'null'],
                    description: 'The cell the new one follows; null/omitted = the file head.',
                  },
                  cellId: { type: 'string', description: 'Optional client-chosen id for the new cell.' },
                  value: { type: 'string', description: 'Source text; may be empty.' },
                  type: { type: 'string' },
                  canonicalRef: {
                    type: 'string',
                    description: 'Must be unused in the file — export overlays translations by ref.',
                  },
                  startMs: { type: 'number' },
                  endMs: { type: 'number' },
                  metadata: { type: 'object' },
                },
                required: ['kind', 'fileId', 'value'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['DeleteCell'] },
                  fileId: { type: 'string' },
                  cellId: { type: 'string' },
                },
                required: ['kind', 'fileId', 'cellId'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['SplitCell'] },
                  fileId: { type: 'string' },
                  cellId: { type: 'string' },
                  offset: {
                    type: 'number',
                    description: 'Character offset into the source text; both halves must be non-empty.',
                  },
                  targets: {
                    type: 'string',
                    enum: ['blank', 'divide'],
                    description:
                      "'blank' drops existing translations; 'divide' cuts each lane at its targetOffsets offset.",
                  },
                  targetOffsets: {
                    type: 'array',
                    description:
                      "Required with targets:'divide' — one entry per lane that HAS a translation.",
                    items: {
                      type: 'object',
                      properties: {
                        laneId: { type: 'string', description: 'Required lane id (lanes.id from get_project). A language tag is not accepted.' },
                        offset: { type: 'number' },
                      },
                      required: ['offset'],
                      additionalProperties: false,
                    },
                  },
                  newCellId: { type: 'string', description: 'Optional client-chosen id for the second half.' },
                },
                required: ['kind', 'fileId', 'cellId', 'offset', 'targets'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['HideCell', 'ShowCell'],
                    description:
                      'HideCell parks the cell (out of the editor in every lane, out of every ' +
                      'export) without deleting anything; ShowCell brings it back with its ' +
                      'text, translations, recordings, comments and validations intact.',
                  },
                  fileId: { type: 'string' },
                  cellId: { type: 'string' },
                },
                required: ['kind', 'fileId', 'cellId'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['InviteMember'],
                    description:
                      'Gives a person access to the project at `role`. Name them by ' +
                      '`email` or `username`. An existing direct member is rejected ' +
                      '(conflict `already_member`) so an invite can never silently demote; ' +
                      'change their role with SetRole. Call list_members first.',
                  },
                  projectId: {
                    type: 'string',
                    description:
                      'Must equal this tool call\'s projectId — the changeset\'s own project. ' +
                      'Membership commands name their project explicitly so a batch cannot ' +
                      'straddle two.',
                  },
                  email: {
                    type: 'string',
                    description:
                      'The person\'s email address. Ask for this rather than a username. With ' +
                      'a verified Aquilla account they are added directly. Otherwise they are ' +
                      'emailed an invite once the change is approved and confirmed, at role ' +
                      '400 (contributor) at most, for every language in the project. Someone ' +
                      'already invited is refused (conflict `already_invited`).',
                  },
                  username: {
                    type: 'string',
                    description:
                      'The person\'s Aquilla username, when you have it instead of an email ' +
                      '(case-insensitive). Give one of email or username. An unknown username ' +
                      'is refused with not_found when you stage the change.',
                  },
                  role: {
                    type: 'number',
                    enum: [100, 200, 300, 400, 500, 600, 700],
                    description:
                      'Canonical level: 100 viewer, 200 commenter, 300 reviewer, 400 ' +
                      'contributor, 500 project_lead, 600 maintainer, 700 owner.',
                  },
                },
                required: ['kind', 'projectId', 'role'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['SetRole'],
                    description:
                      'Changes the role on a direct project_members row the person already ' +
                      'holds. Somebody with no direct row is rejected (conflict ' +
                      '`not_a_direct_member`) so a re-role can never silently grant new ' +
                      'access; add them with InviteMember. Call list_members first: its ' +
                      '`direct` field is what picks between them.',
                  },
                  projectId: {
                    type: 'string',
                    description:
                      'Must equal this tool call\'s projectId — the changeset\'s own project. ' +
                      'Membership commands name their project explicitly so a batch cannot ' +
                      'straddle two.',
                  },
                  username: {
                    type: 'string',
                    description:
                      'The person\'s Aquilla username, as list_members reports it ' +
                      '(case-insensitive), or the verified email of their account. An ' +
                      'unknown name is not_found.',
                  },
                  role: {
                    type: 'number',
                    enum: [100, 200, 300, 400, 500, 600, 700],
                    description:
                      'Canonical level: 100 viewer, 200 commenter, 300 reviewer, 400 ' +
                      'contributor, 500 project_lead, 600 maintainer, 700 owner.',
                  },
                },
                required: ['kind', 'projectId', 'username', 'role'],
                additionalProperties: false,
              },
              {
                type: 'object',
                properties: {
                  kind: {
                    type: 'string',
                    enum: ['RemoveMember'],
                    description:
                      'Drops the person\'s DIRECT project_members row. Org, team and creator ' +
                      'grant paths are additive (AD-12) and are untouched, so somebody who ' +
                      'also holds the project through one of those keeps access at that ' +
                      'level — check roleSource in list_members before promising a removal ' +
                      'ends their access. Rejected with conflict `not_a_direct_member` when ' +
                      'there is no row to remove.',
                  },
                  projectId: {
                    type: 'string',
                    description:
                      'Must equal this tool call\'s projectId — the changeset\'s own project. ' +
                      'Membership commands name their project explicitly so a batch cannot ' +
                      'straddle two.',
                  },
                  username: {
                    type: 'string',
                    description: 'The person\'s Aquilla username, as list_members reports it.',
                  },
                },
                required: ['kind', 'projectId', 'username'],
                additionalProperties: false,
              },
            ],
          },
        },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_upload_url',
    description:
      'Get a signed, single-use URL for uploading a source or audio file too large for ' +
      'upload_artifact (up to 64 MiB). PUT the raw file bytes to uploadUrl from a shell, ' +
      'e.g. curl --data-binary @file, within 15 minutes; no Authorization header is ' +
      'needed. The PUT response is { artifactId, sha256, sizeBytes, kind }, the same as ' +
      'upload_artifact, for preview_import / prepare_import, prepare_link_media or ' +
      'transcribe_audio. Creating the URL stores nothing. The same project scope, write ' +
      'access, contributor permissions and upload rate limits apply, and are checked ' +
      'again when the bytes arrive. Treat the URL as a secret: anyone holding it can ' +
      'upload one file to this project as you until it expires.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        name: { type: 'string', description: 'Original filename, including its extension.' },
        kind: { type: 'string', enum: ['source', 'audio'] },
        contentType: { type: 'string', description: 'MIME type; audio requires a supported audio MIME type. Use application/octet-stream when unsure for a source file.' },
      },
      required: ['projectId', 'name', 'kind', 'contentType'],
      additionalProperties: false,
    },
  },
  {
    name: 'upload_artifact',
    description:
      'Upload a source or audio artifact through MCP without replaying OAuth on REST. ' +
      'Supply actual user-authorized bytes as UTF-8 text or canonical base64 (no data URL). ' +
      'Maximum decoded size: 524288 bytes. This immediately stores an artifact, but ' +
      'does not import content, attach audio, or spend transcription credits. ' +
      'Returns artifactId for preview_import / prepare_import, prepare_link_media or ' +
      'transcribe_audio. Existing project scope, write access, contributor permissions ' +
      'and upload rate limits apply. For larger files, or any file you can reach from a ' +
      'shell, use create_upload_url instead; never replay an MCP OAuth token on REST.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        name: { type: 'string', description: 'Original filename, including its extension.' },
        kind: { type: 'string', enum: ['source', 'audio'] },
        contentType: { type: 'string', description: 'MIME type; audio requires a supported audio MIME type.' },
        encoding: { type: 'string', enum: ['utf8', 'base64'] },
        data: { type: 'string', description: 'Original UTF-8 text or canonical base64 bytes, not a URL.' },
      },
      required: ['projectId', 'name', 'kind', 'contentType', 'encoding', 'data'],
      additionalProperties: false,
    },
  },
  {
    name: 'preview_import',
    description:
      'Parse an uploaded source artifact with Aquilla\'s built-in importers and PREVIEW the ' +
      'result WITHOUT staging anything. This is step 2 of the artifact-first import ' +
      'workflow: (1) upload_artifact stores original UTF-8/base64 bytes (512 KiB cap); ' +
      'larger uploads need Aquilla or a separately authorized REST client. Never replay ' +
      'MCP OAuth on REST. Preserving the original in storage also enables ' +
      'round-trip export later. (2) preview_import to check the parse. (3) prepare_import ' +
      'to stage a PlanImport changeset. (4) the normal confirm_changeset / approval flow. ' +
      `Server-parseable formats: ${SERVER_PARSEABLE_PROSE} (format is auto-detected; pass ` +
      'fileType to override — required for po/properties/obs/sbv, which are not sniffable). ' +
      `NOT server-parseable yet: ${CLIENT_ONLY_PROSE} — they return validation_failed ` +
      'naming the client-side alternatives (in-app Import dialog, or raw PlanImport cells). ' +
      'Returns { fileName, fileType, totalCells, sampleCells (first 10), warnings, ' +
      'results } — `results` lists every parsed file when a multi-book USFM splits into ' +
      'several (stage each via prepare_import\'s resultIndex). Cell cap per import: 5000.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        artifactId: {
          type: 'string',
          description: 'A source artifact returned by upload_artifact or a separately authorized REST upload.',
        },
        fileType: {
          type: 'string',
          description: FILE_TYPE_OVERRIDE_HINT,
        },
        fileName: { type: 'string', description: 'Name for the file to be created (default: the artifact name).' },
        sourceLanguage: { type: 'string', description: 'BCP-47-ish source language tag for the created file.' },
        targetLanguage: { type: 'string', description: 'Target language tag for the created file.' },
        resultIndex: {
          type: 'number',
          description: 'Which parsed file to preview when the parse yields several (multi-book USFM). Default 0.',
        },
        excludeFrontMatter: {
          type: 'boolean',
          description:
            'USFM only: drop book-name/title/TOC/introduction front matter cells. Defaults to the ' +
            "project's importExcludeFrontMatter setting (the response echoes the effective value).",
        },
      },
      required: ['projectId', 'artifactId'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_import',
    description:
      'Parse an uploaded source artifact with Aquilla\'s built-in importers AND stage the ' +
      'result as a PlanImport changeset (sole command, artifactId linked so the original ' +
      'is preserved for round-trip export). Nothing is applied here — like every write ' +
      'this returns { changesetId, summary, digest, mode, approvalUrl? } for the normal ' +
      'confirm_changeset flow (ask mode: a human must approve at the approvalUrl first). ' +
      'Workflow: upload_artifact stores the original bytes (512 KiB cap), then ' +
      'preview_import checks the parse, then this tool stages the import, ' +
      'then confirm_changeset. Same formats/limits as preview_import (5000-cell cap, ' +
      'validation_failed above it); a multi-book USFM artifact must be staged one book per ' +
      'changeset via resultIndex. Requires PROJECT_LEAD role (the floor of the compiled ' +
      'file.create/source.cell.create events).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        artifactId: {
          type: 'string',
          description: 'A source artifact returned by upload_artifact or a separately authorized REST upload.',
        },
        fileType: {
          type: 'string',
          description: FILE_TYPE_OVERRIDE_HINT,
        },
        fileName: { type: 'string', description: 'Name for the created file (default: the artifact name).' },
        sourceLanguage: { type: 'string', description: 'BCP-47-ish source language tag for the created file.' },
        targetLanguage: { type: 'string', description: 'Target language tag for the created file.' },
        resultIndex: {
          type: 'number',
          description: 'Which parsed file to stage when the parse yields several (multi-book USFM); required in that case.',
        },
        sourceTextDirection: {
          type: 'string',
          enum: ['ltr', 'rtl'],
          description:
            'Per-file source text direction (AQU-1471). OMIT IT for an ordinary import: direction ' +
            "resolves to the project's sourceTextDirection setting and then to the source language, " +
            'so a whole RTL project is one patch_settings call rather than one override per file. ' +
            'Send it only for a file that runs against its project.',
        },
        targetTextDirection: {
          type: 'string',
          enum: ['ltr', 'rtl'],
          description:
            'Per-file target text direction (AQU-1471) — same rule as sourceTextDirection: for an ' +
            "Arabic/Hebrew/Persian/Urdu project set the project's targetTextDirection setting once " +
            'instead, and leave this unset.',
        },
        excludeFrontMatter: {
          type: 'boolean',
          description:
            'USFM only: drop book-name/title/TOC/introduction front matter cells. Defaults to the ' +
            "project's importExcludeFrontMatter setting (the response echoes the effective value).",
        },
        virtual: {
          type: 'boolean',
          description:
            'When true, store source cells solely in the R2 virtual revision manifest ' +
            '(zero Postgres source cell rows written; single file.revision event). Recommended for bulk imports.',
        },
        changesetId: { type: 'string', description: 'Optional client-supplied UUIDv7 for idempotency.' },
      },
      required: ['projectId', 'artifactId'],
      additionalProperties: false,
    },
  },
  {
    name: 'export_file',
    description:
      'Export one file back out in its delivered format — the mirror of the import ' +
      'tools, and the last step of "messy files in → clean deliverable out" (e.g. USFM ' +
      'handed back to Paratext). Reconstructs the file from the ORIGINAL artifact ' +
      'preserved at import time with the current translations substituted in; ' +
      'untranslated segments keep their source text so the output stays valid. Args: ' +
      'projectId, fileId (from read_content), lane (required lane id from get_project). Returns { fileName, contentType, ' +
      'exportMode, lossyVerseCount, bytes, content } where `content` is the file text. ' +
      'Read the fidelity fields before delivering: exportMode "round-trip" means ' +
      'translations were injected, "raw-original"/"raw-sidecar" means the file has no ' +
      'server-side target serializer yet and you are getting the preserved ORIGINAL ' +
      'bytes with NO translations in them; lossyVerseCount > 0 (USFM) counts verses ' +
      'whose footnotes/poetry/character markers the plain-text substitution dropped. ' +
      'Errors: permission_denied if your live project role is below the org export ' +
      'floor (MAINTAINER by default — export is gated higher than reading, and no ' +
      'retry will change it); not_found if the file has no preserved source artifact ' +
      '(it must be re-imported before it can be exported); validation_failed for a ' +
      'binary or oversized result, naming the REST URL to fetch instead — MCP is ' +
      'JSON-RPC text and cannot carry binary bodies, the same asymmetry as the ' +
      'REST-only artifact upload on the import side.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        fileId: { type: 'string', description: 'File to export (from read_content).' },
        lane: {
          type: 'string',
          description:
            'Required lane id (lanes.id from get_project). A language tag is not accepted.',
        },
      },
      required: ['projectId', 'fileId', 'lane'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_changeset',
    description:
      'Fetch a staged changeset: its status (staged|committing|committed|discarded|stale|' +
      'expired — "committing" is a transient mid-apply state you should treat the same as ' +
      '"staged" and simply poll again), the server-computed effect summary, the content ' +
      'digest, the approvalUrl (for ask mode), and — once committed — the execution receipt. ' +
      'For SetTranslation/PlanImport/LinkMedia the receipt has applied event ids, counts, and ' +
      'warnings; for the receipt-only commands (CreateProject, UpdateProjectSettings) it is ' +
      'instead a provenance stamp { credentialId, channel, changesetId, command, appliedAt, ' +
      'projectId, version? } — there are no events to list, since those commands apply a ' +
      'plain row write. Poll this after directing a human to the approvalUrl to observe when ' +
      'status becomes committed. Args: projectId, changesetId.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        changesetId: { type: 'string' },
      },
      required: ['projectId', 'changesetId'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_changesets',
    description:
      'List the changesets THIS credential staged in a project, newest first — so you can ' +
      'see what is still awaiting a human, what expired while you were away, and what already ' +
      'committed, without having remembered every changesetId. Args: projectId, optional ' +
      'status (staged|committing|committed|discarded|stale|superseded|expired), optional ' +
      'limit (default 25, max 100) and cursor. Returns { changesets, nextCursor } — pass ' +
      'nextCursor back as cursor to page; a null nextCursor means you have them all. Note a ' +
      'staged ask-mode changeset stays "staged" even after a human approves it (approval is ' +
      'recorded separately and released by confirm_changeset), so use wait_for_changeset to ' +
      'learn about an approval — not this list.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        status: {
          type: 'string',
          description: 'Exact status filter. Omit for every status.',
        },
        limit: { type: 'number', description: 'Page size, 1–100 (default 25).' },
        cursor: { type: 'string', description: 'Opaque nextCursor from the previous page.' },
      },
      required: ['projectId'],
      additionalProperties: false,
    },
  },
  {
    name: 'wait_for_changeset',
    description:
      'Block until an ask-mode changeset is approved by a human or otherwise stops waiting — ' +
      'instead of polling get_changeset in a loop. Call this right after you hand the ' +
      'approvalUrl to a human. Returns as soon as EITHER a human approval is recorded ' +
      '(approved: true — call confirm_changeset now, the approval is short-lived) OR the ' +
      'status leaves "staged" (rejected shows as "discarded"; also committed/expired/stale/' +
      'superseded). If nothing happens within the timeout it returns timedOut: true with the ' +
      'current changeset and you simply call again — that is a normal outcome, not an error. ' +
      'Args: projectId, changesetId, optional timeoutMs (default 25000, max 60000; 0 means ' +
      'check now without waiting).',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        changesetId: { type: 'string' },
        timeoutMs: {
          type: 'number',
          description: 'How long to wait, in ms. Default 25000, capped at 60000.',
        },
      },
      required: ['projectId', 'changesetId'],
      additionalProperties: false,
    },
  },
  {
    name: 'confirm_changeset',
    description:
      'Commit a prepared changeset. Args: projectId, changesetId, digest (the digest from ' +
      'prepare_translations, an optimistic-concurrency guard — a mismatch returns plan_stale ' +
      'so you re-prepare). In act mode this applies the plan and returns the execution ' +
      'receipt. In ask mode it commits ONLY if a human has approved via the approvalUrl; ' +
      'otherwise it returns a confirmation_required error (with the approvalUrl) and applies ' +
      'nothing — approval is never fabricated. If state drifted since prepare you get ' +
      'plan_stale (for CreateProject specifically, a project id claimed by someone else ' +
      'between prepare and commit returns conflict instead). Committing is idempotent: a ' +
      'second call returns the same receipt — this also covers a crash mid-commit, which a ' +
      'retry safely resumes rather than double-applying.',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        changesetId: { type: 'string' },
        digest: { type: 'string', description: 'Digest returned by prepare_translations.' },
      },
      required: ['projectId', 'changesetId', 'digest'],
      additionalProperties: false,
    },
  },
  {
    name: 'discard_changeset',
    description:
      'Discard a staged (or stale/expired) changeset so it can never be committed. A ' +
      'committed changeset cannot be discarded (returns validation_failed). Args: projectId, ' +
      'changesetId. Returns the changeset with status "discarded".',
    inputSchema: {
      type: 'object',
      properties: {
        ...projectIdProp,
        changesetId: { type: 'string' },
      },
      required: ['projectId', 'changesetId'],
      additionalProperties: false,
    },
  },
]
type ToolKind = 'read' | 'spend' | 'stage' | 'upload' | 'commit' | 'discard'

/**
 * How each tool touches Aquilla state. Every tool MUST be listed (a test
 * enforces it), so a new tool cannot ship without a deliberate choice.
 *
 *  read    — no state change at all.
 *  spend   — no project state change, but it costs workspace credits each
 *            call (so it is neither read-only nor idempotent).
 *  upload  — stores an artifact without changing committed file content.
 *  stage   — writes a pending changeset only; nothing in the project changes
 *            until a confirm (and, in ask mode, a human approval).
 *  commit  — applies a staged changeset: may overwrite translations, delete or
 *            split cells, or change settings. The one destructive tool.
 *  discard — drops a staged changeset; project content is untouched.
 */
export const TOOL_KINDS: Record<string, ToolKind> = {
  get_capabilities: 'read',
  get_identity_and_scope: 'read',
  list_orgs: 'read',
  list_projects: 'read',
  get_project: 'read',
  get_project_settings: 'read',
  patch_settings: 'stage',
  // AQU-2407: both stage a changeset only; the brief write (and the L1
  // render it pays for) happens at confirm_changeset.
  prepare_set_brief: 'stage',
  prepare_set_terms: 'stage',
  prepare_add_knowledge_document: 'stage',
  // AQU-2642: stages the exception merge only; the list is recomputed and
  // written at confirm_changeset.
  prepare_orthography_exceptions: 'stage',
  regenerate_brief_summary: 'stage',
  describe_command: 'read',
  get_skill: 'read',
  get_help: 'read',
  search_project: 'read',
  find_similar_cells: 'read',
  transcribe_audio: 'spend',
  // Optional warm-up starts infrastructure and consumes workspace AI capacity.
  transcription_status: 'spend',
  search_projects: 'read',
  read_content: 'read',
  read_history: 'read',
  read_comments: 'read',
  get_prompt_preview: 'read',
  list_memory: 'read',
  read_cell_memory: 'read',
  list_style_rules: 'read',
  read_quality: 'read',
  read_term_consistency: 'read',
  list_terms: 'read',
  list_members: 'read',
  list_org_members: 'read',
  prepare_translations: 'stage',
  upload_artifact: 'upload',
  create_upload_url: 'upload',
  preview_import: 'read',
  prepare_import: 'stage',
  export_file: 'read',
  get_changeset: 'read',
  list_changesets: 'read',
  wait_for_changeset: 'read',
  confirm_changeset: 'commit',
  discard_changeset: 'discard',
}

const OAUTH: McpSecurityScheme[] = [{ type: 'oauth2', scopes: [] }]

function titleOf(name: string): string {
  const words = name.split('_')
  return [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
}

function annotationsFor(spec: McpToolSpec): McpToolAnnotations {
  // Unknown kinds fail closed: treat the tool as a destructive write.
  const kind = TOOL_KINDS[spec.name] ?? 'commit'
  return {
    title: titleOf(spec.name),
    readOnlyHint: kind === 'read',
    destructiveHint: kind === 'commit',
    idempotentHint: kind === 'read' || kind === 'discard',
    openWorldHint: false,
  }
}

export const MCP_TOOLS: McpToolDef[] = TOOL_SPECS.map((spec) => ({
  ...spec,
  annotations: annotationsFor(spec),
  // Top-level field is the Apps SDK form; _meta mirrors it for hosts that only
  // read namespaced metadata. Both say the same thing.
  securitySchemes: OAUTH,
  _meta: { securitySchemes: OAUTH },
}))
