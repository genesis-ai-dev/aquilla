//! Online/offline probe behind the desktop app's connectivity chip.
//!
//! The probe target is supplied by the SPA (`set_connectivity_probe_url`, called
//! with its `VITE_AUTH_BASE`) rather than hardcoded, because "is the network up"
//! is not the question the UI is really asking — "can this build reach the
//! backend it was built against" is. A hardcoded `https://api.aquilla.app` made
//! every dev/staging/self-hosted build report PRODUCTION's health: block
//! `api.dev.aquilla.app` and a dev build still cheerfully says "online" while
//! nothing syncs. Until the SPA supplies a URL the state stays `Unknown`, which
//! surfaces as `null` to JS and renders no chip at all — an honest "don't know"
//! instead of a guess.

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::RwLock;
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::sync::Notify;

const UNKNOWN: u8 = 0;
const ONLINE: u8 = 1;
const OFFLINE: u8 = 2;

/// Starts `UNKNOWN`: no probe has completed, so the app must not claim either
/// way. The previous `AtomicBool::new(true)` meant the first ten seconds of
/// every launch asserted "online" with nothing behind it.
static STATE: AtomicU8 = AtomicU8::new(UNKNOWN);

/// API base the SPA was built against, or `None` before it has booted.
static PROBE_URL: RwLock<Option<String>> = RwLock::new(None);

// Cost is a local OS read. Keep it independent of internet reachability.
const HEALTH_INTERVAL: Duration = Duration::from_secs(300);
static WAKE: Notify = Notify::const_new();
static RECENT: RwLock<Option<Instant>> = RwLock::new(None);

fn retry_delay(failures: u32) -> Duration {
    Duration::from_secs(match failures {
        0 => HEALTH_INTERVAL.as_secs(),
        1 => 5,
        2 => 10,
        3 => 20,
        4 => 40,
        _ => 60,
    })
}

#[tauri::command]
pub fn connectivity_hint(kind: String) {
    let online = STATE.load(Ordering::Relaxed) == ONLINE;
    match kind.as_str() {
        "success" if online => {
            if let Ok(mut recent) = RECENT.write() {
                *recent = Some(Instant::now());
            }
            return;
        }
        "focus" if online && recent_within(Duration::from_secs(60)) => return,
        "failure" | "sync-failure" if !online => return, // Already backing off.
        "sync-open" if online => return,
        "success" | "failure" | "focus" | "network" | "sync-failure" | "sync-open" => {
            WAKE.notify_one()
        }
        _ => (),
    }
}

fn recent_within(duration: Duration) -> bool {
    RECENT
        .read()
        .is_ok_and(|last| last.is_some_and(|at| at.elapsed() < duration))
}

// A successful identity request moves the next check to five minutes
// after that request. Skipping a whole interval could nearly double the gap.
fn next_check(failures: u32, recent_age: Option<Duration>) -> Duration {
    if failures == 0 {
        if let Some(age) = recent_age {
            return HEALTH_INTERVAL.saturating_sub(age);
        }
    }
    retry_delay(failures)
}

fn recent_age() -> Option<Duration> {
    RECENT
        .read()
        .ok()
        .and_then(|last| last.map(|at| at.elapsed()))
}

fn probe_url() -> Option<String> {
    PROBE_URL.read().ok().and_then(|u| u.clone())
}

/// Called by the SPA at boot with the API base from `VITE_AUTH_BASE`.
/// Idempotent — re-setting the same URL is a no-op for the loop.
/// True advertises that the loop verifies identity JSON, so the webview
/// can reuse the result for background AI availability checks.
#[tauri::command]
pub fn set_connectivity_probe_url(url: String) -> bool {
    let trimmed = url.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return false;
    }
    if let Ok(mut slot) = PROBE_URL.write() {
        if slot.as_ref() != Some(&trimmed) {
            *slot = Some(trimmed);
            STATE.store(UNKNOWN, Ordering::Relaxed);
            WAKE.notify_one();
        }
        return true;
    }
    false
}

pub async fn check_connectivity_once(url: &str) -> bool {
    crate::install_default_tls_provider();
    let client = match reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    let Ok(response) = client
        .get(format!("{url}/api/v2/health"))
        .header("Cache-Control", "no-store")
        .send()
        .await
    else {
        return false;
    };
    if response.status() != reqwest::StatusCode::OK {
        return false;
    }
    let Ok(body) = response.json::<serde_json::Value>().await else {
        return false;
    };
    body["ok"] == true && body["name"] == "aquilla-identity"
}

/// `None` until the first probe completes — see the module comment. JS reads
/// this as `null` and treats it as "unknown" (`useConnectivity`).
#[tauri::command]
pub async fn get_connectivity() -> Option<bool> {
    match STATE.load(Ordering::Relaxed) {
        ONLINE => Some(true),
        OFFLINE => Some(false),
        _ => None,
    }
}

fn state_for(online: bool) -> u8 {
    if online {
        ONLINE
    } else {
        OFFLINE
    }
}

