use super::script_source::resolve_script_path;
use controlled_instance_protocol::ScriptTriggerSource;
use regex::Regex;
use std::{
    path::Path,
    process::{ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, OnceLock,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    sync::Notify,
    task::JoinHandle,
};

pub const DEFAULT_SCRIPT_TIMEOUT_MS: u64 = 10 * 60_000;
pub const DEFAULT_SCRIPT_MAX_OUTPUT_BYTES: u64 = 64 * 1024;
pub const SCRIPT_SILENT_EXIT_CODE: i32 = 2;
const MAX_SUMMARY_CHARS: usize = 1_000;
const MAX_STATUS_LINE_CHARS: usize = 500;
const MAX_PENDING_LINE_BYTES: usize = 32 * 1024;
const READER_DRAIN_TIMEOUT: Duration = Duration::from_secs(1);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScriptOutputStream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptOutputLine {
    pub stream: ScriptOutputStream,
    pub text: String,
}

#[derive(Clone, Default)]
pub struct ScriptRunHooks {
    pub on_spawn: Option<Arc<dyn Fn() + Send + Sync>>,
    pub on_output_line: Option<Arc<dyn Fn(ScriptOutputLine) + Send + Sync>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptRunOutcome {
    pub exit_code: Option<i32>,
    pub signal: Option<i32>,
    pub output: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScriptOutcomeDisposition {
    Trigger,
    Skip,
    Failure,
}

pub fn script_outcome_disposition(outcome: &ScriptRunOutcome) -> ScriptOutcomeDisposition {
    match outcome.exit_code {
        Some(0) => ScriptOutcomeDisposition::Trigger,
        Some(SCRIPT_SILENT_EXIT_CODE) => ScriptOutcomeDisposition::Skip,
        _ => ScriptOutcomeDisposition::Failure,
    }
}

#[derive(Debug, Clone)]
pub struct ScriptRunError {
    pub code: &'static str,
    pub status_code: u16,
    pub message: String,
}

impl ScriptRunError {
    fn new(code: &'static str, status_code: u16, message: impl Into<String>) -> Self {
        Self {
            code,
            status_code,
            message: message.into(),
        }
    }
}

#[derive(Debug)]
pub struct ScriptCancellation {
    cancelled: AtomicBool,
    notify: Notify,
}

impl ScriptCancellation {
    pub fn new() -> Self {
        Self {
            cancelled: AtomicBool::new(false),
            notify: Notify::new(),
        }
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_one();
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

impl Default for ScriptCancellation {
    fn default() -> Self {
        Self::new()
    }
}

pub async fn run_script_source(
    source: &ScriptTriggerSource,
    workspace_root: &Path,
    cancellation: Arc<ScriptCancellation>,
) -> Result<ScriptRunOutcome, ScriptRunError> {
    run_script_source_with_hooks(
        source,
        workspace_root,
        cancellation,
        ScriptRunHooks::default(),
    )
    .await
}

pub async fn run_script_source_with_hooks(
    source: &ScriptTriggerSource,
    workspace_root: &Path,
    cancellation: Arc<ScriptCancellation>,
    hooks: ScriptRunHooks,
) -> Result<ScriptRunOutcome, ScriptRunError> {
    if cancellation.is_cancelled() {
        return Err(ScriptRunError::new(
            "TRIGGER_SCRIPT_CANCELLED",
            409,
            "Script execution was cancelled.",
        ));
    }
    let executable = resolve_script_path(workspace_root, &source.path)
        .map_err(|error| ScriptRunError::new(error.code, error.status_code, error.message))?;
    let timeout_ms = source
        .timeout_ms
        .or_else(|| (source.run_with_instance != Some(true)).then_some(DEFAULT_SCRIPT_TIMEOUT_MS));
    let max_output_bytes = source
        .max_output_bytes
        .unwrap_or(DEFAULT_SCRIPT_MAX_OUTPUT_BYTES) as usize;
    let mut command = Command::new(&executable);
    command
        .args(&source.args)
        .current_dir(workspace_root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = command.spawn().map_err(|error| {
        ScriptRunError::new(
            "TRIGGER_SCRIPT_START_FAILED",
            500,
            format!("Script could not be started: {error}"),
        )
    })?;
    let pid = child.id();
    if let Some(on_spawn) = hooks.on_spawn.as_ref() {
        on_spawn();
    }
    let used = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_task = stdout.map(|stream| {
        let parser = line_parser(ScriptOutputStream::Stdout, hooks.on_output_line.clone());
        tokio::spawn(read_capped(
            stream,
            max_output_bytes,
            used.clone(),
            truncated.clone(),
            parser,
        ))
    });
    let stderr_task = stderr.map(|stream| {
        let parser = line_parser(ScriptOutputStream::Stderr, hooks.on_output_line.clone());
        tokio::spawn(read_capped(
            stream,
            max_output_bytes,
            used.clone(),
            truncated.clone(),
            parser,
        ))
    });
    let wait_outcome = {
        let wait = child.wait();
        tokio::pin!(wait);
        let timeout = async {
            if let Some(timeout_ms) = timeout_ms {
                tokio::time::sleep(Duration::from_millis(timeout_ms)).await;
                timeout_ms
            } else {
                std::future::pending().await
            }
        };
        tokio::select! {
            biased;
            _ = cancellation.notify.notified() => {
                kill_process_tree(pid);
                let _ = (&mut wait).await;
                RunWait::Cancelled
            }
            timeout_ms = timeout => {
                kill_process_tree(pid);
                let _ = (&mut wait).await;
                RunWait::TimedOut(timeout_ms)
            }
            result = &mut wait => RunWait::Exit(result),
        }
    };
    let drain_timeout = match wait_outcome {
        RunWait::Exit(Ok(_)) => None,
        _ => Some(READER_DRAIN_TIMEOUT),
    };
    let stdout = collect_reader(stdout_task, drain_timeout).await;
    let stderr = collect_reader(stderr_task, drain_timeout).await;
    let status = match wait_outcome {
        RunWait::Cancelled => {
            return Err(ScriptRunError::new(
                "TRIGGER_SCRIPT_CANCELLED",
                409,
                "Script execution was cancelled.",
            ));
        }
        RunWait::TimedOut(timeout_ms) => {
            return Err(ScriptRunError::new(
                "TRIGGER_SCRIPT_TIMEOUT",
                504,
                format!("Script timed out after {timeout_ms}ms and was terminated."),
            ));
        }
        RunWait::Exit(Ok(status)) => status,
        RunWait::Exit(Err(error)) => {
            return Err(ScriptRunError::new(
                "TRIGGER_SCRIPT_START_FAILED",
                500,
                format!("Script could not be started: {error}"),
            ));
        }
    };
    let mut output = stdout;
    output.extend_from_slice(&stderr);
    Ok(ScriptRunOutcome {
        exit_code: status.code(),
        #[cfg(unix)]
        signal: {
            use std::os::unix::process::ExitStatusExt;
            status.signal()
        },
        #[cfg(not(unix))]
        signal: None,
        output: String::from_utf8_lossy(&output).into_owned(),
        truncated: truncated.load(Ordering::SeqCst),
    })
}

enum RunWait {
    Exit(Result<ExitStatus, std::io::Error>),
    Cancelled,
    TimedOut(u64),
}

async fn collect_reader(task: Option<JoinHandle<Vec<u8>>>, timeout: Option<Duration>) -> Vec<u8> {
    match timeout {
        None => match task {
            Some(task) => task.await.unwrap_or_default(),
            None => Vec::new(),
        },
        Some(timeout) => {
            let Some(mut task) = task else {
                return Vec::new();
            };
            match tokio::time::timeout(timeout, &mut task).await {
                Ok(Ok(output)) => output,
                Ok(Err(_)) => Vec::new(),
                Err(_) => {
                    task.abort();
                    Vec::new()
                }
            }
        }
    }
}

pub fn script_outcome_summary(outcome: &ScriptRunOutcome) -> String {
    let status = match outcome.exit_code {
        Some(code) => format!("Script exited with code {code}"),
        None => format!(
            "Script terminated by signal {}",
            outcome.signal.unwrap_or_default()
        ),
    };
    let output = outcome.output.trim();
    let tail = if output.chars().count() > 900 {
        output
            .chars()
            .rev()
            .take(900)
            .collect::<String>()
            .chars()
            .rev()
            .collect::<String>()
    } else {
        output.to_string()
    };
    let mut summary = status;
    if !tail.is_empty() {
        summary.push('\n');
        summary.push_str(&tail);
    }
    if outcome.truncated {
        summary.push_str("\n[output truncated]");
    }
    if summary.chars().count() > MAX_SUMMARY_CHARS {
        summary
            .chars()
            .rev()
            .take(MAX_SUMMARY_CHARS)
            .collect::<String>()
            .chars()
            .rev()
            .collect()
    } else {
        summary
    }
}

fn line_parser(
    stream: ScriptOutputStream,
    on_line: Option<Arc<dyn Fn(ScriptOutputLine) + Send + Sync>>,
) -> Option<LineParser> {
    on_line.map(|on_line| LineParser::new(stream, on_line))
}

struct LineParser {
    stream: ScriptOutputStream,
    on_line: Arc<dyn Fn(ScriptOutputLine) + Send + Sync>,
    pending: Vec<u8>,
    skip_leading_lf: bool,
}

impl LineParser {
    fn new(
        stream: ScriptOutputStream,
        on_line: Arc<dyn Fn(ScriptOutputLine) + Send + Sync>,
    ) -> Self {
        Self {
            stream,
            on_line,
            pending: Vec::new(),
            skip_leading_lf: false,
        }
    }

    fn push(&mut self, chunk: &[u8]) {
        let mut index = 0;
        if self.skip_leading_lf {
            self.skip_leading_lf = false;
            if chunk.first() == Some(&b'\n') {
                index = 1;
            }
        }
        let mut segment_start = index;
        while index < chunk.len() {
            match chunk[index] {
                b'\n' => {
                    self.append(&chunk[segment_start..index]);
                    self.emit();
                    index += 1;
                    segment_start = index;
                }
                b'\r' => {
                    self.append(&chunk[segment_start..index]);
                    self.emit();
                    if index + 1 < chunk.len() {
                        if chunk[index + 1] == b'\n' {
                            index += 1;
                        }
                    } else {
                        self.skip_leading_lf = true;
                    }
                    index += 1;
                    segment_start = index;
                }
                _ => index += 1,
            }
        }
        if segment_start < chunk.len() {
            self.append(&chunk[segment_start..]);
        }
    }

    fn finish(&mut self) {
        self.emit();
    }

    fn append(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.pending.extend_from_slice(bytes);
        if self.pending.len() > MAX_PENDING_LINE_BYTES {
            let mut skip = self.pending.len() - MAX_PENDING_LINE_BYTES;
            while skip < self.pending.len() && (self.pending[skip] & 0b1100_0000) == 0b1000_0000 {
                skip += 1;
            }
            self.pending.drain(0..skip);
        }
    }

    fn emit(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let bytes = std::mem::take(&mut self.pending);
        let value = String::from_utf8_lossy(&bytes);
        let Some(text) = sanitize_script_output_line(&value) else {
            return;
        };
        (self.on_line)(ScriptOutputLine {
            stream: self.stream,
            text,
        });
    }
}

fn sanitize_script_output_line(value: &str) -> Option<String> {
    let without_osc = ansi_osc_regex().replace_all(value, "");
    let without_csi = ansi_csi_regex().replace_all(&without_osc, "");
    let without_esc = ansi_escape_regex().replace_all(&without_csi, "");
    let cleaned = control_character_regex().replace_all(&without_esc, " ");
    let collapsed = whitespace_regex().replace_all(&cleaned, " ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(truncate_tail_utf16(trimmed, MAX_STATUS_LINE_CHARS))
}

fn truncate_tail_utf16(value: &str, max_units: usize) -> String {
    let total_units = value.chars().map(char::len_utf16).sum::<usize>();
    if total_units <= max_units {
        return value.to_string();
    }
    let excess = total_units - max_units;
    let mut skipped = 0;
    let mut start_byte = value.len();
    for (index, character) in value.char_indices() {
        if skipped >= excess {
            start_byte = index;
            break;
        }
        skipped += character.len_utf16();
    }
    value[start_byte..].to_string()
}

fn ansi_osc_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX
        .get_or_init(|| Regex::new(r"\x1b\][^\x07]*(?:\x07|\x1b\\)").expect("valid ANSI OSC regex"))
}

fn ansi_csi_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]").expect("valid ANSI CSI regex"))
}

fn ansi_escape_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"\x1b[@-_]").expect("valid ANSI escape regex"))
}

fn control_character_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        Regex::new(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]").expect("valid control character regex")
    })
}

