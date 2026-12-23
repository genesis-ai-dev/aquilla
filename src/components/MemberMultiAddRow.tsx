import { useState } from "react";
import { LaneAccessFields } from "@/components/LaneAccessFields";
import { NoLaneAccessConfirm } from "@/components/NoLaneAccessConfirm";
import { ROLE } from "@/lib/frontier/roles";
import {
  grantsNoLanes,
  initialLaneChoice,
  laneChoiceReady,
  needsLaneChoice,
  toMemberLaneAccess,
  type LaneAccessChoice,
  type MemberLaneAccess,
} from "@/lib/lanes/lane-access-choice";
import type { TargetLaneOption } from "@/hooks/useCurrentTargetLanes";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GrantScopeNotice } from "@/components/GrantScopeNotice";
import { RoleSelect } from "@/components/RoleSelect";
import {
  UsernameTypeahead,
  type RecipientValue,
  type TypeaheadPerson,
} from "@/components/UsernameTypeahead";
import { toast } from "@/components/ui/toast";
import { formatList } from "@/lib/i18n/format";
import { useI18n, type TFunction } from "@/lib/i18n/I18nProvider";
import {
  describeGrant,
  grantButtonLabel,
  type GrantScope,
} from "@/lib/access/grant-scope-sentence";

/**
 * AQU-734: per-person outcome of a batch add, mirrored from the server's
 * non-atomic `results`. `error` is a human-readable reason for a single failed
 * grant (already a member, unknown user, insufficient permission) — the row
 * names only the people who failed and keeps them staged for a retry.
 */
export interface MemberAddOutcome {
  username: string;
  ok: boolean;
  error?: string;
}

/** AQU-734: a person staged to be added. `id` is set when picked from search. */
interface StagedRecipient {
  username: string;
  id?: number;
}

export interface MemberAddRoleOption {
  level: number;
  name: string;
}

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

export interface MemberMultiAddRowProps {
  /** Roles offered in the picker — pass them already capped to the caller. */
  roleOptions: readonly MemberAddRoleOption[];
  /** Initial value of the role picker (local UI state only). */
  defaultRole: number;
  /**
   * AQU-734: grant the chosen role to a batch of people in ONE call. Returns a
   * per-person outcome in any order; the row drops the people who succeeded
   * and keeps the ones who failed staged, naming them. Implementations send a
   * single batch request (never a client-side fan-out).
   */
  onAdd: (
    usernames: string[],
    role: number,
    laneAccess?: MemberLaneAccess,
  ) => Promise<MemberAddOutcome[]>;
  /** User ids hidden from search results / suggestions (already members). */
  excludedUserIds?: readonly number[];
  /** Disable for org membership, where search should find any Aquilla user. */
  scopedUserSearch?: boolean;
  /**
   * Eligible-colleague rows offered before any search (see UsernameTypeahead).
   * AQU-2609: each row may carry a `secondary` identifier (an email the viewer
   * is already permitted to see) so similar usernames stay distinguishable.
   */
  suggestions?: readonly TypeaheadPerson[];
  /** Shown when `suggestions` is provided but empty and nothing is typed. */
  emptySuggestionsHint?: string;
  /** Fires as an Add attempt starts — lets the parent clear its own error UI. */
  onAddStart?: () => void;
  /**
   * Map a whole-batch failure (thrown, nothing landed) to the message shown
   * under the row. Return null to render nothing — for parents that surface
   * the failure themselves (e.g. the AQU-560 permission alert). Absent = a
   * generic retry message.
   */
  onBatchErrorMessage?: (e: unknown) => string | null;
  disabled?: boolean;
  /**
   * AQU-625: disables the row and shows this sentence. Used when the caller
   * cannot see the member list, so the search field must not stay usable.
   */
  disabledReason?: string;
  buttonSize?: "sm" | "default";
  /**
   * AQU-1030: when set, a live sentence above Add states who will join as
   * which role at this scope, the button echoes the scope, and a success
   * toast repeats the sentence for the people who landed.
   */
  grantScope?: GrantScope;
  /**
   * AQU-1808: current target lanes. When this list is non-empty and the
   * chosen role is below project lead, Add stays disabled until the sharer
   * picks every lane or names the ones this person may use.
   */
  targetLanes?: readonly TargetLaneOption[];
  /**
   * AQU-2576: the project being staffed. Passing it lets the typeahead resolve
   * an EMAIL to the matching account (server-gated to callers who can already
   * add members to that project) and shows the "enter their email instead"
   * hint. Omit on org/team surfaces, where no single project scopes the lookup.
   */
  lookupProjectId?: string | null;
}

