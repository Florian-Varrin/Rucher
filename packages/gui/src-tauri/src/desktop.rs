use base64::Engine;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const OPEN_EVENT: &str = "rucher://open";
pub const DROP_EVENT: &str = "rucher://drop";

const IMAGE_MAX_BYTES: u64 = 5 * 1024 * 1024;
const ALLOWED_MAX: usize = 256;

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

pub fn waiting_label(count: u32) -> String {
    match count {
        0 => "Nothing waiting on you".to_string(),
        n => format!("{n} waiting on you"),
    }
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
        return Err(format!(
            "An image is at most {} MB",
            IMAGE_MAX_BYTES / 1024 / 1024
        ));
    }
    let bytes = tokio::fs::read(&path).await.map_err(|e| e.to_string())?;
    Ok(ImageData {
        media_type,
        data: base64::engine::general_purpose::STANDARD.encode(&bytes),
        bytes: bytes.len() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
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
    fn waiting_label_counts() {
        assert_eq!(waiting_label(0), "Nothing waiting on you");
        assert_eq!(waiting_label(3), "3 waiting on you");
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
}
