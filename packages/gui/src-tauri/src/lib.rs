mod desktop;
mod files;
mod links;
mod relay;
mod server;
mod update;

use desktop::{Allowed, ImageData, OpenTarget, DROP_EVENT, OPEN_EVENT};
use relay::{Relay, RelayEvent};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{
    ipc::Channel, webview::PageLoadEvent, AppHandle, DragDropEvent, Emitter, Manager, State,
    Window, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct AppState {
    relay: Relay,
    allowed: Allowed,
    // The launch argv, kept until the webview asks: it is not listening yet when the app starts.
    pending_open: Mutex<Option<OpenTarget>>,
    // Two starts at once would both find no update running.
    starting_update: tokio::sync::Mutex<()>,
}

fn update_folder(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    Ok(data.join("update"))
}

// An update stops the server and replaces its files: none is started meanwhile.
async fn start_server(app: &AppHandle) -> Result<String, String> {
    if update::holds(&update_folder(app)?) {
        return Err(update::BEING_UPDATED.to_string());
    }
    server::start_server().await
}

#[tauri::command]
async fn rucher_start_server(app: AppHandle) -> Result<String, String> {
    start_server(&app).await
}

#[tauri::command]
async fn rucher_update_check() -> Result<update::Report, String> {
    server::check_update().await
}

#[tauri::command]
async fn rucher_update_start(
    app: AppHandle,
    state: State<'_, AppState>,
    yes: bool,
) -> Result<(), String> {
    let _starting = state.starting_update.lock().await;
    server::start_update(&update_folder(&app)?, yes).await
}

#[tauri::command]
fn rucher_update_status(app: AppHandle) -> Result<Option<update::Report>, String> {
    Ok(update::report(&update_folder(&app)?))
}

#[tauri::command]
fn rucher_update_cancel(app: AppHandle) -> Result<(), String> {
    update::cancel(&update_folder(&app)?).map_err(|e| e.to_string())
}

#[tauri::command]
fn rucher_update_release(app: AppHandle) -> Result<(), String> {
    update::release(&update_folder(&app)?).map_err(|e| e.to_string())
}

#[tauri::command]
fn rucher_update_dismiss(app: AppHandle) -> Result<(), String> {
    update::dismiss(&update_folder(&app)?);
    Ok(())
}

#[tauri::command]
async fn rucher_restart_app(app: AppHandle) {
    app.restart()
}

#[tauri::command]
async fn rucher_cli_version() -> Result<String, String> {
    server::cli_version().await
}

#[tauri::command]
async fn rucher_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    on_event: Channel<RelayEvent>,
) -> Result<u32, String> {
    let generation = state.relay.generation();
    let path = start_server(&app).await?;
    connect(&state.relay, &path, generation, on_event).await
}

#[cfg(unix)]
async fn connect(
    relay: &Relay,
    path: &str,
    generation: u64,
    on_event: Channel<RelayEvent>,
) -> Result<u32, String> {
    relay
        .connect(path, generation, move |event| on_event.send(event).is_ok())
        .await
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::Interrupted => "page reloaded".to_string(),
            _ => format!("Cannot connect to {path}: {e}"),
        })
}

#[cfg(not(unix))]
async fn connect(
    _relay: &Relay,
    _path: &str,
    _generation: u64,
    _on_event: Channel<RelayEvent>,
) -> Result<u32, String> {
    Err("The desktop shell supports Unix sockets only for now".to_string())
}

// Synchronous so sends from the webview keep their order.
#[tauri::command]
fn rucher_send(state: State<'_, AppState>, id: u32, line: String) -> bool {
    state.relay.send(id, line)
}

#[tauri::command]
fn rucher_close(state: State<'_, AppState>, id: u32) {
    state.relay.close(id)
}

#[tauri::command]
fn take_pending_open(state: State<'_, AppState>) -> Option<OpenTarget> {
    state.pending_open.lock().unwrap().take()
}

