//! Owns only a child and IPC. The component owns all session state. Inherited
//! stdin independently supervises parent death, including partial IPC frames.
use crate::{contract::*, framing, log::DesktopLog};
use controlled_instance_core::local_ipc::{self, LocalIpcEndpoint, LocalIpcStream};
use rand::RngCore;
use serde_json::json;
use std::{path::Path, process::Stdio, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{
    process::Command as Process,
    sync::{broadcast, mpsc, oneshot, watch},
};
const DEADLINE: Duration = Duration::from_secs(5);
struct Call {
    request: Request,
    result: oneshot::Sender<anyhow::Result<Reply>>,
}
#[derive(Clone, Copy)]
pub enum CaptureMode {
    Local,
    Virtual,
}
#[derive(Clone)]
pub struct ComponentHost {
    calls: mpsc::Sender<Call>,
    events: broadcast::Sender<SessionEvent>,
    stopped: watch::Receiver<bool>,
    pub boot_id: String,
    pub capability: ComponentCapability,
    pub fallback_url: String,
    pub fallback_token: String,
}
impl ComponentHost {
    pub async fn spawn(binary: &Path, mode: CaptureMode) -> anyhow::Result<Self> {
        Self::spawn_arguments_with_cursor(
            binary,
            &[match mode {
                CaptureMode::Local => "--native",
                CaptureMode::Virtual => "--virtual",
            }],
            false,
            None,
        )
        .await
    }
    pub async fn spawn_with_state_dir(
        binary: &Path,
        mode: CaptureMode,
        state_dir: &Path,
    ) -> anyhow::Result<Self> {
        Self::spawn_arguments_with_cursor(
            binary,
            &[match mode {
                CaptureMode::Local => "--native",
                CaptureMode::Virtual => "--virtual",
            }],
            false,
            Some(state_dir),
        )
        .await
    }
    /// Arguments are chosen inside the instance, never from an API input. Empty
    /// arguments run control-only mode for the shared adapter contract.
    pub async fn spawn_arguments(binary: &Path, arguments: &[&str]) -> anyhow::Result<Self> {
        Self::spawn_arguments_with_cursor(binary, arguments, true, None).await
    }
    async fn spawn_arguments_with_cursor(
        binary: &Path,
        arguments: &[&str],
        show_cursor: bool,
        state_dir: Option<&Path>,
    ) -> anyhow::Result<Self> {
        anyhow::ensure!(binary.is_absolute(), "REMOTE_DESKTOP_PACKAGE_INVALID");
        let nonce = secret();
        // Windows host IPC uses a private named pipe, matching the Node host.
        // POSIX keeps a per-host temporary directory and filesystem socket.
        #[cfg(windows)]
        let directory: Option<tempfile::TempDir> = None;
        #[cfg(windows)]
        let endpoint = LocalIpcEndpoint::generated_with_scope_name(
            &format!("th-desktop-host-{nonce}"),
            "host.sock",
            None,
        )?;
        #[cfg(not(windows))]
        let (directory, endpoint) = {
            let directory = tempfile::Builder::new()
                .prefix("th-desktop-host-")
                .tempdir_in(local_ipc::temporary_root())?;
            let endpoint =
                LocalIpcEndpoint::in_directory(directory.path(), "desktop", &nonce, "host.sock")?;
            (Some(directory), endpoint)
        };
        endpoint.prepare()?;
        let mut listener = local_ipc::bind(&endpoint)?;
        let mut command = Process::new(binary);
        command.args(arguments).arg("--ipc").arg(endpoint.path());
        if !show_cursor {
            command.arg("--system-cursor");
        }
        if let Some(state_dir) = state_dir {
            // Environment-based so a newer host can run an older component
            // during a rolling update; older components ignore unknown env.
            command.env("TASK_HANDOFF_DESKTOP_STATE_DIR", state_dir);
        }
        let mut log = std::env::var("TASK_HANDOFF_LOG_DIR")
            .ok()
            .map(|root| root.trim().to_owned())
            .filter(|root| !root.is_empty())
            .map(std::path::PathBuf::from)
            .or_else(|| state_dir.map(|root| root.join("logs")))
            .as_deref()
            .map(DesktopLog::open)
            .unwrap_or_default();
        if log.enabled() {
            command.env_remove("TASK_HANDOFF_LOG_DIR");
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(if log.enabled() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .kill_on_drop(true)
            .spawn()
            .inspect_err(|error| {
                log.record("spawn_failed", json!({"code": error.raw_os_error()}))
            })?;
        let drain = log.attach(&mut child);
        let mut lifetime = child.stdin.take().expect("piped stdin");
        let connection = tokio::time::timeout(DEADLINE, async {
            let hello = Hello {
                protocol_version: IPC_VERSION.into(),
                nonce,
            };
            framing::write(&mut lifetime, &hello).await?;
            let mut stream = listener.accept().await?;
            let received: Hello = framing::read(&mut stream)
                .await?
                .ok_or_else(|| anyhow::anyhow!("REMOTE_DESKTOP_IPC_CLOSED"))?;
            anyhow::ensure!(
                received.protocol_version == IPC_VERSION,
                "REMOTE_DESKTOP_PROTOCOL_MISMATCH"
            );
            anyhow::ensure!(
                bool::from(received.nonce.as_bytes().ct_eq(hello.nonce.as_bytes())),
                "REMOTE_DESKTOP_IPC_AUTH_FAILED"
            );
            framing::write(&mut stream, &hello).await?;
            let welcome: Welcome = framing::read(&mut stream)
                .await?
                .ok_or_else(|| anyhow::anyhow!("REMOTE_DESKTOP_IPC_CLOSED"))?;
            anyhow::ensure!(
                welcome.protocol_version == IPC_VERSION,
                "REMOTE_DESKTOP_PROTOCOL_MISMATCH"
            );
            anyhow::ensure!(!welcome.boot_id.is_empty(), "REMOTE_DESKTOP_IPC_INVALID");
            anyhow::Ok((stream, welcome))
        })
        .await;
        let (stream, welcome) = match connection {
            Ok(Ok(connection)) => connection,
            failure => {
                let error = match failure {
                    Ok(Err(error))
                        if matches!(
                            error.to_string().as_str(),
                            "REMOTE_DESKTOP_PROTOCOL_MISMATCH" | "REMOTE_DESKTOP_IPC_AUTH_FAILED"
                        ) =>
                    {
                        error
                    }
                    _ => anyhow::anyhow!("REMOTE_DESKTOP_COMPONENT_START_FAILED"),
                };
                log.record("start_failed", json!({"code": error.to_string()}));
                drop(lifetime);
                log.reap(&mut child, drain, Duration::ZERO).await;
                let _ = endpoint.cleanup();
                return Err(error);
            }
        };
        let (calls, rx) = mpsc::channel(32);
        let (events, _) = broadcast::channel(128);
        let (stopped_tx, stopped) = watch::channel(false);
        let host = Self {
            stopped,
            calls,
            events: events.clone(),
            boot_id: welcome.boot_id.clone(),
            capability: welcome.capability,
            fallback_url: welcome.fallback_url,
            fallback_token: welcome.fallback_token,
        };
        log.record("ready", json!({"bootId": welcome.boot_id}));
        tokio::spawn(async move {
            let result = serve(stream, rx, &events, &welcome.boot_id, &log).await;
            let reason = result.err().map(|error| match error.to_string().as_str() {
                "REMOTE_DESKTOP_IPC_TIMEOUT" => "timeout",
                "REMOTE_DESKTOP_IPC_INVALID" => "invalid",
                _ => "closed",
            });
            log.record("close", json!({"reason": reason}));
            drop(lifetime);
            log.reap(&mut child, drain, DEADLINE).await;
            let _ = endpoint.cleanup();
            drop(directory);
            let _ = stopped_tx.send(true);
        });
        Ok(host)
    }
    /// Lag means the consumer must obtain an authoritative snapshot again.
    pub fn subscribe(&self) -> broadcast::Receiver<SessionEvent> {
        self.events.subscribe()
    }
    pub fn stopped(&self) -> watch::Receiver<bool> {
        self.stopped.clone()
    }
    pub fn is_closed(&self) -> bool {
        self.calls.is_closed()
    }
    pub async fn request(&self, request_id: &str, command: Command) -> anyhow::Result<Reply> {
        let (tx, rx) = oneshot::channel();
        self.calls
            .try_send(Call {
                request: Request {
                    request_id: request_id.into(),
                    boot_id: self.boot_id.clone(),
                    command,
                },
                result: tx,
            })
            .map_err(|_| anyhow::anyhow!("REMOTE_DESKTOP_COMPONENT_UNAVAILABLE"))?;
        rx.await
            .map_err(|_| anyhow::anyhow!("REMOTE_DESKTOP_COMPONENT_UNAVAILABLE"))?
    }
    pub async fn shutdown(&self) -> anyhow::Result<()> {
        self.request(&secret(), Command::Shutdown).await?;
        let mut stopped = self.stopped.clone();
        tokio::time::timeout(
            DEADLINE + Duration::from_secs(1),
            stopped.wait_for(|done| *done),
        )
        .await??;
        Ok(())
    }
}
async fn serve(
    stream: LocalIpcStream,
    mut calls: mpsc::Receiver<Call>,
    events: &broadcast::Sender<SessionEvent>,
    boot_id: &str,
    log: &DesktopLog,
) -> anyhow::Result<()> {
    let (mut reader, mut writer) = tokio::io::split(stream);
    // Preserve partial reads across request/deadline select branches.
    let (packets_tx, mut packets) = mpsc::channel(128);
    let read_task = tokio::spawn(async move {
        while let Ok(Some(packet)) = framing::read::<Packet>(&mut reader).await {
            if packets_tx.send(packet).await.is_err() {
                break;
            }
        }
    });
    let result = async {
        let mut pending: Option<Call> = None;
        let mut deadline = tokio::time::Instant::now() + DEADLINE;
        loop { tokio::select! {
            // EOF follows all bytes already written by the component. Selecting
            // child.wait() here can discard a final shutdown response; reap only
            // after draining this private stream (the child cannot delegate it).
            _ = tokio::time::sleep_until(deadline), if pending.is_some() => anyhow::bail!("REMOTE_DESKTOP_IPC_TIMEOUT"),
            call = calls.recv(), if pending.is_none() => {
                let Some(call) = call else { return Ok(()); };
                tokio::time::timeout(DEADLINE, framing::write(&mut writer, &call.request)).await??;
                deadline = tokio::time::Instant::now() + DEADLINE;
                pending = Some(call);
            }
            packet = packets.recv() => match packet {
                Some(Packet::Event(event)) => {
                    anyhow::ensure!(event.boot_id == boot_id, "REMOTE_DESKTOP_IPC_INVALID");
                    let snapshot = &event.snapshot;
                    log.record("session", json!({
                        "viewerSessionId": snapshot.viewer_session_id, "revision": snapshot.session_revision,
                        "phase": snapshot.phase, "transport": snapshot.transport,
                        "controlRevision": snapshot.control_revision, "isController": snapshot.is_controller,
                        "hasController": snapshot.has_controller, "mediaPaused": snapshot.media_paused,
                        "inputEpoch": snapshot.input_epoch, "reason": snapshot.reason,
                    }));
                    let _ = events.send(event);
                }
                Some(Packet::Response(response)) => {
                    let call = pending.take().ok_or_else(|| anyhow::anyhow!("REMOTE_DESKTOP_IPC_INVALID"))?;
                    anyhow::ensure!(response.boot_id == boot_id && response.request_id == call.request.request_id, "REMOTE_DESKTOP_IPC_INVALID");
                    let shutdown = matches!(call.request.command, Command::Shutdown);
                    let _ = call.result.send(Ok(response.result));
                    if shutdown { return Ok(()); }
                }
                None => anyhow::bail!("REMOTE_DESKTOP_IPC_CLOSED"),
            }
        } }
    }.await;
    read_task.abort();
    let _ = read_task.await;
    result
}
fn secret() -> String {
    let mut bytes = [0; 32];
    rand::rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
