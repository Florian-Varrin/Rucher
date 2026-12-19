use tokio::process::Command;

pub fn parse_cli(value: Option<&str>) -> (String, Vec<String>) {
    let mut parts = value.unwrap_or("").split_whitespace().map(str::to_string);
    match parts.next() {
        Some(program) => (program, parts.collect()),
        None => ("rucher".to_string(), Vec::new()),
    }
}

pub fn parse_start_output(stdout: &str) -> Result<String, String> {
    let value: serde_json::Value = serde_json::from_str(stdout)
        .map_err(|e| format!("Unreadable output of `server start --json`: {e}"))?;
    value
        .get("socketPath")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .ok_or_else(|| "`server start --json` gave no socketPath".to_string())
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
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if !stderr.is_empty() {
            return Err(stderr);
        }
        return Err(match output.status.code() {
            Some(code) => format!("rucher exited with {code}"),
            None => "rucher was terminated by a signal".to_string(),
        });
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
    fn splits_rucher_cli() {
        assert_eq!(
            parse_cli(Some("node /x/cli.mjs")),
            ("node".to_string(), vec!["/x/cli.mjs".to_string()])
        );
        assert_eq!(parse_cli(None), ("rucher".to_string(), Vec::new()));
        assert_eq!(parse_cli(Some("  ")), ("rucher".to_string(), Vec::new()));
    }
}
