// Download and install are split so the install can wait for the offline queue to drain.
pub(crate) mod space;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::shutdown_guard::{self, ShutdownGuardState};

/// Unbounded, a stalled fetch holds `downloading` and blocks every later check.
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
/// Measured since the last chunk, so slow-but-moving downloads still finish.
const DOWNLOAD_STALL_TIMEOUT: Duration = Duration::from_secs(120);
const DOWNLOAD_STALL_POLL: Duration = Duration::from_secs(5);

type Hashes = std::collections::HashSet<String>;

fn coalesce() -> bool {
    option_env!("AQUILLA_ENABLE_INSTALLER_REUSE") == Some("1")
        && option_env!("AQUILLA_ENABLE_INCREMENTAL") == Some("1")
}

pub(crate) enum Incoming {
    None,
    Hold,
    Verified(Arc<Hashes>),
}

impl AppUpdateState {
    pub(crate) async fn incoming(&self) -> Incoming {
        if !coalesce() { return Incoming::None; }
        // Both timers often fire together. A try_lock here would repeatedly
        // skip web checks even when no new native installer exists.
        let Ok(_lock) = tokio::time::timeout(Duration::from_secs(5), self.downloading.lock()).await
            else { return Incoming::Hold; };
        let Ok(ready) = self.ready.lock() else { return Incoming::Hold; };
        match ready.as_ref() {
            None => Incoming::None,
            Some(Installer { hints: None, .. }) => Incoming::Hold,
            Some(Installer { hints: Some(hashes), .. }) => Incoming::Verified(Arc::clone(hashes)),
        }
    }
}

struct Installer {
    update: Update,
    bytes: Vec<u8>,
    plan: space::Plan,
    hints: Option<Arc<Hashes>>,
}

#[tauri::command]
pub fn check_installer_space(
    app: AppHandle,
    state: State<'_, AppUpdateState>,
    version: String,
) -> Result<Option<space::Shortage>, String> {
    let slot = state.ready.lock().map_err(|e| e.to_string())?;
    let installer = slot.as_ref().filter(|i| i.update.version == version)
        .ok_or("installer changed")?;
    Ok(installer.plan.shortage(&app))
}

#[derive(Default)]
pub struct AppUpdateState {
    ready: Mutex<Option<Installer>>,
    /// Overlapping calls (one per reconnect) wait and reuse the result instead of re-downloading.
    downloading: tokio::sync::Mutex<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedUpdate {
    version: String,
    notes: Option<String>,
    checks_storage: bool,
}

impl From<&Update> for DownloadedUpdate {
    fn from(update: &Update) -> Self {
        Self {
            version: update.version.clone(),
            notes: update.body.clone(),
            checks_storage: true,
        }
    }
}

// Do not replace verified bytes with the same release, a downgrade or an
// invalid version. Ignore build metadata when comparing native versions.
fn newer(candidate: &str, ready: Option<&str>) -> bool {
    let Ok(candidate) = semver::Version::parse(candidate) else { return false; };
    ready.is_none_or(|installed| semver::Version::parse(installed)
        .is_ok_and(|old| candidate.cmp_precedence(&old).is_gt()))
}

/// Keep the last verified offer until a newer installer finishes downloading.
#[tauri::command]
pub async fn download_app_update(
    app: AppHandle,
    state: State<'_, AppUpdateState>,
) -> Result<Option<DownloadedUpdate>, String> {
    let _downloading = state.downloading.lock().await;
    let waiting = state.ready.lock().map_err(|e| e.to_string())?.as_ref()
        .map(|i| DownloadedUpdate::from(&i.update));
    match refresh_installer(&app, &state, waiting.as_ref().map(|info| info.version.as_str())).await {
        Ok(replacement) => Ok(replacement.or(waiting)),
        Err(error) if waiting.is_some() => {
            log::warn!("[app_update] keeping previous installer after check failed: {error}");
            Ok(waiting)
        }
        Err(error) => Err(error),
    }
}

async fn refresh_installer(app: &AppHandle, state: &AppUpdateState, waiting: Option<&str>) -> Result<Option<DownloadedUpdate>, String> {
    let activity = app.state::<crate::update_activity::Activity>();
    if !activity.start(crate::update_activity::Source::Native) { return Ok(None); }
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = tokio::time::timeout(CHECK_TIMEOUT, updater.check())
        .await
        .map_err(|_| "update check timed out".to_string())?
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    if !activity.may_download(crate::hot_bundle::serves_feature(app, "update-activity-v1")) { return Ok(None); }
    if !newer(&update.version, waiting) { return Ok(None); }
    let bytes = tokio::select! {
        biased;
        _ = activity.paused() => return Ok(None),
        result = download_unless_stalled(&update) => result?,
    };
    // The updater has already verified the installer. A missing or invalid
    // inventory must never make that installer unavailable.
    let hints = if coalesce() {
        crate::hot_bundle::installer::lookup(&update.version, &bytes).await.map(Arc::new)
    } else { None };
    let plan = space::Plan::measure(&bytes)?;
    let info = DownloadedUpdate::from(&update);
    *state.ready.lock().map_err(|e| e.to_string())? = Some(Installer { update, bytes, plan, hints });
    Ok(Some(info))
}

/// Returning early drops `download`, which cancels the request.
async fn download_unless_stalled(update: &Update) -> Result<Vec<u8>, String> {
    let last_progress = Arc::new(Mutex::new(Instant::now()));
    let on_chunk = {
        let last_progress = Arc::clone(&last_progress);
        move |_: usize, _: Option<u64>| {
            if let Ok(mut at) = last_progress.lock() {
                *at = Instant::now();
            }
        }
    };
    let download = update.download(on_chunk, || {});
    tokio::pin!(download);
    loop {
        tokio::select! {
            result = &mut download => return result.map_err(|e| e.to_string()),
            _ = tokio::time::sleep(DOWNLOAD_STALL_POLL) => {
                let idle = last_progress.lock().map(|at| at.elapsed()).unwrap_or_default();
                if idle >= DOWNLOAD_STALL_TIMEOUT {
                    return Err(format!("update download stalled for {}s", idle.as_secs()));
                }
            }
        }
    }
}

/// The document invokes this only after a positive, durable store shutdown.
#[tauri::command]
pub fn install_app_update(
    app: AppHandle,
    window: tauri::WebviewWindow,
    confirmed_version: String,
    update_state: State<'_, AppUpdateState>,
    guard_state: State<'_, ShutdownGuardState>,
) -> Result<(), String> {
    // Keep the exact verified offer until installation succeeds. On error
    // the document reopens the current UI without restarting the process.
    let slot = update_state.ready.lock().map_err(|e| e.to_string())?;
    let Installer { update, bytes, plan, .. } = slot.as_ref().ok_or("missing installer")?;
    if update.version != confirmed_version {
        return Err("downloaded installer changed".into());
    }
    plan.require(&app)?;
    shutdown_guard::prepare_update(&guard_state, &window, || {
        update.install(bytes).map_err(|_| "native update installation failed".to_string())
    })?;
    drop(slot);
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_newer_native_releases_replace_downloaded_bytes() {
        assert!(newer("0.2.4", None));
        assert!(newer("0.2.10", Some("0.2.5")));
        assert!(!newer("0.2.4", Some("0.2.5")));
        assert!(!newer("0.2.5+rebuilt", Some("0.2.5")));
        assert!(!newer("0.2.5-rc.1", Some("0.2.5")));
        assert!(!newer("broken", Some("0.2.5")));
    }
}
