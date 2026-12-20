//! One policy for native startup, reconnect and webview requests. The shell
//! owns the deadline so reloading a background document never extends it.
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};
use tauri::{Manager, State, Window, WindowEvent};

const GRACE: Duration = Duration::from_secs(15 * 60);
const FULL_ARCHIVE_INTERVAL: Duration = Duration::from_secs(60 * 60);
const MIN_CHECK: Duration = Duration::from_secs(45);

#[derive(Clone, Copy)]
struct At(Instant, SystemTime);
impl At {
    fn now() -> Self {
        Self(Instant::now(), SystemTime::now())
    }
    // Some platforms pause the monotonic clock during sleep.
    fn elapsed(self, now: Self) -> Duration {
        now.0
            .saturating_duration_since(self.0)
            .max(now.1.duration_since(self.1).unwrap_or_default())
    }
}

#[derive(Default)]
struct Policy {
    epoch: u64,
    used: bool,
    focused: HashSet<String>,
    background: Option<At>,
    reported: bool,
    limited: bool,
    web_limited: bool,
    final_check: bool,
    last: [Option<At>; 2],
    last_archive: Option<At>,
}

#[derive(Default)]
pub struct Activity(Mutex<Policy>, tokio::sync::Notify);

#[derive(Clone, Copy)]
pub enum Source {
    Web,
    Native,
}

impl Policy {
    fn set_cost(&mut self, native: bool) -> bool {
        let limited = self.web_limited || native;
        if self.limited == limited { return false; }
        self.limited = limited;
        if !limited { self.last = [None, None]; }
        true
    }

    fn focus(&mut self, label: &str, focused: bool, now: At) {
        if focused {
            if self.focused.insert(label.to_owned()) {
                self.epoch = self.epoch.saturating_add(1);
                self.used = false;
            }
            self.background = None;
            self.final_check = false;
        } else if self.focused.remove(label) && self.focused.is_empty() {
            self.epoch = self.epoch.saturating_add(1);
            self.background = Some(now);
        }
    }

    fn transition(&self, kind: &str, now: At) -> Option<u64> {
        if !self.reported || self.epoch == 0 { return None; }
        match kind {
            "navigation" if self.focused.len() == 1 && self.focused.contains("main") => Some(self.epoch),
            "background" if self.focused.is_empty() && !self.used => {
                let elapsed = self.background?.elapsed(now);
                (Duration::from_secs(10)..GRACE).contains(&elapsed).then_some(self.epoch)
            }
            _ => None,
        }
    }

    fn start(&mut self, source: Source, now: At) -> bool {
        if self.focused.is_empty() || self.limited {
            return false;
        }
        let last = &mut self.last[source as usize];
        if last.is_some_and(|at| at.elapsed(now) < MIN_CHECK) {
            return false;
        }
        *last = Some(now);
        true
    }

    // Keep the previous hourly full-download cadence across webview reloads,
    // failed attempts and network changes. Metadata and objects stay independent.
    fn start_archive(&mut self, now: At) -> bool {
        if self.focused.is_empty() || self.limited
            || self.last_archive.is_some_and(|at| at.elapsed(now) < FULL_ARCHIVE_INTERVAL)
        {
            return false;
        }
        self.last_archive = Some(now);
        true
    }

    fn take_background_check(&mut self, now: At) -> bool {
        let Some(start) = self.background else {
            return false;
        };
        let elapsed = start.elapsed(now);
        if self.final_check
            || self.limited
            || elapsed < Duration::from_secs(600)
            || elapsed >= GRACE
        {
            return false;
        }
        self.final_check = true;
        true
    }

    fn may_continue(&self, now: At) -> bool {
        !self.limited
            && (!self.focused.is_empty()
                || self.background.is_some_and(|at| at.elapsed(now) < GRACE))
    }
}

impl Activity {
    pub fn start(&self, source: Source) -> bool {
        self.0
            .lock()
            .is_ok_and(|mut policy| policy.start(source, At::now()))
    }
    pub async fn wait_background_check(&self) {
        loop {
            self.1.notified().await;
            if !self
                .0
                .lock()
                .is_ok_and(|policy| policy.background.is_some())
            {
                continue;
            }
            tokio::select! {
                _ = self.1.notified() => {
                    // Recompute the deadline after a focus transition.
                    self.1.notify_one();
                }
                _ = tokio::time::sleep(Duration::from_secs(600)) => {
                    if self.0.lock().is_ok_and(|mut policy| policy.take_background_check(At::now())) {
                        return;
                    }
                }
            }
        }
    }

    fn focus(&self, policy: &mut Policy, label: &str, focused: bool) {
        let was_active = !policy.focused.is_empty();
        policy.focus(label, focused, At::now());
        if was_active == policy.focused.is_empty() {
            self.1.notify_one();
        }
    }

