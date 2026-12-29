use std::{
    env, fs,
    future::Future,
    net::TcpListener,
    path::{Path, PathBuf},
    pin::Pin,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, OnceLock,
    },
    time::{Duration, Instant},
};

use controlled_instance_protocol::{
    ThMiniAppEngineCapability, ThMiniAppError, ThMiniAppErrorCode, ThMiniAppExecutorIsolation,
    TH_MINI_APP_BACKEND_ABI_VERSION, TH_MINI_APP_MAX_OUTPUT_BYTES,
};
use semver::{Version, VersionReq};
use serde_json::Value;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::sleep,
};
use uuid::Uuid;

use crate::th_mini_app_debug_trace::SharedThMiniAppDebugTrace;

const MACOS_SANDBOX_PROFILE: &str = "(version 1) (allow default) (deny network*)";
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
const STREAM_LIMIT_BYTES: usize = 64 * 1024;
const RESULT_GRACE: Duration = Duration::from_millis(100);
const MAX_FRAME_BYTES: usize = TH_MINI_APP_MAX_OUTPUT_BYTES as usize + STREAM_LIMIT_BYTES;

const PROBE_SCRIPT: &str = r#"
import fs from "node:fs";
import net from "node:net";
import cp from "node:child_process";
import { Worker } from "node:worker_threads";
const result = { allowedRead:false, readOutsideDenied:false, writeOutsideDenied:false, childProcessDenied:false, workerDenied:false, addonDenied:false, networkDenied:false };
try { fs.readFileSync(process.argv[1], "utf8"); result.allowedRead = true; } catch {}
const denied = (operation) => { try { operation(); return false; } catch (error) { return error?.code === "ERR_ACCESS_DENIED" || error?.code === "EACCES" || error?.code === "EPERM"; } };
result.readOutsideDenied = denied(() => fs.readFileSync(process.env.TH_MINI_APP_PROBE_OUTSIDE, "utf8"));
result.writeOutsideDenied = denied(() => fs.writeFileSync(process.env.TH_MINI_APP_PROBE_OUTSIDE, "changed"));
result.childProcessDenied = denied(() => cp.execFileSync(process.execPath, ["-e", "0"]));
result.workerDenied = denied(() => new Worker("0", { eval: true }));
result.addonDenied = process.permission?.has("addons") === false;
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  result.ok = ["allowedRead", "readOutsideDenied", "writeOutsideDenied", "childProcessDenied", "workerDenied", "addonDenied", "networkDenied"].every((key) => result[key] === true);
  process.stdout.write("__TH_MINI_APP_PROBE__" + JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
};
const socket = net.connect({ host: "127.0.0.1", port: Number(process.env.TH_MINI_APP_PROBE_PORT) });
socket.on("connect", () => { result.networkDenied = false; socket.destroy(); finish(); });
socket.on("error", () => { result.networkDenied = true; finish(); });
socket.setTimeout(1000, () => { result.networkDenied = true; socket.destroy(); finish(); });
"#;

const NODE_GUEST_BOOTSTRAP: &str = r#"
import readline from "node:readline";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ABI = 1;
const MAX_MESSAGE = 17 * 1024 * 1024;
const writeFrame = (frame, callback) => process.stdout.write(JSON.stringify(frame) + "\n", callback);
console.log = console.error;
console.info = console.error;
console.debug = console.error;
console.warn = console.error;

let invocation;
let controller = new AbortController();
let completed = false;
let callSequence = 0;
const pending = new Map();

function hostCall(capability, operation, input) {
  if (completed) return Promise.reject(Object.assign(new Error("The th-mini-app invocation is complete."), { code: "capability_denied" }));
  return new Promise((resolve, reject) => {
    callSequence += 1;
    const callId = String(callSequence);
    pending.set(callId, { resolve, reject });
    writeFrame({ type: "host-call", abiVersion: ABI, requestId: invocation.requestId, callId, capability, operation, input });
  });
}

