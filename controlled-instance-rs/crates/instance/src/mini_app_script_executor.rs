use std::{
    env,
    fs::{self, File},
    future::Future,
    io::{Read, Write},
    net::TcpListener,
    os::{
        fd::FromRawFd,
        unix::{fs::PermissionsExt, process::CommandExt},
    },
    path::{Path, PathBuf},
    pin::Pin,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
        Arc, OnceLock,
    },
    thread,
    time::{Duration, Instant},
};

use controlled_instance_protocol::{
    mint_entity_id, MiniAppScriptRunError, MiniAppScriptRunErrorCode, MiniAppScriptRunStatus,
};
use serde_json::Value;

const MACOS_SANDBOX_PROFILE: &str = "(version 1) (allow default) (deny network*)";
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

const PROBE_SCRIPT: &str = r#"
import fs from "node:fs";
import net from "node:net";
import cp from "node:child_process";
import { Worker } from "node:worker_threads";
const result = { readDenied:false, writeDenied:false, childProcessDenied:false, workerDenied:false, addonDenied:false, networkDenied:false, networkError:undefined };
const denied = (operation) => { try { operation(); return false; } catch (error) { return error?.code === "ERR_ACCESS_DENIED" || error?.code === "EACCES" || error?.code === "EPERM"; } };
result.readDenied = denied(() => fs.readFileSync(process.env.MINI_APP_PROBE_OUTSIDE, "utf8"));
result.writeDenied = denied(() => fs.writeFileSync(process.env.MINI_APP_PROBE_OUTSIDE, "changed"));
result.childProcessDenied = denied(() => cp.execFileSync(process.execPath, ["-e", "0"]));
result.workerDenied = denied(() => new Worker("0", { eval: true }));
result.addonDenied = process.permission.has("addons") === false;
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  result.ok = result.readDenied && result.writeDenied && result.childProcessDenied && result.workerDenied && result.addonDenied && result.networkDenied;
  fs.writeSync(3, JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
};
const socket = net.connect({ host: "127.0.0.1", port: Number(process.env.MINI_APP_PROBE_PORT) });
socket.on("connect", () => { result.networkDenied = false; socket.destroy(); finish(); });
socket.on("error", (error) => { result.networkDenied = true; result.networkError = error?.code || error?.message; finish(); });
socket.setTimeout(1000, () => { result.networkDenied = true; result.networkError = "timeout"; socket.destroy(); finish(); });
"#;

const SCRIPT_BOOTSTRAP: &str = r#"
import fs from "node:fs";
import { pathToFileURL } from "node:url";
const writeResult = (value) => fs.writeSync(3, JSON.stringify(value));
try {
  const payload = JSON.parse(fs.readFileSync(0, "utf8"));
  const module = await import(pathToFileURL(process.argv[1]).href);
  if (typeof module.run !== "function") throw new Error("Instance script must export an async run(input) function.");
  const output = await module.run(payload.input);
  const serialized = JSON.stringify(output);
  if (serialized === undefined) throw new Error("Instance script output is not JSON serializable.");
  writeResult({ ok: true, output: JSON.parse(serialized) });
  process.exit(0);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  writeResult({ ok: false, error: { code: "script_failed", message: message.slice(0, 4000) } });
  process.exit(1);
}
"#;

#[derive(Debug, Clone)]
pub struct MiniAppScriptIsolation {
    pub command: PathBuf,
    pub args: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MiniAppScriptProcessResult {
    pub status: MiniAppScriptRunStatus,
    pub output: Option<Value>,
    pub error: Option<MiniAppScriptRunError>,
    pub stdout: String,
    pub stderr: String,
    pub output_bytes: u64,
    pub output_truncated: bool,
}

impl Default for MiniAppScriptProcessResult {
    fn default() -> Self {
        Self {
            status: MiniAppScriptRunStatus::Failed,
            output: None,
            error: None,
            stdout: String::new(),
            stderr: String::new(),
            output_bytes: 0,
            output_truncated: false,
        }
    }
}

pub struct MiniAppScriptProcessRequest<'a> {
    pub entry_path: &'a Path,
    pub package_root: &'a Path,
    pub input: &'a Value,
    pub timeout_ms: u64,
    pub max_output_bytes: u64,
    pub cancelled: Arc<AtomicBool>,
}

