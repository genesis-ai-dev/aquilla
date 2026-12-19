//! Hot bundle channel: the web client updates hourly without a new shell build.
//!
//! See `docs/superpowers/specs/2026-11-05-desktop-hot-bundle.md`. Split into
//! `manifest` (signature + shell floor), `fetch` (network), `archive` (sha256 + tar),
//! `store` (on-disk state machine) and `serve` (the `app://localhost` origin); this file wires
//! them to Tauri: managed state, commands, events and the launch sequence.

mod archive;
mod embedded;
pub(crate) mod installer;
mod boot;
mod fetch;
mod manifest;
pub mod metered;
mod incremental;
pub mod refresh;
mod recovery;
mod serve;
mod startup_retry;
pub(crate) mod space;
mod store;

use std::path::PathBuf;
use std::sync::{Mutex, OnceLock, RwLock};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl};

pub use serve::{serve_request, SCHEME};
use store::{BundleInfo, BundleStore, LaunchOutcome};

const DEFAULT_MANIFEST_URL: &str = "https://desktop-bundles.aquilla.app/production/latest.json";
/// Long enough for the window to paint first; the check is never on the startup path.
const STARTUP_CHECK_DELAY: Duration = Duration::from_secs(5);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const SHELL_FEATURES_FILE: &str = "shell-features.json";

const EVENT_STAGED: &str = "bundle://staged";
const EVENT_SHELL_OUTDATED: &str = "bundle://shell-outdated";
const EVENT_ROLLED_BACK: &str = "bundle://rolled-back";

pub struct HotBundleState {
    recovery: recovery::Attempts,
    refresh: Mutex<Option<(BundleInfo, u32)>>,
    navigation: std::sync::atomic::AtomicU64,
    refresh_notice: std::sync::atomic::AtomicBool,
    boot: Mutex<boot::BootGuard>,
    /// Directory the `app://` scheme serves from; `None` means the embedded assets.
    pub(crate) serve_root: RwLock<Option<PathBuf>>,
    /// Set in `prepare`, once `app_data_dir` is known. Commands before that fail loudly.
    store: OnceLock<BundleStore>,
    /// Overlapping triggers share the staged event from the winning request.
    checking: tokio::sync::Mutex<()>,
    /// Rollback detected in `prepare`, emitted once the window exists to listen.
    launch_outcome: Mutex<Option<LaunchOutcome>>,
}

impl Default for HotBundleState {
    fn default() -> Self {
        Self {
            refresh: Mutex::new(None),
            navigation: std::sync::atomic::AtomicU64::new(0),
            refresh_notice: std::sync::atomic::AtomicBool::new(false),
            boot: Mutex::new(boot::BootGuard::default()),
            recovery: recovery::Attempts::default(),
            serve_root: RwLock::new(None),
            store: OnceLock::new(),
            checking: tokio::sync::Mutex::new(()),
            launch_outcome: Mutex::new(None),
        }
    }
}

