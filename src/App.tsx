import { SettingHighlighter } from "@/hooks/useSettingHighlight"
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Navigate, Routes, Route, useParams, useLocation, matchPath, type Location } from "react-router-dom"
import { ACCESS_AUDIT_REDIRECT } from "@/lib/access/people-lens"
import { TeamToAccessRedirect } from "@/pages/TeamToAccessRedirect"
import { OrgHome } from "@/components/org/OrgHome"
import { OrgHomeRoute } from "@/components/org/OrgHomeRoute"
import { OrgOverview } from "@/components/org/OrgOverview"
import { OrgProjectsPage } from "@/components/org/OrgProjectsPage"
import { OrgRouteGate } from "@/components/org/OrgRouteGate"
import { ProductTourProvider } from "@/context/ProductTourContext"
import { resumeOrgPath, projectMemoryPath } from "@/lib/navigation/org-paths"
import { DesktopGoogleReturn } from "@/components/auth/DesktopGoogleReturn"
import { GoogleLoginReturn } from "@/pages/GoogleLoginReturn"
import { Login } from "@/pages/Login"
import { NotFound } from "@/pages/NotFound"
import { DevLoginRoute } from "@/components/DevLoginRoute"
import { DevLogoutRoute } from "@/components/DevLogoutRoute"
import { MarketingLoginRoute } from "@/components/MarketingLoginRoute"
import { SyncingProvider, useSyncing } from "@/context/SyncingContext"
import { OrgProvider } from "@/context/OrgContext"
import { OutboxProvider } from "@/context/OutboxContext"
import { OfflineStoreProvider } from "@/context/OfflineStoreContext"
import { OfflineSyncManagerMount } from "@/components/OfflineSyncManagerMount"
import { UnsyncedOfflineWorkGuard } from "@/components/UnsyncedOfflineWorkGuard"
import { OfflineShutdownGuard } from "@/components/OfflineShutdownGuard"
import { OfflineLaunchResume } from "@/components/OfflineLaunchResume"
import { LocalLlmConfigMount } from "@/components/LocalLlmConfigMount"
import { PersonPrefsSyncMount } from "@/components/PersonPrefsSyncMount"
import { ConflictToast } from "@/components/ConflictToast"
import { OfflineLeaderWatchdog } from "@/components/OfflineLeaderWatchdog"
import { DesktopUpdatePrompt } from "@/components/DesktopUpdatePrompt"
import { HotBundleBoot } from "@/components/HotBundleBoot"
import { TitlebarDragStrip } from "@/components/TitlebarDragStrip"
import { useHoldAppFrame } from "@/hooks/useAppFrame"
import { useTopBannerDrag } from "@/hooks/useMacTitlebarOverlay"
import { NewerOfflineDataNotice } from "@/components/NewerOfflineDataNotice"
import { OfflineProjectAccessWatch } from "@/components/OfflineProjectAccessWatch"
import { OfflineRefusedWritesNotice } from "@/components/OfflineRefusedWritesNotice"
import { NavHistoryProvider } from "@/context/NavHistoryContext"
import { TooltipProvider } from "@/components/ui/tooltip"
import { LoadingOverlay } from "@/components/ui/loading-overlay"
import { Toaster } from "@/components/ui/toast"
import { AiModelConsentDialog } from "@/components/AiModelConsentDialog"
import { AiModelDownloadChip } from "@/components/AiModelDownloadChip"
import { AudioBulkProgressBanner } from "@/components/AudioBulkProgressBanner"
import { CompletionBatchStatusHost } from "@/components/CompletionBulkProgressBanner"
import { PrivateModeBanner } from "@/components/PrivateModeBanner"
import { StorageFullBanner } from "@/components/StorageFullBanner"
import { TokenExpiryBanner } from "@/components/TokenExpiryBanner"
import { SessionExpiredBanner } from "@/components/SessionExpiredBanner"
import { AdminElevationPrompt } from "@/components/admin/AdminElevationPrompt"
import { ExpiredSessionGate } from "@/components/ExpiredSessionGate"
import { useAccounts } from "@/hooks/useAccounts"
import {
  hasLegacyOnboardingCompletion,
  isLocalOnboardingComplete,
  migrateLegacyOnboardingCompletion,
} from "@/lib/onboarding/completion"
import { isJwtExpired } from "@/lib/frontier/auth"
import { SessionHydrationError } from "@/components/SessionHydrationError"
import { AccountTransitionError } from "@/components/AccountTransitionError"
import { isSessionHydrationRequiredPath } from "@/lib/navigation/session-routes"
import { InFlowVersionProvider, VersionBadge } from "@/components/VersionBadge"
import { UpdateOnNavigate } from "@/components/UpdateIndicator"
import { hydratePrefetchStatus } from "@/lib/audio/prefetch"
import { probeOpfsAvailability } from "@/lib/storage/opfs-availability"
import { useT } from "@/lib/i18n/I18nProvider"
import { useGlobalAudioShortcuts } from "@/hooks/useGlobalAudioShortcuts"
import { useSessionRefresh } from "@/hooks/useSessionRefresh"
import { ProjectWorkspaceRoute } from "@/components/ProjectWorkspaceRoute"
import { SmartExtensionsGate } from "@/components/tools/SmartExtensionsGate"
import { BuildJobNotifier } from "@/components/tools/builder/BuildJobNotifier"
import { ProjectElevationBoundary } from "@/components/ProjectElevationBoundary"
import { RedirectToProjectOverview } from "@/components/RedirectToProjectOverview"

