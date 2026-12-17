import { getExpiredSessionJwt, onSessionExpired } from "@/lib/errors/session-expired-signal"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox"
import { AlertTriangle, Building2, Check, Home, Laptop, Pin, PinOff, Plus, SearchIcon } from "lucide-react"
import { useActiveOrg, type GuestOrg } from "@/context/OrgContext"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { usePlatformAdmin } from "@/hooks/usePlatformAdmin"
import { useOrgSwitcherCatalog } from "@/hooks/useOrgSwitcherCatalog"
import { Spinner } from "@/components/ui/spinner"
import { LoadingCursor } from "@/components/ui/loading-cursor"
import { isOrgScopedRoute } from "./org-route-scope"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import { THIS_COMPUTER_PATH, isThisComputerRoute } from "@/components/this-computer/routes"
import { OrgCreateDialog } from "./OrgCreateDialog"
import { InitialsAvatar } from "@/components/InitialsAvatar"
import { RoleLabel } from "@/components/RoleLabel"
import { Badge } from "@/components/ui/badge"
import { isProjectNew, readProjectOpenedAt } from "@/lib/frontier/opened-shared-store"
import type { OrgSummary } from "@/lib/frontier/orgs"
import { orgImageSrc } from "@/lib/frontier/org-image-src"
import {
  ALL_ORGS_PARAM,
  orgHomePath,
  orgProjectsPath,
  parseOrgPath,
  swapOrgInPath,
} from "@/lib/navigation/org-paths"
import { cn } from "@/lib/utils"
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxSeparator,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { useI18n } from "@/lib/i18n/I18nProvider"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { toggleOrgPin, usePinnedOrgIds } from "@/lib/store/pinned-orgs"

// Trailing check is in-flow only on the selected row — do not reserve `pr-8`
// on every option (that left a blank gap beside unselected role labels).
const ORG_ITEM_CLASS =
  "grid w-full grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-x-2 px-2 py-1.5"

/** Muted meta (role / "All projects") — `!` beats item `data-highlighted:**:text-accent-foreground`. */
const ORG_META_CLASS = "text-xs text-muted-foreground!"

type OrgSwitcherItem =
  | { kind: "all"; key: "all"; label: string }
  /** Desktop only: the workspace of folders and Paratext projects on this device. */
  | { kind: "local"; key: "local"; label: string }
  | {
      kind: "member"
      key: `member:${number}`
      id: number
      label: string
      roleName: string
      /** Cross-tenant visibility via ADMIN_EMAILS — not a ladder role. */
      viaPlatformAdmin?: boolean
      personal?: boolean
      /** q307: the org's own image (OrgSummary.imageUrl). */
      imageUrl?: string | null
    }
  | {
      kind: "guest"
      key: `guest:${number}`
      id: number
      label: string
      /** AQU-1489: holds a grant the caller has never opened since it landed. */
      isNew?: boolean
    }

/**
 * AQU-2886: which rows a person may pin. "All organizations", "This computer"
 * and the personal workspace hold fixed places of their own, and a platform
 * operator's tenancy rows are the whole tenancy rather than the caller's own
 * organizations — none of them are pinnable, so none offers the menu item.
 */
type PinnableItem = Extract<OrgSwitcherItem, { kind: "member" | "guest" }>

function isPinnableItem(item: OrgSwitcherItem): item is PinnableItem {
  if (item.kind === "member") return !item.personal && !item.viaPlatformAdmin
  return item.kind === "guest"
}

/**
 * AQU-2886: marks a row's pin control. Base UI's popup hands focus back to the
 * search box whenever anything inside the list takes it — right for an option,
 * which is only ever highlighted, and wrong for a real button: Tab landed on
 * the first pin control and was sent straight back, so no pin was reachable by
 * keyboard and neither was "Create" below the list. The popup reads this mark
 * to leave a pin control the focus it was given.
 */
const PIN_CONTROL_SLOT = "org-pin-toggle"

function isPinControl(target: EventTarget): boolean {
  return target instanceof HTMLElement && target.dataset.slot === PIN_CONTROL_SLOT
}

/** Where `item` sits in the pinned section, or `null` when it is not pinned. */
function pinRankOf(item: OrgSwitcherItem, pinnedIds: readonly number[]): number | null {
  if (!isPinnableItem(item)) return null
  const rank = pinnedIds.indexOf(item.id)
  return rank === -1 ? null : rank
}

function matchRank(label: string, query: string) {
  const name = label.toLowerCase()
  if (name === query) return 0
  if (name.startsWith(query)) return 1
  return 2
}

function byName(a: { name: string | null }, b: { name: string | null }) {
  return (a.name ?? "").localeCompare(b.name ?? "")
}

/** The caller's personal workspace first, then alphabetical. */
function personalFirstByName(a: OrgSummary, b: OrgSummary) {
  if (Boolean(a.personal) !== Boolean(b.personal)) return a.personal ? -1 : 1
  return byName(a, b)
}

// AQU-1113: an unnamed org falls back to the same translated noun the
// breadcrumb, members page and projects page already use ("Organization") —
// not a hardcoded English "Workspace". The personal org keeps its own *name*
// ("<username>'s workspace", minted server-side); this is only the type noun
// shown when an org has no name at all.
function memberItem(org: OrgSummary, fallbackName: string): OrgSwitcherItem {
  return {
    kind: "member",
    key: `member:${org.id}`,
    id: org.id,
    label: org.name ?? fallbackName,
    roleName: org.role.name,
    viaPlatformAdmin: org.viaPlatformAdmin,
    personal: org.personal,
    imageUrl: org.imageUrl ?? null,
  }
}

