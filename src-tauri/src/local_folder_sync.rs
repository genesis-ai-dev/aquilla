//! Native local-folder sync commands for Tauri desktop.
//!
//! Generalized counterpart to `paratext.rs` for any user-linked project folder:
//! - Safe relative-path resolution (rejects `..`, absolute paths, symlink escapes).
//! - Directory listing with hidden/temp/output-prefix filtering.
//! - Atomic writes (write temp file in same directory -> rename) for translation write-back.
//! - `notify`-backed live watcher with 350 ms debounce emitting `"local-folder:changed"`.

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

#[derive(Default)]
pub struct LocalFolderWatchers(Mutex<HashMap<PathBuf, RecommendedWatcher>>);

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LocalFolderEntry {
    pub rel_path: String,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct LocalFolderChangedEvent {
    root_path: String,
    rel_paths: Vec<String>,
}

const DEBOUNCE_WINDOW: Duration = Duration::from_millis(350);

fn canon(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn validate_root(root_path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(root_path);
    if !p.is_dir() {
        return Err(format!("ENOENT: folder does not exist: {root_path}"));
    }
    Ok(canon(&p))
}

fn safe_rel_join(root: &Path, rel_path: &str) -> Result<PathBuf, String> {
    let normalized = rel_path.replace('\\', "/");
    let rel = Path::new(&normalized);
    if rel.is_absolute() {
        return Err(format!("EACCES: absolute path not allowed: {rel_path}"));
    }
    let mut joined = root.to_path_buf();
    let mut has_component = false;
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                joined.push(seg);
                has_component = true;
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("EACCES: path escapes root: {rel_path}"));
            }
        }
    }
    if !has_component {
        return Err("EINVAL: empty relative path".to_string());
    }
    // If target already exists, confirm symlink resolution stays within root.
    if joined.exists() {
        let resolved = canon(&joined);
        if !resolved.starts_with(root) {
            return Err(format!("EACCES: symlink escapes root: {rel_path}"));
        }
    }
    Ok(joined)
}

fn is_ignored_name(name: &str) -> bool {
    if name.starts_with('.') || name.starts_with("~$") {
        return true;
    }
    matches!(name, "node_modules" | "__MACOSX" | "Thumbs.db" | "desktop.ini")
        || name.ends_with(".tmp")
        || name.ends_with(".part")
        || name.ends_with(".crdownload")
        || name.ends_with('~')
        || name.contains(".aquilla.tmp.")
}

fn is_ignored_rel(rel_posix: &str, ignore_prefix: Option<&str>) -> bool {
    if rel_posix.is_empty() {
        return true;
    }
    for seg in rel_posix.split('/') {
        if seg.is_empty() || is_ignored_name(seg) {
            return true;
        }
    }
    if let Some(prefix) = ignore_prefix {
        let p = prefix.trim_matches('/');
        if !p.is_empty() && (rel_posix == p || rel_posix.starts_with(&format!("{p}/"))) {
            return true;
        }
    }
    false
}