impl HotBundleState {
    fn store(&self) -> Result<&BundleStore, String> {
        self.store.get().ok_or_else(|| "hot bundle store is not initialised".to_string())
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StagedBundle {
    version: String,
    sha: String,
}

impl From<BundleInfo> for StagedBundle {
    fn from(info: BundleInfo) -> Self {
        Self { version: info.version, sha: info.sha }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleStatus {
    #[serde(skip_serializing_if = "Option::is_none")]
    boot_proof: Option<boot::BootProof>,
    reports_storage_wait: bool,
    version: String,
    sha: String,
    /// `"embedded"` (assets compiled into the shell) or `"downloaded"` (a hot bundle).
    source: &'static str,
    staged: Option<StagedBundle>,
    last_rollback: Option<String>,
}

/// Runs before the window exists: applies a staged bundle or rolls back one that never booted,
/// and decides what the `app://` scheme serves.
pub fn prepare(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    recovery::watch(app.handle());
    if let Err(error) = select_bundle(app.handle()) {
        // Leave the store unpublished. Only the static retry page is served.
        log::warn!("[hot_bundle] startup delayed: {error}");
    }
    Ok(())
}

fn select_bundle(app: &AppHandle) -> Result<(), String> {
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?.join("bundles");
    let state = app.state::<HotBundleState>();
    let mut store = BundleStore::new(root);
    store::release::Feed {
        url: &manifest_url(), key: &public_key().unwrap_or_default(),
        embedded: &embedded_version(app.app_handle()),
    }.resume_exchange(&store)?;
    // Staged bytes have not run yet. An older shell may have left an
    // unattested candidate. Keep the active installation and fetch it again.
    if store.staged_version().is_some() {
        let key = public_key().unwrap_or_default();
        let feed = store::release::Feed {
            url: &manifest_url(), key: &key, embedded: &embedded_version(app.app_handle()),
        };
        if let Err(err) = feed.verify_waiting(&store, &app.package_info().version.to_string()) {
            log::warn!("[hot_bundle] holding invalid staged release: {err}");
            store.forget_waiting()?;
        }
    }
    let resumed = store.resume_storage_wait(|version| {
        let feed = store::release::Feed {
            url: &manifest_url(), key: &public_key().ok_or("missing signing key")?,
            embedded: &embedded_version(app),
        };
        feed.verify_paused(&store, version, &app.package_info().version.to_string())
    })?;
    let outcome = match resumed {
        Some(outcome) => outcome,
        None => store.launch_approved()?,
    };
    if let Some(v) = &outcome.applied {
        log::info!("[hot_bundle] applied staged bundle {v}; pending until the SPA boots");
    }
    if let Some(v) = &outcome.rolled_back {
        log::warn!("[hot_bundle] bundle {v} never booted; rolled back and quarantined");
    }
    // A staged or resumed release already passed a complete tree check.
    if outcome.applied.is_none() {
        let feed = store::release::Feed {
            url: &manifest_url(), key: &public_key().unwrap_or_default(),
            embedded: &embedded_version(app.app_handle()),
        };
        feed.select_installed(&mut store, &app.package_info().version.to_string())?;
    }
    *state.serve_root.write().map_err(|e| e.to_string())? = store.current_dir()?;
    *state.launch_outcome.lock().map_err(|e| e.to_string())? = Some(outcome);
    state.store.set(store).map_err(|_| "desktop store already selected")?;
    Ok(())
}

/// Whether the bundle `prepare` chose declares `feature` in its `shell-features.json`, the
/// list each SPA build writes of the window behaviour it handles (vite.config.ts). Lets the
/// shell turn on something the web side must cooperate with only when the code being served
/// knows about it: a downloaded bundle can be older than this shell. The embedded assets and
/// the `tauri dev` server are built from this shell's own commit, so they always qualify.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn serves_feature(app: &AppHandle, feature: &str) -> bool {
    let root = app.state::<HotBundleState>().serve_root.read().ok().and_then(|r| r.clone());
    let Some(dir) = root else { return true };
    let declared = declares_feature(&dir, feature);
    if !declared {
        log::info!("[hot_bundle] {} does not declare {feature}; leaving it off", dir.display());
    }
    declared
}

/// A missing or unreadable list declares nothing: every bundle published before the list
/// existed predates every feature gated on it.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn declares_feature(bundle_dir: &std::path::Path, feature: &str) -> bool {
    std::fs::read(bundle_dir.join(SHELL_FEATURES_FILE))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Vec<String>>(&raw).ok())
        .is_some_and(|features| features.iter().any(|f| f == feature))
}

/// In `tauri dev` with no downloaded bundle, keep Vite's HMR server; everywhere else the SPA
/// lives on `app://localhost` so storage stays on one origin across updates.
pub fn window_url(app: &tauri::App) -> Result<WebviewUrl, String> {
    #[cfg(dev)]
    {
        let has_bundle = app
            .state::<HotBundleState>()
            .serve_root
            .read()
            .map(|r| r.is_some())
            .unwrap_or(false);
        if let (false, Some(dev_url)) = (has_bundle || app.state::<HotBundleState>().store.get().is_none(), app.config().build.dev_url.clone()) {
            return Ok(WebviewUrl::External(dev_url));
        }
    }
    let _ = app;
    format!("{SCHEME}://localhost")
        .parse()
        .map(WebviewUrl::CustomProtocol)
        .map_err(|e: url::ParseError| e.to_string())
}

/// After the window exists: tell the SPA about a rollback and schedule the first check.
pub fn start(app: &AppHandle) {
    if app.state::<HotBundleState>().store.get().is_some() {
        start_checks(app);
        return;
    }
    // No client can have started while the store is unavailable. Retry the
    // filesystem decision with backoff, without restarting the application.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut retries = startup_retry::Budget::load(app.path().app_data_dir().ok());
        loop {
            tokio::time::sleep(retries.delay()).await;
            let Some(window) = app.get_webview_window("main") else { return };
            retries.charge();
            if let Err(err) = select_bundle(&app) {
                log::warn!("[hot_bundle] still waiting for storage: {err}");
                if option_env!("AQUILLA_ENABLE_INCREMENTAL") != Some("1") {
                    continue;
                }
                if let Err(error) = repair_before_boot(&app).await {
                    log::warn!("[hot_bundle] could not restore installed code: {error}");
                    continue;
                }
                if select_bundle(&app).is_err() { continue; }
            }
            if let Err(err) = window.reload() {
                log::error!("[hot_bundle] recovery window reload failed: {err}");
            }
            start_checks(&app);
            return;
        }
    });
}

