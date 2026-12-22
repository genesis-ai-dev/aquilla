//! Explicit approval for one web release on a limited connection.
//! The frontend supplies no download URL or network-policy override.
use super::*;
use crate::update_activity::Activity;
use serde::Deserialize;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Offer {
    version: String,
    signature: String,
    bytes: u64,
}

fn offer(release: &manifest::Manifest, incremental: bool) -> Offer {
    // Upper bound on successful response bodies from click to staging:
    // two manifests plus at most one inventory, its signature and an archive.
    // The incremental reader only chooses object downloads below archive cost.
    let inventory = if incremental { 2 * 1024 * 1024 + 64 } else { 0 };
    Offer {
        version: release.version.clone(),
        signature: release.signature.clone(),
        bytes: release.size + 2 * 64 * 1024 + inventory,
    }
}

#[tauri::command]
pub async fn metered_bundle(
    window: tauri::WebviewWindow,
    approved: Option<Offer>,
) -> Result<Option<Offer>, String> {
    if window.label() != "main" || option_env!("AQUILLA_ENABLE_METERED_DOWNLOAD") != Some("1") {
        return Ok(None);
    }
    let app = window.app_handle();
    let activity = app.state::<Activity>();
    if !activity.metered() {
        return Ok(None);
    }
    let state = app.state::<HotBundleState>();
    let _checking = state
        .checking
        .try_lock()
        .map_err(|_| "update check in progress")?;
    let store = state.store()?;
    let Some(key) = public_key() else {
        return Ok(None);
    };
    let url = manifest_url();
    let embedded = embedded_version(app);
    let shell = app.package_info().version.to_string();
    if !store.can_switch() || !state.boot.lock().map_err(|e| e.to_string())?.confirmed {
        return Ok(None);
    }
    if !matches!(
        app.state::<crate::app_update::AppUpdateState>()
            .incoming()
            .await,
        crate::app_update::Incoming::None
    ) {
        return Ok(None);
    }
    let feed = store::release::Feed {
        url: &url,
        key: &key,
        embedded: &embedded,
    };
    let release = fetch::fetch_manifest(&url).await?;
    observe_release(app, store, &feed, &release)?;
    if store.staged_version().as_ref() == Some(&release.version) {
        if feed.verify_waiting(store, &shell).is_ok() {
            if let Some(info) = store.info(&release.version) {
                let _ = app.emit(EVENT_STAGED, StagedBundle::from(info));
            }
            return Ok(None);
        }
        store.forget_waiting()?;
    }
    if manifest::shell_meets_floor(&shell, &release.min_shell_version).is_err()
        || store.is_quarantined(&release.version)
        || store.current_version().as_ref() == Some(&release.version)
        || (store.served_version()?.is_none()
            && (embedded == release.version || embedded_sha() == release.sha))
    {
        return Ok(None);
    }
    let next = offer(
        &release,
        option_env!("AQUILLA_ENABLE_INCREMENTAL") == Some("1"),
    );
    // Metadata checks never transfer payloads. A changed release requires a
    // fresh click, including releases of equal or smaller size.
    if approved.as_ref() != Some(&next) {
        return Ok(Some(next));
    }
    if !activity.metered() || !window.is_focused().unwrap_or(false) {
        return Err("download deferred".into());
    }
    let info = download_and_stage(app, store, &release, &feed, Destination::Manual)
        .await?
        .ok_or("download deferred")?;
    let _ = app.emit(EVENT_STAGED, StagedBundle::from(info));
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn consent_covers_the_exact_signed_release_and_all_payloads() {
        let release = manifest::tests::signed_manifest(&manifest::tests::test_key());
        let signed = offer(&release, true);
        assert_eq!(signed.bytes, release.size + 2 * 65536 + 2097152 + 64);
        assert_ne!(signed, offer(&release, false));
        let mut changed = release.clone();
        changed.signature.push('x');
        assert_ne!(signed, offer(&changed, true));
        changed = release.clone();
        changed.size += 1;
        assert_ne!(signed, offer(&changed, true));
        changed = release;
        changed.version.push('1');
        assert_ne!(signed, offer(&changed, true));
    }
}