// AQU-2093: pages most visits never open (invites, onboarding, billing, account
// recovery, preferences, the assigned and archived lists) load when visited,
// so their code stays off the first load.
const SharedProjectsPage = lazy(() =>
  import("@/components/org/SharedProjectsPage").then((m) => ({ default: m.SharedProjectsPage })),
)
const AssignedToMe = lazy(() =>
  import("@/components/org/AssignedToMe").then((m) => ({ default: m.AssignedToMe })),
)
const ArchivedProjects = lazy(() =>
  import("@/components/org/ArchivedProjects").then((m) => ({ default: m.ArchivedProjects })),
)
const JoinPage = lazy(() =>
  import("@/components/JoinPage").then((m) => ({ default: m.JoinPage })),
)
const AccessLinkPage = lazy(() =>
  import("@/components/AccessLinkPage").then((m) => ({ default: m.AccessLinkPage })),
)
const JoinOrgPage = lazy(() =>
  import("@/components/JoinOrgPage").then((m) => ({ default: m.JoinOrgPage })),
)
const VerifyEmailPage = lazy(() =>
  import("@/components/VerifyEmailPage").then((m) => ({ default: m.VerifyEmailPage })),
)
const Signup = lazy(() =>
  import("@/pages/Signup").then((m) => ({ default: m.Signup })),
)
const BillingSelection = lazy(() =>
  import("@/pages/BillingSelection").then((m) => ({ default: m.BillingSelection })),
)
const ParatextProjectsPage = lazy(() =>
  import("@/pages/ParatextBridge/ParatextProjectsPage").then((m) => ({ default: m.ParatextProjectsPage })),
)
const ParatextBookPage = lazy(() =>
  import("@/pages/ParatextBridge/ParatextBookPage").then((m) => ({ default: m.ParatextBookPage })),
)
const ParatextProjectPage = lazy(() =>
  import("@/pages/ParatextBridge/ParatextProjectPage").then((m) => ({ default: m.ParatextProjectPage })),
)
const ThisComputerPage = lazy(() =>
  import("@/pages/ThisComputer/ThisComputerPage").then((m) => ({ default: m.ThisComputerPage })),
)
const ParatextOpenPage = lazy(() =>
  import("@/pages/ParatextBridge/ParatextOpenPage").then((m) => ({ default: m.ParatextOpenPage })),
)
const ResetPassword = lazy(() =>
  import("@/pages/ResetPassword").then((m) => ({ default: m.ResetPassword })),
)
const Preferences = lazy(() =>
  import("@/pages/Preferences").then((m) => ({ default: m.Preferences })),
)
const PreferencesDialog = lazy(() =>
  import("@/pages/Preferences").then((m) => ({ default: m.PreferencesDialog })),
)
// Heavy workspace / admin routes — loaded only when navigated to
// The Smart Extensions mount context pulls in the extension SDK and first-party
// tool bundles, so it loads with the workspace rather than on first paint.
const ProjectWorkspace = lazy(() =>
  Promise.all([
    import("@/components/ProjectWorkspace"),
    import("@/components/tools/ToolsMountContext"),
  ]).then(([m, { ToolsMountProvider }]) => ({
    // Smart Extensions (prototype): the project's installed extensions feed
    // the panel, inline and editor mounts inside the workspace. One stable
    // component type, so surface hops keep the instance (AQU-1496).
    default: function ProjectWorkspaceWithExtensions() {
      return (
        <ToolsMountProvider>
          <m.ProjectWorkspace />
        </ToolsMountProvider>
      )
    },
  })),
)
// The project overview (plans, autopilot, date pickers) and the external
// checker page are routes of their own; keep them off the first load.
const ProjectOverview = lazy(() =>
  import("@/components/org/ProjectOverview").then((m) => ({ default: m.ProjectOverview })),
)
const CheckingPage = lazy(() =>
  import("@/components/checking/CheckingPage").then((m) => ({ default: m.CheckingPage })),
)
const OrgDataEgress = lazy(() =>
  import("@/pages/OrgDataEgress").then((m) => ({ default: m.OrgDataEgress })),
)
const ProjectSettings = lazy(() =>
  import("@/components/ProjectSettings").then((m) => ({ default: m.ProjectSettings })),
)
const ProjectSettingsDialog = lazy(() =>
  import("@/components/ProjectSettings").then((m) => ({ default: m.ProjectSettingsDialog })),
)
// AQU-254: CommentsPage / LivingMemoryPage / the glossary editor are now rendered
// inside ProjectWorkspace shell (lazy-imported there). The routes below all
// point to ProjectWorkspace; the shell detects the path suffix and swaps only
// the main content area. These top-level lazy imports are intentionally removed.
const OrgAccessPage = lazy(() =>
  import("@/pages/OrgAccessPage").then((m) => ({ default: m.OrgAccessPage })),
)
const OrgAccessPersonPage = lazy(() =>
  import("@/pages/OrgAccessPersonPage").then((m) => ({ default: m.OrgAccessPersonPage })),
)
const OrgFilesPage = lazy(() =>
  import("@/pages/OrgFilesPage").then((m) => ({ default: m.OrgFilesPage })),
)
// AQU-1958: org-wide comments view — the project Comments page's list across
// every project in the org the caller can see.
const OrgCommentsPage = lazy(() =>
  import("@/pages/OrgCommentsPage").then((m) => ({ default: m.OrgCommentsPage })),
)
const Settings = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.Settings })),
)
const OrgSettingsIdentity = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsIdentity })),
)
const OrgSettingsSecurity = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsSecurity })),
)
const OrgSettingsProjectDefaults = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsProjectDefaults })),
)
const OrgSettingsBilling = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsBilling })),
)
const OrgSettingsProviders = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsProviders })),
)
const OrgSettingsMonday = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsMonday })),
)
const OrgSettingsAirtable = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsAirtable })),
)
const OrgSettingsRules = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsRules })),
)
const OrgSettingsFonts = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsFonts })),
)
const OrgSettingsKnowledge = lazy(() =>
  import("@/pages/Settings").then((m) => ({ default: m.OrgSettingsKnowledge })),
)
// Monday OAuth landing — Monday's registered redirect URI is this SPA route.
const ConnectAgent = lazy(() =>
  import("@/pages/ConnectAgent").then((m) => ({ default: m.ConnectAgent })),
)
// OAuth consent for MCP hosts (ChatGPT plugin, Claude, Codex) — the identity
// worker's /oauth/authorize redirects here.
const OAuthConsent = lazy(() =>
  import("@/pages/OAuthConsent").then((m) => ({ default: m.OAuthConsent })),
)
const MondayOAuthCallback = lazy(() =>
  import("@/pages/settings/MondayOAuthCallback").then((m) => ({ default: m.MondayOAuthCallback })),
)
const TeamSettingsIndex = lazy(() =>
  import("@/pages/TeamSettings").then((m) => ({ default: m.TeamSettingsIndex })),
)
const AdminConsole = lazy(() =>
  import("@/pages/AdminConsole").then((m) => ({ default: m.AdminConsole })),
)
const DebugView = lazy(() =>
  import("@/components/DebugView").then((m) => ({ default: m.DebugView })),
)
// Agent API (AQU-533 §3) — standalone ask-mode approval page; works without
// the workspace shell (mirrors JoinPage's standalone-page precedent).
const ApproveChangeset = lazy(() =>
  import("@/pages/ApproveChangeset/ApproveChangeset").then((m) => ({ default: m.ApproveChangeset })),
)
// AQU-841 — the project-scoped queue of everything an agent staged here, so
// reviewing external-agent work stops meaning one approval URL per changeset.
const ProjectApprovals = lazy(() =>
  import("@/pages/ProjectApprovals/ProjectApprovals").then((m) => ({ default: m.ProjectApprovals })),
)
const ToolsPage = lazy(() =>
  Promise.all([
    import("@/pages/Tools/ToolsPage"),
    import("@/components/tools/ToolsMountContext"),
  ]).then(([m, { ToolsMountProvider }]) => ({
    default: function ToolsPageWithMount() {
      return (
        <ToolsMountProvider>
          <m.ToolsPage />
        </ToolsMountProvider>
      )
    },
  })),
)
const ToolRunPage = lazy(() =>
  import("@/pages/Tools/ToolRunPage").then((m) => ({ default: m.ToolRunPage })),
)
void hydratePrefetchStatus()
void probeOpfsAvailability()

