import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Check, AtSign } from "lucide-react"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { InfoNote, NoteOnClick } from "@/components/ui/info-note"
import { UsernameWithAvatar } from "@/components/UsernameWithAvatar"
import { useUserSearch, type UserSearchResult } from "@/hooks/useUserSearch"
import { useExactUserLookup } from "@/hooks/useExactUserLookup"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { formatList, compareNames } from "@/lib/i18n/format"
import { RichMessage } from "@/lib/i18n/RichMessage"
import { looksLikeEmail } from "../../db/shared/mask-email"

/** AQU-2609: how wide the suggestion list may grow, and the viewport margin it keeps. */
const DROPDOWN_CAP_PX = 480
const VIEWPORT_GUTTER_PX = 8

/**
 * AQU-734: multi-select wiring. When passed, each search result renders as a
 * checkbox row reflecting `stagedUsernames` (lowercased) instead of a
 * single-pick row, toggling keeps the dropdown open (staging accumulates
 * across searches), and Enter stages the free-typed value. The parent owns the
 * staged set + chips; this component only surfaces the search + toggle affordances.
 */
export interface MultiSelectConfig {
  /** Lowercased usernames currently staged, used to render the checked state. */
  stagedUsernames: ReadonlySet<string>
  /** Toggle a searched user in/out of the staged set. */
  onToggleResult: (u: UserSearchResult) => void
  /** Stage whatever is currently typed (Enter key). Parent clears `raw`. */
  onStageTyped: () => void
}

/**
 * AQU-2609: a person offered as a dropdown row — the server search result plus
 * an optional secondary identifier that distinguishes two similar usernames
 * ("Mathew" vs "matthew") when the handle alone cannot. The caller passes an
 * identifier it ALREADY holds and the viewer is already permitted to see — the
 * org roster's email, which `GET /orgs/:id/members` only returns above the
 * org's `rosterViewMinRole`. Never fetch a new identifier to fill this in, and
 * never synthesise one from a field the viewer cannot otherwise see.
 */
export interface TypeaheadPerson extends UserSearchResult {
  secondary?: string | null
}

export type RecipientMode = "username" | "email"

export interface RecipientValue {
  mode: RecipientMode
  /** Raw input (username or email). For username mode, gets resolved to a
   * verified UserSearchResult when the user picks from suggestions. */
  raw: string
  /** Set when the user explicitly picked a search result. Used by the
   * caller to know "this username is verified to exist" without a separate
   * lookup round-trip. Cleared whenever raw changes after a pick. */
  resolved?: UserSearchResult
}

interface Props {
  value: RecipientValue
  onChange: (next: RecipientValue) => void
  disabled?: boolean
  /** Optional id wired to a <label htmlFor="…"> in the parent. */
  inputId?: string
  /** Element id of a visible reason, set on the input as aria-describedby. */
  describedBy?: string
  /** Show the mode toggle (username / email). When false, the component
   * stays in `value.mode` permanently — useful for surfaces that don't
   * support email invites yet. */
  showModeToggle?: boolean
  placeholder?: { username?: string; email?: string }
  excludedUserIds?: readonly number[]
  /** Scope search to related users. Disable for org membership, where any Aquilla user can be added. */
  scopedSearch?: boolean
  /** AQU-734: enable checkbox multi-select. Absent = legacy single-pick. */
  multiSelect?: MultiSelectConfig
  /**
   * Eligible people offered as rows before any search fires — e.g. org
   * colleagues without a direct grant (the AQU-672 Team-detail pattern).
   * When provided (even empty), the dropdown opens on focus with these rows;
   * typing narrows them by substring, and 2+ characters merges in server
   * search results. Absent = dropdown only opens once something is typed.
   */
  suggestions?: readonly TypeaheadPerson[]
  /** Shown when `suggestions` is provided but empty and nothing is typed. */
  emptySuggestionsHint?: string
  /**
   * AQU-2576: the project being staffed. When set, the exact lookup resolves an
   * EMAIL as well as a username, so an owner who was given a reviewer's address
   * and not their handle can still find the account — and the dead-end states
   * say "no account uses this email" instead of "no user named <address>".
   * Omit where no single project is in hand; the input stays username-only.
   */
  lookupProjectId?: string | null
}