function assertVirtualPath(value, write) {
  if (typeof value !== "string" || value.includes("\\") || value.includes("\0")) throw Object.assign(new Error("Invalid virtual path."), { code: "capability_denied" });
  const normalized = path.posix.normalize(value);
  if (normalized !== value) throw Object.assign(new Error("Virtual paths must be normalized."), { code: "capability_denied" });
  if (value === "/app" || value.startsWith("/app/")) {
    if (write) throw Object.assign(new Error("The /app view is read-only."), { code: "capability_denied" });
    return "app";
  }
  if (value === "/workspace" || value.startsWith("/workspace/")) return write ? "workspace.write" : "workspace.read";
  if (value === "/instance" || value.startsWith("/instance/")) return write ? "workspace.write" : "workspace.read";
  if (value === "/data" || value.startsWith("/data/")) return "storage";
  throw Object.assign(new Error("The path is outside /app, /workspace, /instance, or /data."), { code: "capability_denied" });
}

function fileCall(operation, pathValue, input, write) {
  return hostCall(assertVirtualPath(pathValue, write), operation, input);
}

const virtualFs = Object.freeze({
  async readFile(pathValue, encoding = "utf8") {
    const result = await fileCall("fs.readFile", pathValue, { path: pathValue, encoding }, false);
    return result.content;
  },
  writeFile(pathValue, content, encoding = "utf8") {
    return fileCall("fs.writeFile", pathValue, { path: pathValue, content, encoding }, true);
  },
  readdir(pathValue) { return fileCall("fs.readdir", pathValue, { path: pathValue }, false); },
  stat(pathValue) { return fileCall("fs.stat", pathValue, { path: pathValue }, false); },
  remove(pathValue) { return fileCall("fs.remove", pathValue, { path: pathValue }, true); },
  mkdir(pathValue, recursive = false) { return fileCall("fs.mkdir", pathValue, { path: pathValue, recursive }, true); },
  rename(from, to) {
    const capability = assertVirtualPath(from, true);
    if (assertVirtualPath(to, true) !== capability) throw Object.assign(new Error("A rename cannot cross capability roots."), { code: "capability_denied" });
    return hostCall(capability, "fs.rename", { from, to });
  },
});

const storage = Object.freeze({
  get: (key) => hostCall("storage", "storage.get", { key }),
  set: (key, value) => hostCall("storage", "storage.set", { key, value }),
  delete: (key) => hostCall("storage", "storage.delete", { key }),
  keys: () => hostCall("storage", "storage.keys", {}),
});
const http = Object.freeze({ fetch: (input) => hostCall("http.fetch", "http.fetch", input) });
const ai = Object.freeze({
  listSessions: (input = {}) => hostCall("ai", "ai.sessions.list", input),
  readSession: (input) => hostCall("ai", "ai.sessions.read", input),
  readTurn: (input) => hostCall("ai", "ai.sessions.turns.read", input),
  createSession: (input) => hostCall("ai", "ai.sessions.create", input),
});

function contextFor(frame) {
  return Object.freeze({
    app: Object.freeze({ id: frame.appId, revision: frame.revision }),
    method: frame.method,
    capabilities: Object.freeze([...frame.capabilities]),
    fs: virtualFs,
    storage,
    http,
    ai,
    signal: controller.signal,
    log: (...args) => console.error(...args),
  });
}

function serializeError(error) {
  const allowed = new Set(["capability_denied", "capability_unavailable", "backend_failed"]);
  const code = allowed.has(error && error.code) ? error.code : "backend_failed";
  const message = error instanceof Error ? error.message : String(error);
  return { code, message: String(message || "The th-mini-app backend failed.").slice(0, 4000), retryable: false };
}

function finish(frame) {
  if (completed) return;
  completed = true;
  writeFrame(frame, () => process.exit(frame.ok ? 0 : 1));
}

async function runInvoke(frame) {
  invocation = frame;
  const module = await import(pathToFileURL(process.argv[1]).href);
  const methods = module.methods && typeof module.methods === "object" ? module.methods : undefined;
  const handlers = new Map(Object.entries(methods || {}));
  if (typeof module.registerTools === "function") {
    const names = Object.freeze(frame.toolNames.slice());
    await module.registerTools(Object.freeze({
      names,
      register(name, handler) {
        if (!names.includes(name)) throw new Error("Undeclared backend tool: " + name);
        if (typeof handler !== "function") throw new Error("Invalid backend tool handler: " + name);
        if (handlers.has(name)) throw new Error("Duplicate backend handler: " + name);
        handlers.set(name, handler);
        return () => handlers.get(name) === handler && handlers.delete(name);
      },
    }));
  }
  const handler = handlers.get(frame.method);
  if (typeof handler !== "function") {
    finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: false, error: { code: "backend_failed", message: "The backend does not export the declared method.", retryable: false } });
    return;
  }
  try {
    const output = await handler(frame.input, contextFor(frame));
    const serialized = JSON.stringify(output);
    if (serialized === undefined) throw new Error("The backend method returned a non-JSON result.");
    finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: true, result: JSON.parse(serialized) });
  } catch (error) {
    finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: false, error: serializeError(error) });
  }
}

