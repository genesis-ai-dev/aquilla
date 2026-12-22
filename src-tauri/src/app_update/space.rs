//! Native downloads stay in memory. Measure installed bytes after signature
//! verification and poll only filesystem counters while the offer is waiting.
use crate::hot_bundle::space::{available, expanded_reader, RESERVE};
use std::path::{Path, PathBuf};

pub(super) struct Plan {
    install: u64,
    temporary: u64,
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Drive {
    Application,
    Temporary,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Shortage {
    drive: Drive,
    bytes: Option<u64>,
}

fn check(drive: Drive, needed: u64, free: Option<u64>) -> Option<Shortage> {
    let bytes = free.map(|n| needed.saturating_add(RESERVE).saturating_sub(n));
    (bytes != Some(0)).then_some(Shortage { drive, bytes })
}

impl Plan {
    pub(super) fn measure(bytes: &[u8]) -> Result<Self, String> {
        let size = bytes.len() as u64;
        if size == 0 {
            return Err("empty native installer".into());
        }
        if cfg!(target_os = "macos") || (cfg!(target_os = "linux") && bytes.starts_with(&[31, 139]))
        {
            return Ok(Self {
                install: expanded_reader(bytes)?,
                temporary: 0,
            });
        }
        if cfg!(target_os = "linux") && bytes.starts_with(b"\x7fELF") {
            return Ok(Self {
                install: size,
                temporary: 0,
            });
        }
        // Opaque package-manager and Windows payloads do not expose a
        // trusted unpacked size. Budget for expansion and temporary copies.
        Ok(Self {
            install: size.saturating_mul(4),
            temporary: size.saturating_mul(2),
        })
    }

    fn evaluate(
        &self,
        installed: Option<u64>,
        temporary: Option<u64>,
        shared: bool,
    ) -> Option<Shortage> {
        if self.temporary == 0 {
            return check(Drive::Application, self.install, installed);
        }
        let peak = self.install.saturating_add(self.temporary);
        check(
            Drive::Application,
            if shared { peak } else { self.install },
            installed,
        )
        .or_else(|| {
            check(
                Drive::Temporary,
                if shared { peak } else { self.temporary },
                temporary,
            )
        })
    }

    pub(super) fn shortage(&self, app: &tauri::AppHandle) -> Option<Shortage> {
        let dir = install_dir(app);
        let free = dir.as_deref().and_then(available);
        if self.temporary == 0 {
            return self.evaluate(free, None, false);
        }
        let tmp = std::env::temp_dir();
        // If volume identity is uncertain, reserve the combined peak on both.
        let shared = dir
            .as_deref()
            .and_then(|p| same_volume(p, &tmp))
            .unwrap_or(true);
        self.evaluate(free, available(&tmp), shared)
    }

    pub(super) fn require(&self, app: &tauri::AppHandle) -> Result<(), String> {
        if self.shortage(app).is_some() {
            return Err("insufficient or unknown native installation space".into());
        }
        Ok(())
    }
}

fn install_dir(_app: &tauri::AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        if let Some(image) = _app.env().appimage {
            return PathBuf::from(image).parent().map(Path::to_path_buf);
        }
    }
    std::env::current_exe()
        .ok()?
        .parent()
        .map(Path::to_path_buf)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VolumeReport {
    id: &'static str,
    label: &'static str,
    free_bytes: Option<u64>,
}

// No private paths cross IPC. The caller checks the reserve here, and the
// native installer rechecks actual costs per volume before replacing files.
#[tauri::command]
pub(crate) fn update_space_report(app: tauri::AppHandle) -> Vec<VolumeReport> {
    use tauri::Manager;
    let data = app.path().app_data_dir().ok();
    let install = install_dir(&app);
    let mut reports = vec![
        VolumeReport {
            id: "bundles",
            label: "Aquilla’s data drive",
            free_bytes: data.as_deref().and_then(available),
        },
        VolumeReport {
            id: "application",
            label: "Aquilla’s installation drive",
            free_bytes: install.as_deref().and_then(available),
        },
    ];
    #[cfg(target_os = "linux")]
    let uses_temp = app.env().appimage.is_none();
    #[cfg(not(target_os = "linux"))]
    let uses_temp = cfg!(windows);
    if uses_temp {
        reports.push(VolumeReport {
            id: "temporary",
            label: "the temporary files drive",
            free_bytes: available(&std::env::temp_dir()),
        });
    }
    reports
}

#[cfg(unix)]
fn same_volume(a: &Path, b: &Path) -> Option<bool> {
    use std::os::unix::fs::MetadataExt;
    Some(a.metadata().ok()?.dev() == b.metadata().ok()?.dev())
}

#[cfg(windows)]
fn same_volume(a: &Path, b: &Path) -> Option<bool> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
    };
    fn id(path: &Path) -> Option<[u16; 64]> {
        let wide: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut mount = vec![0u16; 32768];
        let mut name = [0u16; 64];
        // SAFETY: the input is NUL terminated and each output buffer's
        // capacity is supplied in UTF-16 code units. Both calls are synchronous.
        unsafe {
            if GetVolumePathNameW(wide.as_ptr(), mount.as_mut_ptr(), mount.len() as u32) == 0
                || GetVolumeNameForVolumeMountPointW(
                    mount.as_ptr(),
                    name.as_mut_ptr(),
                    name.len() as u32,
                ) == 0
            {
                return None;
            }
        }
        Some(name)
    }
    Some(id(a)? == id(b)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn compressed_native_archive_is_measured_from_verified_memory() {
        let mut archive = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::default(),
        ));
        let mut header = tar::Header::new_gnu();
        header.set_size(200_000);
        header.set_cksum();
        archive
            .append_data(
                &mut header,
                "Aquilla.app/Contents/MacOS/app",
                std::io::repeat(0).take(200_000),
            )
            .unwrap();
        let bytes = archive.into_inner().unwrap().finish().unwrap();
        let plan = Plan::measure(&bytes).unwrap();
        assert_eq!(plan.install, 208_192);
        assert_eq!(plan.temporary, 0);
        assert!(Plan::measure(&bytes[..4]).is_err());
        use std::io::Read;
    }

    #[test]
    fn separate_temp_quota_blocks_and_recovers_without_a_new_download() {
        let mb = 1_000_000;
        let plan = Plan {
            install: 500 * mb,
            temporary: 350 * mb - RESERVE,
        };
        let enough = Some(900 * mb);
        assert_eq!(
            plan.evaluate(enough, Some(120 * mb), false),
            Some(Shortage {
                drive: Drive::Temporary,
                bytes: Some(230 * mb)
            })
        );
        assert_eq!(
            plan.evaluate(enough, None, false),
            Some(Shortage {
                drive: Drive::Temporary,
                bytes: None
            })
        );
        assert_eq!(plan.evaluate(enough, Some(350 * mb), false), None);
        assert!(plan.evaluate(None, enough, false).is_some());
    }

    #[test]
    fn shared_space_is_not_counted_twice_and_reserve_is_charged_once() {
        let plan = Plan {
            install: 300,
            temporary: 200,
        };
        let free = Some(RESERVE + 400);
        assert_eq!(plan.evaluate(free, free, false), None);
        assert_eq!(
            plan.evaluate(free, free, true),
            Some(Shortage {
                drive: Drive::Application,
                bytes: Some(100)
            })
        );
        assert_eq!(
            plan.evaluate(Some(RESERVE + 500), Some(RESERVE + 500), true),
            None
        );
        assert!(Plan::measure(&[]).is_err());
        let root = tempfile::tempdir().unwrap();
        assert_eq!(same_volume(root.path(), root.path()), Some(true));
    }

    #[test]
    fn same_volume_archive_does_not_require_unrelated_temp_space() {
        let plan = Plan {
            install: 200,
            temporary: 0,
        };
        assert_eq!(plan.evaluate(Some(RESERVE + 200), None, true), None);
        assert_eq!(
            plan.evaluate(Some(RESERVE + 199), None, true)
                .unwrap()
                .bytes,
            Some(1)
        );
    }
}
