use crate::update::{self, Report};
use std::path::Path;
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
    let mut lines = stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .rev();
    let rucher = lines.next().filter(|l| l.starts_with('/'))?;
    let path = lines.next().filter(|l| l.contains('/'))?;
    Some((rucher.to_string(), path.to_string()))
}

// The CLI, and the PATH of the login shell when only that one finds it.
struct Cli {
    program: String,
    args: Vec<String>,
    path: Option<String>,
}

impl Cli {
    fn command(&self, subcommand: &[&str]) -> std::process::Command {
        let mut command = std::process::Command::new(&self.program);
        if let Some(path) = &self.path {
            command.env("PATH", path);
        }
        command.args(&self.args).args(subcommand);
        command
    }
}

fn configured_cli() -> (Cli, bool) {
    let raw = std::env::var("RUCHER_CLI").ok();
    let (program, args) = parse_cli(raw.as_deref());
    let cli = Cli {
        program,
        args,
        path: None,
    };
    (cli, raw.is_none())
}

async fn login_shell_cli(args: Vec<String>) -> Option<Cli> {
    let (program, path) = find_in_login_shell().await?;
    Some(Cli {
        program,
        args,
        path: Some(path),
    })
}

fn not_found<T>(result: &std::io::Result<T>) -> bool {
    matches!(result, Err(e) if e.kind() == std::io::ErrorKind::NotFound)
}

fn cannot_run(program: &str, error: std::io::Error) -> String {
    format!("Cannot run {program}: {error}. Set RUCHER_CLI or put rucher on PATH")
}

async fn run_cli(cli: &Cli, subcommand: &[&str]) -> std::io::Result<std::process::Output> {
    let mut command = Command::from(cli.command(subcommand));
    command
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .output()
        .await
}

async fn cli_output(subcommand: &[&str]) -> Result<std::process::Output, String> {
    let (cli, lookup) = configured_cli();
    let mut result = run_cli(&cli, subcommand).await;
    if lookup && not_found(&result) {
        if let Some(found) = login_shell_cli(cli.args.clone()).await {
            result = run_cli(&found, subcommand).await;
        }
    }
    result.map_err(|e| cannot_run(&cli.program, e))
}

async fn cli_stdout(subcommand: &[&str]) -> Result<String, String> {
    let output = cli_output(subcommand).await?;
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

const CHECK_TIMEOUT: Duration = Duration::from_secs(150);

pub async fn check_update() -> Result<Report, String> {
    let output = tokio::time::timeout(CHECK_TIMEOUT, cli_output(&update::check_args()))
        .await
        .map_err(|_| "`rucher update --check` did not answer".to_string())??;
    Ok(Report {
        output: String::from_utf8_lossy(&output.stdout).into_owned(),
        errors: String::from_utf8_lossy(&output.stderr).into_owned(),
        ..Report::default()
    })
}

pub async fn start_update(folder: &Path, yes: bool) -> Result<(), String> {
    let args = update::run_args(yes);
    let (cli, lookup) = configured_cli();
    let mut result = update::start(folder, &mut cli.command(args));
    if lookup && not_found(&result) {
        if let Some(found) = login_shell_cli(cli.args.clone()).await {
            result = update::start(folder, &mut found.command(args));
        }
    }
    result.map_err(|e| cannot_run(&cli.program, e))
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