pub trait MiniAppScriptRunner: Send + Sync {
    fn available(&self) -> bool;
    fn run<'a>(
        &'a self,
        request: MiniAppScriptProcessRequest<'a>,
    ) -> Pin<Box<dyn Future<Output = MiniAppScriptProcessResult> + Send + 'a>>;
}

impl MiniAppScriptRunner for MiniAppScriptExecutor {
    fn available(&self) -> bool {
        MiniAppScriptExecutor::available(self)
    }

    fn run<'a>(
        &'a self,
        request: MiniAppScriptProcessRequest<'a>,
    ) -> Pin<Box<dyn Future<Output = MiniAppScriptProcessResult> + Send + 'a>> {
        Box::pin(MiniAppScriptExecutor::run(self, request))
    }
}

pub struct MiniAppScriptExecutor {
    node: PathBuf,
    isolation: Option<MiniAppScriptIsolation>,
    reason: String,
}

struct SpawnOutcome {
    status: Option<std::process::ExitStatus>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    result: Vec<u8>,
    output_bytes: u64,
    truncated: bool,
    timed_out: bool,
    cancelled: bool,
    spawn_error: Option<String>,
}

impl MiniAppScriptExecutor {
    pub fn discover() -> Self {
        static DISCOVERED: OnceLock<(PathBuf, Option<MiniAppScriptIsolation>, String)> =
            OnceLock::new();
        let (node, isolation, reason) = DISCOVERED.get_or_init(probe_isolation).clone();
        Self {
            node,
            isolation,
            reason,
        }
    }

    pub fn available(&self) -> bool {
        self.isolation.is_some()
    }

    pub async fn run(
        &self,
        request: MiniAppScriptProcessRequest<'_>,
    ) -> MiniAppScriptProcessResult {
        let Some(isolation) = self.isolation.clone() else {
            return MiniAppScriptProcessResult {
                status: MiniAppScriptRunStatus::Failed,
                error: Some(MiniAppScriptRunError {
                    code: MiniAppScriptRunErrorCode::ScriptIsolationUnavailable,
                    message: if self.reason.is_empty() {
                        "Script execution isolation is unavailable.".to_string()
                    } else {
                        self.reason.clone()
                    },
                }),
                ..MiniAppScriptProcessResult::default()
            };
        };
        let node = self.node.clone();
        let (package_root, entry_path) = match (
            request.package_root.canonicalize(),
            request.entry_path.canonicalize(),
        ) {
            (Ok(package_root), Ok(entry_path)) if entry_path.starts_with(&package_root) => {
                (package_root, entry_path)
            }
            (Ok(_), Ok(_)) => {
                return MiniAppScriptProcessResult {
                    status: MiniAppScriptRunStatus::Failed,
                    error: Some(MiniAppScriptRunError {
                        code: MiniAppScriptRunErrorCode::ScriptFailed,
                        message: "Instance script entry escapes its package root.".to_string(),
                    }),
                    ..MiniAppScriptProcessResult::default()
                };
            }
            (Err(error), _) | (_, Err(error)) => {
                return MiniAppScriptProcessResult {
                    status: MiniAppScriptRunStatus::Failed,
                    error: Some(MiniAppScriptRunError {
                        code: MiniAppScriptRunErrorCode::ScriptFailed,
                        message: error.to_string(),
                    }),
                    ..MiniAppScriptProcessResult::default()
                };
            }
        };
        let input = serde_json::json!({ "input": request.input });
        let timeout_ms = request.timeout_ms;
        let max_output_bytes = request.max_output_bytes;
        let cancelled = request.cancelled;
        tokio::task::spawn_blocking(move || {
            let stdin = serde_json::to_vec(&input).unwrap_or_default();
            let node_args = vec![
                "--permission".to_string(),
                "--no-warnings".to_string(),
                format!("--allow-fs-read={}", package_root.display()),
                "--input-type=module".to_string(),
                "--eval".to_string(),
                SCRIPT_BOOTSTRAP.to_string(),
                entry_path.display().to_string(),
            ];
            let outcome = spawn_captured(
                &isolation,
                &node,
                &package_root,
                &stdin,
                Duration::from_millis(timeout_ms.max(1)),
                max_output_bytes,
                cancelled,
                vec![
                    ("TZ".to_string(), "UTC".to_string()),
                    ("LANG".to_string(), "C.UTF-8".to_string()),
                    ("LC_ALL".to_string(), "C.UTF-8".to_string()),
                    ("NODE_NO_WARNINGS".to_string(), "1".to_string()),
                ],
                node_args,
            );
            project_run_outcome(outcome, timeout_ms, max_output_bytes)
        })
        .await
        .unwrap_or_else(|error| MiniAppScriptProcessResult {
            status: MiniAppScriptRunStatus::Failed,
            error: Some(MiniAppScriptRunError {
                code: MiniAppScriptRunErrorCode::ScriptFailed,
                message: format!("Script runner task failed: {error}"),
            }),
            ..MiniAppScriptProcessResult::default()
        })
    }
}