#[tauri::command]
async fn pick_files(
    app: AppHandle,
    state: State<'_, AppState>,
    images: bool,
) -> Result<Vec<String>, String> {
    let dialog = app.dialog().file();
    let dialog = if images {
        dialog.add_filter("Images", &["png", "jpg", "jpeg", "gif", "webp"])
    } else {
        dialog
    };
    let picked = dialog.blocking_pick_files().unwrap_or_default();
    let paths: Vec<std::path::PathBuf> = picked
        .into_iter()
        .filter_map(|file| file.into_path().ok())
        .collect();
    state.allowed.add(paths.iter().cloned());
    Ok(paths
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect())
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    let picked = app.dialog().file().blocking_pick_folder()?;
    let path = picked.into_path().ok()?;
    Some(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn open_spec_page(path: String) -> Result<(), String> {
    links::open_page(std::path::Path::new(&path))
}

#[tauri::command]
fn open_rucher_file(path: String) -> Result<(), String> {
    files::open_rucher_file(std::path::Path::new(&path))
}

#[tauri::command]
async fn read_image(state: State<'_, AppState>, path: String) -> Result<ImageData, String> {
    desktop::read_image(&state.allowed, &path).await
}

#[tauri::command]
async fn clipboard_image() -> Result<Option<ImageData>, String> {
    desktop::clipboard_image().await
}

#[tauri::command]
async fn clipboard_text() -> Result<Option<String>, String> {
    desktop::clipboard_text().await
}

fn focus_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn open_target(app: &AppHandle, target: OpenTarget) {
    focus_window(app);
    let _ = app.emit(OPEN_EVENT, target);
}

// Only the desktop Linux daemons give a click back; elsewhere the webview falls to the plugin.
// Async so the blocking D-Bus call never runs on the main thread.
#[tauri::command(async)]
fn notify(
    app: AppHandle,
    title: String,
    body: String,
    session: Option<String>,
    agent: Option<String>,
) -> bool {
    #[cfg(target_os = "linux")]
    {
        let target = OpenTarget { session, agent };
        let handle = match notify_rust::Notification::new()
            .appname("Rucher")
            .summary(&title)
            .body(&body)
            .action("default", "Open")
            .show()
        {
            Ok(handle) => handle,
            Err(_) => return false,
        };
        std::thread::spawn(move || {
            handle.wait_for_action(|action| {
                if action == "default" {
                    open_target(&app, target.clone());
                }
            });
        });
        true
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, title, body, session, agent);
        false
    }
}

#[derive(Clone, serde::Serialize)]
struct Dropped {
    paths: Vec<String>,
    x: f64,
    y: f64,
}

fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event {
        let app = window.app_handle();
        app.state::<AppState>().allowed.add(paths.iter().cloned());
        let paths: Vec<String> = paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect();
        // Only Windows gives physical pixels, whatever the type says.
        let scale = if cfg!(windows) {
            window.scale_factor().unwrap_or(1.0)
        } else {
            1.0
        };
        let dropped = Dropped {
            paths,
            x: position.x / scale,
            y: position.y / scale,
        };
        let _ = app.emit(DROP_EVENT, dropped);
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(
            |app, argv, _cwd| match desktop::parse_open_args(&argv) {
                Some(target) => open_target(app, target),
                None => focus_window(app),
            },
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .setup(|app| {
            let state = app.state::<AppState>();
            let args: Vec<String> = std::env::args().skip(1).collect();
            *state.pending_open.lock().unwrap() = desktop::parse_open_args(&args);
            // Built here, not from the config: only the builder takes a new-window handler,
            // and without one the webview drops every link.
            let handle = app.handle().clone();
            tauri::WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?
                .on_new_window(move |url, _| {
                    links::open_outside(&handle, url);
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()?;
            Ok(())
        })
        .on_window_event(on_window_event)
        // A reload leaves Channel::send succeeding, so the old page's connections are closed here.
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                webview.state::<AppState>().relay.close_all();
            }
        })
        .invoke_handler(tauri::generate_handler![
            rucher_start_server,
            rucher_cli_version,
            rucher_update_check,
            rucher_update_start,
            rucher_update_status,
            rucher_update_cancel,
            rucher_update_release,
            rucher_update_dismiss,
            rucher_restart_app,
            rucher_connect,
            rucher_send,
            rucher_close,
            take_pending_open,
            pick_files,
            pick_folder,
            open_spec_page,
            open_rucher_file,
            read_image,
            clipboard_image,
            clipboard_text,
            notify
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Rucher desktop shell");
}
