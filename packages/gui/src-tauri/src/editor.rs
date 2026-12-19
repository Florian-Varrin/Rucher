use std::sync::atomic::{AtomicU32, Ordering};
use tokio::process::Command;

const TERMINALS: &[(&str, &[&str])] = &[
    ("alacritty", &["-e"]),
    ("kitty", &[]),
    ("foot", &[]),
    ("wezterm", &["start", "--always-new-process", "--"]),
    ("gnome-terminal", &["--wait", "--"]),
    ("konsole", &["--nofork", "-e"]),
    ("xterm", &["-e"]),
];

fn shell_edit(editor: &str, file: &str) -> Vec<String> {
    vec![
        "sh".into(),
        "-c".into(),
        format!("{editor} \"$1\""),
        "rucher-edit".into(),
        file.into(),
    ]
}

pub fn editor_command(
    env: &dyn Fn(&str) -> Option<String>,
    on_path: &dyn Fn(&str) -> bool,
    file: &str,
) -> Result<Vec<String>, String> {
    let set = |name: &str| env(name).filter(|v| !v.trim().is_empty());
    if let Some(editor) = set("RUCHER_EDITOR") {
        return Ok(shell_edit(&editor, file));
    }
    if !cfg!(target_os = "linux") {
        return Err("Set RUCHER_EDITOR to a graphical editor command, such as code --wait".into());
    }
    let editor = set("VISUAL")
        .or_else(|| set("EDITOR"))
        .ok_or("Set EDITOR, or RUCHER_EDITOR for a graphical editor")?;
    let terminal: Vec<String> = match set("TERMINAL") {
        Some(terminal) => terminal_argv(&terminal),
        None => TERMINALS
            .iter()
            .find(|(name, _)| on_path(name))
            .map(|(name, _)| terminal_argv(name))
            .ok_or_else(|| {
                format!(
                    "No terminal found to run {editor}; set TERMINAL, or RUCHER_EDITOR for a graphical editor"
                )
            })?,
    };
    Ok(terminal
        .into_iter()
        .chain(shell_edit(&editor, file))
        .collect())
}

fn terminal_argv(name: &str) -> Vec<String> {
    let base = std::path::Path::new(name)
        .file_name()
        .and_then(|part| part.to_str())
        .unwrap_or(name);
    match TERMINALS.iter().find(|(known, _)| *known == base) {
        Some((_, args)) => std::iter::once(name.to_string())
            .chain(args.iter().map(|arg| arg.to_string()))
            .collect(),
        None => vec![name.to_string(), "-e".into()],
    }
}

fn find_on_path(name: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| {
            std::env::split_paths(&paths).any(|dir| {
                let path = dir.join(name);
                path.is_file() && is_executable(&path)
            })
        })
        .unwrap_or(false)
}

fn is_executable(path: &std::path::Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .map(|meta| meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        true
    }
}

static EDIT_SEQ: AtomicU32 = AtomicU32::new(0);

pub async fn edit_text(text: String) -> Result<Option<String>, String> {
    let file = create_temp_file(&std::env::temp_dir(), &text).await?;
    let result = run_editor(&file).await;
    let _ = tokio::fs::remove_file(&file).await;
    result
}

// create_new refuses an existing path or symlink, so a predictable name in a shared temp dir is safe.
async fn create_temp_file(dir: &std::path::Path, text: &str) -> Result<std::path::PathBuf, String> {
    use tokio::io::AsyncWriteExt;
    loop {
        let n = EDIT_SEQ.fetch_add(1, Ordering::Relaxed);
        let file = dir.join(format!("rucher-edit-{}-{n}.md", std::process::id()));
        let mut options = tokio::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            options.mode(0o600);
        }
        match options.open(&file).await {
            Ok(mut handle) => {
                let written = match handle.write_all(text.as_bytes()).await {
                    Ok(()) => handle.flush().await,
                    Err(e) => Err(e),
                };
                if let Err(e) = written {
                    let _ = tokio::fs::remove_file(&file).await;
                    return Err(format!("Cannot write {}: {e}", file.display()));
                }
                return Ok(file);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Cannot write {}: {e}", file.display())),
        }
    }
}