function handleHostResult(frame) {
  const entry = pending.get(frame.callId);
  if (!entry) throw new Error("The host returned an unknown call ID.");
  pending.delete(frame.callId);
  if (frame.ok) entry.resolve(frame.result);
  else entry.reject(Object.assign(new Error(frame.error && frame.error.message || "The host capability call failed."), { code: frame.error && frame.error.code || "capability_denied" }));
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  try {
    if (Buffer.byteLength(line, "utf8") > MAX_MESSAGE) throw new Error("Executor frame exceeded the limit.");
    const frame = JSON.parse(line);
    if (frame.type === "invoke" && !invocation) {
      void runInvoke(frame).catch((error) => finish({ type: "result", abiVersion: ABI, requestId: frame.requestId, ok: false, error: serializeError(error) }));
      return;
    }
    if (frame.type === "host-result" && invocation && frame.requestId === invocation.requestId) {
      handleHostResult(frame);
      return;
    }
    if (frame.type === "cancel" && invocation && frame.requestId === invocation.requestId) {
      controller.abort(new Error("The th-mini-app invocation was cancelled."));
      return;
    }
    throw new Error("Unexpected executor frame.");
  } catch (error) {
    if (invocation) finish({ type: "result", abiVersion: ABI, requestId: invocation.requestId, ok: false, error: serializeError(error) });
    else process.exit(1);
  }
});
"#;

type HostCallFuture = Pin<Box<dyn Future<Output = Result<Value, ThMiniAppError>> + Send + 'static>>;
pub(crate) type ThMiniAppHostCallHandler = Arc<dyn Fn(Value) -> HostCallFuture + Send + Sync>;

#[derive(Clone)]
pub(crate) struct ThMiniAppExecutionRequest {
    pub request_id: String,
    pub app_id: String,
    pub revision: u64,
    pub backend_root: PathBuf,
    pub tool_names: Vec<String>,
    pub entry_path: PathBuf,
    pub method: String,
    pub input: Value,
    pub capabilities: Vec<controlled_instance_protocol::ThMiniAppCapability>,
    pub timeout_ms: u64,
    pub max_output_bytes: u64,
    pub cancelled: Arc<AtomicBool>,
    pub host_call: ThMiniAppHostCallHandler,
    pub debug_trace: Option<SharedThMiniAppDebugTrace>,
}

#[derive(Debug, Clone)]
struct Isolation {
    kind: String,
    command: PathBuf,
    args: Vec<String>,
}

#[derive(Clone)]
pub(crate) struct ThMiniAppNodeExecutor {
    node: Option<PathBuf>,
    version: Option<String>,
    isolation: Option<Isolation>,
    reason: String,
}

impl ThMiniAppNodeExecutor {
    pub fn discover() -> Self {
        static DISCOVERED: OnceLock<ThMiniAppNodeExecutor> = OnceLock::new();
        DISCOVERED.get_or_init(probe_executor).clone()
    }

    pub fn engine_capability(&self) -> ThMiniAppEngineCapability {
        let available = self.available();
        ThMiniAppEngineCapability {
            engine: "node".to_string(),
            available,
            abi_versions: if available {
                vec![TH_MINI_APP_BACKEND_ABI_VERSION]
            } else {
                Vec::new()
            },
            isolation: ThMiniAppExecutorIsolation {
                available,
                kind: self
                    .isolation
                    .as_ref()
                    .map(|value| value.kind.clone())
                    .unwrap_or_else(|| "none".to_string()),
                reason: (!available)
                    .then(|| self.reason.clone())
                    .filter(|value| !value.is_empty()),
            },
        }
    }

    pub fn available(&self) -> bool {
        self.node.is_some() && self.version.is_some() && self.isolation.is_some()
    }

