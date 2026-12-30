//! Browser-style page zoom for the main window: View › Zoom In / Zoom Out / Actual Size
//! on Cmd/Ctrl + `=` / `-` / `0`, the same steps Chrome uses, remembered across launches.
//!
//! A menu item takes one accelerator, so `KEY_FALLBACK_SCRIPT` catches the spellings it
//! can't (`Cmd/Ctrl + Shift + =`, i.e. "+", and the numpad keys) and calls `zoom_step`.
//!
//! Each key press must reach exactly one of the two:
//! - macOS and Linux: the OS menu sees the key before the webview, so `=` / `-` / `0` work
//!   while the caret is in the editor and never reach the page.
//! - Windows: accelerators are translated in this process's message loop, but WebView2 takes
//!   keyboard input in its own process. While the page has focus the menu never sees the key,
//!   so there the script handles `=` / `-` / `0` too. When a native window has focus instead,
//!   the menu gets the key and the page doesn't.

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Manager, Runtime, Wry};

const MAIN_WINDOW: &str = "main";
const ZOOM_IN_ID: &str = "aquilla-zoom-in";
const ZOOM_OUT_ID: &str = "aquilla-zoom-out";
const ZOOM_RESET_ID: &str = "aquilla-zoom-reset";
const STORE_FILE: &str = "zoom-level";

/// Chrome's zoom ladder.
const LEVELS: [f64; 17] = [
    0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
];
const DEFAULT_LEVEL: f64 = 1.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    In,
    Out,
    Reset,
}

impl Step {
    fn from_menu_id(id: &str) -> Option<Self> {
        match id {
            ZOOM_IN_ID => Some(Self::In),
            ZOOM_OUT_ID => Some(Self::Out),
            ZOOM_RESET_ID => Some(Self::Reset),
            _ => None,
        }
    }
}

/// The level one step from `current`. A level off the ladder (an edited file)
/// moves to the nearest rung in that direction.
pub fn next_level(current: f64, step: Step) -> f64 {
    const EPS: f64 = 1e-6;
    match step {
        Step::Reset => DEFAULT_LEVEL,
        Step::In => LEVELS
            .iter()
            .copied()
            .find(|l| *l > current + EPS)
            .unwrap_or(LEVELS[LEVELS.len() - 1]),
        Step::Out => LEVELS
            .iter()
            .rev()
            .copied()
            .find(|l| *l < current - EPS)
            .unwrap_or(LEVELS[0]),
    }
}

fn parse_level(raw: &str) -> Option<f64> {
    let level: f64 = raw.trim().parse().ok()?;
    let (min, max) = (LEVELS[0], LEVELS[LEVELS.len() - 1]);
    (level.is_finite() && (min..=max).contains(&level)).then_some(level)
}

/// Current level, shared by the menu handler and the command.
pub struct ZoomState(Mutex<f64>);

fn store_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(STORE_FILE))
}

fn load_level<R: Runtime>(app: &AppHandle<R>) -> f64 {
    store_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| parse_level(&raw))
        .unwrap_or(DEFAULT_LEVEL)
}

fn save_level<R: Runtime>(app: &AppHandle<R>, level: f64) {
    let Some(path) = store_path(app) else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(err) = std::fs::write(&path, level.to_string()) {
        log::warn!("[zoom] failed to save level: {err}");
    }
}

/// Registers the state and applies the saved level. Call after the main window is built.
pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    let level = load_level(app);
    app.manage(ZoomState(Mutex::new(level)));
    if (level - DEFAULT_LEVEL).abs() > f64::EPSILON {
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            if let Err(err) = window.set_zoom(level) {
                log::warn!("[zoom] failed to restore level: {err}");
            }
        }
    }
}

fn apply<R: Runtime>(app: &AppHandle<R>, step: Step) -> Result<f64, String> {
    let state = app.state::<ZoomState>();
    let mut current = state.0.lock().map_err(|e| e.to_string())?;
    let level = next_level(*current, step);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        window.set_zoom(level).map_err(|e| e.to_string())?;
    }
    *current = level;
    save_level(app, level);
    Ok(level)
}

