use base64::Engine;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

pub const OPEN_EVENT: &str = "rucher://open";
pub const DROP_EVENT: &str = "rucher://drop";

const IMAGE_MAX_BYTES: u64 = 5 * 1024 * 1024;
const ALLOWED_MAX: usize = 256;
const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const CLIPBOARD_TYPES_MAX_BYTES: u64 = 64 * 1024;
const CLIPBOARD_TEXT_MAX_BYTES: u64 = 8 * 1024 * 1024;
const TEXT_TYPES: [&str; 5] = [
    "text/plain;charset=utf-8",
    "text/plain",
    "UTF8_STRING",
    "STRING",
    "TEXT",
];
const CLIPBOARD_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct OpenTarget {
    pub session: Option<String>,
    pub agent: Option<String>,
}

pub fn parse_open_args(args: &[String]) -> Option<OpenTarget> {
    let mut target = OpenTarget::default();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) => (flag, Some(value.to_string())),
            None => (arg.as_str(), None),
        };
        let slot = match flag {
            "--session" => &mut target.session,
            "--agent" => &mut target.agent,
            _ => continue,
        };
        if let Some(value) = inline.or_else(|| iter.next().cloned()) {
            *slot = Some(value).filter(|v| !v.is_empty());
        }
    }
    target.session.is_some().then_some(target)
}

// The paths of the last drops and picks: the only files the webview can ask to read.
#[derive(Default)]
pub struct Allowed(Mutex<HashSet<PathBuf>>);

impl Allowed {
    pub fn add<I: IntoIterator<Item = PathBuf>>(&self, paths: I) {
        let mut set = self.0.lock().unwrap();
        if set.len() >= ALLOWED_MAX {
            set.clear();
        }
        set.extend(paths);
    }

    pub fn contains(&self, path: &Path) -> bool {
        self.0.lock().unwrap().contains(path)
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageData {
    pub media_type: &'static str,
    pub data: String,
    pub bytes: u64,
}

fn media_type(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

pub async fn read_image(allowed: &Allowed, path: &str) -> Result<ImageData, String> {
    let path = PathBuf::from(path);
    if !allowed.contains(&path) {
        return Err("This file was not dropped or picked".to_string());
    }
    let media_type = media_type(&path).ok_or("Images must be png, jpeg, gif or webp")?;
    let size = tokio::fs::metadata(&path)
        .await
        .map_err(|e| e.to_string())?
        .len();
    if size > IMAGE_MAX_BYTES {
        return Err(too_big());
    }
    let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    Ok(image_data(media_type, &bytes))
}

fn too_big() -> String {
    format!("An image is at most {} MB", IMAGE_MAX_BYTES / 1024 / 1024)
}

fn image_data(media_type: &'static str, bytes: &[u8]) -> ImageData {
    ImageData {
        media_type,
        data: base64::engine::general_purpose::STANDARD.encode(bytes),
        bytes: bytes.len() as u64,
    }
}

fn clipboard_type(offered: &str) -> Option<&'static str> {
    IMAGE_TYPES
        .into_iter()
        .find(|accepted| offered.lines().any(|line| line.trim() == *accepted))
}

// Asked for "text", wl-paste may give HTML, such as the markup sent along with an image.
fn plain_text_type(offered: &str) -> Option<&'static str> {
    TEXT_TYPES
        .into_iter()
        .find(|accepted| offered.lines().any(|line| line.trim() == *accepted))
}

#[derive(Debug, PartialEq)]
enum Output {
    Done(Vec<u8>),
    Failed,
    TooBig,
}

async fn run_bounded(program: &str, args: &[&str], max: u64) -> Result<Output, String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("Pasting needs {program}"),
            _ => format!("Cannot run {program}: {e}"),
        })?;
    let stdout = child.stdout.take().ok_or("No output to read")?;
    let read = async {
        let mut bytes = Vec::new();
        stdout.take(max + 1).read_to_end(&mut bytes).await?;
        if bytes.len() as u64 > max {
            return Ok(Output::TooBig);
        }
        Ok(match child.wait().await?.success() {
            true => Output::Done(bytes),
            false => Output::Failed,
        })
    };
    // The app that owns the clipboard may never answer.
    tokio::time::timeout(CLIPBOARD_TIMEOUT, read)
        .await
        .map_err(|_| "The clipboard did not answer".to_string())?
        .map_err(|e: std::io::Error| format!("Cannot read the clipboard: {e}"))
}

// WebKitGTK keeps clipboard images out of the page's paste event.
pub async fn clipboard_image() -> Result<Option<ImageData>, String> {
    if !cfg!(target_os = "linux") {
        return Ok(None);
    }
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
    let xclip = |target| vec!["-selection", "clipboard", "-t", target, "-o"];
    let (program, list) = match wayland {
        true => ("wl-paste", vec!["--list-types"]),
        false => ("xclip", xclip("TARGETS")),
    };
    // Both tools fail on an empty clipboard.
    let Output::Done(offered) = run_bounded(program, &list, CLIPBOARD_TYPES_MAX_BYTES).await?
    else {
        return Ok(None);
    };
    let Some(media_type) = clipboard_type(&String::from_utf8_lossy(&offered)) else {
        return Ok(None);
    };
    let read = match wayland {
        true => vec!["--type", media_type],
        false => xclip(media_type),
    };
    match run_bounded(program, &read, IMAGE_MAX_BYTES).await? {
        Output::Done(bytes) if bytes.is_empty() => Ok(None),
        Output::Done(bytes) => Ok(Some(image_data(media_type, &bytes))),
        Output::Failed => Err("Cannot read the image of the clipboard".to_string()),
        Output::TooBig => Err(too_big()),
    }
}