fn whitespace_regex() -> &'static Regex {
    static REGEX: OnceLock<Regex> = OnceLock::new();
    REGEX.get_or_init(|| Regex::new(r"\s+").expect("valid whitespace regex"))
}

async fn read_capped<R: AsyncRead + Unpin>(
    mut reader: R,
    max_output_bytes: usize,
    used: Arc<AtomicUsize>,
    truncated: Arc<AtomicBool>,
    mut parser: Option<LineParser>,
) -> Vec<u8> {
    let mut output = Vec::new();
    let mut buffer = [0_u8; 8 * 1024];
    loop {
        let read = match reader.read(&mut buffer).await {
            Ok(read) => read,
            Err(_) => break,
        };
        if read == 0 {
            break;
        }
        if let Some(parser) = parser.as_mut() {
            parser.push(&buffer[..read]);
        }
        let offset = used.fetch_add(read, Ordering::SeqCst);
        if offset >= max_output_bytes {
            truncated.store(true, Ordering::SeqCst);
            continue;
        }
        let take = read.min(max_output_bytes - offset);
        output.extend_from_slice(&buffer[..take]);
        if take < read {
            truncated.store(true, Ordering::SeqCst);
        }
    }
    if let Some(parser) = parser.as_mut() {
        parser.finish();
    }
    output
}