    pub fn supports(&self, version_range: &str, abi_version: u64) -> bool {
        if abi_version != TH_MINI_APP_BACKEND_ABI_VERSION || !self.available() {
            return false;
        }
        let Some(version) = self
            .version
            .as_deref()
            .and_then(|value| Version::parse(value).ok())
        else {
            return false;
        };
        VersionReq::parse(version_range)
            .map(|requirement| requirement.matches(&version))
            .unwrap_or(false)
    }

    pub async fn invoke(
        &self,
        request: ThMiniAppExecutionRequest,
    ) -> Result<Value, ThMiniAppError> {
        let Some(node) = self.node.as_ref() else {
            return Err(error(
                ThMiniAppErrorCode::EngineUnavailable,
                self.reason.clone(),
            ));
        };
        let Some(isolation) = self.isolation.as_ref() else {
            return Err(error(
                ThMiniAppErrorCode::EngineUnavailable,
                self.reason.clone(),
            ));
        };
        let backend_root = request.backend_root.canonicalize().map_err(|_| {
            error(
                ThMiniAppErrorCode::BackendInvalid,
                "The backend package root is unavailable.",
            )
        })?;
        let entry = request.entry_path.canonicalize().map_err(|_| {
            error(
                ThMiniAppErrorCode::BackendInvalid,
                "The backend entry is unavailable.",
            )
        })?;
        if !entry.starts_with(&backend_root) {
            return Err(error(
                ThMiniAppErrorCode::BackendInvalid,
                "The backend entry escapes its package.",
            ));
        }

        let mut command = Command::new(&isolation.command);
        command
            .args(&isolation.args)
            .arg(node)
            .args([
                "--permission",
                "--no-warnings",
                &format!("--allow-fs-read={}", backend_root.display()),
                "--input-type=module",
                "--eval",
                NODE_GUEST_BOOTSTRAP,
            ])
            .arg(&entry)
            .current_dir(&backend_root)
            .env_clear()
            .env("TZ", "UTC")
            .env("LANG", "C.UTF-8")
            .env("LC_ALL", "C.UTF-8")
            .env("NODE_NO_WARNINGS", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.as_std_mut().process_group(0);
        }
        let mut child = command.spawn().map_err(|cause| {
            error(
                ThMiniAppErrorCode::ExecutorCrashed,
                format!("Failed to start the Node backend: {cause}"),
            )
        })?;
        let pid = child.id();
        let stdout = child.stdout.take().ok_or_else(|| {
            error(
                ThMiniAppErrorCode::ExecutorCrashed,
                "The Node backend has no stdout pipe.",
            )
        })?;
        let mut stdin = child.stdin.take().ok_or_else(|| {
            error(
                ThMiniAppErrorCode::ExecutorCrashed,
                "The Node backend has no stdin pipe.",
            )
        })?;
        let stderr = child.stderr.take();
        let stderr_bytes = Arc::new(AtomicUsize::new(0));
        let stderr_task = stderr.map(|stderr| {
            let total = stderr_bytes.clone();
            let trace = request.debug_trace.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr);
                let mut line = String::new();
                loop {
                    line.clear();
                    match reader.read_line(&mut line).await {
                        Ok(0) | Err(_) => break,
                        Ok(read) => {
                            let previous = total.fetch_add(read, Ordering::SeqCst);
                            if let Some(trace) = trace.as_deref() {
                                trace.stderr(line.trim_end_matches(['\r', '\n']));
                            }
                            if previous.saturating_add(read) > STREAM_LIMIT_BYTES {
                                break;
                            }
                        }
                    }
                }
            })
        });

        let invoke = serde_json::json!({
            "type": "invoke",
            "abiVersion": TH_MINI_APP_BACKEND_ABI_VERSION,
            "requestId": request.request_id,
            "appId": request.app_id,
            "revision": request.revision,
            "method": request.method,
            "toolNames": request.tool_names,
            "input": request.input,
            "capabilities": request.capabilities,
            "limits": {
                "timeoutMs": request.timeout_ms,
                "maxOutputBytes": request.max_output_bytes,
                "maxInputBytes": 1024 * 1024,
            }
        });
        let mut frame = serde_json::to_string(&invoke)
            .map_err(|cause| error(ThMiniAppErrorCode::ExecutorCrashed, cause.to_string()))?;
        frame.push('\n');
        stdin.write_all(frame.as_bytes()).await.map_err(|cause| {
            error(
                ThMiniAppErrorCode::ExecutorCrashed,
                format!("Failed to start the th-mini-app invocation: {cause}"),
            )
        })?;
        stdin.flush().await.map_err(|cause| {
            error(
                ThMiniAppErrorCode::ExecutorCrashed,
                format!("Failed to flush the th-mini-app invocation: {cause}"),
            )
        })?;

        let mut lines = BufReader::new(stdout).lines();
        let started = Instant::now();
        let timeout = Duration::from_millis(request.timeout_ms.max(1));
        let mut stdout_bytes = 0_usize;
        let mut seen_calls = std::collections::HashSet::new();

        let outcome = loop {
            if request.cancelled.load(Ordering::SeqCst) {
                let _ = stdin
                    .write_all(
                        format!(
                            "{{\"type\":\"cancel\",\"abiVersion\":{},\"requestId\":{}}}\n",
                            TH_MINI_APP_BACKEND_ABI_VERSION,
                            serde_json::to_string(&request.request_id)
                                .unwrap_or_else(|_| "\"\"".into())
                        )
                        .as_bytes(),
                    )
                    .await;
                sleep(RESULT_GRACE).await;
                terminate(pid);
                break Err(error(
                    ThMiniAppErrorCode::Cancelled,
                    "The th-mini-app invocation was cancelled.",
                ));
            }
            if started.elapsed() >= timeout {
                terminate(pid);
                break Err(error(
                    ThMiniAppErrorCode::Timeout,
                    format!("The th-mini-app method exceeded {} ms.", request.timeout_ms),
                ));
            }
            let next = tokio::select! {
                line = lines.next_line() => line,
                _ = sleep(Duration::from_millis(20)) => {
                    if stderr_bytes.load(Ordering::SeqCst) > STREAM_LIMIT_BYTES {
                        terminate(pid);
                        break Err(error(ThMiniAppErrorCode::LimitExceeded, "The th-mini-app worker exceeded its diagnostic output limit."));
                    }
                    continue;
                }
            };
            let line = match next {
                Ok(Some(line)) => line,
                Ok(None) => {
                    break Err(error(
                        ThMiniAppErrorCode::ExecutorCrashed,
                        "The th-mini-app worker exited before returning a result.",
                    ))
                }
                Err(cause) => {
                    break Err(error(
                        ThMiniAppErrorCode::ExecutorCrashed,
                        format!("Failed to read the th-mini-app worker output: {cause}"),
                    ))
                }
            };
            stdout_bytes = stdout_bytes.saturating_add(line.len().saturating_add(1));
            if stdout_bytes > request.max_output_bytes as usize + STREAM_LIMIT_BYTES {
                terminate(pid);
                break Err(error(
                    ThMiniAppErrorCode::LimitExceeded,
                    "The th-mini-app worker exceeded its output limit.",
                ));
            }
            if line.len() > MAX_FRAME_BYTES {
                terminate(pid);
                break Err(error(
                    ThMiniAppErrorCode::LimitExceeded,
                    "The th-mini-app worker emitted an oversized frame.",
                ));
            }
            let value: Value = match serde_json::from_str(&line) {
                Ok(value) => value,
                Err(_) => {
                    terminate(pid);
                    break Err(error(
                        ThMiniAppErrorCode::ExecutorCrashed,
                        "The th-mini-app worker emitted malformed JSON.",
                    ));
                }
            };
            match value.get("type").and_then(Value::as_str) {
                Some("host-call") => {
                    let Some(call_id) = value.get("callId").and_then(Value::as_str) else {
                        terminate(pid);
                        break Err(error(
                            ThMiniAppErrorCode::ExecutorCrashed,
                            "The th-mini-app worker emitted a host call without an ID.",
                        ));
                    };
                    if !seen_calls.insert(call_id.to_string()) {
                        terminate(pid);
                        break Err(error(
                            ThMiniAppErrorCode::ExecutorCrashed,
                            "The th-mini-app worker reused a host-call ID.",
                        ));
                    }
                    let host_result = await_host_call(
                        (request.host_call)(value.clone()),
                        &request.cancelled,
                        started,
                        timeout,
                    )
                    .await;
                    let response = match host_result {
                        Ok(result) => serde_json::json!({
                            "type": "host-result",
                            "abiVersion": TH_MINI_APP_BACKEND_ABI_VERSION,
                            "requestId": request.request_id,
                            "callId": call_id,
                            "ok": true,
                            "result": result,
                        }),
                        Err(cause) => serde_json::json!({
                            "type": "host-result",
                            "abiVersion": TH_MINI_APP_BACKEND_ABI_VERSION,
                            "requestId": request.request_id,
                            "callId": call_id,
                            "ok": false,
                            "error": cause,
                        }),
                    };
                    let mut encoded =
                        serde_json::to_string(&response).unwrap_or_else(|_| "{}".into());
                    encoded.push('\n');
                    if stdin.write_all(encoded.as_bytes()).await.is_err() {
                        terminate(pid);
                        break Err(error(
                            ThMiniAppErrorCode::ExecutorCrashed,
                            "The th-mini-app worker stopped accepting host results.",
                        ));
                    }
                }
                Some("result") => {
                    if value.get("ok").and_then(Value::as_bool).unwrap_or(false) {
                        break Ok(value.get("result").cloned().unwrap_or(Value::Null));
                    }
                    let cause = value
                        .get("error")
                        .cloned()
                        .and_then(|error| serde_json::from_value::<ThMiniAppError>(error).ok())
                        .unwrap_or_else(|| {
                            error(
                                ThMiniAppErrorCode::BackendFailed,
                                "The th-mini-app backend failed.",
                            )
                        });
                    break Err(cause);
                }
                _ => {
                    terminate(pid);
                    break Err(error(
                        ThMiniAppErrorCode::ExecutorCrashed,
                        "The th-mini-app worker sent an unexpected frame.",
                    ));
                }
            }
        };
        terminate(pid);
        let _ = child.wait().await;
        let _ = stdin.shutdown().await;
        if let Some(task) = stderr_task {
            let _ = task.await;
        }
        outcome
    }
}