fn start_checks(app: &AppHandle) {
    if let Ok(root) = app.path().app_data_dir() {
        startup_retry::clear(&root);
    }
    let state = app.state::<HotBundleState>();
    let rolled_back = state
        .launch_outcome
        .lock()
        .ok()
        .and_then(|mut o| o.take())
        .and_then(|o| o.rolled_back);
    if let Some(version) = rolled_back {
        let _ = app.emit(EVENT_ROLLED_BACK, serde_json::json!({ "version": version }));
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STARTUP_CHECK_DELAY).await;
        run_check_logged(&app).await;
        // Background webviews throttle or suspend timers. The native clock
        // permits one small final probe even across a document reload.
        loop {
            let activity = app.state::<crate::update_activity::Activity>();
            activity.wait_background_check().await;
            let state = app.state::<HotBundleState>();
            let Ok(_checking) = state.checking.try_lock() else { continue };
            let Ok(store) = state.store() else { continue };
            tokio::select! {
                biased;
                _ = activity.paused() => (),
                result = stage_latest(&app, store, true) => match result {
                    Ok(Some(info)) => { let _ = app.emit(EVENT_STAGED, StagedBundle::from(info)); }
                    Ok(None) => (),
                    Err(error) => log::warn!("[hot_bundle] final background check failed: {error}"),
                },
            }
        }
    });
}

/// Hooked from the connectivity loop on every offline→online transition.
pub fn on_online(app: AppHandle) {
    tauri::async_runtime::spawn(async move { run_check_logged(&app).await });
}

async fn run_check_logged(app: &AppHandle) {
    match run_check(app).await {
        Ok(Some(staged)) => log::info!("[hot_bundle] staged bundle {}", staged.version),
        Ok(None) => {}
        Err(err) => log::warn!("[hot_bundle] check failed: {err}"),
    }
}

/// `None` when nothing new is available (or this shell must not apply it); otherwise the bundle
/// now staged for the next launch. Every call asks the server again, so a bundle staged earlier
/// is replaced by a newer one rather than applied first.
#[tauri::command]
pub async fn check_bundle_update(app: AppHandle) -> Result<Option<StagedBundle>, String> {
    run_check(&app).await
}