/**
 * AQU-2609: the hover text for a suggestion row. The dropdown now sizes to its
 * content, so a name only ellipsises past DROPDOWN_CAP_PX — this is the
 * last-resort affordance that still names the person in full.
 */
function personRowTitle(u: TypeaheadPerson): string {
  const secondary = u.secondary?.trim()
  return secondary ? `${u.username} — ${secondary}` : u.username
}

/**
 * AQU-2609: one suggestion row's label — the username, and under it the
 * secondary identifier when the caller supplied one. Two people whose handles
 * share a prefix are told apart here, before the grant, not after it.
 */
function PersonRowLabel({ person }: { person: TypeaheadPerson }) {
  const secondary = person.secondary?.trim()
  return (
    <span className="flex min-w-0 flex-1 flex-col items-start">
      <UsernameWithAvatar
        userId={person.id}
        username={person.username}
        size="xs"
        nameClassName="text-sm font-normal"
      />
      {secondary && (
        // pl-7 == the xs avatar (size-5) plus the chip's gap-2, so the
        // secondary line hangs under the username, not under the mark.
        <span className="max-w-full truncate pl-7 text-[11px] text-muted-foreground">
          {secondary}
        </span>
      )}
    </span>
  )
}

/**
 * Add-member input with a server-validated username typeahead and an
 * optional email mode for inviting people who don't have a Frontier
 * account yet.
 *
 * Username mode:
 *   - As the user types, calls /api/v2/users/search and renders a
 *     dropdown of matches. The user clicks a row to "lock in" the
 *     selection — `value.resolved` carries the verified user record.
 *   - Sub-2-char input renders a hint instead of a request.
 *   - "No matches" renders explicitly so the user knows the username
 *     they typed isn't a Frontier account (use email mode instead).
 *
 * Email mode:
 *   - Plain email input. Caller validates / passes through to the
 *     invite endpoint (which RFC-validates server-side too).
 *
 * Mode toggle is a single-char-width affordance to swap between the
 * two — chosen over two separate fields to keep the form compact and
 * clearly mutually-exclusive (you invite ONE person, by ONE handle).
 */
