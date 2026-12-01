use crate::analysis::AnalysisState;
use openstruct_distribution::updater::{data_root, Installation, Snapshot, Updater};
use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, OnceLock,
    },
};
use tauri::{Manager, State, WebviewWindow};

#[derive(Default)]
pub struct Updates {
    updater: OnceLock<Result<Arc<Updater>, String>>,
    checked_on_start: AtomicBool,
}

impl Updates {
    fn service(&self, window: &WebviewWindow) -> Result<Arc<Updater>, String> {
        if window.label() != "main" {
            return Err("Janela não autorizada.".into());
        }
        self.updater
            .get_or_init(|| {
                (|| {
                    Updater::new(
                        data_root()?,
                        Installation::detect(cfg!(debug_assertions))?,
                        env!("CARGO_PKG_VERSION").into(),
                    )
                })()
                .map_err(|error| format!("{error:#}"))
            })
            .clone()
    }
}

#[tauri::command]
pub async fn updates_check(
    window: WebviewWindow,
    state: State<'_, Updates>,
    manual: bool,
) -> Result<Snapshot, String> {
    let updater = state.service(&window)?;
    let already_checked = state.checked_on_start.swap(true, Ordering::AcqRel);
    if !manual && already_checked {
        return Ok(updater.snapshot());
    }
    Ok(updater.check().await)
}

#[tauri::command]
pub async fn updates_snapshot(
    window: WebviewWindow,
    state: State<'_, Updates>,
) -> Result<Snapshot, String> {
    Ok(state.service(&window)?.snapshot())
}

#[tauri::command]
pub async fn updates_prepare(
    window: WebviewWindow,
    state: State<'_, Updates>,
    version: String,
) -> Result<Snapshot, String> {
    state
        .service(&window)?
        .prepare(&version)
        .await
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn updates_cancel(
    window: WebviewWindow,
    state: State<'_, Updates>,
) -> Result<Snapshot, String> {
    state
        .service(&window)?
        .cancel()
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn updates_arm(
    window: WebviewWindow,
    state: State<'_, Updates>,
    version: String,
) -> Result<Snapshot, String> {
    state
        .service(&window)?
        .arm(&version)
        .await
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn updates_finish(
    window: WebviewWindow,
    state: State<'_, Updates>,
    analysis: State<'_, AnalysisState>,
    version: String,
) -> Result<(), String> {
    let updater = state.service(&window)?;
    analysis.authorize_update(|| {
        updater
            .authorize_exit(&version)
            .map_err(|error| format!("{error:#}"))
    })?;
    window.app_handle().exit(0);
    Ok(())
}

pub fn handle_cli(
    command: Option<&std::ffi::OsStr>,
    mut args: impl Iterator<Item = std::ffi::OsString>,
) -> bool {
    match command.and_then(std::ffi::OsStr::to_str) {
        Some("--openstruct-product-info") => {
            if args.next().is_some() {
                std::process::exit(2);
            }
            println!(
                "{}",
                serde_json::json!({"product": "kstruct", "version": env!("CARGO_PKG_VERSION")})
            );
            true
        }
        Some("--openstruct-update-helper") => {
            let result = match (args.next(), args.next()) {
                (Some(request), None) => {
                    openstruct_distribution::updater::run_helper(Path::new(&request))
                }
                _ => {
                    eprintln!("Pedido de atualização inválido.");
                    std::process::exit(2);
                }
            };
            if let Err(error) = result {
                eprintln!("Atualização não concluída: {error:#}");
                std::process::exit(2);
            }
            true
        }
        _ => false,
    }
}