// The webview may refuse to read the clipboard. None where the page reads it itself.
pub async fn clipboard_text() -> Result<Option<String>, String> {
    if !cfg!(target_os = "linux") {
        return Ok(None);
    }
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty());
    let (program, args) = match wayland {
        true => {
            let list = ["--list-types"];
            // wl-paste fails on an empty clipboard.
            let Output::Done(offered) =
                run_bounded("wl-paste", &list, CLIPBOARD_TYPES_MAX_BYTES).await?
            else {
                return Ok(Some(String::new()));
            };
            let Some(kind) = plain_text_type(&String::from_utf8_lossy(&offered)) else {
                return Ok(Some(String::new()));
            };
            ("wl-paste", vec!["--no-newline", "--type", kind])
        }
        false => ("xclip", vec!["-selection", "clipboard", "-o"]),
    };
    match run_bounded(program, &args, CLIPBOARD_TEXT_MAX_BYTES).await? {
        Output::Done(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        // Both tools fail on a clipboard with no text.
        Output::Failed => Ok(Some(String::new())),
        Output::TooBig => Err("The clipboard's text is too long to paste".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn plain_text_type_never_takes_markup() {
        assert_eq!(
            plain_text_type("text/html\nUTF8_STRING\ntext/plain;charset=utf-8\n"),
            Some("text/plain;charset=utf-8")
        );
        assert_eq!(plain_text_type("text/html\nSTRING\n"), Some("STRING"));
        assert_eq!(plain_text_type("text/html\nimage/png\n"), None);
    }

    #[test]
    fn open_args_read_session_and_agent() {
        assert_eq!(
            parse_open_args(&args(&["--session", "s1", "--agent", "review"])),
            Some(OpenTarget {
                session: Some("s1".into()),
                agent: Some("review".into())
            })
        );
        assert_eq!(
            parse_open_args(&args(&["--session=s2"])),
            Some(OpenTarget {
                session: Some("s2".into()),
                agent: None
            })
        );
    }

    #[test]
    fn open_args_ignore_the_rest() {
        assert_eq!(parse_open_args(&args(&[])), None);
        assert_eq!(parse_open_args(&args(&["--verbose", "x"])), None);
        assert_eq!(parse_open_args(&args(&["--agent", "review"])), None);
        assert_eq!(parse_open_args(&args(&["--session"])), None);
        assert_eq!(parse_open_args(&args(&["--session="])), None);
    }

    #[test]
    fn allowed_is_bounded() {
        let allowed = Allowed::default();
        allowed.add((0..ALLOWED_MAX).map(|i| PathBuf::from(format!("/a/{i}"))));
        assert!(allowed.contains(Path::new("/a/0")));
        allowed.add([PathBuf::from("/b")]);
        assert!(allowed.contains(Path::new("/b")));
        assert!(!allowed.contains(Path::new("/a/0")));
    }

    #[tokio::test]
    async fn read_image_checks_allowlist_type_and_size() {
        let dir = std::env::temp_dir().join(format!("rucher-img-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let png = dir.join("a.PNG");
        std::fs::write(&png, [1u8, 2, 3]).unwrap();
        let text = dir.join("a.txt");
        std::fs::write(&text, "x").unwrap();
        let big = dir.join("big.jpg");
        std::fs::write(&big, vec![0u8; (IMAGE_MAX_BYTES + 1) as usize]).unwrap();
        let allowed = Allowed::default();

        assert!(read_image(&allowed, png.to_str().unwrap()).await.is_err());
        allowed.add([png.clone(), text.clone(), big.clone()]);
        let image = read_image(&allowed, png.to_str().unwrap()).await.unwrap();
        assert_eq!(image.media_type, "image/png");
        assert_eq!(image.data, "AQID");
        assert_eq!(image.bytes, 3);
        assert!(read_image(&allowed, text.to_str().unwrap()).await.is_err());
        assert!(read_image(&allowed, big.to_str().unwrap())
            .await
            .unwrap_err()
            .contains("at most"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn clipboard_type_takes_the_first_accepted_one() {
        assert_eq!(
            clipboard_type("TARGETS\ntext/html\nimage/bmp\nimage/webp\nimage/png\n"),
            Some("image/png")
        );
        assert_eq!(clipboard_type("image/jpeg\r\n"), Some("image/jpeg"));
        assert_eq!(clipboard_type("text/plain\nimage/svg+xml\n"), None);
        assert_eq!(clipboard_type(""), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_bounded_reports_failure_size_and_a_missing_tool() {
        let sh = |script| ["-c", script];
        assert_eq!(
            run_bounded("sh", &sh("printf abc"), 3).await,
            Ok(Output::Done(b"abc".to_vec()))
        );
        assert_eq!(
            run_bounded("sh", &sh("printf abcd"), 3).await,
            Ok(Output::TooBig)
        );
        assert_eq!(
            run_bounded("sh", &sh("exit 1"), 3).await,
            Ok(Output::Failed)
        );
        assert_eq!(
            run_bounded("rucher-no-such-tool", &[], 3).await,
            Err("Pasting needs rucher-no-such-tool".to_string())
        );
    }
}
