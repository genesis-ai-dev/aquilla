fn main() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        cc::Build::new()
            .file("src/mac_google.m")
            .file("src/mac_network_cost.m")
            .flag("-fobjc-arc")
            .compile("mac_google");
        println!("cargo:rustc-link-lib=framework=AuthenticationServices");
        println!("cargo:rerun-if-changed=src/mac_google.m");
        println!("cargo:rustc-link-lib=framework=Network");
        println!("cargo:rerun-if-changed=src/mac_network_cost.m");
    }
    // tauri-build 2.7 links Common Controls v6 only into app binaries. The
    // library tests also link native dialogs and otherwise fail before main.
    // Remove when upgrading to tauri-build >= 2.8 (tauri-apps/tauri#16320).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
        && std::env::var("PROFILE").as_deref() == Ok("debug")
    {
        let manifest = std::env::current_dir()
            .unwrap()
            .join("windows-test.manifest");
        println!("cargo:rerun-if-changed=windows-test.manifest");
        tauri_build::try_build(
            tauri_build::Attributes::new()
                .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest()),
        )
        .expect("configure Tauri for Windows debug builds");
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    } else {
        tauri_build::build()
    }
}