fn node_executable() -> PathBuf {
    let requested = env::var_os("TASK_HANDOFF_NODE")
        .or_else(|| env::var_os("TASK_HANDOFF_JS_RUNTIME_BIN"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("node"));
    if executable(&requested) {
        return fs::canonicalize(&requested).unwrap_or(requested);
    }
    if requested.components().count() > 1 || requested.is_absolute() {
        return requested;
    }
    env::var_os("PATH")
        .and_then(|path| {
            env::split_paths(&path)
                .map(|directory| directory.join(&requested))
                .find(|candidate| executable(candidate))
        })
        .and_then(|candidate| fs::canonicalize(candidate).ok())
        .unwrap_or(requested)
}

fn executable(path: &Path) -> bool {
    path.metadata()
        .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

fn isolation_candidates() -> Vec<MiniAppScriptIsolation> {
    if env::consts::OS == "macos" {
        let command = PathBuf::from("/usr/bin/sandbox-exec");
        return executable(&command)
            .then(|| MiniAppScriptIsolation {
                command,
                args: vec!["-p".to_string(), MACOS_SANDBOX_PROFILE.to_string()],
            })
            .into_iter()
            .collect();
    }
    if env::consts::OS != "linux" {
        return Vec::new();
    }
    let Some(unshare) = ["/usr/bin/unshare", "/bin/unshare"]
        .into_iter()
        .map(PathBuf::from)
        .find(|path| executable(path))
    else {
        return Vec::new();
    };
    let mut candidates = vec![
        MiniAppScriptIsolation {
            command: unshare.clone(),
            args: vec!["-Urn".to_string(), "--".to_string()],
        },
        MiniAppScriptIsolation {
            command: unshare.clone(),
            args: vec!["-n".to_string(), "--".to_string()],
        },
    ];
    if let Some(sudo) = ["/usr/bin/sudo", "/bin/sudo"]
        .into_iter()
        .map(PathBuf::from)
        .find(|path| executable(path))
    {
        candidates.push(MiniAppScriptIsolation {
            command: sudo,
            args: vec![
                "-n".to_string(),
                unshare.display().to_string(),
                "-n".to_string(),
                "--".to_string(),
            ],
        });
    }
    candidates
}

fn probe_isolation() -> (PathBuf, Option<MiniAppScriptIsolation>, String) {
    let node = node_executable();
    let root = env::temp_dir().join(format!(
        "task-handoff-mini-app-probe-{}",
        mint_entity_id("probe")
    ));
    let result = (|| {
        fs::create_dir_all(root.join("allowed"))?;
        let root = fs::canonicalize(&root)?;
        let allowed = root.join("allowed");
        let outside = root.join("outside.txt");
        fs::write(&outside, b"outside")?;
        fs::write(allowed.join("probe.mjs"), PROBE_SCRIPT)?;
        let listener = TcpListener::bind(("127.0.0.1", 0))?;
        let port = listener.local_addr()?.port();
        let mut failures = Vec::new();
        for candidate in isolation_candidates() {
            let outcome = spawn_captured(
                &candidate,
                &node,
                &allowed,
                b"",
                PROBE_TIMEOUT,
                64 * 1024,
                Arc::new(AtomicBool::new(false)),
                vec![
                    ("TZ".to_string(), "UTC".to_string()),
                    ("LANG".to_string(), "C.UTF-8".to_string()),
                    ("LC_ALL".to_string(), "C.UTF-8".to_string()),
                    ("NODE_NO_WARNINGS".to_string(), "1".to_string()),
                    (
                        "MINI_APP_PROBE_OUTSIDE".to_string(),
                        outside.display().to_string(),
                    ),
                    ("MINI_APP_PROBE_PORT".to_string(), port.to_string()),
                ],
                vec![
                    "--permission".to_string(),
                    "--no-warnings".to_string(),
                    format!("--allow-fs-read={}", allowed.display()),
                    allowed.join("probe.mjs").display().to_string(),
                ],
            );
            let connected = listener
                .set_nonblocking(true)
                .ok()
                .and_then(|_| listener.accept().ok())
                .is_some();
            let parsed = serde_json::from_slice::<Value>(&outcome.result).ok();
            let denied = parsed.as_ref().is_some_and(|value| {
                [
                    "readDenied",
                    "writeDenied",
                    "childProcessDenied",
                    "workerDenied",
                    "addonDenied",
                ]
                .iter()
                .all(|key| value.get(key).and_then(Value::as_bool) == Some(true))
            });
            if outcome.status.is_some_and(|status| status.success()) && denied && !connected {
                return Ok((node.clone(), Some(candidate), String::new()));
            }
            failures.push(
                outcome
                    .spawn_error
                    .or_else(|| {
                        String::from_utf8_lossy(&outcome.stderr)
                            .trim()
                            .to_string()
                            .into()
                    })
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| {
                        if connected {
                            "The probe process could reach the host network.".to_string()
                        } else {
                            "The script isolation probe did not deny every probe operation."
                                .to_string()
                        }
                    }),
            );
        }
        Ok::<_, std::io::Error>((
            node.clone(),
            None,
            if failures.is_empty() {
                "No supported process/network isolation primitive is available.".to_string()
            } else {
                failures.join("; ")
            },
        ))
    })();
    let _ = fs::remove_dir_all(&root);
    result.unwrap_or_else(|error| (node, None, error.to_string()))
}

fn spawn_captured(
    isolation: &MiniAppScriptIsolation,
    node: &Path,
    cwd: &Path,
    stdin: &[u8],
    timeout: Duration,
    max_output_bytes: u64,
    cancelled: Arc<AtomicBool>,
    envs: Vec<(String, String)>,
    node_args: Vec<String>,
) -> SpawnOutcome {
    let mut fds = [0i32; 2];
    if unsafe { libc::pipe(fds.as_mut_ptr()) } != 0 {
        return SpawnOutcome {
            status: None,
            stdout: Vec::new(),
            stderr: Vec::new(),
            result: Vec::new(),
            output_bytes: 0,
            truncated: false,
            timed_out: false,
            cancelled: false,
            spawn_error: Some(std::io::Error::last_os_error().to_string()),
        };
    }
    let read_fd = fds[0];
    let write_fd = fds[1];
    let mut command = Command::new(&isolation.command);
    command
        .args(&isolation.args)
        .arg(node)
        .args(&node_args)
        .current_dir(cwd)
        .env_clear()
        .envs(envs)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    unsafe {
        command.pre_exec(move || {
            if libc::setpgid(0, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            if libc::dup2(write_fd, 3) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            if write_fd != 3 {
                libc::close(write_fd);
            }
            if read_fd != 3 {
                libc::close(read_fd);
            }
            Ok(())
        });
    }
    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            unsafe {
                libc::close(read_fd);
                libc::close(write_fd);
            }
            return SpawnOutcome {
                status: None,
                stdout: Vec::new(),
                stderr: Vec::new(),
                result: Vec::new(),
                output_bytes: 0,
                truncated: false,
                timed_out: false,
                cancelled: false,
                spawn_error: Some(error.to_string()),
            };
        }
    };
    unsafe { libc::close(write_fd) };
    let pid = Arc::new(AtomicU32::new(child.id()));
    let total = Arc::new(AtomicUsize::new(0));
    let truncated = Arc::new(AtomicBool::new(false));
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdin_pipe = child.stdin.take();
    let stdout_reader = stdout.map(|reader| {
        spawn_reader(
            reader,
            max_output_bytes,
            total.clone(),
            truncated.clone(),
            pid.clone(),
        )
    });
    let stderr_reader = stderr.map(|reader| {
        spawn_reader(
            reader,
            max_output_bytes,
            total.clone(),
            truncated.clone(),
            pid.clone(),
        )
    });
    let result_reader = {
        let file = unsafe { File::from_raw_fd(read_fd) };
        Some(spawn_reader(
            file,
            max_output_bytes,
            total.clone(),
            truncated.clone(),
            pid.clone(),
        ))
    };
    if let Some(mut stdin_pipe) = stdin_pipe {
        let bytes = stdin.to_vec();
        thread::spawn(move || {
            let _ = stdin_pipe.write_all(&bytes);
        });
    }
    let started = Instant::now();
    let mut timed_out = false;
    let mut was_cancelled = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(error) => {
                return SpawnOutcome {
                    status: None,
                    stdout: Vec::new(),
                    stderr: Vec::new(),
                    result: Vec::new(),
                    output_bytes: 0,
                    truncated: false,
                    timed_out: false,
                    cancelled: false,
                    spawn_error: Some(error.to_string()),
                };
            }
        }
        if cancelled.load(Ordering::SeqCst) {
            was_cancelled = true;
            kill_process_group(pid.load(Ordering::SeqCst));
            break child.wait().ok();
        }
        if started.elapsed() >= timeout {
            timed_out = true;
            kill_process_group(pid.load(Ordering::SeqCst));
            break child.wait().ok();
        }
        thread::sleep(Duration::from_millis(20));
    };
    let stdout = stdout_reader
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    let stderr = stderr_reader
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    let result = result_reader
        .and_then(|reader| reader.join().ok())
        .unwrap_or_default();
    SpawnOutcome {
        status,
        stdout,
        stderr,
        result,
        output_bytes: total.load(Ordering::SeqCst) as u64,
        truncated: truncated.load(Ordering::SeqCst),
        timed_out,
        cancelled: was_cancelled,
        spawn_error: None,
    }
}