function GlobalAudioShortcuts() {
  useGlobalAudioShortcuts()
  return null
}

function SyncFreezeOverlay() {
  const t = useT()
  const { syncing } = useSyncing()
  const titlebarDrag = useTopBannerDrag()
  if (!syncing) return null
  return (
    <div {...titlebarDrag} className="bg-amber-50 dark:bg-amber-950 dark:text-amber-200 dark:border-amber-900 text-amber-800 border-b border-amber-200 px-3 py-1 text-xs text-center">
      {t("workspace.syncFreezeOverlay")}
    </div>
  )
}

/**
 * Workspace entry point, mounted at both `/app` and `/`.
 *
 * The separate marketing Worker owns `/` on the live custom domains, so a fresh
 * production load never reaches this component there. The app Worker and local
 * Vite server still expose `/` as a SPA fallback; `/app` is the stable workspace
 * entry linked by the marketing site.
 *
 * Signed-out visitors go to /login rather than back to the marketing page:
 * anyone arriving here clicked something that said "open the app", and bouncing
 * them to the page they just left would read as a broken link. A user who
 * completed onboarding counts as signed in — they may be working on local-only
 * projects without a Frontier account.
 *
 * Signed-in visitors resume their last org (`/orgs/$id` or `/orgs/all`).
 */