async fn await_host_call(
    future: HostCallFuture,
    cancelled: &AtomicBool,
    started: Instant,
    timeout: Duration,
) -> Result<Value, ThMiniAppError> {
    tokio::pin!(future);
    loop {
        tokio::select! {
            result = &mut future => return result,
            _ = sleep(Duration::from_millis(20)) => {
                if cancelled.load(Ordering::SeqCst) {
                    return Err(error(ThMiniAppErrorCode::Cancelled, "The th-mini-app invocation was cancelled."));
                }
                if started.elapsed() >= timeout {
                    return Err(error(ThMiniAppErrorCode::Timeout, "The th-mini-app method timed out."));
                }
            }
        }
    }
}

fn error(code: ThMiniAppErrorCode, message: impl Into<String>) -> ThMiniAppError {
    ThMiniAppError::new(code, message)
}

fn node_executable() -> PathBuf {
    let requested = env::var_os("TASK_HANDOFF_TH_MINI_APP_NODE_EXECUTABLE")
        .or_else(|| env::var_os("TASK_HANDOFF_NODE"))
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
        .map(|metadata| {
            metadata.is_file() && {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    metadata.permissions().mode() & 0o111 != 0
                }
                #[cfg(not(unix))]
                {
                    true
                }
            }
        })
        .unwrap_or(false)
}

