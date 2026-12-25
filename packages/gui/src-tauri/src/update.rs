//! `rucher update`, run apart from the app: what it says goes to files the app reads back, so it
//! survives a closed window or a restarted app.

use serde::Serialize;
use std::fs;
use std::io;
use std::path::Path;
use std::process::{Command, Stdio};

pub const BEING_UPDATED: &str = "Rucher is being updated: the server starts again once it is done";

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Report {
    pub running: bool,
    pub output: String,
    pub errors: String,
    pub cancelled: bool,
    // The app no longer waits for it.
    pub released: bool,
    // Seconds since it last said something.
    pub silent: u64,
    pub pid: Option<u32>,
}

pub fn check_args() -> [&'static str; 3] {
    ["update", "--json", "--check"]
}

pub fn run_args(yes: bool) -> &'static [&'static str] {
    if yes {
        &["update", "--json", "--yes"]
    } else {
        &["update", "--json"]
    }
}

const OUTPUT: &str = "output.jsonl";
const ERRORS: &str = "errors.txt";
const PROCESS: &str = "process";
const CANCELLED: &str = "cancelled";
const RELEASED: &str = "released";

// The state and start time of a process: the latter tells it from a later one given its pid.
fn stat(pid: u32) -> Option<(char, String)> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let mut fields = stat.rsplit_once(')')?.1.split_whitespace();
    let state = fields.next()?.chars().next()?;
    Some((state, fields.nth(18)?.to_string()))
}

// The pid of the update, while it runs.
fn process(folder: &Path) -> Option<u32> {
    let kept = fs::read_to_string(folder.join(PROCESS)).ok()?;
    let (pid, started) = kept.split_once(' ')?;
    let pid = pid.parse().ok().filter(|pid| *pid > 1)?;
    matches!(stat(pid), Some((state, at)) if state != 'Z' && at == started).then_some(pid)
}

pub fn running(folder: &Path) -> bool {
    process(folder).is_some()
}

/// Whether the app must wait for it before it connects or starts a server.
pub fn holds(folder: &Path) -> bool {
    running(folder) && !folder.join(RELEASED).exists()
}

