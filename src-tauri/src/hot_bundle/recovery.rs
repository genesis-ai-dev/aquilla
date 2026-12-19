//! Read-only release discovery before boot. A timeout says nothing about
//! whether a migration succeeded, and never authorizes an install or reload.
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

use super::{fetch, manifest::Manifest, manifest_url, public_key, HotBundleState};

#[derive(Default)]
pub(super) struct Attempts(AtomicU64);

impl Attempts {
    fn begin(&self) -> u64 {
        self.0.fetch_add(1, Ordering::AcqRel).wrapping_add(1)
    }
    fn current(&self, attempt: u64) -> bool {
        self.0.load(Ordering::Acquire) == attempt
    }
    pub(super) fn confirmed(&self) {
        self.begin();
    }
}

fn delay(attempt: usize, seed: u32) -> Duration {
    let seconds = [10u64, 60, 300].get(attempt).copied().unwrap_or(900);
    Duration::from_millis(seconds * 1000 + u64::from(seed) % (seconds * 100))
}

fn inspect(feed: &str, key: &str, release: &Manifest) -> Result<(), String> {
    release.verify_signature(key)?;
    let channel = feed.strip_suffix("/latest.json").ok_or("invalid channel")?;
    if release.schema != 1
        || !channel.starts_with("https://")
        || release.version.len() != 13
        || !release.version.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 4 | 7 | 10) {
                b == b'.'
            } else {
                b.is_ascii_digit()
            }
        })
        || release.url != format!("{channel}/{}/bundle.tar.gz", release.version)
        || release.sha256.len() != 64
        || !release.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        || release.size == 0
        || release.size > 512 * 1024 * 1024
        || semver::Version::parse(&release.min_shell_version).is_err()
    {
        return Err("unexpected recovery metadata".into());
    }
    Ok(())
}

pub(super) fn watch(app: &AppHandle) {
    let Some(key) = public_key() else {
        return;
    };
    let app = app.clone();
    let attempt = app.state::<HotBundleState>().recovery.begin();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<HotBundleState>();
        let feed = manifest_url();
        let mut last = None;
        for index in 0.. {
            let jitter = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .subsec_nanos();
            tokio::time::sleep(delay(index, jitter)).await;
            if !state.recovery.current(attempt) {
                return;
            }
            // Only foreground metadata checks. No auth, project or DB access.
            let Some(window) = app.get_webview_window("main") else {
                continue;
            };
            if !window.is_focused().unwrap_or(false) {
                continue;
            }
            let Ok(_checking) = state.checking.try_lock() else {
                continue;
            };
            let Ok(release) = fetch::fetch_manifest(&feed).await else {
                continue;
            };
            if !state.recovery.current(attempt) {
                return;
            }
            if inspect(&feed, &key, &release).is_ok() && last.as_ref() != Some(&release.signature) {
                // No claim that this release is a fix, compatible or newer.
                log::info!("[hot_bundle] ordinary signed release reachable while awaiting boot");
                last = Some(release.signature);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::manifest::tests::{pubkey_hex, signed_manifest, test_key};
    use super::*;
    #[test]
    fn offline_probe_delays_are_bounded_and_do_not_authorize_repair() {
        for (n, expected) in [10, 60, 300, 900, 900].into_iter().enumerate() {
            assert_eq!(delay(n, 0), Duration::from_secs(expected));
            assert!(delay(n, u32::MAX).as_millis() < u128::from(expected) * 1100);
        }
        let attempts = Attempts::default();
        let stale = attempts.begin();
        let active = attempts.begin();
        assert!(!attempts.current(stale));
        attempts.confirmed();
        assert!(!attempts.current(active));
    }
    #[test]
    fn detection_requires_the_normal_key_and_exact_channel() {
        let mut manifest = signed_manifest(&test_key());
        let key = pubkey_hex(&test_key());
        let feed = "https://example.test/production/latest.json";
        inspect(feed, &key, &manifest).unwrap();
        assert!(inspect("https://example.test/dev/latest.json", &key, &manifest).is_err());
        manifest.size += 1;
        assert!(inspect(feed, &key, &manifest).is_err());
    }
}