fn spawn_reader<R: Read + Send + 'static>(
    mut reader: R,
    limit: u64,
    total: Arc<AtomicUsize>,
    truncated: Arc<AtomicBool>,
    pid: Arc<AtomicU32>,
) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut output = Vec::new();
        let mut buffer = [0u8; 8192];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    let previous = total.fetch_add(read, Ordering::SeqCst);
                    let remaining = (limit as usize).saturating_sub(previous);
                    if remaining > 0 {
                        output.extend_from_slice(&buffer[..read.min(remaining)]);
                    }
                    if previous + read > limit as usize {
                        truncated.store(true, Ordering::SeqCst);
                        kill_process_group(pid.load(Ordering::SeqCst));
                    }
                }
            }
        }
        output
    })
}

fn kill_process_group(pid: u32) {
    if pid == 0 {
        return;
    }
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
        libc::kill(pid as i32, libc::SIGKILL);
    }
}

fn project_run_outcome(
    outcome: SpawnOutcome,
    timeout_ms: u64,
    max_output_bytes: u64,
) -> MiniAppScriptProcessResult {
    let stdout = String::from_utf8_lossy(&outcome.stdout).to_string();
    let stderr = String::from_utf8_lossy(&outcome.stderr).to_string();
    let base = MiniAppScriptProcessResult {
        status: MiniAppScriptRunStatus::Failed,
        output: None,
        error: None,
        stdout,
        stderr,
        output_bytes: outcome.output_bytes,
        output_truncated: outcome.truncated,
    };
    if outcome.cancelled {
        return MiniAppScriptProcessResult {
            status: MiniAppScriptRunStatus::Cancelled,
            error: Some(MiniAppScriptRunError {
                code: MiniAppScriptRunErrorCode::ScriptCancelled,
                message: "The script run was cancelled.".to_string(),
            }),
            ..base
        };
    }
    if outcome.timed_out {
        return MiniAppScriptProcessResult {
            status: MiniAppScriptRunStatus::TimedOut,
            error: Some(MiniAppScriptRunError {
                code: MiniAppScriptRunErrorCode::ScriptTimeout,
                message: format!("The script exceeded {timeout_ms} ms."),
            }),
            ..base
        };
    }
    if outcome.output_bytes > max_output_bytes {
        return MiniAppScriptProcessResult {
            status: MiniAppScriptRunStatus::OutputTooLarge,
            error: Some(MiniAppScriptRunError {
                code: MiniAppScriptRunErrorCode::ScriptOutputTooLarge,
                message: format!("The script exceeded {max_output_bytes} output bytes."),
            }),
            ..base
        };
    }
    if let Some(error) = outcome.spawn_error {
        return MiniAppScriptProcessResult {
            status: MiniAppScriptRunStatus::Failed,
            error: Some(MiniAppScriptRunError {
                code: MiniAppScriptRunErrorCode::ScriptFailed,
                message: error,
            }),
            ..base
        };
    }
    let parsed = serde_json::from_slice::<Value>(&outcome.result).ok();
    let Some(parsed) = parsed else {
        return MiniAppScriptProcessResult {
            status: MiniAppScriptRunStatus::Failed,
            error: Some(MiniAppScriptRunError {
                code: MiniAppScriptRunErrorCode::ScriptFailed,
                message: "The script runner did not return a structured result.".to_string(),
            }),
            ..base
        };
    };
    if parsed.get("ok").and_then(Value::as_bool) == Some(true) {
        return MiniAppScriptProcessResult {
            status: MiniAppScriptRunStatus::Succeeded,
            output: parsed.get("output").cloned(),
            ..base
        };
    }
    MiniAppScriptProcessResult {
        status: MiniAppScriptRunStatus::Failed,
        error: Some(MiniAppScriptRunError {
            code: MiniAppScriptRunErrorCode::ScriptFailed,
            message: parsed
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or("The script failed.")
                .to_string(),
        }),
        ..base
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn write_script(root: &Path, source: &str) -> PathBuf {
        let entry = root.join("script.mjs");
        fs::write(&entry, source).expect("write script");
        entry
    }

    fn request<'a>(
        package_root: &'a Path,
        entry_path: &'a Path,
        input: &'a Value,
        timeout_ms: u64,
        max_output_bytes: u64,
        cancelled: Arc<AtomicBool>,
    ) -> MiniAppScriptProcessRequest<'a> {
        MiniAppScriptProcessRequest {
            package_root,
            entry_path,
            input,
            timeout_ms,
            max_output_bytes,
            cancelled,
        }
    }

    #[tokio::test]
    async fn executor_runs_package_local_scripts_and_denies_outside_reads() {
        let executor = MiniAppScriptExecutor::discover();
        if !executor.available() {
            eprintln!("script isolation unavailable: {}", executor.reason);
            return;
        }
        let root = tempfile::tempdir().expect("tempdir");
        let input = json!({ "profile": "strict" });
        let entry = write_script(
            root.path(),
            "export async function run(input) { console.log('started'); return { ok: input.profile === 'strict' }; }",
        );
        let result = executor
            .run(request(
                root.path(),
                &entry,
                &input,
                5_000,
                1024 * 1024,
                Arc::new(AtomicBool::new(false)),
            ))
            .await;
        assert_eq!(
            result.status,
            MiniAppScriptRunStatus::Succeeded,
            "{result:?}"
        );
        assert_eq!(result.output, Some(json!({ "ok": true })));
        assert!(result.stdout.contains("started"));

        let outside = root
            .path()
            .parent()
            .expect("parent")
            .join(format!("outside-{}.txt", mint_entity_id("probe")));
        fs::write(&outside, "outside").expect("write outside");
        let entry = write_script(
            root.path(),
            &format!(
                "import fs from 'node:fs'; export async function run() {{ try {{ fs.readFileSync({}, 'utf8'); return {{ denied: false }}; }} catch (error) {{ return {{ denied: error?.code === 'ERR_ACCESS_DENIED' || error?.code === 'EACCES' || error?.code === 'EPERM' }}; }} }}",
                serde_json::to_string(&outside.display().to_string()).expect("json path")
            ),
        );
        let result = executor
            .run(request(
                root.path(),
                &entry,
                &json!({}),
                5_000,
                1024 * 1024,
                Arc::new(AtomicBool::new(false)),
            ))
            .await;
        let _ = fs::remove_file(outside);
        assert_eq!(
            result.status,
            MiniAppScriptRunStatus::Succeeded,
            "{result:?}"
        );
        assert_eq!(result.output, Some(json!({ "denied": true })));
    }

    #[tokio::test]
    async fn executor_terminates_timeouts_cancellations_and_excess_output() {
        let executor = MiniAppScriptExecutor::discover();
        if !executor.available() {
            eprintln!("script isolation unavailable: {}", executor.reason);
            return;
        }
        let root = tempfile::tempdir().expect("tempdir");
        let input = json!({});
        let entry = write_script(
            root.path(),
            "export async function run() { await new Promise((resolve) => setTimeout(resolve, 5000)); return { ok: true }; }",
        );
        let timed_out = executor
            .run(request(
                root.path(),
                &entry,
                &input,
                100,
                1024 * 1024,
                Arc::new(AtomicBool::new(false)),
            ))
            .await;
        assert_eq!(
            timed_out.status,
            MiniAppScriptRunStatus::TimedOut,
            "{timed_out:?}"
        );
        assert_eq!(
            timed_out.error.as_ref().map(|error| error.code),
            Some(MiniAppScriptRunErrorCode::ScriptTimeout)
        );

        let cancelled = Arc::new(AtomicBool::new(false));
        let cancel_signal = cancelled.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(50));
            cancel_signal.store(true, Ordering::SeqCst);
        });
        let cancelled_result = executor
            .run(request(
                root.path(),
                &entry,
                &input,
                5_000,
                1024 * 1024,
                cancelled,
            ))
            .await;
        assert_eq!(
            cancelled_result.status,
            MiniAppScriptRunStatus::Cancelled,
            "{cancelled_result:?}"
        );
        assert_eq!(
            cancelled_result.error.as_ref().map(|error| error.code),
            Some(MiniAppScriptRunErrorCode::ScriptCancelled)
        );

        let entry = write_script(
            root.path(),
            "export async function run() { process.stdout.write('x'.repeat(10000)); return { ok: true }; }",
        );
        let oversized = executor
            .run(request(
                root.path(),
                &entry,
                &input,
                5_000,
                1024,
                Arc::new(AtomicBool::new(false)),
            ))
            .await;
        assert_eq!(
            oversized.status,
            MiniAppScriptRunStatus::OutputTooLarge,
            "{oversized:?}"
        );
        assert_eq!(
            oversized.error.as_ref().map(|error| error.code),
            Some(MiniAppScriptRunErrorCode::ScriptOutputTooLarge)
        );
        assert!(oversized.output_truncated);
    }
}
