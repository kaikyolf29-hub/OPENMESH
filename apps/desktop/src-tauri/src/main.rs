#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod catalog;
mod desktop;
mod engine;
mod process;
mod storage;
mod updates;

use serde::Deserialize;
use serde_json::Value;
use std::sync::{Mutex, OnceLock};
use tauri::{
    AppHandle, Manager, RunEvent, async_runtime,
    menu::{Menu, MenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use catalog::{CatalogInstall, CatalogQuery};
use desktop::{Desktop, ProviderInput, ServerAction};
use storage::Locale;
use updates::Updates;

pub type AppResult<T> = Result<T, &'static str>;
type DesktopState = Mutex<Desktop>;

async fn with_desktop<T: Send + 'static>(
    app: AppHandle,
    operation: impl FnOnce(&mut Desktop) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    async_runtime::spawn_blocking(move || {
        let state = app.state::<DesktopState>();
        let mut desktop = state.lock().map_err(|_| "service")?;
        operation(&mut desktop)
    })
    .await
    .map_err(|_| "service")?
}

#[tauri::command]
async fn snapshot(app: AppHandle) -> AppResult<Value> {
    let mut snapshot = with_desktop(app.clone(), |desktop| Ok(desktop.snapshot())).await?;
    let updates = app.state::<Updates>();
    snapshot["updateConfigured"] = Value::Bool(updates.configured);
    if let Ok(version) = updates.available.lock()
        && let Some(version) = version.as_ref()
    {
        snapshot["availableUpdate"] = Value::String(version.to_owned());
    }
    Ok(snapshot)
}

#[derive(Deserialize)]
struct ServerInput {
    action: ServerAction,
    port: u16,
}

#[tauri::command]
async fn server_control(app: AppHandle, input: ServerInput) -> AppResult<()> {
    with_desktop(app, move |desktop| {
        desktop.server_control(input.action, input.port)
    })
    .await
}

#[derive(Deserialize)]
struct LocaleInput {
    locale: Locale,
}

#[tauri::command]
async fn set_locale(app: AppHandle, input: LocaleInput) -> AppResult<()> {
    with_desktop(app.clone(), move |desktop| {
        desktop.persist_locale(input.locale)
    })
    .await?;
    if let Some(tray) = app.tray_by_id("openmesh") {
        let menu = tray_menu(&app, input.locale).map_err(|_| "service")?;
        tray.set_menu(Some(menu)).map_err(|_| "service")?;
    }
    Ok(())
}

#[tauri::command]
async fn save_provider(app: AppHandle, input: ProviderInput) -> AppResult<()> {
    with_desktop(app, move |desktop| desktop.save_provider(input)).await
}

#[derive(Deserialize)]
struct IdInput {
    id: String,
}

#[tauri::command]
async fn remove_provider(app: AppHandle, input: IdInput) -> AppResult<()> {
    with_desktop(app, move |desktop| desktop.remove_provider(&input.id)).await
}

#[derive(Deserialize)]
struct ProfileInput {
    id: String,
    profile: Value,
}

#[tauri::command]
async fn save_profile(app: AppHandle, input: ProfileInput) -> AppResult<()> {
    with_desktop(app, move |desktop| {
        desktop.save_profile(input.id, input.profile)
    })
    .await
}

#[tauri::command]
async fn list_catalog(app: AppHandle, input: CatalogQuery) -> AppResult<Vec<Value>> {
    with_desktop(app, move |desktop| catalog::list(desktop, input)).await
}

#[tauri::command]
async fn install_model(app: AppHandle, input: CatalogInstall) -> AppResult<()> {
    with_desktop(app, move |desktop| catalog::install(desktop, input)).await
}

#[tauri::command]
async fn prepare_engine(app: AppHandle) -> AppResult<()> {
    with_desktop(app, |desktop| desktop.prepare_engine()).await
}

#[derive(Deserialize)]
struct InspectorInput {
    method: String,
    path: String,
    #[serde(default)]
    query: serde_json::Map<String, Value>,
    body: Option<Value>,
}

#[tauri::command]
async fn inspector(app: AppHandle, input: InspectorInput) -> AppResult<Value> {
    let target = with_desktop(app, Desktop::inspector_target).await?;
    async_runtime::spawn_blocking(move || {
        target.call(
            &input.method,
            &input.path,
            &input.query,
            input.body.as_ref(),
        )
    })
    .await
    .map_err(|_| "service")?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrivacyInput {
    no_training: bool,
}

#[tauri::command]
async fn set_privacy(app: AppHandle, input: PrivacyInput) -> AppResult<()> {
    with_desktop(app, move |desktop| desktop.set_privacy(input.no_training)).await
}

#[tauri::command]
async fn generate_local_key(app: AppHandle) -> AppResult<Value> {
    with_desktop(app, Desktop::generate_key).await
}

#[tauri::command]
async fn revoke_local_key(app: AppHandle) -> AppResult<()> {
    with_desktop(app, Desktop::revoke_key).await
}

fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn t(locale: Locale, key: &str) -> String {
    static EN: OnceLock<Value> = OnceLock::new();
    static PT: OnceLock<Value> = OnceLock::new();
    let catalog = match locale {
        Locale::En => EN.get_or_init(|| {
            serde_json::from_str(include_str!("../../../../packages/i18n/locales/en.json"))
                .expect("English catalog")
        }),
        Locale::Pt => PT.get_or_init(|| {
            serde_json::from_str(include_str!("../../../../packages/i18n/locales/pt.json"))
                .expect("Portuguese catalog")
        }),
    };
    key.split('.')
        .try_fold(catalog, |node, part| node.get(part))
        .and_then(Value::as_str)
        .unwrap_or(key)
        .to_owned()
}

fn tray_menu(app: &AppHandle, locale: Locale) -> tauri::Result<Menu<tauri::Wry>> {
    MenuBuilder::new(app)
        .text("show", t(locale, "ui.app.show"))
        .separator()
        .text("start", t(locale, "ui.action.start"))
        .text("restart", t(locale, "ui.action.restart"))
        .text("stop", t(locale, "ui.action.stop"))
        .separator()
        .text("quit", t(locale, "ui.app.quit"))
        .build()
}

fn main() {
    let context = tauri::generate_context!();
    let configured = context.config().plugins.0.contains_key("updater");
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| show(app)));
    let builder = if configured {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    let app = builder
        .setup(move |app| {
            let data = app.path().app_local_data_dir()?;
            #[cfg(debug_assertions)]
            let data = std::env::var_os("OPENMESH_TEST_DATA_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(data);
            let core = app.path().resolve_external_bin("openmesh-core")?;
            let ignis = if cfg!(target_os = "macos") {
                None
            } else {
                Some(app.path().resolve_external_bin("openmesh-ignis")?)
            };
            let desktop = Desktop::new(data, core, ignis).map_err(std::io::Error::other)?;
            let menu = tray_menu(app.handle(), desktop.settings.locale)?;
            app.manage(Mutex::new(desktop));
            app.manage(Updates {
                configured,
                available: Mutex::new(None),
            });
            if configured {
                let handle = app.handle().clone();
                async_runtime::spawn(async move {
                    let _ = updates::check_update(handle).await;
                });
            }
            let mut tray = TrayIconBuilder::with_id("openmesh")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "show" => show(app),
                    "quit" => app.exit(0),
                    action @ ("start" | "restart" | "stop") => {
                        let action = match action {
                            "start" => ServerAction::Start,
                            "restart" => ServerAction::Restart,
                            _ => ServerAction::Stop,
                        };
                        let app = app.clone();
                        async_runtime::spawn(async move {
                            let _ = with_desktop(app, move |desktop| {
                                desktop.server_control(action, desktop.settings.port)
                            })
                            .await;
                        });
                    }
                    _ => (),
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            let handle = app.handle().clone();
            async_runtime::spawn_blocking(move || {
                let state = handle.state::<DesktopState>();
                if let Ok(mut desktop) = state.lock() {
                    let _ = desktop.start();
                }
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    let Ok(mut desktop) = state.lock() else { break };
                    if !desktop.supervise() {
                        break;
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                window.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            server_control,
            set_locale,
            save_provider,
            remove_provider,
            save_profile,
            list_catalog,
            install_model,
            prepare_engine,
            generate_local_key,
            revoke_local_key,
            inspector,
            set_privacy,
            updates::check_update,
            updates::install_update
        ])
        .build(context)
        .expect("initialize OpenMesh Desktop");
    app.run(|app, event| {
        if let RunEvent::Exit = event
            && let Some(state) = app.try_state::<DesktopState>()
            && let Ok(mut desktop) = state.lock()
        {
            desktop.shutdown();
        }
    });
}
