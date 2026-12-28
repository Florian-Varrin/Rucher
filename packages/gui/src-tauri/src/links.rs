use tauri::{AppHandle, Url};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

// Links come from model output: no other scheme may reach the system's opener.
fn opens_outside(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "mailto")
}

pub fn open_outside(app: &AppHandle, url: Url) {
    if !opens_outside(&url) {
        return;
    }
    let app = app.clone();
    // The launcher can block, and only waiting for it tells a failure.
    std::thread::spawn(move || {
        if let Err(error) = open::that(url.as_str()) {
            app.dialog()
                .message(format!("Cannot open {url}\n\n{error}"))
                .title("Rucher")
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_web_and_mail_links_open_outside() {
        let opens = |url: &str| opens_outside(&Url::parse(url).unwrap());
        for url in [
            "http://example.invalid",
            "HTTPS://example.invalid/a",
            "mailto:a@example.invalid",
        ] {
            assert!(opens(url), "{url}");
        }
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,x",
            "tel:123",
            "tauri://localhost",
            "custom:thing",
        ] {
            assert!(!opens(url), "{url}");
        }
    }
}
