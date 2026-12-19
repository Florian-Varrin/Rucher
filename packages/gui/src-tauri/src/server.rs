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

pub async fn start_server() -> Result<String, String> {
    let raw = std::env::var("RUCHER_CLI").ok();
    let (program, args) = parse_cli(raw.as_deref());
    let output = Command::new(&program)
        .args(&args)
        .args(["server", "start", "--json"])
        .stdin(std::process::Stdio::null())
        .output()
        .await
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
    parse_start_output(&String::from_utf8_lossy(&output.stdout))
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
    fn reads_json_after_other_stdout_lines() {
        let out = "note\n{\"running\":true,\"socketPath\":\"/tmp/r.sock\"}\n";
        assert_eq!(parse_start_output(out).unwrap(), "/tmp/r.sock");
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