async fn run_editor(file: &std::path::Path) -> Result<Option<String>, String> {
    let argv = editor_command(
        &|name| std::env::var(name).ok(),
        &find_on_path,
        &file.to_string_lossy(),
    )?;
    let status = Command::new(&argv[0])
        .args(&argv[1..])
        .status()
        .await
        .map_err(|e| format!("Cannot run {}: {e}", argv[0]))?;
    if !status.success() {
        return Ok(None);
    }
    tokio::fs::read_to_string(file)
        .await
        .map(Some)
        .map_err(|e| format!("Cannot read {}: {e}", file.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn run(vars: &[(&str, &str)], paths: &[&str]) -> Result<Vec<String>, String> {
        let map: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        editor_command(
            &|name| map.get(name).cloned(),
            &|name| paths.contains(&name),
            "/tmp/f.md",
        )
    }

    #[test]
    fn rucher_editor_wins() {
        let argv = run(
            &[("RUCHER_EDITOR", "code --wait"), ("EDITOR", "nvim")],
            &["xterm"],
        )
        .unwrap();
        assert_eq!(
            argv,
            ["sh", "-c", "code --wait \"$1\"", "rucher-edit", "/tmp/f.md"]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn visual_beats_editor() {
        let argv = run(&[("VISUAL", "vim"), ("EDITOR", "nvim")], &["xterm"]).unwrap();
        assert_eq!(
            argv,
            [
                "xterm",
                "-e",
                "sh",
                "-c",
                "vim \"$1\"",
                "rucher-edit",
                "/tmp/f.md"
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn terminal_variable_is_used() {
        let argv = run(&[("EDITOR", "nvim"), ("TERMINAL", "st")], &["xterm"]).unwrap();
        assert_eq!(
            argv,
            [
                "st",
                "-e",
                "sh",
                "-c",
                "nvim \"$1\"",
                "rucher-edit",
                "/tmp/f.md"
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn terminal_variable_keeps_known_wait_flags() {
        let argv = run(
            &[("EDITOR", "nvim"), ("TERMINAL", "gnome-terminal")],
            &["xterm"],
        )
        .unwrap();
        assert_eq!(
            argv,
            [
                "gnome-terminal",
                "--wait",
                "--",
                "sh",
                "-c",
                "nvim \"$1\"",
                "rucher-edit",
                "/tmp/f.md"
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn gnome_terminal_waits() {
        let argv = run(&[("EDITOR", "nvim")], &["gnome-terminal", "xterm"]).unwrap();
        assert_eq!(
            argv,
            [
                "gnome-terminal",
                "--wait",
                "--",
                "sh",
                "-c",
                "nvim \"$1\"",
                "rucher-edit",
                "/tmp/f.md"
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn no_terminal_is_an_error() {
        let err = run(&[("EDITOR", "nvim")], &[]).unwrap_err();
        assert!(err.contains("No terminal found to run nvim"));
        assert!(err.contains("RUCHER_EDITOR"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn no_editor_is_an_error() {
        let err = run(&[], &["xterm"]).unwrap_err();
        assert!(err.contains("RUCHER_EDITOR"));
    }

    #[tokio::test]
    async fn temp_file_skips_existing_names() {
        let dir = std::env::temp_dir().join(format!("rucher-edit-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = create_temp_file(&dir, "a").await.unwrap();
        let next = EDIT_SEQ.load(Ordering::Relaxed);
        let squatted = dir.join(format!("rucher-edit-{}-{next}.md", std::process::id()));
        std::fs::write(&squatted, "taken").unwrap();
        let second = create_temp_file(&dir, "b").await.unwrap();
        assert_ne!(second, squatted);
        assert_eq!(std::fs::read_to_string(&squatted).unwrap(), "taken");
        assert_eq!(std::fs::read_to_string(&second).unwrap(), "b");
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "a");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&first).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(not(target_os = "linux"))]
    #[test]
    fn editor_asks_for_rucher_editor() {
        let error = run(&[("EDITOR", "vim")], &[]).unwrap_err();
        assert!(error.contains("RUCHER_EDITOR"));
    }
}
