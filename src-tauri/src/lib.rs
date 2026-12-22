mod about;
mod app_update;
mod update_activity;
mod auth;
mod connectivity;
mod network_cost;
mod fs_bridge;
mod hot_bundle;
mod keychain;
mod llm_proxy;
mod local_folder_sync;
mod paratext;
mod repo_root;
mod shutdown_guard;
mod titlebar;
mod zoom;

use llm_proxy::LlmConfig;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{Manager, WebviewWindowBuilder};

/// Installs rustls's stock aws-lc-rs provider once, before any reqwest client is built.
///
/// reqwest 0.12 with `rustls-tls-webpki-roots-no-provider` reads
/// `CryptoProvider::get_default()` and panics when it is unset. With
/// `prefer-post-quantum` that provider offers X25519MLKEM768 first and still
/// offers X25519, P-256, and P-384. This is not a custom group list.
/// `install_default` leaves a provider that is already installed.
pub(crate) fn install_default_tls_provider() {
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_default_tls_provider();
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_, _, _| {}))
        .manage(auth::GoogleCallback::default())
        // Managed before `setup` so the `app://` handler can find it on the first request.
        .manage(hot_bundle::HotBundleState::default())
        .manage(update_activity::Activity::default())
        .register_uri_scheme_protocol(hot_bundle::SCHEME, hot_bundle::serve_request)
        .register_uri_scheme_protocol(about::SCHEME, about::serve_request)
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());

    #[cfg(debug_assertions)]
    {
        builder = builder.plugin(
            tauri_plugin_mcp_bridge::Builder::new()
                .bind_address("127.0.0.1")
                .build(),
        );
    }

    // e2e/tauri/smoke.spec.ts's embedded WebDriver server. Gated behind the `e2e-webdriver`
    // Cargo feature (never enabled for the signed release binary tauri-action publishes).
    #[cfg(feature = "e2e-webdriver")]
    {
        builder = builder.plugin(tauri_plugin_wdio_webdriver::init());
    }

    builder
        .menu(about::build_menu)
        .on_menu_event(|app, event| {
            if !zoom::handle_menu_event(app, event.id().as_ref()) {
                about::handle_menu_event(app, event);
            }
        })
        .on_window_event(|window, event| {
            update_activity::track(window, event);
            hot_bundle::refresh::on_focus(window, event);
            shutdown_guard::handle_window_event(window, event);
        })
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            auth::setup_deep_link_handler(app)?;

            // Decide which bundle the `app://` scheme serves before any window asks for it.
            hot_bundle::prepare(app)?;
            // Label stays "main" so capabilities/default.json keeps applying.
            let main_window = WebviewWindowBuilder::new(app, "main", hot_bundle::window_url(app)?)
                .on_page_load(|window, payload| {
                    if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                        hot_bundle::new_document(window.app_handle());
                    }
                })
                .title("Aquilla")
                // Desktop-first default: fits a 13" laptop (1440x900 logical) with
                // room to spare, and sits above the SPA's tablet breakpoint.
                .inner_size(1280.0, 820.0)
                .min_inner_size(900.0, 600.0)
                .center()
                .resizable(true)
                // WebKit's default fully suspends a webview whose window is hidden
                // or minimized (~5 min in): timers stop, so queued offline edits
                // stop flushing until the user brings the window back. Throttle
                // keeps it running at the hidden-page timer clamp. macOS 14+ only;
                // ignored elsewhere.
                .background_throttling(BackgroundThrottlingPolicy::Throttle)
                // Cmd/Ctrl + "+" and the numpad keys; the View menu owns = - 0.
                .initialization_script(zoom::KEY_FALLBACK_SCRIPT);
            // macOS: drop the native title strip and let the SPA's top row be the
            // title bar, traffic lights floating over it. y=28 centres them on
            // AppShell's 52px header band; the SPA keeps that corner clear and
            // marks the drag regions (src/hooks/useMacTitlebarOverlay.ts).
            // Note `y` is not the buttons' top edge: tao sizes the title-bar
            // container to button height + y and the buttons keep their own
            // offset in it. Measured on macOS 26: y=28 puts their centre at
            // 26px, the header band's midline; y=20 left them ~8px high.
            // Only when the bundle being served declares it handles all that: a
            // downloaded bundle can predate this shell (titlebar::OVERLAY_FEATURE).
            #[cfg(target_os = "macos")]
            let main_window = if hot_bundle::serves_feature(app.handle(), titlebar::OVERLAY_FEATURE) {
                main_window
                    .title_bar_style(tauri::TitleBarStyle::Overlay)
                    .hidden_title(true)
                    .traffic_light_position(tauri::LogicalPosition::new(16.0, 28.0))
                    .initialization_script(titlebar::OVERLAY_FLAG_SCRIPT)
            } else {
                main_window
            };
            main_window.build()?;
            zoom::setup(app.handle());
            hot_bundle::start(app.handle());

            connectivity::start_connectivity_loop(app.handle().clone());

            let llm_config = LlmConfig::default();
            let router = llm_proxy::build_router(llm_config.clone());
            tauri::async_runtime::spawn(async move {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:49152")
                    .await
                    .expect("failed to bind axum server");
                axum::serve(listener, router)
                    .await
                    .expect("axum server error");
            });
            app.manage(llm_config);
            app.manage(shutdown_guard::ShutdownGuardState::new());
            app.manage(app_update::AppUpdateState::default());
            app.manage(paratext::ParatextWatchers::default());
            app.manage(local_folder_sync::LocalFolderWatchers::default());

            Ok(())
        })
        .invoke_handler({
            #[cfg(feature = "e2e-webdriver")]
            {
                tauri::generate_handler![
                    fs_bridge::fs_read_file,
                    fs_bridge::fs_write_file,
                    fs_bridge::fs_unlink,
                    fs_bridge::fs_mkdir,
                    fs_bridge::fs_rmdir,
                    fs_bridge::fs_readdir,
                    fs_bridge::fs_stat,
                    fs_bridge::fs_reset_repo,
                    keychain::get_token,
                    keychain::set_token,
                    keychain::clear_token,
                    titlebar::titlebar_double_click,
                    zoom::zoom_step,
                    keychain::get_refresh_token,
                    auth::open_auth_browser,
                    auth::cancel_auth_browser,
                    auth::take_google_callback,
                    auth::google_login_supported,
                    auth::google_private_session_supported,
                    auth::simulate_deep_link_callback,
                    connectivity::get_connectivity,
                    connectivity::set_connectivity_probe_url,
                    connectivity::connectivity_hint,
                    llm_proxy::set_llm_config,
                    llm_proxy::get_llm_config,
                    shutdown_guard::confirm_offline_shutdown,
                    shutdown_guard::restart_app,
                    update_activity::desktop_transition,
                    update_activity::set_update_limit,
                    hot_bundle::metered::metered_bundle,
                    app_update::download_app_update,
                    app_update::check_installer_space,
                    app_update::space::update_space_report,
                    app_update::install_app_update,
                    paratext::paratext_discover,
                    paratext::paratext_user_roots,
                    paratext::paratext_add_root,
                    paratext::paratext_remove_root,
                    paratext::paratext_read_file,
                    paratext::paratext_hash_file,
                    paratext::paratext_write_book,
                    paratext::paratext_write_notes,
                    paratext::paratext_watch,
                    paratext::paratext_unwatch,
                    paratext::paratext_is_running,
                    local_folder_sync::local_folder_list,
                    local_folder_sync::local_folder_read,
                    local_folder_sync::local_folder_write,
                    local_folder_sync::local_folder_watch,
                    local_folder_sync::local_folder_unwatch,
                    hot_bundle::refresh::can_refresh_bundle,
                    hot_bundle::refresh::refresh_bundle,
                    hot_bundle::check_bundle_update,
                    hot_bundle::bundle_booted,
                    hot_bundle::bundle_storage_wait,
                    hot_bundle::get_bundle_status,
                ]
            }
            #[cfg(not(feature = "e2e-webdriver"))]
            {
                tauri::generate_handler![
                    fs_bridge::fs_read_file,
                    fs_bridge::fs_write_file,
                    fs_bridge::fs_unlink,
                    fs_bridge::fs_mkdir,
                    fs_bridge::fs_rmdir,
                    fs_bridge::fs_readdir,
                    fs_bridge::fs_stat,
                    fs_bridge::fs_reset_repo,
                    keychain::get_token,
                    keychain::set_token,
                    keychain::clear_token,
                    titlebar::titlebar_double_click,
                    zoom::zoom_step,
                    keychain::get_refresh_token,
                    auth::open_auth_browser,
                    auth::cancel_auth_browser,
                    auth::take_google_callback,
                    auth::google_login_supported,
                    auth::google_private_session_supported,
                    connectivity::get_connectivity,
                    connectivity::set_connectivity_probe_url,
                    connectivity::connectivity_hint,
                    llm_proxy::set_llm_config,
                    llm_proxy::get_llm_config,
                    shutdown_guard::confirm_offline_shutdown,
                    shutdown_guard::restart_app,
                    update_activity::desktop_transition,
                    update_activity::set_update_limit,
                    hot_bundle::metered::metered_bundle,
                    app_update::download_app_update,
                    app_update::check_installer_space,
                    app_update::space::update_space_report,
                    app_update::install_app_update,
                    paratext::paratext_discover,
                    paratext::paratext_user_roots,
                    paratext::paratext_add_root,
                    paratext::paratext_remove_root,
                    paratext::paratext_read_file,
                    paratext::paratext_hash_file,
                    paratext::paratext_write_book,
                    paratext::paratext_write_notes,
                    paratext::paratext_watch,
                    paratext::paratext_unwatch,
                    paratext::paratext_is_running,
                    local_folder_sync::local_folder_list,
                    local_folder_sync::local_folder_read,
                    local_folder_sync::local_folder_write,
                    local_folder_sync::local_folder_watch,
                    local_folder_sync::local_folder_unwatch,
                    hot_bundle::refresh::can_refresh_bundle,
                    hot_bundle::refresh::refresh_bundle,
                    hot_bundle::check_bundle_update,
                    hot_bundle::bundle_booted,
                    hot_bundle::bundle_storage_wait,
                    hot_bundle::get_bundle_status,
                ]
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(shutdown_guard::handle_run_event);
}

#[cfg(test)]
mod tests {
    use super::install_default_tls_provider;

    #[test]
    fn desktop_http_client_prefers_hybrid_and_keeps_classical_groups() {
        install_default_tls_provider();
        reqwest::Client::builder()
            .build()
            .expect("desktop reqwest client builds with the process TLS provider");
        let provider = rustls::crypto::CryptoProvider::get_default().expect("tls provider installed");
        let groups: Vec<_> = provider.kx_groups.iter().map(|group| group.name()).collect();
        assert_eq!(groups.first().copied(), Some(rustls::NamedGroup::X25519MLKEM768));
        for classical in [
            rustls::NamedGroup::X25519,
            rustls::NamedGroup::secp256r1,
            rustls::NamedGroup::secp384r1,
        ] {
            assert!(groups.contains(&classical), "{classical:?} missing from {groups:?}");
        }
    }
}