pub fn approve_update(app: &AppHandle, version: &str) -> Result<(), String> {
    let state = app.state::<HotBundleState>();
    let _checking = state.checking.try_lock().map_err(|_| "release check still running")?;
    let store = state.store()?;
    let feed = store::release::Feed {
        url: &manifest_url(), key: &public_key().ok_or("missing signing key")?, embedded: &embedded_version(app),
    };
    feed.verify_waiting(store, &app.package_info().version.to_string())?;
    store.approve(version)
}

pub fn new_document(app: &AppHandle) {
    recovery::watch(app);
    let state = app.state::<HotBundleState>();
    refresh::reset_document(&state);
    boot::watch_mount(app);
}

// For new downloads bind both the verified archive and the actual document.
// A migrated legacy tree has only its local document identity available.
fn boot_target(app: &AppHandle, state: &HotBundleState) -> Result<(String, String), String> {
    let store = state.store()?;
    let root = state.serve_root.read().map_err(|e| e.to_string())?;
    match (&*root, store.served_version()?) {
        (Some(dir), Some(version)) if store.version_dir(&version) == *dir => {
            let document = archive::sha256_hex_of_file(&dir.join("index.html"))?;
            let release = match std::fs::read_to_string(dir.join(".archive-sha256")) {
                Ok(hash) if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) => hash,
                _ => return Err("unreadable release digest".into()),
            };
            Ok((version, format!("{release}:{document}")))
        }
        (None, None) => Ok((embedded_version(app), format!("embedded:{}", embedded_sha()))),
        _ => Err("served bundle changed during launch".into()),
    }
}

#[tauri::command]
pub fn bundle_storage_wait(
    app: AppHandle, window: tauri::WebviewWindow, state: State<'_, HotBundleState>,
    proof: boot::BootProof, waiting: bool,
) -> Result<(), String> {
    let guard = state.boot.lock().map_err(|e| e.to_string())?;
    let (version, digest) = boot_target(&app, &state)?;
    guard.validate(window.label(), Some(&proof), &version, &digest)?;
    state.store()?.storage_wait(&version, waiting)
}

#[tauri::command]
pub fn bundle_booted(
    app: AppHandle, window: tauri::WebviewWindow, state: State<'_, HotBundleState>,
    proof: Option<boot::BootProof>,
) -> Result<(), String> {
    let mut guard = state.boot.lock().map_err(|e| e.to_string())?;
    let (version, digest) = boot_target(&app, &state)?;
    guard.confirm(window.label(), proof.as_ref(), &version, &digest, || state.store()?.booted())?;
    state.recovery.confirmed();
    Ok(())
}

/// The web bundle currently being served (downloaded hot bundle, else the embedded one).
/// Read by the About window; never fails, falling back to the shell version.
pub fn current_bundle_version(app: &AppHandle) -> String {
    let downloaded = app.try_state::<HotBundleState>().and_then(|state| {
        let store = state.store().ok()?;
        store.served_version().ok().flatten().and_then(|v| store.info(&v)).map(|i| i.version)
    });
    downloaded.unwrap_or_else(|| embedded_version(app))
}

#[tauri::command]
pub fn get_bundle_status(
    app: AppHandle, window: tauri::WebviewWindow, state: State<'_, HotBundleState>, for_boot: Option<bool>,
) -> Result<BundleStatus, String> {
    let store = state.store()?;
    let current = store.served_version()?.and_then(|v| store.info(&v));
    let (version, sha, source) = match current {
        Some(info) => (info.version, info.sha, "downloaded"),
        None => (embedded_version(&app), embedded_sha().to_string(), "embedded"),
    };
    let boot_proof = if for_boot == Some(true) {
        let mut guard = state.boot.lock().map_err(|e| e.to_string())?;
        let (target, digest) = boot_target(&app, &state)?;
        if target != version { return Err("boot status does not match the served application".into()); }
        Some(guard.issue(window.label(), &target, digest)?)
    } else {
        None
    };
    Ok(BundleStatus {
        reports_storage_wait: boot_proof.is_some() && source == "downloaded",
        boot_proof,
        version,
        sha,
        source,
        staged: store.staged_version().and_then(|v| store.info(&v)).map(Into::into),
        last_rollback: store.last_rollback(),
    })
}