// True when a freshly-observed state differs from the previously recorded one,
// i.e. the loop should emit `connectivity://changed`. Split out of
// `start_connectivity_loop` so the edge-detection is testable without a
// `tauri::AppHandle` or the sleep/network round trip. The first real reading
// always differs from `UNKNOWN`, so it is always announced.
fn state_changed(prev: u8, next: u8) -> bool {
    prev != next
}

pub fn start_connectivity_loop(app: tauri::AppHandle) {
    let cost_app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            crate::update_activity::refresh_cost(&cost_app);
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    });
    tauri::async_runtime::spawn(async move {
        let mut failures = 0_u32;
        let mut last_attempt: Option<Instant> = None;
        loop {
            // Notify retains one permit even when the SPA boots first.
            tokio::select! {
                _ = WAKE.notified() => (),
                _ = tokio::time::sleep(next_check(failures, recent_age())) => {
                    if failures == 0 && recent_within(HEALTH_INTERVAL) { continue }
                }
            }
            // Coalesce focus storms and requests from multiple windows.
            if let Some(at) = last_attempt {
                tokio::time::sleep(Duration::from_secs(3).saturating_sub(at.elapsed())).await;
            }
            let Some(url) = probe_url() else { continue };
            last_attempt = Some(Instant::now());
            let online = check_connectivity_once(&url).await;
            let Ok(configured) = PROBE_URL.read() else {
                continue;
            };
            if configured.as_ref() != Some(&url) {
                continue;
            }
            failures = if online {
                0
            } else {
                failures.saturating_add(1)
            };
            if let Ok(mut recent) = RECENT.write() {
                *recent = online.then(Instant::now);
            }
            let prev = STATE.swap(state_for(online), Ordering::Relaxed);
            drop(configured);
            if state_changed(prev, state_for(online)) {
                if online {
                    crate::update_activity::refresh_cost(&app);
                }
                let _ = app.emit(
                    "connectivity://changed",
                    serde_json::json!({ "online": online }),
                );
                // The launch check covers UNKNOWN→ONLINE; this is the reconnect case.
                if prev == OFFLINE && online {
                    crate::hot_bundle::on_online(app.clone());
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traffic_postpones_only_the_remaining_health_interval() {
        assert_eq!(
            next_check(0, Some(Duration::from_secs(299))),
            Duration::from_secs(1)
        );
        assert_eq!(
            next_check(0, Some(Duration::from_secs(301))),
            Duration::ZERO
        );
        assert_eq!(
            next_check(1, Some(Duration::from_secs(1))),
            Duration::from_secs(5)
        );
    }

    #[test]
    fn healthy_fallback_is_infrequent_and_failed_checks_back_off() {
        assert_eq!(retry_delay(0).as_secs(), 300);
        assert_eq!(
            [1, 2, 3, 4, 5, u32::MAX].map(|n| retry_delay(n).as_secs()),
            [5, 10, 20, 40, 60, 60]
        );
    }

    #[tokio::test]
    async fn only_accepts_identity_health() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/identity", server.local_addr().unwrap());
        let task = std::thread::spawn(move || {
            for (status, body) in [
                ("200 OK", r#"{"ok":true,"name":"aquilla-identity"}"#),
                (
                    "503 Unavailable",
                    r#"{"ok":true,"name":"aquilla-identity"}"#,
                ),
                ("200 OK", "<html>sign in</html>"),
                ("200 OK", r#"{"ok":true}"#),
            ] {
                let (mut socket, _) = server.accept().unwrap();
                let mut request = [0; 2048];
                let n = socket.read(&mut request).unwrap();
                assert!(request[..n].starts_with(b"GET /identity/api/v2/health "));
                write!(
                    socket,
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        for expected in [true, false, false, false] {
            assert_eq!(check_connectivity_once(&url).await, expected);
        }
        task.join().unwrap();
    }

    #[test]
    fn state_changed_detects_transitions_both_ways() {
        assert!(state_changed(ONLINE, OFFLINE));
        assert!(state_changed(OFFLINE, ONLINE));
    }

    #[test]
    fn state_changed_is_false_when_unchanged() {
        assert!(!state_changed(ONLINE, ONLINE));
        assert!(!state_changed(OFFLINE, OFFLINE));
    }

    #[test]
    fn first_reading_after_unknown_is_always_announced() {
        assert!(state_changed(UNKNOWN, ONLINE));
        assert!(state_changed(UNKNOWN, OFFLINE));
    }

    #[test]
    fn set_probe_url_trims_trailing_slashes_and_ignores_empty() {
        set_connectivity_probe_url("https://api.example.test/".to_string());
        assert_eq!(probe_url().as_deref(), Some("https://api.example.test"));

        // An empty value must not clear a good URL — a misconfigured build
        // should keep probing the last known host rather than go Unknown.
        set_connectivity_probe_url("   ".to_string());
        assert_eq!(probe_url().as_deref(), Some("https://api.example.test"));
    }
}