function guestItem(org: GuestOrg, isNew = false): OrgSwitcherItem {
  return {
    kind: "guest",
    key: `guest:${org.id}`,
    id: org.id,
    label: org.name ?? `Org #${org.id}`,
    isNew,
  }
}

function OrgMark({
  name,
  allOrgs = false,
  create = false,
  personal = false,
  local = false,
  imageUrl,
}: {
  name: string
  allOrgs?: boolean
  create?: boolean
  personal?: boolean
  local?: boolean
  /** q307: an org's own image; it replaces the initials (or the personal
   *  workspace's house) once it loads. */
  imageUrl?: string | null
}) {
  const imageSrc = orgImageSrc(imageUrl)
  if (create) {
    return (
      <InitialsAvatar
        name={name}
        size="xs"
        shape="square"
        menuSafe
        menuSafeColor="var(--muted-foreground)"
        fallbackClassName="bg-muted"
      >
        <Plus className="size-3 text-muted-foreground!" aria-hidden />
      </InitialsAvatar>
    )
  }
  if (allOrgs) {
    return (
      <InitialsAvatar
        name={name}
        size="xs"
        shape="square"
        menuSafe
        menuSafeColor="#000"
        fallbackClassName="bg-primary"
      >
        {/* color on the SVG itself — item `data-highlighted:**:text-accent-foreground`
            paints descendants light; parent color alone cannot beat that. */}
        <Building2 className="size-3 text-black!" color="#000" aria-hidden />
      </InitialsAvatar>
    )
  }
  if (personal) {
    return (
      <InitialsAvatar
        name={name}
        size="xs"
        shape="square"
        menuSafe
        menuSafeColor="var(--muted-foreground)"
        fallbackClassName="bg-muted"
        imageSrc={imageSrc}
      >
        <Home className="size-3 text-muted-foreground!" aria-hidden />
      </InitialsAvatar>
    )
  }
  if (local) {
    return (
      <InitialsAvatar
        name={name}
        size="xs"
        shape="square"
        menuSafe
        menuSafeColor="var(--muted-foreground)"
        fallbackClassName="bg-muted"
      >
        <Laptop className="size-3 text-muted-foreground!" aria-hidden />
      </InitialsAvatar>
    )
  }
  return (
    <InitialsAvatar name={name} size="xs" shape="square" menuSafe imageSrc={imageSrc} />
  )
}

