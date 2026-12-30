use std::path::Path;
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

// A link is refused, and its target is what has to be an HTML file.
fn is_page(path: &Path) -> bool {
    let linked = path
        .symlink_metadata()
        .map_or(true, |found| found.file_type().is_symlink());
    if linked || !path.is_absolute() {
        return false;
    }
    let Ok(real) = path.canonicalize() else {
        return false;
    };
    let html = real.extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("html") || extension.eq_ignore_ascii_case("htm")
    });
    html && real.is_file()
}

/// For the file of a listed spec entry, never for a link.
pub fn open_page(path: &Path) -> Result<(), String> {
    if !is_page(path) {
        return Err(format!("Not an HTML file: {}", path.display()));
    }
    open::that_detached(path).map_err(|error| error.to_string())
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

    #[test]
    fn only_an_existing_html_file_is_a_page() {
        let folder = std::env::temp_dir().join(format!("rucher-page-{}", std::process::id()));
        std::fs::create_dir_all(folder.join("folder.html")).unwrap();
        for name in ["page.html", "page.HTM", "notes.md"] {
            std::fs::write(folder.join(name), "x").unwrap();
        }
        assert!(is_page(&folder.join("page.html")));
        assert!(is_page(&folder.join("page.HTM")));
        for name in ["notes.md", "missing.html", "folder.html"] {
            assert!(!is_page(&folder.join(name)), "{name}");
        }
        assert!(!is_page(Path::new("page.html")));
        #[cfg(unix)]
        for (link, target) in [("link.html", "page.html"), ("other.html", "notes.md")] {
            std::os::unix::fs::symlink(folder.join(target), folder.join(link)).unwrap();
            assert!(!is_page(&folder.join(link)), "{link}");
        }
        std::fs::remove_dir_all(folder).unwrap();
    }
}
