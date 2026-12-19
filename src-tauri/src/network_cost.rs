//! Read only the OS cost signal. Missing profiles or unsupported APIs do
//! not imply metering. A webview Save Data hint is evaluated separately.
pub(crate) fn limited() -> bool {
    !cfg!(test) && option_env!("AQUILLA_ENABLE_METERED_DOWNLOAD") == Some("1") && platform_limited()
}

#[cfg(target_os = "macos")]
fn platform_limited() -> bool {
    extern "C" {
        fn aquilla_limited_path() -> bool;
    }
    // SAFETY: the linked monitor returns a C bool from an atomic load. It
    // requires no caller-owned memory and initializes once across threads.
    unsafe { aquilla_limited_path() }
}

#[cfg(target_os = "linux")]
fn platform_limited() -> bool {
    use gio::prelude::NetworkMonitorExt;
    gio::NetworkMonitor::default().is_network_metered()
}

#[cfg(target_os = "windows")]
fn platform_limited() -> bool {
    use windows::Networking::Connectivity::{NetworkCostType, NetworkInformation};
    let Ok(cost) = NetworkInformation::GetInternetConnectionProfile()
        .and_then(|profile| profile.GetConnectionCost())
    else {
        return false;
    };
    matches!(
        cost.NetworkCostType(),
        Ok(NetworkCostType::Fixed | NetworkCostType::Variable)
    ) || cost.Roaming().unwrap_or(false)
        || cost.OverDataLimit().unwrap_or(false)
        || cost.ApproachingDataLimit().unwrap_or(false)
        || cost.BackgroundDataUsageRestricted().unwrap_or(false)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn platform_limited() -> bool {
    false
}