function OrgSwitcherList({
  searching,
  guestSelected,
  localSelected,
  isAllOrgs,
  activeOrgId,
  selectedGuestOrgId,
  directoryError,
  onRetryDirectory,
  hasMore,
  loadingMore,
  onLoadMore,
  pinnedOrgIds,
  canPin,
  onTogglePin,
  highlightedKey,
  onReturnToSearch,
}: {
  searching: boolean
  guestSelected: boolean
  localSelected: boolean
  isAllOrgs: boolean
  activeOrgId: number | null
  selectedGuestOrgId: number | null
  directoryError: string | null
  onRetryDirectory: () => void
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  /** AQU-2886: pinned org ids, oldest pin first. */
  pinnedOrgIds: readonly number[]
  /** Pins are per account, so a caller with no username cannot hold any. */
  canPin: boolean
  onTogglePin: (orgId: number) => void
  /** The row the arrow keys are on, which decides whose pin control Tab reaches. */
  highlightedKey: OrgSwitcherItem["key"] | null
  /** Arrow keys walk the list from the search box, so a pin control hands them back. */
  onReturnToSearch: () => void
}) {
  const { t } = useI18n()
  const filtered = ComboboxPrimitive.useFilteredItems<OrgSwitcherItem>()
  // AQU-2886: the pin controls share one tab stop, so Tab from the search box
  // reaches a pin and the next Tab still reaches "Create" however many
  // organizations are listed. The stop is the control that holds focus, else
  // the highlighted row's (arrow to a row, Tab to its pin), else the first one
  // drawn — `filtered` is in draw order.
  const [focusedPinOrgId, setFocusedPinOrgId] = useState<number | null>(null)
  const pinControls = canPin ? filtered.filter(isPinnableItem) : []
  const pinTabStopOrgId = (
    pinControls.find((item) => item.id === focusedPinOrgId) ??
    pinControls.find((item) => item.key === highlightedKey) ??
    pinControls[0]
  )?.id
  // Pinning moves the row into another section, which takes its focused
  // control out of the page and leaves focus on nothing. Put it back on the
  // same organization's control, where the next Enter undoes the pin.
  useLayoutEffect(() => {
    if (focusedPinOrgId == null) return
    const control = document.querySelector<HTMLElement>(
      `[data-slot="${PIN_CONTROL_SLOT}"][data-org-id="${focusedPinOrgId}"]`,
    )
    if (control && document.activeElement !== control) control.focus()
  }, [focusedPinOrgId, pinnedOrgIds])
  // The tenancy (a platform operator's catalog) arrives late and a page at a
  // time, so it goes last: nothing the caller already sees sits below it.
  // A search draws one ranked list, so it is not split.
  const isTenancy = (item: OrgSwitcherItem): item is Extract<OrgSwitcherItem, { kind: "member" }> =>
    item.kind === "member" && Boolean(item.viaPlatformAdmin)
  // AQU-2886: the pinned section, taken out of `filtered` so it keeps that
  // array's order — which is pin order, the order `items` draws them in. A
  // search draws one ranked list (`visibleItems` already sorts the pinned
  // matches to the front of it), so it is not split either.
  const isPinnedRow = (item: OrgSwitcherItem) =>
    !searching && pinRankOf(item, pinnedOrgIds) !== null
  const pinned = searching ? [] : filtered.filter(isPinnedRow)
  // Annotated: the guard's negation would otherwise narrow every member away.
  const members: OrgSwitcherItem[] = searching
    ? filtered
    : filtered.filter((item) => item.kind !== "guest" && !isTenancy(item) && !isPinnedRow(item))
  const guests = searching
    ? []
    : filtered.filter((item) => item.kind === "guest" && !isPinnedRow(item))
  const tenancy = searching ? [] : filtered.filter(isTenancy)

  // "All organizations", "This computer" and the personal workspace keep their
  // places above the pinned section; the rest of the memberships fall below it.
  // With nothing pinned the list is one group again, exactly as before.
  const aboveFixed = pinned.length === 0 ? members : members.filter((item) => !isPinnableItem(item))
  const belowPinned = pinned.length === 0 ? [] : members.filter(isPinnableItem)
  const hasOrgRows = members.length > 0 || pinned.length > 0

  const renderOption = (item: OrgSwitcherItem) => (
    <OrgSwitcherOption
      key={item.key}
      item={item}
      selected={
        item.kind === "guest" ? selectedGuestOrgId === item.id : item.kind === "all"
          ? !guestSelected && isAllOrgs
          : item.kind === "local"
            ? localSelected
            : !guestSelected && !localSelected && activeOrgId === item.id
      }
      pinned={pinRankOf(item, pinnedOrgIds) !== null}
      pinnable={canPin && isPinnableItem(item)}
      onTogglePin={onTogglePin}
      pinTabStop={isPinnableItem(item) && item.id === pinTabStopOrgId}
      onPinFocusChange={setFocusedPinOrgId}
      onReturnToSearch={onReturnToSearch}
    />
  )

  return (
    <>
      {aboveFixed.length > 0 && (
        <ComboboxGroup aria-label={t("org.orgHome.organizations")}>
          {aboveFixed.map(renderOption)}
        </ComboboxGroup>
      )}
      {/* AQU-2886: the pins, in the order they were made, with a divider
          between them and the alphabetical list they came out of. */}
      {pinned.length > 0 && (
        <>
          {aboveFixed.length > 0 && (
            <ComboboxSeparator className="mx-0 my-1" data-testid="pinned-orgs-separator" />
          )}
          <ComboboxGroup aria-label={t("org.switcher.pinnedGroupLabel")} data-testid="pinned-orgs">
            {pinned.map(renderOption)}
          </ComboboxGroup>
        </>
      )}
      {belowPinned.length > 0 && (
        <>
          {pinned.length > 0 && (
            <ComboboxSeparator className="mx-0 my-1" data-testid="unpinned-orgs-separator" />
          )}
          <ComboboxGroup aria-label={t("org.orgHome.organizations")}>
            {belowPinned.map(renderOption)}
          </ComboboxGroup>
        </>
      )}
      {/* AQU-883: the guest section is populated from the project
          directory. When that fetch failed we don't know whether the
          caller has guest orgs, so say so and offer a retry rather
          than rendering the section as legitimately empty. A plain
          button (not a ComboboxItem) keeps the menu open so the
          recovered orgs appear in place. */}
      {directoryError ? (
        <>
          {hasOrgRows && (
            <ComboboxSeparator className="mx-0 my-1" />
          )}
          <div
            role="presentation"
            data-testid="guest-orgs-error"
            className="px-2 py-2"
          >
            <div className="flex items-center gap-2 text-sm">
              <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {t("org.switcher.couldNotLoadSharedOrganizations")}
              </span>
              <button
                type="button"
                aria-label={t("org.switcher.retrySharedOrganizationsAriaLabel")}
                className="shrink-0 text-xs font-medium underline"
                onPointerDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation()
                  onRetryDirectory()
                }}
              >
                {t("common.retry")}
              </button>
            </div>
          </div>
        </>
      ) : null}
      {guests.length > 0 && (
        <>
          {(hasOrgRows || directoryError) && (
            <ComboboxSeparator
              className="mx-0 my-1"
              data-testid="guest-orgs-separator"
            />
          )}
          <ComboboxGroup aria-label={t("org.switcher.guestOrganizationsGroupLabel")} data-testid="guest-orgs">
            {guests.map(renderOption)}
          </ComboboxGroup>
        </>
      )}
      {tenancy.length > 0 && (
        <>
          {(hasOrgRows || guests.length > 0 || directoryError) && (
            <ComboboxSeparator className="mx-0 my-1" data-testid="tenancy-orgs-separator" />
          )}
          <ComboboxGroup aria-label={t("org.orgSidebar.admin")} data-testid="tenancy-orgs">
            {tenancy.map(renderOption)}
          </ComboboxGroup>
        </>
      )}
      {(hasMore || loadingMore) && (
        <LoadMoreSentinel
          disabled={!hasMore || loadingMore}
          loading={loadingMore}
          onVisible={onLoadMore}
        />
      )}
    </>
  )
}

