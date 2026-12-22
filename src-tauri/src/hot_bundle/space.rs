//! Check the actual staging filesystem, including the caller's quota.
use std::path::Path;
use tauri::Emitter;

pub(crate) const RESERVE: u64 = 128 * 1024 * 1024;
const MAX_EXPANDED: u64 = 2 * 1024 * 1024 * 1024;

#[cfg(unix)]
pub(crate) fn available(dir: &Path) -> Option<u64> {
    let stat = rustix::fs::statvfs(dir).ok()?;
    (stat.f_frsize > 0)
        .then_some(stat.f_frsize)?
        .checked_mul(stat.f_bavail)
}

#[cfg(windows)]
pub(crate) fn available(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // SAFETY: path is NUL terminated, free is writable and both optional totals are null.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != 0).then_some(free)
}

fn missing(needed: u64, free: Option<u64>) -> Option<u64> {
    Some(needed.saturating_sub(free?))
}

pub fn require(app: &tauri::AppHandle, dir: &Path, bytes: u64) -> Result<(), String> {
    let shortage = missing(bytes.saturating_add(RESERVE), available(dir));
    if shortage != Some(0) {
        let _ = app.emit("bundle://storage", shortage);
        return Err("insufficient or unknown space on the application data drive".into());
    }
    Ok(())
}

// Measure the signed archive before extraction. Allow for allocation rounding
// and directory entries, and bound both the decompressed stream and entry count.
pub fn expanded(path: &Path) -> Result<u64, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    expanded_reader(file)
}

pub(crate) fn expanded_reader(file: impl std::io::Read) -> Result<u64, String> {
    use std::io::Read;
    let decoder = flate2::read::GzDecoder::new(file);
    let mut tar = tar::Archive::new(decoder.take(MAX_EXPANDED + 1));
    let mut total = 0u64;
    for entry in tar.entries().map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        total = total.saturating_add(entry.size()).saturating_add(8192);
        if total > MAX_EXPANDED {
            return Err("expanded desktop archive exceeds limit".into());
        }
    }
    if tar.into_inner().limit() == 0 {
        return Err("invalid expanded desktop archive".into());
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capacity_is_rechecked_without_sharing_other_volume_space() {
        assert_eq!(missing(350, Some(120)), Some(230));
        assert_eq!(missing(350, None), None);
        assert_eq!(missing(350, Some(350)), Some(0));
        assert_eq!(missing(120, Some(350)), Some(0));
        assert!(available(tempfile::tempdir().unwrap().path()).is_some());
    }

    #[test]
    fn checks_uncompressed_size_including_file_overhead() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.gz");
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
            std::fs::File::create(&path).unwrap(),
            flate2::Compression::default(),
        ));
        let mut header = tar::Header::new_gnu();
        header.set_size(100000);
        header.set_cksum();
        tar.append_data(&mut header, "index.html", std::io::repeat(0).take(100000))
            .unwrap();
        tar.into_inner().unwrap().finish().unwrap();
        assert_eq!(expanded(&path).unwrap(), 108192);
        std::fs::write(&path, b"bad").unwrap();
        assert!(expanded(&path).is_err());
    }

    use std::io::Read;
}
