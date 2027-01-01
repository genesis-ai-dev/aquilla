import { EmptyState } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { SessionExpiredBanner } from "@/components/SessionExpiredBanner"
import { LoginMethodsSection } from "@/components/settings/LoginMethodsSection"
import { Button } from "@/components/ui/button"
import { useLayoutEffect, useRef, useState } from "react"
import { Navigate, useLocation, useNavigate, useParams, type Location } from "react-router-dom"
import { Bell, Cpu, Gauge, KeyRound, Link2, Mic, PanelLeft, ServerCog, UserRound } from "lucide-react"
import { AppShell } from "@/components/AppShell"
import { OrgSidebar } from "@/components/org/OrgSidebar"
import { OrgBreadcrumb } from "@/components/org/OrgBreadcrumb"
import { Switch } from "@/components/ui/switch"
import { CommitTextInput, CommitTextarea } from "@/components/settings/CommitInput"
import { Page, PageHeader, SettingsGroup, SettingsRow } from "@/components/ui/page"
import { NavList, NavRow, BackLink } from "@/components/ui/nav-list"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { SearchSelect } from "@/components/ui/search-select"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useI18n } from "@/lib/i18n/I18nProvider"
import { SaveStatusProvider, useSaveTracker } from "@/lib/settings/save-status"
import type { MessageKey } from "@/lib/i18n/messages/en"
import { useThemeMode, type ThemeMode } from "@/branding/ThemeMode"
import {
  FONT_SIZE_SCALES,
  isFontSizeScale,
  useFontSizeScale,
  type FontSizeScale,
} from "@/branding/FontSize"
import { useAnalyticsConsent } from "@/hooks/useAnalyticsConsent"
import { useDockRailPosition } from "@/hooks/useDockRailPosition"
import { PersonalProviderSection } from "@/components/settings/PersonalProviderSection"
import { LocalModelsSection } from "@/components/ProjectSettings/LocalModelsSection"
import { LocalLlmSection } from "@/components/settings/LocalLlmSection"
import { UsageSection } from "@/components/settings/UsageSection"
import { ShareUsageDataSetting } from "@/components/settings/ShareUsageDataSetting"
import { ApiTokensSection } from "@/components/settings/ApiTokensSection"
import { CommentNotificationsSection } from "@/components/settings/CommentNotificationsSection"
import { LangQuestConnectionsSection } from "@/components/settings/LangQuestConnectionsSection"
import {
  RecordingPreferencesScope,
  RecordingPreferencesSection,
} from "@/components/settings/RecordingPreferencesSection"
import { useFrontierSession } from "@/hooks/useFrontierSession"
import { isTauriRuntime } from "@/lib/offline/is-tauri"
import type { DockRailPosition } from "@/lib/dock-rail-position"
import { useSkipReplaceConfirm, setSkipReplaceConfirm } from "@/lib/store/replace-confirm-pref"
import { setSaveData, useSaveData } from "@/lib/net/save-data"
import {
  LOCAL_AUTHOR_NAME_SETTING_ID,
  setLocalAuthorName,
  useLocalAuthorName,
} from "@/lib/store/local-author-name"
import {
  getTranslatorProfile,
  setTranslatorProfile,
  type TranslatorProfile,
} from "@/lib/translator-profile"

/**
 * Personal, device-scoped preferences. Split out of the old /settings page so
 * these are reachable by EVERY signed-in user (via the AccountSwitcher), not
 * just org admins — /settings is now an org-level surface gated to managers.
 *
 * `/preferences` shows a General card inline (theme, app font size, UI language,
 * analytics, and a Workspace nav row in the same group); heavier sections stay as
 * navigation rows into `/preferences/:section`. Both routes render this
 * same component — it branches on the `section` param.
 *
 * Detail pages match the org-settings layout: page-sized title via PageHeader,
 * then floating SettingsGroup headers with content cards for the controls.
 * Return to the index via the breadcrumb.
 */