async fn run_check(app: &AppHandle) -> Result<Option<StagedBundle>, String> {
    let state = app.state::<HotBundleState>();
    let Ok(_checking) = state.checking.try_lock() else { return Ok(None); };
    let store = state.store()?;
    // A bundle already waiting does not end the check: releases are hourly, so by the time the
    // user restarts it may be several behind, and applying it would only prompt them again.
    let result = stage_latest(app, store, false).await;
    let waiting = |verify: bool| store.staged_version().and_then(|v| {
        let feed = store::release::Feed {
            url: &manifest_url(), key: &public_key()?, embedded: &embedded_version(app),
        };
        if verify {
            feed.verify_waiting(store, &app.package_info().version.to_string()).ok()?;
        } else {
            feed.check_waiting_identity(store, &app.package_info().version.to_string()).ok()?;
        }
        store.info(&v)
    });
    match result {
        Ok(Some(info)) => {
            let _ = app.emit(EVENT_STAGED, StagedBundle::from(info.clone()));
            Ok(Some(info.into()))
        }
        Ok(None) => Ok(waiting(false).map(Into::into)),
        // Offline or a failed download: the bundle already waiting is still good.
        Err(err) => if let Some(candidate) = waiting(true) {
            log::warn!("[hot_bundle] could not look for a newer bundle, keeping the staged one: {err}");
            Ok(Some(candidate.into()))
        } else { Err(err) },
    }
}

// Only an authenticated advance can withdraw the visible offer. Keep
// the staged files for reuse while the replacement is being prepared.
fn observe_release(app: &AppHandle, store: &BundleStore, feed: &store::release::Feed<'_>, release: &manifest::Manifest) -> Result<(), String> {
    feed.observe(store, release)?;
    if store.staged_version().is_some_and(|version| version < release.version) {
        let _ = app.emit("bundle://superseded", serde_json::json!({ "version": release.version }));
    }
    Ok(())
}