fn kill_process_tree(pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        unsafe {
            if libc::kill(-(pid as libc::pid_t), libc::SIGKILL) != 0 {
                libc::kill(pid as libc::pid_t, libc::SIGKILL);
            }
        }
    }
    #[cfg(not(unix))]
    if let Some(pid) = pid {
        let mut command = std::process::Command::new("taskkill");
        command.args(["/pid", &pid.to_string(), "/T", "/F"]);
        command.stdin(Stdio::null());
        command.stdout(Stdio::null());
        command.stderr(Stdio::null());
        let _ = command.spawn();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use controlled_instance_protocol::ScriptTriggerSourceType;
    use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

    fn write_script(directory: &Path, name: &str, body: &str) -> PathBuf {
        let path = directory.join(name);
        fs::write(&path, body).expect("write script");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).expect("chmod script");
        path
    }

    fn source(path: &str) -> ScriptTriggerSource {
        ScriptTriggerSource {
            run_with_instance: None,
            source_type: ScriptTriggerSourceType::Script,
            path: path.to_string(),
            args: Vec::new(),
            timeout_ms: None,
            max_output_bytes: None,
        }
    }

    #[test]
    fn classifies_script_exit_codes() {
        let outcome = |exit_code| ScriptRunOutcome {
            exit_code,
            signal: None,
            output: String::new(),
            truncated: false,
        };
        assert_eq!(
            script_outcome_disposition(&outcome(Some(0))),
            ScriptOutcomeDisposition::Trigger
        );
        assert_eq!(
            script_outcome_disposition(&outcome(Some(SCRIPT_SILENT_EXIT_CODE))),
            ScriptOutcomeDisposition::Skip
        );
        assert_eq!(
            script_outcome_disposition(&outcome(Some(7))),
            ScriptOutcomeDisposition::Failure
        );
        assert_eq!(
            script_outcome_disposition(&outcome(None)),
            ScriptOutcomeDisposition::Failure
        );
    }

    #[test]
    fn line_parser_handles_split_utf8_and_line_endings() {
        let lines = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = lines.clone();
        let mut parser = LineParser::new(
            ScriptOutputStream::Stdout,
            Arc::new(move |line| sink.lock().expect("lines").push(line)),
        );

        parser.push(&[0xc3]);
        parser.push(&[0xa9, b'\n']);
        parser.push(b"second\r");
        parser.push(b"\nthird\r");
        parser.push(b"fourth");
        parser.finish();

        let lines = lines.lock().expect("lines");
        assert_eq!(
            lines
                .iter()
                .map(|line| line.text.as_str())
                .collect::<Vec<_>>(),
            vec!["é", "second", "third", "fourth"]
        );
        assert!(lines
            .iter()
            .all(|line| line.stream == ScriptOutputStream::Stdout));
    }

    #[test]
    fn sanitizes_terminal_escapes_and_truncates_utf16_tail() {
        assert_eq!(
            sanitize_script_output_line("\x1b[31mred\x1b[0m\x07"),
            Some("red".to_string())
        );
        assert_eq!(
            sanitize_script_output_line("\x1b]0;title\x07done\x08"),
            Some("done".to_string())
        );

        let value = format!("x{}z", "😀".repeat(300));
        let truncated = sanitize_script_output_line(&value).expect("truncated line");
        assert!(truncated.encode_utf16().count() <= MAX_STATUS_LINE_CHARS);
        assert!(truncated.starts_with('😀'));
        assert!(truncated.ends_with('z'));
    }

    #[tokio::test]
    async fn reports_non_zero_exit_and_caps_the_summary_output() {
        let directory = tempfile::tempdir().expect("workspace");
        write_script(
            directory.path(),
            "run.sh",
            "#!/bin/sh\nprintf 'abcdefghij'\nprintf 'tail' >&2\nexit 7\n",
        );
        let mut source = source("run.sh");
        source.max_output_bytes = Some(4);
        let outcome = run_script_source(
            &source,
            directory.path(),
            Arc::new(ScriptCancellation::new()),
        )
        .await
        .expect("run script");
        assert_eq!(outcome.exit_code, Some(7));
        assert!(outcome.output.len() <= 4);
        assert!(outcome.truncated);
        let summary = script_outcome_summary(&outcome);
        assert!(summary.starts_with("Script exited with code 7"));
        assert!(summary.contains("[output truncated]"));
    }

    #[tokio::test]
    async fn runs_scripts_outside_the_workspace() {
        let parent = tempfile::tempdir().expect("parent");
        let workspace = parent.path().join("workspace");
        fs::create_dir_all(&workspace).expect("workspace");
        write_script(parent.path(), "outside.sh", "#!/bin/sh\nexit 0\n");
        let outcome = run_script_source(
            &source("../outside.sh"),
            &workspace,
            Arc::new(ScriptCancellation::new()),
        )
        .await
        .expect("outside script should run");
        assert_eq!(outcome.exit_code, Some(0));
    }

    #[tokio::test]
    async fn accepts_timeouts_far_beyond_twenty_four_hours() {
        let directory = tempfile::tempdir().expect("workspace");
        write_script(directory.path(), "run.sh", "#!/bin/sh\nexit 0\n");
        let mut source = source("run.sh");
        source.timeout_ms = Some(10 * 365 * 24 * 60 * 60 * 1_000);
        let outcome = run_script_source(
            &source,
            directory.path(),
            Arc::new(ScriptCancellation::new()),
        )
        .await
        .expect("run script with a long timeout");
        assert_eq!(outcome.exit_code, Some(0));
    }

    #[tokio::test]
    async fn times_out_and_cancels_the_process_tree() {
        let directory = tempfile::tempdir().expect("workspace");
        write_script(directory.path(), "run.sh", "#!/bin/sh\nsleep 30\n");
        let mut timeout = source("run.sh");
        timeout.timeout_ms = Some(100);
        let error = run_script_source(
            &timeout,
            directory.path(),
            Arc::new(ScriptCancellation::new()),
        )
        .await
        .expect_err("timeout");
        assert_eq!(error.code, "TRIGGER_SCRIPT_TIMEOUT");

        let cancellation = Arc::new(ScriptCancellation::new());
        let task = {
            let cancellation = cancellation.clone();
            let workspace = directory.path().to_path_buf();
            tokio::spawn(async move {
                run_script_source(&source("run.sh"), &workspace, cancellation).await
            })
        };
        tokio::time::sleep(Duration::from_millis(150)).await;
        let started = std::time::Instant::now();
        cancellation.cancel();
        let error = task.await.expect("join").expect_err("cancelled");
        assert_eq!(error.code, "TRIGGER_SCRIPT_CANCELLED");
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
