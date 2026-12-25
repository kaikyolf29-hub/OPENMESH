#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod catalog;
mod cloud;
mod desktop;
mod engine;
mod ignis_panel;
mod optimizer;
mod process;
mod storage;
mod updates;

use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Mutex, OnceLock},
    thread::sleep,
    time::Duration,
};
use tauri::{
    AppHandle, Manager, RunEvent, async_runtime,
    menu::{Menu, MenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use catalog::{CatalogAction, CatalogInstall, CatalogQuery, SplitInput};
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
async fn catalog_action(app: AppHandle, input: CatalogAction) -> AppResult<()> {
    let target = with_desktop(app, |desktop| desktop.engine_target()).await?;
    async_runtime::spawn_blocking(move || catalog::model_action(&target, input))
        .await
        .map_err(|_| "service")?
}

#[tauri::command]
async fn split_model(app: AppHandle, input: SplitInput) -> AppResult<()> {
    let target = with_desktop(app, |desktop| desktop.engine_target()).await?;
    async_runtime::spawn_blocking(move || catalog::split_model(&target, input))
        .await
        .map_err(|_| "service")?
}

#[tauri::command]
async fn ignis_panel(app: AppHandle, input: ignis_panel::Input) -> AppResult<Value> {
    match input {
        ignis_panel::Input::Api { method, path, body }
            if method == "POST" && path == "/motor/hf/conta" =>
        {
            let token = ignis_panel::hugging_face_token(body.as_ref())?.to_owned();
            with_desktop(app, move |desktop| desktop.set_ignis_hf_token(&token)).await
        }
        ignis_panel::Input::Api { method, path, body } => {
            let target = with_desktop(app, |desktop| desktop.engine_target()).await?;
            async_runtime::spawn_blocking(move || {
                ignis_panel::api(&target, &method, &path, body.as_ref())
            })
            .await
            .map_err(|_| "service")?
        }
        ignis_panel::Input::OpenLink { url } => {
            async_runtime::spawn_blocking(move || ignis_panel::open_link(&url))
                .await
                .map_err(|_| "service")??;
            Ok(Value::Null)
        }
        ignis_panel::Input::OpenFolder { which } => {
            let home = with_desktop(app, |desktop| Ok(desktop.ignis_home())).await?;
            async_runtime::spawn_blocking(move || ignis_panel::open_folder(&home, which))
                .await
                .map_err(|_| "service")??;
            Ok(Value::Null)
        }
        ignis_panel::Input::WindowButtons => Ok(Value::Null),
    }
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
async fn list_open_apps(app: AppHandle) -> AppResult<Vec<Value>> {
    let (ports, settings) = with_desktop(app, |desktop| {
        Ok((desktop.ports(), desktop.settings.optimizer.clone()))
    })
    .await?;
    async_runtime::spawn_blocking(move || optimizer::list(&ports, &settings))
        .await
        .map_err(|_| "service")
}

#[derive(Deserialize)]
struct OptimizerInput {
    enabled: bool,
    #[serde(default)]
    choices: BTreeMap<String, bool>,
}

/// Turning it on closes the picked apps right away. Turning it off only stops doing it again.
#[tauri::command]
async fn set_optimizer(app: AppHandle, input: OptimizerInput) -> AppResult<()> {
    let enabled = input.enabled;
    let (ports, settings) = with_desktop(app.clone(), move |desktop| {
        let settings = desktop.set_optimizer(input.enabled, input.choices)?;
        Ok((desktop.ports(), settings))
    })
    .await?;
    if !enabled {
        return Ok(());
    }
    let report = async_runtime::spawn_blocking(move || optimizer::free(&ports, &settings))
        .await
        .map_err(|_| "service")?;
    with_desktop(app, move |desktop| {
        desktop.optimized = Some(report);
        Ok(())
    })
    .await
}

/// Remembers which apps use OpenMesh and, with the optimizer on, runs it when a model starts loading.
fn watch_apps(state: &DesktopState) {
    let mut seen = BTreeSet::new();
    let mut was_loading = false;
    loop {
        sleep(Duration::from_secs(2));
        let Ok(desktop) = state.lock() else { break };
        if desktop.shutting_down() {
            break;
        }
        let ports = desktop.ports();
        let settings = desktop.settings.optimizer.clone();
        let engine = desktop.engine_target().ok().filter(|_| settings.enabled);
        drop(desktop);

        let connected = optimizer::connected(&ports);
        if !connected.is_subset(&seen) {
            let clients = optimizer::clients(&connected);
            if let Ok(mut desktop) = state.lock() {
                let _ = desktop.remember_clients(clients);
            }
        }
        seen = connected;

        let loading = engine.is_some_and(|engine| {
            engine
                .request(reqwest::Method::GET, "/motor/estado", &[], None)
                .is_ok_and(|status| status["fase"] == "carregando")
        });
        if loading && !was_loading {
            let report = optimizer::free(&ports, &settings);
            // Nothing was open: the last result still says more.
            if (report["closed"] != json!([]) || report["waiting"] != json!([]))
                && let Ok(mut desktop) = state.lock()
            {
                desktop.optimized = Some(report);
            }
        }
        was_loading = loading;
    }
}

#[tauri::command]
async fn list_publishable_models(app: AppHandle) -> AppResult<Vec<Value>> {
    with_desktop(app, |desktop| desktop.publishable_models()).await
}

#[derive(Deserialize)]
struct PublicationInput {
    #[serde(default, rename = "allLocal")]
    all_local: bool,
    models: Vec<String>,
}

#[tauri::command]
async fn publish_models(app: AppHandle, input: PublicationInput) -> AppResult<Value> {
    with_desktop(app, move |desktop| {
        desktop.publish_models(input.models, input.all_local)
    })
    .await
}

#[tauri::command]
async fn revoke_publication(app: AppHandle, input: IdInput) -> AppResult<()> {
    with_desktop(app, move |desktop| desktop.revoke_publication(&input.id)).await
}

#[derive(Deserialize)]
struct AddressInput {
    host: String,
    port: u16,
}

#[tauri::command]
async fn set_publication_address(app: AppHandle, input: AddressInput) -> AppResult<()> {
    with_desktop(app, move |desktop| {
        desktop.set_publication_address(input.host, input.port)
    })
    .await
}

#[tauri::command]
async fn generate_local_key(app: AppHandle) -> AppResult<Value> {
    with_desktop(app, Desktop::generate_key).await
}

#[tauri::command]
async fn revoke_local_key(app: AppHandle) -> AppResult<()> {
    with_desktop(app, Desktop::revoke_key).await
}

#[derive(Deserialize)]
struct MediaInput {
    id: Option<String>,
    job: Option<Value>,
}

#[tauri::command]
async fn media_job(app: AppHandle, input: MediaInput) -> AppResult<Value> {
    let target = with_desktop(app, Desktop::inspector_target).await?;
    async_runtime::spawn_blocking(move || target.media(input.id.as_deref(), input.job.as_ref()))
        .await
        .map_err(|_| "service")?
}

#[derive(Deserialize)]
struct SignInInput {
    email: String,
    password: String,
}

#[tauri::command]
async fn account_sign_in(app: AppHandle, input: SignInInput) -> AppResult<()> {
    let cloud = with_desktop(app.clone(), |desktop| desktop.cloud()).await?;
    let token = async_runtime::spawn_blocking(move || cloud.sign_in(&input.email, &input.password))
        .await
        .map_err(|_| "service")??;
    with_desktop(app, move |desktop| desktop.set_account_token(Some(&token))).await
}

#[tauri::command]
async fn account_sign_out(app: AppHandle) -> AppResult<()> {
    if let Ok(cloud) = with_desktop(app.clone(), |desktop| desktop.cloud()).await {
        let _ = async_runtime::spawn_blocking(move || cloud.sign_out()).await;
    }
    with_desktop(app, |desktop| desktop.set_account_token(None)).await
}

async fn cloud_call(
    app: AppHandle,
    method: &'static str,
    name: &'static str,
    body: Option<Value>,
) -> AppResult<Value> {
    let cloud = with_desktop(app.clone(), |desktop| desktop.cloud()).await?;
    let result = async_runtime::spawn_blocking(move || cloud.call(method, name, body.as_ref()))
        .await
        .map_err(|_| "service")?;
    if result == Err("signedOut") {
        // The session expired or was revoked: forget it so the dashboard shows the sign-in form.
        let _ = with_desktop(app, |desktop| desktop.set_account_token(None)).await;
    }
    result
}

#[tauri::command]
async fn account(app: AppHandle) -> AppResult<Value> {
    cloud_call(app, "GET", "account", None).await
}

#[derive(Deserialize)]
struct AccountSyncInput {
    data: Option<Value>,
}

#[tauri::command]
async fn account_sync(app: AppHandle, input: AccountSyncInput) -> AppResult<Value> {
    match input.data {
        Some(data) => cloud_call(app, "PUT", "sync", Some(json!({ "data": data }))).await,
        None => cloud_call(app, "GET", "sync", None).await,
    }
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
                    sleep(Duration::from_secs(2));
                    let Ok(mut desktop) = state.lock() else { break };
                    if !desktop.supervise() {
                        break;
                    }
                }
            });
            if cfg!(windows) {
                let handle = app.handle().clone();
                async_runtime::spawn_blocking(move || watch_apps(&handle.state::<DesktopState>()));
            }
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
            catalog_action,
            split_model,
            ignis_panel,
            prepare_engine,
            list_open_apps,
            set_optimizer,
            list_publishable_models,
            publish_models,
            revoke_publication,
            set_publication_address,
            generate_local_key,
            revoke_local_key,
            inspector,
            set_privacy,
            account_sign_in,
            account_sign_out,
            account,
            account_sync,
            media_job,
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