export function UsernameTypeahead({
  value,
  onChange,
  disabled,
  inputId,
  describedBy,
  showModeToggle = true,
  placeholder,
  excludedUserIds = [],
  scopedSearch = true,
  multiSelect,
  suggestions,
  emptySuggestionsHint,
  lookupProjectId,
}: Props) {
  const { t, locale } = useI18n()
  const [open, setOpen] = useState(false)
  // Anchored below the input by default (`top`), flipped above (`bottom`)
  // when the viewport can't fit the dropdown underneath — e.g. an add-member
  // row near the bottom of a settings pane.
  const [dropdownPosition, setDropdownPosition] = useState<{
    left: number
    /** Floor: never narrower than the field it hangs off. */
    minWidth: number
    /** Ceiling: content width is allowed up to here (AQU-2609). */
    maxWidth: number
    top?: number
    bottom?: number
  } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const { query, results, isLoading, lastFetchOk } = useUserSearch(
    !disabled && value.mode === "username" ? value.raw : "",
    undefined,
    undefined,
    scopedSearch
  )
  const trimmedRaw = value.raw.trim()
  const searchMatchesInput = query.trim() === trimmedRaw
  const needsMorePrefix = trimmedRaw.length > 0 && trimmedRaw.length < 2
  const excludedUserIdSet = new Set(excludedUserIds)
  const byName = (a: UserSearchResult, b: UserSearchResult) =>
    compareNames(a.username, b.username, locale)
  const visibleResults = searchMatchesInput
    ? results.filter((u) => !excludedUserIdSet.has(u.id)).sort(byName)
    : []
  // Eligible-colleague rows: the full pool with nothing typed, substring-
  // narrowed as the user types (mirrors the AQU-672 combobox). Server search
  // results merge in from 2 characters, deduped by id.
  const matchingSuggestions = (suggestions ?? [])
    .filter((u) => !excludedUserIdSet.has(u.id))
    .filter(
      (u) =>
        trimmedRaw.length === 0 ||
        u.username.toLowerCase().includes(trimmedRaw.toLowerCase())
    )
    .sort(byName)
  const suggestedIds = new Set(matchingSuggestions.map((u) => u.id))
  const visibleRows: readonly TypeaheadPerson[] =
    trimmedRaw.length >= 2
      ? [
          ...matchingSuggestions,
          ...visibleResults.filter((u) => !suggestedIds.has(u.id)),
        ].sort(byName)
      : matchingSuggestions
  const allMatchesAlreadyAdded =
    !needsMorePrefix &&
    searchMatchesInput &&
    !isLoading &&
    results.length > 0 &&
    visibleRows.length === 0
  const searchPendingForInput =
    !needsMorePrefix && trimmedRaw.length >= 2 && (!searchMatchesInput || isLoading)
  const canShowSettledEmptyState =
    !needsMorePrefix &&
    searchMatchesInput &&
    !isLoading &&
    results.length === 0 &&
    visibleRows.length === 0 &&
    trimmedRaw.length >= 2
  const showEmptySuggestionsHint =
    suggestions != null &&
    trimmedRaw.length === 0 &&
    matchingSuggestions.length === 0 &&
    emptySuggestionsHint != null
  // AQU-781: when the scoped search settles with no match, resolve the exact
  // typed username against the unscoped lookup so a miss isn't reported as
  // "no such user" when the account merely lies outside the caller's scope.
  const exactLookup = useExactUserLookup(
    value.mode === "username" ? trimmedRaw : "",
    canShowSettledEmptyState && lastFetchOk,
    lookupProjectId,
  )
  // AQU-2576: an email can only resolve where the caller named a project they
  // can staff, so the email-flavoured copy follows the same condition as the
  // lookup itself — nowhere else does the input accept an address at all.
  const emailLookupAvailable = lookupProjectId != null && lookupProjectId !== ""
  const typedLooksLikeEmail = emailLookupAvailable && looksLikeEmail(trimmedRaw)
  const exactLookupCurrent = exactLookup.forUsername === trimmedRaw
  const exactUser =
    exactLookupCurrent && exactLookup.status === "found" ? exactLookup.user : null
  const exactAlreadyAdded = exactUser != null && excludedUserIdSet.has(exactUser.id)
  const exactFoundUser = exactUser && !exactAlreadyAdded ? exactUser : null
  const showSuggestions =
    value.mode === "username" &&
    open &&
    (trimmedRaw.length > 0 || suggestions != null)

  // Close the dropdown on outside click — typeahead UX expects this.
  useEffect(() => {
    if (!open) return
    function onDocClick(e: MouseEvent) {
      const target = e.target as Node
      if (containerRef.current?.contains(target)) return
      if (dropdownRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener("mousedown", onDocClick)
    return () => document.removeEventListener("mousedown", onDocClick)
  }, [open])

  useEffect(() => {
    if (!showSuggestions) {
      setDropdownPosition(null)
      return
    }

    function updateDropdownPosition() {
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect) return
      // max-h-44 (176px) + gap: flip above when that can't fit below and
      // there's more room above. Anchoring with `bottom` lets the list grow
      // upward as rows load, so no content measurement is needed.
      const DROPDOWN_MAX_PX = 176 + 8
      const spaceBelow = window.innerHeight - rect.bottom
      const openAbove = spaceBelow < DROPDOWN_MAX_PX && rect.top > spaceBelow
      // AQU-2609: this list grants project access, so a row the operator
      // cannot read in full is a mis-grant waiting to happen. Pinning the
      // dropdown to the narrow field's width cut usernames to "Math…" /
      // "matth…" — indistinguishable people. The field is still the anchor and
      // the floor, but the list may grow to its content up to DROPDOWN_CAP_PX,
      // never past the viewport's right edge.
      const minWidth = rect.width
      const maxWidth = Math.max(
        minWidth,
        Math.min(DROPDOWN_CAP_PX, window.innerWidth - rect.left - VIEWPORT_GUTTER_PX),
      )
      setDropdownPosition(
        openAbove
          ? {
              left: rect.left,
              minWidth,
              maxWidth,
              bottom: window.innerHeight - rect.top + 4,
            }
          : { left: rect.left, minWidth, maxWidth, top: rect.bottom + 4 },
      )
    }

    updateDropdownPosition()
    window.addEventListener("resize", updateDropdownPosition)
    window.addEventListener("scroll", updateDropdownPosition, true)
    return () => {
      window.removeEventListener("resize", updateDropdownPosition)
      window.removeEventListener("scroll", updateDropdownPosition, true)
    }
  }, [showSuggestions])

  function handleChange(raw: string) {
    onChange({
      mode: value.mode,
      raw,
      // Clear resolved if the user edited away from a previously-picked username.
      resolved:
        value.resolved && value.resolved.username === raw ? value.resolved : undefined,
    })
    if (value.mode === "username") setOpen(true)
  }

  function handlePick(result: UserSearchResult) {
    onChange({ mode: "username", raw: result.username, resolved: result })
    setOpen(false)
  }

  function handleSwitchMode(next: RecipientMode) {
    onChange({ mode: next, raw: "", resolved: undefined })
    setOpen(false)
  }

  return (
    <div ref={containerRef} className="relative space-y-1">
      <div className="flex items-center gap-1.5">
        {showModeToggle && (
          // AQU-1153: the mode switch is the app's shared Tabs control, not a
          // hand-rolled pill pair, so it reads identically to every other
          // two-way switch (cf. the voice-design mode tabs). AQU-2260 (Sam,
          // Oct 29): labelled tabs say nothing on hover; what each mode does
          // is one (i) beside them, opened on click.
          <>
            <Tabs
              value={value.mode}
              onValueChange={(next) => handleSwitchMode(next as RecipientMode)}
              className="shrink-0 gap-0"
            >
              <TabsList>
                <TabsTrigger value="username" disabled={disabled}>
                  {t("workspace.typeahead.usernameModeLabel")}
                </TabsTrigger>
                <TabsTrigger value="email" disabled={disabled}>
                  {t("common.email")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <InfoNote
              label={t("common.aboutAria", {
                name: formatList([
                  t("workspace.typeahead.usernameModeLabel"),
                  t("common.email"),
                ], locale, { type: "conjunction" }),
              })}
              testId="typeahead-mode-info"
            >
              <span className="flex flex-col gap-1.5">
                <span>
                  <span className="font-medium">{t("workspace.typeahead.usernameModeLabel")}</span>
                  {" — "}
                  {t("workspace.typeahead.usernameModeTooltip")}
                </span>
                <span>
                  <span className="font-medium">{t("common.email")}</span>
                  {" — "}
                  {t("workspace.typeahead.emailModeTooltip")}
                </span>
              </span>
            </InfoNote>
          </>
        )}

        <InputGroup className="flex-1">
          <InputGroupInput
            id={inputId}
            aria-describedby={describedBy}
            type={value.mode === "email" ? "email" : "text"}
            inputMode={value.mode === "email" ? "email" : undefined}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={disabled}
            value={value.raw}
            onChange={(e) => handleChange(e.target.value)}
            onKeyDown={(e) => {
              // AQU-734: in multi-select mode Enter stages the typed value as a
              // chip rather than submitting a single add. Only fire when there's
              // something to stage so an empty Enter is a no-op.
              if (
                multiSelect &&
                e.key === "Enter" &&
                value.mode === "username" &&
                value.raw.trim().length > 0
              ) {
                e.preventDefault()
                multiSelect.onStageTyped()
              }
            }}
            onFocus={() => value.mode === "username" && setOpen(true)}
            placeholder={
              placeholder?.[value.mode] ??
              (value.mode === "email"
                ? t("projectSettings.share.emailPlaceholder")
                : t("workspace.typeahead.usernamePlaceholder"))
            }
          />
          {value.mode === "username" && value.resolved && (
            <InputGroupAddon align="inline-end">
              {/* AQU-2260: what the mark means opens on click, not hover. */}
              <NoteOnClick note={t("workspace.typeahead.verifiedTooltip")} align="end">
                <InputGroupText className="rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 text-[10px]">
                  <Check /> {t("workspace.typeahead.verifiedBadge")}
                </InputGroupText>
              </NoteOnClick>
            </InputGroupAddon>
          )}
        </InputGroup>
      </div>

      {/* AQU-2576: the field is labelled "Aquilla username", and an owner
          staffing a project usually has an email and nothing else. Say that the
          address works here, under the field, rather than leaving them to find
          out from a dead end. Only where the server will actually resolve one. */}
      {value.mode === "username" && emailLookupAvailable && !disabled && (
        <p className="text-[11px] text-muted-foreground">
          {t("workspace.typeahead.emailAlsoWorksHint")}
        </p>
      )}

      {/* Username suggestions dropdown */}
      {showSuggestions && dropdownPosition && typeof document !== "undefined" && createPortal(
        <div
          ref={dropdownRef}
          className="fixed z-[60] max-h-44 w-max overflow-y-auto overflow-x-hidden rounded-md border bg-popover shadow-md"
          style={{
            left: dropdownPosition.left,
            minWidth: dropdownPosition.minWidth,
            maxWidth: dropdownPosition.maxWidth,
            top: dropdownPosition.top,
            bottom: dropdownPosition.bottom,
          }}
        >
          {needsMorePrefix && visibleRows.length === 0 && (
            <p className="px-3 py-2 text-[11px] text-muted-foreground">
              {t("workspace.typeahead.needsMorePrefix")}
            </p>
          )}

          {showEmptySuggestionsHint && (
            <p className="px-3 py-2 text-[11px] text-muted-foreground">
              {emptySuggestionsHint}
            </p>
          )}

          {searchPendingForInput && visibleRows.length === 0 && (
            <p className="flex items-center gap-1.5 px-3 py-2 text-[11px] text-muted-foreground">
              <Spinner className="size-3" /> {t("common.searching")}
            </p>
          )}

          {allMatchesAlreadyAdded && (
            <p className="px-3 py-2 text-[11px] text-muted-foreground">
              {t("workspace.typeahead.allMatchesAlreadyMembers")}
            </p>
          )}

          {/* AQU-781: the scoped search (AQU-321) only sees people who share an
              org/project with the caller, so a settled miss is NOT proof the
              account doesn't exist. Resolve the exact typed username against the
              unscoped lookup (useExactUserLookup) and branch on the truth:
                - checking  → don't assert anything yet
                - found     → offer an exact-match add (out-of-scope but real)
                - notfound  → the definitive "no such user" state
                - error     → soft fallback; verify by exact username on submit
              Only claim non-existence when the search itself succeeded
              (lastFetchOk); the `!lastFetchOk` branch below handles a search
              that couldn't run. */}
          {canShowSettledEmptyState && lastFetchOk && (
            <div className="px-3 py-2">
              {!exactLookupCurrent || exactLookup.status === "checking" ? (
                <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Spinner className="size-3" /> {t("workspace.typeahead.checkingExactMatch")}
                </p>
              ) : exactFoundUser ? (
                <>
                  <p className="text-[11px] text-muted-foreground">
                    <RichMessage
                      k="workspace.typeahead.exactMatchFound"
                      values={{
                        username: (
                          <span className="font-medium text-foreground">
                            {exactFoundUser.username}
                          </span>
                        ),
                      }}
                    />
                  </p>
                  <button
                    type="button"
                    onClick={() =>
                      multiSelect
                        ? multiSelect.onToggleResult(exactFoundUser)
                        : handlePick(exactFoundUser)
                    }
                    className="mt-1 inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                  >
                    {t("workspace.typeahead.addUser", { username: exactFoundUser.username })}
                  </button>
                </>
              ) : exactAlreadyAdded ? (
                <p className="text-[11px] text-muted-foreground">
                  {t("workspace.typeahead.alreadyMember", { username: exactUser?.username ?? "" })}
                </p>
              ) : exactLookup.status === "notfound" ? (
                <>
                  <p className="text-[11px] text-muted-foreground">
                    {typedLooksLikeEmail
                      ? t("workspace.typeahead.noAccountWithEmail", { query: trimmedRaw })
                      : t("workspace.typeahead.noUserNamed", { query: trimmedRaw })}
                  </p>
                  {showModeToggle && (
                    <button
                      type="button"
                      onClick={() => handleSwitchMode("email")}
                      className="mt-1 inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                    >
                      <AtSign className="h-3 w-3" />
                      {t("workspace.typeahead.inviteByEmailInstead")}
                    </button>
                  )}
                </>
              ) : (
                // Lookup couldn't confirm (network/endpoint error) — never
                // dead-end; let the exact username be resolved on submit.
                <>
                  <p className="text-[11px] text-muted-foreground">
                    {t("workspace.typeahead.noScopedMatch")}
                  </p>
                  {multiSelect && (
                    <button
                      type="button"
                      onClick={() => multiSelect.onStageTyped()}
                      className="mt-1 inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                    >
                      {t("workspace.typeahead.addByExactUsername", { query: trimmedRaw })}
                    </button>
                  )}
                  {showModeToggle && (
                    <button
                      type="button"
                      onClick={() => handleSwitchMode("email")}
                      className="mt-1 inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                    >
                      <AtSign className="h-3 w-3" />
                      {t("workspace.typeahead.inviteByEmailInstead")}
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {canShowSettledEmptyState && !lastFetchOk && (
            <div className="px-3 py-2">
              <p className="text-[11px] text-muted-foreground">
                {t("workspace.typeahead.searchUnavailable")}
              </p>
              {multiSelect && (
                <button
                  type="button"
                  onClick={() => multiSelect.onStageTyped()}
                  className="mt-1 inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                >
                  {t("workspace.typeahead.addByExactUsername", { query: trimmedRaw })}
                </button>
              )}
            </div>
          )}

          {visibleRows.length > 0 && (
            <ul className="py-0.5">
              {visibleRows.map((u) => {
                if (multiSelect) {
                  // AQU-734: checkbox row. The whole row is one control acting as
                  // a checkbox (role+aria-checked) so its accessible name is the
                  // username and there's no nested-interactive nesting. Toggling
                  // keeps the dropdown open so several people accumulate.
                  const checked = multiSelect.stagedUsernames.has(
                    u.username.toLowerCase(),
                  )
                  return (
                    <li key={u.id}>
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => multiSelect.onToggleResult(u)}
                        title={personRowTitle(u)}
                        className={`flex w-full items-center gap-2 px-3 py-1.5 text-start text-sm hover:bg-muted ${
                          checked ? "bg-muted/60" : ""
                        }`}
                      >
                        <span
                          aria-hidden
                          className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                            checked
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-input"
                          }`}
                        >
                          {checked && <Check className="h-3 w-3" />}
                        </span>
                        <PersonRowLabel person={u} />
                      </button>
                    </li>
                  )
                }
                const isSelected =
                  value.resolved?.id === u.id && value.resolved?.username === u.username
                return (
                  <li key={u.id}>
                    <button
                      type="button"
                      onClick={() => handlePick(u)}
                      title={personRowTitle(u)}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-start text-sm hover:bg-muted ${
                        isSelected ? "bg-muted/60" : ""
                      }`}
                    >
                      <PersonRowLabel person={u} />
                      {isSelected && (
                        <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </button>
                  </li>
                )
              })}
              {isLoading && (
                <li className="flex items-center px-3 py-1 text-muted-foreground">
                  <Spinner className="size-3" />
                </li>
              )}
            </ul>
          )}
        </div>,
        document.body
      )}
    </div>
  )
}