/// Stages the manifest's bundle when it is news to this shell, replacing any bundle already
/// waiting. `None` when there is nothing newer to stage.
async fn stage_latest(app: &AppHandle, store: &BundleStore, background: bool) -> Result<Option<BundleInfo>, String> {
    // Keep the signed receipt for an incomplete launch. Recovery can still
    // inspect a newer release read-only while the database is unavailable.
    if !store.can_switch() { return Ok(None); }
    let Some(public_key) = public_key() else {
        static WARNED: std::sync::Once = std::sync::Once::new();
        WARNED.call_once(|| {
            log::warn!("[hot_bundle] no AQUILLA_BUNDLE_PUBKEY compiled in; remote bundles are never applied")
        });
        return Ok(None);
    };

    let activity = app.state::<crate::update_activity::Activity>();
    if !background && !activity.start(crate::update_activity::Source::Web) { return Ok(None); }
    let url = manifest_url();
    let embedded = embedded_version(app);
    let feed = store::release::Feed { url: &url, key: &public_key, embedded: &embedded };
    let manifest = fetch::fetch_manifest(&url).await?;
    observe_release(app, store, &feed, &manifest)?;
    if !background && !store.is_quarantined(&manifest.version) && !store.knows(&manifest.version) {
        use crate::app_update::{AppUpdateState, Incoming};
        match app.state::<AppUpdateState>().incoming().await {
            Incoming::Hold => return Ok(None),
            Incoming::Verified(hashes) => {
                if !activity.may_download(serves_feature(app, "update-activity-v1")) { return Ok(None); }
                let sources: Vec<_> = [store.current_version(), store.staged_version()]
                    .into_iter().flatten().map(|version| store.version_dir(&version)).collect();
                let cache = store.staging_dir().with_file_name(".resume-v1");
                let scratch = store.staging_dir().join("prefetch");
                tokio::select! {
                    biased;
                    _ = activity.paused() => (),
                    result = incremental::reconstruct(Some(app), Some(&hashes), &manifest, feed.key,
                        incremental::Inventory::Published(feed.url), &sources, &cache, &scratch, |size| space::require(app, &cache, size)) => {
                        result?;
                    },
                }
                return Ok(None);
            }
            Incoming::None => (),
        }
    }
    let shell_version = app.package_info().version.to_string();
    if let Err(required) = manifest::shell_meets_floor(&shell_version, &manifest.min_shell_version) {
        log::info!("[hot_bundle] bundle {} needs shell {required}; have {shell_version}", manifest.version);
        let _ = app.emit(EVENT_SHELL_OUTDATED, serde_json::json!({ "minShellVersion": required }));
        return Ok(None);
    }
    if background {
        // This check is metadata-only on older configurations. Never start
        // a second transfer that competes with an incoming installer.
        if option_env!("AQUILLA_ENABLE_INCREMENTAL") != Some("1")
            || !activity.may_stage_background()
            || !matches!(app.state::<crate::app_update::AppUpdateState>().incoming().await,
                crate::app_update::Incoming::None)
        {
            return Ok(None);
        }
    }
    if store.current_version().as_ref() == Some(&manifest.version) {
        // A pre-receipt installation cannot be executed or re-sealed in place.
        if store.served_version()?.is_none() { return Ok(None); }
        // Never replace a directory that is being served.
        store::release::verify_tree(&store.version_dir(&manifest.version), &manifest)?;
        return Ok(None);
    }
    if store.staged_version().as_ref() == Some(&manifest.version) {
        if feed.verify_waiting(store, &shell_version).is_err() {
            store.forget_waiting()?;
        } else {
            return Ok(None);
        }
    }
    if store.is_quarantined(&manifest.version) {
        log::info!("[hot_bundle] bundle {} is quarantined; skipping", manifest.version);
        return Ok(None);
    }
    if store.served_version()?.is_none() && (embedded == manifest.version || embedded_sha() == manifest.sha) {
        return Ok(None);
    }

    if background {
        if !activity.may_stage_background() { return Ok(None); }
        // The background caller already owns the cancellation deadline.
        return download_and_stage(app, store, &manifest, &feed, Destination::Background).await;
    }
    if !activity.may_download(serves_feature(app, "update-activity-v1")) { return Ok(None); }
    tokio::select! {
        biased;
        _ = activity.paused() => Ok(None),
        result = download_and_stage(app, store, &manifest, &feed, Destination::Waiting) => result,
    }
}

// Before a document has mounted, repair may replace only identical code.
// Never infer consent to activate a different release from an unreadable file.
enum Destination { Waiting, Background, Manual, Repair(manifest::Manifest) }

async fn repair_before_boot(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<HotBundleState>();
    let _checking = state.checking.lock().await;
    if state.store.get().is_some() { return Err("application already running".into()); }
    let root = app.path().app_data_dir().map_err(|e| e.to_string())?.join("bundles");
    let store = BundleStore::new(root);
    let feed = store::release::Feed {
        url: &manifest_url(), key: &public_key().ok_or("missing release key")?,
        embedded: &embedded_version(app),
    };
    let shell = app.package_info().version.to_string();
    let release = feed.repair_target(&store, &shell)?;
    if feed.verify_installed(&store, &shell).is_ok() { return Ok(()); }
    let staging = store.staging_dir();
    if !staging.try_exists().map_err(|e| e.to_string())? {
        std::fs::create_dir(&staging).map_err(|e| e.to_string())?;
    }
    if !staging.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err("unsafe recovery workspace".into());
    }
    let fresh = staging.join("repair");
    // A missing index.html can stop selection before ordinary staging cleanup.
    // Only discard the private, unpublished repair workspace.
    if fresh.try_exists().map_err(|e| e.to_string())? {
        if !fresh.symlink_metadata().is_ok_and(|m| m.is_dir()) { return Err("unexpected repair path".into()); }
        std::fs::remove_dir_all(&fresh).map_err(|e| e.to_string())?;
    }
    let sources = store.repair_sources(&release.version);
    if incremental::restore_local(Some(app), &release, feed.key, &sources, &fresh,
        |bytes| space::require(app, &staging, bytes)).await? {
        if !declares_feature(&fresh, "verified-boot-v1") { return Err("missing verified boot".into()); }
        store::release::seal_tree(&fresh, &release)?;
        space::require(app, &staging, 0)?;
        return feed.finish_repair(&store, &shell, &release, &fresh);
    }
    // A newer head cannot authorize executing different code. With a
    // signed installed inventory, reuse only its exact immutable objects.
    if !app.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(false)) {
        return Err("network repair waiting for focus".into());
    }
    let activity = app.state::<crate::update_activity::Activity>();
    if !activity.may_download(false) { return Err("network repair deferred".into()); }
    let latest = fetch::fetch_manifest(feed.url).await?;
    feed.observe(&store, &latest)?;
    if latest != release && feed.repair_target(&store, &shell)? != release {
        return Err("installed identity unavailable after feed advance".into());
    }
    tokio::select! {
        biased;
        _ = activity.paused() => Err("network repair paused".into()),
        result = download_and_stage(app, &store, &release, &feed, Destination::Repair(latest)) => result.map(|_| ()),
    }
}

