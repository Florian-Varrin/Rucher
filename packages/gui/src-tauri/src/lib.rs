mod desktop;
mod editor;
mod relay;
mod server;

use desktop::{Allowed, ImageData, OpenTarget, DROP_EVENT, OPEN_EVENT};
use relay::{Relay, RelayEvent};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    ipc::Channel, webview::PageLoadEvent, AppHandle, DragDropEvent, Emitter, Manager, State,
    Window, WindowEvent, Wry,
};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct AppState {
    relay: Relay,
    allowed: Allowed,
    // The launch argv, kept until the webview asks: it is not listening yet when the app starts.
    pending_open: Mutex<Option<OpenTarget>>,
    waiting_item: Mutex<Option<MenuItem<Wry>>>,
    tray: AtomicBool,
}

#[tauri::command]
async fn rucher_start_server() -> Result<String, String> {
    server::start_server().await
}

#[tauri::command]
async fn rucher_cli_version() -> Result<String, String> {
    server::cli_version().await
}

#[tauri::command]
async fn rucher_connect(
    state: State<'_, AppState>,
    on_event: Channel<RelayEvent>,
) -> Result<u32, String> {
    let generation = state.relay.generation();
    let path = server::start_server().await?;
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
async fn edit_text(text: String) -> Result<Option<String>, String> {
    editor::edit_text(text).await
}

#[tauri::command]
fn take_pending_open(state: State<'_, AppState>) -> Option<OpenTarget> {
    state.pending_open.lock().unwrap().take()
}

#[tauri::command]
fn set_tray_waiting(state: State<'_, AppState>, count: u32) {
    if let Some(item) = state.waiting_item.lock().unwrap().as_ref() {
        let _ = item.set_text(desktop::waiting_label(count));
    }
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
async fn read_image(state: State<'_, AppState>, path: String) -> Result<ImageData, String> {
    desktop::read_image(&state.allowed, &path).await
}

#[tauri::command]
async fn clipboard_image() -> Result<Option<ImageData>, String> {
    desktop::clipboard_image().await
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

fn toggle_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
            let _ = window.hide();
        } else {
            focus_window(app);
        }
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<MenuItem<Wry>> {
    let toggle = MenuItem::with_id(app, "toggle", "Show / Hide", true, None::<&str>)?;
    let waiting = MenuItem::with_id(
        app,
        "waiting",
        desktop::waiting_label(0),
        false,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&toggle, &waiting, &quit])?;
    let mut builder = TrayIconBuilder::new()
        .tooltip("Rucher")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "toggle" => toggle_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(waiting)
}

fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match event {
        // Without a tray there is no way back to a hidden window.
        WindowEvent::CloseRequested { api, .. } => {
            if app.state::<AppState>().tray.load(Ordering::Relaxed) {
                api.prevent_close();
                let _ = window.hide();
            }
        }
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
            app.state::<AppState>().allowed.add(paths.iter().cloned());
            let paths: Vec<String> = paths
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect();
            let _ = app.emit(DROP_EVENT, paths);
        }
        _ => {}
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
            match build_tray(app.handle()) {
                Ok(item) => {
                    *state.waiting_item.lock().unwrap() = Some(item);
                    state.tray.store(true, Ordering::Relaxed);
                }
                Err(error) => eprintln!("No tray icon: {error}"),
            }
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
            rucher_connect,
            rucher_send,
            rucher_close,
            edit_text,
            take_pending_open,
            set_tray_waiting,
            pick_files,
            read_image,
            clipboard_image,
            notify
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Rucher desktop shell");
}