// Module-scope option tables store MessageKeys, never call t() here — t() is a
// hook and can't run outside a component. Resolved with t(opt.labelKey) at
// each render site below.
const RAIL_OPTIONS: { id: DockRailPosition; labelKey: MessageKey }[] = [
  { id: "top", labelKey: "onboarding.preferences.rail.top" },
  { id: "left", labelKey: "onboarding.preferences.rail.left" },
]

const THEME_OPTIONS: { id: ThemeMode; labelKey: MessageKey }[] = [
  { id: "system", labelKey: "onboarding.preferences.theme.system" },
  { id: "light", labelKey: "onboarding.preferences.theme.light" },
  { id: "dark", labelKey: "onboarding.preferences.theme.dark" },
]

const FONT_SIZE_LABEL_KEYS: Record<FontSizeScale, MessageKey> = {
  small: "onboarding.preferences.fontSize.small",
  default: "onboarding.preferences.fontSize.default",
  large: "onboarding.preferences.fontSize.large",
  "extra-large": "onboarding.preferences.fontSize.extraLarge",
}

/** Single-line fields rendered as text inputs, in render order. */
const PROFILE_TEXT_FIELDS: {
  key: Exclude<keyof TranslatorProfile, "otherInfo">
  labelKey: MessageKey
  placeholderKey: MessageKey
}[] = [
  { key: "responseLanguage", labelKey: "onboarding.preferences.profile.responseLanguage.label", placeholderKey: "onboarding.preferences.profile.responseLanguage.placeholder" },
  { key: "age", labelKey: "onboarding.preferences.profile.age.label", placeholderKey: "onboarding.preferences.profile.age.placeholder" },
  { key: "gender", labelKey: "onboarding.preferences.profile.gender.label", placeholderKey: "onboarding.preferences.profile.gender.placeholder" },
  { key: "educationLevel", labelKey: "onboarding.preferences.profile.educationLevel.label", placeholderKey: "onboarding.preferences.profile.educationLevel.placeholder" },
  { key: "religiousBackground", labelKey: "onboarding.preferences.profile.religiousBackground.label", placeholderKey: "onboarding.preferences.profile.religiousBackground.placeholder" },
  { key: "translationExperience", labelKey: "onboarding.preferences.profile.translationExperience.label", placeholderKey: "onboarding.preferences.profile.translationExperience.placeholder" },
  { key: "geographicalSetting", labelKey: "onboarding.preferences.profile.geographicalSetting.label", placeholderKey: "onboarding.preferences.profile.geographicalSetting.placeholder" },
]

/** All translator-profile keys, used to count how many fields are filled in. */
const PROFILE_KEYS: (keyof TranslatorProfile)[] = [
  ...PROFILE_TEXT_FIELDS.map((f) => f.key),
  "otherInfo",
]

/**
 * Editor sidebar tab layout — Files/Chat/Search as a left rail or a top bar.
 * Self-contained so it can render on its own detail page.
 */