function AppEntry() {
  const { active } = useAccounts()
  const [localOnboarded, setLocalOnboarded] = useState<boolean | null>(() =>
    isLocalOnboardingComplete() ? true : hasLegacyOnboardingCompletion() ? null : false,
  )
  const [migrationError, setMigrationError] = useState<Error | null>(null)
  const migrationRequestRef = useRef(0)
  const migrationInFlightRef = useRef(false)

  const runLocalMigration = useCallback(async () => {
    if (migrationInFlightRef.current) return
    migrationInFlightRef.current = true
    const request = ++migrationRequestRef.current
    setMigrationError(null)
    try {
      const complete = await migrateLegacyOnboardingCompletion(null)
      if (migrationRequestRef.current === request) setLocalOnboarded(complete)
    } catch (error) {
      if (migrationRequestRef.current === request) {
        setMigrationError(error instanceof Error ? error : new Error(String(error)))
      }
    } finally {
      migrationInFlightRef.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    if (active) {
      void migrateLegacyOnboardingCompletion(active.username).catch(() => {})
      return
    }
    if (isLocalOnboardingComplete() || localOnboarded !== null || migrationError) return
    // Start after the effect body so the retry helper's initial state reset is
    // not a synchronous state update from inside an effect.
    void Promise.resolve().then(() => {
      if (!cancelled) return runLocalMigration()
    })
    return () => {
      cancelled = true
      migrationRequestRef.current += 1
    }
  }, [active, localOnboarded, migrationError, runLocalMigration])

  if (active && isJwtExpired(active.jwt)) return <RouteLoadingFallback />
  if (!active && migrationError) {
    return (
      <SessionHydrationError
        retry={runLocalMigration}
        messageKey="auth.login.onboardingMigrationFailed"
      />
    )
  }
  if (!active && localOnboarded == null) return <RouteLoadingFallback />
  if (!active && !localOnboarded) return <Navigate to="/login" replace />
  return <Navigate to={resumeOrgPath()} replace />
}

/** Full-screen loader for page states that are not a chunk load (session gating). */
function RouteLoadingFallback() {
  return <LoadingOverlay />
}

/**
 * Suspense fallback while a lazy route chunk loads (e.g. the workspace). It
 * sits between two AppShell routes, so it keeps the app frame up. Only for
 * Suspense: AppEntry's gating states can last indefinitely and must not hold.
 */
function SuspenseRouteFallback() {
  useHoldAppFrame()
  return <LoadingOverlay />
}

/** Preserve bookmarks and e2e gotos to retired paths that moved into Living Memory. */
function RedirectToProjectMemory({ section }: { section?: string }) {
  const { id } = useParams<{ id: string }>()
  const { search } = useLocation()
  return <Navigate to={`${projectMemoryPath(id!, section)}${search}`} replace />
}

/** Smart Extensions were "Tools" in the first prototype: keep old links working. */
function RedirectToExtensions() {
  const { id, toolId } = useParams<{ id: string; toolId?: string }>()
  return <Navigate to={`/project/${id}/extensions${toolId ? `/${toolId}` : ""}`} replace />
}

function LazyRoute({ children, fallback = <SuspenseRouteFallback /> }: { children: ReactNode; fallback?: ReactNode }) {
  return <Suspense fallback={fallback}>{children}</Suspense>
}

function OrgLazyRoute({ children }: { children: ReactNode }) {
  // Do not catch suspension here. OrgSidebar navigates in a transition, so
  // bubbling to the existing outer boundary lets React retain the useful
  // source screen while a chunk resolves. On a direct cold URL there is no
  // source screen, and the outer boundary correctly shows its full loader.
  // Destination pages still own explicit loaders for authoritative data waits.
  return children
}

export default function App() {
  // AQU-995: roll the stored JWT forward while the session is in use, so a
  // 30-day token never lapses under someone who is actively translating.
  useSessionRefresh()
  const {
    active, loading, hydrated, loadError, retryLoad,
    transitionError, retryTransition,
  } = useAccounts()
  const location = useLocation()
  const hydrationRequired = isSessionHydrationRequiredPath(location.pathname)
  const offlineProjectTransition = hydrated && location.pathname.startsWith("/project/")
  if (transitionError) {
    return <AccountTransitionError retry={retryTransition} />
  }
  // Offline/public routes may render before the first IndexedDB session read,
  // while offline project routes still need a neutral boundary during a real
  // account switch. Public/login routes stay mounted so a pending form submit
  // retains ownership of its exact post-auth `next` navigation.
  if (loading && (hydrationRequired || offlineProjectTransition)) {
    return <RouteLoadingFallback />
  }
  if (hydrationRequired && loadError && !active) {
    return <SessionHydrationError retry={retryLoad} />
  }

  return (
    // Single app-wide tooltip delay group: once one tooltip opens, adjacent
    // ones open instantly (Base UI grouping). `delay` only exists on the
    // Provider, so this is the one knob for hover timing across the app.
    <OfflineStoreProvider>
      <OfflineSyncManagerMount />
      <UnsyncedOfflineWorkGuard />
      <OfflineShutdownGuard />
      <OfflineLaunchResume />
      <LocalLlmConfigMount />
      <PersonPrefsSyncMount />
      <TooltipProvider delay={600}>
        <SyncingProvider>
        <InFlowVersionProvider>
          <div data-slot="app-banners" className="sticky top-0 z-40 shrink-0 *:mac-titlebar-clear">
            <SessionExpiredBanner />
            {active && (hydrationRequired || offlineProjectTransition) && (
              <TokenExpiryBanner key={active.username} jwt={active.jwt} />
            )}
            <PrivateModeBanner />
            <StorageFullBanner />
            <SyncFreezeOverlay />
          </div>
          <ConflictToast />
          <OfflineLeaderWatchdog />
          <DesktopUpdatePrompt />
          <HotBundleBoot />
          <TitlebarDragStrip />
          <NewerOfflineDataNotice />
          <OfflineProjectAccessWatch />
          <OfflineRefusedWritesNotice />
          {/* AQU-1322: admin step-up dialog; renders nothing until a 403 "elevation required" lands. */}
          <AdminElevationPrompt />
          {/* AQU-885: a stored JWT that's already expired at boot goes straight to
              re-auth instead of rendering a shell that silently empties out. */}
          <ExpiredSessionGate />
          <OrgProvider>
            <OutboxProvider>
              {/* AQU-243: ProductTourProvider mounts once here; the tour portal
                  renders into document.body so it is route-agnostic. The context
                  value (openTour) is consumed by OrgSidebar's "Take the tour" button. */}
              <ProductTourProvider>
                <NavHistoryProvider>
                  <AppRoutes />
                </NavHistoryProvider>
              </ProductTourProvider>
            </OutboxProvider>
          </OrgProvider>
          <AiModelConsentDialog />
          <AiModelDownloadChip />
          <AudioBulkProgressBanner />
          {/* Batch drafting keeps running after the user leaves the editor.
              Its progress, completion and failure are a bottom-right toast. */}
          <CompletionBatchStatusHost />
          <GlobalAudioShortcuts />
          <VersionBadge />
          <UpdateOnNavigate />
          <Toaster />
        </InFlowVersionProvider>
        </SyncingProvider>
      </TooltipProvider>
    </OfflineStoreProvider>
  )
}

function AppRoutes() {
  const location = useLocation()
  const backgroundLocation = (location.state as { backgroundLocation?: Location } | null)?.backgroundLocation
  // A bookmark or OAuth return has no background page. Mount just the dialog
  // so a second settings screen or a background redirect cannot take over.
  const directLoginMethods = !backgroundLocation && !!matchPath("/preferences/login-methods", location.pathname)
  const showMainRoute = !directLoginMethods && !(backgroundLocation && matchPath("/preferences/login-methods", backgroundLocation.pathname))

  return (
    <>
      <BuildJobNotifier />
      <DesktopGoogleReturn />
      {/* AQU-2265: `?highlight=<id>` scrolls to one setting and flashes it. */}
      <SettingHighlighter />
      {/* Workspace routes intentionally suspend to this outer boundary: when
          entered through useOpenWorkspace's transition, React keeps the source
          project overview mounted so its blocking "Opening project" overlay
          remains observable. Org lazy routes catch suspension locally below. */}
      <Suspense fallback={<SuspenseRouteFallback />}>
        {showMainRoute && <Routes location={backgroundLocation ?? location}>
        {/* Eager — needed for first paint / sign-in flow */}
        <Route path="/" element={<AppEntry />} />
        {/* The workspace entry. `/` is marketing at the edge, so this is the
            URL that opens the app — marketing "Open app" CTAs point here. */}
        <Route path="/connect-agent" element={<LazyRoute><ConnectAgent /></LazyRoute>} />
        <Route path="/oauth/consent" element={<LazyRoute><OAuthConsent /></LazyRoute>} />
        <Route path="/app" element={<AppEntry />} />
        <Route path="/projects" element={<Navigate to={resumeOrgPath()} replace />} />
        <Route path="/projects/:id" element={<ProjectElevationBoundary><LazyRoute><ProjectOverview /></LazyRoute></ProjectElevationBoundary>} />
        <Route path="/shared" element={<SharedProjectsPage />} />
        <Route path="/join/:token" element={<JoinPage />} />
        {/* AQU-626: per-user deep link + PIN — public, eager (fresh-browser
            diode-zone flow lands here with no session and no onboarding). */}
        <Route path="/check/:token" element={<LazyRoute><CheckingPage /></LazyRoute>} />
        <Route path="/link/:token" element={<AccessLinkPage />} />
        {/* Agent API (AQU-533 §3) — one-time human approval for ask-mode changesets. */}
        <Route path="/approve/:changesetId" element={<LazyRoute><ApproveChangeset /></LazyRoute>} />
        <Route path="/join-org/:token" element={<JoinOrgPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/signup" element={<Signup />} />
        {/* Old marketing links/bookmarks retain their query and signup destination. */}
        <Route path="/onboarding" element={<Signup />} />
        {/* AQU-282: dedicated login — eagerly loaded (public, no auth required) */}
        <Route path="/login" element={<Login />} />
        <Route path="/auth/google/return" element={<GoogleLoginReturn />} />
        <Route path="/billing/select" element={<BillingSelection />} />
        {/* AQU-270: account recovery — public, no auth required */}
        <Route path="/reset-password" element={<ResetPassword />} />
        {/* Dev-only auto-login/logout — see components/DevLoginRoute.tsx */}
        <Route path="/__dev/login" element={<DevLoginRoute />} />
        <Route path="/__dev/logout" element={<DevLogoutRoute />} />
        {/* Curated marketing/demo auto-login — see components/MarketingLoginRoute.tsx */}
        <Route path="/__marketing/login" element={<MarketingLoginRoute />} />

        {/* Desktop-only "This computer" workspace: linked folders + Paratext projects on this device. */}
        <Route path="/this-computer" element={<LazyRoute><ThisComputerPage /></LazyRoute>} />
        <Route path="/paratext" element={<LazyRoute><ParatextProjectsPage /></LazyRoute>} />
        <Route path="/paratext/project" element={<LazyRoute><ParatextProjectPage /></LazyRoute>} />
        <Route path="/paratext/book" element={<LazyRoute><ParatextBookPage /></LazyRoute>} />
        <Route path="/paratext/open" element={<LazyRoute><ParatextOpenPage /></LazyRoute>} />
        <Route path="/preferences" element={<Preferences />} />
        <Route path="/preferences/:section" element={<Preferences />} />

        {/* Org shell — path is authoritative for active org. `/orgs/all` is home-only. */}
        <Route path="/orgs/all" element={<OrgHome />} />
        <Route path="/orgs/:orgId" element={<OrgRouteGate />}>
          {/* AQU-790: index → guest /projects or member /overview. */}
          <Route index element={<OrgHomeRoute />} />
          <Route path="overview" element={<OrgOverview />} />
          <Route path="projects" element={<OrgProjectsPage />} />
          <Route path="files" element={<OrgLazyRoute><OrgFilesPage /></OrgLazyRoute>} />
          <Route path="assigned" element={<OrgLazyRoute><AssignedToMe /></OrgLazyRoute>} />
          <Route path="archived" element={<OrgLazyRoute><ArchivedProjects /></OrgLazyRoute>} />
          <Route path="archived/files" element={<OrgLazyRoute><ArchivedProjects /></OrgLazyRoute>} />
          <Route path="egress" element={<OrgLazyRoute><OrgDataEgress /></OrgLazyRoute>} />
          {/* People & access is the one place for people, folders (teams) and access. */}
          <Route path="teams" element={<Navigate to="../access" replace relative="path" />} />
          <Route path="teams/:groupId" element={<TeamToAccessRedirect />} />
          <Route path="teams/:groupId/settings" element={<OrgLazyRoute><TeamSettingsIndex /></OrgLazyRoute>} />
          <Route
            path="teams/:groupId/settings/identity"
            element={<Navigate to=".." replace relative="path" />}
          />
          <Route path="members" element={<Navigate to="../access" replace relative="path" />} />
          <Route path="members/matrix" element={<Navigate to="../../access" replace relative="path" />} />
          <Route path="comments" element={<OrgLazyRoute><OrgCommentsPage /></OrgLazyRoute>} />
          <Route path="access" element={<OrgLazyRoute><OrgAccessPage /></OrgLazyRoute>} />
          <Route path="access/people/:userId" element={<OrgLazyRoute><OrgAccessPersonPage /></OrgLazyRoute>} />
          <Route path="access-audit" element={<Navigate to={ACCESS_AUDIT_REDIRECT} replace relative="path" />} />
          <Route path="settings" element={<OrgLazyRoute><Settings /></OrgLazyRoute>} />
          <Route path="settings/identity" element={<OrgLazyRoute><OrgSettingsIdentity /></OrgLazyRoute>} />
          <Route path="settings/security" element={<OrgLazyRoute><OrgSettingsSecurity /></OrgLazyRoute>} />
          <Route path="settings/project-defaults" element={<OrgLazyRoute><OrgSettingsProjectDefaults /></OrgLazyRoute>} />
          <Route path="settings/billing" element={<OrgLazyRoute><OrgSettingsBilling /></OrgLazyRoute>} />
          <Route path="settings/export" element={<Navigate to="../security" replace relative="path" />} />
          <Route path="settings/roster" element={<Navigate to="../security" replace relative="path" />} />
          <Route path="settings/assignment" element={<Navigate to="../security" replace relative="path" />} />
          <Route path="settings/terminology" element={<Navigate to="../security" replace relative="path" />} />
          <Route path="settings/providers" element={<OrgLazyRoute><OrgSettingsProviders /></OrgLazyRoute>} />
          {/* AQU-1131: org rules are a top-level Settings section, not a
              project's Living Memory pane. */}
          <Route path="settings/rules" element={<OrgLazyRoute><OrgSettingsRules /></OrgLazyRoute>} />
          <Route path="settings/knowledge" element={<OrgLazyRoute><OrgSettingsKnowledge /></OrgLazyRoute>} />
          <Route path="settings/fonts" element={<OrgLazyRoute><OrgSettingsFonts /></OrgLazyRoute>} />
          <Route path="settings/monday" element={<OrgLazyRoute><OrgSettingsMonday /></OrgLazyRoute>} />
          <Route path="settings/airtable" element={<OrgLazyRoute><OrgSettingsAirtable /></OrgLazyRoute>} />
        </Route>

        {/* Project routes stay flat (not nested under /orgs).
            Default work surface is explicit: /project/:id/editor[/file/:fileId].
            Bare /project/:id redirects to the overview (AQU-1535);
            /project/:id/file/:fileId is still intentionally dead. */}
        <Route path="/project/:id" element={<RedirectToProjectOverview />} />
        <Route path="/project/:id/editor" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />
        <Route path="/project/:id/editor/file/:fileId" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />
        <Route path="/project/:id/settings" element={<ProjectElevationBoundary><LazyRoute><ProjectSettings /></LazyRoute></ProjectElevationBoundary>} />
        <Route path="/project/:id/settings/:section" element={<ProjectElevationBoundary><LazyRoute><ProjectSettings /></LazyRoute></ProjectElevationBoundary>} />
        {/* Rules now live on Living Memory's "Translation quality" pane. */}
        <Route path="/project/:id/rules" element={<RedirectToProjectMemory section="quality" />} />
        {/* AQU-841 — in-app approvals queue for agent-staged changesets. */}
        <Route path="/project/:id/approvals" element={<ProjectElevationBoundary><LazyRoute><ProjectApprovals /></LazyRoute></ProjectElevationBoundary>} />
        <Route path="/project/:id/extensions" element={<ProjectElevationBoundary><LazyRoute><SmartExtensionsGate><ToolsPage /></SmartExtensionsGate></LazyRoute></ProjectElevationBoundary>} />
        <Route path="/project/:id/extensions/:toolId" element={<ProjectElevationBoundary><LazyRoute><SmartExtensionsGate><ToolRunPage /></SmartExtensionsGate></LazyRoute></ProjectElevationBoundary>} />
        <Route path="/project/:id/tools" element={<RedirectToExtensions />} />
        <Route path="/project/:id/tools/:toolId" element={<RedirectToExtensions />} />
        <Route path="/project/:id/agent" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />
        <Route path="/project/:id/voice" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />
        <Route path="/project/:id/terminology" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />
        <Route path="/project/:id/comments" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />
        <Route path="/project/:id/memory" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />
        <Route path="/project/:id/memory/:section" element={<ProjectWorkspaceRoute><ProjectWorkspace /></ProjectWorkspaceRoute>} />

        {/* Monday.com OAuth redirect URI. Stays top-level and un-scoped: the
            path is registered with Monday, so it cannot carry an org segment. */}
        <Route path="/oauth/callback" element={<LazyRoute><MondayOAuthCallback /></LazyRoute>} />


        {/* Lazy — site-wide admin console (platform operators only; gated
            client-side by usePlatformAdmin and server-side by ADMIN_EMAILS) */}
        <Route path="/admin" element={<LazyRoute><AdminConsole /></LazyRoute>} />

        {/* Lazy — debug views (dev/staging only) */}
        <Route path="/debug" element={<LazyRoute><DebugView /></LazyRoute>} />
        <Route path="/project/:id/debug" element={<LazyRoute><DebugView /></LazyRoute>} />
        <Route path="/project/:id/settings/debug" element={<LazyRoute><DebugView /></LazyRoute>} />
        <Route path="/project/:id/comments/debug" element={<LazyRoute><DebugView /></LazyRoute>} />

        {/* AQU-270: catch-all 404 — must be last (audit finding F-IA3) */}
        <Route path="*" element={<NotFound />} />
        </Routes>}
      </Suspense>
      {backgroundLocation || directLoginMethods ? (
        <Routes>
          <Route path="/preferences" element={<LazyRoute><PreferencesDialog /></LazyRoute>} />
          <Route path="/preferences/:section" element={<LazyRoute><PreferencesDialog /></LazyRoute>} />
          <Route path="/project/:id/settings" element={<ProjectElevationBoundary><LazyRoute><ProjectSettingsDialog /></LazyRoute></ProjectElevationBoundary>} />
          <Route path="/project/:id/settings/:section" element={<ProjectElevationBoundary><LazyRoute><ProjectSettingsDialog /></LazyRoute></ProjectElevationBoundary>} />
        </Routes>
      ) : null}
    </>
  )
}