async fn download_and_stage(app: &AppHandle, store: &BundleStore, manifest: &manifest::Manifest, feed: &store::release::Feed<'_>, destination: Destination) -> Result<Option<BundleInfo>, String> {
    let staging = store.staging_dir().join("download");
    let tarball = staging.join("bundle.tar.gz");
    let repairing = matches!(&destination, Destination::Repair(_));
    let cache = store.staging_dir().with_file_name(if repairing { ".repair-cache-v1" } else { ".resume-v1" });
    let cached = std::fs::symlink_metadata(&staging).is_ok_and(|m| m.is_dir())
        && std::fs::symlink_metadata(&tarball)
        .is_ok_and(|m| m.is_file() && m.len() == manifest.size)
        && archive::sha256_hex_of_file(&tarball)
            .is_ok_and(|hash| hash.eq_ignore_ascii_case(manifest.sha256.trim()));
    if !cached && staging.exists() {
        std::fs::remove_dir_all(&staging).map_err(|e| e.to_string())?;
    }
    std::fs::create_dir_all(&staging).map_err(|e| e.to_string())?;
    let mut keep_download = false;
    let result = async {
        let extracted = staging.join("root");
        if cached && extracted.try_exists().map_err(|e| e.to_string())? {
            std::fs::remove_dir_all(&extracted).map_err(|e| e.to_string())?;
        }
        let sources = if repairing { store.repair_sources(&manifest.version) } else {
            [store.current_version(), store.staged_version()].into_iter().flatten()
                .map(|version| store.version_dir(&version)).collect()
        };
        let advanced = matches!(&destination, Destination::Repair(head) if head != manifest);
        let origin = if advanced { incremental::Inventory::Installed(feed.url) }
            else { incremental::Inventory::Published(feed.url) };
        let incremental = !cached
            && option_env!("AQUILLA_ENABLE_INCREMENTAL") == Some("1")
            && incremental::reconstruct(Some(app), None, manifest, feed.key, origin, &sources, &cache, &extracted, |bytes| {
                space::require(app, &staging, bytes)
            }).await?;
        if !incremental {
            // Missing inventory or an uneconomical delta must wait for focus.
            if matches!(&destination, Destination::Background) && !cached { return Ok(None); }
            if advanced && !cached { return Err("no matching repair objects".into()); }
            if !cached {
                space::require(app, &staging, manifest.size)?;
                if matches!(&destination, Destination::Waiting) && !app.state::<crate::update_activity::Activity>().start_archive() {
                    return Ok(None);
                }
                fetch::download_to_file(&manifest.url, &tarball, manifest.size).await?;
            }
            let actual = archive::sha256_hex_of_file(&tarball)?;
            if !actual.eq_ignore_ascii_case(manifest.sha256.trim()) {
                return Err(format!("bundle sha256 mismatch: manifest {}, got {actual}", manifest.sha256));
            }
            let expanded = space::expanded(&tarball)?;
            if let Err(error) = space::require(app, &staging, expanded) {
                keep_download = true;
                return Err(error);
            }
            archive::extract_tar_gz(&tarball, &extracted)?;
        }
        // The index and full download share the same signed release identity.
        space::require(app, &staging, 0)?;
        let root = archive::locate_bundle_root(&extracted)?;
        if !declares_feature(&root, "verified-boot-v1") {
            return Err("bundle lacks verified boot support".into());
        }
        let info = BundleInfo { version: manifest.version.clone(), sha: manifest.sha.clone() };
        store::release::seal_tree(&root, manifest)?;
        // Checks are serialized. Re-read after a long transfer so a newly
        // published release cannot be missed while this operation owns the lock.
        keep_download = !incremental;
        let advertised = fetch::fetch_manifest(feed.url).await?;
        observe_release(app, store, feed, &advertised)?;
        keep_download = false;
        match destination {
            Destination::Waiting | Destination::Background | Destination::Manual => {
                feed.still_latest(store, manifest)?;
                store.stage(&info, &root)?;
            }
            Destination::Repair(head) => {
                feed.still_latest(store, &head)?;
                feed.finish_repair(store, &app.package_info().version.to_string(), manifest, &root)?;
            }
        }
        if let Err(err) = incremental::release_cache(&cache) {
            log::warn!("[hot_bundle] resume cleanup deferred: {err}");
        }
        Ok(Some(info))
    }
    .await;
    // While space is low, reuse only an archive matching the signed digest.
    if !keep_download {
        let _ = std::fs::remove_dir_all(&staging);
    }
    if matches!(&result, Ok(Some(_))) {
        let _ = app.emit("bundle://storage", 0u64);
    }
    result
}