function WorkspaceSection() {
  const { t } = useI18n()
  const { position: railPosition, setPosition: setRailPosition } = useDockRailPosition()
  // AQU-591: the store tracks whether to SKIP the confirm; present it positively.
  const skipReplaceConfirm = useSkipReplaceConfirm()
  return (
    <SettingsGroup label={t("onboarding.preferences.workspace.groupLabel")}>
      <SettingsRow
        label={t("settings.preferences.workspace.sidebarLayoutLabel")}
        description={t("onboarding.preferences.workspace.railDescription")}
        control={
          <Select
            items={RAIL_OPTIONS.map((opt) => ({ value: opt.id, label: t(opt.labelKey) }))}
            value={railPosition}
            onValueChange={(value) => {
              if (value === "left" || value === "top") setRailPosition(value)
            }}
          >
            <SelectTrigger
              id="sidebar-tab-layout"
              aria-label={t("settings.preferences.workspace.sidebarLayoutLabel")}
              className="w-36 bg-background"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {RAIL_OPTIONS.map(({ id, labelKey }) => (
                  <SelectItem key={id} value={id}>
                    {t(labelKey)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        label={
          <label htmlFor="confirm-replace">
            {t("onboarding.preferences.workspace.confirmReplaceLabel")}
          </label>
        }
        description={t("onboarding.preferences.workspace.confirmReplaceDescription")}
        control={
          <Switch
            id="confirm-replace"
            checked={!skipReplaceConfirm}
            onCheckedChange={(on) => setSkipReplaceConfirm(!on)}
          />
        }
      />
    </SettingsGroup>
  )
}

/**
 * Device-scoped General card on the Preferences index — theme, app font size,
 * UI language, analytics consent, plus Workspace as a connected nav row into
 * its detail page.
 */
function GeneralSection({
  workspaceHint,
  backgroundLocation,
}: {
  workspaceHint: string
  backgroundLocation?: Location
}) {
  // AQU-2264: Recording's hint says where its settings live.
  const { session } = useFrontierSession()
  const { mode, setMode } = useThemeMode()
  const { scale: fontSizeScale, setScale: setFontSizeScale } = useFontSizeScale()
  const { locale, locales, setLocale, t } = useI18n()
  const { enabled, setEnabled, disabled: sharingDisabled, error: sharingError, retry: retrySharing } = useAnalyticsConsent()
  const localAuthorName = useLocalAuthorName()
  const track = useSaveTracker()
  const languageItems = locales.map((l) => ({
    value: l.code,
    label: l.nativeName,
    keywords: `${l.englishName} ${l.code}`,
    lang: l.code,
    dir: l.dir,
  }))
  const fontSizeItems = FONT_SIZE_SCALES.map((id) => ({ value: id, label: t(FONT_SIZE_LABEL_KEYS[id]) }))

  return (
    <SettingsGroup label={t("common.general")}>
      <SettingsRow
        label={t("onboarding.preferences.appearance.groupLabel")}
        description={t("onboarding.preferences.appearance.themeDescription")}
        control={
          <Select
            items={THEME_OPTIONS.map((opt) => ({ value: opt.id, label: t(opt.labelKey) }))}
            value={mode}
            onValueChange={(value) => {
              if (value === "system" || value === "light" || value === "dark") {
                setMode(value)
              }
            }}
          >
            <SelectTrigger
              id="theme-mode"
              aria-label={t("onboarding.preferences.appearance.groupLabel")}
              className="w-36 bg-background"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {THEME_OPTIONS.map(({ id, labelKey }) => (
                  <SelectItem key={id} value={id}>
                    {t(labelKey)}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        label={t("onboarding.preferences.fontSize.groupLabel")}
        description={t("onboarding.preferences.fontSize.rowDescription")}
        control={
          <Select
            items={fontSizeItems}
            value={fontSizeScale}
            onValueChange={(value) => {
              if (isFontSizeScale(value)) setFontSizeScale(value)
            }}
          >
            <SelectTrigger
              id="app-font-size"
              aria-label={t("onboarding.preferences.fontSize.groupLabel")}
              className="w-44 bg-background"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {FONT_SIZE_SCALES.map((id) => (
                  <SelectItem key={id} value={id}>
                    {t(FONT_SIZE_LABEL_KEYS[id])}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        label={t("language.switcher.settingsRow")}
        description={t("onboarding.preferences.language.rowDescription")}
        control={
          // AQU-2260: a search box, since the list grows with the catalogs.
          // Each language under its own name, in its own script and direction,
          // and found by its English name or code too.
          <SearchSelect
            id="ui-language"
            aria-label={t("language.switcher.settingsRow")}
            className="w-44 bg-background"
            options={languageItems}
            value={locale}
            onValueChange={(value) => setLocale(value)}
          />
        }
      />
      {/* AQU-2259: moved here from each project's settings ("User → Username"). */}
      <div id={LOCAL_AUTHOR_NAME_SETTING_ID}>
        <SettingsRow
          saveId="authorName"
          label={<label htmlFor="local-author-name">{t("settings.preferences.authorName.label")}</label>}
          description={t("settings.preferences.authorName.description")}
          control={
            // AQU-2262: saves when you leave it or pause, never half-typed.
            <CommitTextInput
              id="local-author-name"
              value={localAuthorName}
              onCommit={(next) =>
                void track("authorName", async () => {
                  setLocalAuthorName(next)
                  return { kind: "saved" }
                })
              }
              placeholder={t("projectSettings.user.usernamePlaceholder")}
              className="w-44 bg-background"
            />
          }
        />
      </div>
      <SaveDataSetting />
      {/* AQU-2263: the one Share usage data setting, as onboarding shows it. */}
      <ShareUsageDataSetting enabled={enabled} onEnabledChange={setEnabled} disabled={sharingDisabled} />
      {sharingError && <div role="alert"><p className="text-sm text-destructive">{t("onboarding.privacy.saveFailed")}</p><Button variant="outline" size="sm" onClick={() => void retrySharing()}>{t("common.retry")}</Button></div>}
      <NavRow
        to="/preferences/workspace"
        state={backgroundLocation ? { backgroundLocation, preferencesModalDepth: 2 } : undefined}
        icon={PanelLeft}
        title={t("onboarding.preferences.workspace.groupLabel")}
        hint={workspaceHint}
      />
      <NavRow
        to="/preferences/recording"
        state={backgroundLocation ? { backgroundLocation, preferencesModalDepth: 2 } : undefined}
        icon={Mic}
        title={t("editor.expansion.recording")}
        hint={session
          ? t("settings.preferences.recording.hint.followsYou")
          : t("settings.preferences.recording.hint.thisDevice")}
      />
    </SettingsGroup>
  )
}

/**
 * AQU-2836: Save data. Kept on this device (a connection belongs to the
 * device). When the app turned it on for this session after a slow upload,
 * the line under it says so; switching it off wins for the session.
 */
function SaveDataSetting() {
  const { t } = useI18n()
  const saveData = useSaveData()
  return (
    <SettingsRow
      label={<label htmlFor="save-data">{t("settings.preferences.saveData.label")}</label>}
      description={t(saveData.auto ? "settings.preferences.saveData.autoDescription" : "settings.preferences.saveData.description")}
      control={<Switch id="save-data" checked={saveData.on} onCheckedChange={(on) => setSaveData(on)} />}
    />
  )
}

/**
 * Translator profile editor. Each field saves as you change it (AQU-2262):
 * when you leave it or pause typing, through setTranslatorProfile, which
 * sanitizes for storage and notifies the chat/agent hooks.
 */
function TranslatorProfileSection() {
  const { t } = useI18n()
  const track = useSaveTracker()
  const [form, setForm] = useState<TranslatorProfile>(() => getTranslatorProfile())

  function save(key: keyof TranslatorProfile, value: string) {
    void track(`profile-${key}`, async () => {
      setTranslatorProfile({ ...getTranslatorProfile(), [key]: value })
      setForm(getTranslatorProfile())
      return { kind: "saved" }
    })
  }

  return (
    <SettingsGroup label={t("onboarding.preferences.profileSection.groupLabel")}>
      {PROFILE_TEXT_FIELDS.map(({ key, labelKey, placeholderKey }) => (
        <SettingsRow
          key={key}
          saveId={`profile-${key}`}
          label={<label htmlFor={`profile-${key}`}>{t(labelKey)}</label>}
          control={
            <CommitTextInput
              id={`profile-${key}`}
              value={form[key] ?? ""}
              onCommit={(next) => save(key, next)}
              placeholder={t(placeholderKey)}
              className="w-56 bg-background"
            />
          }
        />
      ))}
      <SettingsRow
        label={
          <label htmlFor="profile-otherInfo">{t("onboarding.preferences.profile.otherInfoLabel")}</label>
        }
        description={t("settings.preferences.profile.otherInfoDescription")}
        block
        saveId="profile-otherInfo"
      >
        <CommitTextarea
          id="profile-otherInfo"
          value={form.otherInfo ?? ""}
          onCommit={(next) => save("otherInfo", next)}
          placeholder={t("onboarding.preferences.profile.otherInfoPlaceholder")}
          rows={3}
          className="bg-background"
        />
      </SettingsRow>
    </SettingsGroup>
  )
}

/** One preference section: its route slug, index-row presentation, and body.
 * title/description are MessageKeys, resolved with t() at each render site
 * (PreferencesIndex's NavRow, PreferencesDetail's PageHeader/OrgBreadcrumb) —
 * this table stays module scope, so no t() call here. */
interface PreferenceSection {
  slug: string
  titleKey: MessageKey
  descriptionKey: MessageKey
  group: string
  icon: React.ComponentType<{ className?: string }>
  render: () => React.ReactNode
  /** Said after the description on the section's own page (AQU-2264). */
  note?: () => React.ReactNode
  /** Only shown in the Tauri desktop shell (checked at render time). */
  tauriOnly?: boolean
}

/** Former nested slugs now inlined on the index — keep redirecting for bookmarks. */
const INLINE_PREFERENCE_SLUGS = new Set(["appearance", "language", "privacy"])

const PREFERENCE_SECTIONS: PreferenceSection[] = [
  { slug: "login-methods", titleKey: "auth.methods.title", descriptionKey: "auth.methods.description", group: "Account", icon: KeyRound, render: () => <LoginMethodsSection /> },
  {
    slug: "workspace",
    // Title text is identical to onboarding.preferences.workspace.groupLabel
    // (the in-page SettingsGroup heading) — reused rather than re-minted.
    titleKey: "onboarding.preferences.workspace.groupLabel",
    descriptionKey: "onboarding.preferences.section.workspace.description",
    group: "General",
    icon: PanelLeft,
    render: () => <WorkspaceSection />,
  },
  {
    // AQU-2264: the recorder's and the timeline's preferences, which follow
    // the person. Reached from the General card, like Workspace.
    slug: "recording",
    titleKey: "editor.expansion.recording",
    descriptionKey: "settings.preferences.recording.description",
    group: "General",
    icon: Mic,
    render: () => <RecordingPreferencesSection />,
    note: () => <RecordingPreferencesScope />,
  },
  {
    slug: "profile",
    titleKey: "onboarding.preferences.section.profile.title",
    descriptionKey: "onboarding.preferences.section.profile.description",
    group: "AI & personalization",
    icon: UserRound,
    render: () => <TranslatorProfileSection />,
  },
  {
    slug: "provider-keys",
    titleKey: "onboarding.preferences.section.providerKeys.title",
    descriptionKey: "onboarding.preferences.section.providerKeys.description",
    group: "AI & personalization",
    icon: KeyRound,
    render: () => <PersonalProviderSection />,
  },
  {
    slug: "local-models",
    titleKey: "onboarding.preferences.section.localModels.title",
    descriptionKey: "onboarding.preferences.section.localModels.description",
    group: "AI & personalization",
    icon: Cpu,
    render: () => <LocalModelsSection />,
  },
  {
    slug: "local-llm",
    titleKey: "onboarding.preferences.section.localLlm.title",
    descriptionKey: "onboarding.preferences.section.localLlm.description",
    group: "AI & personalization",
    icon: ServerCog,
    tauriOnly: true,
    render: () => <LocalLlmSection />,
  },
  {
    slug: "notifications",
    titleKey: "settings.notifications.section.title",
    descriptionKey: "settings.notifications.section.description",
    group: "Account",
    icon: Bell,
    render: () => <CommentNotificationsSection />,
  },
  {
    slug: "usage",
    titleKey: "onboarding.preferences.section.usage.title",
    descriptionKey: "onboarding.preferences.section.usage.description",
    group: "Account",
    icon: Gauge,
    render: () => <UsageSection />,
  },
  {
    // AQU-2105: the LangQuest organizations this account holds a token for,
    // with each token's health. Made from the New-project wizard, managed here.
    slug: "connected-orgs",
    titleKey: "langquest.settings.title",
    descriptionKey: "langquest.settings.description",
    group: "Account",
    icon: Link2,
    render: () => <LangQuestConnectionsSection />,
  },
  {
    slug: "api-tokens",
    titleKey: "onboarding.preferences.section.apiTokens.title",
    descriptionKey: "onboarding.preferences.section.apiTokens.description",
    group: "Account",
    icon: KeyRound,
    render: () => <ApiTokensSection />,
  },
]

/** Nested nav groups after the inline General card. */
const PREFERENCE_GROUPS = ["AI & personalization", "Account"] as const

/** The heading each group shows. The names above are ids the sections match on, not copy. */
const PREFERENCE_GROUP_LABEL_KEYS: Record<(typeof PREFERENCE_GROUPS)[number], MessageKey> = {
  "AI & personalization": "onboarding.preferences.group.aiPersonalization",
  Account: "onboarding.preferences.group.account",
}

const preferenceIndexScroll = new Map<string, number>()

/** The index: inline General card + grouped navigation rows for nested sections. */
function PreferencesIndex({ modal = false, backgroundLocation }: { modal?: boolean; backgroundLocation?: Location }) {
  const { t } = useI18n()
  const { position } = useDockRailPosition()
  const scrollContainer = useRef<HTMLDivElement>(null)
  const scrollKey = modal ? `modal:${backgroundLocation?.key ?? "preferences"}` : "page"
  useLayoutEffect(() => {
    if (scrollContainer.current) scrollContainer.current.scrollTop = preferenceIndexScroll.get(scrollKey) ?? 0
  }, [scrollKey])


  const profile = getTranslatorProfile()
  const profileFilled = PROFILE_KEYS.filter((k) => (profile[k] ?? "").trim().length > 0).length

  const workspaceRailOption = RAIL_OPTIONS.find((o) => o.id === position)
  const hints: Record<string, string> = {
    workspace: workspaceRailOption ? t(workspaceRailOption.labelKey) : "",
    profile:
      profileFilled > 0
        ? t("onboarding.preferences.hint.profileSet", { filled: profileFilled, total: PROFILE_KEYS.length })
        : t("onboarding.preferences.hint.notSet"),
    "provider-keys": t("onboarding.preferences.hint.personal"),
    "local-models": t("onboarding.preferences.hint.onDevice"),
    "local-llm": t("onboarding.preferences.hint.offlineOnly"),
    usage: t("onboarding.timeWindow.thisWeek"),
  }

  const content = (
    <Page ref={scrollContainer} data-testid="preferences-index-scroll"
      onScroll={(event) => preferenceIndexScroll.set(scrollKey, event.currentTarget.scrollTop)}>
      <PageHeader
        title={t("nav.account.preferences")}
        description={t("onboarding.preferences.pageDescription")}
      />
      <div className="flex flex-col gap-12">
        <GeneralSection workspaceHint={hints.workspace} backgroundLocation={backgroundLocation} />
        {PREFERENCE_GROUPS.map((group) => (
          <NavList key={group} label={t(PREFERENCE_GROUP_LABEL_KEYS[group])}>
            {PREFERENCE_SECTIONS.filter((s) => s.group === group && (!s.tauriOnly || isTauriRuntime())).map((s) => (
              <NavRow
                key={s.slug}
                to={`/preferences/${s.slug}`}
                state={backgroundLocation ? { backgroundLocation, preferencesModalDepth: 2 } : undefined}
                icon={s.icon}
                title={t(s.titleKey)}
                hint={hints[s.slug]}
              />
            ))}
          </NavList>
        ))}
      </div>
    </Page>
  )

  if (modal) return content
  return (
    <AppShell
      sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb section={t("nav.account.preferences")} />}
      statusBar={null}
      main={content}
    />
  )
}

/** The section's description, with its note after it when it has one. */
function sectionDescription(section: PreferenceSection, description: string): React.ReactNode {
  return section.note ? <>{description} {section.note()}</> : description
}

/** A single section, rendered on its own page with a back breadcrumb. */
function PreferencesDetail({ slug, modal = false }: { slug: string; modal?: boolean }) {
  const { t } = useI18n()
  const navigate = useNavigate()
  const { session, loading, sessionLoadError, retrySessionLoad } = useFrontierSession()
  const location = useLocation()
  if (INLINE_PREFERENCE_SLUGS.has(slug)) return <Navigate to="/preferences" replace />
  const section = PREFERENCE_SECTIONS.find((s) => s.slug === slug)
  if (!section || (section.tauriOnly && !isTauriRuntime())) return <Navigate to="/preferences" replace />
  // Account settings have no useful signed-out preview. Keep local preferences
  // available, and wait for session hydration before asking anyone to log in.
  if (section.group === "Account" && !session) {
    const content = <div className={modal ? "flex min-h-[60dvh] items-center justify-center p-6" : "flex min-h-[calc(100dvh-4rem)] items-center justify-center p-6"}>
      {loading ? <Spinner /> : sessionLoadError ? <EmptyState variant="inline" title={t("auth.login.sessionLoadFailed")}
        action={<Button onClick={() => { void retrySessionLoad() }}>{t("common.retry")}</Button>} /> :
        <EmptyState variant="inline" icon={UserRound}
          title={t("auth.settings.loginRequired")}
          description={t("auth.settings.loginDescription")}
          action={modal && slug === "login-methods" ? <Button onClick={() => navigate(`/login?next=${encodeURIComponent(location.pathname + location.search)}`)}>{t("common.logIn")}</Button> : undefined}
        />}
    </div>
    return modal ? content : <AppShell sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb parent={{ label: t("nav.account.preferences"), to: "/preferences" }} section={t(section.titleKey)} />}
      statusBar={null} main={content} />
  }
  if (modal) {
    // In the route-modal there is no breadcrumb, so the BackLink is the way
    // back to the index. A direct link has no Preferences entry to pop.
    return (
      <Page>
        <div className="space-y-6">
          <BackLink label={t("nav.account.preferences")} onClick={() => {
            if (location.state?.preferencesModalDepth === 2) navigate(-1)
            else navigate("/preferences", { replace: true, state: location.state })
          }} />
          <PageHeader title={t(section.titleKey)} description={sectionDescription(section, t(section.descriptionKey))} />
          {section.render()}
        </div>
      </Page>
    )
  }
  return (
    <AppShell
      sidebar={<OrgSidebar />}
      header={<OrgBreadcrumb parent={{ label: t("nav.account.preferences"), to: "/preferences" }} section={t(section.titleKey)} />}
      statusBar={null}
      main={
        <Page>
          <div className="flex flex-col gap-12">
            <PageHeader
              title={t(section.titleKey)}
              description={sectionDescription(section, t(section.descriptionKey))}
              className="mb-0"
            />
            {section.render()}
          </div>
        </Page>
      }
    />
  )
}

export function Preferences() {
  const { section } = useParams<{ section?: string }>()
  // AQU-2262: preferences save as you change them, with "Saved" beside each.
  return (
    <SaveStatusProvider>
      {section ? <PreferencesDetail slug={section} /> : <PreferencesIndex />}
    </SaveStatusProvider>
  )
}

/** Used by in-app Preferences navigation and direct Login methods links. */
export function PreferencesDialog() {
  const { t } = useI18n()
  const { section } = useParams<{ section?: string }>()
  const location = useLocation()
  const navigate = useNavigate()
  const modalState = location.state as {
    backgroundLocation?: Location
    preferencesModalDepth?: number
  } | null
  const backgroundLocation = modalState?.backgroundLocation
  const modalDepth = modalState?.preferencesModalDepth ?? 1
  return (
    <Dialog open onOpenChange={(open) => {
      if (open) return
      if (backgroundLocation) navigate(-modalDepth)
      else navigate("/orgs/all", { replace: true })
    }}>
      <DialogContent
        className="h-[min(90dvh,56rem)] max-w-[min(72rem,calc(100%-2rem))] gap-0 p-0 sm:max-w-[min(72rem,calc(100%-2rem))]"
        data-testid="preferences-dialog"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("nav.account.preferences")}</DialogTitle>
          <DialogDescription>{t("onboarding.preferences.dialogDescription")}</DialogDescription>
        </DialogHeader>
        <SessionExpiredBanner inDialog />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <SaveStatusProvider>
            {section
              ? <PreferencesDetail slug={section} modal />
              : <PreferencesIndex modal backgroundLocation={backgroundLocation} />}
          </SaveStatusProvider>
        </div>
      </DialogContent>
    </Dialog>
  )
}
