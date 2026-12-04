use serde::Deserialize;
use std::{sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::{AppResult, DesktopState};

pub struct Updates {
    pub configured: bool,
    pub available: Mutex<Option<String>>,
}

#[derive(Deserialize)]
pub struct UpdateInput {
    version: String,
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> AppResult<Option<String>> {
    let state = app.state::<Updates>();
    if !state.configured {
        return Ok(None);
    }
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "update")?
        .check()
        .await
        .map_err(|_| "update")?;
    let version = update.map(|item| item.version);
    *state.available.lock().map_err(|_| "update")? = version.clone();
    Ok(version)
}

#[tauri::command]
pub async fn install_update(app: AppHandle, input: UpdateInput) -> AppResult<()> {
    if !app.state::<Updates>().configured {
        return Err("update");
    }
    let handle = app.clone();
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(180))
        .on_before_exit(move || stop_sidecars(&handle))
        .build()
        .map_err(|_| "update")?;
    let update = updater
        .check()
        .await
        .map_err(|_| "update")?
        .filter(|update| update.version == input.version)
        .ok_or("update")?;
    // The Tauri updater verifies the embedded signing key before invoking the installer.
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|_| "update")?;
    stop_sidecars(&app);
    app.restart();
}

fn stop_sidecars(app: &AppHandle) {
    if let Some(state) = app.try_state::<DesktopState>()
        && let Ok(mut desktop) = state.lock()
    {
        desktop.shutdown();
    }
}