    pub fn may_download(&self, needs_report: bool) -> bool {
        if crate::network_cost::limited() { return false; }
        self.0.lock().is_ok_and(|policy| {
            (!needs_report || policy.reported) && !policy.limited && !policy.focused.is_empty()
        })
    }
    pub fn metered(&self) -> bool {
        self.0.lock().is_ok_and(|policy| {
            policy.reported && policy.limited && policy.focused.contains("main")
        })
    }

    pub fn start_archive(&self) -> bool {
        if crate::network_cost::limited() { return false; }
        self.0.lock().is_ok_and(|mut policy| policy.start_archive(At::now()))
    }

    // A final probe may become one incremental transfer only while the
    // original background interval is still open and the UI has reported.
    pub fn may_stage_background(&self) -> bool {
        !crate::network_cost::limited() && self.0.lock().is_ok_and(|policy| {
            policy.final_check && policy.reported && policy.focused.is_empty()
                && policy.may_continue(At::now())
        })
    }

    pub async fn paused(&self) {
        // Sample even when the SPA never provided a connectivity probe URL.
        while !crate::network_cost::limited() && self
            .0
            .lock()
            .is_ok_and(|policy| policy.may_continue(At::now()))
        {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
}

#[derive(serde::Deserialize)]
pub struct Transition { kind: String, epoch: u64 }

mod activation;

#[tauri::command]
pub fn desktop_transition(window: tauri::WebviewWindow, state: State<'_, Activity>, kind: String) -> Option<u64> {
    if !activation::enabled(&kind) || window.label() != "main" ||
        window.app_handle().webview_windows().len() != 1 { return None; }
    state.0.lock().ok()?.transition(&kind, At::now())
}

impl Activity {
    pub fn consume(&self, request: Transition) -> Result<(), String> {
        let mut policy = self.0.lock().map_err(|e| e.to_string())?;
        if !activation::enabled(&request.kind) ||
            policy.transition(&request.kind, At::now()) != Some(request.epoch) {
            return Err("refresh opportunity expired".into());
        }
        if request.kind == "background" { policy.used = true; }
        Ok(())
    }
}

pub fn track(window: &Window, event: &WindowEvent) {
    let focused = match event {
        WindowEvent::Focused(value) => *value,
        WindowEvent::Destroyed => false,
        _ => return,
    };
    let state = window.state::<Activity>();
    if let Ok(mut policy) = state.0.lock() {
        state.focus(&mut policy, window.label(), focused);
    };
}

// Check local cost independently of network probes even when the webview has been suspended.
pub fn refresh_cost(app: &tauri::AppHandle) {
    use tauri::Emitter;
    let native = crate::network_cost::limited();
    let state = app.state::<Activity>();
    if state.0.lock().is_ok_and(|mut policy| policy.set_cost(native)) {
        let _ = app.emit("update://cost", ());
    }
}

#[tauri::command]
pub async fn set_update_limit(
    window: tauri::WebviewWindow,
    state: State<'_, Activity>,
    limited: bool,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("only the main window supplies connection hints".into());
    }
    let focused = window.is_focused().map_err(|e| e.to_string())?;
    let native = crate::network_cost::limited();
    let mut policy = state.0.lock().map_err(|e| e.to_string())?;
    if !policy.reported {
        policy.last = [None, None];
    }
    state.focus(&mut policy, window.label(), focused);
    policy.reported = true;
    policy.web_limited = limited;
    policy.set_cost(native);
    Ok(policy.limited)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn after(at: At, seconds: u64) -> At {
        let delta = Duration::from_secs(seconds);
        At(at.0 + delta, at.1 + delta)
    }
    #[test]
    fn automatic_activation_requires_one_uninterrupted_background_period() {
        let now = At::now();
        let mut p = Policy { reported: true, ..Policy::default() };
        assert_eq!(p.transition("background", now), None);
        p.focus("main", true, now);
        assert_eq!(p.transition("navigation", now), Some(1));
        p.focus("about", true, now);
        p.focus("main", false, now);
        assert_eq!(p.transition("background", after(now, 30)), None);
        p.focus("about", false, now);
        assert_eq!(p.transition("background", after(now, 9)), None);
        assert_eq!(p.transition("background", after(now, 10)), Some(3));
        assert_eq!(p.transition("background", after(now, 900)), None);
        p.used = true;
        assert_eq!(p.transition("background", after(now, 899)), None);
        p.focus("main", true, after(now, 901));
        assert_eq!(p.transition("background", after(now, 902)), None);
    }
    #[test]
    fn either_cost_signal_stops_an_active_transfer_until_both_clear() {
        let mut policy = Policy::default();
        let now = At::now();
        policy.focus("main", true, now);
        assert!(policy.start(Source::Web, now));
        assert!(policy.set_cost(true));
        assert!(!policy.may_continue(now));
        assert!(!policy.start_archive(now));
        policy.web_limited = true;
        assert!(!policy.set_cost(false));
        assert!(!policy.start(Source::Native, now));
        assert!(!policy.may_continue(now));
        policy.web_limited = false;
        assert!(policy.set_cost(false));
        assert!(policy.start(Source::Web, now));
        assert!(!policy.set_cost(false));
        assert!(!policy.start(Source::Web, now));
    }

    #[test]
    fn final_transfer_requires_a_live_background_check_and_both_cost_signals_clear() {
        let activity = Activity::default();
        let now = At::now();
        let age = Duration::from_secs(602);
        let start = At(now.0, now.1 - age);
        activity.0.lock().unwrap().focus("main", true, start);
        activity.0.lock().unwrap().focus("main", false, start);
        assert!(!activity.may_stage_background());
        assert!(activity.0.lock().unwrap().take_background_check(now));
        assert!(!activity.may_stage_background());
        activity.0.lock().unwrap().reported = true;
        assert!(activity.may_stage_background());
        assert!(!activity.start_archive());
        activity.0.lock().unwrap().set_cost(true);
        assert!(!activity.may_stage_background());
        activity.0.lock().unwrap().set_cost(false);
        activity.0.lock().unwrap().background = Some(At(now.0, now.1 - GRACE));
        assert!(!activity.may_stage_background());
        activity.0.lock().unwrap().focus("main", true, now);
        activity.0.lock().unwrap().focus("main", false, now);
        assert!(!activity.may_stage_background());
    }

    #[test]
    fn minute_checks_cannot_trigger_a_full_download_storm() {
        let mut policy = Policy::default();
        let now = At::now();
        policy.focus("main", true, now);
        for minute in 0..(24 * 60) {
            let time = after(now, minute * 60);
            assert!(policy.start(Source::Web, time));
            assert_eq!(policy.start_archive(time), minute % 60 == 0);
            // A new document or a reconnect can reset metadata throttling.
            policy.last = [None, None];
            assert!(!policy.start_archive(time));
        }
    }

    #[test]
    fn full_download_rechecks_focus_and_metering_after_incremental_planning() {
        let mut policy = Policy::default();
        let now = At::now();
        policy.focus("main", true, now);
        assert!(policy.start(Source::Web, now));
        policy.focus("main", false, now);
        assert!(!policy.start_archive(now));
        policy.focus("main", true, now);
        policy.limited = true;
        assert!(!policy.start_archive(now));
        policy.limited = false;
        assert!(policy.start_archive(now));
        assert!(!policy.start_archive(after(now, 3599)));
        assert!(policy.start_archive(At(now.0, after(now, 3600).1)));
    }

    #[test]
    fn one_day_in_background_has_no_new_payloads_or_renewed_deadlines() {
        let mut policy = Policy::default();
        let now = At::now();
        assert!(!policy.start(Source::Web, now));
        policy.focus("main", true, now);
        assert!(policy.start(Source::Web, now));
        policy.focus("second", true, now);
        policy.focus("main", false, now);
        assert!(policy.start(Source::Web, after(now, 60)));
        policy.focus("second", false, after(now, 60));
        policy.focus("main", false, after(now, 600));
        assert!(!policy.take_background_check(after(now, 659)));
        assert!(policy.take_background_check(after(now, 660)));
        assert!(!policy.take_background_check(after(now, 720)));
        assert!(policy.may_continue(after(now, 959)));
        assert!(!policy.may_continue(after(now, 960)));
        assert!(!policy.may_continue(At(now.0, after(now, 960).1)));
        for hour in 1..=24 {
            assert!(!policy.start(Source::Web, after(now, hour * 3600)));
            assert!(!policy.start(Source::Native, after(now, hour * 3600)));
        }
        policy.focus("main", true, after(now, 86400));
        assert!(policy.start(Source::Web, after(now, 86400)));
    }

    #[test]
    fn a_capable_document_must_report_before_an_automatic_transfer() {
        let activity = Activity::default();
        activity.0.lock().unwrap().focus("main", true, At::now());
        assert!(!activity.may_download(true));
        assert!(activity.may_download(false));
        activity.0.lock().unwrap().reported = true;
        assert!(activity.may_download(true));
        activity.0.lock().unwrap().limited = true;
        assert!(!activity.may_download(true));
        assert!(!activity.may_download(false));
    }

    #[test]
    fn reconnect_storm_coalesces_and_metering_interrupts_both_sources() {
        let mut policy = Policy::default();
        let now = At::now();
        policy.focus("main", true, now);
        for source in [Source::Web, Source::Native] {
            assert!(policy.start(source, now));
            for i in 0..45 {
                assert!(!policy.start(source, after(now, i)))
            }
            assert!(policy.start(source, after(now, 60)));
        }
        policy.limited = true;
        assert!(!policy.may_continue(after(now, 61)));
        assert!(!policy.start(Source::Native, after(now, 120)));
        assert!(!policy.start(Source::Web, after(now, 120)));
    }
}