/**
 * AQU-734: the staged multi-add row shared by every "add people" surface —
 * chips of staged people above a typeahead (checkbox rows), a role picker,
 * and a single batch Add. Extracted from MembersPanel so the per-project
 * members page and the Share modal render the exact same affordance.
 */
export function MemberMultiAddRow({
  roleOptions,
  defaultRole,
  onAdd,
  excludedUserIds = [],
  scopedUserSearch = true,
  suggestions,
  emptySuggestionsHint,
  onAddStart,
  onBatchErrorMessage,
  disabled = false,
  disabledReason,
  buttonSize = "default",
  grantScope,
  targetLanes = [],
  lookupProjectId,
}: MemberMultiAddRowProps) {
  const { t, locale } = useI18n();
  const searchDisabled = disabled || disabledReason != null;
  const searchDisabledReasonId = "member-search-disabled-reason";
  // Typeahead-mode-only here. Email-mode is for project-link invites
  // (handled in MultiProjectInviteDialog / SharePanel), not direct grants —
  // granting requires a real Frontier user id, which we don't have for an
  // unsigned-up email yet.
  const [recipient, setRecipient] = useState<RecipientValue>({
    mode: "username",
    raw: "",
  });
  // AQU-734: people staged to be granted the role in a single batch Add. The
  // search box (`recipient`) only holds the current query; picking checkboxes
  // or pressing Enter accumulates people here so they survive new searches.
  const [staged, setStaged] = useState<StagedRecipient[]>([]);
  const [role, setRole] = useState(defaultRole);
  // Null until the sharer answers. AQU-2358: a one-lane project behaves as if
  // its lane were already checked, so `laneChoice` is the answer DERIVED from
  // that default — the lanes arrive from a fetch, so seeding the state in an
  // effect would mean a cascading render. Any answer the sharer makes,
  // including emptying the selection, is non-null and overrides the default.
  const [pickedLanes, setPickedLanes] = useState<LaneAccessChoice | null>(null);
  const laneChoice = pickedLanes ?? initialLaneChoice(targetLanes, role);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  // AQU-2358: true while the no-lane warning is open.
  const [confirmNoLanes, setConfirmNoLanes] = useState(false);

  function stageOne(person: StagedRecipient) {
    setStaged((prev) =>
      prev.some((s) => sameName(s.username, person.username)) ? prev : [...prev, person],
    );
  }

  function toggleStaged(person: StagedRecipient) {
    setStaged((prev) =>
      prev.some((s) => sameName(s.username, person.username))
        ? prev.filter((s) => !sameName(s.username, person.username))
        : [...prev, person],
    );
    setAddError(null);
  }

  function removeStaged(username: string) {
    setStaged((prev) => prev.filter((s) => !sameName(s.username, username)));
    setAddError(null);
  }

  function stageTyped() {
    const name = recipient.raw.trim();
    if (!name) return;
    stageOne({ username: name });
    setRecipient({ mode: "username", raw: "" });
    setAddError(null);
  }

  /**
   * The people a press of Add will grant. When chips are staged, the input is a
   * search filter and its leftover text is ignored — what you see staged is
   * what gets added. Only with no chips is the typed text treated as a
   * free-typed username, so a single typed name still adds without an explicit
   * Enter (matching the pre-multi-select behavior). To add a free-typed name
   * alongside checked people, press Enter to stage it as a chip first.
   */
  function effectiveStaged(): StagedRecipient[] {
    if (staged.length > 0) return staged;
    const name = recipient.raw.trim();
    return name ? [{ username: name }] : [];
  }

  /**
   * AQU-2358: `confirmedNoLanes` is set only by the warning dialog's "Add
   * without lanes". Without it, a choice that grants no lane opens the warning
   * instead of adding.
   */
  async function handleAdd(confirmedNoLanes = false) {
    const toAdd = effectiveStaged();
    if (toAdd.length === 0) return;
    const submittedRole = role;
    const askingLanes = needsLaneChoice(submittedRole, targetLanes.length);
    if (askingLanes && !laneChoiceReady(laneChoice, submittedRole, targetLanes.length)) {
      setAddError(t("projectSettings.share.laneChoiceRequired"));
      return;
    }
    if (!confirmedNoLanes && grantsNoLanes(laneChoice, submittedRole, targetLanes.length)) {
      setAddError(null);
      setConfirmNoLanes(true);
      return;
    }
    const laneAccess = askingLanes && laneChoice ? toMemberLaneAccess(laneChoice) : undefined;
    setAdding(true);
    setAddError(null);
    onAddStart?.();
    let results: MemberAddOutcome[];
    try {
      results = await onAdd(
        toAdd.map((s) => s.username),
        submittedRole,
        laneAccess,
      );
    } catch (e) {
      setAdding(false);
      setAddError(
        onBatchErrorMessage
          ? onBatchErrorMessage(e)
          : t("org.memberAdd.failed"),
      );
      return;
    }
    setAdding(false);
    const succeeded = new Set(
      results.filter((r) => r.ok).map((r) => r.username.toLowerCase()),
    );
    const failures = results.filter((r) => !r.ok);
    // Keep only the people who failed staged so they can be corrected/retried;
    // drop everyone who landed. Also clear the leftover search text.
    const landed = toAdd.filter((s) => succeeded.has(s.username.toLowerCase()));
    setStaged(toAdd.filter((s) => !succeeded.has(s.username.toLowerCase())));
    setRecipient({ mode: "username", raw: "" });
    if (grantScope && landed.length > 0) {
      toast.add({
        type: "success",
        title: describeGrant(t, {
          names: landed.map((s) => s.username),
          roleLevel: submittedRole,
          scope: liveGrantScope(grantScope, targetLanes, submittedRole, laneChoice),
          locale,
        }).sentence,
      });
    }
    if (failures.length > 0) {
      setAddError(formatFailures(t, locale, failures));
    } else {
      setRole(defaultRole);
    }
  }

  const stagedUsernames = new Set(staged.map((s) => s.username.toLowerCase()));
  const canAdd = staged.length > 0 || recipient.raw.trim().length > 0;
  const shownScope = grantScope
    ? liveGrantScope(grantScope, targetLanes, role, laneChoice)
    : undefined;
  const lanesChosen = laneChoiceReady(laneChoice, role, targetLanes.length);
  const grantCopy = shownScope
    ? describeGrant(t, {
        names: effectiveStaged().map((s) => s.username),
        roleLevel: role,
        scope: shownScope,
        locale,
      })
    : null;

  return (
    <div className="space-y-2">
      {staged.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={t("org.memberMultiAddRow.peopleToAddAriaLabel")}>
          {staged.map((s) => (
            <li key={s.username}>
              <span className="inline-flex items-center gap-1 rounded-full border bg-muted/40 py-0.5 ps-2.5 pe-1 text-xs">
                <span className="max-w-[12rem] truncate">{s.username}</span>
                <button
                  type="button"
                  aria-label={t("org.teamDetail.removeAriaLabel", { name: s.username })}
                  onClick={() => removeStaged(s.username)}
                  disabled={adding || searchDisabled}
                  className="flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {grantCopy && <GrantScopeNotice sentence={grantCopy.sentence} />}
      {disabledReason && (
        <p id={searchDisabledReasonId} className="text-xs text-muted-foreground">
          {disabledReason}
        </p>
      )}
      {/* A wrapping row, not a fixed grid: the button's label carries the scope
          ("Add — <lane> language lane only") and can outgrow the row. The
          username field keeps a usable width and the button drops to its own
          line, where the lopsided grow factors let it fill that line while
          staying label-sized when it does share the row. */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-start">
        <div className="min-w-0 sm:flex-[999_1_10rem]">
          <UsernameTypeahead
            value={recipient}
            onChange={setRecipient}
            disabled={adding || searchDisabled}
            describedBy={disabledReason ? searchDisabledReasonId : undefined}
            showModeToggle={false}
            placeholder={{ username: "Aquilla username" }}
            excludedUserIds={excludedUserIds}
            scopedSearch={scopedUserSearch}
            suggestions={suggestions}
            emptySuggestionsHint={emptySuggestionsHint}
            lookupProjectId={lookupProjectId}
            multiSelect={{
              stagedUsernames,
              onToggleResult: (u) => toggleStaged({ username: u.username, id: u.id }),
              onStageTyped: stageTyped,
            }}
          />
        </div>
        <RoleSelect
          options={roleOptions}
          value={role}
          onValueChange={setRole}
          disabled={adding || searchDisabled}
          aria-label={t("common.roleLabel")}
        />
        <Button
          size={buttonSize}
          className="h-auto min-h-8 max-w-full py-1 whitespace-normal sm:flex-[1_1_auto]"
          onClick={() => void handleAdd()}
          disabled={adding || searchDisabled || !canAdd || !lanesChosen}
        >
          {adding ? t("common.adding") : grantCopy ? grantButtonLabel(t, t("common.add"), grantCopy.scopeEcho) : t("common.add")}
        </Button>
      </div>
      {needsLaneChoice(role, targetLanes.length) && (
        <LaneAccessFields
          lanes={targetLanes}
          value={laneChoice}
          onChange={setPickedLanes}
          disabled={adding || searchDisabled}
        />
      )}
      {role >= ROLE.MAINTAINER && targetLanes.length > 0 && (
        <p className="text-[10px] text-muted-foreground">{t("projectSettings.share.laneChoiceLeadNote")}</p>
      )}
      {addError && <p className="text-xs text-destructive">{addError}</p>}
      <NoLaneAccessConfirm
        open={confirmNoLanes}
        kind="add"
        onBack={() => setConfirmNoLanes(false)}
        onProceed={() => {
          setConfirmNoLanes(false);
          void handleAdd(true);
        }}
      />
    </div>
  );
}

/**
 * AQU-734: turn the failed entries of a batch add into a single honest
 * message that names each person who didn't land and why — so a partial
 * success ("2 of 3 added") never reads as an all-or-nothing failure.
 */
function liveGrantScope(
  scope: GrantScope,
  lanes: readonly TargetLaneOption[],
  role: number,
  choice: LaneAccessChoice | null,
): GrantScope {
  if (scope.kind !== "project" || !needsLaneChoice(role, lanes.length)) return scope;
  if (!choice) return { ...scope, lanes: "unknown" };
  if (choice.kind === "all") return { ...scope, lanes: "all" };
  // AQU-2358: an empty selection is "no lanes", not an unresolved label list.
  if (choice.laneIds.length === 0) return { ...scope, lanes: "none" };
  const labels = lanes.filter((lane) => choice.laneIds.includes(lane.id)).map((lane) => lane.label);
  return { ...scope, lanes: labels };
}

function formatFailures(t: TFunction, locale: string, failures: MemberAddOutcome[]): string {
  const parts = failures.map((f) =>
    f.error ? `${f.username} (${f.error})` : f.username,
  );
  return t("org.memberAdd.failedPeople", {
    count: failures.length,
    people: formatList(parts, locale),
  });
}