/// Compiled in by the release workflow. Debug builds may also take it from the environment so
/// the channel can be exercised against a local manifest signed with a throwaway key.
fn public_key() -> Option<String> {
    #[cfg(debug_assertions)]
    if let Ok(key) = std::env::var("AQUILLA_BUNDLE_PUBKEY") {
        if !key.trim().is_empty() {
            return Some(key);
        }
    }
    option_env!("AQUILLA_BUNDLE_PUBKEY")
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(str::to_string)
}

fn manifest_url() -> String {
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("AQUILLA_BUNDLE_MANIFEST_URL") {
        if !url.trim().is_empty() {
            return url;
        }
    }
    option_env!("AQUILLA_BUNDLE_MANIFEST_URL")
        .unwrap_or(DEFAULT_MANIFEST_URL)
        .to_string()
}

/// The version of the assets compiled into this shell. The release workflow sets it to the
/// calver it publishes; without it we fall back to the shell version, which never matches a
/// manifest, so a fresh install downloads the latest bundle once.
fn embedded_version(app: &AppHandle) -> String {
    option_env!("AQUILLA_BUNDLE_VERSION")
        .map(str::to_string)
        .unwrap_or_else(|| app.package_info().version.to_string())
}

fn embedded_sha() -> &'static str {
    option_env!("AQUILLA_BUNDLE_SHA").unwrap_or("unknown")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_bundle_that_lists_a_feature_gets_it() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!declares_feature(dir.path(), "mac-titlebar-overlay"), "bundles from before the list");

        std::fs::write(dir.path().join(SHELL_FEATURES_FILE), "not json").unwrap();
        assert!(!declares_feature(dir.path(), "mac-titlebar-overlay"));

        std::fs::write(dir.path().join(SHELL_FEATURES_FILE), r#"["something-else"]"#).unwrap();
        assert!(!declares_feature(dir.path(), "mac-titlebar-overlay"));

        std::fs::write(dir.path().join(SHELL_FEATURES_FILE), r#"["mac-titlebar-overlay"]"#).unwrap();
        assert!(declares_feature(dir.path(), "mac-titlebar-overlay"));
    }
}
