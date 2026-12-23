use std::time::Duration;
use tokio::process::Command;

pub fn parse_cli(value: Option<&str>) -> (String, Vec<String>) {
    let mut parts = split_cli(value.unwrap_or("")).into_iter();
    match parts.next() {
        Some(program) => (program, parts.collect()),
        None => ("rucher".to_string(), Vec::new()),
    }
}

fn split_cli(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quote = None;
    for c in input.chars() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), c) => current.push(c),
            (None, '"' | '\'') => quote = Some(c),
            (None, c) if c.is_whitespace() => {
                if !current.is_empty() {
                    parts.push(std::mem::take(&mut current));
                }
            }
            (None, c) => current.push(c),
        }
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts
}

fn socket_path_of(stdout: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(stdout).ok()?;
    value
        .get("socketPath")
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

pub fn parse_start_output(stdout: &str) -> Result<String, String> {
    if let Some(path) = socket_path_of(stdout.trim()) {
        return Ok(path);
    }
    for line in stdout.lines().rev() {
        if let Some(path) = socket_path_of(line.trim()) {
            return Ok(path);
        }
    }
    Err("`server start --json` gave no socketPath".to_string())
}

const SHELL_LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);

// An app started from the desktop menu misses the PATH that nvm, fnm or pnpm set in the shell rc.
async fn find_in_login_shell() -> Option<(String, String)> {
    let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty())?;
    let script = if shell.ends_with("fish") {
        "string join : $PATH; command -v rucher"
    } else {
        "echo \"$PATH\"; command -v rucher"
    };
    let lookup = Command::new(shell)
        .args(["-l", "-i", "-c", &script])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(SHELL_LOOKUP_TIMEOUT, lookup)
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_shell_lookup(&String::from_utf8_lossy(&output.stdout))
}

// The shell prints its PATH, then the rucher path; rc files may print more before them.
fn parse_shell_lookup(stdout: &str) -> Option<(String, String)> {
    let mut lines = stdout.lines().map(str::trim).filter(|l| !l.is_empty()).rev();
    let rucher = lines.next().filter(|l| l.starts_with('/'))?;
    let path = lines.next().filter(|l| l.contains('/'))?;
    Some((rucher.to_string(), path.to_string()))
}

async fn run_cli(
    program: &str,
    args: &[String],
    path: Option<&str>,
    subcommand: &[&str],
) -> std::io::Result<std::process::Output> {
    let mut command = Command::new(program);
    if let Some(path) = path {
        command.env("PATH", path);
    }
    command
        .args(args)
        .args(subcommand)
        .stdin(std::process::Stdio::null())
        .output()
        .await
}

async fn cli_stdout(subcommand: &[&str]) -> Result<String, String> {
    let raw = std::env::var("RUCHER_CLI").ok();
    let (program, args) = parse_cli(raw.as_deref());
    let mut result = run_cli(&program, &args, None, subcommand).await;
    if raw.is_none() && matches!(&result, Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        if let Some((rucher, path)) = find_in_login_shell().await {
            result = run_cli(&rucher, &args, Some(&path), subcommand).await;
        }
    }
    let output = result
        .map_err(|e| format!("Cannot run {program}: {e}. Set RUCHER_CLI or put rucher on PATH"))?;
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() {
        if !stderr.is_empty() {
            return Err(stderr);
        }
        return Err(match output.status.code() {
            Some(code) => format!("rucher exited with {code}"),
            None => "rucher was terminated by a signal".to_string(),
        });
    }
    if !stderr.is_empty() {
        eprintln!("{stderr}");
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub async fn start_server() -> Result<String, String> {
    parse_start_output(&cli_stdout(&["server", "start", "--json"]).await?)
}

pub async fn cli_version() -> Result<String, String> {
    parse_version_output(&cli_stdout(&["version", "--json"]).await?)
}

fn parse_version_output(stdout: &str) -> Result<String, String> {
    for line in stdout.lines().rev() {
        let line = line.trim();
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(line) {
            if value.get("version").is_some() && value.get("protocolVersion").is_some() {
                return Ok(line.to_string());
            }
        }
    }
    Err("`version --json` gave no version".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_socket_path() {
        let out = r#"{"running":true,"started":true,"socketPath":"/tmp/r.sock"}"#;
        assert_eq!(parse_start_output(out).unwrap(), "/tmp/r.sock");
    }

    #[test]
    fn rejects_a_missing_socket_path() {
        assert!(parse_start_output(r#"{"running":true}"#).is_err());
        assert!(parse_start_output("started: pid 1").is_err());
    }

    #[test]
    fn reads_the_cli_version() {
        let out = "note\n{\"version\":\"0.7.0\",\"protocolVersion\":2}\n";
        assert_eq!(
            parse_version_output(out).unwrap(),
            "{\"version\":\"0.7.0\",\"protocolVersion\":2}"
        );
        assert!(parse_version_output("0.7.0\n").is_err());
        assert!(parse_version_output("{\"version\":\"0.7.0\"}").is_err());
    }

    #[test]
    fn reads_json_after_other_stdout_lines() {
        let out = "note\n{\"running\":true,\"socketPath\":\"/tmp/r.sock\"}\n";
        assert_eq!(parse_start_output(out).unwrap(), "/tmp/r.sock");
    }

    #[test]
    fn reads_path_and_rucher_from_the_shell() {
        let out = "motd\n/a/bin:/b/bin\n/b/bin/rucher\n";
        assert_eq!(
            parse_shell_lookup(out),
            Some(("/b/bin/rucher".to_string(), "/a/bin:/b/bin".to_string()))
        );
        assert_eq!(parse_shell_lookup("/a/bin\n"), None);
        assert_eq!(parse_shell_lookup("\n"), None);
    }

    #[test]
    fn splits_rucher_cli() {
        assert_eq!(
            parse_cli(Some("node /x/cli.mjs")),
            ("node".to_string(), vec!["/x/cli.mjs".to_string()])
        );
        assert_eq!(parse_cli(None), ("rucher".to_string(), Vec::new()));
        assert_eq!(parse_cli(Some("  ")), ("rucher".to_string(), Vec::new()));
        assert_eq!(
            parse_cli(Some("node \"/home/me/My Projects/cli.mjs\"")),
            (
                "node".to_string(),
                vec!["/home/me/My Projects/cli.mjs".to_string()]
            )
        );
    }
}
