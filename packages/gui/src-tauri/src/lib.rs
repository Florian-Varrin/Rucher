mod editor;
mod relay;
mod server;

use relay::{Relay, RelayEvent};
use tauri::{ipc::Channel, webview::PageLoadEvent, Manager, State};

#[derive(Default)]
struct AppState {
    relay: Relay,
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

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(AppState::default())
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
            edit_text
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Rucher desktop shell");
}