fn read(folder: &Path, name: &str) -> String {
    fs::read(folder.join(name))
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

// Stopping it from there on could leave a half installed CLI or app, or no server.
fn past_cancelling(output: &str) -> bool {
    output.lines().any(|line| {
        let Ok(line) = serde_json::from_str::<serde_json::Value>(line) else {
            return false;
        };
        match line["step"].as_str() {
            Some("cli" | "app" | "start") => true,
            Some("password") => line["state"] == "done",
            _ => false,
        }
    })
}

/// Interrupts the update and what it started, unless it is too late for that.
pub fn cancel(folder: &Path) -> io::Result<()> {
    let Some(pid) = process(folder) else {
        return Ok(());
    };
    if past_cancelling(&read(folder, OUTPUT)) {
        return Ok(());
    }
    fs::write(folder.join(CANCELLED), "")?;
    interrupt(pid);
    Ok(())
}

// A stopped process gets the first signal only once continued.
#[cfg(unix)]
fn interrupt(pid: u32) {
    for signal in [libc::SIGTERM, libc::SIGCONT] {
        // SAFETY: kill takes plain integers.
        unsafe { libc::kill(-(pid as libc::pid_t), signal) };
    }
}

#[cfg(not(unix))]
fn interrupt(_pid: u32) {}

/// Lets the app connect again while the update goes on.
pub fn release(folder: &Path) -> io::Result<()> {
    if running(folder) {
        fs::write(folder.join(RELEASED), "")?;
    }
    Ok(())
}

/// None when no update was started, or its end was dismissed.
pub fn report(folder: &Path) -> Option<Report> {
    if !folder.join(PROCESS).exists() {
        return None;
    }
    // Asked first: an update that ends in between has then written everything read below.
    let pid = process(folder);
    let silent = fs::metadata(folder.join(OUTPUT))
        .and_then(|file| file.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .map_or(0, |since| since.as_secs());
    Some(Report {
        running: pid.is_some(),
        pid,
        output: read(folder, OUTPUT),
        errors: read(folder, ERRORS),
        cancelled: folder.join(CANCELLED).exists(),
        released: folder.join(RELEASED).exists(),
        silent,
    })
}

pub fn dismiss(folder: &Path) {
    if !running(folder) {
        let _ = fs::remove_file(folder.join(PROCESS));
    }
}

/// Starts `command` in its own session, with no terminal, unless one already runs.
pub fn start(folder: &Path, command: &mut Command) -> io::Result<()> {
    if running(folder) {
        return Ok(());
    }
    fs::create_dir_all(folder)?;
    for name in [PROCESS, CANCELLED, RELEASED] {
        let _ = fs::remove_file(folder.join(name));
    }
    command
        .stdin(Stdio::null())
        .stdout(fs::File::create(folder.join(OUTPUT))?)
        .stderr(fs::File::create(folder.join(ERRORS))?);
    // A password prompt on a terminal it is in the background of would stop it for good.
    #[cfg(unix)]
    // SAFETY: setsid is async-signal-safe, and nothing else runs between fork and exec.
    unsafe {
        std::os::unix::process::CommandExt::pre_exec(command, || match libc::setsid() {
            -1 => Err(io::Error::last_os_error()),
            _ => Ok(()),
        });
    }
    let mut child = command.spawn()?;
    let pid = child.id();
    let started = stat(pid).map(|(_, at)| at).unwrap_or_default();
    let kept = fs::write(folder.join(PROCESS), format!("{pid} {started}"));
    std::thread::spawn(move || child.wait());
    kept
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    fn folder(name: &str) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("rucher-gui-update-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        folder
    }

    // A fake update: it says a line, waits for `go`, then ends.
    fn fake(folder: &Path) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            "echo one; echo oops >&2; while [ ! -e \"$0/go\" ]; do sleep 0.02; done; echo two",
        ]);
        command.arg(folder);
        command
    }

    fn until(what: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !what() {
            assert!(Instant::now() < deadline, "timed out");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn gives_the_command_fixed_arguments_only() {
        assert_eq!(check_args(), ["update", "--json", "--check"]);
        assert_eq!(run_args(false), ["update", "--json"]);
        assert_eq!(run_args(true), ["update", "--json", "--yes"]);
    }

    #[test]
    fn runs_once_apart_and_keeps_what_was_said() {
        let folder = folder("run");
        assert_eq!(report(&folder), None);
        start(&folder, &mut fake(&folder)).unwrap();
        let kept = fs::read_to_string(folder.join(PROCESS)).unwrap();
        let pid = kept.split_once(' ').unwrap().0.to_string();
        let stat = fs::read_to_string(format!("/proc/{pid}/stat")).unwrap();
        let fields: Vec<&str> = stat
            .rsplit_once(')')
            .unwrap()
            .1
            .split_whitespace()
            .collect();
        // Its process group and its session.
        assert_eq!(fields[2..4], [pid.as_str(), pid.as_str()]);
        until(|| report(&folder).unwrap().output == "one\n");

        // A second start and a dismissal leave the running one alone.
        start(&folder, &mut fake(&folder)).unwrap();
        dismiss(&folder);
        assert_eq!(fs::read_to_string(folder.join(PROCESS)).unwrap(), kept);
        assert!(running(&folder));

        fs::write(folder.join("go"), "").unwrap();
        until(|| !running(&folder));
        let ended = report(&folder).unwrap();
        assert_eq!(
            ended,
            Report {
                output: "one\ntwo\n".to_string(),
                errors: "oops\n".to_string(),
                silent: ended.silent,
                ..Report::default()
            }
        );
        dismiss(&folder);
        assert_eq!(report(&folder), None);
        fs::remove_dir_all(&folder).unwrap();
    }

    // A fake update that says `line`, leaves a process of its own behind, and waits.
    fn waiting(folder: &Path, line: &str) -> u32 {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 30 & echo $! > \"$0/child\"; echo \"$1\"; wait"]);
        command.arg(folder).arg(line);
        start(folder, &mut command).unwrap();
        until(|| report(folder).unwrap().output.ends_with('\n'));
        read(folder, "child").trim().parse().unwrap()
    }

    fn gone(pid: u32) -> bool {
        stat(pid).map_or(true, |(state, _)| state == 'Z')
    }

    fn signal_group(folder: &Path, signal: libc::c_int) {
        let pid = process(folder).unwrap();
        // SAFETY: the group the test just started.
        unsafe { libc::kill(-(pid as libc::pid_t), signal) };
    }

    #[test]
    fn cancels_it_and_what_it_started_even_when_stopped() {
        let folder = folder("cancel");
        let child = waiting(
            &folder,
            r#"{"type":"step","step":"password","state":"start"}"#,
        );
        signal_group(&folder, libc::SIGSTOP);
        cancel(&folder).unwrap();
        until(|| !running(&folder) && gone(child));
        assert!(report(&folder).unwrap().cancelled);
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn leaves_an_install_running_and_can_stop_waiting_for_it() {
        for (name, line) in [
            (
                "installer",
                r#"{"type":"step","step":"password","state":"done"}"#,
            ),
            ("npm", r#"{"type":"step","step":"cli","state":"start"}"#),
            (
                "server",
                r#"{"type":"step","step":"start","state":"start"}"#,
            ),
        ] {
            let folder = folder(name);
            let child = waiting(&folder, line);
            cancel(&folder).unwrap();
            std::thread::sleep(Duration::from_millis(100));
            assert!(running(&folder) && !gone(child));
            assert!(!report(&folder).unwrap().cancelled);

            assert!(holds(&folder));
            release(&folder).unwrap();
            assert!(!holds(&folder) && running(&folder));
            assert!(report(&folder).unwrap().released);
            assert_eq!(report(&folder).unwrap().pid, process(&folder));

            signal_group(&folder, libc::SIGKILL);
            until(|| !running(&folder) && gone(child));
            fs::remove_dir_all(&folder).unwrap();
        }
    }

    #[test]
    fn does_not_take_another_process_for_the_update() {
        let folder = folder("pid");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(PROCESS), format!("{} 1", std::process::id())).unwrap();
        assert!(!running(&folder));
        assert!(!report(&folder).unwrap().running);
        fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_program_that_cannot_start_leaves_nothing() {
        let folder = folder("missing");
        assert!(start(&folder, &mut Command::new("/nonexistent/rucher")).is_err());
        assert_eq!(report(&folder), None);
        fs::remove_dir_all(&folder).unwrap();
    }
}