fn isolation_candidates() -> Vec<Isolation> {
    if env::consts::OS == "macos" {
        let command = PathBuf::from("/usr/bin/sandbox-exec");
        return executable(&command)
            .then(|| Isolation {
                kind: "sandbox-exec".to_string(),
                command,
                args: vec!["-p".to_string(), MACOS_SANDBOX_PROFILE.to_string()],
            })
            .into_iter()
            .collect();
    }
    if env::consts::OS != "linux" {
        return Vec::new();
    }
    let Some(command) = ["/usr/bin/unshare", "/bin/unshare"]
        .into_iter()
        .map(PathBuf::from)
        .find(|candidate| executable(candidate))
    else {
        return Vec::new();
    };
    vec![Isolation {
        kind: "unshare".to_string(),
        command,
        args: vec!["-Urn".to_string(), "--".to_string()],
    }]
}

fn probe_executor() -> ThMiniAppNodeExecutor {
    let node = node_executable();
    let version = node_version(&node);
    let root = env::temp_dir().join(format!("task-handoff-th-mini-app-probe-{}", Uuid::new_v4()));
    let mut reason = String::new();
    let isolation = (|| {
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
            let mut command = std::process::Command::new(&candidate.command);
            command
                .args(&candidate.args)
                .arg(&node)
                .args([
                    "--permission",
                    "--no-warnings",
                    &format!("--allow-fs-read={}", allowed.display()),
                    allowed.join("probe.mjs").to_string_lossy().as_ref(),
                ])
                .current_dir(&allowed)
                .env_clear()
                .env("TZ", "UTC")
                .env("LANG", "C.UTF-8")
                .env("LC_ALL", "C.UTF-8")
                .env("NODE_NO_WARNINGS", "1")
                .env("TH_MINI_APP_PROBE_OUTSIDE", &outside)
                .env("TH_MINI_APP_PROBE_PORT", port.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            let Ok(mut child) = command.spawn() else {
                failures.push("The isolation probe could not start.".to_string());
                continue;
            };
            let started = Instant::now();
            loop {
                if child.try_wait().ok().flatten().is_some() {
                    break;
                }
                if started.elapsed() > PROBE_TIMEOUT {
                    terminate(Some(child.id()));
                    let _ = child.kill();
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            let output = child.wait_with_output().ok();
            let connected = listener
                .set_nonblocking(true)
                .ok()
                .and_then(|_| listener.accept().ok())
                .is_some();
            let Some(output) = output else {
                failures.push("The isolation probe produced no output.".to_string());
                continue;
            };
            let stdout = String::from_utf8_lossy(&output.stdout);
            let parsed = stdout.rfind("__TH_MINI_APP_PROBE__").and_then(|index| {
                let offset = index + "__TH_MINI_APP_PROBE__".len();
                serde_json::from_str::<Value>(stdout.get(offset..)?).ok()
            });
            let denied = parsed.as_ref().is_some_and(|value| {
                [
                    "allowedRead",
                    "readOutsideDenied",
                    "writeOutsideDenied",
                    "childProcessDenied",
                    "workerDenied",
                    "addonDenied",
                    "networkDenied",
                ]
                .iter()
                .all(|key| value.get(key).and_then(Value::as_bool) == Some(true))
            });
            if output.status.success() && denied && !connected {
                return Ok::<_, std::io::Error>(Some(candidate));
            }
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            failures.push(if connected {
                "The probe process could reach the host network.".to_string()
            } else if stderr.is_empty() {
                format!(
                    "The isolation probe did not deny every probe operation: {}",
                    parsed
                        .as_ref()
                        .map(Value::to_string)
                        .unwrap_or_else(|| stdout.trim().to_string())
                )
            } else {
                stderr
            });
        }
        if let Some(failure) = failures.last() {
            reason = failure.clone();
        }
        Ok(None)
    })();
    let _ = fs::remove_dir_all(&root);
    let isolation = isolation.unwrap_or_else(|cause: std::io::Error| {
        reason = cause.to_string();
        None
    });
    if let Some(isolation) = isolation {
        if version.is_none() {
            reason = format!(
                "The fixed Node executable {} is unavailable.",
                node.display()
            );
        }
        ThMiniAppNodeExecutor {
            node: version.as_ref().map(|_| node),
            version,
            isolation: Some(isolation),
            reason,
        }
    } else {
        if reason.is_empty() {
            reason =
                "No supported Node process/network isolation primitive is available.".to_string();
        }
        ThMiniAppNodeExecutor {
            node: None,
            version,
            isolation: None,
            reason,
        }
    }
}

fn node_version(node: &Path) -> Option<String> {
    let output = std::process::Command::new(node)
        .arg("--version")
        .env_clear()
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout);
    let value = value.trim().trim_start_matches('v');
    Version::parse(value).ok().map(|value| value.to_string())
}

fn terminate(pid: Option<u32>) {
    let Some(pid) = pid else { return };
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
        libc::kill(pid as i32, libc::SIGKILL);
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_version_and_semver_ranges_are_checked() {
        let executor = ThMiniAppNodeExecutor {
            node: Some(PathBuf::from("/usr/bin/node")),
            version: Some("24.1.0".to_string()),
            isolation: Some(Isolation {
                kind: "test".to_string(),
                command: PathBuf::from("/bin/true"),
                args: Vec::new(),
            }),
            reason: String::new(),
        };
        assert!(executor.supports(">=24.0.0", TH_MINI_APP_BACKEND_ABI_VERSION));
        assert!(!executor.supports(">=25.0.0", TH_MINI_APP_BACKEND_ABI_VERSION));
        assert!(!executor.supports(">=24.0.0", TH_MINI_APP_BACKEND_ABI_VERSION + 1));
    }
}