fn to_posix_rel(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let mut parts = Vec::new();
    for comp in rel.components() {
        if let Component::Normal(seg) = comp {
            parts.push(seg.to_string_lossy().into_owned());
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn walk_dir_sync(
    root: &Path,
    dir: &Path,
    include_subfolders: bool,
    ignore_prefix: Option<&str>,
    out: &mut Vec<LocalFolderEntry>,
) -> Result<(), String> {
    let rd = std::fs::read_dir(dir).map_err(|e| format!("EIO: read_dir {dir:?}: {e}"))?;
    for entry_res in rd {
        let Ok(entry) = entry_res else { continue };
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else { continue };
        // Do not follow symlinks into arbitrary parts of the filesystem.
        if file_type.is_symlink() {
            continue;
        }
        let Some(rel_posix) = to_posix_rel(root, &path) else { continue };
        if is_ignored_rel(&rel_posix, ignore_prefix) {
            continue;
        }
        if file_type.is_dir() {
            if include_subfolders {
                let _ = walk_dir_sync(root, &path, include_subfolders, ignore_prefix, out);
            }
        } else if file_type.is_file() {
            let Ok(md) = entry.metadata() else { continue };
            let mtime_ms = md
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            out.push(LocalFolderEntry {
                rel_path: rel_posix,
                size: md.len(),
                mtime_ms,
            });
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn local_folder_list(
    root_path: String,
    include_subfolders: bool,
    ignore_prefix: Option<String>,
) -> Result<Vec<LocalFolderEntry>, String> {
    tokio::task::spawn_blocking(move || {
        let root = validate_root(&root_path)?;
        let mut out = Vec::new();
        walk_dir_sync(&root, &root, include_subfolders, ignore_prefix.as_deref(), &mut out)?;
        out.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
        Ok(out)
    })
    .await
    .map_err(|e| format!("EIO: task join: {e}"))?
}

#[tauri::command]
pub async fn local_folder_read(root_path: String, rel_path: String) -> Result<Vec<u8>, String> {
    tokio::task::spawn_blocking(move || {
        let root = validate_root(&root_path)?;
        let full = safe_rel_join(&root, &rel_path)?;
        std::fs::read(&full).map_err(|e| format!("EIO: read {rel_path}: {e}"))
    })
    .await
    .map_err(|e| format!("EIO: task join: {e}"))?
}

#[tauri::command]
pub async fn local_folder_write(
    root_path: String,
    rel_path: String,
    data: Vec<u8>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let root = validate_root(&root_path)?;
        let full = safe_rel_join(&root, &rel_path)?;
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("EIO: mkdir {parent:?}: {e}"))?;
            let resolved_parent = canon(parent);
            if !resolved_parent.starts_with(&root) {
                return Err(format!("EACCES: target parent escapes root: {rel_path}"));
            }
        }
        // Atomic write via sibling temp file + rename so readers never see partial files
        // and the watcher ignores `.aquilla.tmp.*`.
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let pid = std::process::id();
        let file_name = full
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("export");
        let tmp_name = format!(".{file_name}.aquilla.tmp.{pid}.{ts}");
        let tmp_path = full.with_file_name(tmp_name);
        std::fs::write(&tmp_path, &data).map_err(|e| format!("EIO: write temp {rel_path}: {e}"))?;
        if let Err(err) = std::fs::rename(&tmp_path, &full) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("EIO: rename {rel_path}: {err}"));
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("EIO: task join: {e}"))?
}

fn run_debounce_loop(
    app: AppHandle,
    original_root_path: String,
    rx: mpsc::Receiver<String>,
) {
    while let Ok(first) = rx.recv() {
        let mut batch = HashSet::new();
        batch.insert(first);
        while let Ok(more) = rx.recv_timeout(DEBOUNCE_WINDOW) {
            batch.insert(more);
        }
        let mut rel_paths: Vec<String> = batch.into_iter().collect();
        rel_paths.sort();
        let _ = app.emit(
            "local-folder:changed",
            LocalFolderChangedEvent {
                root_path: original_root_path.clone(),
                rel_paths,
            },
        );
    }
}

#[tauri::command]
pub async fn local_folder_watch(
    app: AppHandle,
    watchers: State<'_, LocalFolderWatchers>,
    root_path: String,
    include_subfolders: bool,
    ignore_prefix: Option<String>,
) -> Result<(), String> {
    let root = validate_root(&root_path)?;
    let mut map = watchers
        .0
        .lock()
        .map_err(|_| "EIO: local folder watcher lock poisoned".to_string())?;
    // Replace any existing watcher for this root so config changes (include_subfolders, ignore_prefix) take effect.
    map.remove(&root);

    let (tx, rx) = mpsc::channel::<String>();
    let root_for_cb = root.clone();
    let ignore_for_cb = ignore_prefix.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(ev) = res {
            for p in ev.paths {
                let Some(rel_posix) = to_posix_rel(&root_for_cb, &p) else { continue };
                if is_ignored_rel(&rel_posix, ignore_for_cb.as_deref()) {
                    continue;
                }
                let _ = tx.send(rel_posix);
            }
        }
    })
    .map_err(|e| format!("EIO: watcher: {e}"))?;

    let mode = if include_subfolders {
        RecursiveMode::Recursive
    } else {
        RecursiveMode::NonRecursive
    };
    watcher
        .watch(&root, mode)
        .map_err(|e| format!("EIO: watch {root:?}: {e}"))?;

    std::thread::spawn(move || run_debounce_loop(app, root_path, rx));
    map.insert(root, watcher);
    Ok(())
}

#[tauri::command]
pub async fn local_folder_unwatch(
    watchers: State<'_, LocalFolderWatchers>,
    root_path: String,
) -> Result<(), String> {
    let key = canon(Path::new(&root_path));
    let mut map = watchers
        .0
        .lock()
        .map_err(|_| "EIO: local folder watcher lock poisoned".to_string())?;
    map.remove(&key);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_parent_escape_and_absolute_paths() {
        let root = PathBuf::from("/tmp/aquilla-test-root");
        assert!(safe_rel_join(&root, "../secret.txt").is_err());
        assert!(safe_rel_join(&root, "a/../../secret.txt").is_err());
        assert!(safe_rel_join(&root, "/etc/passwd").is_err());
        assert!(safe_rel_join(&root, "").is_err());
        assert_eq!(
            safe_rel_join(&root, "translations/genesis_fr.usfm").unwrap(),
            root.join("translations").join("genesis_fr.usfm")
        );
    }

    #[test]
    fn ignores_output_prefix_and_temp_files() {
        assert!(is_ignored_rel("translations/gen_fr.usfm", Some("translations")));
        assert!(is_ignored_rel("~$draft.docx", Some("translations")));
        assert!(is_ignored_rel(".git/HEAD", Some("translations")));
        assert!(is_ignored_rel(".gen.usfm.aquilla.tmp.123.456", Some("translations")));
        assert!(!is_ignored_rel("books/01GEN.usfm", Some("translations")));
    }
}