function LoadMoreSentinel({
  disabled,
  loading,
  onVisible,
}: {
  disabled: boolean
  loading: boolean
  onVisible: () => void
}) {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (disabled) return
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onVisible()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [disabled, onVisible])

  return (
    <div
      ref={ref}
      role="status"
      data-testid="org-switcher-load-more"
      className="flex items-center justify-center gap-2 px-2 py-2 text-xs text-muted-foreground"
    >
      {loading ? (
        <>
          <Spinner />
          {t("common.loading")}
        </>
      ) : (
        <span className="sr-only">{t("common.loading")}</span>
      )}
    </div>
  )
}

function OrgSwitcherOption({
  item,
  selected,
  pinned = false,
  pinnable = false,
  onTogglePin,
  pinTabStop = false,
  onPinFocusChange,
  onReturnToSearch,
}: {
  item: OrgSwitcherItem
  selected: boolean
  /** AQU-2886: this row currently sits in the pinned section. */
  pinned?: boolean
  /** The row may be pinned/unpinned — fixed rows and tenancy rows may not. */
  pinnable?: boolean
  onTogglePin?: (orgId: number) => void
  /** This row's pin control is the one Tab reaches (see `OrgSwitcherList`). */
  pinTabStop?: boolean
  /** The org whose pin control took focus, or `null` when it gave focus up. */
  onPinFocusChange?: (orgId: number | null) => void
  onReturnToSearch?: () => void
}) {
  const { t } = useI18n()
  const orgId = isPinnableItem(item) ? item.id : null
  const togglePin = () => {
    if (orgId != null) onTogglePin?.(orgId)
  }
  const itemProps = {
    value: item,
    // Role + check share the trailing column; omit the absolute ItemIndicator
    // so unselected rows are not padded for an empty check slot.
    showIndicator: false,
    className: cn(
      ORG_ITEM_CLASS,
      // AQU-2886: names the row for the pin control's hover reveal.
      "group/org-row",
      item.kind === "all" && "data-highlighted:[&_[data-slot=avatar]_svg]:text-black!",
    ),
    "aria-selected": selected,
  }
  const body = (
    <>
      <OrgMark
        name={item.label}
        allOrgs={item.kind === "all"}
        personal={item.kind === "member" && item.personal}
        local={item.kind === "local"}
        imageUrl={item.kind === "member" ? item.imageUrl : null}
      />
      <span className="truncate">{item.label}</span>
      <span className="flex shrink-0 items-center gap-1.5">
        {/* AQU-2886: right-click is invisible on a touch device and to a
            keyboard user, so the same pin/unpin is a real control on the row —
            revealed on hover/focus, and always shown on a pinned row. The
            press must not reach the option, or picking the pin would switch
            organizations; `preventDefault` on pointerdown also keeps the menu
            open (same reason as the guest-orgs retry button above). Only one
            row's control is in the tab order at a time (`pinTabStop`). */}
        {pinnable && orgId != null && (
          <button
            type="button"
            data-slot={PIN_CONTROL_SLOT}
            data-org-id={orgId}
            data-testid={`org-pin-toggle-${orgId}`}
            tabIndex={pinTabStop ? 0 : -1}
            onFocus={() => onPinFocusChange?.(orgId)}
            onBlur={() => onPinFocusChange?.(null)}
            aria-pressed={pinned}
            aria-label={
              pinned
                ? t("org.switcher.unpinAriaLabel", { org: item.label })
                : t("org.switcher.pinAriaLabel", { org: item.label })
            }
            className={cn(
              "shrink-0 rounded-sm p-0.5 text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-[1.5px] focus-visible:ring-ring",
              pinned
                ? "opacity-100"
                : "opacity-0 group-hover/org-row:opacity-100 focus-visible:opacity-100",
            )}
            onPointerDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation()
              togglePin()
            }}
            onKeyDown={(e) => {
              // Enter/Space belong to the button; the combobox would otherwise
              // also read them as "select the highlighted organization".
              if (e.key === "Enter" || e.key === " ") e.stopPropagation()
              // The arrow keys still walk the rows, which is done from the
              // search box: go back there and let the press carry on.
              else if (e.key === "ArrowDown" || e.key === "ArrowUp") onReturnToSearch?.()
            }}
          >
            {pinned ? (
              <PinOff className="size-3.5" aria-hidden />
            ) : (
              <Pin className="size-3.5" aria-hidden />
            )}
          </button>
        )}
        {/* AQU-1489: a grant that landed since the caller last opened it. The
            row itself still lives on `/orgs/all` (AQU-417); this is the signal
            that sends them there without having to sign out first. */}
        {item.kind === "guest" && item.isNew && (
          <Badge className="shrink-0" data-testid="new-shared-org-badge">
            {t("org.guestOrgHome.newBadge")}
          </Badge>
        )}
        {item.kind === "all" ? (
          <span className={ORG_META_CLASS}>{t("org.switcher.allProjects")}</span>
        ) : item.kind === "local" ? (
          <span className={ORG_META_CLASS}>{t("paratextBridge.thisComputer.switcherMeta")}</span>
        ) : item.kind === "member" && item.personal ? (
          <span className={ORG_META_CLASS}>{t("org.switcher.personalWorkspace")}</span>
        ) : item.kind === "member" && (item.viaPlatformAdmin || item.roleName === "admin") ? (
          <span className={ORG_META_CLASS}>{t("org.orgSidebar.admin")}</span>
        ) : item.kind === "member" ? (
          <RoleLabel name={item.roleName} plain className={ORG_META_CLASS} />
        ) : (
          <span className={ORG_META_CLASS}>{t("org.switcher.guestRole")}</span>
        )}
        {selected && (
          <Check className="size-4 shrink-0" aria-hidden />
        )}
      </span>
    </>
  )

  if (!pinnable || orgId == null) {
    return <ComboboxItem {...itemProps}>{body}</ComboboxItem>
  }

  // AQU-2886: the row is its own context-menu trigger, so a right-click offers
  // Pin/Unpin instead of the browser's own menu. Nesting a menu inside this
  // popup is the pattern the notifications inbox already ships.
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<ComboboxItem {...itemProps} />}>{body}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-40">
        <ContextMenuItem onClick={togglePin}>
          {pinned ? <PinOff /> : <Pin />}
          {pinned ? t("org.switcher.unpin") : t("org.switcher.pinToTop")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function OrgSwitcher() {
  const rejectedJwt = useSyncExternalStore(onSessionExpired, getExpiredSessionJwt)
  const { t } = useI18n()
  const {
    orgs,
    activeOrg,
    activeOrgId,
    activeGuestOrg,
    isAllOrgs,
    guestOrgs,
    isLoading: orgsLoading,
    accessibleProjectsLoading,
    setActiveOrg,
    setAllOrgs,
    refresh,
    error,
    retryOrgLoad,
    accessibleProjects,
    accessibleProjectsError,
    refreshAccessibleProjects,
    lookedUpOrg,
  } = useActiveOrg()
  const { session } = useFrontierSession()
  const jwt = session?.jwt ?? null
  const username = session?.username ?? null
  // AQU-2886: the organizations this account keeps at the top, oldest pin
  // first. Stored per account on this device (see `lib/store/pinned-orgs`).
  const pinnedOrgIds = usePinnedOrgIds(username)
  const { isAdmin: isPlatformAdmin, loading: platformAdminLoading } = usePlatformAdmin()
  const location = useLocation()
  const navigate = useNavigate()

  const [open, setOpen] = useState(false)
  const [inputValue, setInputValue] = useState("")
  const [createDialogOpen, setCreateDialogOpen] = useState(false)
  // AQU-2886: the row the arrow keys are on — its pin control is the one Tab
  // reaches from the search box.
  const [highlightedKey, setHighlightedKey] = useState<OrgSwitcherItem["key"] | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const catalogEnabled = open && isPlatformAdmin && !platformAdminLoading
  const catalog = useOrgSwitcherCatalog({
    jwt,
    open,
    enabled: catalogEnabled,
    query: inputValue,
  })

  // AQU-759: keep both member and guest lists alphabetical regardless of the
  // order the backend returned them in (Joel: "Keep it alphabetical"). The
  // caller's personal workspace is pinned above the alphabetical members.
  //
  // A platform operator's menu also lists the whole tenancy, a page at a time.
  // Those rows go after the caller's own organizations, and the memberships
  // stay on screen until the first page arrives: the menu opens showing what
  // it already knows, and every later page only adds rows below. Sorting the
  // two together emptied the menu on open and reshuffled it as pages landed.
  const sortedOrgs = useMemo(() => {
    // An empty catalog is either not here yet or a search with no match; the
    // memberships (filtered by the same query below) are right in both cases.
    if (!catalogEnabled || catalog.orgs.length === 0) return [...orgs].sort(personalFirstByName)
    const own = catalog.orgs.filter((org) => !org.viaPlatformAdmin).sort(personalFirstByName)
    const tenancy = catalog.orgs.filter((org) => org.viaPlatformAdmin).sort(byName)
    return [...own, ...tenancy]
  }, [catalogEnabled, catalog.orgs, orgs])
  const sortedGuestOrgs = useMemo(() => [...guestOrgs].sort(byName), [guestOrgs])

  // AQU-790: a guest org now uses the same path convention as an owned org
  // (`/orgs/<id>`). It still isn't a membership, so it never becomes `activeOrg`
  // (that would misrepresent the caller's role — AQU-473/AQU-624); instead the
  // context derives `activeGuestOrg` from the active id, which survives
  // reload/back-forward and drives the checkmark + trigger label below.
  const selectedGuest = activeGuestOrg
  const selectedGuestOrgId = activeGuestOrg?.id ?? null
  const guestSelected = selectedGuest != null

  const onAllOrgsPath = parseOrgPath(location.pathname)?.orgKey === ALL_ORGS_PARAM
  // The desktop app's "This computer" workspace is a destination, not an org:
  // it is selected by route alone and never becomes `activeOrg`.
  const showLocal = isTauriRuntime()
  const onLocalRoute = showLocal && isThisComputerRoute(location.pathname)
  // All organizations is the home for foreign-org grants as well as 2+
  // memberships, so offer it whenever there's something to aggregate beyond
  // a single member org.
  const showAllOrgs = orgs.length > 1 || guestOrgs.length > 0
  const viewingAllOrgs = !guestSelected && !onLocalRoute && (isAllOrgs || onAllOrgsPath)
  const title = onLocalRoute
    ? t("paratextBridge.thisComputer.title")
    : guestSelected
    ? selectedGuest.name ?? `Org #${selectedGuest.id}`
    : viewingAllOrgs
      ? t("org.breadcrumb.allOrganizations")
      : activeOrg?.name ?? t("org.breadcrumb.organizationFallback")

  // AQU-1489: which guest orgs hold a project granted to the caller since they
  // last opened it. A direct grant in an org the caller does not belong to is
  // listed on `/orgs/all` and nowhere else (AQU-417), so someone scoped to a
  // concrete org saw nothing change when they were added to one — signing out
  // and back in was the only thing that surfaced it, because that resets the
  // resume org to `all`. The switcher is on every org surface, so this is where
  // the grant announces itself after a single refresh.
  const newSharedOrgIds = useMemo(() => {
    const ids = new Set<number>()
    if (!username) return ids
    const memberOrgIds = new Set(orgs.map((org) => org.id))
    for (const project of accessibleProjects) {
      if (project.orgId == null || memberOrgIds.has(project.orgId)) continue
      if (isProjectNew(project.grantedAt, readProjectOpenedAt(username, project.id))) {
        ids.add(project.orgId)
      }
    }
    return ids
  }, [accessibleProjects, orgs, username])

  const items = useMemo<OrgSwitcherItem[]>(() => {
    const next: OrgSwitcherItem[] = []
    if (showAllOrgs) next.push({ kind: "all", key: "all", label: t("org.breadcrumb.allOrganizations") })
    if (showLocal) next.push({ kind: "local", key: "local", label: t("paratextBridge.thisComputer.title") })
    const seen = new Set<number>()
    const guestIds = new Set(sortedGuestOrgs.map((org) => org.id))
    for (const org of sortedOrgs) {
      if (guestIds.has(org.id)) continue
      seen.add(org.id)
      next.push(memberItem(org, t("org.breadcrumb.organizationFallback")))
    }
    // Keep the selected catalog org in `items` while a search page omits it
    // (Base UI needs the value in the known set to keep the trigger label).
    if (activeOrg && !seen.has(activeOrg.id) && !guestSelected) {
      next.push(memberItem(activeOrg, t("org.breadcrumb.organizationFallback")))
    }
    // Keep the array in the order the menu draws it (own, guest, tenancy) so
    // arrow keys walk the rows top to bottom.
    const drawnLast = next.filter((item) => item.kind === "member" && item.viaPlatformAdmin)
    const drawnFirst = next.filter((item) => !drawnLast.includes(item))
    const guests = sortedGuestOrgs.map((org) => guestItem(org, newSharedOrgIds.has(org.id)))
    // AQU-2886: pinned rows are lifted out of the alphabetical list and the
    // guest list into a section of their own, in the order they were pinned —
    // directly under the rows that hold fixed places (all organizations, this
    // computer, the personal workspace). A pin that no longer resolves to an
    // organization the caller can see is simply not found here, which is how
    // access lost drops out of the section without a broken row.
    const pinnable = [...drawnFirst, ...guests]
    const pinnedRows = pinnedOrgIds.flatMap((orgId) => {
      const found = pinnable.find((item) => isPinnableItem(item) && item.id === orgId)
      return found ? [found] : []
    })
    const isPinnedRow = (item: OrgSwitcherItem) => pinnedRows.includes(item)
    return [
      ...drawnFirst.filter((item) => !isPinnableItem(item)),
      ...pinnedRows,
      ...drawnFirst.filter((item) => isPinnableItem(item) && !isPinnedRow(item)),
      ...guests.filter((item) => !isPinnedRow(item)),
      ...drawnLast,
    ]
  }, [
    showAllOrgs,
    showLocal,
    sortedOrgs,
    sortedGuestOrgs,
    t,
    activeOrg,
    guestSelected,
    newSharedOrgIds,
    pinnedOrgIds,
  ])

  const visibleItems = useMemo<OrgSwitcherItem[]>(() => {
    const query = inputValue.trim().toLowerCase()
    if (!query) return items
    // AQU-2886: a search filters pinned and unpinned rows alike, and the
    // single ranked list it draws still puts the pinned matches first, in pin
    // order — the one list is why the search result needs no divider.
    const pinOrder = (item: OrgSwitcherItem) =>
      pinRankOf(item, pinnedOrgIds) ?? Number.MAX_SAFE_INTEGER
    return items.filter((item) =>
      item.kind !== "all" && item.kind !== "local" && item.label.toLowerCase().includes(query)
    ).sort((a, b) =>
      pinOrder(a) - pinOrder(b) ||
      matchRank(a.label, query) - matchRank(b.label, query) ||
      a.label.localeCompare(b.label)
    )
  }, [items, inputValue, pinnedOrgIds])

  const selectedItem = useMemo((): OrgSwitcherItem | null => {
    if (onLocalRoute) return items.find((item) => item.kind === "local") ?? null
    if (guestSelected && selectedGuestOrgId != null) {
      return items.find((item) => item.kind === "guest" && item.id === selectedGuestOrgId) ?? null
    }
    if (viewingAllOrgs && showAllOrgs) {
      return items.find((item) => item.kind === "all") ?? null
    }
    if (activeOrgId != null) {
      return items.find((item) => item.kind === "member" && item.id === activeOrgId) ?? null
    }
    return null
  }, [items, onLocalRoute, guestSelected, selectedGuestOrgId, viewingAllOrgs, showAllOrgs, activeOrgId])

  function retryProjectDirectory() {
    void refreshAccessibleProjects()
  }

  // AQU-882: a failed org load leaves no activeOrg, no all-orgs scope and no
  // guest orgs, so the check below used to unmount the switcher outright —
  // removing the only chrome the user could have recovered from and leaving a
  // full page reload as the sole way to re-issue the fetch. Hold the slot with
  // a retry affordance instead. Checked before the empty-membership case so a
  // failure never reads as "you have no organizations" — and before the
  // directory-failure case below, because retryOrgLoad re-issues both fetches.
  if (jwt && rejectedJwt === jwt) return null // Shared session recovery explains why organizations cannot load.
  if (error) {
    return (
      <button
        type="button"
        data-testid="org-switcher-error"
        aria-label={t("org.switcher.retryOrganizationsAriaLabel")}
        onClick={() => { void retryOrgLoad() }}
        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm hover:bg-accent"
      >
        <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {t("org.routeGate.errorTitle")}
        </span>
        <span className="shrink-0 text-xs font-medium underline">{t("common.retry")}</span>
      </button>
    )
  }

  // AQU-883: guest orgs are derived entirely from the project directory, so a
  // failed directory fetch presents exactly like "you are a guest nowhere". For
  // a project-only invitee that also trips the unmount below, removing the last
  // affordance that could re-issue the fetch. Hold the slot with a retry
  // instead — checked before the unmount so a failure never reads as "no
  // organizations".
  if (accessibleProjectsError && !activeOrg && !isAllOrgs && guestOrgs.length === 0) {
    return (
      <button
        type="button"
        data-testid="org-switcher-projects-error"
        aria-label={t("org.switcher.retrySharedOrganizationsAriaLabel")}
        onClick={retryProjectDirectory}
        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm hover:bg-accent"
      >
        <AlertTriangle className="size-4 shrink-0 text-destructive" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {t("org.switcher.couldNotLoadSharedOrganizations")}
        </span>
        <span className="shrink-0 text-xs font-medium underline">{t("common.retry")}</span>
      </button>
    )
  }

  // AQU-473: a project-only invitee has zero member orgs but may still have
  // guest orgs to switch into — don't hide the whole switcher for them.
  // The desktop app always has one destination that needs no org list, so a
  // signed-in user gets the switcher before (or without) the list arriving.
  if (!(showLocal && jwt) && !activeOrg && !isAllOrgs && guestOrgs.length === 0) {
    // Still deciding: hold the trigger's height so the nav below does not
    // drop by a row when the switcher arrives.
    // An org the caller opens without belonging to it (a platform admin's
    // catalog row) is named by a lookup that starts only after both lists are
    // in. Until it answers there is still no org to show, but one is coming.
    const lookupPending = activeOrgId != null && lookedUpOrg(activeOrgId) === undefined
    if (orgsLoading || accessibleProjectsLoading || lookupPending) {
      return (
        <div className="flex h-8 items-center px-1.5" data-testid="org-switcher-pending" aria-hidden="true">
          <LoadingCursor plain />
        </div>
      )
    }
    return null
  }

  function handleOpenChange(nextOpen: boolean) {
    setOpen(nextOpen)
    if (nextOpen) setInputValue("")
  }

  function handleSelect(item: OrgSwitcherItem | null) {
    if (!item) return

    if (item.kind === "all") {
      setAllOrgs()
      navigate(swapOrgInPath(location.pathname, ALL_ORGS_PARAM))
      return
    }

    if (item.kind === "local") {
      navigate(THIS_COMPUTER_PATH)
      return
    }

    if (item.kind === "member") {
      setActiveOrg(item.id)
      // A guest org overview (`/orgs/<guestId>`) is itself an org-scoped route, so
      // swapOrgInPath swaps to the picked member org's overview — symmetric with
      // picking a guest org (AQU-790), and no special-casing needed.
      if (isThisComputerRoute(location.pathname) || isOrgScopedRoute(location.pathname) || location.pathname === "/") {
        navigate(swapOrgInPath(location.pathname, item.id))
      }
      return
    }

    // AQU-790: guest orgs use the same path convention as owned orgs
    // (`/orgs/<id>`). Selecting one records it as the active scope (persisted for
    // reload, which drives `activeGuestOrg`) and navigates to that org's
    // projects table — guests have no Overview, so `/projects` is the home.
    setActiveOrg(item.id)
    navigate(orgProjectsPath(item.id))
  }

  async function handleCreated(orgId: number) {
    await refresh()
    setActiveOrg(orgId)
    if (isOrgScopedRoute(location.pathname) || location.pathname === "/") {
      navigate(swapOrgInPath(location.pathname, orgId))
    } else {
      navigate(orgHomePath(orgId))
    }
  }

  function handleTogglePin(orgId: number) {
    if (!username) return
    toggleOrgPin(username, orgId)
  }

  function openCreateDialog() {
    setOpen(false)
    setCreateDialogOpen(true)
  }

  return (
    <>
      <Combobox
        items={items}
        filteredItems={visibleItems}
        filter={null}
        value={selectedItem}
        onValueChange={(item) => handleSelect(item)}
        open={open}
        onOpenChange={handleOpenChange}
        inputValue={inputValue}
        onInputValueChange={setInputValue}
        onItemHighlighted={(item) => setHighlightedKey(item?.key ?? null)}
        autoHighlight
        itemToStringValue={(item: OrgSwitcherItem) => item.key}
        itemToStringLabel={(item: OrgSwitcherItem) => item.label}
        isItemEqualToValue={(a: OrgSwitcherItem, b: OrgSwitcherItem) => a.key === b.key}
      >
        <ComboboxTrigger
          render={
            <button
              type="button"
              aria-label={t("org.switcher.triggerAriaLabel", { org: title })}
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-sm hover:bg-accent [&>svg:last-child]:ml-auto [&>svg:last-child]:opacity-50"
            />
          }
        >
          <OrgMark
            name={title}
            allOrgs={viewingAllOrgs}
            local={onLocalRoute}
            imageUrl={!guestSelected && !viewingAllOrgs && !onLocalRoute ? activeOrg?.imageUrl : null}
          />
          <span className="truncate">{title}</span>
          {/* AQU-1489: the closed trigger carries the signal too — otherwise the
              badge inside the menu only reaches someone who already suspected
              there was something to find. */}
          {newSharedOrgIds.size > 0 && !guestSelected && !viewingAllOrgs && (
            <span
              data-testid="new-shared-org-dot"
              title={t("org.guestOrgHome.newBadge")}
              className="size-2 shrink-0 rounded-full bg-primary"
            >
              <span className="sr-only">{t("org.guestOrgHome.newBadge")}</span>
            </span>
          )}
        </ComboboxTrigger>
        <ComboboxContent
          className="w-72 min-w-72 flex flex-col p-0 *:data-[slot=input-group]:mx-0! *:data-[slot=input-group]:my-0! *:data-[slot=input-group]:h-10 *:data-[slot=input-group]:rounded-none *:data-[slot=input-group]:border-0! *:data-[slot=input-group]:bg-transparent! *:data-[slot=input-group]:shadow-none!"
          align="start"
          side="bottom"
          sideOffset={4}
          // A pin control keeps the focus Tab gave it (see `PIN_CONTROL_SLOT`).
          onFocus={(event) => {
            if (isPinControl(event.target)) event.preventBaseUIHandler()
          }}
        >
          <ComboboxInput
            ref={searchInputRef}
            showTrigger={false}
            showSearchIcon
            loading={catalogEnabled && catalog.searching}
            // Gate on query text — Base UI Clear stays visible for any selection.
            showClear={inputValue !== ""}
            placeholder={t("org.switcher.searchPlaceholder")}
            aria-label={t("org.switcher.searchAriaLabel")}
            className="w-auto rounded-none border-0 bg-transparent shadow-none outline-none ring-0 hover:border-0! focus-within:border-0! has-[[data-slot=input-group-control]:focus-visible]:border-0! has-[[data-slot=input-group-control]:focus-visible]:ring-0! *:data-[slot=input-group-addon]:pl-3"
          />
          <ComboboxSeparator className="mx-0 my-0" />
          <ComboboxEmpty className="min-h-32 flex-col items-center justify-center border-0 p-4">
            <Empty className="min-h-0 border-0 p-0 gap-2">
              <EmptyHeader>
                <EmptyMedia
                  variant="icon"
                  className="mb-0 border border-border bg-transparent text-muted-foreground"
                >
                  <SearchIcon />
                </EmptyMedia>
                <EmptyTitle className="text-muted-foreground font-normal">
                  {catalogEnabled && catalog.searching
                    ? t("common.searching")
                    : catalog.error
                      ? t("org.switcher.searchFailed")
                      : t("org.switcher.noOrganizationsFound")}
                </EmptyTitle>
              </EmptyHeader>
            </Empty>
          </ComboboxEmpty>
          <ComboboxList className="max-h-80 flex-1" aria-busy={catalog.searching || catalog.loadingMore || undefined}>
            <OrgSwitcherList
              searching={Boolean(inputValue.trim())}
              guestSelected={guestSelected}
              localSelected={onLocalRoute}
              isAllOrgs={viewingAllOrgs}
              activeOrgId={activeOrgId}
              selectedGuestOrgId={selectedGuestOrgId}
              directoryError={accessibleProjectsError}
              onRetryDirectory={retryProjectDirectory}
              hasMore={catalogEnabled && catalog.hasMore}
              loadingMore={catalog.loadingMore}
              onLoadMore={catalog.loadMore}
              pinnedOrgIds={pinnedOrgIds}
              canPin={username != null}
              onTogglePin={handleTogglePin}
              highlightedKey={highlightedKey}
              onReturnToSearch={() => searchInputRef.current?.focus()}
            />
          </ComboboxList>
          <ComboboxSeparator className="mx-0 my-0" />
          <div role="presentation" className="p-1">
            <button
              type="button"
              className="flex w-full items-center gap-x-2 rounded-md px-2 py-1.5 text-sm outline-hidden hover:bg-accent focus-visible:bg-accent"
              onClick={openCreateDialog}
            >
              <OrgMark name="Create" create />
              <span className="truncate text-muted-foreground!">{t("org.switcher.create")}</span>
            </button>
          </div>
        </ComboboxContent>
      </Combobox>

      <OrgCreateDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onCreated={(orgId) => void handleCreated(orgId)}
      />
    </>
  )
}