/// Menu-event hook; returns false for ids that aren't ours.
pub fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let Some(step) = Step::from_menu_id(id) else {
        return false;
    };
    if let Err(err) = apply(app, step) {
        log::warn!("[zoom] {err}");
    }
    true
}

/// `step` is "in", "out" or "reset". Returns the new level.
#[tauri::command]
pub fn zoom_step(app: AppHandle, step: String) -> Result<f64, String> {
    let step = match step.as_str() {
        "in" => Step::In,
        "out" => Step::Out,
        "reset" => Step::Reset,
        other => return Err(format!("unknown zoom step: {other}")),
    };
    apply(&app, step)
}

/// Adds the zoom items to the menu's View submenu (macOS's default menu has one),
/// or adds a View submenu before Window where there is none.
pub fn add_to_menu(app: &AppHandle, menu: &Menu<Wry>) -> tauri::Result<()> {
    let zoom_in = MenuItem::with_id(app, ZOOM_IN_ID, "Zoom In", true, Some("CmdOrCtrl+="))?;
    let zoom_out = MenuItem::with_id(app, ZOOM_OUT_ID, "Zoom Out", true, Some("CmdOrCtrl+-"))?;
    let reset = MenuItem::with_id(app, ZOOM_RESET_ID, "Actual Size", true, Some("CmdOrCtrl+0"))?;

    let existing_view = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(sub) if sub.text().ok().as_deref() == Some("View") => Some(sub),
        _ => None,
    });
    if let Some(view) = existing_view {
        view.prepend_items(&[
            &reset,
            &zoom_in,
            &zoom_out,
            &PredefinedMenuItem::separator(app)?,
        ])?;
        return Ok(());
    }

    let view = Submenu::with_items(app, "View", true, &[&reset, &zoom_in, &zoom_out])?;
    let window_pos = menu
        .items()?
        .iter()
        .position(|item| item.id() == WINDOW_SUBMENU_ID);
    match window_pos {
        Some(pos) => menu.insert(&view, pos)?,
        None => menu.append(&view)?,
    }
    Ok(())
}

/// Runs before page scripts on every load: the zoom keys the menu accelerators don't get
/// (see the module docs). The argument is `menuMissesItsKeys`.
#[cfg(windows)]
pub const KEY_FALLBACK_SCRIPT: &str = concat!("(", include_str!("zoom_keys.js"), ")(true);");
#[cfg(not(windows))]
pub const KEY_FALLBACK_SCRIPT: &str = concat!("(", include_str!("zoom_keys.js"), ")(false);");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_through_the_ladder() {
        assert_eq!(next_level(1.0, Step::In), 1.1);
        assert_eq!(next_level(1.0, Step::Out), 0.9);
        assert_eq!(next_level(1.75, Step::Reset), 1.0);
    }

    #[test]
    fn clamps_at_the_ends() {
        assert_eq!(next_level(5.0, Step::In), 5.0);
        assert_eq!(next_level(0.25, Step::Out), 0.25);
    }

    #[test]
    fn off_ladder_levels_snap_toward_the_step() {
        assert_eq!(next_level(1.2, Step::In), 1.25);
        assert_eq!(next_level(1.2, Step::Out), 1.1);
    }

    #[test]
    fn parse_rejects_garbage_and_out_of_range() {
        assert_eq!(parse_level("1.25\n"), Some(1.25));
        assert_eq!(parse_level("nope"), None);
        assert_eq!(parse_level("NaN"), None);
        assert_eq!(parse_level("9"), None);
        assert_eq!(parse_level("0.1"), None);
    }

    // What the script does with each key: src/lib/offline/desktop-zoom-keys.test.ts.
    #[test]
    fn the_page_takes_the_menu_keys_only_on_windows() {
        let expected = if cfg!(windows) {
            ")(true);"
        } else {
            ")(false);"
        };
        assert!(KEY_FALLBACK_SCRIPT.ends_with(expected));
    }
}
